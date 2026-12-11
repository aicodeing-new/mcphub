import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { feishuLoginProvider } from '../../src/services/feishuLogin.js';

it.each(['automatic', 'pinned'])(
  'checks Feishu organization in %s mode',
  async (mode) => {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ['--import', 'tsx', 'tests/fixtures/feishu-login.mts', mode],
      { timeout: 20000 },
    );
    expect(stdout).toContain('Feishu login and tenant checks passed');
  },
  25000,
);

it('reports the numeric Feishu error without including its response description', async () => {
  const provider = feishuLoginProvider({
    appId: 'test-id',
    appSecret: 'test-secret',
    tenantKey: undefined,
  });
  const fetch = jest
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue(
      Response.json(
        { code: 20049, error: 'invalid_grant', error_description: 'private provider detail' },
        { status: 400 },
      ),
    );
  try {
    await expect(
      provider.getToken!({
        code: 'test-code',
        codeVerifier: 'test-verifier',
        redirectURI: 'https://example.com/callback',
      }),
    ).rejects.toMatchObject({
      message: 'Feishu authorization_code exchange failed (HTTP 400, provider code 20049)',
    });
  } finally {
    fetch.mockRestore();
  }
});
