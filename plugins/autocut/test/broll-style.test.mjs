import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { BROLL_STYLES, DEFAULT_BROLL_STYLE, readBrollStyle, withBrollStyle, writeBrollStyle } from '../broll-style.mjs';

test('a project is Punchy until a style is picked, and keeps the one picked', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'promptcut-broll-style-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  assert.equal(await readBrollStyle(root), DEFAULT_BROLL_STYLE);
  await writeBrollStyle(root, 'terminal');
  assert.equal(await readBrollStyle(root), 'terminal');
  assert.deepEqual(BROLL_STYLES.map((s) => s.id), ['punchy', 'notebook', 'swiss', 'desktop', 'terminal']);
});

test('a shot carries its style on its page root; switching replaces it, Punchy takes it away, other overrides stay', () => {
  const base = [{ at: '#label', text: 'Look here' }, { at: ':root', style: { '--x': '10%' } }];
  const swiss = withBrollStyle(base, 'swiss');
  assert.deepEqual(swiss.at(-1), { at: ':root', style: { '--broll-style': 'swiss' } });
  const terminal = withBrollStyle(swiss, 'terminal');
  assert.equal(terminal.filter((o) => o.style?.['--broll-style']).length, 1);
  assert.equal(terminal.at(-1).style['--broll-style'], 'terminal');
  assert.deepEqual(withBrollStyle(terminal, 'punchy'), base);
});
