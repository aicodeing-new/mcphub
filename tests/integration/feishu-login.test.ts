import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { Client } from 'pg';
import { backfillFeishuEmail, feishuLoginProvider } from '../../src/services/feishuLogin.js';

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

(process.env.MCPHUB_TEST_PG_PORT ? it : it.skip)(
  'backfills only the bound Feishu identity and preserves claimed or previously assigned addresses',
  async () => {
    const db = new Client({
      host: '127.0.0.1',
      port: Number(process.env.MCPHUB_TEST_PG_PORT),
      database: 'mcphub_test',
      user: 'mcphub_test',
      password: 'mcphub_test',
    });
    const id = JSON.stringify(['app', 'tenant', 'ou_test']);
    const alias = createHash('sha256').update(id).digest('hex') + '@feishu.invalid';
    await db.connect();
    try {
      await db.query(`CREATE TEMP TABLE account ("providerId" text, "accountId" text, "userId" text);
        CREATE TEMP TABLE "user" (id text PRIMARY KEY, email text UNIQUE, "emailVerified" boolean, "updatedAt" timestamp);
        CREATE TEMP TABLE users (sso_user_id text, email text UNIQUE, updated_at timestamp);
        CREATE TEMP TABLE revisions (n int);
        CREATE FUNCTION pg_temp.revision() RETURNS trigger LANGUAGE plpgsql AS
          $$ BEGIN INSERT INTO revisions VALUES (1); RETURN NULL; END $$;
        CREATE TRIGGER revision AFTER UPDATE ON users FOR EACH STATEMENT EXECUTE FUNCTION pg_temp.revision()`);
      await db.query('INSERT INTO account VALUES ($1, $2, $3)', ['feishu', id, 'sso-1']);
      await db.query(
        'INSERT INTO "user" (id,email,"emailVerified") VALUES ($1,$2,false),($3,$4,true)',
        ['sso-1', alias, 'sso-2', 'claimed@example.org'],
      );
      await db.query('INSERT INTO users (sso_user_id,email) VALUES ($1,$2),(NULL,$3)', [
        'sso-1',
        alias,
        'Local@Example.org',
      ]);
      const read = async () =>
        (
          await db.query(`SELECT b.email AS auth, u.email AS hub, b."emailVerified" AS verified
        FROM "user" b JOIN users u ON u.sso_user_id = b.id WHERE b.id = 'sso-1'`)
        ).rows[0];
      for (const claimed of ['claimed@example.org', 'local@example.org']) {
        await backfillFeishuEmail(db, id, claimed);
        expect(await read()).toEqual({ auth: alias, hub: alias, verified: false });
      }
      await backfillFeishuEmail(db, 'unrelated binding', 'available@example.org');
      expect(await read()).toEqual({ auth: alias, hub: alias, verified: false });
      expect((await db.query('SELECT FROM revisions')).rowCount).toBe(0);
      for (const email of [
        'available@example.org',
        'available@example.org',
        'different@example.org',
      ]) {
        await backfillFeishuEmail(db, id, email);
        expect(await read()).toEqual({
          auth: 'available@example.org',
          hub: 'available@example.org',
          verified: false,
        });
      }
      expect((await db.query('SELECT FROM revisions')).rowCount).toBe(1);
      await db.query('UPDATE users SET email = NULL WHERE sso_user_id = $1', ['sso-1']);
      await backfillFeishuEmail(db, id, 'available@example.org');
      expect((await read()).hub).toBe('available@example.org');
    } finally {
      await db.end();
    }
  },
);
