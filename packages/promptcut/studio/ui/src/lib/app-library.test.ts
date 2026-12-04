import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clockOf, energyOf, filmOfFolder, filmTitle, matches, moodOf, styleOf, trackName } from './app-library.ts';

test('a pack file is read as Artist - Title, its energy as one of three', () => {
  assert.deepEqual(trackName('HoliznaCC0 - A Small Town On Pluto (Composed).mp3'), { title: 'A Small Town On Pluto (Composed)', artist: 'HoliznaCC0' });
  assert.deepEqual(trackName('Untitled.m4a'), { title: 'Untitled', artist: null });
  assert.deepEqual([energyOf('low'), energyOf('Medium'), energyOf('high'), energyOf(undefined)], [1, 2, 3, null]);
  assert.deepEqual([1, 2, 3, 4, 5].map(energyOf), [1, 1, 2, 3, 3]);
  assert.equal(styleOf('Lo-fi hip-hop by HoliznaCC0.'), 'Lo-fi hip-hop');
  assert.equal(moodOf('Hip-Hop & Boom Bap'), 'upbeat');
});

test('a film of archive footage: its title as people say it, its year apart', () => {
  assert.deepEqual(filmOfFolder('Desert Empire (Part I) (1948)'), { title: 'Desert Empire (Part I)', year: 1948 });
  assert.deepEqual(filmOfFolder('Manhattan Waterfront'), { title: 'Manhattan Waterfront', year: null });
  assert.equal(filmTitle('Adventures of Junior Raindrop, The (1948)'), 'The Adventures of Junior Raindrop');
  assert.equal(filmTitle('WRIGHT BROTHERS ON HUFFMAN PRAIRIE (1988)'), 'Wright Brothers On Huffman Prairie');
  assert.equal(filmTitle('NASA KSNN - Sand Research (2001)'), 'NASA KSNN - Sand Research');
  assert.equal(clockOf(2000), '2.0 s');
  assert.equal(clockOf(125_976), '2:05');
  assert.ok(matches('wright 1988', 'Wright Brothers on Huffman Prairie', '1988'));
  assert.ok(!matches('jazz', 'Ambient'));
});
