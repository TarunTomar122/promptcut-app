import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { HttpError, library, readable, writeAtomic } from 'promptcut/plugin-server';
import { listAssetSources } from 'promptcut/kernel/server/asset-sources';
import { clipKind } from 'promptcut/kernel/media-kind';
import { mediaFacts } from './reel/media.mjs';
import { readSpeech, SAMPLE_RATE, transcribe, withScratch } from './speech.mjs';

const CACHE = '.promptcut/cache/recordings';
const VERSION = 2;

export const readCache = (file) => readFile(file, 'utf8').then(JSON.parse).catch(() => null);
export const saveCache = (file, data) => writeAtomic(file, JSON.stringify(data));

export async function recordings(root, source, { videoOnly = false } = {}) {
  const allowed = (path) => clipKind(path) === 'video' || (!videoOnly && clipKind(path) === 'sound');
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

export async function recording(root, path, signal) {
  const file = readable(root, path);
  const info = await stat(file, { bigint: true });
  if (!info.isFile()) throw new Error('The source is not a file.');
  const key = createHash('sha256').update([VERSION, path, info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join('\0'))
    .digest('hex').slice(0, 24);
  const dir = await recordingCache(root, key);
  let facts;
  return { root, path, file, dir, facts: () => (facts ??= mediaFacts(file, signal)) };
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

export async function recordingSpeech(media, { signal, listen = transcribe, progress = () => {} } = {}) {
  const path = join(media.dir, 'speech.json');
  const cached = await readCache(path);
  if (Array.isArray(cached?.words) && Array.isArray(cached?.voice)) return cached;
  const { audio, duration } = await media.facts();
  if (!audio) return { words: [], voice: [] };
  if (!(duration > 0)) throw new Error('The recording has no usable duration.');
  const result = await withScratch(async (tmp) => {
    const { pcm, quiet, energy } = await readSpeech(media.file, 0, duration, tmp, signal);
    const words = energy.some((db) => db > -55) ? await listen(pcm, tmp, signal, {
      quiet, preserveFillers: false,
      onPiece: ({ heard, length }) => progress({ step: 'transcript', status: media.path, message: `${heard}/${length} s` }),
    }) : [];
    return { words, voice: voiceFeatures(pcm, energy) };
  });
  await mkdir(media.dir, { recursive: true });
  await saveCache(path, result);
  return result;
}
