// @ts-check
/**
 * The film's videos as a render, a look or a still of it plays them (src/seekable.mjs makes their copies): which files
 * its video clips play, what of each, and which are graded by LUTs. Read from film.html at `film` (a path in `root`, as
 * a URL says it), or a timeline given whole.
 */
import { execFile } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { clipOutsideRanges, clipSpan, kindOf, lutsOf, readFilmFile, sourceAt, srcHref } from './film-doc.mjs';
import { fileOf } from 'promptcut/kernel/media-links';
import { gradeRange } from 'promptcut/kernel/seekable';

/**
 * The files of a film's video clips: film.html at `film` (a path in `root`, as a URL says it), as a render, a look or
 * a still of it plays them. `ungraded`: only those of clips not graded by LUTs (a graded one plays its graded copy).
 * @param {string} root @param {string} film @param {{ ungraded?: boolean, timeline?: string, renderRanges?: [number, number][] }} [options]
 */
export function filmVideos(root, film, { ungraded = false, timeline, renderRanges } = {}) {
  let doc;
  try { doc = readFilmFile(timeline ?? readFileSync(join(root, decodeURI(film)), 'utf8')).doc; } catch { return []; }
  const files = new Set();
  for (const track of doc?.tracks ?? []) {
    if (renderRanges && track.hidden) continue;
    for (const clip of track.clips) {
      if (kindOf(clip) !== 'video' || (ungraded && lutsOf(clip).length) || (renderRanges && clip.disabled) || clipOutsideRanges(clip, renderRanges)) continue;
      try { files.add(fileOf(root, film, srcHref(clip.src))); } catch { /* a source out of the folder: not served either */ }
    }
  }
  return [...files];
}

/**
 * What the film's video clips play of each of their files, as filmVideos finds them (its clips that are on): the
 * source seconds of each clip (`#t=`), or null for a file a clip plays all of (no `#t=` end).
 * @param {string} root @param {string} film @param {{ timeline?: string, renderRanges?: [number, number][] }} [options]
 * @returns {Map<string, [number, number][] | null>}
 */
export function filmVideoParts(root, film, { timeline, renderRanges } = {}) {
  /** @type {Map<string, [number, number][] | null>} */
  const played = new Map();
  let doc;
  try { doc = readFilmFile(timeline ?? readFileSync(join(root, decodeURI(film)), 'utf8')).doc; } catch { return played; }
  for (const track of doc?.tracks ?? []) {
    if (renderRanges && track.hidden) continue;
    for (const clip of track.clips) {
      if (kindOf(clip) !== 'video' || clip.disabled || clipOutsideRanges(clip, renderRanges)) continue;
      let file;
      try { file = fileOf(root, film, srcHref(clip.src)); } catch { continue; }
      const time = clip.time?.length === 2 && clip.time.every(Number.isFinite) ? /** @type {[number, number]} */ ([clip.time[0], clip.time[1]]) : null;
      const before = played.get(file);
      if (before === null) continue;
      if (!time) { played.set(file, null); continue; }
      const spans = before ?? [];
      // Ranges are in edit time. Map only the overlap back to the source,
      // including reversed footage. partsOf pads each interval for seeking.
      if (renderRanges?.length) {
        const span = clipSpan(clip, NaN);
        const start = clip.at ?? 0;
        for (const [a, b] of renderRanges) {
          const left = Math.max(0, a - start), right = Math.min(span.length, b - start);
          if (right <= left) continue;
          const x = sourceAt(span, left, clip, NaN), y = sourceAt(span, right, clip, NaN);
          spans.push([Math.min(x, y), Math.max(x, y)]);
        }
      } else spans.push(time);
      played.set(file, spans);
    }
  }
  return played;
}

/**
 * The film's video clips graded by LUTs (lutsOf): film.html at `film` (a path in `root`, as a URL says it), each one's
 * file, LUT files and the part of the file it plays (gradeRange), once each.
 * @param {string} root @param {string} film @param {{ timeline?: string, renderRanges?: [number, number][] }} [options]
 * Each says the clips it is of (`clips`, as the film has them), for shownTimes.
 * @returns {{ file: string, luts: string[], range: { from: number, to: number } | null, clips: any[], times?: number[] }[]}
 */
export function filmGrades(root, film, { timeline, renderRanges } = {}) {
  let doc;
  try { doc = readFilmFile(timeline ?? readFileSync(join(root, decodeURI(film)), 'utf8')).doc; } catch { return []; }
  const grades = new Map();
  for (const track of doc?.tracks ?? []) {
    if (renderRanges && track.hidden) continue;
    for (const clip of track.clips) {
      const luts = lutsOf(clip);
      if (!luts.length || (renderRanges && clip.disabled) || clipOutsideRanges(clip, renderRanges)) continue;
      try {
        const range = gradeRange(clip.time);
        const grade = { file: fileOf(root, film, srcHref(clip.src)), luts: luts.map((lut) => fileOf(root, film, srcHref(lut))), range, clips: [clip] };
        const id = [grade.file, range ? `${range.from}-${range.to}` : '', ...grade.luts].join('\0');
        const before = grades.get(id);
        if (before) before.clips.push(clip); else grades.set(id, grade);
      } catch { /* a source or a LUT out of the folder: not served either */ }
    }
  }
  return [...grades.values()];
}

/** @type {Map<string, Promise<number>>} each file's length in seconds (NaN when it can't be read), by its path */
const lengths = new Map();
/** `file`'s length in seconds, as ffprobe reads its container; NaN when it can't. @param {string} file @returns {Promise<number>} */
function fileSeconds(file) {
  let stat;
  try { stat = statSync(file); } catch { return Promise.resolve(NaN); }
  /* by its version: a file written again is read again; one that can't be read is not remembered */
  const id = `${file}\0${stat.size}\0${stat.mtimeMs}`;
  if (!lengths.has(id)) {
    const length = new Promise((done) => execFile('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { windowsHide: true },
      (error, stdout) => done(error ? NaN : Number.parseFloat(String(stdout)))));
    lengths.set(id, length);
    length.then((seconds) => { if (!(seconds > 0) && lengths.get(id) === length) lengths.delete(id); });
    if (lengths.size > 64) lengths.delete(/** @type {string} */ (lengths.keys().next().value));
  }
  return /** @type {Promise<number>} */ (lengths.get(id));
}

/**
 * The moments each of `grades` (filmGrades) shows of its file in a render of the film's frames at `fps` (from 0 to
 * `duration`, or those within `renderRanges`, a few frames either side), as the page seeks its clips to them
 * (film-doc.mjs sourceAt): set as each grade's `times` (source seconds), for a copy of only those frames
 * (seekable.mjs gradedCopies). A grade whose moments can't be told (a clip without `#t=` whose file's length can't be
 * read) is left without, and gets a whole copy.
 * @param {{ file: string, clips?: any[], times?: number[] }[]} grades
 * @param {{ fps: number, duration: number, renderRanges?: [number, number][] }} render
 */
export async function shownTimes(grades, { fps, duration, renderRanges }) {
  if (!(fps > 0) || !(duration > 0) || !Number.isFinite(duration)) return;
  // Walk only frames inside a clip. A full film's worth of times per
  // clip was quadratic in the number of cuts on a long recording.
  const near = 2 / fps;
  const frames = Math.ceil(duration * fps);
  const windows = (renderRanges?.length ? renderRanges : [[0, duration]])
    .map(([a, b]) => ({ start: a - near, end: b + near }))
    .sort((a, b) => a.start - b.start);
  for (const grade of grades) {
    if (!grade.clips?.length) continue;
    /** @type {number[]} */
    const times = [];
    let known = true;
    for (const clip of grade.clips) {
      let native = NaN;
      if (clip.time?.length !== 2) {
        native = await fileSeconds(grade.file);
        if (!(native > 0)) { known = false; break; }
      }
      let span;
      try { span = clipSpan(clip, native); } catch { known = false; break; }
      const at = Number(clip.at ?? 0);
      if (!Number.isFinite(at) || !(span.length > 0)) { known = false; break; }
      let last = -1;
      for (const window of windows) {
        const start = Math.max(at - near, window.start);
        const end = Math.min(at + span.length + near, window.end);
        // Round outwards and check at the original floating-point times.
        // Include the final frame clamped just before duration, exactly once.
        const first = Math.max(last + 1, Math.floor(start * fps) - 1);
        const stop = Math.min(frames, Math.ceil(end * fps) + 1);
        for (let f = first; f <= stop; f++) {
          const t = Math.min(f / fps, duration - 1e-4);
          const local = t - at;
          if (t < window.start || t > window.end || local < -near || local > span.length + near) continue;
          times.push(sourceAt(span, Math.min(Math.max(0, local), span.length), clip, native));
          last = f;
        }
      }
    }
    if (known) grade.times = times;
  }
}
