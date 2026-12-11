import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { betterAuth } from 'better-auth';
import { genericOAuth } from 'better-auth/plugins';
import { feishuLoginProvider, getFeishuCredentials } from '../../src/services/feishuLogin.ts';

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
const backfills: [string, string][] = [];
const provider = feishuLoginProvider(getFeishuCredentials()!, async (accountId, email) => {
  backfills.push([accountId, email]);
});
const auth = betterAuth({
  baseURL,
  basePath,
  secret: 'integration-test-only-secret-at-least-32-characters',
  plugins: [genericOAuth({ config: [provider] })],
  account: hub.options.account,
});
const cookies = (r: Response) =>
  r.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
let tenant: string | undefined;
type EmailFields = { enterprise_email?: string; email?: string };
let loginFields: EmailFields;
let directoryFields: EmailFields;
const userIds = new Map<string, string>();
let challenge: string;
let directoryRequests = 0;
let appRequests = 0;
let openId: string;
let memberState: 'active' | 'absent' | 'mismatch' | 'frozen' | 'unavailable';
let appUnavailable = false;
const userToken = 'opaque-user-token-from-the-code-exchange';
const appToken = 'separate-read-only-app-token';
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
      scope: 'contact:contact.base:readonly',
    });
    appRequests++;
    if (appUnavailable) return new Response(null, { status: 503 });
    return Response.json({ access_token: appToken });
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
    return Response.json({
      code: 0,
      access_token: userToken,
      refresh_token: 'unused-refresh-token',
      expires_in: 7200,
    });
  }
  if (url.startsWith('https://open.feishu.cn/open-apis/contact/v3/users/')) {
    directoryRequests++;
    const memberUrl = new URL(url);
    assert.equal(memberUrl.pathname, '/open-apis/contact/v3/users/' + encodeURIComponent(openId));
    assert.equal(memberUrl.search, '?user_id_type=open_id');
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer ' + appToken);
    if (memberState === 'unavailable') return Response.json({ code: 999 }, { status: 503 });
    if (memberState === 'absent') return Response.json({ code: 41050 }, { status: 400 });
    return Response.json({
      code: 0,
      data: {
        user: {
          ...directoryFields,
          open_id: memberState === 'mismatch' ? 'ou_unrelated' : openId,
          ...(memberState === 'frozen' ? { status: { is_frozen: true } } : {}),
        },
      },
    });
  }
  assert.equal(url, 'https://open.feishu.cn/open-apis/authen/v1/user_info');
  assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer ' + userToken);
  return Response.json({
    code: 0,
    data: {
      tenant_key: tenant,
      open_id: openId,
      ...loginFields,
      name: '陈小雨',
    },
  });
};
try {
  const automatic = !process.env.FEISHU_TENANT_KEY;
  const cases: {
    org?: string;
    openId?: string;
    member?: typeof memberState;
    noApp?: boolean;
    login?: EmailFields;
    directory?: EmailFields;
    expectedEmail?: string;
    returning?: boolean;
    allow: boolean;
  }[] = [
    { org: 'company', allow: true },
    {
      org: 'company',
      openId: 'ou_profile',
      login: { email: ' Member@Example.org ' },
      expectedEmail: 'member@example.org',
      allow: true,
    },
    {
      org: 'company',
      openId: 'ou_work',
      login: { email: 'other@example.org', enterprise_email: 'work@example.org' },
      expectedEmail: 'work@example.org',
      allow: true,
    },
    {
      org: 'company',
      openId: 'ou_directory',
      login: { enterprise_email: 'invalid' },
      directory: { email: 'directory@example.org' },
      expectedEmail: automatic ? 'directory@example.org' : undefined,
      allow: true,
    },
    {
      org: 'company',
      openId: 'ou_priority',
      login: { email: 'contact@example.org' },
      directory: { enterprise_email: 'business@example.org' },
      expectedEmail: automatic ? 'business@example.org' : 'contact@example.org',
      allow: true,
    },
    {
      org: 'company',
      openId: 'ou_missing',
      login: { email: 'other@feishu.invalid' },
      directory: { email: '  ' },
      allow: true,
    },
    { org: 'other', openId: 'ou_external', member: 'absent', allow: false },
    { org: undefined, allow: false },
    { org: 'company', openId: '', allow: false },
    ...(automatic
      ? [
          { org: 'company', noApp: true, allow: false },
          { org: 'company', member: 'absent' as const, allow: false },
          {
            org: 'company',
            member: 'mismatch' as const,
            directory: { email: 'other@example.org' },
            allow: false,
          },
          { org: 'company', member: 'frozen' as const, allow: false },
          { org: 'company', member: 'unavailable' as const, allow: false },
        ]
      : []),
    {
      org: 'company',
      login: { email: 'available@example.org' },
      expectedEmail: 'available@example.org',
      returning: true,
      allow: true,
    },
  ];
  for (const scenario of cases) {
    tenant = scenario.org;
    openId = scenario.openId ?? 'ou_local';
    memberState = scenario.member ?? 'active';
    loginFields = scenario.login ?? {};
    directoryFields = scenario.directory ?? {};
    appUnavailable = scenario.noApp === true;
    const backfillsBefore = backfills.length;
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
      const accountId = JSON.stringify(['test-id', tenant, openId]);
      const alias = createHash('sha256').update(accountId).digest('hex') + '@feishu.invalid';
      if (scenario.expectedEmail) {
        assert.deepEqual(backfills.slice(backfillsBefore), [[accountId, scenario.expectedEmail]]);
      } else {
        assert.equal(backfills.length, backfillsBefore);
      }
      // In this in-memory auth fixture the backfill callback only records its input.
      assert.equal(data.user.email, (!scenario.returning && scenario.expectedEmail) || alias);
      assert.equal(data.user.name, '陈小雨');
      assert.equal(data.user.emailVerified, false);
      const { internalAdapter } = await auth.$context;
      const accounts = await internalAdapter.findAccounts(data.user.id);
      assert.equal(accounts.length, 1);
      assert.ok(!accounts[0].accessToken && !accounts[0].refreshToken);
      // Optional directory fields changing must not create a second account.
      if (scenario.returning) assert.equal(data.user.id, userIds.get(openId));
      else assert.ok(!Array.from(userIds.values()).includes(data.user.id));
      userIds.set(openId, data.user.id);
    } else {
      assert.equal(backfills.length, backfillsBefore);
      assert.equal(data, null);
      assert.match(result.headers.get('location')!, /\/login\?error=/);
    }
  }
  const lookups = automatic ? cases.filter((c) => c.org && c.openId !== '').length : 0;
  assert.equal(appRequests, lookups);
  assert.equal(directoryRequests, lookups - (automatic ? 1 : 0));
} finally {
  globalThis.fetch = originalFetch;
}
console.log('Feishu login and tenant checks passed');
