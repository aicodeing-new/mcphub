import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

it('accepts the configured Feishu organization and rejects other or unknown organizations', async () => {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ['--import', 'tsx', 'tests/fixtures/feishu-login.mts'],
    { timeout: 20000 },
  );
  expect(stdout).toContain('Feishu login and tenant checks passed');
}, 25000);
