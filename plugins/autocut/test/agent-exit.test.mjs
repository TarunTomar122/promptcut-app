import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

test('a CLI that closes stdin before reading the prompt does not take down Studio', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'pc-fast-exit-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  // Node rejects the CLI flags immediately. Force a pending write when the reader exits.
  const program = `
    import { askAgent } from ${JSON.stringify(new URL('../agent.mjs', import.meta.url).href)};
    const { why } = await askAgent('x'.repeat(4 * 1024 * 1024), () => null);
    if (!why?.includes('Claude Code') || !why.includes('Codex')) process.exitCode = 2;
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', program], {
    cwd: home, encoding: 'utf8', timeout: 10000,
    env: { HOME: home, USERPROFILE: home, PATH: process.env.PATH, PROMPTCUT_CLAUDE: process.execPath, PROMPTCUT_CODEX: process.execPath },
  });
  assert.equal(result.status, 0, result.stderr);
});
