import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readVtt, cuePlain } from 'promptcut/kernel/webvtt';
import * as film from '../../film/index.mjs';
import { hearTrims, planStretches, wordsInTrim, MERGE_GAP } from '../caption-hearing.mjs';
import { makeCaptions } from '../track-speech.mjs';
import { measureSpeech, round } from '../planner.mjs';
import { pieceEdges, SAMPLE_RATE } from '../speech.mjs';

/* A pretend world: recordings are lists of words at source times. `read` makes real 16 kHz samples (voiced where a
   word is said, a quiet room elsewhere), so the quiet spans come from the real measure. `listen` is a deterministic
   stand-in for Whisper: it hears the words whose middle is in the audio it gets, timed from that audio's start, and
   (as Whisper does) passes over a line said a second time in the same audio. */
function world(recordings) {
  const origin = new Map();
  const calls = [];
  const read = async (src, from, length) => {
    const pcm = new Int16Array(Math.round(length * SAMPLE_RATE));
    for (let i = 0; i < pcm.length; i++) pcm[i] = (i * 7919) % 41 - 20;
    for (const w of recordings[src]) {
      const a = Math.max(0, Math.round((w.start - from) * SAMPLE_RATE)), b = Math.min(pcm.length, Math.round((w.end - from) * SAMPLE_RATE));
      for (let i = a; i < b; i++) pcm[i] = Math.round(9000 * Math.sin(i / 3));
    }
    origin.set(pcm.buffer, { src, from });
    return { pcm, ...measureSpeech(pcm) };
  };
  const listen = async (pcm) => {
    const { src, from } = origin.get(pcm.buffer);
    const start = round(from + pcm.byteOffset / 2 / SAMPLE_RATE), length = pcm.length / SAMPLE_RATE;
    const pieces = pieceEdges(length, measureSpeech(pcm).quiet);
    /* Whisper hears in 30 s windows: a short trim still costs a whole one */
    calls.push({ src, start, length, pieces: pieces.length, windows: pieces.reduce((n, [a, b]) => n + Math.ceil((b - a) / 30), 0) });
    const said = new Map();
    const out = [];
    for (const w of recordings[src]) {
      const mid = (w.start + w.end) / 2;
      if (mid < start || mid >= start + length) continue;
      if (w.line && (said.get(w.line) ?? w.take) !== w.take) continue;
      if (w.line) said.set(w.line, w.take);
      out.push({ text: w.text, start: round(Math.max(0, w.start - start)), end: round(Math.min(length, w.end - start)) });
    }
    return out;
  };
  return { read, listen, calls };
}

/* the old way: every trim heard on its own */
async function eachAlone(items, { read, listen }) {
  const out = [];
  for (const item of items) {
    const { pcm, quiet } = await read(item.src, item.from, item.length);
    out.push(await listen(pcm, { quiet }));
  }
  return out;
}

/* nine recordings of talk, sentences of 0.3 s words with pauses between, trimmed as the natural pace would */
function recordedDay(files = 9, seconds = 110) {
  let seed = 7;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const recordings = {}, items = [];
  let at = 0;
  for (let f = 0; f < files; f++) {
    const src = `assets/take-${f + 1}.mp4`;
    const words = [];
    let t = 0.4;
    while (t < seconds - 4) {
      const count = 4 + Math.floor(rand() * 9);
      for (let k = 0; k < count; k++) { words.push({ text: `w${f}-${words.length}`, start: round(t), end: round(t + 0.3) }); t += 0.42; }
      t += 0.5 + rand() * 1.8;
    }
    recordings[src] = words;
    /* the pauses longer than 1.4 s come out, 0.17 s kept each side: what Cuts leaves on the timeline */
    let from = 0;
    const cut = (to) => { items.push({ src, from: round(from), length: round(to - from), at: round(at) }); at += to - from; };
    for (let i = 1; i < words.length; i++) {
      const gap = words[i].start - words[i - 1].end;
      if (gap > 1.4) { cut(words[i - 1].end + 0.17); from = words[i].start - 0.17; }
    }
    cut(Math.min(seconds, words.at(-1).end + 0.5));
  }
  return { recordings, items };
}

test('a trimmed day of nine recordings: the same words as hearing each trim, in a few runs', async () => {
  const { recordings, items } = recordedDay();
  assert.ok(items.length >= 60, `expected a realistic number of trims, got ${items.length}`);
  const before = world(recordings), after = world(recordings);
  const alone = await eachAlone(items, before);
  const { words, runs } = await hearTrims(items, after);
  assert.deepEqual(words, alone);
  const piecesBefore = before.calls.reduce((n, c) => n + c.pieces, 0);
  const piecesAfter = after.calls.reduce((n, c) => n + c.pieces, 0);
  const windows = (calls) => calls.reduce((n, c) => n + c.windows, 0);
  const heard = (calls) => calls.reduce((n, c) => n + c.length, 0).toFixed(0);
  console.log(`  ${items.length} trims from 9 files: model runs ${piecesBefore} → ${piecesAfter}; ` +
    `30 s windows ${windows(before.calls)} → ${windows(after.calls)}; audio heard ${heard(before.calls)} s → ${heard(after.calls)} s; stretches ${runs.stretches}, heard again ${runs.again}`);
  assert.equal(runs.again, 0);
  assert.ok(piecesAfter <= 9 * 2 && piecesAfter * 4 < piecesBefore);
});

test('stretches: close trims of one recording join, far ones and other recordings do not', () => {
  const items = [
    { src: 'a', from: 0, length: 2 }, { src: 'b', from: 0, length: 2 }, { src: 'a', from: 2.5, length: 2 },
    { src: 'a', from: 4.5 + MERGE_GAP + 0.01, length: 1 }, { src: 'a', from: 1, length: 1 }, { src: 'a', from: 9, length: 0 },
  ];
  assert.deepEqual(planStretches(items), [
    { src: 'a', from: 0, to: 4.5, members: [0, 4, 2] },
    { src: 'b', from: 0, to: 2, members: [1] },
    { src: 'a', from: 7.51, to: 8.51, members: [3] },
  ]);
  /* a stretch is capped in length */
  assert.equal(planStretches([{ src: 'a', from: 0, length: 600 }, { src: 'a', from: 600, length: 600 }], { max: 900 }).length, 2);
});

test('a word goes to the trim its middle is in, kept inside the trim; a word in a cut-out gap goes nowhere', () => {
  const words = [{ text: 'edge', start: 0.9, end: 1.3 }, { text: 'gone', start: 1.6, end: 1.9 }, { text: 'next', start: 2.4, end: 2.7 }];
  assert.deepEqual(wordsInTrim(words, 10, { from: 10, length: 1.2 }), [{ text: 'edge', start: 0.9, end: 1.2 }]);
  assert.deepEqual(wordsInTrim(words, 10, { from: 12.2, length: 1 }), [{ text: 'next', start: 0.2, end: 0.5 }]);
});

test('the same trim twice and overlapping trims are heard once, and each gets its words', async () => {
  const recordings = { 'a.mp4': [{ text: 'one', start: 0.5, end: 0.8 }, { text: 'two', start: 1.5, end: 1.8 }, { text: 'three', start: 3, end: 3.3 }] };
  const items = [{ src: 'a.mp4', from: 0, length: 2 }, { src: 'a.mp4', from: 0, length: 2 }, { src: 'a.mp4', from: 1, length: 3 }];
  const w = world(recordings);
  const { words } = await hearTrims(items, w);
  assert.equal(w.calls.length, 1);
  assert.deepEqual(words.map((list) => list.map((x) => x.text)), [['one', 'two'], ['one', 'two'], ['two', 'three']]);
  assert.deepEqual(words[2][0], { text: 'two', start: 0.5, end: 0.8 });
});

test('a kept take after a cut-out take said the same: heard again on its own, not lost', async () => {
  /* the line said at 1–2.6 s was cut out; the same line at 3–4.6 s was kept. Heard together Whisper skips it */
  const line = (t0) => ['so', 'here', 'is', 'the', 'plan'].map((text, i) => ({ text, start: round(t0 + i * 0.32), end: round(t0 + i * 0.32 + 0.28), line: 'plan', take: t0 }));
  const recordings = { 'a.mp4': [{ text: 'hi', start: 0.2, end: 0.6 }, ...line(1), ...line(3), { text: 'bye', start: 5, end: 5.4 }] };
  const items = [{ src: 'a.mp4', from: 0, length: 0.8 }, { src: 'a.mp4', from: 2.9, length: 2.8 }];
  const w = world(recordings);
  const { words, runs } = await hearTrims(items, w);
  assert.equal(runs.again, 1);
  assert.deepEqual(words.map((list) => list.map((x) => x.text)), [['hi'], ['so', 'here', 'is', 'the', 'plan', 'bye']]);
  assert.deepEqual(words, await eachAlone(items, world(recordings)));
});

test('stopped between stretches: it stops, nothing more is heard', async () => {
  const { recordings, items } = recordedDay(3, 40);
  const w = world(recordings);
  const stop = new AbortController();
  await assert.rejects(hearTrims(items, { ...w, signal: stop.signal, onStretch: () => stop.abort() }), { name: 'AbortError' });
  assert.equal(w.calls.length, 1);
});

test('captions for a cut timeline: one file, words placed on the timeline, muted and switched-off clips silent', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'pc-caption-hearing-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { recordings, items } = recordedDay(2, 30);
  const clips = items.map((c, i) => ({ id: 'v' + i, src: c.src, at: c.at, time: [c.from, round(c.from + c.length)] }));
  clips[1] = { ...clips[1], volume: 0 };
  clips[2] = { ...clips[2], disabled: true };
  const w = world(recordings);
  const src = await makeCaptions(root, film, clips, 'quiet', new AbortController().signal, w);
  assert.match(src, /^captions\/auto-[a-f0-9]+\.vtt$/);
  const cues = readVtt(await readFile(join(root, src), 'utf8')).cues;
  const text = cues.map((c) => cuePlain(c.text)).join(' ').split(/\s+/);
  const expected = (await eachAlone(items, world(recordings))).flatMap((list, i) => (i === 1 || i === 2 ? [] : list.map((x) => x.text)));
  assert.deepEqual(text, expected);
  /* the first word of the fourth clip is shown when that clip plays */
  const fourth = (await eachAlone([items[3]], world(recordings)))[0][0];
  assert.ok(cues.some((c) => Math.abs(c.start - (items[3].at + fourth.start)) < 0.002));
  assert.ok(w.calls.length <= 3, `runs: ${w.calls.length}`);
  assert.deepEqual(await readdir(join(root, 'captions')), [src.slice('captions/'.length)]);
});

test('no speech anywhere: the same refusal as before, no captions written', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'pc-caption-hearing-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const w = world({ 'a.mp4': [] });
  await assert.rejects(makeCaptions(root, film, [{ id: 'v', src: 'a.mp4', time: [0, 3] }, { id: 'w', src: 'a.mp4', at: 3, time: [4, 6] }], 'quiet', new AbortController().signal, w),
    { message: 'No speech was found on the main track.' });
  await assert.rejects(readdir(join(root, 'captions')));
});
