import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { betterAuth } from 'better-auth';
import { SignJWT } from 'jose';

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
  FEISHU_TENANT_KEY: process.argv[2] === 'pinned' ? 'company' : '',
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
let appRequests = 0;
let userToken: string;
let userTenantId: string | undefined;
let appUnavailable = false;
const fixtureToken = (tid?: string) =>
  new SignJWT({ client_id: 'test-id', tid })
    .setProtectedHeader({ alg: 'HS256' })
    .setExpirationTime('5m')
    .sign(new TextEncoder().encode('only used by the mock Feishu token endpoint'));
const callback = baseURL + basePath + '/callback/feishu';
const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = String(input);
  assert.equal(init?.redirect, 'error');
  if (url === 'https://accounts.feishu.cn/oauth/v3/token') {
    assert.ok(init?.body instanceof URLSearchParams);
    assert.deepEqual(Object.fromEntries(init.body), {
      client_id: 'test-id',
      client_secret: 'test-secret',
      grant_type: 'client_credentials',
    });
    appRequests++;
    if (appUnavailable) return new Response(null, { status: 503 });
    return Response.json({ access_token: await fixtureToken('home-tenant-id') });
  }
  if (url === 'https://open.feishu.cn/open-apis/authen/v2/oauth/token') {
    assert.equal(new Headers(init?.headers).get('content-type'), 'application/json; charset=utf-8');
    const payload = JSON.parse(String(init?.body));
    assert.equal(payload.grant_type, 'authorization_code');
    assert.equal(payload.code, 'fixture-code');
    assert.equal(payload.client_id, 'test-id');
    assert.equal(payload.client_secret, 'test-secret');
    assert.equal(payload.redirect_uri, callback);
    assert.equal(createHash('sha256').update(payload.code_verifier).digest('base64url'), challenge);
    userToken = await fixtureToken(userTenantId);
    return Response.json({
      code: 0,
      access_token: userToken,
      refresh_token: 'unused-refresh-token',
      expires_in: 7200,
    });
  }
  assert.equal(url, 'https://open.feishu.cn/open-apis/authen/v1/user_info');
  assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer ' + userToken);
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
  const automatic = !process.env.FEISHU_TENANT_KEY;
  const cases = [
    ...(automatic
      ? [{ org: 'company', tid: 'home-tenant-id', unavailable: true, allow: false }]
      : []),
    { org: 'company', tid: 'home-tenant-id', allow: true },
    { org: 'other', tid: 'external-tenant-id', allow: false },
    { org: undefined, tid: 'home-tenant-id', allow: false },
    ...(automatic
      ? [
          { org: 'company', tid: undefined, allow: false },
          { org: 'company', tid: 'external-tenant-id', allow: false },
        ]
      : []),
    { org: 'company', tid: 'home-tenant-id', allow: true },
  ];
  for (const scenario of cases) {
    tenant = scenario.org;
    userTenantId = scenario.tid;
    appUnavailable = 'unavailable' in scenario && scenario.unavailable === true;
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
    if (scenario.allow) {
      assert.equal(result.headers.get('location'), '/done');
      if (!enterpriseEmail) assert.match(data.user.email, /@feishu\.invalid$/);
      assert.equal(data.user.emailVerified, false);
      const { internalAdapter } = await auth.$context;
      const accounts = await internalAdapter.findAccounts(data.user.id);
      assert.equal(accounts.length, 1);
      assert.ok(!accounts[0].accessToken && !accounts[0].refreshToken);
      // Optional directory fields changing must not create a second account.
      if (previousUser) assert.equal(data.user.id, previousUser);
      previousUser = data.user.id;
      enterpriseEmail = 'teammate@example.org';
    } else {
      assert.equal(data, null);
      assert.match(result.headers.get('location')!, /\/login\?error=/);
    }
  }
  assert.equal(appRequests, automatic ? 2 : 0);
} finally {
  globalThis.fetch = originalFetch;
}
console.log('Feishu login and tenant checks passed');
