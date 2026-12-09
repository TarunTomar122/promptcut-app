import { cutPlan, frameAt, isFiller, keptWords, round, wordKey } from './planner.mjs';
import { SAMPLE_RATE, spliceSpeech, transcribe } from './speech.mjs';

const numberWords = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const equivalent = (text) => {
  const word = wordKey(text).replace(/'/g, '');
  if (word === 'claude' || word === 'cloud') return 'claude';
  return numberWords.indexOf(word) >= 0 ? String(numberWords.indexOf(word)) : word;
};
const center = ({ start, end }) => (start + end) / 2;
const sample = (seconds) => Math.round(seconds * SAMPLE_RATE);
/* the audio heard either side of a join (a clipped word shows within a second of it), and the words expected there:
   always well inside what is heard */
const WINDOW = 1.6;
const NEAR = 1.3;
const SEPARATOR = sample(0.65);
/* the sound measured silent this far either side of both edges of a cut, and no word timed there: nothing can have been
   clipped, so the join is not listened to */
const EDGE = 0.12;

/** Binary search: first index in sorted spans where `span[1] >= t`. */
function firstSpanEnd(spans, t) {
  let lo = 0, hi = spans.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (spans[mid][1] < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Binary search: first index in sorted words where `word.start >= t`. */
function firstWordStart(words, t) {
  let lo = 0, hi = words.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (words[mid].start < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

const sortedWordsCache = new WeakMap();
function wordsByStart(words) {
  if (words.length <= 64) return null;
  let cached = sortedWordsCache.get(words);
  if (!cached) {
    let ordered = true;
    for (let i = 1; i < words.length; i++) {
      if (words[i].start < words[i - 1].start) { ordered = false; break; }
    }
    cached = ordered ? words : words.slice().sort((a, b) => a.start - b.start);
    sortedWordsCache.set(words, cached);
  }
  return cached;
}

/** Silent at both edges by the audio itself (`quiet`: the recording's own silences), no word timed at either edge. */
export function clearCut(cut, quiet, words, duration) {
  if (!Array.isArray(quiet) || !quiet.length) return false;
  const silent = (a, b) => {
    const lo = Math.max(0, a), hi = Math.min(duration, b);
    for (let i = firstSpanEnd(quiet, hi); i < quiet.length; i++) {
      if (quiet[i][0] > lo) return false;
      if (quiet[i][1] >= hi) return true;
    }
    return false;
  };
  const indexed = wordsByStart(words);
  const wordless = (a, b) => {
    if (!indexed) return !words.some((word) => word.end > a && word.start < b);
    const startIdx = firstWordStart(indexed, a - 10);
    for (let i = startIdx; i < indexed.length && indexed[i].start < b; i++) {
      if (indexed[i].end > a) return false;
    }
    return true;
  };
  const edge = (at) => at <= 0 || at >= duration || (silent(at - EDGE, at + EDGE) && wordless(at - EDGE, at + EDGE));
  return edge(cut.start) && edge(cut.end);
}

function joins(plan) {
  let removed = 0;
  return plan.removed.map((cut, index) => {
    const join = round(cut.start - removed);
    removed += cut.end - cut.start;
    return { cut, index, join };
  });
}

/** Ordered matches with each observed word used once, breaking ties toward the closest times. */
function align(expected, heard) {
  const count = heard.length;
  const scores = Array.from({ length: expected.length + 1 }, () => new Float64Array(count + 1));
  for (let i = 1; i <= expected.length; i++) {
    for (let j = 1; j <= count; j++) {
      const error = Math.abs(center(expected[i - 1]) - center(heard[j - 1]));
      const match = error <= 0.46 && equivalent(expected[i - 1].text) === equivalent(heard[j - 1].text);
      scores[i][j] = Math.max(scores[i - 1][j], scores[i][j - 1], match ? scores[i - 1][j - 1] + 1 - error : 0);
    }
  }
  const matched = new Set();
  let i = expected.length, j = count;
  while (i && j) {
    const score = scores[i][j];
    if (score === scores[i][j - 1]) j--;
    else if (score === scores[i - 1][j]) i--;
    else { matched.add(expected[--i]); j--; }
  }
  return matched;
}

export function joinIssues(words, plan, heard, targets = joins(plan)) {
  const expected = keptWords(words, plan).filter((word) => !isFiller(word.text));
  const issues = [];
  for (const { cut, index, join } of targets) {
    const before = [];
    if (cut.start > 0) {
      const startIdx = firstWordStart(expected, join - NEAR - 5);
      for (let i = startIdx; i < expected.length; i++) {
        const w = expected[i];
        if (w.start > join + 0.001) break;
        if (w.end <= join + 0.001 && center(w) >= join - NEAR) before.push(w);
      }
      if (before.length > 4) before.splice(0, before.length - 4);
    }
    const after = [];
    if (cut.end < plan.duration_before) {
      const startIdx = firstWordStart(expected, join - 0.001);
      for (let i = startIdx; i < expected.length && after.length < 4; i++) {
        const w = expected[i];
        if (center(w) > join + NEAR) break;
        if (w.start >= join - 0.001) after.push(w);
      }
    }
    const window = [];
    const hStart = firstWordStart(heard, join - WINDOW - 5);
    for (let i = hStart; i < heard.length; i++) {
      const w = heard[i];
      if (center(w) > join + WINDOW) break;
      if (Math.abs(center(w) - join) <= WINDOW) window.push(w);
    }
    const matched = align([...before, ...after], window);
    for (const [side, flank] of [['left', before.slice(-2)], ['right', after.slice(0, 2)]]) {
      const missing = flank.filter((word) => !matched.has(word));
      if (missing.length) issues.push({ index, join, side, expected: missing.map((word) => word.text).join(' ') });
    }
  }
  return issues;
}

/** Batch nearby windows without sending Whisper the uninvolved portions of the edit. */
async function listen(pcm, plan, targets, fades, recognize, tmp, signal) {
  const ranges = [];
  for (const { join } of targets) {
    const start = sample(Math.max(0, join - WINDOW));
    const end = sample(Math.min(plan.duration_after, join + WINDOW));
    const last = ranges.at(-1);
    if (last && start <= last.end) last.end = end;
    else ranges.push({ start, end });
  }
  const edited = spliceSpeech(pcm, plan, fades);
  const size = ranges.reduce((sum, { start, end }) => sum + end - start + SEPARATOR, 0) - SEPARATOR;
  const input = new Int16Array(size);
  let at = 0;
  for (const range of ranges) {
    range.at = at;
    input.set(edited.subarray(range.start, range.end), at);
    at += range.end - range.start + SEPARATOR;
  }
  /* only whether the words are whole is asked: the quick (greedy) search is enough */
  const heard = await recognize(input, tmp, signal, { quick: true });
  return heard.flatMap((word) => {
    const t = sample(center(word));
    const range = ranges.find(({ at, start, end }) => t >= at && t < at + end - start);
    if (!range) return [];
    const offset = (range.start - range.at) / SAMPLE_RATE;
    return [{ ...word, start: word.start + offset, end: word.end + offset }];
  });
}

/** Try a wider keep on each affected flank once. Every cut without enough evidence is restored. */
export async function verifyPlan(initial, words, { pcm, frames, quiet, fades = [0, 0] }, tmp, signal, recognize = transcribe) {
  const checked = initial.removed.length;
  const report = (plan, fixed, clear = 0) => ({ plan, verify: { checked, fixed, restored: checked - plan.removed.length, clear, remaining_issues: [] } });
  if (!checked) return report(initial, 0);
  const inspect = async (plan, targets) => targets.length
    ? joinIssues(words, plan, await listen(pcm, plan, targets, fades, recognize, tmp, signal), targets) : [];
  /* joins silent at both edges need no listening */
  const listened = joins(initial).filter(({ cut }) => !clearCut(cut, quiet, words, initial.duration_before));
  const clear = checked - listened.length;
  const issues = await inspect(initial, listened);
  if (!issues.length) return report(initial, 0, clear);
  const repaired = new Set();
  const candidates = initial.removed.flatMap((cut, index) => {
    const sides = issues.filter((issue) => issue.index === index).map((issue) => issue.side);
    if (!sides.length) return [cut];
    const start = sides.includes('left') ? frameAt(frames, cut.start + 0.055, 'after') : cut.start;
    const end = sides.includes('right') ? frameAt(frames, cut.end - 0.055, 'before') : cut.end;
    if (!(end - start >= 0.075)) return [];
    const next = { ...cut, start, end };
    repaired.add(next);
    return [next];
  });
  const plan = cutPlan(initial.duration_before, candidates);
  const failed = new Set((await inspect(plan, joins(plan).filter(({ cut }) => repaired.has(cut)))).map((issue) => issue.index));
  /* a long pause takes no words: one whose join is not heard clearly keeps more air either side (0.4 s), not the whole
     silence back (a 15 s think left in because a word at its edge was quiet) */
  const accepted = candidates.flatMap((cut, index) => {
    if (!failed.has(index)) return [cut];
    if (cut.reason !== 'pause' || cut.end - cut.start < 2) return [];
    const start = frameAt(frames, cut.start + 0.4, 'after'), end = frameAt(frames, cut.end - 0.4, 'before');
    return end - start >= 1 ? [{ ...cut, start, end }] : [];
  });
  return report(cutPlan(initial.duration_before, accepted), accepted.filter((cut) => repaired.has(cut)).length, clear);
}
