import { createHash } from 'node:crypto';
import type { GenericOAuthConfig } from 'better-auth/plugins/generic-oauth';
import type { Pool } from 'pg';
import { z } from 'zod';
import { logger } from '../utils/logger.js';

// Only the enabled flag belongs in the public Better Auth configuration.
export function getFeishuCredentials() {
  const appId = process.env.FEISHU_APP_ID?.trim();
  const appSecret = process.env.FEISHU_APP_SECRET?.trim();
  const tenantKey = process.env.FEISHU_TENANT_KEY?.trim();
  return appId && appSecret ? { appId, appSecret, tenantKey } : undefined;
}

function feishuError(operation: string, status: number, code: unknown): Error {
  // Provider descriptions can contain request parameters. Retain only numeric codes.
  const safeCode = /^\d{1,10}$/.test(String(code ?? '')) ? String(code) : 'unavailable';
  return new Error(`Feishu ${operation} failed (HTTP ${status}, provider code ${safeCode})`);
}

function hasFeishuIdentity(
  data: Record<string, unknown> | null | undefined,
): data is Record<string, unknown> & { tenant_key: string; open_id: string } {
  return (
    typeof data?.tenant_key === 'string' &&
    !!data.tenant_key.trim() &&
    typeof data.open_id === 'string' &&
    /^ou_[A-Za-z0-9_-]+$/.test(data.open_id)
  );
}

const emailField = z.email().max(254);

function contactEmail(value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  const email = value.trim().toLowerCase();
  if (!email.endsWith('@feishu.invalid') && emailField.safeParse(email).success) return email;
}

function aliasForAccount(accountId: string): string {
  return `${createHash('sha256').update(accountId).digest('hex')}@feishu.invalid`;
}

// Better Auth keeps the signup email on subsequent logins. Promote only this
// identity's exact generated alias in both stores, atomically across replicas.
export async function backfillFeishuEmail(
  db: Pick<Pool, 'query'>,
  accountId: string,
  email: string,
) {
  const values = [accountId, aliasForAccount(accountId), email];
  const pending = `SELECT b.id FROM account a JOIN "user" b ON b.id = a."userId"
       LEFT JOIN users u ON u.sso_user_id = b.id
       WHERE a."providerId" = 'feishu' AND a."accountId" = $1 AND b.email IN ($2, $3)
         AND (b.email = $2 OR (u.sso_user_id IS NOT NULL AND (u.email = $2 OR NULLIF(u.email, '') IS NULL)))
         AND NOT EXISTS (SELECT FROM "user" other WHERE lower(other.email) = $3 AND other.id <> b.id)
         AND NOT EXISTS (SELECT FROM users other WHERE lower(other.email) = $3 AND other.sso_user_id IS DISTINCT FROM b.id)`;
  try {
    // Even a zero-row UPDATE on users fires the replica configuration trigger.
    if (!(await db.query(pending, values)).rowCount) return;
    await db.query(
      `WITH linked AS (${pending}), auth_email AS (
         UPDATE "user" b SET email = $3, "emailVerified" = false, "updatedAt" = CURRENT_TIMESTAMP
           FROM linked WHERE b.id = linked.id AND b.email = $2
       )
       UPDATE users u SET email = $3, updated_at = CURRENT_TIMESTAMP
         FROM linked WHERE u.sso_user_id = linked.id AND (u.email = $2 OR u.email IS NULL OR u.email = '')`,
      values,
    );
  } catch (error) {
    // A concurrent email claim rolls back both writes. The employee can still sign in.
    if ((error as { code?: string })?.code !== '23505') {
      logger.warn('Could not backfill the linked Feishu email');
    }
  }
}

export function feishuLoginProvider(
  { appId, appSecret, tenantKey }: NonNullable<ReturnType<typeof getFeishuCredentials>>,
  backfillLinkedEmail?: (accountId: string, email: string) => Promise<void>,
): GenericOAuthConfig {
  const accountId = (profile: { tenant_key: string; open_id: string }) =>
    JSON.stringify([appId, profile.tenant_key, profile.open_id]);
  const requestToken = async (
    grant:
      | {
          grant_type: 'authorization_code';
          code: string;
          code_verifier: string;
          redirect_uri: string;
        }
      | { grant_type: 'client_credentials'; scope: 'contact:contact.base:readonly' },
  ): Promise<string> => {
    const params = { client_id: appId, client_secret: appSecret, ...grant };
    // Feishu's v1 authorization page pairs S256 with the v2 JSON token endpoint.
    // The app-only grant used for tenant verification is a separate v3 exchange.
    const userGrant = grant.grant_type === 'authorization_code';
    const url = userGrant
      ? 'https://open.feishu.cn/open-apis/authen/v2/oauth/token'
      : 'https://accounts.feishu.cn/oauth/v3/token';
    const response = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
      headers: userGrant ? { 'Content-Type': 'application/json; charset=utf-8' } : undefined,
      body: userGrant ? JSON.stringify(params) : new URLSearchParams(params),
    });
    const token = await response.json().catch(() => null);
    if (
      !response.ok ||
      !token ||
      (token.code !== undefined && token.code !== 0) ||
      token.error ||
      typeof token.access_token !== 'string' ||
      !token.access_token
    ) {
      throw feishuError(`${grant.grant_type} exchange`, response.status, token?.code);
    }
    return token.access_token;
  };
  return {
    providerId: 'feishu',
    name: 'Feishu',
    clientId: appId,
    clientSecret: appSecret,
    authorizationUrl: 'https://accounts.feishu.cn/open-apis/authen/v1/authorize',
    pkce: true,
    async getToken({ code, codeVerifier, redirectURI }) {
      if (!codeVerifier) throw new Error('Feishu login requires PKCE');
      const accessToken = await requestToken({
        grant_type: 'authorization_code',
        code,
        code_verifier: codeVerifier,
        redirect_uri: redirectURI,
      });
      // The dashboard only needs the identity. Consume the token here so it
      // never enters Better Auth's persistent OAuth account or token APIs.
      const profileResponse = await fetch('https://open.feishu.cn/open-apis/authen/v1/user_info', {
        headers: { Authorization: `Bearer ${accessToken}` },
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
      });
      const profile = await profileResponse.json().catch(() => null);
      if (!profileResponse.ok || profile?.code !== 0)
        throw feishuError('user info lookup', profileResponse.status, profile?.code);
      const data = profile.data;
      if (!hasFeishuIdentity(data)) {
        throw new Error('Feishu user info is missing the tenant or open ID');
      }
      let directoryMember: Record<string, unknown> | undefined;
      if (tenantKey) {
        if (data.tenant_key !== tenantKey)
          throw new Error('Feishu account is outside the application tenant');
      } else {
        // User tokens are opaque. Look up the authenticated open_id in the
        // custom app's own tenant directory with its separate, read-only credential.
        const directoryToken = await requestToken({
          grant_type: 'client_credentials',
          scope: 'contact:contact.base:readonly',
        });
        const memberResponse = await fetch(
          `https://open.feishu.cn/open-apis/contact/v3/users/${encodeURIComponent(data.open_id)}?user_id_type=open_id`,
          {
            headers: { Authorization: `Bearer ${directoryToken}` },
            redirect: 'error',
            signal: AbortSignal.timeout(10000),
          },
        );
        const member = await memberResponse.json().catch(() => null);
        if (!memberResponse.ok || member?.code !== 0)
          throw feishuError('directory lookup', memberResponse.status, member?.code);
        const record = member.data?.user;
        if (
          record?.open_id !== data.open_id ||
          record.status?.is_resigned ||
          record.status?.is_frozen ||
          record.status?.is_exited ||
          record.status?.is_activated === false
        )
          throw new Error('Feishu directory did not confirm an active member');
        directoryMember = record;
      }
      const email =
        contactEmail(data.enterprise_email) ??
        contactEmail(directoryMember?.enterprise_email) ??
        contactEmail(data.email) ??
        contactEmail(directoryMember?.email);
      if (email) await backfillLinkedEmail?.(accountId(data), email);
      return {
        raw: { tenant_key: data.tenant_key, open_id: data.open_id, name: data.name, email },
      };
    },
    async getUserInfo({ raw: data }) {
      if (!hasFeishuIdentity(data) || (tenantKey && data.tenant_key !== tenantKey)) return null;

      const id = accountId(data);
      return {
        id,
        email:
          contactEmail(data.enterprise_email) ?? contactEmail(data.email) ?? aliasForAccount(id),
        emailVerified: false,
        name: (typeof data.name === 'string' && data.name.trim()) || data.open_id,
      };
    },
  };
}
