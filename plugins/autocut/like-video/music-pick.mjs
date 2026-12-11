/**
 * Music for a video made like another one, picked by the person: the reference's music under its voice is profiled
 * (music-match.mjs), the free tracks of the catalogue nearest it are offered with the reference's own music, and none
 * is laid in until the person picks one (POST music-choice).
 *
 * The catalogue (music-catalogue.json, made by scripts/build-music-catalogue.mjs) is a list of free tracks, each with its
 * credit, licence and profile. The bundled ones (`local`) come with the app; the rest (`bytes`, `sha256`) are fetched
 * from Promptcut's release server when picked or played, checked against their sha256, into the shared home's
 * music/ and copied from there into the project.
 */
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, readFileSync } from 'node:fs';
import { mkdir, open, readFile, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { HttpError, library, readable } from 'promptcut/plugin-server';
import { sharedHome } from 'promptcut/kernel/locations';
import { musicSplitReady, splitMusic } from 'promptcut/kernel/music-split';
import { builtInRoot } from 'promptcut/kernel/server/library';
import { takeSaved } from 'promptcut/kernel/server/saved';
import { importFile } from 'promptcut/kernel/server/files';
import { writeAtomic } from 'promptcut/kernel/server/atomic';
import { mediaFacts, readPcm } from '../reel/media.mjs';
import { mixSound, soundSetting } from '../sound.mjs';
import { musicProfile, nearestMusic, PROFILE_SR } from './music-match.mjs';
import { musicClips } from './plan.mjs';

export const MUSIC_TRACK = 'data-promptcut-like-video-music';
const ID = /^[a-z0-9][a-z0-9-]{0,79}$/;

let catalogue = null;
/** The catalogue: `{ base, tracks }`, read once (`use`: another, for tests). */
export function musicCatalogue(use) {
  if (use) catalogue = use;
  if (!catalogue) {
    const read = JSON.parse(readFileSync(new URL('./music-catalogue.json', import.meta.url), 'utf8'));
    catalogue = { base: String(read.base ?? ''), tracks: (read.tracks ?? []).filter((t) => ID.test(t.id) && t.profile) };
  }
  return catalogue;
}

const trackOf = (id) => musicCatalogue().tracks.find((t) => t.id === id) ?? null;

/**
 * The reference's music and the catalogue's nearest: its music alone when “Music from a video” is downloaded (the
 * voice taken out into the project's assets, offered as its own music), else as heard under its voice.
 * @param {string} root @param {{ file: string, url?: string, path?: string }} got the reference as fetched
 * @returns {Promise<{ choices: object[], own: string | null, ownNeeds: 'music-split' | null, heard: 'alone' | 'under-voice', reference: string }>}
 */
export async function musicChoices(root, got, { signal, limit = 3 } = {}) {
  let own = null, pcm = null;
  if (musicSplitReady()) {
    const path = `assets/like-video/video-music-${createHash('sha1').update(String(got.url ?? got.path ?? got.file)).digest('hex').slice(0, 10)}.m4a`;
    const out = await splitMusic(got.file, join(root, path), { signal }).catch((error) => { signal?.throwIfAborted(); return { error }; });
    if (!out.error && out.share >= 0.08) {
      own = path;
      pcm = await readPcm(join(root, path), { sr: PROFILE_SR, most: 160, signal });
    }
  }
  const alone = Boolean(pcm);
  pcm ??= await readPcm(got.file, { sr: PROFILE_SR, most: 160, signal });
  const profile = musicProfile(pcm, { mixed: !alone });
  if (!profile) throw new HttpError(422, 'the video is too short to hear its music');
  const choices = nearestMusic(profile, musicCatalogue().tracks, { limit }).map(choiceOf);
  return { choices, own, ownNeeds: own || musicSplitReady() ? null : 'music-split', heard: alone ? 'alone' : 'under-voice', reference: got.file };
}

/** What the panel shows of a track. */
const choiceOf = (t) => ({
  id: t.id, title: t.title, artist: t.artist, ...(t.mood ? { mood: t.mood } : {}), ...(t.genre ? { genre: t.genre } : {}),
  duration: t.duration, why: t.why ?? '', bundled: Boolean(t.local),
});

/** Where a fetched track is kept on this computer, for every project. */
const cached = (id) => join(sharedHome(), 'music', `${id}.m4a`);

/** Fetches going on, by track: one each, whoever asks (each asker told its progress, none able to stop it for the rest). */
const fetching = new Map();
/**
 * A track's file on this computer: a bundled one where the app has it, else fetched now (once at a time each) and
 * checked against its size and sha256. `progress(fraction)` as it comes. `signal` stops this caller's wait only.
 * @param {string} id @param {{ signal?: AbortSignal, progress?: (fraction: number) => void, fetch?: typeof fetch }} [options]
 */
export async function musicFile(id, { signal, progress, fetch: get = fetch } = {}) {
  const track = trackOf(id);
  if (!track) throw new HttpError(404, 'That track is not in the catalogue.');
  if (track.local) return join(builtInRoot(), track.local);
  if (!(track.bytes > 0) || !/^[0-9a-f]{64}$/.test(String(track.sha256))) throw new HttpError(500, 'That track has no size or checksum in the catalogue.');
  const file = cached(id);
  if ((await stat(file).catch(() => null))?.size === track.bytes) return file;
  let job = fetching.get(id);
  if (!job) {
    job = { listeners: new Set(), done: null };
    job.done = download(track, file, get, (f) => { for (const tell of job.listeners) tell(f); }).finally(() => fetching.delete(id));
    fetching.set(id, job);
  }
  if (progress) job.listeners.add(progress);
  try {
    if (!signal) return await job.done;
    signal.throwIfAborted();
    let stop;
    const stopped = new Promise((_, reject) => { stop = () => reject(signal.reason); signal.addEventListener('abort', stop, { once: true }); });
    try { return await Promise.race([job.done, stopped]); } finally { signal.removeEventListener('abort', stop); }
  } finally {
    if (progress) job.listeners.delete(progress);
  }
}

async function download(track, file, get, progress) {
  await mkdir(join(sharedHome(), 'music'), { recursive: true });
  const part = `${file}.part-${randomUUID()}`;
  try {
    const res = await get(`${musicCatalogue().base}/${track.id}.m4a`, { signal: AbortSignal.timeout(5 * 60_000) });
    if (res.status === 503) throw new HttpError(503, 'Music downloads are paused for a little while. Try again later.');
    if (!res.ok || !res.body) throw new HttpError(502, `The track could not be downloaded (HTTP ${res.status}).`);
    const hash = createHash('sha256');
    let got = 0;
    await pipeline(Readable.fromWeb(/** @type {any} */ (res.body)), async function* (chunks) {
      for await (const chunk of chunks) {
        got += chunk.length;
        if (got > track.bytes) throw new HttpError(502, 'The track is bigger than it should be.');
        hash.update(chunk);
        progress(got / track.bytes);
        yield chunk;
      }
    }, createWriteStream(part, { flags: 'wx' }));
    if (got !== track.bytes || hash.digest('hex') !== track.sha256) throw new HttpError(502, 'The track did not download whole. Try again.');
    await rename(part, file);
    return file;
  } finally {
    await rm(part, { force: true });
  }
}

/** A track to hear in the picker: a bundled one's short preview (or itself), a fetched one fetched now. */
export async function listenFile(id) {
  const track = typeof id === 'string' && ID.test(id) ? trackOf(id) : null;
  if (!track) throw new HttpError(404, 'That track is not in the catalogue.');
  if (track.local) {
    const preview = join(builtInRoot(), track.local.replace(/^music\//, 'music/previews/'));
    return existsSync(preview) ? preview : join(builtInRoot(), track.local);
  }
  return musicFile(id);
}

/**
 * Its line in the project's CREDITS.md, once (a CC-BY track asks for it; a CC0 one is thanked the same way), under
 * the lock the library's takes use (saved.mjs).
 */
async function credit(root, track) {
  const line = `- ${track.credit}${track.source ? ` — ${track.source}` : ''}`;
  const file = join(root, 'CREDITS.md');
  const lock = join(root, '.CREDITS.md.lock');
  const until = Date.now() + 3000;
  let handle;
  while (!handle) {
    try { handle = await open(lock, 'wx'); } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      if (Date.now() >= until) throw new HttpError(409, 'Project credits are locked. Try again in a moment.');
      await new Promise((r) => setTimeout(r, 25));
    }
  }
  try {
    const was = await readFile(file, 'utf8').catch((error) => { if (error?.code !== 'ENOENT') throw error; return ''; });
    if (was.split(/\r?\n/).includes(line)) return;
    const previous = was || '# Credits\n\n';
    await writeAtomic(file, `${previous}${previous.endsWith('\n') ? '' : '\n'}${line}\n`);
  } finally {
    try { await handle.close(); } finally { await rm(lock, { force: true }); }
  }
}

/**
 * The track put in the project: a bundled one taken from the library as any is (its credit with it), a fetched one
 * imported into assets/music/ and credited. Answers its path in the project.
 */
export async function takeTrack(root, id, options = {}) {
  const track = trackOf(id);
  if (!track) throw new HttpError(404, 'That track is not in the catalogue.');
  if (track.local) {
    const taken = await takeSaved(root, `promptcut/${track.local}`);
    if (!('path' in taken)) throw new HttpError(500, 'The track did not come in as a file.');
    return taken.path;
  }
  const file = await musicFile(id, options);
  const { path } = await importFile(root, `assets/music/${id}.m4a`, createReadStream(file));
  await credit(root, track);
  return path;
}

/**
 * `path` (a sound of the project) laid under the whole film as its music, repeated to its end and faded out, in place
 * of the music laid before; then mixed under the voice. `write` runs the film's change (the plugin's queue of writes).
 * Answers how many clips, and the change (null when nothing changed), or throws.
 */
export async function layMusic(root, path, { signal, onHistory = () => {}, write = (job) => job() } = {}) {
  const film = await library('film');
  const facts = await mediaFacts(readable(root, path), signal);
  const current = await film.readProjectFilm(root);
  const value = structuredClone(current.value);
  /* the music laid before out first: the film's length is its own, not that music's */
  value.tracks = value.tracks.filter((t) => !t.attrs?.[MUSIC_TRACK]);
  const length = filmLengthOf(value);
  const clips = musicClips(path, facts.duration, length);
  if (!clips.length) throw new HttpError(422, `${path} is too short to play under the voice.`);
  value.tracks.push({ clips, attrs: { [MUSIC_TRACK]: '1', title: 'Music', 'data-sound-role': 'music' } });
  const mixed = (await mixSound(root, value, soundSetting(current), signal)) ?? value;
  signal?.throwIfAborted();
  const change = await write(() => film.changeProjectFilm(root, (_, latest) => {
    if (latest.rev !== current.rev) throw new HttpError(409, 'The film changed meanwhile. Try again.');
    return { value: mixed };
  }));
  if (change) onHistory({ before: change.current, after: { text: change.text, rev: change.rev } });
  return { path, clips: clips.length, length, change };
}

/** How long the film runs: the end of its last clip. */
export function filmLengthOf(value) {
  let end = 0;
  for (const track of value?.tracks ?? []) for (const clip of track.clips) {
    if (!Array.isArray(clip.time)) continue;
    end = Math.max(end, (clip.at ?? 0) + (clip.time[1] - clip.time[0]) / (clip.speed ?? 1));
  }
  return Math.round(end * 1000) / 1000;
}

const readKept = async (file) => {
  try { return JSON.parse(await readFile(file, 'utf8')); } catch { return null; }
};

/** The offer as the panel reads it: where the video is kept left out, its own music offered once it can be taken out. */
export function shownChoices(kept) {
  const offer = kept?.musicChoices;
  if (!offer) return { none: true };
  const { reference, ...rest } = offer;
  return { ...rest, ownNeeds: rest.own || musicSplitReady() ? null : 'music-split', music: kept.music ?? null };
}

/**
 * The person's pick laid under their video: a catalogue track (`id`), or `own`, the reference's own music (taken out
 * from under its voice now when it was not at the run). Kept in the saved run as `music` and `musicChoices.picked`,
 * unless another run was saved meanwhile.
 * @param {string} root @param {string} pick
 * @param {{ saved: string, signal?: AbortSignal, progress?: (f: number) => void, onHistory?: Function, write?: Function }} options
 */
export async function pickMusic(root, pick, { saved, signal, progress, onHistory, write } = {}) {
  const file = join(root, saved);
  const kept = await readKept(file);
  const offer = kept?.musicChoices;
  if (!offer) throw new HttpError(404, 'There is no music to pick from. Make the video again.');
  let path, own = null;
  if (pick === 'own') {
    path = offer.own;
    if (!path || !existsSync(join(root, path))) {
      if (!musicSplitReady()) throw new HttpError(409, 'To use its own music, download “Music from a video” in Settings → General (39 MB) first.');
      if (!offer.reference || !existsSync(offer.reference)) throw new HttpError(410, 'The video is no longer on this computer. Make it again to take its music.');
      path = `assets/like-video/video-music-${createHash('sha1').update(offer.reference).digest('hex').slice(0, 10)}.m4a`;
      const out = await splitMusic(offer.reference, join(root, path), { signal });
      if (out.share < 0.08) throw new HttpError(422, 'There was hardly any music under its voice.');
      own = path;
    }
  } else {
    if (typeof pick !== 'string' || !ID.test(pick) || !trackOf(pick)) throw new HttpError(404, 'That track is not in the catalogue.');
    path = await takeTrack(root, pick, { signal, progress });
  }
  const laid = await layMusic(root, path, { signal, onHistory, write });
  /* the pick added to the run it was offered by (one saved since is left as it is) */
  const now = await readKept(file);
  if (now?.at === kept.at && now.musicChoices) {
    await writeAtomic(file, JSON.stringify({ ...now, music: path, musicChoices: { ...now.musicChoices, picked: pick, ...(own ? { own } : {}) } }, null, 1));
  }
  return { picked: pick, path, clips: laid.clips, change: laid.change };
}
