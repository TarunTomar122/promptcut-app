// All times here are source seconds, relative to the start of the selected trim.
export const PACES = Object.freeze({
  loose: { minPause: 0.95, pause: 0.57, sentence: 0.68 },
  natural: { minPause: 0.60, pause: 0.34, sentence: 0.48 },
  tight: { minPause: 0.42, pause: 0.22, sentence: 0.30 },
});

const FILLER = /^(?:um+|uh+|ah+|er+|erm+|hm+|mm+)$/;
const EMPHASIS = new Set(['had', 'that', 'very', 'really', 'so', 'no', 'yes', 'never']);
const SENTENCE = /[.!?]["')\]]*$/;
const RESTART = /[,;:…—–-]["')\]]*$/;
const PAD = 0.055;
const MIN_CUT = 0.075;
const QUIET_WINDOW = 0.023;

export const round = (t) => Math.round(t * 1000) / 1000;
export const wordKey = (word) => word.toLowerCase().replace(/’/g, "'").replace(/[^\p{L}\p{N}']/gu, '');
export const isFiller = (word) => FILLER.test(wordKey(word));

function wordCuts(words) {
  const keys = words.map((w) => wordKey(w.text));
  const marked = new Map();
  for (let i = 0; i < words.length; i++) {
    if (isFiller(words[i].text)) marked.set(i, 'filler');
    const next = words[i + 1];
    if (!next || !keys[i]) continue;
    const gap = next.start - words[i].end;
    const prefix = /[-–—]$/.test(words[i].text) && keys[i + 1]?.startsWith(keys[i]) && keys[i + 1] !== keys[i];
    if (gap < 0.36 && (prefix || (keys[i] === keys[i + 1] && !EMPHASIS.has(keys[i]) && !SENTENCE.test(words[i].text)))) {
      marked.set(i, 'stutter');
    }
    if (/^i,$/i.test(words[i].text)) {
      const restart = words.slice(i + 1, i + 5).findIndex((word) => wordKey(word.text) === 'i');
      if (restart > 0 && words[i + 1 + restart].start - words[i].end < 1.8 &&
        !words.slice(i + 1, i + 1 + restart).some((word) => SENTENCE.test(word.text))) marked.set(i, 'stutter');
    }
    if (marked.has(i)) continue;
    // A restart repeats a prefix nearby. An intervening tail needs a break before the second start.
    for (let j = Math.min(i + 12, words.length - 2); j >= i + 2; j--) {
      if (words[j].start - words[i].start > 8 || keys[j] !== keys[i]) continue;
      let count = 0;
      while (count < Math.min(j - i, 9) && keys[i + count] && keys[i + count] === keys[j + count]) count++;
      const attempt = words.slice(i, j).filter((word) => !isFiller(word.text));
      if (attempt.some((word) => SENTENCE.test(word.text))) continue;
      const broke = RESTART.test(words[j - 1].text) || words[j].start - words[j - 1].end >= 0.23;
      const tail = words.slice(i + count, j).filter((word) => !isFiller(word.text));
      const unfinished = tail.length && /[…—–-]$/.test(tail.at(-1).text) && !tail.slice(0, -1).some((word) => SENTENCE.test(word.text));
      if (count < (broke && !tail.length ? 2 : 3) || (tail.length && !unfinished)) continue;
      if (!words[j + count] && /[…—–-]$/.test(words[j + count - 1].text)) continue;
      for (let k = i; k < j; k++) marked.set(k, 'retake');
      i = j - 1;
      break;
    }
  }
  return marked;
}

/** 10 ms RMS bins. A recording-relative threshold allows room tone while preserving quieter speech. */
export function measureSpeech(pcm) {
  const bin = 160;
  const levels = [];
  for (let start = 0; start < pcm.length; start += bin) {
    const end = Math.min(pcm.length, start + bin);
    let squares = 0;
    for (let i = start; i < end; i++) squares += (pcm[i] / 32768) ** 2;
    levels.push(10 * Math.log10(squares / (end - start) + 1e-12));
  }
  const sorted = levels.slice().sort((a, b) => a - b);
  const floor = sorted[Math.floor(sorted.length * 0.15)] ?? -65;
  const voice = sorted[Math.floor(sorted.length * 0.78)] ?? -26;
  const threshold = Math.min(voice - 14, Math.max(-52, Math.min(-27, floor + 10)));
  const quiet = [];
  let open = null;
  for (let i = 0; i <= levels.length; i++) {
    if (levels[i] <= threshold) { open ??= i; continue; }
    if (open !== null && i - open >= 3) quiet.push([open / 100, i / 100]);
    open = null;
  }
  /* hush: well under the voice (8 dB), a room's own noise included: where no word is said, a long stretch of it is a
     pause even when a fan or a breath keeps it from being quiet */
  const hush = [];
  open = null;
  for (let i = 0; i <= levels.length; i++) {
    if (levels[i] <= voice - 8) { open ??= i; continue; }
    if (open !== null && i - open >= 3) {
      const last = hush.at(-1);
      if (last && open / 100 - last[1] < 0.15) last[1] = i / 100;
      else hush.push([open / 100, i / 100]);
    }
    open = null;
  }
  return { quiet, hush, energy: levels };
}

/** First index at or after t, on a sorted array of numbers. */
function lowerBound(frames, t) {
  let lo = 0;
  let hi = frames.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (frames[mid] < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function frameAt(frames, t, side) {
  if (!frames) return round(t);
  const i = lowerBound(frames, t);
  return frames[side === 'before' && frames[i] !== t ? i - 1 : i];
}

/* `quiet` and `hush` (measureSpeech) are in order and apart, so their ends are in order too: searched by either */

/** First index in sorted `[a, b]` spans where `span[1] >= t`. */
function firstSpanEndingAtOrAfter(spans, t) {
  let lo = 0, hi = spans.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (spans[mid][1] < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** First index in sorted `[a, b]` spans where `span[0] >= t`. */
function firstSpanStartingAtOrAfter(spans, t) {
  let lo = 0, hi = spans.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (spans[mid][0] < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Sum of overlap between sorted `[x, y]` spans and `[a, b]`. */
function spanCover(spans, a, b) {
  if (!spans?.length) return 0;
  let sum = 0;
  for (let i = firstSpanEndingAtOrAfter(spans, a); i < spans.length; i++) {
    const [x, y] = spans[i];
    if (x >= b) break;
    if (y > a) sum += Math.min(y, b) - Math.max(x, a);
  }
  return sum;
}

/**
 * Timed things (words, cuts, cues) found by the stretch they reach, the same ones a look at every one of them finds.
 * Whisper's words overlap, so their ends are out of order even where their starts are in order: the spans are put
 * in order of their starts once, with the running max of their ends, so a search passes over only spans that end
 * before a stretch and stops only at one that starts after it. `near(a, b)`: the indexes of every span with some part
 * in [a, b] (its larger time >= a, its smaller <= b), in the spans' own order; a span not timed (NaN) is always in it.
 */
export function spanIndex(spans) {
  const n = spans.length;
  const lo = new Float64Array(n), hi = new Float64Array(n);
  let ordered = true;
  for (let i = 0; i < n; i++) {
    const { start, end } = spans[i];
    lo[i] = Math.min(start, end);
    hi[i] = Math.max(start, end);
    if (Number.isNaN(lo[i])) return { near: () => Array.from({ length: n }, (_, k) => k) };
    if (i && lo[i] < lo[i - 1]) ordered = false;
  }
  const order = ordered ? null : Array.from({ length: n }, (_, i) => i).sort((x, y) => lo[x] - lo[y]);
  const reach = new Float64Array(n);
  let max = -Infinity;
  for (let k = 0; k < n; k++) reach[k] = max = Math.max(max, hi[order ? order[k] : k]);
  return {
    near(a, b) {
      let l = 0, h = n;
      while (l < h) {
        const mid = (l + h) >> 1;
        if (reach[mid] < a) l = mid + 1;
        else h = mid;
      }
      const found = [];
      for (let k = l; k < n; k++) {
        const i = order ? order[k] : k;
        if (!(lo[i] <= b)) break;
        if (hi[i] >= a) found.push(i);
      }
      return order ? found.sort((x, y) => x - y) : found;
    },
  };
}

// Only use a frame inside the quiet window. Rounding cannot move a cut into voiced audio.
function boundary(quiet, frames, lo, hi, ideal) {
  if (!quiet) {
    const t = frameAt(frames, ideal, 'after');
    return t <= hi ? t : undefined;
  }
  let best;
  for (let i = firstSpanEndingAtOrAfter(quiet, lo); i < quiet.length; i++) {
    const [a, b] = quiet[i];
    if (a > hi) break;
    if (b < lo) continue;
    const from = Math.max(lo, a + QUIET_WINDOW / 2);
    const to = Math.min(hi, b - QUIET_WINDOW / 2);
    if (from > to) continue;
    const target = Math.max(from, Math.min(to, ideal));
    for (const t of [frameAt(frames, target, 'before'), frameAt(frames, target, 'after')]) {
      if (t >= from && t <= to && (best === undefined || Math.abs(t - ideal) < Math.abs(best - ideal))) best = t;
    }
  }
  return best;
}

/** Prefer low-energy video frame edges within the ASR gap. The join must pass speech verification. */
function energyBoundary(energy, frames, lo, hi, ideal) {
  if (!energy || !frames || hi < lo) return undefined;
  let best, score = Infinity;
  for (let i = lowerBound(frames, lo); frames[i] <= hi; i++) {
    const t = frames[i];
    const db = energy[Math.min(energy.length - 1, Math.round(t * 100))] ?? -120;
    const cost = db + Math.abs(t - ideal) * 100;
    if (cost < score) { best = t; score = cost; }
  }
  return best;
}

export function cutPlan(duration, removed) {
  const kept = [];
  let at = 0;
  for (const cut of removed) {
    if (cut.start > at) kept.push({ start: at, end: cut.start });
    at = cut.end;
  }
  if (at < duration) kept.push({ start: at, end: duration });
  const durationAfter = round(kept.reduce((total, span) => total + span.end - span.start, 0));
  return { duration_before: duration, duration_after: durationAfter, seconds_saved: round(duration - durationAfter), removed, kept };
}

function placeWordCut(words, i, j, duration, { quiet, energy, frames }, reasons, repeatedTake = false) {
  const first = words[i], last = words[j];
  const prev = words[i - 1], next = words[j + 1];
  const lo = prev ? Math.max(prev.end, prev.start + PAD) : 0;
  const hi = next ? Math.min(next.start, next.end - PAD) : duration;
  const run = words.slice(i, j + 1);
  const canUseEnergy = Boolean(energy) && reasons.includes('filler') && !reasons.includes('retake');
  const leftCore = (first.start + first.end) / 2;
  const rightCore = (last.start + last.end) / 2;
  const leftMax = canUseEnergy || repeatedTake ? leftCore - 0.025 : first.start + 0.16;
  const afterCore = canUseEnergy || repeatedTake ? rightCore + 0.025 : last.end - 0.18;
  const start = !prev && first.start < 0.45 ? 0
    : boundary(quiet, frames, lo, leftMax, Math.max(lo, first.start - PAD))
      ?? (canUseEnergy ? energyBoundary(energy, frames, Math.max(0, lo - 0.035), leftMax, first.start - 0.02) : undefined)
      ?? (repeatedTake ? energyBoundary(energy, frames, lo, Math.min(leftMax, first.start), first.start - PAD) : undefined);
  const leadSilence = canUseEnergy && quiet?.find(([a, b]) => start >= a && start <= b);
  const rightMin = Math.max(afterCore, leadSilence ? leadSilence[1] + 0.02 : 0);
  const end = !next && duration - last.end < 0.45 ? duration
    : boundary(quiet, frames, rightMin, hi, Math.min(hi, last.end + PAD))
      ?? (canUseEnergy ? energyBoundary(energy, frames, rightMin, Math.min(duration, hi + 0.035), last.end + 0.02) : undefined)
      ?? (repeatedTake ? energyBoundary(energy, frames, Math.max(rightMin, last.end), hi, last.end + PAD) : undefined);
  const audible = !quiet?.some(([a, b]) => a <= start && b >= end);
  if ((prev || next) && start !== undefined && end !== undefined && end - start >= MIN_CUT && audible) {
    return { start, end, text: run.map((w) => w.text).join(' '), reason: reasons.join('+') };
  }
}

export function planCuts(words, duration, { pace = 'natural', quiet, hush, energy, frames, retakeRanges = [] } = {}) {
  const preset = PACES[pace];
  const bounds = { quiet, energy, frames };
  const marked = wordCuts(words);
  const removed = [];
  const retakes = [];
  for (const [from, to] of [...retakeRanges].sort((a, b) => a[0] - b[0])) {
    const last = retakes.at(-1);
    if (last && from <= last[1] + 1) last[1] = Math.max(last[1], to);
    else retakes.push([from, to]);
  }
  for (const [from, to] of retakes) {
    const cut = placeWordCut(words, from, to, duration, bounds, ['retake'], true);
    if (!cut || removed.at(-1)?.end >= cut.start) continue;
    removed.push(cut);
    for (let i = from; i <= to; i++) marked.delete(i);
  }
  const longCuts = removed.slice();
  const longIndex = spanIndex(longCuts);
  for (let i = 0; i < words.length; i++) {
    if (!marked.has(i)) continue;
    let j = i;
    while (marked.has(j + 1)) j++;
    const reasons = [...new Set(words.slice(i, j + 1).map((_, k) => marked.get(i + k)))];
    const cut = placeWordCut(words, i, j, duration, bounds, reasons);
    if (cut && !longIndex.near(cut.start, cut.end).some((k) => longCuts[k].start <= cut.end && longCuts[k].end >= cut.start)) {
      removed.push(cut);
    }
    i = j;
  }
  /* kept in order of their starts from here (as the sort at the end had them), each pause put in its place */
  removed.sort((a, b) => a.start - b.start);
  let removedIndex = spanIndex(removed);

  // Compress the interior of sustained silence. Keep more air at sentence boundaries.
  for (let i = 1; i < words.length; i++) {
    const prev = words[i - 1], next = words[i];
    if (next.start - prev.end < preset.minPause - 0.16) continue;
    /* a long stretch with no words (the speaker thinking, the room's own noise over it) is a pause whatever the quiet
       map says of it: the words were listened for again there and none were found */
    const span = next.start - prev.end;
    const hushed = span > 1.5 && quiet && spanCover(quiet, prev.end, next.start) < span * 0.5 && spanCover(hush, prev.end, next.start) >= span * 0.6;
    /* only the hushed stretches themselves: a sound between them (something shown, a demonstration) stays */
    const windows = hushed ? hush : quiet ?? [[prev.end, next.start]];
    const wStart = hushed || quiet ? firstSpanEndingAtOrAfter(windows, prev.end - 0.08) : 0;
    for (let wi = wStart; wi < windows.length; wi++) {
      const window = windows[wi];
      if (window[0] > next.start + 0.08) break;
      const a = Math.max(window[0], prev.end - 0.08);
      const b = Math.min(window[1], next.start + 0.08);
      if (b - a < preset.minPause) continue;
      const target = SENTENCE.test(prev.text) ? preset.sentence : preset.pause;
      const start = frameAt(frames, a + target * 0.55, 'after');
      const end = frameAt(frames, b - target * 0.45, 'before');
      if (!(end - start >= MIN_CUT) || removedIndex.near(start - PAD, end + PAD)
        .some((k) => removed[k].start <= end + PAD && removed[k].end >= start - PAD)) continue;
      const cut = { start, end, text: '', reason: 'pause' };
      let ins = removed.length;
      while (ins > 0 && removed[ins - 1].start > cut.start) ins--;
      removed.splice(ins, 0, cut);
      removedIndex = spanIndex(removed);
    }
  }
  const ordered = [];
  for (const cut of removed) {
    if (ordered.at(-1)?.end > cut.start) continue;
    ordered.push(cut);
  }
  return cutPlan(duration, tidyCuts(words, ordered, duration, preset, quiet, frames));
}

/** Seconds of [a, b] that are not quiet (speech, or at least sound). Without a quiet map, all of it. */
function voicedIn(quiet, a, b) {
  if (!quiet) return b - a;
  return b - a - spanCover(quiet, a, b);
}

const HEAD_AIR = 0.22;
const TAIL_AIR = 0.45;

/**
 * The whole video, not one gap at a time: the dead air before the first kept word and after the last goes, and where
 * several cuts sit between two kept words, the bits of near-silence between them (a breath, room tone) go too, so the
 * join is one clean cut with natural air instead of slivers. A piece with real sound in it (speech the transcript
 * missed) is never removed this way.
 */
export function tidyCuts(words, cuts, duration, preset = PACES.natural, quiet, frames) {
  const cutIndex = spanIndex(cuts);
  const inCut = (t) => cutIndex.near(t, t).some((k) => cuts[k].start <= t && cuts[k].end >= t);
  const kept = words.filter((w) => !inCut((w.start + w.end) / 2));
  if (!kept.length) return cuts;
  const keptIndex = spanIndex(kept);
  let out = cuts.slice();
  /* the cuts so far that reach [a, b] (and maybe more), in their order: searched again after each `take` */
  let outIndex = null;
  const outNear = (a, b) => (outIndex ??= spanIndex(out)).near(a, b).map((k) => out[k]);
  const take = (start, end, reason) => {
    start = round(Math.max(0, start));
    end = round(Math.min(duration, end));
    if (end - start < MIN_CUT) return;
    const inside = outNear(start, end).filter((cut) => cut.end >= start && cut.start <= end);
    out = out.filter((cut) => !inside.includes(cut));
    const lo = Math.min(start, ...inside.map((cut) => cut.start));
    const hi = Math.max(end, ...inside.map((cut) => cut.end));
    const text = inside.map((cut) => cut.text).filter(Boolean).join(' ');
    const why = [...new Set([reason, ...inside.map((cut) => cut.reason)])].filter(Boolean);
    out.push({ start: lo, end: hi, text, reason: why.length > 1 ? why.filter((r) => r !== 'pause').join('+') || 'pause' : why[0] });
    out.sort((a, b) => a.start - b.start);
    outIndex = null;
  };
  /* where the sound of a kept word really begins and ends: the edge of the quiet next to it */
  const onset = (word) => {
    if (!quiet?.length) return word.start;
    const lim = word.start + 0.15;
    let lo = 0, hi = quiet.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (quiet[mid][1] <= lim) lo = mid + 1;
      else hi = mid;
    }
    const before = lo > 0 ? quiet[lo - 1] : null;
    return before ? Math.min(word.start, Math.max(before[1], word.start - 0.25)) : word.start;
  };
  const offset = (word) => {
    if (!quiet?.length) return word.end;
    const idx = firstSpanStartingAtOrAfter(quiet, word.end - 0.15);
    const after = idx < quiet.length ? quiet[idx] : null;
    return after ? Math.max(word.end, Math.min(after[0], word.end + 0.25)) : word.end;
  };
  const first = kept[0], last = kept.at(-1);
  const silentUntil = (a, b) => voicedIn(quiet, a, b) <= Math.max(0.3, (b - a) * 0.15);
  /* the start: from 0 to just before the first kept word, unless there is sound there the transcript has no words for */
  const head = frameAt(frames, Math.max(0, onset(first) - HEAD_AIR), 'before');
  if (head > MIN_CUT && keptSilent(0, head)) take(0, head, 'pause');
  /* the end: from just after the last kept word to the end */
  const tail = frameAt(frames, Math.min(duration, offset(last) + TAIL_AIR), 'after');
  if (duration - tail > MIN_CUT && keptSilent(tail, duration)) take(tail, duration, 'pause');
  /* between two kept words with cuts between them: one cut, leaving the pace's air */
  for (let i = 1; i < kept.length; i++) {
    const prev = kept[i - 1], next = kept[i];
    const between = outNear(prev.end - 0.1, next.start + 0.1).filter((cut) => cut.start >= prev.end - 0.1 && cut.end <= next.start + 0.1);
    if (!between.length) continue;
    const pieces = [];
    let at = prev.end;
    for (const cut of between) {
      if (cut.start > at) pieces.push([at, cut.start]);
      at = Math.max(at, cut.end);
    }
    if (next.start > at) pieces.push([at, next.start]);
    const inner = pieces.filter(([a, b]) => a > prev.end && b < next.start);
    if (!inner.length || !inner.every(([a, b]) => silentUntil(a, b))) continue;
    const target = SENTENCE.test(prev.text) ? preset.sentence : preset.pause;
    const start = Math.min(between[0].start, offset(prev) + target * 0.55);
    const leftAir = Math.max(0, start - prev.end);
    const end = Math.max(between.at(-1).end, onset(next) - Math.max(0.1, target - leftAir));
    take(frameAt(frames, start, 'after'), frameAt(frames, end, 'before'), '');
  }
  return out;

  /** A stretch the dead air may be cut from: no sound in it worth keeping (only quiet, or a breath). */
  function keptSilent(a, b) {
    /* only what is still kept there counts: sound already cut (a retake) is going anyway */
    let voiced = 0, length = 0, at = a;
    for (const cut of [...outNear(a, b), { start: b, end: b }].filter((c) => c.end > a && c.start <= b)) {
      if (cut.start > at) { voiced += voicedIn(quiet, at, cut.start); length += cut.start - at; }
      at = Math.max(at, cut.end);
    }
    return voiced <= Math.max(0.35, length * 0.12) && !keptIndex.near(a, b).some((k) => kept[k].end > a && kept[k].start < b);
  }
}

/** Original words with their placed times after a cut. */
export function keptWords(words, plan) {
  let offset = 0;
  let index = 0;
  const kept = [];
  for (const { start, end } of plan.kept) {
    for (; index < words.length && (words[index].start + words[index].end) / 2 < end; index++) {
      const word = words[index];
      if ((word.start + word.end) / 2 < start) continue;
      kept.push({ ...word, start: round(offset + Math.max(start, word.start) - start), end: round(offset + Math.min(end, word.end) - start) });
    }
    offset += end - start;
  }
  return kept;
}
