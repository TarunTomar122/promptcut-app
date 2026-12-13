import { cutawayLayout } from 'promptcut/kernel/cutaway-layout';
import { lstat, readFile, realpath, stat } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { HttpError } from 'promptcut/plugin-server';
import { clipKind } from 'promptcut/kernel/media-kind';
import { isAnimatedStill } from 'promptcut/kernel/still-media';
import { recording, recordingIdentity } from './recordings.mjs';

/**
 * Cutaways: one optional picture laid over a first-cut selection, muted, at its own speed, for part of that selection.
 *
 *   selections[i].cutaway = { file, start, end, offset? }
 *     file    a video file or still photo of the project itself (no link anywhere on its path), relative like assets/b.mp4
 *             A photo (PNG, JPEG, WebP, AVIF or BMP that does not move; no SVG or GIF) has no time of its own: its start is
 *             0 and its end is how long it shows. It is put in the film as the image file itself (an <img>, no conversion).
 *     start, end  its source seconds; end - start is how long it shows (no speed change)
 *     offset  seconds after the start of selection i's clip on the film (default 0)
 *
 *     lead    instead of offset, open the cutaway this many seconds BEFORE the join into this selection
 * The cutaway stays on video and must end inside this selection. Everything is whole milliseconds. In the film each cutaway is a muted <video> on one
 * track above the main picture (below captions). Wide inserts on portrait footage leave the speaker visible.
 * A photo cutaway is a still clip on that track instead: <img src="assets/p.png#t=0,LENGTH">, the same at, box and style, no volume.
 *   selections[i].picture = { file, start } over an audio recording works the same way for a photo, with start 0.
 */

export const CUTAWAY_KEYS = ['file', 'start', 'end', 'offset', 'lead'];
const MIN_MS = 40;
const MAX_FILES = 200;
const bad = (message) => new HttpError(400, message);
const ms = (t) => Math.round(t * 1000);
const plain = (v) => v && typeof v === 'object' && !Array.isArray(v);
/* the photos a film shows as they are: raster files that do not move (SVG and GIF are left out on purpose) */
const PHOTO = /\.(?:png|jpe?g|webp|avif|bmp)$/i;
const MAX_PHOTO_BYTES = 64 << 20;

/**
 * The kind of picture `file` names, 'video' or 'still', when its path follows the same rules as a selection's file
 * (relative, inside the project as written). Throws a 400 that says why otherwise; `at` starts the message.
 */
export function cutawayKind(file, at = 'cutaway') {
  if (typeof file !== 'string' || !file.trim() || file.includes('\0') || file.includes('\\') || file.startsWith('/')
    || /^[a-z]:/i.test(file) || file.split('/').some((p) => p === '..' || p === '.' || !p))
    throw bad(`${at}: file is a path relative to the project, like assets/b.mp4.`);
  const kind = clipKind(file);
  if (kind === 'video') return kind;
  if (kind === 'still' && PHOTO.test(file)) return kind;
  throw bad(`${at}: ${file} is not a video file or a still photo (PNG, JPEG, WebP, AVIF, BMP); a cutaway is a picture.`);
}

/**
 * Split the request: the selections as assemble takes them (no cutaway field) and each cutaway, checked in shape and
 * path, in whole ms. Throws 400 on anything else.
 */
export function splitCutaways(selections) {
  if (!Array.isArray(selections)) return { selections, cutaways: [] };
  const cutaways = [];
  const clean = selections.map((item, i) => {
    if (!plain(item)) return item;
    if ('picture' in item) {
      const { picture, ...rest } = item;
      const at = `selections[${i}].picture`;
      if ('cutaway' in rest || !plain(picture) || Object.keys(picture).some(k => !['file','start'].includes(k))
        || !Number.isFinite(picture.start) || picture.start < 0 || picture.start > 1e7)
        throw bad(`${at}: choose { file, start } for the voiceover instead of a cutaway.`);
      if (cutawayKind(picture.file, at) === 'still' && picture.start !== 0)
        throw bad(`${at}: a photo has no time of its own; its start is 0.`);
      cutaways.push({ selection:i, file:picture.file, startMs:ms(picture.start), voice:true, offsetMs:0 });
      return rest;
    }
    if (!('cutaway' in item)) return item;
    const { cutaway, ...rest } = item;
    const at = `selections[${i}].cutaway`;
    if (!plain(cutaway)) throw bad(`${at} is { file, start, end, offset? }.`);
    const extra = Object.keys(cutaway).filter((k) => !CUTAWAY_KEYS.includes(k));
    if (extra.length) throw bad(`${at} has unknown fields: ${extra.join(', ')}.`);
    const { file, start, end, offset = 0, lead } = cutaway;
    if ('lead' in cutaway && ('offset' in cutaway || !i || !Number.isFinite(lead) || lead <= 0 || lead > 1e7 || !ms(lead)))
      throw bad(`${at}: use a positive lead instead of offset on a selection after the first.`);
    if (![start, end, offset].every((n) => typeof n === 'number' && Number.isFinite(n)) || start < 0 || offset < 0 || end > 1e7 || offset > 1e7)
      throw bad(`${at}: start, end and offset are seconds, start and offset 0 or more.`);
    /* the same path rules as a selection's file; a video or a still photo */
    if (cutawayKind(file, at) === 'still' && start !== 0)
      throw bad(`${at}: a photo has no time of its own; start is 0 and end is how many seconds it shows.`);
    const startMs = ms(start), endMs = ms(end), offsetMs = lead ? -ms(lead) : ms(offset);
    if (lead && ms(lead) >= endMs - startMs) throw bad(`${at}: the cutaway must continue into this selection.`);
    if (endMs - startMs < MIN_MS) throw bad(`${at}: end is at least ${MIN_MS / 1000} s after start.`);
    cutaways.push({ selection: i, file, startMs, endMs, offsetMs });
    return rest;
  });
  return { selections: clean, cutaways };
}

/** All files a request reads, main and cutaway, within the same limit on different files. */
export function allFiles(mainFiles, cutaways) {
  const files = [...new Set([...mainFiles, ...cutaways.map((c) => c.file)])];
  if (files.length > MAX_FILES) throw bad(`Use at most ${MAX_FILES} different files, cutaways included.`);
  return files;
}

/**
 * Whether `file` is a plain file in the project itself: no link on the way to it or at it, nothing leading out.
 * Throws a 400 (404 when missing) that says why.
 */
export async function directFile(root, file) {
  const top = resolve(root);
  let at = top;
  for (const part of file.split('/')) {
    at = join(at, part);
    const info = await lstat(at).catch((e) => (e.code === 'ENOENT' ? null : Promise.reject(e)));
    if (!info) throw new HttpError(404, `${file} is not in the project.`);
    if (info.isSymbolicLink()) throw bad(`${file} is a link or inside one: a cutaway is a file of the project itself.`);
  }
  if (!(await lstat(at)).isFile()) throw bad(`${file} is not a file.`);
  const real = await realpath(at), realTop = await realpath(top);
  if (!real.startsWith(realTop + sep)) throw bad(`${file} leads out of the project.`);
}

/** A cutaway file's facts: a picture is required. A still photo has no length of its own (lengthMs: Infinity). */
export async function pictureFacts(root, file, signal) {
  if (clipKind(file) === 'still') await stillBytes(root, file);
  let facts;
  try { facts = await (await recording(root, file, signal)).facts(); }
  catch (error) {
    signal?.throwIfAborted();
    if (error?.code === 'ENOENT') throw new HttpError(404, `${file} is not in the project.`);
    if (error?.status) throw new HttpError(error.status, String(error.message));
    throw bad(`${file} cannot be read as media: ${String(error?.message ?? error).slice(0, 200)}`);
  }
  const duration = Number(facts.duration);
  if (clipKind(file) === 'still') {
    if (!facts.video || !(facts.w > 0 && facts.h > 0)) throw bad(`${file} cannot be read as a picture.`);
    return { lengthMs: Infinity, w: facts.w, h: facts.h, still: true };
  }
  if (!(duration > 0) || !facts.video || !(facts.w > 0 && facts.h > 0)) throw bad(`${file} has no picture to cut away to.`);
  return { lengthMs: Math.floor(duration * 1000 + 0.5), w: facts.w, h: facts.h };
}

/**
 * A photo's bytes are a still raster picture: PNG, JPEG, WebP, AVIF or BMP by its content (not only its name), and
 * nothing that moves (an animated PNG, WebP or AVIF; isAnimatedStill). Throws a 400 that says why.
 */
async function stillBytes(root, file) {
  let bytes;
  try {
    const { file: path } = await recordingIdentity(root, file);
    if ((await stat(path)).size > MAX_PHOTO_BYTES) throw bad(`${file} is larger than ${MAX_PHOTO_BYTES >> 20} MB; use a smaller photo.`);
    bytes = await readFile(path);
  } catch (error) {
    if (error?.status) throw error;
    if (error?.code === 'ENOENT') throw new HttpError(404, `${file} is not in the project.`);
    throw bad(`${file} cannot be read: ${String(error?.message ?? error).slice(0, 200)}`);
  }
  const is = (at, text) => [...text].every((c, i) => bytes[at + i] === c.charCodeAt(0));
  const raster = (bytes[0] === 0x89 && is(1, 'PNG\r\n\x1a\n')) || (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    || (is(0, 'RIFF') && is(8, 'WEBP')) || (is(4, 'ftyp') && (is(8, 'avif') || is(8, 'avis'))) || (is(0, 'BM') && bytes.length > 26);
  if (!raster) throw bad(`${file} is not a PNG, JPEG, WebP, AVIF or BMP picture.`);
  if (isAnimatedStill(bytes)) throw bad(`${file} moves; use a still photo, or a video file for a moving cutaway.`);
}

/**
 * Lay the cutaways over an assembled draft: its film.html gets one more track, above the main picture and below any
 * captions, of muted video clips. Returns the new html and the placed cutaways ({ selection, id, file, start, end, in,
 * out, offset, cropped }: film, source and offset seconds). Throws when one does not fit; nothing is half laid.
 */
export async function layCutaways(root, film, draft, cutaways, { signal } = {}) {
  if (!cutaways.length) return { html: draft.html, cutaways: [], warnings: [] };
  const read = film.readFilmFile(draft.html);
  if (!read.value || read.problems.length) throw new HttpError(500, 'The draft could not be read back to add cutaways.');
  const value = read.value;
  const stage = value.stage;
  const facts = new Map();
  for (const c of cutaways) {
    signal?.throwIfAborted();
    if (!facts.has(c.file)) facts.set(c.file, await pictureFacts(root, c.file, signal));
  }
  const used = value.tracks.flatMap((t) => (t.clips ?? []).map((clip) => clip.id));
  const placed = [], rows = [], warnings = [];
  for (const input of [...cutaways].sort((a, b) => a.selection - b.selection)) {
    const c = { ...input };
    const at = `selections[${c.selection}].${c.voice ? 'picture' : 'cutaway'}`;
    const parent = draft.clips[c.selection];
    if (!parent || parent.selection !== c.selection) throw new HttpError(500, `${at}: its selection's clip was not found.`);
    if (c.voice) {
      if (parent.picture || clipKind(parent.file) !== 'sound') throw bad(`${at}: use picture only with an audio recording. For video, use cutaway.`);
      c.endMs = c.startMs + ms(parent.end) - ms(parent.start);
    } else if (!parent.picture) throw new HttpError(422, `${at}: ${parent.file} has no picture here; a cutaway only covers video.`);
    const f = facts.get(c.file);
    if (c.startMs >= f.lengthMs || c.endMs > f.lengthMs) throw bad(`${at}: ${c.file} is ${f.lengthMs / 1000} s long; ${c.startMs / 1000}–${c.endMs / 1000} s is not inside it.`);
    const parentFrom = ms(parent.start), parentLength = ms(parent.end) - parentFrom;
    const length = c.endMs - c.startMs;
    if (c.offsetMs < 0) {
      const previous = draft.clips[c.selection - 1];
      if (!previous?.picture || parentFrom + c.offsetMs < ms(previous.start))
        throw bad(`${at}: the lead must fit in the preceding video.`);
      if (placed.length && ms(placed.at(-1).end) > parentFrom + c.offsetMs)
        throw bad(`${at}: the lead overlaps an earlier cutaway.`);
    }
    if (c.offsetMs + length > parentLength)
      throw bad(`${at}: ${length / 1000} s from ${c.offsetMs / 1000} s does not fit in its selection's ${parentLength / 1000} s on the film.`);
    const id = film.clipIdFor(c.file, used);
    used.push(id);
    const bars = Math.abs(f.w / f.h - stage.w / stage.h) > 0.01 * (stage.w / stage.h);
    const layout = cutawayLayout(stage, f, {voice:c.voice,offset:c.offsetMs});
    if (bars && !layout.box) warnings.push({ code: 'cutaway-fitted', clip: id,
      message: `${c.file} (${f.w}×${f.h}) is another shape than the ${stage.w}×${stage.h} picture: the whole cutaway is shown with bars.` });
    const startOnFilm = (parentFrom + c.offsetMs) / 1000;
    /* a photo is a still clip of the file itself: time [0, length] is how long it shows; it has no sound to mute */
    rows.push({ id, src: c.file, at: startOnFilm, time: [c.startMs / 1000, c.endMs / 1000], ...(f.still ? {} : { volume: 0 }), ...layout });
    placed.push({ selection: c.selection, id, file: c.file, start: startOnFilm, end: (parentFrom + c.offsetMs + length) / 1000,
      in: c.startMs / 1000, out: c.endMs / 1000, offset: c.offsetMs / 1000, cropped: false, track: 'cutaway', ...(layout.box ? {inset:true} : {}), ...(c.voice ? { voice:true } : {}) });
  }
  /* above the main picture: tracks run top first; captions stay on top */
  const top = value.tracks.findIndex((t) => !t.captions);
  value.tracks.splice(top < 0 ? value.tracks.length : top, 0, { clips: rows });
  const html = film.filmHtml(structuredClone(value), '');
  check(film, html, placed, facts);
  return { html, cutaways: placed, warnings };
}

/** The film as read back: each cutaway a muted video (or a still photo) at its place, its length unchanged, on the track above the picture. */
function check(film, html, placed, facts) {
  const read = film.readFilmFile(html);
  if (!read.doc || read.problems.length) throw new HttpError(500, `The draft with cutaways does not read as a film: ${read.problems.join('; ')}`);
  const tracks = read.doc.tracks;
  const index = tracks.findIndex((t) => !t.captions);
  const track = tracks[index];
  if (!track || track.clips.length !== placed.length) throw new HttpError(500, 'The cutaways track did not read back.');
  placed.forEach((p, i) => {
    const clip = track.clips[i];
    const still = facts.get(p.file).still === true;
    if (!clip || clip.id !== p.id || clip.src !== p.file || film.kindOf(clip) !== (still ? 'still' : 'video')
      || (still ? clip.volume !== undefined || ms(p.in) !== 0 : clip.volume !== 0) || clip.speed
      || ms(clip.at ?? 0) !== ms(p.start) || ms(clip.time?.[0]) !== ms(p.in) || ms(clip.time?.[1]) !== ms(p.out))
      throw new HttpError(500, `The cutaway ${p.id} did not read back as made.`);
    const span = film.clipSpan(clip, still ? undefined : facts.get(p.file).lengthMs / 1000, p.id);
    if (Math.abs(span.length - (p.end - p.start)) > 0.0015) throw new HttpError(500, `The cutaway ${p.id} has the wrong length.`);
  });
}
