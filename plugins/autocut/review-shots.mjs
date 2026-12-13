/**
 * Shot picker: small pictures of one project video at its distinct moments, and the check run before chosen
 * shots go into the edit. Every time here is an integer of milliseconds.
 *
 * The moments come from the same cached scene pass as rushes (moments-v1.json under the recording's identity).
 * When that pass fails, evenly spaced samples cover the whole video instead. Thumbnails are cached per identity
 * and time. A changed source never reuses them: its identity, and so its cache folder, is new.
 */
import { constants } from 'node:fs';
import { lstat, mkdir, open } from 'node:fs/promises';
import { join } from 'node:path';
import { HttpError, writeAtomic } from 'promptcut/plugin-server';
import { clipKind } from 'promptcut/kernel/media-kind';
import { ffmpeg } from './launch/sheet.mjs';
import { recordingCache, recordingFacts, recordingIdentity } from './recordings.mjs';
import { cutawayKind, directFile, pictureFacts } from './cutaways.mjs';
import { detailedMoments } from './rushes.mjs';

const THUMB_W = 192, THUMB_H = 108;
const MAX_THUMB = 64 * 1024;
const MAX_SHOTS = 500;
const IDENTITY = /^[0-9a-f]{24}$/;
const ms = s => Math.round(s * 1000);

const photoPath = file => {
  try { return typeof file === 'string' && cutawayKind(file) === 'still'; }
  catch { return false; }
};
const videoPath = file => typeof file === 'string' && file.length > 0 && file.length <= 4096 && clipKind(file) === 'video';

// The same access rules as every other recording read. A path outside the project is a bad request, a missing
// file is not found. Anything else (a folder, a refused link) is also a bad request.
async function identityOf(root, file) {
  try { return await recordingIdentity(root, file); }
  catch (error) {
    if (error?.code === 'ENOENT' || error?.status === 404) throw new HttpError(404, 'This video is not in the project.');
    throw new HttpError(400, 'Choose a video inside the project.');
  }
}

async function videoFacts(identity, signal) {
  const facts = await recordingFacts(identity, signal).catch(() => {
    signal?.throwIfAborted();
    throw new HttpError(422, 'This video could not be read.');
  });
  signal?.throwIfAborted();
  if (!facts.video || !(facts.duration > 0) || !Number.isFinite(facts.duration))
    throw new HttpError(422, 'This file has no video picture.');
  return facts;
}

async function unchanged(root, file, key) {
  const now = await recordingIdentity(root, file).catch(() => null);
  if (now?.key !== key) throw new HttpError(409, 'The video changed. Open it again to pick shots.');
}

/** Evenly spaced stretches covering the whole video, about one every five seconds, at most 12. */
export function regularShots(durationMs) {
  const count = Math.max(1, Math.min(12, Math.ceil(durationMs / 5000)));
  return Array.from({ length: count }, (_, i) => {
    const start = Math.round(durationMs * i / count), end = Math.round(durationMs * (i + 1) / count);
    return { at: Math.round((start + end) / 2), start, end };
  }).filter(s => s.end > s.start);
}

// Times from the scene pass are seconds. Keep start ≤ at < end inside the video, drop anything that collapses.
function toMs(samples, durationMs) {
  const out = [];
  for (const s of samples) {
    const start = Math.max(0, Math.min(durationMs, ms(s.start)));
    const end = Math.max(0, Math.min(durationMs, ms(s.end)));
    if (!(end > start)) continue;
    out.push({ at: Math.max(start, Math.min(end - 1, ms(s.at))), start, end });
  }
  return out.sort((a, b) => a.start - b.start);
}

// A folder of the cache, never a link to one.
async function thumbDir(dir) {
  const path = join(dir, 'shots-v1');
  await mkdir(path).catch(error => { if (error.code !== 'EEXIST') throw error; });
  if (!(await lstat(path)).isDirectory()) throw new Error('The thumbnail cache must be a folder inside the project.');
  return path;
}

const jpeg = bytes => bytes.length > 3 && bytes.length <= MAX_THUMB && bytes[0] === 0xff && bytes[1] === 0xd8;

// Read a cached thumbnail only when it is a plain, small JPEG file. O_NOFOLLOW refuses a link swapped in after lstat.
async function cachedThumb(path) {
  const info = await lstat(path).catch(() => null);
  if (!info?.isFile() || info.size > MAX_THUMB) return null;
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const bytes = await handle.readFile();
    return jpeg(bytes) ? bytes : null;
  } catch { return null; }
  finally { await handle?.close(); }
}

async function decodeThumb(file, atMs, signal) {
  const fit = `scale=${THUMB_W}:${THUMB_H}:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1`;
  // Input seeking is frame-accurate when transcoding. A seek onto the very last frame can come back empty: step back once.
  for (const t of [atMs, Math.max(0, atMs - 250)]) {
    const bytes = await ffmpeg(['-ss', (t / 1000).toFixed(3), '-i', file, '-an', '-sn', '-dn', '-frames:v', '1', '-vf', fit,
      '-q:v', '6', '-f', 'mjpeg', 'pipe:1'], { signal, timeoutMs: 30_000 });
    signal?.throwIfAborted();
    if (jpeg(bytes)) return bytes;
    if (bytes.length > MAX_THUMB) break;
  }
  throw new Error(`No picture at ${atMs} ms.`);
}

// At most two decoders. Wait for both to settle so a failure or cancel leaves nothing running.
async function two(items, signal, fn) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      signal?.throwIfAborted();
      const i = next++;
      await fn(items[i], i);
    }
  };
  const ended = await Promise.allSettled([worker(), worker()]);
  for (const item of ended) if (item.status === 'rejected') throw item.reason;
}

/**
 * Pictures of one project video for picking shots.
 * @returns {Promise<{file:string, identity:string, duration:number, w:number, h:number, still?:boolean,
 *   samples:{at:number,start:number,end:number,thumbnail:string}[], cached:boolean, note?:string}>}
 */
export async function reviewShots(root, file, { signal } = {}) {
  signal?.throwIfAborted();
  if (photoPath(file)) {
    const identity = await identityOf(root, file);
    await directFile(root, file);
    const { w, h } = await pictureFacts(root, file, signal);
    await unchanged(root, file, identity.key);
    return { file, identity: identity.key, w, h, still: true, samples: [], duration: 0, cached: false };
  }
  if (!videoPath(file)) throw new HttpError(400, 'Choose one project video or photo.');
  const identity = await identityOf(root, file);
  signal?.throwIfAborted();
  const facts = await videoFacts(identity, signal);
  const dir = await recordingCache(root, identity.key);
  // The same rounding as rushes, so both share one scene pass in the cache.
  const seconds = Math.round(facts.duration * 1000) / 1000;
  const duration = ms(seconds);
  const media = { root, path: file, file: identity.file, dir, facts: async () => facts };

  let shots = null, note, cached = true;
  try {
    const report = await detailedMoments(media, seconds, signal, () => {});
    if (report) { shots = toMs(report.samples, duration); cached = report.cached === true; }
  } catch { signal?.throwIfAborted(); }
  if (!shots?.length) {
    shots = regularShots(duration);
    note = 'Could not scan picture changes. Showing regular samples.';
  }
  signal?.throwIfAborted();
  await unchanged(root, file, identity.key);

  const folder = await thumbDir(dir);
  const pictures = [];
  await two(shots, signal, async (shot, i) => {
    const path = join(folder, `${shot.at}.jpg`);
    let bytes = await cachedThumb(path);
    if (!bytes) {
      cached = false;
      bytes = await decodeThumb(identity.file, shot.at, signal).catch(() => {
        signal?.throwIfAborted();
        throw new HttpError(422, 'Could not read a picture from this video.');
      });
      // Never store a picture of a source that changed while it was decoded.
      await unchanged(root, file, identity.key);
      await writeAtomic(path, bytes).catch(() => {});
    }
    pictures[i] = 'data:image/jpeg;base64,' + bytes.toString('base64');
  });
  signal?.throwIfAborted();
  await unchanged(root, file, identity.key);

  return {
    file, identity: identity.key, duration, w: facts.w, h: facts.h,
    samples: shots.map((shot, i) => ({ ...shot, thumbnail: pictures[i] })),
    cached, ...(note ? { note } : {}),
  };
}

/**
 * Check picked shots just before they go in: 1 to 500 of {file, identity, start, end}, times in integer ms.
 * Each different video is read once. A changed or missing source fails with 409, a shot outside its video with 400.
 */
export async function checkShots(root, shots, { signal } = {}) {
  signal?.throwIfAborted();
  const fine = s => s && typeof s === 'object' && (videoPath(s.file) || (photoPath(s.file) && s.start === 0)) && typeof s.identity === 'string' && IDENTITY.test(s.identity)
    && Number.isSafeInteger(s.start) && Number.isSafeInteger(s.end) && s.start >= 0 && s.end > s.start;
  if (!Array.isArray(shots) || !shots.length || shots.length > MAX_SHOTS || !shots.every(fine))
    throw new HttpError(400, `Choose 1 to ${MAX_SHOTS} shots, each a stretch of a project video.`);
  const sources = new Map();
  for (const { file, identity } of shots) {
    const seen = sources.get(file);
    if (seen && seen !== identity) throw new HttpError(409, 'Shots disagree about a video. Open it again to pick shots.');
    sources.set(file, identity);
  }
  const durations = new Map();
  for (const [file, key] of sources) {
    signal?.throwIfAborted();
    const now = await recordingIdentity(root, file).catch(error => {
      if (error?.status === 400) throw new HttpError(400, 'Choose videos inside the project.');
      return null;
    });
    if (now?.key !== key) throw new HttpError(409, 'A video changed. Open it again to pick shots.');
    if (photoPath(file)) {
      await directFile(root,file);
      await pictureFacts(root,file,signal);
      durations.set(file, null);
      continue;
    }
    const facts = await videoFacts(now, signal);
    durations.set(file, ms(Math.round(facts.duration * 1000) / 1000));
  }
  for (const shot of shots) if (durations.get(shot.file) != null && shot.end > durations.get(shot.file))
    throw new HttpError(400, 'A shot runs past the end of its video.');
  signal?.throwIfAborted();
  for (const [file, key] of sources) await unchanged(root, file, key);
  return {
    checked: true,
    shots: shots.map(({ file, identity, start, end }) => ({ file, identity, start, end })),
    files: [...durations].map(([file, duration]) => ({ file, identity: sources.get(file), duration })),
  };
}
