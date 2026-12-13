import { pointInTrim } from './spoken-boundary.mjs';
import { createHash } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { HttpError, inside, library } from 'promptcut/plugin-server';
import { clipKind } from 'promptcut/kernel/media-kind';
import { cueEscape, readVtt, vttTime, writeVtt } from 'promptcut/kernel/webvtt';
import { recordingIdentity, recordingFacts, probeBatch } from './recordings.mjs';
import { rushesSpeech } from './rushes-speech.mjs';

/**
 * Assemble: the agent's own story from the rushes, as an editable draft film. The agent picks excerpts in any order
 * (and may use one twice); each becomes one plain clip that plays the original file, trimmed by its media fragment,
 * at full length and with its own sound. Nothing is encoded, styled, chosen or written here: the caller gets the
 * draft's film.html text (and its captions' text and a free path for them) and decides what to do with it.
 *
 *   selections  in story order, each `{ file, words: [first, last] }` (zero-based, inclusive word indices of the
 *               file's words as rushesSpeech gives them) or `{ file, start, end }` (source seconds)
 *   captions    true: a WebVTT of what the draft says, each word timed, at a new project path for the caller to write
 *   width, height  the draft's picture size (both or neither; default: the first picture's own size)
 *   fps         optional frame rate: cut points land on its frame grid. film.html keeps no rate: set it apart
 *
 * The draft's sources are project-relative: it reads as a film.html at the project's root.
 */

export const ASSEMBLE_VERSION = 1;
const MAX_SELECTIONS = 500;
const MAX_FILES = 200;
const MIN_LENGTH = 0.04; // seconds: shorter than a frame at 25 fps is no clip
const PAD_IN = 0.12; // seconds of room before a word when the recording gave no measured edit point
const PAD_OUT = 0.18; // and after one: a word's tail fades longer than its onset
const TIGHT = 0.06; // a neighbouring word closer than this may be heard at the cut
const END_EPS = 0.001; // film.html counts milliseconds: a trim this far past a file's end is its end
const ms = (t) => Math.round(t * 1000);
const sec = (n) => n / 1000;
const hash = (text) => createHash('sha256').update(text).digest('hex').slice(0, 10);
const bad = (message) => new HttpError(400, message);

export function selectionFiles({ selections, captions, width, height, fps }) {
  if (!Array.isArray(selections) || !selections.length) throw bad('Give one or more selections, in story order.');
  if (selections.length > MAX_SELECTIONS) throw bad(`Give at most ${MAX_SELECTIONS} selections.`);
  if (captions !== undefined && typeof captions !== 'boolean') throw bad('captions is true or false.');
  if ((width === undefined) !== (height === undefined)) throw bad('Give both width and height, or neither.');
  for (const [name, n] of [['width', width], ['height', height]]) {
    if (n !== undefined && !(Number.isInteger(n) && n >= 16 && n <= 8192)) throw bad(`${name} is a whole number of pixels from 16 to 8192.`);
  }
  if (fps !== undefined && !(typeof fps === 'number' && Number.isFinite(fps) && fps >= 1 && fps <= 240)) throw bad('fps is a frame rate from 1 to 240.');
  const files = new Set();
  selections.forEach((s, i) => {
    const at = `selections[${i}]`;
    if (!s || typeof s !== 'object' || Array.isArray(s)) throw bad(`${at} is { file, words: [first, last] } or { file, start, end }.`);
    const extra = Object.keys(s).filter((k) => !['file', 'words', 'start', 'end'].includes(k));
    if (extra.length) throw bad(`${at} has unknown fields: ${extra.join(', ')}.`);
    const { file } = s;
    if (typeof file !== 'string' || !file.trim() || file.includes('\0') || file.includes('\\') || file.startsWith('/')
      || /^[a-z]:/i.test(file) || file.split('/').some((p) => p === '..' || p === '.' || !p))
      throw bad(`${at}: file is a path relative to the project, like assets/a.mp4.`);
    if (!['video', 'sound'].includes(clipKind(file))) throw bad(`${at}: ${file} is not a video or audio file.`);
    const byWords = s.words !== undefined, byTime = s.start !== undefined || s.end !== undefined;
    if (byWords === byTime) throw bad(`${at}: give either words: [first, last] or start and end, not both.`);
    if (byWords) {
      const w = s.words;
      if (!Array.isArray(w) || w.length !== 2 || !w.every((n) => Number.isInteger(n) && n >= 0) || w[0] > w[1])
        throw bad(`${at}: words is [first, last], zero-based whole numbers with first <= last.`);
    } else if (![s.start, s.end].every((n) => typeof n === 'number' && Number.isFinite(n)) || s.start < 0 || s.end - s.start < MIN_LENGTH) {
      throw bad(`${at}: start and end are source seconds, 0 <= start, and end at least ${MIN_LENGTH} s after start.`);
    }
    files.add(file);
  });
  if (files.size > MAX_FILES) throw bad(`Use at most ${MAX_FILES} different files.`);
  return [...files];
}

/** A source's facts, or a clear refusal: missing, outside the project, or no playable media. */
async function probe(root, file, signal) {
  let facts;
  try {
    facts = await recordingFacts(await recordingIdentity(root, file), signal);
  } catch (error) {
    signal?.throwIfAborted();
    if (error?.code === 'ENOENT') throw new HttpError(404, `${file} is not in the project.`);
    if (error?.status) throw new HttpError(error.status, String(error.message));
    throw bad(`${file} cannot be read as media: ${String(error?.message ?? error).slice(0, 200)}`);
  }
  const duration = Number(facts.duration);
  if (!(duration > 0) || (!facts.video && !facts.audio)) throw bad(`${file} has no playable picture or sound.`);
  return { duration, w: facts.w, h: facts.h, picture: Boolean(facts.video) && clipKind(file) === 'video', audio: Boolean(facts.audio) };
}

/** A word selection's source range: measured edit points first, else a padded edge that stops short of a neighbour. */
export function wordRange(words, [first, last], duration) {
  const a = words[first], b = words[last], prev = words[first - 1], next = words[last + 1];
  let inAt, outAt, edgeIn = 'measured', edgeOut = 'measured';
  const tight = [];
  if (Number.isFinite(a.cutBefore)) inAt = a.cutBefore;
  else {
    edgeIn = 'handle';
    inAt = Math.max(0, a.start - PAD_IN, prev ? (prev.end + a.start) / 2 : 0);
    inAt = Math.min(inAt, a.start);
    if (prev && a.start - prev.end < TIGHT) tight.push('start');
  }
  if (Number.isFinite(b.cutAfter)) outAt = b.cutAfter;
  else {
    edgeOut = 'handle';
    outAt = Math.min(duration, b.end + PAD_OUT, next ? (b.end + next.start) / 2 : Infinity);
    outAt = Math.max(outAt, Math.min(b.end, duration));
    if (next && next.start - b.end < TIGHT) tight.push('end');
  }
  return { inAt, outAt, edges: { in: edgeIn, out: edgeOut }, tight };
}

/** Words cut through by a time selection's edges (more than 40 ms said on each side). */
function cutWords(words, inAt, outAt) {
  return words.filter((w) => [inAt, outAt].some((t) => w.start + 0.04 < t && t < w.end - 0.04)).map((w) => w.word);
}

/* caption cues: one clip's words at a time (a cue never spans a cut), closed by a sentence end, a pause, or length */
export function captionCues(placed) {
  const cues = [];
  let run = [];
  const flush = () => {
    if (!run.length) return;
    const start = run[0].start;
    const end = Math.min(run.at(-1).clipEnd ?? Infinity, Math.max(run.at(-1).end, start + 0.2));
    let last = start;
    const text = run.map((w, i) => {
      if (!i) return cueEscape(w.word);
      // a word's own time inside the cue, strictly after the one before (WebVTT's rule)
      const t = Math.min(end - 0.001, Math.max(last + 0.001, w.start));
      last = t;
      return `<${vttTime(t)}>${cueEscape(w.word)}`;
    }).join(' ');
    cues.push({ id: `c${cues.length + 1}`, start, end, settings: '', text });
    run = [];
  };
  for (const w of placed) {
    const prev = run.at(-1);
    const chars = run.reduce((n, x) => n + x.word.length + 1, 0) + w.word.length;
    if (prev && (prev.clip !== w.clip || w.start - prev.end > 0.5 || chars > 42 || w.end - run[0].start > 5)) flush();
    run.push(w);
    if (/[.!?…]["')\]]*$/.test(w.word)) flush();
  }
  flush();
  // the end of one cue is never after the start of the next
  cues.forEach((c, i) => { const n = cues[i + 1]; if (n && c.end > n.start) c.end = Math.max(n.start, c.start + 0.001); });
  return cues;
}

/** A captions path in the project no file has: captions/assemble-<print>.vtt, with -2, -3… when taken. */
async function freeCaptionPath(root, text) {
  const folder = await lstat(inside(root, 'captions')).catch((e) => (e.code === 'ENOENT' ? null : Promise.reject(e)));
  if (folder && !folder.isDirectory()) throw new HttpError(409, 'The project\'s captions folder is not a folder; nothing was made.');
  const stem = `captions/assemble-${hash(text)}`;
  for (let n = 1; n < 1000; n++) {
    const path = n === 1 ? `${stem}.vtt` : `${stem}-${n}.vtt`;
    const taken = await lstat(inside(root, path)).then(() => true, (e) => (e.code === 'ENOENT' ? false : Promise.reject(e)));
    if (!taken) return path;
  }
  throw new HttpError(409, 'No free captions file name.');
}

/**
 * An editable draft of the selections in order. Never writes film.html or any other project file (only the shared
 * recording cache, where speech is heard once and kept).
 * @param {string} root the project folder
 * @param {{ selections: ({ file: string, words: [number, number] } | { file: string, start: number, end: number })[],
 *   captions?: boolean, width?: number, height?: number, fps?: number }} input
 * @param {{ signal?: AbortSignal, progress?: Function, listen?: Function }} [options] `listen` replaces the local speech
 *   model (tests); a cached transcript is never heard again
 * @returns {Promise<{ html: string, caption?: { path: string, text: string }, duration: number,
 *   clips: object[], warnings: { code: string, message: string, clip?: string }[] }>}
 */
export async function assemble(root, input = {}, { signal, progress = () => {}, listen } = {}) {
  const { selections, captions = false, width, height, fps } = input ?? {};
  const files = selectionFiles({ selections, captions, width, height, fps });
  signal?.throwIfAborted();
  const warnings = [];
  const warn = (code, message, clip) => warnings.push({ code, message, ...(clip ? { clip } : {}) });

  const facts = new Map();
  await probeBatch(files, signal, async (file, i) => {
    signal?.throwIfAborted();
    progress({ step: 'assemble', status: 'reading', message: `${i + 1}/${files.length} ${file}` });
    facts.set(file, await probe(root, file, signal));
  });

  /* the words: the same reading (and cache) the agent saw in rushesSpeech, so its indices name the same words */
  const wordFiles = new Set(selections.filter((s) => s.words).map((s) => s.file));
  if (captions) for (const file of files) if (facts.get(file).audio) wordFiles.add(file);
  const heard = new Map();
  if (wordFiles.size) {
    const report = await rushesSpeech(root, files.filter((f) => wordFiles.has(f)), { signal, progress, listen });
    for (const f of report.files) {
      if (f.status === 'unavailable') throw new HttpError(422, `${f.file} could not be heard: ${f.error ?? 'unavailable'}`);
      heard.set(f.file, f.words);
    }
  }
  signal?.throwIfAborted();

  /* each selection's exact source range, in whole milliseconds so the timeline adds up with no gaps */
  const film = await library('film');
  const used = [];
  const clips = [];
  let atMs = 0;
  for (const [i, s] of selections.entries()) {
    const { duration, picture, audio } = facts.get(s.file);
    const words = heard.get(s.file) ?? [];
    let inAt, outAt, edges, text;
    if (s.words) {
      if (!words.length) throw bad(`selections[${i}]: ${s.file} has no transcribed words; select it by start and end.`);
      if (s.words[1] >= words.length) throw bad(`selections[${i}]: ${s.file} has words 0 to ${words.length - 1}; [${s.words.join(', ')}] is out of range.`);
      const range = wordRange(words, s.words, duration);
      ({ inAt, outAt, edges } = range);
      text = words.slice(s.words[0], s.words[1] + 1).map((w) => w.word).join(' ');
      for (const side of range.tight) warn('tight-edge', `selections[${i}]: the next word is very close at the ${side}; listen to the cut.`);
    } else {
      if (s.start >= duration - MIN_LENGTH / 2) throw bad(`selections[${i}]: starts at ${s.start} s, but ${s.file} is ${duration} s long.`);
      if (s.end > duration + END_EPS) throw bad(`selections[${i}]: ends at ${s.end} s, past the end of ${s.file} (${duration} s).`);
      inAt = s.start;
      outAt = Math.min(s.end, duration);
      edges = { in: 'given', out: 'given' };
      const cut = cutWords(words, inAt, outAt);
      if (cut.length) warn('cuts-word', `selections[${i}]: an edge cuts through ${cut.map((w) => JSON.stringify(w)).join(', ')}.`);
    }
    if (fps) {
      const snap = (t) => Math.round(t * fps) / fps;
      inAt = Math.max(0, snap(inAt));
      outAt = snap(outAt) > duration + END_EPS ? Math.floor(duration * fps) / fps : snap(outAt);
    }
    const fromMs = Math.max(0, ms(inAt)), toMs = Math.min(Math.floor(duration * 1000 + 0.5), ms(outAt));
    if (toMs - fromMs < ms(MIN_LENGTH)) throw bad(`selections[${i}]: ${s.file} ${sec(fromMs)}–${sec(toMs)} s is too short for a clip.`);
    const id = film.clipIdFor(s.file, used);
    used.push(id);
    const clip = { id, file: s.file, selection: i, start: sec(atMs), end: sec(atMs + toMs - fromMs), in: sec(fromMs), out: sec(toMs),
      ...(s.words ? { words: [...s.words], text } : {}), edges, picture, audio };
    clips.push(clip);
    if (!audio && !clips.some((c) => c.file === s.file && c !== clip)) warn('no-sound', `${s.file} has no sound: its clips are silent.`, id);
    atMs += toMs - fromMs;
  }
  const duration = sec(atMs);

  /* the picture size: as asked, else the first picture's own; any other shape is fitted whole (letterboxed), never cropped */
  const first = clips.find((c) => c.picture);
  const stage = width ? { w: width, h: height }
    : first ? { w: facts.get(first.file).w, h: facts.get(first.file).h } : { ...film.DEFAULT_STAGE };
  if (!(Number.isInteger(stage.w) && stage.w > 0 && Number.isInteger(stage.h) && stage.h > 0)) throw new HttpError(422, `${first.file} has no picture size.`);
  const shapes = new Set();
  for (const c of clips.filter((c) => c.picture)) {
    const { w, h } = facts.get(c.file);
    if (Math.abs(w / h - stage.w / stage.h) > 0.01 * (stage.w / stage.h)) {
      if (!shapes.has(c.file)) warn('fitted', `${c.file} (${w}×${h}) is another shape than the ${stage.w}×${stage.h} picture: shown whole with bars, nothing cropped.`, c.id);
      shapes.add(c.file);
    }
  }
  if (!first) warn('no-picture', 'No selection has a picture: the draft is sound only.');

  /* one picture track (video with its own sound); a sound-only source on a sound track at the same time */
  const pictureTrack = [], soundTrack = [];
  for (const c of clips) {
    const row = { id: c.id, src: c.file, at: c.start, time: [c.in, c.out] };
    if (c.picture) pictureTrack.push(row);
    else soundTrack.push(clipKind(c.file) === 'video' ? { ...row, sound: true } : row);
  }
  for (const c of clips) c.track = c.picture ? 'picture' : 'sound';

  /* captions: the selected words where the draft plays them */
  let caption;
  if (captions) {
    const placed = [];
    for (const c of clips) {
      const words = heard.get(c.file) ?? [];
      for (const [i, w] of words.entries()) {
        const mid = (w.start + w.end) / 2;
        if (w.start === w.end ? !pointInTrim(words, i, c.in, c.out) : mid < c.in || mid >= c.out) continue;
        // A WebVTT timestamp has to sit strictly inside its cue. Leave room
        // for the final word without extending the cue into the next shot.
        const start = Math.min(c.end - 0.001, c.start + Math.max(0, w.start - c.in));
        const end = c.start + Math.min(c.out, w.end) - c.in;
        placed.push({ word: w.word, start, end: Math.min(c.end, Math.max(start + 0.05, end)), clip: c.id, clipEnd: c.end });
      }
    }
    const cues = captionCues(placed);
    if (!cues.length) warn('no-captions', 'Nothing said in the selections: no captions were made.');
    else {
      const text = writeVtt({ header: 'WEBVTT', notes: [], regions: [], styles: [], cues });
      const back = readVtt(text);
      if (back.cues.length !== cues.length) throw new HttpError(500, 'The captions did not read back as written.');
      caption = { path: await freeCaptionPath(root, text), text };
    }
  }

  const value = { stage, tracks: [
    ...(caption ? [{ clips: [], captions: { kind: 'captions', src: caption.path, label: 'Speech' } }] : []),
    ...(pictureTrack.length ? [{ clips: pictureTrack }] : []),
    ...(soundTrack.length ? [{ clips: soundTrack }] : []),
  ] };
  const html = film.filmHtml(structuredClone(value), '');
  verify(film, html, value, clips, facts);
  progress({ step: 'assemble', status: 'done', message: `${clips.length} clips, ${duration} s` });
  return { html, stage, ...(caption ? { caption } : {}), duration, clips, warnings };
}

/** The draft as film.html reads it: every clip there, at its place, trimmed as asked, inside its file. */
function verify(film, html, value, clips, facts) {
  const read = film.readFilmFile(html);
  if (!read.doc) throw new HttpError(500, `The draft does not read as a film: ${read.problems.join('; ')}`);
  if (read.doc.stage.w !== value.stage.w || read.doc.stage.h !== value.stage.h) throw new HttpError(500, 'The draft\'s picture size did not read back.');
  const got = new Map(read.doc.tracks.flatMap((t) => t.clips.map((c) => [c.id, c])));
  if (got.size !== clips.length) throw new HttpError(500, 'The draft did not keep every clip.');
  for (const c of clips) {
    const clip = got.get(c.id);
    const kind = film.kindOf(clip);
    if (!clip || clip.src !== c.file || ms(clip.at ?? 0) !== ms(c.start) || ms(clip.time?.[0]) !== ms(c.in) || ms(clip.time?.[1]) !== ms(c.out)
      || kind !== (c.picture ? 'video' : 'sound') || clip.style || clip.class || clip.box || clip.speed || clip.volume !== undefined)
      throw new HttpError(500, `The draft's clip ${c.id} did not read back as made.`);
    const span = film.clipSpan(clip, facts.get(c.file).duration, c.id);
    if (Math.abs(span.length - (c.end - c.start)) > 0.0015) throw new HttpError(500, `The draft's clip ${c.id} has the wrong length.`);
  }
  const captionTracks = read.doc.tracks.filter((t) => t.captions);
  if (captionTracks.length !== value.tracks.filter((t) => t.captions).length) throw new HttpError(500, 'The draft lost its captions track.');
}
