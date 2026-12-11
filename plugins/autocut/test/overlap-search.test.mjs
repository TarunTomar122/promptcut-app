import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cuePlain, readVtt } from 'promptcut/kernel/webvtt';
import { library } from 'promptcut/plugin-server';
import { cutPlan, spanIndex } from '../planner.mjs';
import { clearCut, joinIssues } from '../verify.mjs';
import { timelineCaptionVtt } from '../layers.mjs';
import { untranscribed } from '../speech.mjs';

/* Whisper's words overlap, and a word can last many seconds: their starts are in order, their ends are not. The fast
   searches must find exactly what a look at every word finds. */

let seed = 7;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
const r3 = (t) => Math.round(t * 1000) / 1000;

/** Words in order of their starts, often overlapping, some lasting up to 20 s. */
function overlapping(n) {
  const words = [];
  let t = rnd();
  for (let i = 0; i < n; i++) {
    const len = rnd() < 0.08 ? 1 + rnd() * 19 : 0.05 + rnd() * 0.6;
    const start = r3(t);
    words.push({ text: `w${i}`, start, end: r3(start + len) });
    t = rnd() < 0.4 ? start + rnd() * len * 0.5 : start + len + rnd() * 1.5;
  }
  return words;
}

test('spanIndex finds the same spans as a look at every one, for overlapping, unordered and untimed spans', () => {
  for (let round = 0; round < 200; round++) {
    let spans = overlapping(5 + Math.floor(rnd() * 200));
    if (round % 4 === 1) spans = spans.slice().sort(() => rnd() - 0.5);
    if (round % 4 === 2) spans = spans.map((w) => (rnd() < 0.1 ? { ...w, start: w.end, end: w.start } : w));
    if (round % 8 === 3) spans[Math.floor(rnd() * spans.length)].end = Number.NaN;
    const index = spanIndex(spans);
    const last = Math.max(...spans.map((w) => w.end).filter(Number.isFinite));
    for (let q = 0; q < 60; q++) {
      const a = r3(rnd() * (last + 4) - 2);
      const b = q % 5 === 0 ? a : r3(a + rnd() * 6);
      const linear = spans.flatMap((w, i) => (Math.max(w.start, w.end) >= a && Math.min(w.start, w.end) <= b ? [i] : []));
      const found = index.near(a, b);
      if (spans.some((w) => Number.isNaN(w.start) || Number.isNaN(w.end))) {
        for (const i of linear) assert.ok(found.includes(i));
      } else assert.deepEqual(found, linear);
      assert.deepEqual(found, found.slice().sort((x, y) => x - y));
    }
  }
});

test('clearCut matches the old look at every word on random overlapping words', () => {
  /* the old way, word by word and silence by silence */
  const before = (cut, quiet, words, duration) => {
    if (!Array.isArray(quiet) || !quiet.length) return false;
    const silent = (a, b) => quiet.some(([from, to]) => from <= Math.max(0, a) && to >= Math.min(duration, b));
    const wordless = (a, b) => !words.some((word) => word.end > a && word.start < b);
    const edge = (at) => at <= 0 || at >= duration || (silent(at - 0.12, at + 0.12) && wordless(at - 0.12, at + 0.12));
    return edge(cut.start) && edge(cut.end);
  };
  let clear = 0;
  for (let round = 0; round < 100; round++) {
    const words = overlapping(80 + Math.floor(rnd() * 120));
    const duration = Math.ceil(Math.max(...words.map((w) => w.end))) + 2;
    /* silences in the gaps between words and over some words, in order and apart */
    const quiet = [];
    for (let t = rnd(); t < duration; t += 0.6 + rnd() * 2) {
      const end = r3(Math.min(duration, t + 0.2 + rnd() * 1.5));
      quiet.push([r3(t), end]);
      t = end;
    }
    const index = spanIndex(words);
    for (const [a, b] of quiet) {
      const cut = { start: r3(a + 0.13), end: r3(b - 0.13) };
      const old = before(cut, quiet, words, duration);
      assert.equal(clearCut(cut, quiet, words, duration, index), old);
      assert.equal(clearCut(cut, quiet, words, duration), old);
      if (old) clear++;
    }
  }
  assert.ok(clear > 0);
});

test('a long word over a cut keeps the join listened to', () => {
  /* more than 64 words, one lasting 12 s over the cut at 11 s: the cut is not clear */
  const words = [{ text: 'long', start: 0, end: 12 }, ...Array.from({ length: 70 }, (_, i) => ({ text: `w${i}`, start: 13 + i, end: 13.4 + i }))];
  assert.equal(clearCut({ start: 10.8, end: 11.2 }, [[10.5, 11.5]], words, 90), false);
});

test('a join checks the word after it even when a long word comes first', () => {
  /* after the cut: a long word (its middle far off) starts first, then the short word right at the join */
  const words = [{ text: 'alpha', start: 0, end: 1 }, { text: 'long', start: 2.1, end: 6 }, { text: 'beta', start: 2.2, end: 2.5 }];
  const plan = cutPlan(8, [{ start: 1.2, end: 2, text: '', reason: 'pause' }]);
  const issues = joinIssues(words, plan, [{ text: 'alpha', start: 0, end: 1 }]);
  assert.deepEqual(issues, [{ index: 0, join: 1.2, side: 'right', expected: 'beta' }]);
});

test('a clip over the middle of a long word captions it', async () => {
  const film = await library('film');
  const words = [{ text: 'Hello', start: 0, end: 10 }, { text: 'there', start: 1, end: 1.2 }, { text: 'again.', start: 12, end: 12.5 }];
  const text = timelineCaptionVtt(film, [{ id: 'v', src: 'a.mp4', time: [4, 8] }], words, 0, 13, 'quiet');
  assert.deepEqual(readVtt(text).cues.map((cue) => cuePlain(cue.text)), ['Hello']);
});

test('untranscribed finds the same holes as the old cut of each stretch word by word', () => {
  const r3x = (t) => Math.round(t * 1000) / 1000;
  /* the old way */
  const before = (words, quiet, duration, { min = 0.9, join = 0.6 } = {}) => {
    const voiced = [];
    let at = 0;
    for (const [a, b] of quiet) {
      if (a > at) voiced.push([at, a]);
      at = Math.max(at, b);
    }
    if (at < duration) voiced.push([at, duration]);
    const spoken = words.map((w) => [w.start - 0.3, w.end + 0.3]);
    const holes = [];
    for (const [a, b] of voiced) {
      let pieces = [[a, b]];
      for (const [x, y] of spoken) {
        if (y <= a || x >= b) continue;
        pieces = pieces.flatMap(([p, q]) => (y <= p || x >= q ? [[p, q]] : [[p, x], [y, q]].filter(([u, v]) => v - u > 0.05)));
      }
      for (const piece of pieces) {
        const last = holes.at(-1);
        if (last && piece[0] - last.end < join && !words.some((w) => w.start < piece[0] && w.end > last.end)) {
          last.end = piece[1];
          last.voiced += piece[1] - piece[0];
        } else holes.push({ start: piece[0], end: piece[1], voiced: piece[1] - piece[0] });
      }
    }
    return holes.filter((hole) => hole.voiced >= min).map(({ start, end }) => [r3x(start), r3x(end)]);
  };
  let found = 0;
  for (let round = 0; round < 300; round++) {
    const words = overlapping(10 + Math.floor(rnd() * 120)).map((w) => (rnd() < 0.1 ? { ...w, start: r3(w.start + 1 + rnd() * 3), end: r3(w.end + 1 + rnd() * 3) } : w));
    if (round % 5 === 0) words.sort(() => rnd() - 0.5);
    const duration = Math.ceil(Math.max(...words.map((w) => w.end))) + 3;
    const quiet = [];
    for (let t = rnd(); t < duration;) {
      const end = Math.min(duration, t + (rnd() < 0.2 ? rnd() * 0.06 : 0.05 + rnd() * 2));
      quiet.push([r3(t), r3(end)]);
      t = end + (rnd() < 0.2 ? rnd() * 0.06 : rnd() * 3);
    }
    const options = { min: round % 2 ? 0.9 : 0.05, join: rnd() * 1.2 };
    const old = before(words, quiet, duration, options);
    assert.deepEqual(untranscribed(words, quiet, duration, options), old);
    found += old.length;
  }
  assert.ok(found > 0);
});
