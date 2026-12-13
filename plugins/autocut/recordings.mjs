import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { HttpError, library, readable, writeAtomic } from 'promptcut/plugin-server';
import { listAssetSources } from 'promptcut/kernel/server/asset-sources';
import { readTranscript, transcriptIsCurrent } from 'promptcut/kernel/server/transcripts';
import { clipKind } from 'promptcut/kernel/media-kind';
import { mediaFacts } from './reel/media.mjs';
import { compactPauses } from './speech-pauses.mjs';
import { readSpeech, SAMPLE_RATE, speechModelKey, transcribe, withScratch } from './speech.mjs';

const CACHE = '.promptcut/cache/recordings';
const VERSION = 2;

export const readCache = (file) => readFile(file, 'utf8').then(JSON.parse).catch(() => null);
export const saveCache = (file, data) => writeAtomic(file, JSON.stringify(data));

export async function recordings(root, source, { videoOnly = false, pictures = false } = {}) {
  const allowed = (path) => clipKind(path) === 'video' || (!videoOnly && clipKind(path) === 'sound') || (pictures && clipKind(path) === 'still');
  if (source) {
    if (!allowed(source)) throw new HttpError(400, 'Choose a project video or audio file with --source.');
    return [source];
  }
  const assets = await listAssetSources(root);
  const film = await library('film');
  const { value } = await film.readProjectFilm(root);
  const paths = new Set(assets.filter((asset) => !asset.source).map((asset) => asset.path));
  for (const { clips } of value?.tracks ?? []) for (const clip of clips) paths.add(clip.src);
  return [...paths].filter(allowed).sort();
}

export async function recordingCache(root, key) {
  let dir = root;
  for (const part of key ? [...CACHE.split('/'), key] : CACHE.split('/')) {
    dir = join(dir, part);
    await mkdir(dir).catch((error) => { if (error.code !== 'EEXIST') throw error; });
    if (!(await lstat(dir)).isDirectory()) throw new Error('The recording cache path must be a directory inside the project.');
  }
  return dir;
}

export async function recordingIdentity(root, path) {
  const file = readable(root, path);
  const info = await stat(file, { bigint: true });
  if (!info.isFile()) throw new Error('The source is not a file.');
  const key = createHash('sha256').update([VERSION, path, info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join('\0'))
    .digest('hex').slice(0, 24);
  return { key, file };
}

// Only successful probes for this exact source identity. Never share an
// in-flight probe (its AbortSignal belongs to one request) or cache failures.
const probes = new Map();
export async function recordingFacts({ key, file }, signal) {
  signal?.throwIfAborted();
  const hit = probes.get(key);
  if (hit) return { ...hit };
  const facts = await mediaFacts(file, signal);
  signal?.throwIfAborted();
  if (probes.size >= 512) probes.delete(probes.keys().next().value);
  probes.set(key, { ...facts });
  return facts;
}

// Keep simultaneous decoders bounded. Wait for this batch to settle before
// returning an error so a failed or cancelled edit leaves no workers running.
export async function probeBatch(items, signal, fn) {
  for (let i = 0; i < items.length; i += 4) {
    signal?.throwIfAborted();
    const done = await Promise.allSettled(items.slice(i,i+4).map((item, j) => fn(item, i+j)));
    const failed = done.find(item => item.status === 'rejected');
    if (failed) throw failed.reason;
    const problem = done.find(item => item.value);
    if (problem) return problem.value;
  }
}

export async function recording(root, path, signal) {
  const { key, file } = await recordingIdentity(root, path);
  const dir = await recordingCache(root, key);
  let facts;
  return { root, path, file, dir, facts: () => (facts ??= recordingFacts({ key, file }, signal)) };
}

/** A small array of one-second bins. Pitch span uses voiced samples and measures variation in semitones. */
export function voiceFeatures(pcm, energy) {
  const bins = [];
  for (let at = 0; at < energy.length; at += 100) {
    const levels = energy.slice(at, at + 100).filter((db) => db > -55);
    const pitches = [];
    for (let offset = 0; offset < 100; offset += 20) {
      const start = (at + offset) * SAMPLE_RATE / 100;
      if (energy[at + offset] < -48 || start + 1440 > pcm.length) continue;
      // A decimated, normalized autocorrelation over 60 ms. Take the first strong peak to avoid octave multiples.
      const correlations = [];
      for (let lag = 9; lag <= 58; lag++) {
        let left = 0, right = 0, dot = 0;
        for (let i = 0; i < 960; i += 4) {
          const a = pcm[start + i] - pcm[start + i + 4];
          const b = pcm[start + i + lag * 4] - pcm[start + i + lag * 4 + 4];
          left += a * a; right += b * b; dot += a * b;
        }
        correlations[lag] = dot / Math.sqrt(left * right || 1);
      }
      const peak = Math.max(0.6, ...correlations.slice(9)) * 0.92;
      const lag = correlations.findIndex((value, i) => i > 9 && i < 58 && value >= peak
        && value > correlations[i - 1] && value >= correlations[i + 1]);
      if (lag > 0) pitches.push(12 * Math.log2(4000 / lag));
    }
    bins.push({
      loudness: levels.length ? Math.round(levels.reduce((sum, db) => sum + db, 0) / levels.length) : null,
      pitch: pitches.map(Math.round),
    });
  }
  return bins;
}

/* speech.json is kept for the speech model that heard it: another model chosen, or its file changed, hears again */
export function currentSpeech(cached, model) {
  if (cached?.model !== model || !Array.isArray(cached?.words) || !Array.isArray(cached.voice)) return false;
  // Old transcripts without quiet handles remain searchable. They cannot
  // suggest trims. Re-hear only known long gaps on the old clock.
  return cached.pauseVersion === 2 || !Array.isArray(cached.quiet) ||
    !cached.quiet.some(pair => Array.isArray(pair) && pair[1] - pair[0] >= .9);
}

// Studio keeps the original word starts beside each recording. Read the source
// transcript, never a styled, translated or already rippled timeline track.
async function captionWords(media, duration) {
  if (!await transcriptIsCurrent(media.root, media.path)) return null;
  const transcript = await readTranscript(media.root, media.path);
  if (!transcript || transcript.cut) return null;
  const words = [];
  let previous = 0;
  for (const line of transcript.lines) {
    if (line.startMs < previous || line.endMs > duration * 1000 + 100) return null;
    const marks = line.marks?.length ? line.marks : [{ index: 0, startMs: line.startMs }];
    if (marks[0].index !== 0) return null;
    for (const [i, mark] of marks.entries()) {
      const next = marks[i + 1];
      const text = line.text.slice(mark.index, next?.index).trim();
      const end = next?.startMs ?? line.endMs;
      // A rewritten or untimed sentence is not a set of word boundaries.
      if (!text || (!line.marks?.length && /\s/u.test(text)) || mark.startMs > duration * 1000 || mark.startMs < line.startMs || end < mark.startMs || end > line.endMs) return null;
      words.push({ text, start: mark.startMs / 1000, end: Math.min(duration, end / 1000) });
    }
    previous = line.endMs;
  }
  return words.length ? words : null;
}

// WebVTT preserves word starts, but the next word can be a long pause away.
// Only measured quiet can shorten the preceding word before a trim.
function stopAtQuiet(words, quiet) {
  let i = 0;
  for (const word of words) {
    while (i < quiet.length && quiet[i][1] <= word.start) i++;
    for (let j = i; j < quiet.length && quiet[j][0] < word.end; j++) {
      const [start, end] = quiet[j];
      if (start > word.start && end - start >= .14 && end >= word.end - .12) {
        word.end = start;
        break;
      }
    }
  }
  return words;
}

export async function recordingSpeech(media, { signal, listen = transcribe, progress = () => {}, onCached = () => {}, wordsOnly = false } = {}) {
  const path = join(media.dir, 'speech.json');
  const cached = await readCache(path);
  const model = await speechModelKey();
  if (currentSpeech(cached, model)) { onCached(); return cached; }
  const { audio, duration } = await media.facts();
  if (!audio) return { words: [], voice: [] };
  if (!(duration > 0)) throw new Error('The recording has no usable duration.');
  const saved = await captionWords(media, duration).catch(() => null);
  signal?.throwIfAborted();
  const key = saved ? 'vtt-1:' + createHash('sha256').update(JSON.stringify(saved)).digest('hex') : model;
  if (saved && currentSpeech(cached, key)) { onCached(); return cached; }
  // Opening Transcript only needs the original word clock. A later Tighten
  // request can measure quiet; never cache a partial analysis as complete.
  if (saved && wordsOnly) {
    onCached();
    return { words: saved, voice: [], needsPauses: true };
  }
  if (saved) progress({ step: 'transcript', status: media.path, message: 'Using saved words and checking pauses' });
  const result = await withScratch(async (tmp) => {
    const { pcm, quiet, energy } = await readSpeech(media.file, 0, duration, tmp, signal);
    if (saved) return { words: stopAtQuiet(saved, quiet), voice: voiceFeatures(pcm, energy), model: key,
      pauseVersion: 2, quiet: quiet.filter(([a, b]) => b - a >= .14) };
    const short = listen === transcribe ? compactPauses(pcm,quiet,energy) : null;
    const heardWords = energy.some((db) => db > -55) ? await listen(short?.input ?? pcm, tmp, signal, {
      quiet:short?.quiet ?? quiet, preserveFillers: false,
      onPiece: ({ heard, length }) => progress({ step: 'transcript', status: media.path, message: `${short?.original(heard) ?? heard}/${short ? Math.round(duration*1000)/1000 : length} s` }),
    }) : [];
    const words = short ? short.restore(heardWords) : heardWords;
    return { words, voice: voiceFeatures(pcm, energy), model, pauseVersion:2, quiet: quiet.filter(([a, b]) => b - a >= .14) };
  });
  signal?.throwIfAborted();
  await mkdir(media.dir, { recursive: true });
  await saveCache(path, result);
  return result;
}
