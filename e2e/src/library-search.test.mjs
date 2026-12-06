import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LIBRARY_VERBS, findInLibrary, libraryGet, searchLibrary } from '../../packages/promptcut/src/library-search.mjs';

test('bundled library verbs search their catalog offline', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('offline'); });
  assert.equal(findInLibrary('transition', 'cross dissolve')[0]?.item.id, 'transitions/dissolve');
  assert.equal((await searchLibrary('broll', 'terminal')).found[0]?.item.id, 'broll/terminal');
  assert.equal((await searchLibrary('music', 'lofi')).found[0]?.item.cat, 'music');
  assert.equal((await searchLibrary('sticker', 'qwzxv')).found.length, 0);
  assert.ok(LIBRARY_VERBS['look-search']);
  const looks = await libraryGet('look-search', { prompt: 'teal' });
  assert.equal(looks.code, 0);
  assert.match(looks.lines.join(' '), /look-apply/);
  assert.equal(fetch.mock.callCount(), 0);
});
