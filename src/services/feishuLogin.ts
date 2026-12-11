import { createHash } from 'node:crypto';
import type { GenericOAuthConfig } from 'better-auth/plugins/generic-oauth';
import { decodeJwt } from 'jose';

// Only the enabled flag belongs in the public Better Auth configuration.
export function getFeishuCredentials() {
  const appId = process.env.FEISHU_APP_ID?.trim();
  const appSecret = process.env.FEISHU_APP_SECRET?.trim();
  const tenantKey = process.env.FEISHU_TENANT_KEY?.trim();
  return appId && appSecret ? { appId, appSecret, tenantKey } : undefined;
}

// Only called on access tokens received directly from Feishu's fixed HTTPS token
// endpoint. The user's token is also checked by Feishu's user-info endpoint.
function issuedTenantId(token: string, appId: string): string {
  const claims = decodeJwt(token);
  if (claims.client_id !== appId || typeof claims.tid !== 'string' || !claims.tid.trim()) {
    throw new Error('Feishu did not identify the application and tenant');
  }
  return claims.tid;
}

export function feishuLoginProvider({
  appId,
  appSecret,
  tenantKey,
}: NonNullable<ReturnType<typeof getFeishuCredentials>>): GenericOAuthConfig {
  let appTenantId: string | undefined;
  const requestToken = async (
    grant:
      | {
          grant_type: 'authorization_code';
          code: string;
          code_verifier: string;
          redirect_uri: string;
        }
      | { grant_type: 'client_credentials' },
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
      // Descriptions from identity providers can contain request parameters.
      // Keep only the operation, HTTP status and numeric provider error code.
      const code = /^\d{1,10}$/.test(String(token?.code ?? '')) ? token.code : 'unavailable';
      throw new Error(
        `Feishu ${grant.grant_type} exchange failed (HTTP ${response.status}, provider code ${code})`,
      );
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
      if (!tenantKey) {
        const userTenantId = issuedTenantId(accessToken, appId);
        // A custom app's client_credentials grant is bound to its home tenant.
        // Cache only that identifier, never either access token.
        appTenantId ??= issuedTenantId(
          await requestToken({ grant_type: 'client_credentials' }),
          appId,
        );
        if (userTenantId !== appTenantId)
          throw new Error('Feishu account is outside the application tenant');
      }
      // The dashboard only needs the identity. Consume the token here so it
      // never enters Better Auth's persistent OAuth account or token APIs.
      const profileResponse = await fetch('https://open.feishu.cn/open-apis/authen/v1/user_info', {
        headers: { Authorization: `Bearer ${accessToken}` },
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
      });
      if (!profileResponse.ok) throw new Error('Feishu user info request failed');
      const profile = await profileResponse.json();
      if (profile.code !== 0) throw new Error('Feishu user info request failed');
      return { raw: profile.data };
    },
    async getUserInfo({ raw: data }) {
      if (
        typeof data?.tenant_key !== 'string' ||
        !data.tenant_key.trim() ||
        (tenantKey && data.tenant_key !== tenantKey) ||
        typeof data.open_id !== 'string' ||
        !data.open_id.trim()
      )
        return null;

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
