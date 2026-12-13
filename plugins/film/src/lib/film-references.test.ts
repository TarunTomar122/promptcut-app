/**
 * The film's things as references (film-references.ts): what the agent is told of each, its pill, its card, its link
 * and its id are what the app's chat made of them itself when Studio made them (lib/own-references then).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { addPluginWords, lookup } from 'promptcut/studio';
import { FILM_OWNER, filmCommandOfRef, filmFactsOf, filmReference, filmRefOf, filmSelection, type FilmRef } from './film-references.ts';

/* the film library's words, as its page module brings them */
const i18n = new URL('../../i18n/', import.meta.url);
addPluginWords('film', Object.fromEntries(readdirSync(i18n).map((name) => [`../i18n/${name}`, JSON.parse(readFileSync(new URL(name, i18n), 'utf8'))])));

const stage = { w: 1920, h: 1080 };
const frame = (ms: number) => ({ src: `/api/projects/p1/media?what=frame&path=film.html&ms=${ms}&w=1280`, stage });
const clip: FilmRef = { kind: 'clip', id: 's3', loc: 'film.html#0.2', label: 'Title', clipKind: 'mg', src: 's3.html', start: 13.6, end: 18.2, track: 0, in: 2, speed: 1 };
const region: FilmRef = { kind: 'region', time: 15.4, box: { x: 576, y: 216, w: 730.4, h: 594 }, clipIds: ['s3'], texts: ['Promptcut'], image: { ...frame(15400), crop: { x: 576, y: 216, w: 730, h: 594 } } };
const moment: FilmRef = { kind: 'time', time: 15.4, image: frame(15400) };
const range: FilmRef = { kind: 'range', start: 12.6, end: 17.2, clipIds: ['s3', 's3-logo', 'l3'], image: frame(12600) };
const layer: FilmRef = { kind: 'layer', label: 'h1', loc: 'film.html#0.2', clipId: 's3', text: 'Sample\n  Film', tag: 'h1', time: 15.4, box: { x: 600, y: 300, w: 700, h: 120 }, source: 's3.html:42' };
const track: FilmRef = { kind: 'track', track: 1, label: 'V1', clipIds: ['v1', 'v2'] };

test('what the agent is told of each, and its link, as the chat told it', () => {
  const lines = [clip, region, moment, range, layer, track].map((ref) => {
    const r = filmReference(ref, stage);
    return `${r.link ? `(${r.link}) ` : ''}${r.facts}`;
  });
  assert.deepEqual(lines, [
    '(film.html#s3) clip `s3` (s3.html) · track 0 · 13.600–18.200 s of the film · in 2.000 s · speed 1 · film.html#0.2',
    '(film.html#t=15.4&xywh=576,216,730.4,594) region of the picture at 15.400 s in the 1920x1080 stage · clips s3 · words: "Promptcut"',
    '(film.html#t=15.4) moment 15.400 s',
    '(film.html#t=12.6,17.2) range 12.600–17.200 s, marked by hand: a guide to where, not exact edges · clips s3, s3-logo, l3',
    '(film.html#t=15.4&xywh=600,300,700,120) layer <h1> "Sample Film" in clip `s3` at 15.400 s · x=600 y=300 w=700 h=120 in the 1920x1080 stage · source s3.html:42 · film.html#0.2',
    'track 1 "V1" · clips v1, v2',
  ]);
  /* a box's stage comes from its picture when none is given */
  assert.match(filmReference(region).facts, /at 15\.400 s in the 1920x1080 stage/);
  assert.equal(filmFactsOf({ kind: 'clip', id: null, loc: null, label: 'Intro "a"', clipKind: 'video', src: null, start: 0, end: 2 }), 'clip "Intro \\"a\\"" · 0.000–2.000 s of the film');
});

test('its pill: the words, the mark and colour of what it is, its picture; its own thing rides along without the picture', () => {
  const r = filmReference(region);
  assert.deepEqual([r.owner, r.kind, r.label, r.detail, r.icon, r.tone], [FILM_OWNER, 'region', 'Promptcut', undefined, 'crop', '#4c97ea']);
  assert.equal(FILM_OWNER, 'cut');
  assert.deepEqual(r.image, region.image);
  assert.deepEqual(filmRefOf({ ...JSON.parse(JSON.stringify(r)), image: undefined }), { kind: 'region', time: 15.4, box: region.kind === 'region' ? region.box : null, clipIds: ['s3'], texts: ['Promptcut'] });
  assert.equal(filmReference(range).label, '12.6–17.2 s');
  assert.deepEqual([filmReference(clip).detail, filmReference(clip).icon, filmReference(clip).tone], [undefined, 'shapes', 'var(--clip-page)']);
  assert.deepEqual([filmReference({ ...clip, clipKind: 'video' }).icon, filmReference({ ...clip, clipKind: 'music' }).tone], ['video', 'var(--clip-audio)']);
  assert.equal(filmReference(track).icon, 'rows');
  assert.equal(filmReference(moment).label, '0:15.4');
  /* a reference of another kind than the film's is not taken for one; the owner a plugin gives is kept */
  assert.equal(filmRefOf({ kind: 'file', data: { kind: 'file', path: 'a.png' } }), null);
  assert.equal(filmReference(moment, null, 'screening').owner, 'screening');
});

test('its card lists its facts, in the person\'s language (the film library\'s words)', () => {
  const card = filmReference(layer).card!;
  assert.equal(card.title, 'Layer');
  assert.deepEqual(card.rows, [['Element', '<h1>'], ['Words', '“Sample Film”'], ['Clip', 's3'], ['At', '0:15.4'], ['Box', 'x=600 y=300 w=700 h=120'], ['Source', 's3.html:42']]);
  for (const language of ['zh-CN', 'ja', 'ko', 'es'] as const) {
    assert.deepEqual([lookup('plugin.film.references.title.layer', language), lookup('plugin.film.references.words', language)], ['Layer', 'Words']);
  }
});

test('a subtitle line, or words picked in it: its span, words, language and number; another thing than a range of its span', () => {
  const line: FilmRef = { kind: 'subtitle', start: 12.4, end: 15.1, text: 'the quick brown fox', index: 7, image: frame(13750) };
  const words: FilmRef = { kind: 'subtitle', start: 12.7, end: 13.7, text: '敏捷的棕色', lang: 'zh', words: [{ text: 'quick', start: 12.7, end: 13.1 }] };
  assert.deepEqual([filmReference(line).link, filmReference(line).facts], ['film.html#t=12.4,15.1', 'subtitle 12.400–15.100 s "the quick brown fox" · line 7']);
  assert.equal(filmReference(words).facts, 'subtitle 12.700–13.700 s "敏捷的棕色" (zh)');
  assert.equal(filmReference({ kind: 'subtitle', start: 12.4, end: 15.1, text: 'a line far longer than any pill has room for, said slowly' }).label, 'a line far longer than any pill has roo…');
  assert.notEqual(filmReference(words).id, filmReference(line).id);
  assert.notEqual(filmReference(line).id, filmReference({ kind: 'range', start: 12.4, end: 15.1, clipIds: [] }).id);
  assert.deepEqual(filmReference(words).card!.rows, [['Words', '“敏捷的棕色”'], ['Span', '12.70–13.70 s'], ['Language', 'zh']]);
});

test('one pill for one thing: the same thing pointed at again has the same id, another has another', () => {
  const same = (a: FilmRef, b: FilmRef) => filmReference(a).id === filmReference(b).id;
  assert.equal(same(clip, { ...clip, loc: 'film.html#1.0', image: frame(0) }), true, 'a clip by its id, wherever it is now');
  assert.equal(same(clip, { ...clip, id: 's4' }), false);
  assert.equal(same({ ...clip, id: null, loc: null }, { ...clip, id: null, loc: null, start: 20, end: 21 }), false);
  assert.equal(same(layer, { ...layer, time: 16, box: undefined }), true, 'a layer by its clip and its place in the page');
  assert.equal(same(layer, { ...layer, loc: 'film.html#0.3' }), false);
  assert.equal(same(layer, { ...layer, clipId: 's4' }), false);
  assert.equal(same(region, { ...region, box: { x: 576.2, y: 216, w: 730.4, h: 594 } }), true, 'a region drawn again a hair apart');
  assert.equal(same(region, { ...region, time: 15.5 }), false);
  assert.equal(same(moment, { kind: 'time', time: 15.4 }), true);
  assert.equal(same(range, { ...range, end: 17.3 }), false);
  assert.equal(same(track, { ...track, label: 'other' }), true);
  const line: FilmRef = { kind: 'subtitle', start: 1, end: 2.5, text: 'Hello' };
  assert.equal(same(line, { ...line, text: 'Hel' }), true);
  assert.equal(same(line, { ...line, lang: 'ja' }), false);
  assert.equal(same(clip, layer), false, 'a clip and a layer of it are two things');
});

test('pressed, each goes where it is, as the chat sent it before', () => {
  assert.deepEqual(filmCommandOfRef(clip), { type: 'select-clip', id: 's3', loc: 'film.html#0.2', seek: true });
  assert.deepEqual(filmCommandOfRef({ ...layer, box: undefined }), { type: 'select-clip', id: 's3', loc: 'film.html#0.2', seek: true });
  assert.deepEqual(filmCommandOfRef(layer), { type: 'show-box', time: 15.4, box: { x: 600, y: 300, w: 700, h: 120 } });
  assert.deepEqual(filmCommandOfRef(track), { type: 'show-track', track: 1 });
  assert.deepEqual(filmCommandOfRef({ kind: 'subtitle', start: 1, end: 2, text: 'a' }), { type: 'show-subtitle', start: 1, end: 2 });
});

test('what is selected: its things, the range marked and the moment, each a reference of the film', () => {
  const selected = filmSelection('p1', { time: 3, refs: [clip], range: { start: 1, end: 2 }, stage });
  assert.deepEqual([selected.projectId, selected.refs.map((r) => r.id), selected.range?.link, selected.moment.link, selected.moment.image],
    ['p1', ['film.html#s3'], 'film.html#t=1,2', 'film.html#t=3', { viewer: true }]);
  assert.equal(filmSelection('p1', { time: 0, refs: [] }).range, null);
});

test('a spot gives chat a bounded section without changing hand-marked ranges', () => {
  const bounded = filmReference({ ...range, bounded: true });
  assert.match(bounded.facts ?? '', /12.600–17.200 s, keep edits inside this section/);
  assert.doesNotMatch(bounded.facts ?? '', /marked by hand/);
  assert.equal(bounded.link, filmReference(range).link);
  assert.equal(filmReference({ ...range, bounded: true, start: 3.1, end: 8.05 }).label, '3.1–8.05 s');
  assert.equal(filmReference({ ...range, bounded: true, start: 3.1, end: 3.125 }).label, '3.1–3.125 s');
});
