import { createHash } from 'node:crypto';
import type { GenericOAuthConfig } from 'better-auth/plugins/generic-oauth';

// Only the enabled flag belongs in the public Better Auth configuration.
export function getFeishuCredentials() {
  const appId = process.env.FEISHU_APP_ID?.trim();
  const appSecret = process.env.FEISHU_APP_SECRET?.trim();
  const tenantKey = process.env.FEISHU_TENANT_KEY?.trim();
  return appId && appSecret && tenantKey ? { appId, appSecret, tenantKey } : undefined;
}

export function feishuLoginProvider({
  appId,
  appSecret,
  tenantKey,
}: NonNullable<ReturnType<typeof getFeishuCredentials>>): GenericOAuthConfig {
  return {
    providerId: 'feishu',
    name: 'Feishu',
    clientId: appId,
    clientSecret: appSecret,
    authorizationUrl: 'https://accounts.feishu.cn/open-apis/authen/v1/authorize',
    pkce: true,
    async getToken({ code, codeVerifier, redirectURI }) {
      if (!codeVerifier) throw new Error('Feishu login requires PKCE');
      const response = await fetch('https://open.feishu.cn/open-apis/authen/v2/oauth/token', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          grant_type: 'authorization_code',
          client_id: appId,
          client_secret: appSecret,
          code,
          code_verifier: codeVerifier,
          redirect_uri: redirectURI,
        }),
      });
      if (!response.ok) throw new Error('Feishu token exchange failed');
      const token = await response.json();
      if (
        (token.code !== undefined && token.code !== 0) ||
        token.error ||
        typeof token.access_token !== 'string' ||
        !token.access_token
      ) {
        throw new Error('Feishu token exchange failed');
      }
      // The dashboard only needs the identity. Consume the token here so it
      // never enters Better Auth's persistent OAuth account or token APIs.
      const profileResponse = await fetch('https://open.feishu.cn/open-apis/authen/v1/user_info', {
        headers: { Authorization: `Bearer ${token.access_token}` },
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
        data?.tenant_key !== tenantKey ||
        typeof data.open_id !== 'string' ||
        !data.open_id.trim()
      )
        return null;

      // open_id is scoped to the Feishu application. Better Auth requires an email
      // even when the enterprise hasn't granted the optional work-email permission.
      const id = JSON.stringify([appId, tenantKey, data.open_id]);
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
