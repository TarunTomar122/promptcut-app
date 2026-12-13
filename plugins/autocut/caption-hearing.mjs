import { pointInTrim } from './spoken-boundary.mjs';
import { round } from './planner.mjs';
import { SAMPLE_RATE, untranscribed } from './speech.mjs';

/*
 * Captions for a trimmed timeline, heard in as few model runs as the footage allows.
 *
 * A cut timeline is mostly the same recordings in order, split where pauses and retakes came out. Hearing each trim
 * alone starts the model once per trim and gives it a second or two of context. Here the trims of one recording that
 * sit close in that recording are heard as one stretch of the original audio (what the recording really sounds like,
 * the gaps included), and each word goes back to the trim it was said in by its time in the source. Words said in a
 * gap that was cut out stay out.
 *
 * A trim heard with others is checked: if it has voiced sound with no words (Whisper passes over a take said again,
 * and a cut-out take can sit right before a kept one), it is heard again on its own, as it always was.
 */

/** Two trims of one recording at most this far apart in it are heard as one stretch (seconds of source). */
export const MERGE_GAP = 3;
/** One stretch is at most this long (seconds): it bounds the memory one read takes. */
export const MAX_STRETCH = 15 * 60;

/**
 * Trims grouped into stretches: `items` are `{ src, from, length }` (`src` names the recording); returns
 * `[{ src, from, to, members }]`, `members` the indexes into `items`. Trims of no length are left out.
 */
export function planStretches(items, { gap = MERGE_GAP, max = MAX_STRETCH } = {}) {
  const order = items.map((item, index) => ({ ...item, index }))
    .filter((item) => item.length > 0 && Number.isFinite(item.from))
    .sort((a, b) => (a.src < b.src ? -1 : a.src > b.src ? 1 : a.from - b.from || a.index - b.index));
  const stretches = [];
  for (const item of order) {
    const end = item.from + item.length;
    const last = stretches.at(-1);
    if (last && last.src === item.src && item.from - last.to <= gap && Math.max(last.to, end) - last.from <= max) {
      last.to = Math.max(last.to, end);
      last.members.push(item.index);
    } else stretches.push({ src: item.src, from: item.from, to: end, members: [item.index] });
  }
  /* heard in the order they first show on the timeline, so progress follows the film */
  return stretches.sort((a, b) => Math.min(...a.members) - Math.min(...b.members))
    .map((s) => ({ ...s, from: round(s.from), to: round(s.to) }));
}

/** Words of one stretch (timed from its start) that fall in one trim, timed from the trim's start and kept inside it. */
export function wordsInTrim(words, stretchFrom, { from, length }) {
  const start = round(from - stretchFrom), end = round(start + length);
  return words.filter((w, i) => {
    if (w.start === w.end) return pointInTrim(words, i, start, end);
    const mid = (w.start + w.end) / 2;
    return mid >= start && mid < end;
  }).map((w) => {
    const a = round(Math.min(length, Math.max(0, w.start - start)));
    return { ...w, start: a, end: round(Math.min(length, Math.max(a, w.end - start))) };
  });
}

/** Quiet spans of a stretch that touch one trim, timed from the trim's start. */
function quietInTrim(quiet, stretchFrom, { from, length }) {
  const start = from - stretchFrom;
  return quiet.map(([a, b]) => [round(Math.max(0, a - start)), round(Math.min(length, b - start))]).filter(([a, b]) => b > a);
}

/**
 * Each trim's words, timed from that trim's start, in `items` order (`[]` for a trim not heard).
 *
 * - `read(src, from, length)` → `{ pcm, quiet }`: the source audio from `from` for `length` seconds (16 kHz mono).
 * - `listen(pcm, { quiet, key })` → words timed from the pcm's start.
 * - `keyOf(stretch)` → a name for the audio of a stretch, or null: the same name hears the same audio.
 * - `onStretch({ done, total })` after each stretch.
 *
 * Returns `{ words, runs }`: `runs` counts the stretches heard together and the trims heard again on their own.
 */
export async function hearTrims(items, { read, listen, signal, keyOf = () => null, onStretch = () => {}, gap, max } = {}) {
  const words = items.map(() => []);
  const stretches = planStretches(items, { gap, max });
  const runs = { stretches: stretches.length, alone: 0, again: 0 };
  for (const [done, stretch] of stretches.entries()) {
    signal?.throwIfAborted();
    const { pcm, quiet } = await read(stretch.src, stretch.from, round(stretch.to - stretch.from));
    signal?.throwIfAborted();
    const key = keyOf(stretch);
    const heard = await listen(pcm, { quiet, key });
    if (stretch.members.length === 1) runs.alone++;
    for (const index of stretch.members) {
      const trim = items[index];
      let said = wordsInTrim(heard, stretch.from, trim);
      if (stretch.members.length > 1) {
        const trimQuiet = quietInTrim(quiet, stretch.from, trim);
        if (untranscribed(said, trimQuiet, trim.length).length) {
          signal?.throwIfAborted();
          /* the trim alone, exactly the audio it was heard from before */
          const a = Math.round((trim.from - stretch.from) * SAMPLE_RATE);
          const own = pcm.subarray(a, Math.min(pcm.length, a + Math.round(trim.length * SAMPLE_RATE)));
          said = (await listen(own, { quiet: trimQuiet, key: key && `${key}|${round(trim.from)}:${round(trim.length)}` }))
            .filter((w) => w.start < trim.length)
            .map((w) => ({ ...w, start: round(Math.max(0, w.start)), end: round(Math.min(trim.length, Math.max(w.start, w.end))) }));
          runs.again++;
        }
      }
      words[index] = said;
    }
    await onStretch({ done: done + 1, total: stretches.length });
  }
  return { words, runs };
}
