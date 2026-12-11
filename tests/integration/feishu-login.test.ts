import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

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
