import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { builtInRoot, fetchLibrary, libraryIndex } from './library.mjs';

test('the asset catalog requires bundled files and never fetches missing parts', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'pc-bundled-library-'));
  const previous = process.env.PROMPTCUT_BUILT_IN_LIBRARY;
  process.env.PROMPTCUT_BUILT_IN_LIBRARY = root;
  t.after(() => {
    if (previous === undefined) delete process.env.PROMPTCUT_BUILT_IN_LIBRARY;
    else process.env.PROMPTCUT_BUILT_IN_LIBRARY = previous;
    rmSync(root, { recursive: true, force: true });
  });
  const network = t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected network'); });
  mkdirSync(join(root, 'music'));
  writeFileSync(join(root, 'music/local.m4a'), 'local bytes');
  writeFileSync(join(root, 'index.json'), JSON.stringify({ version: 1, items: [
    { id: 'music/local.m4a', cat: 'music', kind: 'sound', group: 'tracks' },
    { id: 'music/missing.m4a', cat: 'music', kind: 'sound', group: 'tracks' },
    { id: 'effects/missing', cat: 'effect', kind: 'page', group: 'effects', src: 'missing.html' },
    { id: 'music/no-preview.m4a', cat: 'music', kind: 'sound', group: 'tracks', sample: 'missing.m4a' },
  ] }));
  writeFileSync(join(root, 'music/no-preview.m4a'), 'local bytes');
  assert.equal(builtInRoot(), root);
  assert.deepEqual(libraryIndex().items.map(({ id }) => id), ['music/local.m4a']);
  assert.equal(await fetchLibrary('music/local.m4a'), join(root, 'music/local.m4a'));
  assert.equal(await fetchLibrary('music/missing.m4a'), null);
  assert.equal(await fetchLibrary('models/missing.onnx'), null);
  assert.equal(await fetchLibrary('../package.json'), null);
  assert.equal(network.mock.callCount(), 0);
});
