import { createHash } from 'node:crypto';
import type { GenericOAuthConfig } from 'better-auth/plugins/generic-oauth';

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

export function feishuLoginProvider({
  appId,
  appSecret,
  tenantKey,
}: NonNullable<ReturnType<typeof getFeishuCredentials>>): GenericOAuthConfig {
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
      }
      return { raw: data };
    },
    async getUserInfo({ raw: data }) {
      if (!hasFeishuIdentity(data) || (tenantKey && data.tenant_key !== tenantKey)) return null;

      // open_id is scoped to the Feishu application. Better Auth requires an email
      // even when the enterprise hasn't granted the optional work-email permission.
      const id = JSON.stringify([appId, data.tenant_key, data.open_id]);
      const alias = createHash('sha256').update(id).digest('hex');
      const email = typeof data.enterprise_email === 'string' && data.enterprise_email.trim();
      return {
        id,
        email: email || `${alias}@feishu.invalid`,
        emailVerified: false,
        name: (typeof data.name === 'string' && data.name.trim()) || data.open_id,
      };
    },
  };
}
