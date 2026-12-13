import { pointInTrim } from './spoken-boundary.mjs';
import { createHash } from 'node:crypto';
import { library, readable } from 'promptcut/plugin-server';
import { compareKey, rushesSpeech } from './rushes-speech.mjs';
import { OWNER } from './state.mjs';

/**
 * The film's dialogue as an editable transcript, after any edit: every word heard on the timeline, in timeline seconds,
 * with the source seconds it comes from. Pure reading: each distinct source is heard once through the shared
 * recording cache (rushesSpeech), nothing in the project or its film changes, no time cap.
 *
 * Heard: enabled video clips on shown, unmuted tracks with their sound on, and separate voice clips (a video's sound
 * taken apart by Auto Cut, a voice-over). Left out: music, effects and room tone (marked, named or heard as such).
 * Trims, repeats and speed are followed; reversed clips, other sound streams and clips without a length are skipped
 * and reported. Auto Cut's split sound is never counted twice with its picture.
 *
 * A word's `id` is its file and source second (plus `~n` for the n-th repeat on the timeline): it stays the same when
 * clips move, split, are trimmed or change speed, as long as the word itself is still heard.
 */

export const DIALOGUE_VERSION = 1;
const BATCH = 200; // rushesSpeech reads at most this many files per call
const LINE_PAUSE = 0.8;
const LINE_WORDS = 30;
const MIN_GAP = 0.25;
const SAME_CLOCK = 0.002;
const ENDS = /[.!?…]["')\]]*$/;
const ADDRESS = /^[a-z][a-z0-9+.-]*:/i;
const round = (n) => Math.round(n * 1000) / 1000;
const NOT_DIALOGUE = new Set(['music', 'sfx', 'room', 'fx', 'effects', 'ambience']);
const fileKey = (file) => createHash('sha256').update(file).digest('hex').slice(0, 8);

/** What a sound clip says its role is, or undefined when nothing marks it. */
function markedRole(film, clip, track) {
  const attrs = clip.attrs ?? {}, row = track.attrs ?? {};
  const role = attrs['data-sound-role'] ?? row['data-sound-role'];
  if (role) return String(role).toLowerCase();
  if (attrs['data-music-bed'] === 'true' || attrs['data-promptcut-like-video-music'] || row['data-promptcut-like-video-music']) return 'music';
  if (Object.keys(attrs).some((k) => k.startsWith('data-sfx-'))) return 'sfx';
  if (row['data-room-tone'] || attrs['data-room-tone']) return 'room';
  return film.namedSoundRole?.(clip.src);
}

/** Pure audio files (not a video's own sound) whose role nothing marks: these may be heard to tell music from a voice. */
export function unmarkedSounds(film, tracks) {
  const out = new Set();
  for (const track of tracks) for (const clip of track.clips ?? []) {
    if (film.kindOf(clip) !== 'sound' || clip.sound === true || ADDRESS.test(clip.src)) continue;
    if (clip.disabled || track.hidden || track.muted || clip.volume === 0) continue;
    if (!markedRole(film, clip, track)) out.add(clip.src);
  }
  return out;
}

/**
 * The clips that may carry dialogue, and why the others were left out.
 * @param {any} film the film library @param {any[]} tracks
 * @param {{ paths?: string[], roles?: Map<string, string> }} [options] `roles`: heard roles of unmarked sound files
 */
export function dialogueClips(film, tracks, { paths, roles = new Map() } = {}) {
  const only = paths ? new Set(paths) : null;
  const picked = [], warnings = [];
  const warn = (code, clip, message) => warnings.push({ code, clipId: clip.id, file: clip.src, message });
  tracks.forEach((track, trackIndex) => {
    for (const clip of track.clips ?? []) {
      const kind = film.kindOf(clip);
      if (kind !== 'video' && kind !== 'sound') continue;
      if (only && !only.has(clip.src)) continue;
      if (clip.disabled || track.hidden || track.muted || clip.volume === 0) continue;
      if (kind === 'sound' && clip.sound !== true) {
        const role = markedRole(film, clip, track) ?? roles.get(clip.src);
        if (role && NOT_DIALOGUE.has(role)) { warn('not-dialogue', clip, `Left out as ${role}.`); continue; }
      }
      if (ADDRESS.test(clip.src)) { warn('not-project-file', clip, 'Only files in the project are heard.'); continue; }
      if (clip.reverse) { warn('reversed', clip, 'A reversed clip plays its words backwards; it is left out.'); continue; }
      if (clip.speed !== undefined && film.clipSpeed(clip) !== clip.speed) { warn('rate', clip, 'Its speed is out of range; it is left out.'); continue; }
      if (kind === 'sound' && clip.stream !== undefined && clip.stream !== 1) {
        warn('stream', clip, `Only a file's first sound stream is heard; stream ${clip.stream} is left out.`);
        continue;
      }
      picked.push({ clip, track, trackIndex, kind });
    }
  });
  return { picked, warnings };
}

/** Place one clip's source words on the timeline. */
function placeWords(words, seg) {
  const { from, to, at, speed } = seg;
  const out = [];
  for (const [i, w] of words.entries()) {
    const length = w.end - w.start;
    const start = Math.max(w.start, from), end = Math.min(w.end, to);
    const inside = length > 0 ? end > start && end - start >= length * 0.5 - 1e-9 : pointInTrim(words, i, from, to);
    if (!inside) continue;
    out.push({
      text: w.word ?? w.text, key: w.start, start: round(at + (start - from) / speed), end: round(at + (end - from) / speed),
      ...(w.cutBefore >= from && w.cutBefore < to ? { cutBefore: round(at + (w.cutBefore - from) / speed) } : {}),
      ...(w.cutAfter <= to && w.cutAfter > from ? { cutAfter: round(at + (w.cutAfter - from) / speed) } : {}),
      sourceStart: round(start), sourceEnd: round(end), ...(start > w.start || end < w.end ? { partial: true } : {}),
    });
  }
  return out;
}

/** Words grouped into lines: an end mark, a pause, thirty words or a clip edge closes one. */
function linesOf(words, seg) {
  const lines = [];
  let open = [];
  const close = () => {
    if (!open.length) return;
    const first = open[0], last = open.at(-1);
    lines.push({
      id: first.id, file: seg.file, clipId: seg.clip.id, ...(seg.pictureId ? { pictureId: seg.pictureId } : {}), track: seg.trackIndex,
      clipStart: round(seg.at), clipEnd: round(seg.end),
      start: first.start, end: Math.max(...open.map((w) => w.end)), sourceStart: first.sourceStart,
      sourceEnd: Math.max(...open.map((w) => w.sourceEnd)), text: open.map((w) => w.text).join(' '), words: open,
    });
    open = [];
  };
  for (const word of words) {
    const prev = open.at(-1);
    if (prev && (word.start - prev.end >= LINE_PAUSE || open.length >= LINE_WORDS || ENDS.test(prev.text))) close();
    open.push(word);
  }
  close();
  return lines;
}

/** The video clip whose picture an Auto Cut sound belongs to: the same file on the same clock. */
function pictureOf(film, seg, segments, tracks) {
  if (seg.kind !== 'sound' || seg.clip.sound !== true) return undefined;
  const owner = seg.clip.attrs?.[OWNER];
  const clock = seg.at - seg.from / seg.speed;
  for (const track of tracks) for (const clip of track.clips ?? []) {
    if (film.kindOf(clip) !== 'video' || clip.src !== seg.file || clip.disabled) continue;
    if (owner && clip.id !== owner && clip.attrs?.[OWNER] !== owner) continue;
    let span;
    try { span = film.clipSpan(clip, seg.duration, clip.id); } catch { continue; }
    const at = clip.at ?? 0;
    if (span.speed !== seg.speed || Math.abs(at - span.from / span.speed - clock) > SAME_CLOCK) continue;
    if (at < seg.end && at + span.length > seg.at) return clip.id;
  }
  return undefined;
}

/** Split [0, end] into gaps where no word is heard, each with why: a pause in dialogue, no dialogue, or not heard. */
function gapsOf(words, end, heardSpans, unheardSpans) {
  const gaps = [];
  let cursor = 0;
  const holes = [];
  for (const w of [...words].sort((a, b) => a.start - b.start)) {
    if (w.start - cursor >= MIN_GAP) holes.push([cursor, w.start]);
    cursor = Math.max(cursor, w.end);
  }
  if (end - cursor >= MIN_GAP) holes.push([cursor, end]);
  // Walk sorted boundaries once. Rebuilding every edge for every pause makes long interviews quadratic.
  const events = [];
  for (const [kind, spans] of [heardSpans, unheardSpans].entries()) {
    for (const [start, stop] of spans) {
      if (stop <= start) continue;
      events.push({ at: start, kind, delta: 1 }, { at: stop, kind, delta: -1 });
    }
  }
  events.sort((a, b) => a.at - b.at);
  const active = [0, 0];
  let i = 0;
  for (const [a, b] of holes) {
    let s = a;
    while (s < b) {
      while (i < events.length && events[i].at <= s) {
        const event = events[i++];
        active[event.kind] += event.delta;
      }
      const e = Math.min(b, events[i]?.at ?? b);
      const reason = active[1] ? 'unheard' : active[0] ? 'pause' : 'no-dialogue';
      const last = gaps.at(-1);
      if (last && last.reason === reason && last.end === round(s)) last.end = round(e);
      else gaps.push({ start: round(s), end: round(e), reason });
      s = e;
    }
  }
  return gaps.filter((g) => g.end - g.start >= MIN_GAP / 2);
}

/**
 * The dialogue of a film from what was heard of each source. Pure: no files read.
 * @param {any} film the film library @param {{ tracks: any[] }} value
 * @param {Map<string, { status: string, duration: number, words: { word?: string, text?: string, start: number, end: number }[] }>} heard
 * @param {{ paths?: string[], roles?: Map<string, string>, rev?: string, warnings?: any[] }} [options]
 */
export function placeDialogue(film, value, heard, { paths, roles, rev = null, warnings: earlier = [] } = {}) {
  const tracks = value?.tracks ?? [];
  const { picked, warnings } = dialogueClips(film, tracks, { paths, roles });
  warnings.unshift(...earlier);
  const warn = (code, seg, message) => warnings.push({ code, clipId: seg.clip.id, file: seg.clip.src, message });
  let filmEnd = 0;
  for (const track of tracks) for (const clip of track.clips ?? []) {
    if (clip.disabled) continue;
    const duration = heard.get(clip.src)?.duration;
    try { filmEnd = Math.max(filmEnd, (clip.at ?? 0) + film.clipSpan(clip, duration || undefined, clip.id).length); } catch { /* no length known */ }
  }
  const segments = [], unheard = [];
  for (const { clip, track, trackIndex, kind } of picked) {
    const source = heard.get(clip.src);
    const duration = source?.duration || undefined;
    let span;
    try { span = film.clipSpan(clip, duration, clip.id); }
    catch (error) {
      warnings.push({ code: 'no-length', clipId: clip.id, file: clip.src, message: String(error.message ?? error).split('\n')[0] });
      continue;
    }
    const at = clip.at ?? 0;
    const seg = { clip, track, trackIndex, kind, file: clip.src, from: span.from, to: span.to, speed: span.speed, at,
      end: at + span.length, duration, words: [] };
    if (!source || source.status === 'unavailable') {
      warn('unheard', seg, source?.error ? `Could not be heard: ${source.error}` : 'Could not be heard.');
      unheard.push([seg.at, seg.end]);
      continue;
    }
    if (source.status === 'no-audio') continue; // a picture without sound: nothing to hear
    seg.words = placeWords(source.words ?? [], seg);
    segments.push(seg);
  }
  for (const seg of segments) seg.pictureId = pictureOf(film, seg, segments, tracks);

  /* the same sound twice: a video and its own split sound both on, on one clock. Keep one, a split sound first. */
  segments.sort((a, b) => (a.kind === 'sound' ? 0 : 1) - (b.kind === 'sound' ? 0 : 1) || a.at - b.at || a.trackIndex - b.trackIndex);
  const said = new Map();
  for (const seg of segments) {
    let doubled = 0;
    seg.words = seg.words.filter((w) => {
      const key = JSON.stringify([seg.file, w.sourceStart, w.start, w.text]);
      if (said.has(key) && said.get(key) !== seg) { doubled++; return false; }
      said.set(key, seg);
      return true;
    });
    if (doubled) warn('doubled-audio', seg, `${doubled} word${doubled > 1 ? 's' : ''} also heard from another clip of the same sound; counted once.`);
  }

  /* stable ids: file and source second, the n-th time that word is on the timeline */
  const all = segments.flatMap((seg) => seg.words.map((w) => ({ w, seg }))).sort((a, b) => a.w.start - b.w.start || a.seg.trackIndex - b.seg.trackIndex);
  const seen = new Map();
  for (const { w, seg } of all) {
    const base = `${fileKey(seg.file)}:${Math.round(w.key * 1000)}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    w.id = n > 1 ? `${base}~${n}` : base;
  }

  let lines = segments.flatMap((seg) => linesOf(seg.words.map(({ key, ...w }) => w), seg));
  lines.sort((a, b) => a.start - b.start || a.track - b.track);

  /* two cameras of one moment: the same words at the same time from another file are said once */
  const keys = (line) => line.words.map((w) => compareKey(w.text)).filter(Boolean).join(' ');
  const dropped = new Set();
  for (let i = 0; i < lines.length; i++) {
    if (dropped.has(i)) continue;
    for (let j = i + 1; j < lines.length && lines[j].start < lines[i].end; j++) {
      if (dropped.has(j) || lines[j].file === lines[i].file) continue;
      if (Math.abs(lines[j].start - lines[i].start) <= 0.5 && keys(lines[j]) && keys(lines[j]) === keys(lines[i])) {
        dropped.add(j);
        warnings.push({ code: 'same-words-twice', clipId: lines[j].clipId, file: lines[j].file,
          message: `"${lines[j].text.slice(0, 60)}" is also heard from ${lines[i].file} at the same time; counted once.` });
      } else {
        warnings.push({ code: 'overlapping-dialogue', clipId: lines[j].clipId, file: lines[j].file,
          message: `Heard over ${lines[i].file} at ${lines[i].start}–${lines[i].end} s.` });
      }
    }
  }
  lines = lines.filter((_, i) => !dropped.has(i));
  const words = lines.flatMap((line) => line.words);
  const heardSpans = segments.map((s) => [s.at, s.end]);
  const gaps = gapsOf(words, words.reduce((last, w) => Math.max(last, w.end), Math.max(0, filmEnd)), heardSpans, unheard);
  return { version: DIALOGUE_VERSION, rev, timebase: 'film seconds', lines, gaps, warnings };
}

/**
 * The film's dialogue, read from the project (see the top of this file).
 * @param {string} root the project folder
 * @param {{ signal?: AbortSignal, progress?: Function, listen?: Function, current?: any, paths?: string[],
 *   hear?: (file: string) => Promise<string> }} [options] `current`: the film as readProjectFilm gives it (read when
 *   absent); `paths`: only clips of these project files; `listen` replaces the speech model and `hear` the role
 *   hearing of unmarked sound files (tests)
 */
export async function timelineDialogue(root, { signal, progress = () => {}, listen, current, paths, hear, wordsOnly = false } = {}) {
  signal?.throwIfAborted();
  const film = await library('film');
  current ??= await film.readProjectFilm(root);
  const value = current?.doc ?? current?.value;
  const rev = current?.rev ?? null;
  if (!value?.tracks) {
    return { version: DIALOGUE_VERSION, rev, timebase: 'film seconds', lines: [], gaps: [],
      warnings: [{ code: 'no-film', message: current?.problems?.[0] ?? 'There is no film to read.' }] };
  }
  const tracks = value.tracks;
  const warnings = [];
  /* unmarked sound files: heard for whether they are music or a voice, once each */
  const roles = new Map();
  const only = paths ? new Set(paths) : null;
  hear ??= async (file) => film.hearRole(readable(root, file));
  for (const src of unmarkedSounds(film, tracks)) {
    if (only && !only.has(src)) continue;
    signal?.throwIfAborted();
    try { roles.set(src, await hear(src)); } catch { /* not heard: counted as a voice */ }
  }
  const { picked } = dialogueClips(film, tracks, { paths, roles });
  const files = [...new Set(picked.map(({ clip }) => clip.src))];
  const heard = new Map();
  for (let i = 0; i < files.length; i += BATCH) {
    signal?.throwIfAborted();
    const batch = files.slice(i, i + BATCH);
    progress({ step: 'dialogue', status: 'reading', message: `hearing ${Math.min(i + BATCH, files.length)}/${files.length} sources` });
    const read = await rushesSpeech(root, batch, { signal, progress, listen, wordsOnly });
    for (const file of read.files) heard.set(file.file, file);
  }
  signal?.throwIfAborted();
  progress({ step: 'dialogue', status: 'reading', message: 'placing words on the timeline' });
  const report = placeDialogue(film, value, heard, { paths, roles, rev, warnings });
  if ([...heard.values()].some(file => file.needsPauses)) report.needsPauses = true;
  return report;
}
