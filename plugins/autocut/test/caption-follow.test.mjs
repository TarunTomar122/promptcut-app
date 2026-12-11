import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cuePlain, readVtt, writeVtt } from 'promptcut/kernel/webvtt';
import { library } from 'promptcut/plugin-server';
import { mergeCaptionVtt, timelineCaptionVtt } from '../layers.mjs';

const film = await library('film');
/* three sentences, a pause between: 0–1.5, 2.2–2.8 (cut out at first), 4.2–5.6 */
const words = [
  { start: 0.1, end: 0.6, text: 'Hello' }, { start: 0.7, end: 1.4, text: 'cloud.' },
  { start: 2.2, end: 2.8, text: 'Hidden.' },
  { start: 4.2, end: 4.8, text: 'Then' }, { start: 4.9, end: 5.6, text: 'more.' },
];
const vtt = (clips) => timelineCaptionVtt(film, clips, words, 0, 6, 'quiet');
const plain = (text) => readVtt(text).cues.map((c) => [c.id, cuePlain(c.text), Math.round(c.start * 100) / 100]);

test('a clip pulled longer: the words it shows now get captions, the others keep theirs and their fixes', () => {
  const before = readVtt(vtt([{ id: 'v1', src: 'a.mp4', time: [0, 2] }, { id: 'v2', src: 'a.mp4', at: 2, time: [4, 6] }]));
  assert.deepEqual(before.cues.map((c) => cuePlain(c.text)), ['Hello cloud.', 'Then', 'more.']);
  /* each word carries the time it is said on the film, so word effects can light it then */
  assert.equal(before.cues[0].text, '<00:00:00.100>Hello <00:00:00.700>cloud.');
  assert.equal(before.cues[1].text, '<00:00:02.200>Then');
  /* the person fixed a word; the edit pulled v1 to 3 s and moved what follows (its captions too) 1 s on */
  const there = writeVtt({ ...before, cues: before.cues.map((c, i) => (i === 0 ? { ...c, text: 'Hello Claude.' } : { ...c, start: c.start + 1, end: c.end + 1 })) });
  const fresh = vtt([{ id: 'v1', src: 'a.mp4', time: [0, 3] }, { id: 'v2', src: 'a.mp4', at: 3, time: [4, 6] }]);
  const merged = mergeCaptionVtt(there, fresh, words);
  assert.deepEqual(plain(merged), [['c1', 'Hello Claude.', 0.1], ['c4', 'Hidden.', 2.2], ['c2', 'Then', 3.2], ['c3', 'more.', 3.9]]);
  assert.equal(readVtt(merged).cues[1].settings, before.cues[0].settings);
  /* nothing changes: the same text back */
  assert.equal(mergeCaptionVtt(merged, fresh, words), merged);
});

test('a clip cut shorter: the words gone lose their captions; a caption the person typed stays', () => {
  const full = readVtt(vtt([{ id: 'v1', src: 'a.mp4', time: [0, 6] }]));
  const typed = { id: 'c9', start: 3, end: 3.5, settings: '', text: 'Subscribe!' };
  /* a fixed word does not make a caption typed: it goes with its footage */
  const fixed = full.cues.map((c) => (cuePlain(c.text) === 'Hello cloud.' ? { ...c, text: 'Hallo cloud.' } : c));
  const there = writeVtt({ ...full, cues: [...fixed, typed].sort((a, b) => a.start - b.start) });
  const fresh = vtt([{ id: 'v1', src: 'a.mp4', time: [4, 6], at: 4 }]);
  assert.deepEqual(plain(mergeCaptionVtt(there, fresh, words)).map((c) => c[1]), ['Subscribe!', 'Then', 'more.']);
});

test('pulled longer, then shorter again: the captions of the part cut away go, none left over the words after', () => {
  const short = [{ id: 'v1', src: 'a.mp4', time: [0, 2] }, { id: 'v2', src: 'a.mp4', at: 2, time: [4, 6] }];
  const long = [{ id: 'v1', src: 'a.mp4', time: [0, 3] }, { id: 'v2', src: 'a.mp4', at: 3, time: [4, 6] }];
  const pulled = mergeCaptionVtt(vtt(short), vtt(long), words);
  /* pulled back: the timeline moved the captions after it back by 1 s and left "Hidden." where it was, over "Then" */
  const moved = readVtt(pulled);
  const back = writeVtt({ ...moved, cues: moved.cues.map((c) => (c.start >= 3 ? { ...c, start: c.start - 1, end: c.end - 1 } : c)) });
  const merged = readVtt(mergeCaptionVtt(back, vtt(short), words));
  assert.deepEqual(merged.cues.map((c) => cuePlain(c.text)), ['Hello cloud.', 'Then', 'more.']);
  for (let i = 1; i < merged.cues.length; i++) assert.ok(merged.cues[i].start >= merged.cues[i - 1].end - 0.001, 'no two overlap');
});

test('the same words said twice (a retake): each caption matches one fresh one, a copy left over goes', () => {
  const twice = [{ start: 0.1, end: 1, text: 'Say it.' }, { start: 2, end: 2.9, text: 'Say it.' }];
  const one = timelineCaptionVtt(film, [{ id: 'v', src: 'a.mp4', time: [2, 3] }], twice, 0, 3, 'quiet');
  const there = readVtt(one);
  const doubled = writeVtt({ ...there, cues: [...there.cues, { ...there.cues[0], id: 'c9', start: there.cues[0].start + 0.1 }] });
  assert.equal(readVtt(mergeCaptionVtt(doubled, one, twice)).cues.length, 1);
});

test('captions put in another style keep each word\'s time', async () => {
  const { restyleVtt } = await import('../layers.mjs');
  const quiet = vtt([{ id: 'v1', src: 'a.mp4', time: [0, 2] }]);
  const bold = restyleVtt(quiet, 'bold');
  assert.equal(readVtt(bold).cues[0].text, '<00:00:00.100><c.key>HELLO</c> <00:00:00.700>CLOUD.');
  assert.equal(readVtt(restyleVtt(bold, 'quiet')).cues[0].text, '<00:00:00.100>Hello <00:00:00.700>cloud.');
});
