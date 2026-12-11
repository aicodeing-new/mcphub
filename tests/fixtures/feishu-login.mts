import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { betterAuth } from 'better-auth';

const baseURL = 'http://localhost:3000';
const basePath = '/api/auth/better';
Object.assign(process.env, {
  USE_DB: 'true',
  DB_URL: 'postgres://unused@localhost/unused',
  BETTER_AUTH_ENABLED: 'true',
  BETTER_AUTH_FEISHU_ENABLED: 'true',
  BETTER_AUTH_OIDC_ENABLED: 'false',
  BETTER_AUTH_GOOGLE_ENABLED: 'false',
  BETTER_AUTH_GITHUB_ENABLED: 'false',
  FEISHU_APP_ID: 'test-id',
  FEISHU_APP_SECRET: 'test-secret',
  FEISHU_TENANT_KEY: 'company',
});
const { auth: hub, registeredSsoProviders } = await import('../../src/betterAuth.ts');
assert.deepEqual(registeredSsoProviders, ['feishu']);
const auth = betterAuth({
  baseURL,
  basePath,
  secret: 'integration-test-only-secret-at-least-32-characters',
  plugins: hub.options.plugins,
  account: hub.options.account,
});
const cookies = (r: Response) =>
  r.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
let tenant: string | undefined;
let enterpriseEmail: string | undefined;
let previousUser: string | undefined;
let challenge: string;
const callback = baseURL + basePath + '/callback/feishu';
const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = String(input);
  assert.equal(init?.redirect, 'error');
  if (url === 'https://open.feishu.cn/open-apis/authen/v2/oauth/token') {
    const payload = JSON.parse(String(init?.body));
    assert.equal(payload.client_id, 'test-id');
    assert.equal(payload.client_secret, 'test-secret');
    assert.equal(payload.redirect_uri, callback);
    assert.equal(createHash('sha256').update(payload.code_verifier).digest('base64url'), challenge);
    return Response.json({
      code: 0,
      access_token: 'fixture-token',
      refresh_token: 'unused-refresh-token',
      expires_in: 7200,
    });
  }
  assert.equal(url, 'https://open.feishu.cn/open-apis/authen/v1/user_info');
  assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer fixture-token');
  return Response.json({
    code: 0,
    data: {
      tenant_key: tenant,
      open_id: 'ou-local',
      enterprise_email: enterpriseEmail,
      name: 'Team member',
    },
  });
};
try {
  for (const org of ['company', 'other', undefined, 'company']) {
    tenant = org;
    const start = await auth.handler(
      new Request(baseURL + basePath + '/sign-in/social', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseURL },
        body: JSON.stringify({
          provider: 'feishu',
          callbackURL: '/done',
          errorCallbackURL: '/login',
        }),
      }),
    );
    const provider = new URL((await start.json()).url);
    assert.equal(
      provider.origin + provider.pathname,
      'https://accounts.feishu.cn/open-apis/authen/v1/authorize',
    );
    assert.equal(provider.searchParams.get('client_id'), 'test-id');
    assert.equal(provider.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(provider.searchParams.get('redirect_uri'), callback);
    challenge = provider.searchParams.get('code_challenge')!;
    const redirect = new URL(callback);
    redirect.searchParams.set('code', 'fixture-code');
    redirect.searchParams.set('state', provider.searchParams.get('state')!);
    const result = await auth.handler(
      new Request(redirect, { headers: { cookie: cookies(start) } }),
    );
    assert.equal(result.status, 302);
    const session = await auth.handler(
      new Request(baseURL + basePath + '/get-session', {
        headers: { cookie: cookies(result) },
      }),
    );
    const data = await session.json();
    if (org === 'company') {
      assert.equal(result.headers.get('location'), '/done');
      if (!enterpriseEmail) assert.match(data.user.email, /@feishu\.invalid$/);
      assert.equal(data.user.emailVerified, false);
      const { internalAdapter } = await auth.$context;
      const accounts = await internalAdapter.findAccounts(data.user.id);
      assert.equal(accounts.length, 1);
      assert.ok(!accounts[0].accessToken && !accounts[0].refreshToken);
      // Optional directory fields changing must not create a second account.
      if (enterpriseEmail) assert.equal(data.user.id, previousUser);
      previousUser = data.user.id;
    } else {
      assert.equal(data, null);
      assert.match(result.headers.get('location')!, /\/login\?error=/);
    }
    enterpriseEmail = 'teammate@example.org';
  }
} finally {
  globalThis.fetch = originalFetch;
}
console.log('Feishu login and tenant checks passed');
