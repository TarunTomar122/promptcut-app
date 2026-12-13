// @ts-check
/**
 * Listening to a sound effect before it is used, from its samples alone: where it starts, where it hits, how long it
 * rings, how bright and how peaky it is, whether it clips. From that, what kind of effect it is (a whoosh, a hit, a
 * click, a pop, a riser) and whether it is fit to use. And the point that lands on the cue: a hit's first transient,
 * a whoosh's or a riser's loudest point (the swell before it, the cut on it).
 *
 * What a file measured is kept by what is in it (the same sound downloaded, then saved, is heard once): in memory, and
 * in a project's `.promptcut/cache/sfx-listen.json`, written once a batch is done (keepHeard).
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { decodePcm } from './sound-dsp.mjs';
import { projectCache } from './project-cache.mjs';

export const LISTEN_RATE = 48_000;
const HOP = 0.002; // 2 ms
const SMOOTH = 5; // 10 ms
const MOST = 10; // seconds listened to

/**
 * @typedef {{ duration: number, peakDb: number, lead: number, onset: number, peakAt: number, end: number, attack: number,
 *   tail: number, crest: number, clipped: number, bright: number, floor: number }} SfxFeatures
 * @typedef {'whoosh' | 'riser' | 'hit' | 'click' | 'pop' | 'chime' | 'other'} SfxKind
 */

const db = (/** @type {number} */ power) => 10 * Math.log10(power + 1e-20);
const round = (/** @type {number} */ n, digits = 3) => Math.round(n * 10 ** digits) / 10 ** digits;

/**
 * What a sound's samples say about it. Times are seconds from the first sample; levels dB (full scale 0).
 * - lead: silence before it starts (40 dB under its loudest); onset: its first transient (within 20 dB of its loudest);
 * - peakAt: the middle of its loudest 10 ms; end: where it has died away (40 dB under); attack: onset to peakAt; tail: peakAt to end;
 * - crest: sample peak over the level of the sounding part; clipped: share of samples in flat tops at full scale
 *   (five samples or more held at the same value: a limited sound that only touches -0.1 dBFS is not clipped);
 * - bright: share of the power above 4 kHz; floor: the quietest tenth of the sounding part, under the loudest.
 * @param {Float32Array} pcm mono, at the file's own rate (a resampled flat top is no longer flat) @param {number} rate @returns {SfxFeatures}
 */
export function sfxFeatures(pcm, rate = LISTEN_RATE) {
  const hop = Math.max(1, Math.round(rate * HOP));
  const step = hop / rate;
  /** @type {number[]} */
  const powers = [];
  let peak = 0, all = 0, high = 0, clippedSamples = 0, flat = 0, previous = 0;
  /* two one-pole high-pass stages at 4 kHz */
  const rc = 1 / (2 * Math.PI * 4000), dt = 1 / rate, a = rc / (rc + dt);
  let x1 = 0, y1 = 0, x2 = 0, y2 = 0;
  for (let i = 0; i < pcm.length; i += hop) {
    let sum = 0;
    const stop = Math.min(pcm.length, i + hop);
    for (let j = i; j < stop; j++) {
      const x = pcm[j];
      sum += x * x;
      const abs = Math.abs(x);
      if (abs > peak) peak = abs;
      /* a flat top at full scale: the same value held five samples or more */
      if (abs >= 0.98 && x === previous) flat++;
      else { if (flat >= 4) clippedSamples += flat + 1; flat = 0; }
      previous = x;
      y1 = a * (y1 + x - x1); x1 = x;
      y2 = a * (y2 + y1 - x2); x2 = y1;
      all += x * x;
      high += y2 * y2;
    }
    powers.push(sum / (stop - i));
  }
  if (flat >= 4) clippedSamples += flat + 1;
  const duration = pcm.length / rate;
  const smooth = powers.map((_, k) => {
    let sum = 0, n = 0;
    for (let j = k; j < Math.min(powers.length, k + SMOOTH); j++) { sum += powers[j]; n++; }
    return sum / Math.max(1, n);
  });
  let loudest = 0;
  for (let k = 1; k < smooth.length; k++) if (smooth[k] > smooth[loudest]) loudest = k;
  const top = db(smooth[loudest] ?? 0);
  const peakDb = 20 * Math.log10(peak + 1e-10);
  if (!powers.length || peakDb < -90) {
    return { duration, peakDb: round(peakDb, 1), lead: 0, onset: 0, peakAt: 0, end: 0, attack: 0, tail: 0, crest: 0, clipped: 0, bright: -120, floor: 0 };
  }
  const first = powers.findIndex((p) => db(p) > top - 40);
  const onsetK = powers.findIndex((p) => db(p) >= top - 20);
  const lastK = smooth.findLastIndex((p) => db(p) > top - 40);
  const lead = Math.max(0, first) * step;
  /* the first transient: the moment the level crosses 20 dB under the loudest, found to the sample inside its 2 ms */
  let onset = Math.max(0, onsetK) * step;
  if (onsetK >= 0) {
    const gate = 10 ** ((top - 20) / 20);
    for (let j = onsetK * hop; j < Math.min(pcm.length, (onsetK + 1) * hop); j++) {
      if (Math.abs(pcm[j]) >= gate) { onset = j / rate; break; }
    }
  }
  const peakAt = Math.min(duration, (loudest + SMOOTH / 2) * step);
  const end = Math.min(duration, (Math.max(lastK, loudest) + SMOOTH) * step);
  const sounding = powers.slice(Math.max(0, first), Math.max(first + 1, Math.ceil(end / step)));
  const level = db(sounding.reduce((s, p) => s + p, 0) / Math.max(1, sounding.length));
  const quiet = smooth.slice(Math.max(0, first), Math.max(first + 1, lastK + 1)).map(db).sort((x, y) => x - y);
  const floor = (quiet[Math.floor(quiet.length * 0.1)] ?? top) - top;
  return {
    duration: round(duration), peakDb: round(peakDb, 1), lead: round(lead), onset: round(onset, 4), peakAt: round(peakAt),
    end: round(end), attack: round(Math.max(0, peakAt - onset)), tail: round(Math.max(0, end - peakAt)),
    crest: round(peakDb - level, 1), clipped: round(clippedSamples / Math.max(1, pcm.length), 5),
    bright: round(all > 0 ? db(high / all) : -120, 1), floor: round(floor, 1),
  };
}

const NAMED = /** @type {[SfxKind, RegExp][]} */ ([
  /* a joke or a meme sound (a till, a laugh, a horn) is its own thing, whatever its shape: never a whoosh or a pop */
  ['other', /\b(cha ?ching|ka ?ching|cash\w*|coins?|money|register|laugh\w*|fart\w*|bruh|vine|airhorn|air horn|horn|scream\w*|meme\w*|cartoon|boing\w*|honk\w*|applause|clap\w*|cheer\w*|crowd|wow|oof)\b/],
  ['whoosh', /\b(whoosh\w*|swoosh\w*|woosh\w*|swish\w*|swipe\w*|sweep\w*|swoop\w*|whip\w*|swing\w*|fly ?by|pass ?by|transition)\b/],
  ['riser', /\b(riser\w*|rise|rising|uplifter|build ?up|swell)\b/],
  ['click', /\b(click\w*|tick\w*|tap|taps|button|shutter|keyboard|typing|type|toggle|switch)\b/],
  ['pop', /\b(pop|pops|popping|bubble\w*|blip\w*|plop\w*|boop|bloop|pluck\w*)\b/],
  ['hit', /\b(hit|hits|impact\w*|punch\w*|thud\w*|boom\w*|slam\w*|kick|knock\w*|thump\w*|smack\w*|bang|stomp\w*|drop)\b/],
  ['chime', /\b(ding\w*|chime\w*|bell\w*|notification\w*)\b/],
]);

const wordsOf = (/** @type {string} */ name) => name.toLowerCase().replace(/[_\-.]+/g, ' ');
/** The kind a sound's name or tags say it is (null: they say nothing). @param {string} name @returns {SfxKind | null} */
export function namedKind(name = '') {
  const words = wordsOf(name);
  return NAMED.find(([, pattern]) => pattern.test(words))?.[0] ?? null;
}

/**
 * What kind of effect it is: its name or tags when they say (and its sound does not plainly disagree), else its shape:
 * a slow swell is a whoosh (a riser when it stops at its loudest), a very short tick a click, a short round one a pop,
 * a quick attack with a tail a hit.
 * @param {SfxFeatures} f @param {string} [name] its title, file name and tags
 * @returns {SfxKind}
 */
export function sfxKind(f, name = '') {
  const words = wordsOf(name);
  const length = f.end - f.lead;
  const swell = f.attack >= 0.12;
  for (const [kind, pattern] of NAMED) {
    if (!pattern.test(words)) continue;
    /* a "whoosh" that is a single tick, or a "click" that swells for a second, is heard for what it is */
    if ((kind === 'whoosh' || kind === 'riser') && (length < 0.15 || f.attack < 0.04)) break;
    if (kind === 'hit' && swell) break;
    if ((kind === 'click' || kind === 'pop') && (swell || length > 1.5)) break;
    return kind;
  }
  if (swell) return f.tail < 0.12 ? 'riser' : 'whoosh';
  if (length <= 0.08) return 'click';
  if (length <= 0.4) return f.bright > -8 ? 'click' : 'pop';
  return 'hit';
}

/**
 * Whether a sound is fit to put on a film, and if not, why, in a few plain words.
 * @param {SfxFeatures} f @param {SfxKind} kind @returns {string | null}
 */
export function sfxProblem(f, kind) {
  if (f.peakDb < -60) return 'silent';
  if (f.clipped > 0.0005) return 'clipped';
  if (f.lead > 1) return 'starts after a long silence';
  const length = f.end - f.lead;
  if (length > (kind === 'riser' ? 8 : 5)) return 'too long for an effect';
  if ((kind === 'hit' || kind === 'pop' || kind === 'click') && f.tail > 2.5) return 'rings on too long';
  /* a sound that never swells or dies away: a steady hum or hiss, not an effect */
  if (f.floor > -8 && length > 0.8) return f.bright > -10 ? 'mostly hiss' : 'a steady noise, not an effect';
  /* bright and flat all through; an airy whoosh is as bright, but it swells and dies away (a low floor) */
  if (f.bright > -4 && f.crest < 9 && f.floor > -15) return 'mostly hiss';
  return null;
}

/**
 * The second of the file that should land on the cue: a hit's first transient; a whoosh's or riser's loudest point,
 * so the swell comes before the cut and its end lands on it.
 * @param {SfxFeatures} f @param {SfxKind} kind
 */
export const syncPoint = (f, kind) => (kind === 'whoosh' || kind === 'riser' ? f.peakAt : f.onset);

/** A rough score for choosing among fit sounds of one kind: tight start, clean attack, no long ring. @param {SfxFeatures} f */
export const sfxScore = (f) => round(Math.min(f.crest, 20) - f.lead * 20 - Math.max(0, f.tail - 1.2) * 6 - Math.max(0, f.floor + 25) * 0.3, 2);

/* ── measuring files, kept ─────────────────────────────────────────────── */

const memory = new Map();
const heardCache = projectCache('sfx-listen.json', () => ({ files: /** @type {Record<string, SfxFeatures>} */ ({}) }), (store) => {
  const entries = Object.entries(store.files);
  if (entries.length > 2000) store.files = Object.fromEntries(entries.slice(-2000));
});

/** Write what was heard in a project since the last write: once, after a batch. @param {string | null} root */
export const keepHeard = (root) => (root ? heardCache.save(root).catch(() => {}) : Promise.resolve());

/**
 * A sound effect heard (one ffmpeg pass, at its own rate): its features (measured once per content of the file and
 * part of it used), its kind, whether it is fit to use, and the point of it to put on the cue. With `root`, kept in
 * that project's cache: call keepHeard(root) when the batch is done.
 * @param {string} file @param {{ root?: string | null, from?: number, length?: number, name?: string, signal?: AbortSignal }} [options]
 * @returns {Promise<{ features: SfxFeatures, kind: SfxKind, named: boolean, problem: string | null, sync: number, score: number }>}
 */
export async function listenSfx(file, { root = null, from = 0, length = MOST, name, signal } = {}) {
  const key = createHash('sha1').update(await readFile(file)).update(JSON.stringify([from, Math.min(MOST, length)])).digest('hex');
  const store = root ? await heardCache.open(root) : null;
  let features = memory.get(key) ?? store?.files[key];
  if (!features) {
    const { pcm, rate } = await decodePcm(file, { from, to: from + Math.min(MOST, length), signal });
    features = sfxFeatures(pcm, rate);
  }
  if (store && !store.files[key]) { store.files[key] = features; store.dirty = true; }
  memory.set(key, features);
  if (memory.size > 4096) memory.delete(memory.keys().next().value);
  const said = name ?? basename(file, extname(file));
  const kind = sfxKind(features, said);
  return { features, kind, named: namedKind(said) === kind, problem: sfxProblem(features, kind), sync: syncPoint(features, kind), score: sfxScore(features) };
}
