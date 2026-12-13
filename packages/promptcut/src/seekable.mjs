// Videos a render's browser plays well. A render seeks each video to every frame, and a browser decodes from the key
// frame before the one asked: footage from cameras, phones and stock sites has one every 1 to 4 s, so each frame costs
// the decoding of up to a few hundred. And some footage the browser does not decode at all: ProRes in any browser,
// HEVC on a machine without a chip for it. Before rendering, such a video gets a copy the browser plays, with a key
// frame every quarter second, all but lossless (with its alpha, when it has one), made once and kept in the project's
// cache; the render's pages are served the copy, and the sound is still mixed from the original. A video too long to
// copy whole (an hour's interview, a meeting's recording) gets a copy of the parts the render's film plays of it, each
// frame at its own time in the file: the film plays it as it would the file, and the preview never does.
//
// A video clip graded by LUTs (its style's `--pc-lut`, SPEC.md) always gets a copy of its own, graded: its picture read
// at the file's own bit depth into 16-bit RGB, through each LUT in turn, then written as 8-bit H.264 tagged with sRGB's
// transfer. A list naming a color transform file (`.ctf`, `.clf`) is evaluated whole (src/color) and baked into one
// 65-point LUT, which ffmpeg applies the same way. A clip that plays a part of its file (`#t=`) gets a copy of that part
// only, a second either side (gradeRange): a change to its grade never makes a long recording again, and clips that
// play the same part share it. Its picture starts at that part's first second (`from`), which the player adds back. A browser shows only 8 bits of any video, so the grade is made here, before the picture is cut to 8 bits:
// a gradient keeps the steps it would have graded at 10 bits. The preview and the export play the same copy.
//
// A copy is kept for as long as it is used: each says when it was last used and what it is a copy of, and the ones no
// one used for a month, or whose file or LUTs changed since, are swept away (sweepSeek, cache-sweep.mjs).
import { execFile } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import { colorTagsOf, encoders, h264ColorTags, hardwareEncoder, hardwareOptions, onTheChip } from './encoders.mjs';
import { markUsed, sweepCopies } from './cache-sweep.mjs';
import { parseColorTransform } from './color/ctf.mjs';
import { cameraMetal, gradeDirect } from './camera-metal.mjs';
import { ffmpeg, hash, kill, outDir } from './media-tools.mjs';

/** A key frame further apart than this is slow to seek to frame by frame. */
const SLOW_GOP_S = 0.5;
/** The copy's key frames: four a second. */
const COPY_GOP_S = 0.25;
/** A longer video is not copied whole: copying it all could take longer than the render it would speed up. A render
    that plays parts of it gets a copy of those parts alone, when they come to no more than this (partsOf). */
const MAX_SECONDS = 10 * 60;
/** A part of a long video is copied with this much either side of what its clips play: a seek lands near its ends. */
const PART_MARGIN_S = 1;
/** Parts closer than this are copied as one: each part decodes the file from the key frame before it. */
const PART_JOIN_S = 2;
/** Bigger than this is not copied at its size (H.264 stops at 4096 on a side in most decoders): left as it is when it
    plays, else copied scaled down to fit. */
const MAX_SIDE = 4096;
/** Changing how copies are made makes new ones (3: a VP9's or an HEVC's alpha was not seen, and its copy was without it;
    4: the encoder put frame times on a grid of its frame rate, so footage whose frames are not on it (30.3 a second, as
    screen and meeting recordings are) had nearly every frame moved, by up to a frame: the one next to it was shown). */
const VERSION = 4;
/** Version 3 retains sub-millisecond trim offsets in graded MP4 copies. */
const GRADE_VERSION = 3;
/** A copy on the graphics chip that writes nothing for this long has hung (VideoToolbox does on some virtual Macs):
    stopped, and made on the processor. */
const STALL_MS = 15_000;

/** @param {string} file @returns {Promise<string>} */
const probe = (file, args) => new Promise((done, fail) => {
  execFile('ffprobe', ['-v', 'error', ...args, file], { maxBuffer: 16 << 20, windowsHide: true }, (error, stdout) => (error ? fail(error) : done(String(stdout))));
});

/** What ffprobe is asked of a video stream to tell whether it has an alpha (hasAlpha). */
const ALPHA_ENTRIES = 'pix_fmt,view_ids_available:stream_tags=alpha_mode';

/**
 * Whether a video stream (as ffprobe tells it, ALPHA_ENTRIES) has an alpha: in its pixel format (ProRes 4444, PNG,
 * QuickTime Animation…), beside its picture as a VP9's is (its `alpha_mode` tag), or as a second layer, as Apple's HEVC
 * with alpha has it, its pixel format plain yuv420p (ffprobe 7.1 and later list the layers; a spatial video's second
 * view counts too, and is left alone the same way). An older ffprobe ignores the entry it does not know.
 * @param {{ pix_fmt?: string, view_ids_available?: string, tags?: { alpha_mode?: string } }} stream
 */
export function hasAlpha(stream) {
  return /^(yuva|rgba|bgra|argb|abgr|gbrap|ya)/.test(String(stream.pix_fmt))
    || stream.tags?.alpha_mode === '1'
    || String(stream.view_ids_available ?? '').includes(',');
}

/**
 * How far apart the key frames of `file`'s picture are (s), among the packets of its first 20 s (read, not decoded): a
 * seek decodes from the key frame before it, so the further apart they are, the slower a seek. Null when it cannot tell.
 * @param {string} file @returns {Promise<number | null>}
 */
export async function keyFrameGap(file) {
  let keys = 0, span = 0;
  try {
    const lines = (await probe(file, ['-select_streams', 'v:0', '-read_intervals', '%+20', '-show_entries', 'packet=pts_time,flags', '-of', 'csv=p=0'])).trim().split('\n');
    let first = null, last = null;
    for (const line of lines) {
      const [pts, flags] = line.split(',');
      const t = Number(pts);
      if (!Number.isFinite(t)) continue;
      first ??= t;
      last = t;
      if (flags?.startsWith('K')) keys++;
    }
    span = first == null || last == null ? 0 : last - first;
  } catch { return null; }
  return keys === 0 || span <= 0 ? null : span / keys;
}

/**
 * What a copy of `file` would be made from: its first video stream, when it is one worth copying (8-bit 4:2:0, no
 * alpha, not too big or long, key frames far apart). Null when it is better left alone. `long`: a video longer than a
 * whole copy is made of is told too (its `seconds` say so), for a copy of some parts of it.
 * @param {string} file @param {{ long?: boolean }} [options]
 */
export async function slowSeeking(file, { long = false, info: given = null } = {}) {
  let info = given;
  if (!info) {
    try {
      info = JSON.parse(await probe(file, ['-select_streams', 'v:0', '-show_entries', `stream=width,height,avg_frame_rate,${ALPHA_ENTRIES}:format=duration`, '-of', 'json']));
    } catch { return null; }
  }
  const stream = info.streams?.[0];
  const seconds = Number(info.format?.duration);
  if (!stream || !['yuv420p', 'yuvj420p'].includes(String(stream.pix_fmt)) || hasAlpha(stream)) return null;
  if (!(seconds > 0) || (seconds > MAX_SECONDS && !long) || stream.width > MAX_SIDE || stream.height > MAX_SIDE) return null;
  const [n, d] = String(stream.avg_frame_rate).split('/').map(Number);
  const fps = n > 0 && d > 0 ? n / d : 30;
  const gap = await keyFrameGap(file);
  if (gap == null) return null;
  return gap > SLOW_GOP_S ? { fps, seconds, w: Number(stream.width), h: Number(stream.height) } : null;
}

/** Every Chromium decodes these by itself, with its own decoders, on any machine: no need to ask it. */
export const decodedAnywhere = (/** @type {{ codec_name?: string, pix_fmt?: string }} */ s) =>
  (s.codec_name === 'h264' && ['yuv420p', 'yuvj420p'].includes(String(s.pix_fmt))) || ['vp8', 'vp9', 'av1'].includes(String(s.codec_name));

/**
 * The parts of a video a copy of some of it holds: `played` (source seconds, `[from, to]` each, as clips play them)
 * PART_MARGIN_S either side, within [0, `seconds`], those under PART_JOIN_S apart joined, in order. Null for none.
 * @param {[number, number][]} played @param {number} [seconds] the video's length
 * @returns {[number, number][] | null}
 */
export function partsOf(played, seconds = Infinity) {
  const round = (/** @type {number} */ t) => Math.round(t * 1000) / 1000;
  const joined = joinSpans(played.filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b) && b >= a)
    .map(([a, b]) => /** @type {[number, number]} */ ([round(Math.max(0, a - PART_MARGIN_S)), round(Math.min(seconds, b + PART_MARGIN_S))])));
  return joined.length ? joined : null;
}

/** Spans in order, those under PART_JOIN_S apart joined. @param {[number, number][]} spans @returns {[number, number][]} */
function joinSpans(spans) {
  /** @type {[number, number][]} */
  const joined = [];
  for (const [a, b] of spans.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0])) {
    const last = joined.at(-1);
    if (last && a - last[1] < PART_JOIN_S) last[1] = Math.max(last[1], b);
    else joined.push([a, b]);
  }
  return joined;
}

/**
 * What a render needs of a video: a copy because its browser does not decode it here (`unplayable`: ProRes in any
 * browser, HEVC without a chip for it, 10-bit H.264…, asked of the browser itself with `plays`; `alpha` when its
 * picture has one to keep), or because it seeks slowly (`slow`, slowSeeking, only when `slow` is asked for); null for
 * neither. `w` and `h` are the copy's size: `scaled` when that is smaller than the video's. A video too long to copy
 * whole that seeks slowly, of which the render plays only `played` (source seconds), gets a copy of those `parts`
 * (partsOf) when they come to no more than a whole copy would be: an hour's interview of which a film plays a few
 * minutes.
 * @param {string} file @param {{ plays?: (file: string) => Promise<boolean>, slow?: boolean, played?: [number, number][] | null }} [options]
 * @returns {Promise<{ why: 'unplayable' | 'slow', fps: number, w: number, h: number, alpha: boolean, scaled?: true, parts?: [number, number][] } | null>}
 */
export async function copyNeed(file, { plays, slow = true, played = null } = {}) {
  let info;
  try {
    info = JSON.parse(await probe(file, ['-select_streams', 'v:0', '-show_entries', `stream=codec_name,width,height,avg_frame_rate,${ALPHA_ENTRIES}:format=duration`, '-of', 'json']));
  } catch { return null; }
  const stream = info.streams?.[0];
  if (!stream) return null;
  const w = Number(stream.width), h = Number(stream.height);
  if (plays && !decodedAnywhere(stream) && !(await plays(file))) {
    const [n, d] = String(stream.avg_frame_rate).split('/').map(Number);
    const alpha = hasAlpha(stream);
    const need = { why: /** @type {const} */ ('unplayable'), fps: n > 0 && d > 0 ? n / d : 30, w, h, alpha };
    /* too big to copy at its size: scaled down to fit, its sides even. The film draws a video scaled to its clip's box,
       which the original's size sets, so it is placed the same; left out, it would draw nothing at all */
    const fit = MAX_SIDE / Math.max(w, h);
    if (fit >= 1) return need;
    const even = (/** @type {number} */ side) => Math.max(2, Math.round((side * fit) / 2) * 2);
    return { ...need, w: even(w), h: even(h), scaled: /** @type {const} */ (true) };
  }
  if (w > MAX_SIDE || h > MAX_SIDE) return null;
  const slowly = slow ? await slowSeeking(file, { long: Boolean(played?.length), info }) : null;
  if (!slowly) return null;
  const need = { why: /** @type {const} */ ('slow'), fps: slowly.fps, w: slowly.w, h: slowly.h, alpha: false };
  // Short stock inserts also used to transcode the entire take. Keep a whole
  // copy when the avoided work would not pay for the extra seeks and joins.
  const parts = partsOf(played ?? [], slowly.seconds);
  const used = parts?.reduce((n, [a, b]) => n + b - a, 0) ?? Infinity;
  if (slowly.seconds <= MAX_SECONDS &&
    (!parts || used > slowly.seconds / 2 || slowly.seconds - used < 8 + 2 * parts.length)) return need;
  return parts && used <= MAX_SECONDS ? { ...need, parts, seconds: slowly.seconds } : null;
}

/** Where `file`'s copy is kept in `root`'s cache, by the file's version: the path without its extension. */
const copyBase = (/** @type {string} */ file, /** @type {string} */ root, /** @type {import('node:fs').Stats} */ stat) =>
  join(root, '.promptcut', 'cache', 'seek', hash(Buffer.from(`${VERSION}\0${file}\0${stat.size}\0${stat.mtimeMs}`)));

/** What a copy of `file` says it is a copy of (cache-sweep.mjs): the file as its name was made from it (copyBase). */
const sourceNote = (/** @type {string} */ file, /** @type {import('node:fs').Stats} */ stat) => ({ v: VERSION, file, size: stat.size, mtimeMs: stat.mtimeMs });

/** @type {Map<string, { copy: string | null, at: number }>} what madeCopy found, by file and version */
const found = new Map();
/**
 * The copy of `file` already made in `root`'s cache (seekableCopies), or null; nothing is made. Asked on every request
 * a playing video makes, so a copy found is remembered, and one not found is looked for again a moment later; at once
 * with `recheck` (asked from another thread than the one that makes copies, which would hear of a new one too late).
 * One found is said to be used (cache-sweep.mjs).
 * @param {string} file @param {string} root @param {{ recheck?: boolean }} [options]
 */
export function madeCopy(file, root, { recheck = false } = {}) {
  let stat;
  try { stat = statSync(file); } catch { return null; }
  const key = `${root}\0${file}\0${stat.size}\0${stat.mtimeMs}`;
  const hit = found.get(key);
  if (hit && (hit.copy ? existsSync(hit.copy) : !recheck && Date.now() - hit.at < 2000)) {
    if (hit.copy) markUsed(hit.copy, sourceNote(file, stat));
    return hit.copy;
  }
  const base = copyBase(file, root, stat);
  const copy = [`${base}.mp4`, `${base}.webm`].find((f) => existsSync(f)) ?? null;
  found.set(key, { copy, at: Date.now() });
  if (copy) markUsed(copy, sourceNote(file, stat));
  return copy;
}

/**
 * In a page: whether the browser shows the first frame of the video at `url`. One it does not decode (ProRes; HEVC
 * without a chip for it) fails at once, or loads it and shows nothing: a file it can read but not decode has no
 * picture, and a film drawn from it is black.
 * @param {string} url
 */
export const firstFrame = (url) => new Promise((done) => {
  const video = document.createElement('video');
  video.muted = true;
  video.preload = 'auto';
  const end = (/** @type {boolean} */ shown) => { clearTimeout(timer); video.removeAttribute('src'); video.load(); done(shown); };
  const timer = setTimeout(() => end(false), 10_000);
  /* `loadeddata` says the file loaded, not that a picture came: a browser that cannot decode it (HEVC without a
     decoder for it) says it too, and shows nothing. A picture is what plays: without one, the file needs a copy
     the browser can play */
  video.addEventListener('loadeddata', () => end(video.videoWidth > 0), { once: true });
  video.addEventListener('error', () => end(false), { once: true });
  video.src = url;
});

/**
 * The copies `browser` needs of `files` to show them (seekableCopies, kept in `root`'s cache), each file asked of the
 * browser itself through a page that loads it from the site at `origin`, which serves `root`. `slow`: slow-seeking
 * ones too. A map from a file to its copy; it never fails: a video that can't be copied stays as it is, and is told
 * to `failed`. `played`: what the render plays of each file (filmVideoParts), for a copy of the parts of a long one.
 * @param {import('playwright-core').Browser} browser @param {string} origin @param {string} root @param {string[]} files
 * @param {{ signal?: AbortSignal, slow?: boolean, fine?: boolean, failed?: (file: string) => void, played?: Map<string, [number, number][] | null> }} [options]
 */
export async function browserCopies(browser, origin, root, files, { signal, slow = false, fine = false, failed, played } = {}) {
  if (!files.length) return new Map();
  /** @type {Promise<import('playwright-core').Page> | null} */
  let tester = null;
  const plays = async (/** @type {string} */ file) => {
    tester ??= browser.newPage();
    const url = `${origin.replace(/\/$/, '')}/${relative(root, file).split(sep).map(encodeURIComponent).join('/')}`;
    return (await tester).evaluate(firstFrame, url).catch(() => false);
  };
  try {
    return await seekableCopies(files, root, { signal, plays, slow, fine, failed, played });
  } catch {
    return new Map();
  } finally {
    if (tester) await (await tester).close().catch(() => {});
  }
}

/**
 * The copy of each of `files` that needs one (copyNeed), made in `root`'s cache (or found there from before): a map
 * from a file to its copy. A file that is fine as it is, or whose copy fails, is not in it; one whose copy fails is
 * told to `failed`. `plays`: whether the render's browser decodes a file; `slow`: whether slow-seeking ones get a copy
 * too (a render of more than a moment). `fine`: copies for a master export, kept apart from the preview's: as near the
 * file as a browser plays, so a dark gradient keeps its grain instead of breaking into bands. `played`: what the render
 * plays of each file (filmVideoParts): a slow-seeking file too long to copy whole gets a copy of those parts
 * (copyNeed), named by them, which only that render's film plays (partialCopy): the preview never finds it.
 * @param {string[]} files @param {string} root
 * @param {{ signal?: AbortSignal, plays?: (file: string) => Promise<boolean>, slow?: boolean, fine?: boolean, failed?: (file: string) => void, played?: Map<string, [number, number][] | null> }} [options]
 */
export async function seekableCopies(files, root, { signal, plays, slow = true, fine = false, failed, played } = {}) {
  const copies = new Map();
  outDir(root, 'seek');
  /* two at a time: on the processor each one keeps several cores busy; on the graphics chip it leaves them free */
  const queue = [...new Set(files)];
  const worker = async () => {
    for (let file = queue.shift(); file; file = queue.shift()) {
      if (signal?.aborted) return;
      let stat;
      try { stat = statSync(file); } catch { continue; }
      const base = copyBase(file, root, stat);
      /* madeCopy finds it from now on, without waiting out a miss it remembers; it is used now, whichever it is */
      const known = (/** @type {string} */ copy) => {
        copies.set(file, copy);
        /* one of some parts goes a day after its last use (staleCopy): a film edited since plays other parts */
        markUsed(copy, partialCopy(copy) ? { ...sourceNote(file, stat), partial: true } : sourceNote(file, stat));
        if (!copy.endsWith(FINE) && !partialCopy(copy)) found.set(`${root}\0${file}\0${stat.size}\0${stat.mtimeMs}`, { copy, at: Date.now() });
      };
      /* a copy of the parts a render plays of a long file: named by them (and the copy whole, were one there, first) */
      const wanted = played?.get(file) ? partsOf(/** @type {[number, number][]} */ (played.get(file))) : null;
      const ofParts = wanted ? `${base}-p${hash(Buffer.from(JSON.stringify(wanted))).slice(0, 8)}` : null;
      const made = [fine ? `${base}${FINE}` : `${base}.mp4`, `${base}.webm`, ...(ofParts ? [fine ? `${ofParts}${FINE}` : `${ofParts}.mp4`] : [])].find((f) => existsSync(f));
      if (made) { known(made); continue; }
      const need = await copyNeed(file, { plays, slow, played: wanted ? played?.get(file) : null });
      if (!need) continue;
      /* with an alpha to keep: VP9, which every Chromium decodes with its alpha; else H.264 */
      const named = need.parts && ofParts ? ofParts : base;
      const out = need.alpha ? `${base}.webm` : fine ? `${named}${FINE}` : `${named}.mp4`;
      /* one copy of a file at a time in this process (pages drawn at once may share a source): a render asking for one
         being made waits for it, and makes it itself when the render making it was cancelled */
      const shared = () => {
        let job = making.get(out);
        if (!job) {
          job = makeCopy(file, out, need, signal, fine && !need.alpha).finally(() => making.delete(out));
          making.set(out, job);
        }
        return job;
      };
      let result = await shared();
      if (result === 'cancelled' && !signal?.aborted) result = await shared();
      if (result === 'made') known(out);
      else if (result === 'failed') failed?.(file);
    }
  };
  const workerCount = Math.min(3, Math.max(2, Math.floor(cpus().length / 2)));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return copies;
}

/**
 * What a copy is made as (copyNeed): its frame rate and size (`scaled` when smaller than the video's), its alpha; a
 * graded one (gradeNeed) also the LUTs, by their names in the copy's folder (a 1D one `oneD`), and the matrix its
 * picture is read into RGB with; a copy of some parts of a long video (copyNeed) the parts, and the video's length.
 * A copy of only the frames a render shows (`frames`, shownRuns' runs) holds them at their times in the file, and is
 * given their `share` of the file's frames of the bitrate.
 * @typedef {'clean'|'bright'} CameraFinish
 * @typedef {{ delivery?: boolean, direct709?: boolean, movieScale?: number, metal709?: boolean, camera?: CameraFinish, fullRange?: boolean, hdr?: boolean, fps: number, w: number, h: number, alpha: boolean, scaled?: true, luts?: { name: string, oneD: boolean, gpuTable?: boolean }[], matrix?: string, mix?: { matte: string, mixer: number[] }, range?: { from: number, to: number }, parts?: [number, number][], seconds?: number, frames?: [number, number][], share?: number, onFrames?: (frames: number) => void }} CopyNeed
 */

/** The end of a master export's copy's name, beside the preview's `.mp4`. */
const FINE = '-fine.mp4';
/** Whether a copy holds some parts of its video only (seekableCopies): played by the render it was made for, never by the preview. @param {string} copy */
export const partialCopy = (copy) => /-p[0-9a-f]{8}(?:-fine)?\.mp4$/.test(copy);

/** @type {Map<string, Promise<'made' | 'failed' | 'cancelled'>>} the copies being made in this process, by their path */
const making = new Map();

/**
 * `file`'s copy written to `out`, under a name of its own until it is whole: another process making the same copy
 * never writes the same file, and the one renamed last is kept (the same picture). One that cannot replace a copy
 * already there (Windows, while a browser reads it) uses that copy.
 * `fine`: x264 on the processor at a quality near lossless, its grain kept (the chip's encoder at its bitrate smooths a
 * dark gradient's dither into bands). `need.luts`: graded by these LUT files, in `out`'s folder (gradeFilter).
 * @param {string} file @param {string} out @param {CopyNeed} need @param {AbortSignal} [signal]
 * @param {boolean} [fine]
 * @returns {Promise<'made' | 'failed' | 'cancelled'>}
 */
async function makeCopy(file, out, need, signal, fine = false) {
  if (signal?.aborted) return 'cancelled';
  /* another process making this very copy (an agent's look and Studio's export, at once): waited for, not made twice */
  const lock = `${out}.making`;
  let mine = false;
  for (;;) {
    const waited = await othersCopy(out, signal);
    if (waited === 'made' || waited === 'cancelled') return waited;
    /* waited too long: made here as well, the other's note left as it is */
    if (waited === 'late') break;
    try { writeFileSync(lock, String(process.pid), { flag: 'wx' }); mine = true; break; } catch (e) {
      /* taken a moment ago by another: waited for in turn. One that can't be written at all: made all the same */
      if (/** @type {NodeJS.ErrnoException} */ (e).code !== 'EEXIST') break;
    }
  }
  try { return await makeCopyNow(file, out, need, signal, fine); } finally {
    try { if (mine && readFileSync(lock, 'utf8') === String(process.pid)) rmSync(lock, { force: true }); } catch { /* gone */ }
  }
}

/** A copy being made by another process is given this long to be done before this one makes it too. */
const OTHERS_MOST_MS = 30 * 60_000;
/**
 * Whether `out` is being made by another process that is still running (its `.making` note says which): waited for
 * until it is there ('made'), the note is gone or its process is ('mine': this one takes it), it takes too long
 * ('late': made here too, the note left), or `signal` ('cancelled'). A note left by a process that is gone is cleared.
 * @param {string} out @param {AbortSignal} [signal] @returns {Promise<'made' | 'mine' | 'late' | 'cancelled'>}
 */
async function othersCopy(out, signal) {
  const lock = `${out}.making`, start = Date.now();
  for (;;) {
    if (existsSync(out)) return 'made';
    if (signal?.aborted) return 'cancelled';
    let note = '', since = 0;
    try { note = readFileSync(lock, 'utf8'); since = statSync(lock).mtimeMs; } catch { return 'mine'; }
    const pid = Number(note);
    /* this process's own (another render here making it): alive. A note half written (empty) is taken as alive a moment */
    let alive = pid === process.pid || (note === '' && Date.now() - since < 5000);
    if (!alive && note !== '') {
      try { alive = pid > 0 && Boolean(process.kill(pid, 0)); } catch (e) { alive = /** @type {NodeJS.ErrnoException} */ (e).code === 'EPERM'; }
    }
    if (!alive) {
      /* cleared only if it is still that process's note: another may have taken it since */
      try { if (readFileSync(lock, 'utf8') === note) rmSync(lock, { force: true }); } catch { /* gone */ }
      return 'mine';
    }
    if (Date.now() - start > OTHERS_MOST_MS) return 'late';
    await new Promise((r) => setTimeout(r, note === '' ? 50 : 400));
  }
}

/** makeCopy, once no other process is making the same copy. @param {string} file @param {string} out @param {CopyNeed} need @param {AbortSignal} [signal] @param {boolean} [fine] @returns {Promise<'made' | 'failed' | 'cancelled'>} */
async function makeCopyNow(file, out, need, signal, fine = false) {
  const gop = Math.max(1, Math.round(need.fps * COPY_GOP_S));
  const part = `${out}.part-${process.pid}-${randomBytes(4).toString('hex')}${extname(out)}`;
  /* High delivery gives the graded intermediate twice the preview rate. Neither
     should spend the final encode's detail budget before the image is drawn.
     Preview: about 19 Mbps at 1080p and 30 fps; the chip's encoder keeps the source's color tags only
     when told them. A copy of some of the frames (need.frames) is given twice their share of it: frames far apart
     are each more like a new picture than the next frame of a file is (measured: at their share alone, up to 0.8 dB
     further from the graded frame than a whole copy's) */
  const bits = Math.min(120e6, Math.max(4e6, ((need.w * need.h) || 1920 * 1080) * need.fps * (need.delivery ? 0.6 : 0.3))) * Math.min(1, Math.max(0.05, 2 * (need.share ?? 0.5)));
  /* decoded and written on the graphics chip when it can (encoders.mjs), else on the processor */
  let stalled = false;
  /**
   * One ffmpeg: the picture of `input` (its options and `-i`) encoded with `coding` into `target`, the same frames at
   * the same times (passthrough: no frame is added or dropped; and the frames' times as the file says them, not put
   * on a grid of its frame rate, which a file at 30.3 frames a second does not fit), the picture only. On the chip,
   * `target` must keep growing: one that does not for STALL_MS is stopped.
   * @param {string[]} input @param {string[]} coding @param {string} target @param {boolean} chip @param {Record<string, string>} [where]
   */
  const encode = async (input, coding, target, chip, where = {}) => {
    /* cancelled a moment before this encoder: none is started */
    if (signal?.aborted) throw new Error('cancelled');
    const copied = coding[0] === '-c' && coding[1] === 'copy';
    const run = ffmpeg([...input, '-map', '0:v:0', '-an', '-sn', '-dn', ...(copied ? [] : ['-fps_mode', 'passthrough', '-enc_time_base', 'demux']), ...coding, target], { ...where, onFrames: need.onFrames });
    /* its whole tree: an ffmpeg that is a shim (Windows' package managers) runs the real one as its child */
    const stop = () => kill(run.proc);
    signal?.addEventListener('abort', stop, { once: true });
    /* cancelled while the source's color tags were read, a moment before the encoder started: an abort that has
       happened is never heard, and the copy would be made to its end for a render that is gone */
    if (signal?.aborted) stop();
    let watch;
    const hung = new Promise((_, fail) => {
      if (!chip) return;
      let size = -1, since = Date.now();
      watch = setInterval(() => {
        let now = 0;
        try { now = statSync(target).size; } catch { /* not there yet */ }
        if (now !== size) { size = now; since = Date.now(); return; }
        if (Date.now() - since < STALL_MS) return;
        stalled = true;
        clearInterval(watch);
        stop();
        /* given a moment to end, so the next try never writes the part with it */
        const ended = run.done.catch(() => {});
        Promise.race([ended, new Promise((r) => setTimeout(r, 5000).unref())]).then(() => fail(new Error(`the graphics chip wrote nothing for ${STALL_MS / 1000} s`)));
      }, 1000);
    });
    try { await Promise.race([run.done, hung]); } finally { clearInterval(watch); signal?.removeEventListener('abort', stop); }
  };
  const make = async (/** @type {string | null} */ encoder, /** @type {string[]} */ decoding) => {
    const chip = Boolean(encoder) || decoding.length > 0;
    /* a chip that hung is not tried again for this copy: straight to the processor */
    if (chip && stalled) throw new Error('the graphics chip hung');
    /* cancelled while the chip was asked what it can do, before any encoder: none is started */
    if (signal?.aborted) throw new Error('cancelled');
    /* graded: the LUTs read from the copy's folder by names with nothing to escape (gradeLuts) */
    const graded = need.camera || need.luts?.length ? gradeFilter(need, need.alpha ? 'yuva420p' : encoder ? 'nv12' : 'yuv420p') : null;
    const coding = [
      ...(graded ? ['-vf', graded] : need.scaled ? ['-vf', `scale=${need.w}:${need.h}`] : []),
      ...(need.alpha ? ['-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-b:v', '0', '-crf', '18', '-row-mt', '1', '-deadline', 'realtime', '-cpu-used', '8',
        '-g', String(gop), '-keyint_min', String(gop), '-auto-alt-ref', '0', ...(graded ? GRADED_VP9_TAGS : [])]
        : encoder ? ['-pix_fmt', 'nv12', ...hardwareOptions(encoder, bits, { gop }), ...h264ColorTags(graded ? GRADED_TAGS : await colorTagsOf(file))]
          : ['-c:v', 'libx264', ...(need.camera ? ['-preset', 'veryfast', '-crf', '9', '-threads', '5']
            : fine ? ['-preset', 'veryfast', '-crf', '8', '-tune', 'grain'] : need.delivery ? ['-preset', 'veryfast', '-crf', '12'] : ['-preset', 'superfast', '-crf', '16']), '-g', String(gop), '-keyint_min', String(gop), '-pix_fmt', 'yuv420p',
            ...(graded ? h264ColorTags(GRADED_TAGS) : [])]),
      // The default movie clock rounds the MP4 edit list to milliseconds,
      // shifting even exact video PTS across a seek on variable-rate footage.
      ...(graded && !need.alpha && !need.frames && !need.parts ? ['-movie_timescale', String(need.movieScale ?? 1_000_000)] : []),
    ];
    /* graded: run in the copy's folder, where its LUTs are read by name */
    const where = graded ? { cwd: dirname(out) } : {};
    if (need.frames) {
      return writeFrames(file, part, { runs: need.frames, times: await frameTimes(file), coding, decoding, together: chip ? 3 : 2,
        encode: (input, how, target) => encode(input, how, target, chip && !(how[0] === '-c' && how[1] === 'copy'), where) });
    }
    if (need.parts) return encodeParts(coding, decoding, chip);
    /* a part of the file (need.range): from its first second, its picture starting at 0 */
    const trim = need.range ? ['-ss', String(need.range.from), '-t', String(need.range.to - need.range.from)] : [];
    const input = [...decoding, ...trim, '-i', file];
    const lut = need.luts?.[0]?.name;
    const gpuTable = need.luts?.length === 1 && need.luts[0].gpuTable;
    if (need.camera && graded && !need.alpha && !need.frames && !need.parts) {
      if (!fine && need.metal709 && !need.mix && gpuTable && lut) {
        // Temporal cleanup already outputs limited-range BT.709. Apply the
        // grade there, keeping the original luma lift after both passes.
        const { before, after } = cameraStages({ ...need, luts: [] }, 'yuv420p');
        if (await cameraMetal(input, before, after, coding.slice(2), part, dirname(out), signal, need.onFrames,
          { clean: true, full: false, lut })) return;
        if (signal?.aborted) throw new Error('cancelled');
        drop();
      }
      const { before, after } = cameraStages(need, 'yuv420p');
      if (await cameraMetal(input, before, after, coding.slice(2), part, dirname(out), signal, need.onFrames)) return;
    }
    if (encoder && !fine && need.metal709 && !need.camera && !need.hdr && !need.mix && !need.alpha &&
        gpuTable && lut) {
      if (need.direct709 && !signal?.aborted) {
        const ok = await gradeDirect(file, part, join(dirname(out), lut), {
          full: !!need.fullRange, bits, gop, range: need.range,
        }, signal, need.onFrames).catch(() => false);
        if (ok && await matchesWindow(file, part, need)) return;
        if (signal?.aborted) throw new Error('cancelled');
        drop();
      }
      const before = need.fullRange ? 'format=yuvj420p' : 'format=yuv420p';
      const after = 'format=nv12,setparams=color_primaries=bt709:color_trc=iec61966-2-1:colorspace=bt709:range=tv';
      if (await cameraMetal(input, before, after, coding.slice(2), part, dirname(out), signal, need.onFrames, { lut, full: !!need.fullRange })) return;
      if (signal?.aborted) throw new Error('cancelled');
    }
    await encode(input, coding, part, chip, where);
  };
  /* the parts of a long file (need.parts): each encoded with its own frames' times (writeParts); the join copied */
  const encodeParts = (/** @type {string[]} */ coding, /** @type {string[]} */ decoding, /** @type {boolean} */ chip) =>
    writeParts(file, part, { parts: need.parts ?? [], seconds: need.seconds, coding, decoding, together: chip ? 3 : 2,
      encode: (input, how, out) => encode(input, how, out, chip && !(how[0] === '-c' && how[1] === 'copy')) });
  /* a part that cannot be removed (Windows, a moment after its encoder ends) stays in the cache folder: it never fails
     the render that asked for the copy */
  const drop = () => { try { rmSync(part, { force: true }); } catch { /* left */ } };
  try {
    /* one with an alpha all on the processor: the chip's decoding (VideoToolbox) drops an HEVC's alpha layer, and says
       nothing */
    if (need.alpha || fine || need.camera) await make(null, []);
    else await onTheChip(await hardwareEncoder('h264', await encoders()), make, signal);
  } catch {
    drop();
    return signal?.aborted ? 'cancelled' : 'failed';
  }
  /* a file a virus scanner or the indexer holds for a moment refuses to move on Windows (EPERM, EACCES, EBUSY): tried
     again for a few seconds before the copy counts as not made */
  for (let i = 1; ; i++) {
    try {
      renameSync(part, out);
      return 'made';
    } catch (e) {
      if (existsSync(out)) { drop(); return 'made'; }
      if (i >= 12 || !['EPERM', 'EACCES', 'EBUSY'].includes(/** @type {NodeJS.ErrnoException} */ (e).code ?? '')) { drop(); return 'failed'; }
      await new Promise((r) => setTimeout(r, i * 100));
    }
  }
}

/**
 * `parts` of `file` (source seconds, as partsOf gives them) written to `target`, an MP4 whose every frame is where it is
 * in the file: each part encoded on its own with its frames' times (`-copyts`), from the frame at or after its start
 * (read from the packets there, not decoded), then the parts put one after another, each said to last until the next
 * one's first frame (in whole microseconds, so its offset comes to that frame's time exactly). Between two parts it
 * holds the frame before: what plays only these parts never sees it. With the file's first frame and its last, it
 * begins where the file does and is as long. No B-frames: their order put back across the joins kept a browser waiting
 * seconds for a frame it never showed. `encode(input, coding, out)` runs one ffmpeg: `input` its options and `-i`,
 * `coding` its output options (the picture's encoding, then the part's own), into `out`; `together` parts at once;
 * `onPart` told the share of parts written.
 * @param {string} file @param {string} target
 * @param {{ parts: [number, number][], seconds?: number, coding: string[], decoding?: string[], together?: number,
 *   encode: (input: string[], coding: string[], out: string) => Promise<unknown>, onPart?: (share: number) => void }} how
 */
export async function writeParts(file, target, { parts, seconds = Infinity, coding, decoding = [], together = 2, encode, onPart }) {
  const ends = /** @type {[number, number][]} */ (Number.isFinite(seconds) ? [[0, 0.1], [Math.max(0, seconds - 0.3), seconds]] : [[0, 0.1]]);
  const spans = joinSpans([...parts, ...ends]);
  const firsts = await Promise.all(spans.map(async ([a]) => {
    const at = (await probe(file, ['-select_streams', 'v:0', '-read_intervals', `${a}%${a + 3}`, '-show_entries', 'packet=pts_time', '-of', 'csv=p=0']))
      .trim().split('\n').map(Number).filter((t) => Number.isFinite(t) && t >= a - 1e-6);
    return at.length ? Math.min(...at) : null;
  }));
  /* at least a frame each: a part shorter than its first frame's length would write nothing */
  const kept = spans.flatMap(([, b], i) => (firsts[i] == null ? [] : [{ from: /** @type {number} */ (firsts[i]), to: Math.max(b, /** @type {number} */ (firsts[i]) + 0.05) }]));
  if (!kept.length) throw new Error('no frames in the parts');
  const work = mkdtempSync(join(tmpdir(), 'promptcut-parts-'));
  try {
    const queue = kept.map((_, i) => i);
    let written = 0;
    const one = async () => {
      for (let i = queue.shift(); i !== undefined; i = queue.shift()) {
        const { from, to } = kept[i];
        await encode([...decoding, '-ss', String(from), '-to', String(to), '-copyts', '-i', file], [...coding, '-bf', '0', '-muxdelay', '0', '-muxpreload', '0', '-f', 'mpegts'], join(work, `${i}.ts`));
        onPart?.(++written / kept.length);
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(kept.length, together)) }, one));
    const us = kept.map((k) => Math.round(k.from * 1e6));
    writeFileSync(join(work, 'parts.ffconcat'), `${['ffconcat version 1.0', ...kept.flatMap((_, i) => [`file '${i}.ts'`, ...(i + 1 < kept.length ? [`duration ${(us[i + 1] - us[i]) / 1e6}`] : [])])].join('\n')}\n`);
    await encode(['-f', 'concat', '-safe', '0', '-i', join(work, 'parts.ffconcat')], ['-c', 'copy'], target);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** Where a page's seek to a moment lands, after it: a millisecond into the frame (host.mjs SEEK_INSIDE_FRAME), half
    milliseconds more when a frame is slow to show (timeline.mjs onScreen: 2 ms at most), with room either side. A
    moment on a frame's very start (a clip at 4 times the speed of footage at the film's rate) is that frame alone. */
const SHOWN_FROM = 0.0002;
const SHOWN_TO = 0.005;
/** A frame kept by a copy of some frames is told by its time this closely (ffprobe says times to a microsecond). */
const FRAME_EPS = 0.0005;
/** A piece of a copy of some frames is no shorter than this when it is split to be written beside the others. */
const PIECE_LEAST_S = 6;
/** and holds at most this many runs: each is a term of its ffmpeg's filter, and a command line is short on Windows
    (32K characters; a run's term is about 40). */
const PIECE_MOST_RUNS = 250;

/** @type {Map<string, Promise<number[]>>} each video's frames' times, by its path and version */
const frameTimesKnown = new Map();

/** Never accept an AVFoundation edit-list or trim discrepancy, even on VFR clips.
 * @param {string} file @param {string} part @param {CopyNeed} need */
async function matchesWindow(file, part, need) {
  try {
    const start = need.range?.from ?? 0, end = need.range?.to ?? Infinity;
    const times = (await frameTimes(file)).filter(t => t >= start && t < end);
    if (!times.length) return false;
    const { streams, packets } = JSON.parse(await probe(part, ['-select_streams', 'v:0', '-show_entries',
      'stream=width,height,color_range,color_space,color_transfer,color_primaries:packet=pts_time', '-of', 'json']));
    const s = streams[0];
    return s.width === need.w && s.height === need.h && s.color_range === 'tv' && s.color_space === 'bt709' &&
      s.color_primaries === 'bt709' && s.color_transfer === 'iec61966-2-1' && packets.length === times.length &&
      times.every((t,i) => Math.abs(t - start - Number(packets[i].pts_time)) < .000002);
  } catch { return false; }
}

/**
 * The times of `file`'s picture's frames, in order: read from its packets, not decoded (an hour of 60 fps footage
 * reads in a second or two). Empty when they can't be read. @param {string} file @returns {Promise<number[]>}
 */
export function frameTimes(file) {
  let stat;
  try { stat = statSync(file); } catch { return Promise.resolve([]); }
  const id = `${file}\0${stat.size}\0${stat.mtimeMs}`;
  if (!frameTimesKnown.has(id)) {
    frameTimesKnown.set(id, probe(file, ['-select_streams', 'v:0', '-show_entries', 'packet=pts_time', '-of', 'csv=p=0'])
      .then((text) => text.split('\n').map((line) => Number.parseFloat(line)).filter(Number.isFinite).sort((a, b) => a - b), () => []));
    if (frameTimesKnown.size > 32) frameTimesKnown.delete(/** @type {string} */ (frameTimesKnown.keys().next().value));
  }
  return /** @type {Promise<number[]>} */ (frameTimesKnown.get(id));
}

/**
 * The frames of a file (`times`, its frames' times in order) a render that shows its moments `wanted` (source seconds)
 * draws: at each moment, the frame a seek to it lands in, and any a seek a little later lands in (SHOWN_FROM to
 * SHOWN_TO after it); the file's first frame and its last too, so a copy of them begins where the file does and is as long.
 * As runs of frames in a row, `[first, last]` times each, in order, and how many frames they hold.
 * @param {number[]} times @param {Iterable<number>} wanted @returns {{ runs: [number, number][], count: number }}
 */
export function shownRuns(times, wanted) {
  if (!times.length) return { runs: [], count: 0 };
  /** the index of the last frame at or before `t`, -1 for none */
  const last = (/** @type {number} */ t) => {
    let lo = 0, hi = times.length - 1, at = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (times[mid] <= t) { at = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return at;
  };
  const keep = new Uint8Array(times.length);
  keep[0] = 1;
  keep[times.length - 1] = 1;
  for (const w of wanted) {
    if (!Number.isFinite(w)) continue;
    const hi = last(w + SHOWN_TO);
    for (let i = Math.max(0, last(w + SHOWN_FROM)); i <= hi; i++) keep[i] = 1;
  }
  /** @type {[number, number][]} */
  const runs = [];
  let count = 0;
  for (let i = 0; i < times.length; i++) {
    if (!keep[i]) continue;
    count++;
    if (i > 0 && keep[i - 1]) /** @type {[number, number]} */ (runs.at(-1))[1] = times[i];
    else runs.push([times[i], times[i]]);
  }
  return { runs, count };
}

/**
 * The frames `runs` names of `file` (shownRuns) written to `target`, an MP4 with each of them at its time in the file
 * and held until the next one: a render that shows only those frames finds each where the file has it, and a copy of
 * a file played eight times as fast is an eighth of the work. Runs close together are read in one piece (a piece
 * decodes its stretch of the file from the key frame before it); pieces are split until there are `together` of them,
 * written at once, then joined as writeParts joins its parts. Each piece's ffmpeg keeps only its own frames (`select`
 * by their times), before the picture's filter, so nothing else is graded.
 * `times`: all of `file`'s frames' times (frameTimes). The copy is read back once written, and must hold the frames of
 * `runs` at their times, or it is removed and this throws: a piece a muxer misread (a short one) is never used.
 * @param {string} file @param {string} target
 * @param {{ runs: [number, number][], times: number[], coding: string[], decoding?: string[], together?: number,
 *   encode: (input: string[], coding: string[], out: string) => Promise<unknown> }} how
 */
export async function writeFrames(file, target, { runs, times, coding, decoding = [], together = 2, encode }) {
  if (!runs.length) throw new Error('no frames to write');
  /** @type {{ runs: [number, number][], joined: boolean }[]} pieces; `joined`: the next one goes on from it */
  const pieces = [];
  for (const run of runs) {
    const piece = pieces.at(-1);
    if (piece && run[0] - /** @type {[number, number]} */ (piece.runs.at(-1))[1] < PART_JOIN_S) {
      if (piece.runs.length < PIECE_MOST_RUNS) piece.runs.push(run);
      else { piece.joined = true; pieces.push({ runs: [run], joined: false }); }
    } else pieces.push({ runs: [run], joined: false });
  }
  const length = (/** @type {{ runs: [number, number][] }} */ p) => /** @type {[number, number]} */ (p.runs.at(-1))[1] - p.runs[0][0];
  while (pieces.length < together) {
    let longest = -1;
    for (const [i, p] of pieces.entries()) if (p.runs.length > 1 && length(p) >= 2 * PIECE_LEAST_S && (longest < 0 || length(p) > length(pieces[longest]))) longest = i;
    if (longest < 0) break;
    const p = pieces[longest], middle = p.runs[0][0] + length(p) / 2;
    const cut = Math.max(1, p.runs.findIndex(([a]) => a >= middle));
    pieces.splice(longest, 1, { runs: p.runs.slice(0, cut), joined: true }, { runs: p.runs.slice(cut), joined: p.joined });
  }
  /* each piece read from its first frame to its last (or to just before the next one's, which it goes on to): its
     select keeps only its own, so no frame is in two */
  const reads = pieces.map((p, i) => {
    const from = p.runs[0][0];
    const to = p.joined ? pieces[i + 1].runs[0][0] - FRAME_EPS : /** @type {[number, number]} */ (p.runs.at(-1))[1] + 0.05;
    const keep = `select='${anyOf(p.runs.map(([a, b]) => `between(t,${num(a - FRAME_EPS)},${num(b + FRAME_EPS)})`))}'`;
    const at = coding.indexOf('-vf');
    const own = at >= 0 ? coding.map((arg, k) => (k === at + 1 ? `${keep},${arg}` : arg)) : ['-vf', keep, ...coding];
    return { from, to, own };
  });
  const work = mkdtempSync(join(tmpdir(), 'promptcut-frames-'));
  try {
    const queue = reads.map((_, i) => i);
    /* the first to fail stops the rest taking more; all are waited for before the folder is removed */
    let failure = null;
    const one = async () => {
      for (let i = queue.shift(); i !== undefined && !failure; i = queue.shift()) {
        const { from, to, own } = reads[i];
        try {
          await encode([...decoding, '-ss', num(Math.max(0, from - FRAME_EPS)), '-to', num(to), '-copyts', '-i', file], [...own, '-bf', '0', '-muxdelay', '0', '-muxpreload', '0', '-f', 'mpegts'], join(work, `${i}.ts`));
        } catch (e) { failure ??= { e }; }
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(reads.length, together)) }, one));
    if (failure) throw failure.e;
    const us = reads.map((r) => Math.round(r.from * 1e6));
    writeFileSync(join(work, 'parts.ffconcat'), `${['ffconcat version 1.0', ...reads.flatMap((_, i) => [`file '${i}.ts'`, ...(i + 1 < reads.length ? [`duration ${(us[i + 1] - us[i]) / 1e6}`] : [])])].join('\n')}\n`);
    await encode(['-f', 'concat', '-safe', '0', '-i', join(work, 'parts.ffconcat')], ['-c', 'copy'], target);
    /* read back: every frame of the runs, at its time, and no other */
    const wanted = [];
    for (let i = 0, r = 0; i < times.length && r < runs.length;) {
      if (times[i] > runs[r][1] + FRAME_EPS) r++;
      else { if (times[i] >= runs[r][0] - FRAME_EPS) wanted.push(times[i]); i++; }
    }
    const got = (await probe(target, ['-select_streams', 'v:0', '-show_entries', 'packet=pts_time', '-of', 'csv=p=0']))
      .split('\n').map((line) => Number.parseFloat(line)).filter(Number.isFinite).sort((a, b) => a - b);
    if (got.length !== wanted.length || got.some((t, i) => Math.abs(t - wanted[i]) > 0.002)) {
      rmSync(target, { force: true });
      throw new Error(`the copy of some frames holds ${got.length} frames, not the ${wanted.length} it was made of`);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** Terms added up as a tree, not a chain: ffmpeg's expressions refuse a sum of a few hundred terms in a row (too deep).
    @param {string[]} terms @returns {string} */
const anyOf = (terms) => (terms.length === 1 ? terms[0] : `(${anyOf(terms.slice(0, terms.length >> 1))}+${anyOf(terms.slice(terms.length >> 1))})`);
/** A number as ffmpeg reads it: six places at most, no trailing zeros. */
const num = (/** @type {number} */ n) => (Number.isInteger(n) ? String(n) : n.toFixed(6).replace(/0+$/, '').replace(/\.$/, ''));

/* ── graded copies ────────────────────────────────────────────────────────── */

/** A graded copy's color: BT.709, with sRGB's transfer, which every browser shows as its pixels are (tagged BT.709's,
    Chromium on a Mac changes its tones once more). */
const GRADED_TAGS = { color_primaries: 'bt709', color_transfer: 'iec61966-2-1', color_space: 'bt709', color_range: 'tv' };
const GRADED_VP9_TAGS = ['-color_primaries', 'bt709', '-color_trc', 'iec61966-2-1', '-colorspace', 'bt709', '-color_range', 'tv'];

/**
 * The filter that grades a copy's picture: read into 16-bit RGB at the source's own depth (`need.matrix`: how its YUV
 * is read, auto from its tags), through each LUT in turn (tetrahedral, as graders' tools do), then into `pix`
 * (BT.709's matrix, video range), tagged as GRADED_TAGS says.
 * @param {CopyNeed} need @param {string} pix
 */
export function gradeFilter(need, pix) {
  if (need.camera) {
    const { before, after } = cameraStages(need, pix);
    return [before, 'nlmeans=s=3.0:p=5:r=9:pc=3:rc=5', after].join(',');
  }
  return applyLook(need, pix);
}

/** @param {CopyNeed} need @param {string} pix @param {boolean} [cleaned] */
function applyLook(need, pix, cleaned = false) {
  if (need.mix && need.luts?.length === 1 && !need.alpha) return mixFilter(need, pix);
  const flags = cleaned ? ':flags=accurate_rnd+full_chroma_int' : '';
  return [
    `scale=${need.scaled ? `w=${need.w}:h=${need.h}:` : ''}in_color_matrix=${need.matrix ?? 'auto'}${cleaned ? ':in_range=tv' : ''}${flags}`,
    `format=${need.alpha ? 'gbrap16le' : 'gbrp16le'}`,
    ...(need.luts ?? []).map((lut) => (lut.oneD ? `lut1d=file=${lut.name}` : `lut3d=file=${lut.name}:interp=tetrahedral`)),
    'scale=out_color_matrix=bt709:out_range=tv' + flags,
    `format=${pix}`,
    'setparams=color_primaries=bt709:color_trc=iec61966-2-1:colorspace=bt709:range=tv',
  ].join(',');
}

/**
 * Reduce sensor noise before the look can amplify it. The lift peaks in
 * midtones and is zero at black and white. No sharpening or face masking.
 * @param {CopyNeed} need @param {string} pix
 */
function cameraStages(need, pix) {
  const matrix = need.matrix === 'bt601' ? 'bt601' : 'bt709';
  const scale = need.scaled ? `w=${need.w}:h=${need.h}:` : '';
  const grade = !need.luts?.length && matrix === 'bt709'
    ? `format=${pix},setparams=color_primaries=bt709:color_trc=iec61966-2-1:colorspace=bt709:range=tv`
    : applyLook({ ...need, scaled: undefined, matrix }, pix, true);
  const before = [
    `scale=${scale}in_range=${need.fullRange ? 'pc' : 'tv'}:out_range=tv:in_color_matrix=${need.matrix ?? 'auto'}:out_color_matrix=${matrix}`,
    'format=yuv420p,setparams=range=tv',
    'atadenoise=0a=0.035:0b=0.09:1a=0.044:1b=0.12:2a=0.044:2b=0.12:s=7',
  ].join(',');
  const after = [
    grade,
    ...(need.camera === 'bright' ? ["lutyuv=y='if(between(val,16,235),floor(0.5+val+13*sin(PI*(val-16)/219)),val)'"] : []),
  ].join(',');
  return { before, after };
}

/**
 * gradeFilter's for a look that grades the person and the background apart (need.mix, MIX): the background changed by
 * its matrix, laid under the picture by the matte (feathered, blended between its pictures, given each picture's own
 * time by a small copy of it, and at its size: the part of the file a copy holds starts at its own second of the
 * matte), then the one LUT, all in 16-bit RGB.
 * @param {CopyNeed} need @param {string} pix
 */
function mixFilter(need, pix) {
  const { matte, mixer } = /** @type {NonNullable<CopyNeed['mix']>} */ (need.mix), from = need.range?.from ?? 0;
  const terms = ['rr', 'rg', 'rb', 'gr', 'gg', 'gb', 'br', 'bg', 'bb'].map((name, i) => `${name}=${mixer[i]}`).join(':');
  return [
    `scale=${need.scaled ? `w=${need.w}:h=${need.h}:` : ''}in_color_matrix=${need.matrix ?? 'auto'},format=gbrp16le,split=3[pc_person][pc_b][pc_c]`,
    `[pc_b]colorchannelmixer=${terms}[pc_behind]`,
    /* the matte's pictures on the picture's own times (alphamerge gives one for each of its first input's), its last
       held for as long as the picture goes on: maskedmerge makes a picture for every one any of its inputs has */
    `[pc_c]scale=256:144:flags=neighbor,format=yuv420p[pc_clock]`,
    `movie=${matte}:seek_point=${from},setpts=PTS-${from}/TB,format=gray,gblur=sigma=1,tpad=stop=-1:stop_mode=clone,framerate=fps=30,scale=256:144[pc_held]`,
    `[pc_clock][pc_held]alphamerge=shortest=1,alphaextract,scale=${need.w}:${need.h}:flags=bilinear,format=gbrp16le[pc_matte]`,
    `[pc_behind][pc_person][pc_matte]maskedmerge,lut3d=file=${need.luts?.[0].name}:interp=tetrahedral,scale=out_color_matrix=bt709:out_range=tv,format=${pix},`
      + 'setparams=color_primaries=bt709:color_trc=iec61966-2-1:colorspace=bt709:range=tv',
  ].join(';');
}

/**
 * A look that grades a person and the background behind them apart (Auto Cut's): its first line names the person's
 * matte (a small video, white where the person is) by its path from the LUT's folder, the version of the footage it is
 * of (size:mtime), and the 3×3 matrix (colorchannelmixer's, row by row) the background is changed by before the LUT:
 * `# promptcut-mix matte="…" source="…" mixer="…"`. Elsewhere that line is a comment and the LUT is the whole picture's.
 */
const MIX = /^# promptcut-mix matte="([^"\n]+)" source="(\d+):([\d.]+)" mixer="((?:-?\d+(?:\.\d+)? ){8}-?\d+(?:\.\d+)?)"\r?\n/;
/** @typedef {{ matte: string, size: number, mtimeMs: number, mixer: number[] }} Mix */
/** @type {Map<string, { content: string, oneD: boolean, size3d: number | null, mix: Mix | null }>} each LUT file's contents, by its path and version */
const lutFacts = new Map();
/**
 * A LUT file's contents, as a hash (`content`), whether it is a 1D one (`.cube`'s LUT_1D_SIZE), its 3D grid's points a
 * side (`size3d`, `.cube`'s LUT_3D_SIZE; null without) and the mix its first line names (MIX); null when it can't be
 * read. Read once a version: a 65-point LUT is several MB.
 * @param {string} file @param {Buffer} [body] its bytes, read already
 */
function lutOf(file, body) {
  let stat;
  try { stat = statSync(file); } catch { return null; }
  const key = `${file}\0${stat.size}\0${stat.mtimeMs}`;
  let facts = body ? undefined : lutFacts.get(key);
  if (!facts) {
    try { body ??= readFileSync(file); } catch { return null; }
    const text = body.toString('latin1'), mix = MIX.exec(text);
    const size3d = Number(/^[ \t]*LUT_3D_SIZE[ \t]+(\d+)/m.exec(text)?.[1]) || null;
    facts = { content: createHash('sha1').update(body).digest('hex').slice(0, 16), oneD: /^[ \t]*LUT_1D_SIZE\b/m.test(text), size3d,
      mix: mix && { matte: mix[1], size: Number(mix[2]), mtimeMs: Number(mix[3]), mixer: mix[4].split(' ').map(Number) } };
    lutFacts.set(key, facts);
  }
  return facts;
}

/** Seconds a graded copy of a part of its file keeps on each side of it: room to scrub past a cut. */
const GRADE_MARGIN = 1;
/**
 * The part of its file a graded copy holds for a clip playing `time` ([in, out] source seconds, its `#t=`): whole
 * seconds around it with GRADE_MARGIN either side, so nearby clips of a file share it; null (the whole file) without.
 * @param {readonly number[] | null | undefined} time @returns {{ from: number, to: number } | null}
 */
export function gradeRange(time) {
  if (!time || time.length !== 2 || !(time[1] > time[0])) return null;
  return { from: Math.max(0, Math.floor(time[0] - GRADE_MARGIN)), to: Math.ceil(time[1] + GRADE_MARGIN) };
}

// Use exactly the same operation identity for a small shot file in the
// bake and in a finished export. The ProcessList id belongs to the clip,
// and changing it alone cannot affect any output pixel.
/** @param {string} lut */
function shotTransform(lut) {
  const ops = parseColorTransform(readFileSync(lut, 'utf8'), lut);
  const canonical = JSON.stringify(ops, (_, value) => {
    if (ArrayBuffer.isView(value)) return [value.constructor.name, Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('base64')];
    if (typeof value === 'number' && !Number.isFinite(value)) return String(value);
    return Object.is(value, -0) ? '-0' : value;
  });
  return { ops, key: 'ops-' + createHash('sha256').update(canonical).digest('hex') };
}

/** @type {WeakMap<object, string>} keyed by the versioned facts from lutOf */
const shotKeys = new WeakMap();
/** @param {string} lut @param {{content:string}} facts */
function shotKey(lut, facts) {
  const known = shotKeys.get(facts);
  if (known) return known;
  try {
    const key = statSync(lut).size <= 65536 ? shotTransform(lut).key : facts.content;
    shotKeys.set(facts, key);
    return key;
  } catch { return facts.content; } // Keep unreadable transforms separate. The bake reports errors.
}

/**
 * The name of `file`'s copy graded by `luts` (LUT files, in order), by the file's version, the LUTs' contents,
 * `fine` (a master export's) and the part of the file it holds (`range`, gradeRange; null: all of it): a LUT
 * changed in place makes a new copy. For small CTF/CLF files in a finished color-only export the contents are
 * the parsed operations: shot names and comments alone don't change the picture. Null when a file can't be read.
 * A copy without LUTs is named as ever
 * (copyBase). The file is named by its path in the project (`root`), the matte a look mixes by by its own name in the
 * project's cache: a project moved, or copied with its cache, finds its copies where they are.
 * @param {string} root @param {string} file @param {string[]} luts @param {boolean} [fine] @param {{ from: number, to: number } | null} [range]
 * @param {CameraFinish} [camera] @param {boolean} [delivery] High export, separate from a player copy.
 */
export function gradeKey(root, file, luts, fine = false, range = null, camera = undefined, delivery = false) {
  let stat;
  try { stat = statSync(file); } catch { return null; }
  const contents = [];
  for (const lut of luts) {
    const facts = lutOf(lut);
    if (!facts) return null;
    contents.push(!camera && (delivery || fine) && TRANSFORM.test(lut) ? shotKey(lut, facts) : facts.content);
  }
  /* and the matte its look mixes by, as it is now (or not there): a matte made again, gone or back is another copy */
  const mix = mixOf(file, luts), matte = mix ? statSync(mix.matte) : null;
  return hash(Buffer.from(`${VERSION}\0${relative(root, file).split(sep).join('/')}\0${stat.size}\0${stat.mtimeMs}\0graded${GRADE_VERSION}${camera ? ' camera-v1-' + camera : fine ? ' fine' : delivery ? ' delivery' : ''}${range ? ` ${range.from}-${range.to}` : ''}\0${contents.join('\0')}\0${mix && matte ? `${basename(mix.matte)}\0${matte.size}\0${matte.mtimeMs}` : ''}`));
}

/** The graded copy named `key` (gradeKey) in `root`'s cache, or null; nothing is said of its use. @param {string} root @param {string} key */
function gradedFile(root, key) {
  if (!/^[0-9a-f]{12}(?:-p[0-9a-f]{8})?$/.test(key)) return null;
  const base = join(root, '.promptcut', 'cache', 'seek', key);
  return [`${base}.mp4`, `${base}.webm`].find((f) => existsSync(f)) ?? null;
}

/**
 * The graded copy named `key` (gradeKey) made in `root`'s cache, or null. One found is said to be used
 * (cache-sweep.mjs). @param {string} root @param {string} key
 */
export function gradedCopy(root, key) {
  const copy = gradedFile(root, key);
  if (copy) markUsed(copy);
  return copy;
}

/**
 * What a graded copy says it is a copy of (cache-sweep.mjs): its file, as sourceNote, and each LUT file as it is. Null
 * when one of them can't be read.
 * @param {{ file: string, luts: string[] }} grade
 */
function gradeNote({ file, luts }) {
  try {
    return { ...sourceNote(file, statSync(file)), grade: GRADE_VERSION, luts: luts.map((lut) => { const stat = statSync(lut); return { file: lut, size: stat.size, mtimeMs: stat.mtimeMs }; }) };
  } catch {
    return null;
  }
}

/**
 * What `file`'s graded copy is made as (CopyNeed, without its LUTs): every graded clip gets one, whatever its codec, so
 * only a side past H.264's scales it down. Null when ffprobe finds no picture in it.
 * @param {string} file @returns {Promise<CopyNeed | null>}
 */
async function gradeNeed(file) {
  let stat;
  try { stat = statSync(file, { bigint: true }); } catch { return null; }
  const key = [file, stat.size, stat.ino, stat.mtimeNs, stat.ctimeNs].join('\0');
  const hit = gradeProbes.get(key);
  if (hit) return hit;
  if (gradeProbes.size >= 128) gradeProbes.delete(/** @type {string} */ (gradeProbes.keys().next().value));
  const pending = inspectGrade(file);
  gradeProbes.set(key, pending);
  // A transient failure (for instance a media drive coming online) is retryable.
  const result = await pending;
  if (!result && gradeProbes.get(key) === pending) gradeProbes.delete(key);
  return result;
}

/** @type {Map<string, Promise<CopyNeed | null>>} */
const gradeProbes = new Map();

/** @param {string} file @returns {Promise<CopyNeed | null>} */
async function inspectGrade(file) {
  let info;
  try {
    info = JSON.parse(await probe(file, ['-select_streams', 'v:0', '-show_entries', `stream=codec_name,width,height,duration,avg_frame_rate,time_base,color_space,color_range,color_transfer,${ALPHA_ENTRIES}:stream_side_data=rotation`, '-of', 'json']));
  } catch { return null; }
  const stream = info.streams?.[0];
  /* as it is shown: a phone's video turned a quarter (ffmpeg turns its pictures as it reads them) */
  const turned = Math.abs(Number(stream?.side_data_list?.find((/** @type {{ rotation?: number }} */ d) => d.rotation != null)?.rotation) || 0) % 180 === 90;
  const [w, h] = (turned ? [stream?.height, stream?.width] : [stream?.width, stream?.height]).map(Number);
  if (!(w > 0 && h > 0)) return null;
  const [n, d] = String(stream.avg_frame_rate).split('/').map(Number);
  const fit = MAX_SIDE / Math.max(w, h);
  const even = (/** @type {number} */ side) => Math.max(2, Math.round((side * fit) / 2) * 2);
  const scale = Number(String(stream.time_base).split('/')[1]);
  return {
    movieScale: Number.isSafeInteger(scale) && scale > 0 && scale <= 1_000_000 ? scale : 1_000_000,
    fps: n > 0 && d > 0 ? n / d : 30,
    ...(fit < 1 ? { w: even(w), h: even(h), scaled: /** @type {const} */ (true) } : { w, h }),
    alpha: hasAlpha(stream),
    seconds: Number(stream.duration) || undefined,
    direct709: ['h264', 'hevc'].includes(stream.codec_name) && /\.(mov|mp4|m4v)$/i.test(file),
    metal709: stream.color_space === 'bt709' && ['yuv420p', 'yuvj420p'].includes(stream.pix_fmt) &&
      ['pc', 'tv'].includes(stream.color_range) && fit >= 1,
    fullRange: stream.color_range === 'pc' || /^yuvj/.test(stream.pix_fmt ?? ''),
    hdr: ['smpte2084', 'arib-std-b67'].includes(stream.color_transfer),
    // The live LUT samples the decoded video texture. For an untagged SD
    // source Chromium decodes BT.601. Use the source dimensions before
    // display rotation or resizing, and let explicit matrix tags win.
    matrix: stream.color_space && stream.color_space !== 'unknown' ? 'auto'
      : stream.width <= 704 && stream.height <= 576 ? 'bt601' : 'bt709',
  };
}

/** A color transform file, evaluated by src/color rather than read by ffmpeg. */
const TRANSFORM = /\.(ctf|clf)$/i;
/** Points on each side of the LUT a list of transforms is baked into (measured on real footage through a strong
    grade and ACES 2's output: 0.1 of an 8-bit code on average, p99.9 under 3; a colour graded past the display's
    gamut can land a few codes off at its edge, as with any LUT) */
const BAKED_SIZE = 65;
// A single 65³ grade can tie up the Studio server for a second. Bake off
// the UI request path, sharing both cached and in-flight transforms.
/** @type {Map<string, Promise<void>>} */
const baking = new Map();

// Many cuts of the same camera share a costly input color transform.
// Keep one completed grid (~6.3 MiB at size 65), keyed by the exact first
// transform. A worker owns its output until it exits successfully.
/** @type {{ key: string, grid: Float64Array } | undefined} */
let inputGrid;

/** @param {string[]} paths @param {string} target */
async function bakeToFile(paths, target) {
  const part = target + '.part-' + process.pid + '-' + randomBytes(4).toString('hex');
  try {
    const inputs = paths.map(path => ({ path, text: readFileSync(path, 'utf8') }));
    const first = inputs[0];
    const key = inputs.length > 1 && TRANSFORM.test(first.path) && first.text.includes('ACESOutputTransform')
      ? createHash('sha256').update(extname(first.path)).update(first.text).digest('hex') : null;
    const reuse = key && inputGrid?.key === key ? inputGrid.grid : undefined;
    const save = key && !reuse ? new Float64Array(new SharedArrayBuffer(BAKED_SIZE ** 3 * 3 * 8)) : undefined;
    const job = { inputs, size: BAKED_SIZE, part, reuse, save };
    const workerModule = new URL('./grade-worker.mjs', import.meta.url);
    try {
      await new Promise((resolve, reject) => {
        const worker = new Worker(workerModule, { workerData: job });
        worker.once('error', reject);
        worker.once('exit', code => code === 0 ? resolve(undefined) : reject(new Error('Color worker stopped.')));
      });
      if (key && save) inputGrid = { key, grid: save };
    } catch {
      // A runtime without worker support can still render the same grade.
        const { bake, cubeText } = await import('./color/ops.mjs');
      const ops = inputs.flatMap(input => parseColorTransform(input.text, input.path));
      writeFileSync(part, cubeText(bake(ops, { size: BAKED_SIZE })));
    }
    renameSync(part, target);
  } finally {
    rmSync(part, { force: true });
  }
}

/**
 * `luts` (files, in order) evaluated as one transform and baked into a `.cube` in `dir`, named by the files' contents:
 * its name, or null when one can't be read or evaluated.
 * @param {string[]} luts @param {string} dir
 */
async function bakedGrade(luts, dir) {
  try {
    // A shot id in ProcessList is metadata. Only share the expensive 65³
    // bake if the parser produced the same ordered operations (including
    // typed arrays). Large tables keep their cached byte hashes.
    const transforms = luts.map(lut => {
      if (TRANSFORM.test(lut) && statSync(lut).size <= 65536) {
        return shotTransform(lut);
      }
      const key = lutOf(lut)?.content;
      if (!key) throw new Error('Unreadable transform');
      return { key: extname(lut).toLowerCase() + '-' + key };
    });
    const key = [BAKED_SIZE, ...transforms.map(t => t.key)].join('\0');
    const name = `grade-${createHash('sha1').update(key).digest('hex').slice(0, 16)}.cube`;
    if (existsSync(join(dir, name))) { markUsed(join(dir, name)); return name; }
    const target = join(dir, name);
    let pending = baking.get(target);
    if (!pending) {
      pending = bakeToFile(luts, target).finally(() => baking.delete(target));
      baking.set(target, pending);
    }
    await pending;
    markUsed(join(dir, name));
    return name;
  } catch {
    return null;
  }
}

/**
 * The mix (MIX) that `file`'s copy graded by `luts` is made with: only when its one LUT names one, the footage is the
 * version its matte is of, and the matte is a regular MP4 in the matte folder (`.promptcut/cache/matte/`) of the project
 * the LUT is in (the nearest), links resolved: never a file elsewhere. Its path, matrix and identity (`id`: path, size and time, for
 * the copy's key); null otherwise (the copy is graded by the LUT alone).
 * @param {string} file @param {string[]} luts
 */
function mixOf(file, luts) {
  const mix = luts.length === 1 ? lutOf(luts[0])?.mix : null;
  if (!mix) return null;
  try {
    const source = statSync(file);
    if (source.size !== mix.size || source.mtimeMs !== mix.mtimeMs) return null;
    /* the LUT's own project: the nearest folder above it with a .promptcut (never an outer project's) */
    let project = dirname(realpathSync(luts[0]));
    while (!existsSync(join(project, '.promptcut')) && dirname(project) !== project) project = dirname(project);
    const matte = realpathSync(resolve(dirname(luts[0]), mix.matte));
    if (dirname(matte) !== join(project, '.promptcut', 'cache', 'matte') || !/^[0-9a-f]{24}\.mp4$/.test(basename(matte))) return null;
    const stat = statSync(matte), id = `${matte}\0${stat.size}\0${stat.mtimeMs}`;
    if (!stat.isFile()) return null;
    /* an MP4 (its first box a file type), read once a version */
    if (!mattes.has(id)) mattes.set(id, readFileSync(matte).toString('latin1', 4, 8) === 'ftyp');
    return mattes.get(id) ? { matte, mixer: mix.mixer, id } : null;
  } catch {
    return null;
  }
}
/** @type {Map<string, boolean>} whether each matte (by its identity) is an MP4 */
const mattes = new Map();

/** @type {Map<string, Promise<'made' | 'failed' | 'cancelled'>>} the graded copies being made in this process, by their key and folder */
const grading = new Map();
/**
 * `grade`'s copy (key `key`) made in `root`'s cache: its LUTs copied beside it under their contents' names, which a
 * filter reads with nothing to escape, then the copy (makeCopy). One at a time a copy in this process.
 * `frames`: only those frames (sparseGrade), named apart (`-p` and their tag).
 * @param {{ file: string, luts: string[], delivery?: boolean, camera?: CameraFinish, range?: { from: number, to: number } | null }} grade @param {string} root
 * @param {string} key @param {boolean} fine @param {AbortSignal} [signal]
 * @param {{ runs: [number, number][], share: number, tag: string } | null} [frames]
 * @param {(frames: number) => void} [onFrames]
 * @param {() => void} [onEncode]
 */
function makeGraded(grade, root, key, fine, signal, frames = null, onFrames, onEncode) {
  const name = frames ? `${key}-p${frames.tag}` : key;
  const id = `${root}\0${name}`;
  let job = grading.get(id);
  if (!job) {
    job = (async () => {
      const need = await gradeNeed(grade.file);
      if (!need || (grade.camera && (need.hdr || need.alpha))) return /** @type {const} */ ('failed');
      const dir = outDir(root, 'seek');
      const luts = [];
      /* a list with a color transform file: the whole list baked into one LUT, named by its files' contents */
      if (grade.luts.some((lut) => TRANSFORM.test(lut))) {
        const baked = await bakedGrade(grade.luts, dir);
        if (!baked) return /** @type {const} */ ('failed');
        luts.push({ name: baked, oneD: false, gpuTable: true });
      }
      /* a file the filter reads, copied beside the copy under its contents' name: false when it can't be */
      const place = (/** @type {Buffer} */ body, /** @type {string} */ name) => {
        if (!existsSync(join(dir, name))) {
          const part = join(dir, `${name}.part-${process.pid}-${randomBytes(4).toString('hex')}`);
          try { writeFileSync(part, body); renameSync(part, join(dir, name)); } catch { rmSync(part, { force: true }); if (!existsSync(join(dir, name))) return false; }
        }
        markUsed(join(dir, name));
        return true;
      };
      for (const lut of luts.length ? [] : grade.luts) {
        let body;
        try { body = readFileSync(lut); } catch { return /** @type {const} */ ('failed'); }
        const facts = lutOf(lut, body);
        if (!facts) return /** @type {const} */ ('failed');
        const name = `lut-${facts.content}.cube`;
        if (!place(body, name)) return /** @type {const} */ ('failed');
        // The native reader also validates every row and rejects extra directives.
        const gpuTable = !facts.oneD && !facts.mix && [17, 33, 65].includes(facts.size3d ?? 0) &&
          !/^[ \t]*(?:DOMAIN_|LUT_3D_INPUT_RANGE)/im.test(body.toString('latin1'));
        luts.push({ name, oneD: facts.oneD, gpuTable });
      }
      /* the person and the background apart (not for a picture with an alpha): the matte beside the copy too */
      const found = need.alpha || luts.length !== 1 ? null : mixOf(grade.file, grade.luts);
      let mix;
      if (found) {
        mix = { matte: `matte-${createHash('sha1').update(found.id).digest('hex').slice(0, 16)}.mp4`, mixer: found.mixer };
        try { if (!place(readFileSync(found.matte), mix.matte)) mix = undefined; } catch { mix = undefined; }
      }
      /* a LUT changed while it was read: this key's copy would be of other contents */
      if (gradeKey(root, grade.file, grade.luts, fine, grade.range ?? null, grade.camera, grade.delivery) !== key) return /** @type {const} */ ('failed');
      /* only the frames a render shows (sparseGrade): at their times in the file, whatever part of it the clip plays */
      if (frames && (need.alpha || mix)) return /** @type {const} */ ('failed');
      if (need.direct709 && need.metal709 && !fine && !mix && !frames && !grade.camera) onEncode?.();
      const which = frames ? { frames: frames.runs, share: frames.share } : grade.range ? { range: grade.range } : {};
      return makeCopy(grade.file, join(dir, `${name}${need.alpha ? '.webm' : '.mp4'}`), { ...need, onFrames, delivery: grade.delivery, camera: grade.camera, luts, ...(mix ? { mix } : {}), ...which }, signal, fine && !need.alpha);
    })().finally(() => grading.delete(id));
    grading.set(id, job);
  }
  return job;
}

/**
 * The copies of `grades` ({ file, luts }, filmGrades) graded by their LUTs, made in `root`'s cache (or found there from
 * before): a map from each one's key (gradeKey) to its copy. One that can't be made (a LUT ffmpeg does not read) is
 * told to `failed`, and its clip is played as it is. `fine`: copies for a master export (seekableCopies).
 * A grade that says the moments its render shows of its file (`times`, source seconds) gets a copy of only those
 * frames when they are few (sparseGrade: a clip sped up, a render of a part of the film), at their times in the file
 * (partialCopy says so of its name: it starts at second 0, whatever part its clip plays), under the same key.
 * @param {{ file: string, luts: string[], range?: { from: number, to: number } | null, times?: number[], camera?: CameraFinish }[]} grades @param {string} root
 * @param {{ signal?: AbortSignal, fine?: boolean, delivery?: boolean, cameraProgress?: (frames: number, done: number, total: number, estimated?: number) => void, progress?: (done: number, total: number) => void, failed?: (grade: { file: string, luts: string[], camera?: CameraFinish }) => void }} [options]
 */
export async function gradedCopies(grades, root, { signal, fine = false, delivery = false, failed, progress, cameraProgress } = {}) {
  /** @type {Map<string, string>} */
  const copies = new Map();
  /* grades of one key (one file, LUTs of the same contents under other names) are one copy: shown at the moments of
     all of them, or whole when any of them does not say its moments */
  /** @type {Map<string, { grade: typeof grades[number] & {delivery?: boolean}, all: typeof grades }>} */
  const byKey = new Map();
  for (const grade of grades) {
    const key = gradeKey(root, grade.file, grade.luts, fine, grade.range ?? null, grade.camera, delivery);
    if (!key) { failed?.(grade); continue; }
    const had = byKey.get(key);
    if (!had) byKey.set(key, { grade: { ...grade, delivery }, all: [grade] });
    else {
      had.all.push(grade);
      had.grade.times = had.grade.times && grade.times ? [...had.grade.times, ...grade.times] : undefined;
    }
  }
  const queue = [...byKey.entries()];
  if (queue.length) progress?.(0, queue.length);
  // Count source frames separately from final timeline frames. Overlapping
  // workers contribute once each, even on a software retry.
  let processed = 0, estimated = 0;
  // Reuse encoder probes across cuts. Cached copies need no processing.
  const workerCount = Math.min(3, Math.max(2, Math.floor(cpus().length / 2)));
  /** @type {Map<string, number>} */
  const costs = new Map();
  if (cameraProgress) {
    const pending = queue.filter(([key]) => !gradedFile(root, key));
    await Promise.all(Array.from({ length: Math.min(workerCount, pending.length) }, async () => {
      while (!signal?.aborted) {
        const next = pending.shift();
        if (!next) return;
        const [key, { grade }] = next;
        const info = await gradeNeed(grade.file);
        if (!info?.seconds || !info.fps) continue;
        const end = Math.min(info.seconds, grade.range?.to ?? Infinity);
        const count = Math.round((end - (grade.range?.from ?? 0)) * info.fps);
        if (count > 0) { costs.set(key, count); estimated += count; }
      }
    }));
  }
  // Overlap CPU color preparation with the hardware encoder. Stay at most
  // one batch ahead, share bakedGrade's pending jobs and always revalidate
  // through makeGraded before using a table.
  const started = new Set();
  /** @type {Set<Promise<string | null>>} */
  const pendingBakes = new Set();
  const prepareNext = () => {
    if (process.platform !== 'darwin' || process.arch !== 'arm64' || signal?.aborted || pendingBakes.size >= workerCount) return;
    for (const [key, { grade }] of queue.slice(0, workerCount)) {
      if (started.has(key) || !grade.luts.some(path => TRANSFORM.test(path)) || gradedFile(root, key)) continue;
      started.add(key);
      const task = bakedGrade(grade.luts, outDir(root, 'seek'));
      pendingBakes.add(task);
      void task.finally(() => pendingBakes.delete(task));
      break;
    }
  };
  const worker = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      if (signal?.aborted) return;
      const [key, { grade, all }] = next;
      /* a render that says what it shows (`times`) gets a copy of those frames alone, when they are few enough and no
         whole copy is made already (the preview's, a take's, an export's before) */
      let frames = !grade.camera && grade.times?.length && !gradedFile(root, key) ? await sparseGrade(grade).catch(() => null) : null;
      /* found or made, it is used now, and says the file and the LUTs it was graded from (one of some frames is for the
         film as it is: gone a day after its last use, as a copy of some parts is) */
      const use = (/** @type {string} */ copy, /** @type {boolean} */ partial) => { markUsed(copy, () => { const note = gradeNote(grade); return note && partial ? { ...note, partial: true } : note; }); copies.set(key, copy); progress?.(copies.size, byKey.size); };
      const made = gradedFile(root, frames ? `${key}-p${frames.tag}` : key);
      const whole = costs.get(key) ?? 0;
      if (made) { estimated -= whole; use(made, Boolean(frames)); continue; }
      const work = frames?.count ?? whole;
      estimated += work - whole;
      let reported = 0;
      const onFrames = cameraProgress ? (/** @type {number} */ n) => {
        if (n <= reported || signal?.aborted) return;
        processed += n - reported;
        reported = n;
        cameraProgress(processed, copies.size, byKey.size, estimated > 0 ? estimated : undefined);
      } : undefined;
      let result = await makeGraded(grade, root, key, fine, signal, frames, onFrames, prepareNext);
      if (result === 'cancelled' && !signal?.aborted) result = await makeGraded(grade, root, key, fine, signal, frames, onFrames);
      /* a copy of some frames that could not be made (or was not right when read back): the whole one instead */
      if (result === 'failed' && frames) {
        estimated += whole - work;
        frames = null;
        result = await makeGraded(grade, root, key, fine, signal, null, onFrames);
        if (result === 'cancelled' && !signal?.aborted) result = await makeGraded(grade, root, key, fine, signal, null, onFrames);
      }
      const copy = result === 'made' ? gradedFile(root, frames ? `${key}-p${frames.tag}` : key) : null;
      estimated += reported - (frames ? work : whole);
      if (copy) use(copy, Boolean(frames));
      else if (result !== 'cancelled') for (const one of all) failed?.(one);
    }
  };
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  await Promise.all(pendingBakes);
  return copies;
}

/** A copy of some frames is made when they are at most this share of the frames a whole copy would hold, */
const SPARSE_MOST = 0.5;
/** and it saves grading at least this many seconds of them: a copy of a few seconds is quick either way, and a whole
    one is read straight by an export (direct.mjs) and shared with the preview. */
const SPARSE_SAVES_S = 4;
/**
 * The frames of `grade` (gradedCopies) its copy holds when it is made of only those its render shows (`times`, source
 * seconds): their runs (shownRuns), their share of the frames a whole copy holds, and a tag for its name. Null for a
 * whole copy: too many of them, a picture with an alpha (its VP9 is written whole), a look that grades the person apart
 * (its matte is read by the copy's own times), or frames that can't be read.
 * @param {{ file: string, luts: string[], range?: { from: number, to: number } | null, times?: number[] }} grade
 * @returns {Promise<{ runs: [number, number][], count: number, share: number, tag: string } | null>}
 */
async function sparseGrade(grade) {
  if (!grade.times?.length || mixOf(grade.file, grade.luts)) return null;
  const need = await gradeNeed(grade.file);
  if (!need || need.alpha) return null;
  const times = await frameTimes(grade.file);
  /* a file whose picture does not start at 0 (an edit list's preroll, a cut out of a stream): its frames' times are
     not the ones a page seeks to, and its copy is made whole */
  if (!times.length || Math.abs(times[0]) > 1e-3) return null;
  const range = grade.range;
  const whole = range ? times.filter((t) => t >= range.from - 1e-6 && t <= range.to + 1e-6).length : times.length;
  const { runs, count } = shownRuns(times, grade.times);
  if (!count || count > SPARSE_MOST * Math.max(1, whole) || whole - count < SPARSE_SAVES_S * need.fps) return null;
  return { runs, count, share: count / Math.max(1, whole), tag: hash(Buffer.from(JSON.stringify(runs))).slice(0, 8) };
}

/** @type {Set<string>} graded copies that could not be made, by their key and folder: not tried again this launch */
const gradeFailed = new Set();
/** @type {Map<string, Promise<boolean>>} whether each video (by its path and version) is 8-bit, without an alpha */
const plainVideos = new Map();
/** Whether `file` is 8-bit 4:2:x video without an alpha: what a browser decodes as it is. @param {string} file */
function plainVideo(file) {
  let stat;
  try { stat = statSync(file); } catch { return Promise.resolve(false); }
  const id = `${file}\0${stat.size}\0${stat.mtimeMs}`;
  if (!plainVideos.has(id)) {
    plainVideos.set(id, probe(file, ['-select_streams', 'v:0', '-show_entries', `stream=${ALPHA_ENTRIES}`, '-of', 'json']).then((text) => {
      const stream = JSON.parse(text).streams?.[0];
      return Boolean(stream) && /^(yuvj?4[24][024]p|nv12|nv21)$/.test(String(stream.pix_fmt)) && !hasAlpha(stream);
    }, () => false));
    if (plainVideos.size > 256) plainVideos.delete(/** @type {string} */ (plainVideos.keys().next().value));
  }
  return /** @type {Promise<boolean>} */ (plainVideos.get(id));
}

/* a preview's copies: two made at a time (the picture is played meanwhile), each one once whoever asks for it, and
   stopped once no one has asked for it for UNASKED_MS: a page asks again every second while one of its clips waits for
   it (timeline.mjs pollGrade), so another look picked, one drawn in the page, the grade taken off, the clip gone or the
   page closed all stop it, with nothing to say */
const previewSlots = { free: 2, waiting: /** @type {(() => void)[]} */ ([]) };
/** @type {Map<string, { controller: AbortController, lastAsked: number }>} the copies being made, by their folder and key */
const previewJobs = new Map();
const UNASKED_MS = 3500;
/** @type {ReturnType<typeof setInterval> | null} */
let watchdog = null;
/** The copies no one asked for lately stopped; the watch itself stops once none is being made. */
function watchJobs() {
  if (watchdog) return;
  watchdog = setInterval(() => {
    const now = Date.now();
    for (const job of previewJobs.values()) if (now - job.lastAsked > UNASKED_MS) job.controller.abort();
    if (!previewJobs.size && watchdog) { clearInterval(watchdog); watchdog = null; }
  }, 500);
  watchdog.unref?.();
}

/**
 * For a preview: `file`'s copy graded by `luts` in `root`'s cache, of the part `time` plays ([in, out] source seconds;
 * none: all of it), its key and the source second it starts at (`from`) when it is made; else it is begun (once) and
 * `making` is said (`live`: whether the page may draw the grade itself meanwhile); null when it can't be made, or needs
 * none (drawnLive: drawn through its one LUT in the page as it plays, as ffmpeg's lut3d reads it, so a look picked
 * shows at once and nothing changes on screen later). `effects`: the copy is wanted all the
 * same (the clip draws effects from its video, which show its copy only, or the page can't draw a grade). A copy being
 * made is stopped once no one has asked for it for UNASKED_MS.
 * @param {string | null} file @param {string[]} luts @param {string} root @param {readonly number[] | null} [time] @param {boolean} [effects]
 * @returns {Promise<{ key: string, from: number } | { making: true, live: boolean } | null>}
 */
export async function gradeSoon(file, luts, root, time = null, effects = false) {
  if (!file || !luts.length || (!effects && await drawnLive(file, luts))) return null;
  /* the take's own copy first (takeCopy: all of the file, or the part every clip of it plays), then the clip's part */
  const take = takeGraded(file, luts, root, time);
  if (take) return take;
  const range = gradeRange(time);
  const key = gradeKey(root, file, luts, false, range);
  if (!key) return null;
  const made = gradedFile(root, key);
  if (made) { markUsed(made, () => gradeNote({ file, luts })); return { key, from: range?.from ?? 0 }; }
  const id = `${root}\0${key}`;
  if (gradeFailed.has(id)) return null;
  const asked = previewJobs.get(id);
  if (asked) asked.lastAsked = Date.now();
  else {
    const job = { controller: new AbortController(), lastAsked: Date.now() };
    previewJobs.set(id, job);
    watchJobs();
    void (async () => {
      if (previewSlots.free) previewSlots.free--;
      else await new Promise((/** @type {(value?: unknown) => void} */ go) => previewSlots.waiting.push(go));
      try {
        if (!job.controller.signal.aborted) {
          await gradedCopies([{ file, luts, range }], root, { signal: job.controller.signal, failed: () => gradeFailed.add(id) });
        }
      } catch { /* stopped: no one wants it */ } finally {
        const next = previewSlots.waiting.shift();
        if (next) next(); else previewSlots.free++;
        if (previewJobs.get(id) === job) previewJobs.delete(id);
      }
    })();
  }
  /* a look that grades the person apart is never drawn in the page (its LUT alone is not its picture): its copy only */
  return { making: true, live: !mixOf(file, luts) };
}

/** Where the part of a file a take's copy holds is said (takeCopy), by the key of a copy of all of the file. */
const takeNote = (/** @type {string} */ root, /** @type {string} */ whole) => join(root, '.promptcut', 'cache', 'seek', `take-${whole}.json`);
/**
 * The copy of `file` graded by `luts` made for its whole take (takeCopy), when there is one and it holds `time` (a
 * clip's [in, out] source seconds; null: all of the file): its key and the source second it starts at. Said to be used.
 * @param {string} file @param {string[]} luts @param {string} root @param {readonly number[] | null} time
 * @returns {{ key: string, from: number } | null}
 */
export function takeGraded(file, luts, root, time) {
  const whole = gradeKey(root, file, luts, false, null);
  if (!whole) return null;
  const all = gradedFile(root, whole);
  if (all) { markUsed(all, () => gradeNote({ file, luts })); return { key: whole, from: 0 }; }
  let note;
  try { note = JSON.parse(readFileSync(takeNote(root, whole), 'utf8')); } catch { return null; }
  const ok = note && typeof note.key === 'string' && Number.isFinite(note.from) && Number.isFinite(note.to) && time?.length === 2 && time[0] >= note.from && time[1] <= note.to;
  const copy = ok ? gradedFile(root, note.key) : null;
  if (!copy) return null;
  markUsed(copy, () => gradeNote({ file, luts }));
  return { key: note.key, from: note.from };
}

/**
 * One graded copy of `file` by `luts` for every clip of a take (Auto Cut's Fix face color, made before the film that
 * plays it is written): all of the file, or `range` (the part its clips play, gradeRange), made in `root`'s cache with
 * `signal` and found first by gradeSoon for each clip of it, so none waits for a copy of its own, nor changes on
 * screen once one is made.
 * @param {string} file @param {string[]} luts @param {string} root
 * @param {{ range?: { from: number, to: number } | null, signal?: AbortSignal }} [options]
 * @returns {Promise<'made' | 'failed' | 'cancelled'>}
 */
export async function takeCopy(file, luts, root, { range = null, signal } = {}) {
  if (takeGraded(file, luts, root, range ? [range.from, range.to] : null)) return 'made';
  const whole = gradeKey(root, file, luts, false, null), key = gradeKey(root, file, luts, false, range);
  if (!whole || !key) return 'failed';
  const copies = await gradedCopies([{ file, luts, range }], root, { signal });
  if (!copies.get(key)) return signal?.aborted ? 'cancelled' : 'failed';
  if (range) {
    const note = takeNote(root, whole), part = `${note}.part-${process.pid}-${randomBytes(4).toString('hex')}`;
    try { writeFileSync(part, JSON.stringify({ key, from: range.from, to: range.to })); renameSync(part, note); } catch { rmSync(part, { force: true }); return 'failed'; }
  }
  return 'made';
}

/** The most points a side of a LUT the page draws on its own grid (video-lut.mjs largestLut, WebGL2's least 3D size is 256). */
const LIVE_POINTS = 129;
/**
 * Whether a video graded by `luts` is drawn through them in the page as it plays, with no copy: one `.cube` of 2 to
 * LIVE_POINTS points a side that grades the whole picture (no mix line), on an 8-bit video with no alpha. Every other
 * grade (a mixed look, a `.ctf`/`.clf`, a list, a bigger cube, a 10-bit or transparent video) plays its graded copy,
 * made by the filters an export uses.
 * @param {string} file @param {string[]} luts
 */
export async function drawnLive(file, luts) {
  if (luts.length !== 1 || !/\.cube$/i.test(luts[0])) return false;
  const facts = lutOf(luts[0]);
  return Boolean(facts && !facts.oneD && !facts.mix && facts.size3d && facts.size3d >= 2 && facts.size3d <= LIVE_POINTS) && await plainVideo(file);
}

/* ── copies no longer used ────────────────────────────────────────────────── */

/** A copy's name in the seek folder: a file's or a graded one (`-fine`: a master export's), or a LUT or matte a grade read. */
const COPY_NAME = '(?:[0-9a-f]{12}(?:-p[0-9a-f]{8})?(?:-fine)?\\.(?:mp4|webm)|(?:lut|grade)-[0-9a-f]{16}\\.cube|matte-[0-9a-f]{16}\\.mp4)';
const KEPT = {
  copy: new RegExp(`^${COPY_NAME}$`),
  /* a copy or a LUT while it is written (makeCopy, makeGraded, bakedGrade) */
  part: new RegExp(`^${COPY_NAME}\\.part-\\d+-[0-9a-f]{8}(?:\\.(?:mp4|webm))?$`),
  stale: staleCopy,
};

/** Whether the file a note names is there and no longer as the note says it (gone, it may only be on a disk that is
    not plugged in: not told from a file removed). @param {unknown} noted */
function changed(noted) {
  const { file, size, mtimeMs } = /** @type {{ file?: unknown, size?: unknown, mtimeMs?: unknown }} */ (noted ?? {});
  if (typeof file !== 'string') return false;
  try {
    const stat = statSync(file);
    return stat.size !== size || stat.mtimeMs !== mtimeMs;
  } catch {
    return false;
  }
}

/**
 * Whether a copy can't be used again, by its note (sourceNote, gradeNote): made by an older way of making copies, or
 * from a file or a LUT that has changed since, so nothing is named as it is any more. A LUT is told by its size and
 * time, not read: one saved again unchanged counts as changed, and its copy is made again if it was not used that day.
 * A copy of some parts of a long video (`partial`) is for the film as it was: once a day goes by unused it is not kept,
 * so a film exported after each change does not leave a copy of each.
 * @param {Record<string, unknown>} note
 */
function staleCopy(note) {
  return Number(note.v) < VERSION || note.partial === true || changed(note) || (Array.isArray(note.luts) && (note.grade !== GRADE_VERSION || note.luts.some(changed)));
}

/**
 * Sweep `root`'s copies (cache-sweep.mjs sweepCopies): those no one used for a month, and after a day those of a file
 * or a LUT changed since. Asked once what a render or a look needs is found or made, so that is said to be used first.
 * @param {string} root @param {{ now?: number, force?: boolean }} [options]
 */
export function sweepSeek(root, options) {
  return sweepCopies(join(root, '.promptcut', 'cache', 'seek'), KEPT, options);
}
