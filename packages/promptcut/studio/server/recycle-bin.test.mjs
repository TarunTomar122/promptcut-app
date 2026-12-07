import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const home = mkdtempSync(join(tmpdir(), 'promptcut-bin-'));
process.env.PROMPTCUT_SHARED_HOME = home;
const { binExpire } = await import('./recycle-bin.mjs');

const put = (id, at, kind = 'project') => {
  const dir = join(home, 'recycle', id);
  mkdirSync(join(dir, 'Film'), { recursive: true });
  writeFileSync(join(dir, 'item.json'), JSON.stringify({ from: '/x/Film', at, kind }));
  return dir;
};

test('projects in the bin over 30 days are deleted for good; newer ones, undated ones and other kinds stay', async (t) => {
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const now = Date.parse('2026-12-07T12:00:00Z');
  const old = put('00000000-0000-4000-8000-000000000001', '2026-11-01T12:00:00Z');
  const recent = put('00000000-0000-4000-8000-000000000002', '2026-11-20T12:00:00Z');
  const undated = put('00000000-0000-4000-8000-000000000003', '');
  const file = put('00000000-0000-4000-8000-000000000004', '2026-10-01T12:00:00Z', 'file');
  await binExpire(now);
  assert.equal(existsSync(old), false);
  assert.equal(existsSync(recent), true);
  assert.equal(existsSync(undated), true);
  assert.equal(existsSync(file), true);
});
