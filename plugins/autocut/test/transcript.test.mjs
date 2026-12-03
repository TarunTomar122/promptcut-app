import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { library } from 'promptcut/plugin-server';
import { hash } from '../layers.mjs';
import routes from '../server.mjs';

/* the Auto edit tab's own code, loaded outside the studio: its one studio import stood in for, its element a plain class */
async function panel(t) {
  const dir = await mkdtemp(join(tmpdir(), 'autocut-ui-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = (await readFile(new URL('../ui.js', import.meta.url), 'utf8'))
    .replace(/^import \{[^}]+\} from 'promptcut\/studio';/m, 'const chat = {}, open = () => {}, openSettings = () => {}, pluginApi = () => ({}), project = () => ({}), toast = () => {};');
  globalThis.HTMLElement ??= class {};
  const file = join(dir, 'ui.mjs');
  await writeFile(file, source);
  return import(pathToFileURL(file).href);
}

const word = (text, start, end) => ({ text, start, end });
const flat = (paras) => paras.map((para) => para.map((run) => (run.cut < 0 ? run.words.map((w) => w.text).join(' ') : `[${run.cut}:${run.words.map((w) => w.text).join(' ') || '·'}]`)).join(' '));

test('the transcript puts each word in the cut its middle falls in, and a cut with no words where it was', async (t) => {
  const { transcriptParas } = await panel(t);
  const words = [word('Um,', 0.2, 0.5), word('so', 0.6, 0.8), word('the', 0.9, 1), word('the', 1.1, 1.2), word('thing', 1.3, 1.6), word('is', 3, 3.2), word('here.', 3.3, 3.7)];
  const cuts = [
    { start: 0.15, end: 0.55, text: 'Um,', reason: 'filler' },
    { start: 0.88, end: 1.05, text: 'the', reason: 'stutter' },
    { start: 1.8, end: 2.6, text: '', reason: 'pause' },
    { start: 5, end: 5.4, text: 'uh', reason: 'filler' },
  ];
  const paras = transcriptParas(words, cuts);
  assert.deepEqual(flat(paras), ['[0:Um,] so [1:the] the thing [2:·] is here. [3:·]']);
  /* a cut never parts from its words: every word appears once, in order */
  assert.deepEqual(paras.flat().flatMap((run) => run.words.map((w) => w.start)), words.map((w) => w.start));
  assert.deepEqual(transcriptParas([], cuts).flat().map((run) => run.cut), [0, 1, 2, 3]);
  assert.ok(transcriptParas(words, []).flat().every((run) => run.cut === -1 && run.words.length === 1));
  assert.deepEqual(transcriptParas([{ text: ' ', start: 0, end: 1 }, { text: 'x', start: 'a', end: 1 }, null], []), []);
});

test('the transcript breaks into paragraphs at sentence ends and long pauses, never inside a cut', async (t) => {
  const { transcriptParas } = await panel(t);
  const words = [];
  let at = 0;
  /* 50 words of one sentence, then a short one after a long pause, then a retake of two sentences */
  for (let i = 0; i < 50; i++) { words.push(word(i === 49 ? 'end.' : 'word', at, at + 0.2)); at += 0.3; }
  at += 1.5;
  words.push(word('Next', at, at + 0.2), word('one.', at + 0.3, at + 0.5));
  at += 3;
  const retake = { start: at - 0.05, end: at + 1.2, text: 'Say it. Say it', reason: 'retake' };
  words.push(word('Say', at, at + 0.2), word('it.', at + 0.3, at + 0.5), word('Say', at + 1.3, at + 1.5), word('it', at + 1.6, at + 1.8));
  words.push(word('Said', at + 1.9, at + 2.1), word('it.', at + 2.2, at + 2.4));
  const paras = transcriptParas(words, [retake]);
  assert.equal(paras.length, 3);
  assert.equal(paras[0].flatMap((run) => run.words).length, 50);
  assert.deepEqual(flat(paras).slice(1), ['Next one.', '[0:Say it.] Say it Said it.']);
});

test('a 10-minute take is laid out quickly', async (t) => {
  const { transcriptParas } = await panel(t);
  const words = Array.from({ length: 1500 }, (_, i) => word(i % 12 === 11 ? 'done.' : 'word', i * 0.4, i * 0.4 + 0.3));
  const cuts = Array.from({ length: 200 }, (_, i) => ({ start: i * 3 - 0.01, end: i * 3 + 0.32, reason: 'filler' }));
  const started = performance.now();
  const paras = transcriptParas(words, cuts);
  assert.ok(performance.now() - started < 100);
  assert.equal(paras.flat().flatMap((run) => run.words).length, 1500);
});

test('GET transcript reads the cut clip\'s words from its saved analysis, and nothing else', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'autocut-transcript-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const film = await library('film');
  const state = JSON.stringify({ version: 1, original: { id: 'take', src: 'take.mp4' }, modules: {},
    analysis: { signature: 'x', words: [word('Hello', 0.1234567, 0.4), word(' ', 0.5, 0.6), word('there.', 0.7, 1.05)] },
    report: { removed: [], duration_before: 2, duration_after: 2 } });
  const pointer = hash(state);
  await mkdir(join(root, '.autocut'));
  await writeFile(join(root, '.autocut', `${pointer}.json`), state);
  await writeFile(join(root, 'film.html'), film.filmHtml({ stage: { w: 320, h: 180 }, tracks: [
    { clips: [{ id: 'take', src: 'take.mp4', time: [0, 2], attrs: { 'data-promptcut-state': pointer } }] },
    { clips: [{ id: 'other', src: 'other.mp4', time: [0, 2], at: 2 }] },
  ] }));
  const before = await readFile(join(root, 'film.html'), 'utf8');
  const endpoints = routes({ project: async () => ({ path: root }), emit: () => {} });
  const get = (query) => endpoints['GET /projects/:id/transcript']({ params: { id: 'p' }, url: new URL(`http://localhost/?${new URLSearchParams(query)}`) });
  assert.deepEqual(await get({ clipId: 'take' }), { clipId: 'take', words: [word('Hello', 0.123, 0.4), word('there.', 0.7, 1.05)] });
  assert.deepEqual(await get({ clipId: 'other' }), { clipId: 'other', words: [] }, 'a clip not cut yet has no words');
  await assert.rejects(get({ clipId: 'missing' }), (error) => (error.status ?? error.statusCode) === 404);
  /* two clips, one of them cut: that one is the talking head, nothing to pick */
  assert.deepEqual((await get({})).clipId, 'take');
  await assert.rejects(get({ clipId: 'take', extra: '1' }), (error) => (error.status ?? error.statusCode) === 400);
  assert.equal(await readFile(join(root, 'film.html'), 'utf8'), before, 'reading the transcript changes nothing');
});

test('the transcript\'s search finds what was typed in its words, across them, whatever the case or punctuation', async (t) => {
  const { findIn, fold } = await panel(t);
  assert.equal(fold('  Don’t, STOP… Café! '), 'dont stop cafe');
  const texts = ['So', 'this', 'is', 'the', 'foot.', 'Um,', 'the', 'foot', 'left', 'leg.', 'Um, the'];
  assert.deepEqual(findIn(texts, 'the foot'), [[3, 4], [6, 7]], 'a phrase over several words, punctuation between them ignored');
  assert.deepEqual(findIn(texts, 'FOOT'), [[4], [7]]);
  assert.deepEqual(findIn(texts, 'um'), [[5], [10]], 'a cut (its words as one) is found as a word is');
  assert.deepEqual(findIn(texts, 'oo'), [[4], [7]], 'inside a word too');
  assert.deepEqual(findIn(texts, 'leg um'), [[9, 10]], 'a match may end inside a cut\'s words');
  assert.deepEqual(findIn(texts, ''), []);
  assert.deepEqual(findIn(texts, ' ,. '), [], 'nothing to look for');
  assert.deepEqual(findIn(texts, 'robot'), []);
  assert.deepEqual(findIn(['', '...', 'a', 'a'], 'a a'), [[2, 3]], 'words with nothing to find in are skipped, not joined');
});

test('the panel\'s tab is called Auto edit, still by the plugin\'s own id', async () => {
  const manifest = JSON.parse(await readFile(new URL('../plugin.json', import.meta.url), 'utf8'));
  assert.equal(manifest.name, 'autocut');
  assert.deepEqual(manifest.extensions['dev.promptcut'].tab, { icon: 'sliders', title: { en: 'Auto edit' } });
});
