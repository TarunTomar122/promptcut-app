import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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

test('bundled audio search help and the media skill describe available sources', async () => {
  for (const [verb, prompt] of [['music-search', 'lofi'], ['sfx-search', 'whoosh']]) {
    assert.match(LIBRARY_VERBS[verb].help, /--take <id>/);
    assert.doesNotMatch(LIBRARY_VERBS[verb].help, /get (?:music|sfx)`/);
    const result = await libraryGet(verb, { prompt, limit: '1' });
    assert.equal(result.code, 0);
    assert.doesNotMatch(result.lines.join(' '), /get (?:music|sfx)`|it costs/);
  }
  const music = await libraryGet('music-search', { prompt: 'lofi', limit: '1' });
  assert.match(music.lines.join(' '), /promptcut get music-search --take/);
  const folder = new URL('../../plugins/media/skills/media/', import.meta.url);
  const skill = readFileSync(new URL('SKILL.md', folder), 'utf8');
  const manifest = JSON.parse(readFileSync(new URL('promptcut.json', folder), 'utf8'));
  const guidance = [skill, manifest.summary.en, manifest.details.en].join(' ');
  assert.doesNotMatch(guidance, /voice-over|redraw|--fresh|--model|paid job|in Settings/);
  for (const verb of ['my-media', 'music-search', 'image-search', 'video-search', 'gif-search', 'web-shot']) {
    assert.ok(skill.includes(verb), verb);
  }
});
