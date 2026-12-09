/**
 * Arrange B-roll: the person's own clips (videos and pictures they put in the project's Media) placed over the
 * talking head where each shows what is being said, cut to the line, at a low volume, on a B-roll track of its own.
 *
 * Each clip is looked at (a strip of frames, or the picture) by the person's own AI agent with the cut's numbered
 * sentences and B-roll spots; it answers where each fits (the line and the word it lands on, which part of the clip,
 * how long, and why) or why it fits nowhere. The placements are kept (`.autocut/arrange.json`) by the words they land
 * on, so a later cut moves them with their lines without asking again; new clips, or a script that changed, are asked
 * about again. A placed clip the person moved or trimmed is theirs from then on: left where they put it.
 */
import { execFile } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { HttpError, library, readable } from 'promptcut/plugin-server';
import { listAssetSources } from 'promptcut/kernel/server/asset-sources';
import { askAgent } from './agent.mjs';
import { hash } from './layers.mjs';
import { round, wordKey } from './planner.mjs';
import { sentencesOf } from './sentences.mjs';
import { withScratch } from './speech.mjs';
import { filmWords } from './spots.mjs';

const exec = promisify(execFile);
/** On a clip placed here: the `at` and `time` it was given (JSON), so a clip moved by hand is told apart. */
export const ARRANGED = 'data-promptcut-arranged';
/** On the B-roll track this makes. */
export const ARRANGE_TRACK = 'data-promptcut-arrange-track';
const MOST_CLIPS = 40;
const STILL_LENGTH = 3;
const FIRST_FREE = 1.5;
const GAP = 0.5;
const SAVED = '.autocut/arrange.json';

const clock = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
const isStill = (kind) => kind === 'image' || kind === 'still';

/**
 * The person's own clips in Media not on the timeline yet (other than as placed here): no file of a service or the
 * library, none of `notBroll` (files said not to be B-roll: the talking-head takes joined into one, the video edited like).
 */
export async function ownClips(root, value, notBroll = []) {
  const not = new Set(notBroll);
  const used = new Set(value.tracks.flatMap((track) => track.clips)
    .filter((clip) => !clip.attrs?.[ARRANGED]).map((clip) => String(clip.src ?? '').split('#')[0]));
  const files = await listAssetSources(root);
  return files.filter(({ path, kind, source }) => !source && (kind === 'video' || isStill(kind))
    && !/^assets\/(?:audio|broll|captions|\.)/i.test(path) && !/\.source\.json$/i.test(path) && !used.has(path) && !not.has(path))
    .sort((a, b) => a.path.localeCompare(b.path)).slice(0, MOST_CLIPS);
}

async function probe(file) {
  const { stdout } = await exec('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries',
    'stream=width,height:format=duration', '-of', 'json', file], { maxBuffer: 1 << 20 });
  const info = JSON.parse(stdout);
  const stream = info.streams?.[0] ?? {};
  return { duration: Number(info.format?.duration) || 0, w: stream.width ?? 0, h: stream.height ?? 0 };
}

/** A clip as the agent sees it: a strip of four frames of a video (their times said), or the picture itself. */
async function sheetOf(root, clip, n, dir, signal) {
  const file = readable(root, clip.path);
  const info = await probe(file);
  const out = join(dir, `c${n}.jpg`);
  const shape = info.w && info.h ? (info.h > info.w * 1.1 ? 'portrait' : info.w > info.h * 1.1 ? 'landscape' : 'square') : 'unknown shape';
  if (isStill(clip.kind) || !(info.duration > 0)) {
    await exec('ffmpeg', ['-v', 'error', '-y', '-i', file, '-frames:v', '1', '-vf', 'scale=640:-2', out], { signal });
    return { ...clip, n, sheet: out, still: true, duration: 0, shape, line: `c${n}.jpg — C${n}: a still picture, ${shape}` };
  }
  const times = [0.1, 0.37, 0.63, 0.9].map((f) => round(info.duration * f));
  /* Single ffmpeg invocation for all 4 seeks + scale + hstack instead of 5 sequential spawns. */
  const inputs = times.flatMap((t) => ['-ss', String(t), '-i', file]);
  const scales = times.map((_, i) => `[${i}:v]scale=-2:200[v${i}]`).join(';');
  const stack = `${times.map((_, i) => `[v${i}]`).join('')}hstack=inputs=${times.length}`;
  await exec('ffmpeg', ['-v', 'error', '-y', ...inputs, '-filter_complex', `${scales};${stack}`, '-frames:v', '1', out], { signal });
  return { ...clip, n, sheet: out, still: false, duration: info.duration, shape,
    line: `c${n}.jpg — C${n}: a video ${round(info.duration)} s, ${shape}; its frames left to right at ${times.map((t) => `${t} s`).join(', ')}` };
}

export function arrangePrompt(sentences, spots, sheets) {
  return [
    'You are editing a talking-head video. The creator put their own B-roll clips in the project. Place each clip over',
    'the moment of the video it actually shows, so the viewer sees what is being talked about. Look at every picture',
    'named below (use the Read tool on each file) before answering.',
    '',
    'TRANSCRIPT, one numbered line per sentence, with its time in the video:',
    ...sentences.map((s, i) => `[${i}] ${clock(s.start)} ${s.text}`),
    '',
    spots.length ? 'B-ROLL SPOTS (sections already marked as needing visuals; prefer these when a clip fits):' : '',
    ...spots.map((m) => `- ${clock(m.t)}–${clock(m.end ?? m.t)} ${m.name ?? ''}`),
    '',
    'CLIPS:',
    ...sheets.map((c) => c.line),
    '',
    'Rules:',
    '- Place a clip where it shows or illustrates what is said: the thing itself, or a fitting stand-in (any robot for',
    '  "my robot", a 3D printer for "3D printing", a city for "a company in Amsterdam"). That is what B-roll is for.',
    '  The stand-in must be about the same subject: never a pun or a name that only sounds alike (a castle for a',
    '  company called Monumental). Leave a clip out when it relates to nothing said, with the reason. Each clip is',
    '  used at most once.',
    '- "word" is one word of that line the clip starts on: the word that names what the clip shows.',
    '- "from" is the second of the video clip to start at (its most interesting, steady part; frames above help),',
    '  "length" 3 to 8 seconds (a still: 3). Not in the first 2 seconds of the video. Placements do not overlap.',
  '- Group clips about the same part of the talk close together: they play as one stretch of B-roll, back to back,',
  '  rather than one clip, the talking head, one clip, by turns.',
    '- "why" is one short sentence for the creator, e.g. "shows the 3D-printed foot you mention".',
    '',
    'Answer with a JSON array only, no other text:',
    '[{"clip":"C1","line":12,"word":"foot","from":4.0,"length":4,"why":"…"},{"clip":"C2","skip":"…"}]',
  ].filter((line, i, all) => line !== '' || all[i - 1] !== '').join('\n');
}

/** The agent's answer: placements and skips naming known clips and lines; anything else is left out. */
export function parseArrangement(text, sheets, lines) {
  const at = text.indexOf('['), end = text.lastIndexOf(']');
  if (at < 0 || end <= at) return null;
  let items;
  try { items = JSON.parse(text.slice(at, end + 1)); } catch { return null; }
  if (!Array.isArray(items)) return null;
  const byName = new Map(sheets.map((c) => [`C${c.n}`, c]));
  const placed = [], skipped = [], seen = new Set();
  for (const item of items) {
    const clip = byName.get(String(item?.clip ?? '').toUpperCase());
    if (!clip || seen.has(clip.path)) continue;
    seen.add(clip.path);
    if (typeof item.skip === 'string' || !Number.isInteger(item.line) || item.line < 0 || item.line >= lines) {
      skipped.push({ path: clip.path, why: String(item.skip ?? 'It fits nowhere in this video.').slice(0, 200) });
      continue;
    }
    placed.push({ path: clip.path, kind: clip.kind, still: clip.still, duration: clip.duration, line: item.line,
      word: String(item.word ?? ''), from: Number(item.from) || 0, length: Number(item.length) || 0,
      why: String(item.why ?? '').slice(0, 200) });
  }
  return { placed, skipped };
}

const normal = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * Where each placement goes on the film now: on its line (found by its words, so a cut that moved it carries it along),
 * starting just before its word, as long as asked (within the clip and the film), none overlapping, none at the start.
 */
export function placeOnFilm(placements, sentences, duration) {
  const byText = new Map(sentences.map((s) => [normal(s.text), s]));
  const out = [];
  for (const p of placements) {
    const line = byText.get(normal(p.anchor ?? '')) ?? null;
    if (!line) continue;
    const key = wordKey(p.word);
    const word = (key && line.words.find((w) => wordKey(w.text) === key || wordKey(w.text).startsWith(key))) ?? line.words[0];
    let length = p.still ? STILL_LENGTH : Math.max(1.5, Math.min(8, p.length || 4));
    let from = p.still ? 0 : Math.max(0, Math.min(p.from || 0, Math.max(0, p.duration - length)));
    if (!p.still && p.duration > 0) length = Math.min(length, p.duration - from);
    const at = round(Math.max(FIRST_FREE, line.start, word.start - 0.15));
    length = round(Math.min(length, duration - at));
    if (length < 1) continue;
    out.push({ ...p, at, from: round(from), length });
  }
  out.sort((a, b) => a.at - b.at);
  /* one after another: a clip whose moment comes while the last still plays starts as it ends (moved at most a few
     seconds), else it is left out */
  const kept = [];
  for (const p of out) {
    const last = kept.at(-1);
    const free = last ? last.at + last.length : 0;
    if (last && p.at < free + GAP) {
      if (free - p.at > SHIFT || free + 1 > duration) continue;
      const room = p.still ? Infinity : p.duration - p.from;
      const length = round(Math.min(p.length, room, duration - free));
      if (length < 1.5) continue;
      kept.push({ ...p, at: round(free), length });
      continue;
    }
    kept.push(p);
  }
  return stretches(kept, duration);
}

/** How far a clip may be moved to follow the one before it. */
const SHIFT = 4;
/** Clips this close are joined into one stretch of B-roll (no flash of the talking head between them). */
const JOIN = 8;
/** The least a clip alone plays: long enough to be seen. */
const ALONE = 4;

/**
 * B-roll in stretches, as an editor cuts it: clips near one another joined back to back (each plays on until the next
 * starts, its part of the clip moved earlier when the clip runs out), a clip alone held a little longer, never past
 * the film's end. The person sees a run of B-roll, then the talking head, then the next run, not the two by turns.
 */
export function stretches(placed, duration) {
  const out = placed.map((p) => ({ ...p }));
  /* the most a clip can play from where it may start: a still as long as asked for, a video as its file allows */
  const reach = (p, want) => {
    if (p.still) return want;
    const total = p.duration > 0 ? p.duration : p.from + p.length;
    return Math.min(want, total);
  };
  for (let i = 0; i < out.length; i++) {
    const p = out[i], next = out[i + 1];
    const end = p.at + p.length;
    const target = next && next.at - end < JOIN ? next.at - p.at : Math.max(p.length, ALONE);
    /* the moment picked stays where it is: a video plays on into what follows it in its file, no further */
    const room = p.still ? target : (p.duration > 0 ? p.duration - p.from : p.length);
    const length = Math.min(reach(p, target), room, (next ? next.at : duration) - p.at, duration - p.at);
    if (length <= p.length) continue;
    p.length = round(length);
  }
  return out;
}

/** The film with the placements on its B-roll track (made above the talking head when there is none). */
export function withArrangement(value, placed) {
  const next = structuredClone(value);
  let track = next.tracks.find((t) => t.attrs?.[ARRANGE_TRACK]);
  /* this tool's clips left exactly as they were placed go; one the person touched in any way (moved, trimmed, cropped,
     graded, its sound changed) stays, theirs, and its file is not placed a second time */
  const theirs = new Set();
  for (const t of next.tracks) {
    t.clips = t.clips.flatMap((clip) => {
      const mark = clip.attrs?.[ARRANGED];
      if (!mark) return [clip];
      let was = null;
      try { was = JSON.parse(mark); } catch { /* unreadable: theirs */ }
      /* the sound balance's own level and dip are not the person's touch */
      const { [ARRANGED]: _, title: _why, 'data-sound-role': _role, 'data-sound-mix': mixed, 'data-audio-gain': gain, ...rest } = clip.attrs;
      const { id: _id, attrs: _attrs, src: _src, at, time, style, ...more } = clip;
      if (mixed) delete more.volume;
      let lanes = {};
      try { lanes = gain ? JSON.parse(gain) : {}; } catch { lanes = { unreadable: true }; }
      if (Object.keys(lanes).some((lane) => lane !== 'auto-duck')) rest['data-audio-gain'] = gain;
      const same = was && Math.abs((at ?? 0) - was.at) < 0.002 && JSON.stringify(time) === JSON.stringify(was.time)
        && (style ?? '') === 'object-fit: cover' && !Object.keys(more).length && !Object.keys(rest).length;
      if (same) return [];
      theirs.add(clip.src);
      const { [ARRANGED]: _gone, ...attrs } = clip.attrs;
      return [{ ...clip, attrs }];
    });
  }
  placed = placed.filter((p) => !theirs.has(p.path));
  if (!track && placed.length) {
    track = { clips: [], attrs: { [ARRANGE_TRACK]: '1', title: 'Your B-roll' } };
    const main = next.tracks.findIndex((t) => t.clips.some((c) => /\.(?:mp4|mov|m4v|webm|mkv)(?:#|$)/i.test(String(c.src ?? '')) && !c.sound));
    next.tracks.splice(main < 0 ? 0 : main, 0, track);
  }
  if (track) {
    const ids = new Set(next.tracks.flatMap((t) => t.clips.map((c) => c.id)));
    for (const p of placed) {
      let id = `arranged-${hash(p.path)}`;
      for (let i = 2; ids.has(id); i++) id = `arranged-${hash(p.path)}-${i}`;
      ids.add(id);
      const time = [p.from, round(p.from + p.length)];
      /* the clip's own sound low, at the music's level under the voice (the live mix keeps it there) */
      track.clips.push({ src: p.path, id, at: p.at, time, style: 'object-fit: cover',
        attrs: { [ARRANGED]: JSON.stringify({ at: p.at, time }), ...(p.still ? {} : { 'data-sound-role': 'music' }), ...(p.why ? { title: p.why } : {}) } });
    }
    track.clips.sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
    if (!track.clips.length) next.tracks = next.tracks.filter((t) => t !== track);
  }
  return next;
}

async function readSaved(root) {
  try { return JSON.parse(await readFile(join(root, SAVED), 'utf8')); } catch { return null; }
}

/** What there is to arrange, cheaply: the person's clips, and whether the last arrangement already covers them. */
export async function arrangeStatus(root) {
  const film = await library('film');
  const current = await film.readProjectFilm(root);
  if (!current.value) return { clips: 0, placed: 0, current: true };
  const saved = await readSaved(root);
  const clips = await ownClips(root, current.value, saved?.notBroll);
  const known = new Set([...(saved?.placements ?? []), ...(saved?.skipped ?? [])].map((p) => p.path));
  const items = current.value.tracks.flatMap((t) => t.clips).filter((c) => c.attrs?.[ARRANGED])
    .map((c) => ({ path: String(c.src ?? '').split('#')[0], at: c.at ?? 0, why: c.attrs?.title ?? '' }))
    .sort((a, b) => a.at - b.at);
  const there = new Set(clips.map((c) => c.path));
  return { clips: clips.length, placed: items.length, items, skipped: (saved?.skipped ?? []).filter((p) => there.has(p.path)),
    current: clips.every((c) => known.has(c.path)) };
}

/**
 * Arrange the person's clips on the film (see the top of this file). Returns what was placed (with why) and skipped.
 * `fresh`: asked again even when nothing changed (Arrange again). `ask` is the agent (askAgent's shape), for tests.
 * `notBroll`: files never to place (kept with the arrangement, so arranging again later leaves them out too).
 */
export async function arrangeBroll(root, { signal, ask = askAgent, fresh = false, notBroll } = {}) {
  const film = await library('film');
  const before = await film.readProjectFilm(root);
  if (!before.value) throw new HttpError(404, 'Open a film with a talking-head clip first.');
  const saved = await readSaved(root);
  const not = notBroll ?? saved?.notBroll ?? [];
  const clips = await ownClips(root, before.value, not);
  const { words, duration } = await filmWords(root, signal);
  const sentences = sentencesOf(words);
  const key = hash(JSON.stringify([clips.map((c) => [c.path, c.size]), sentences.map((s) => normal(s.text))]));
  let placements = saved?.placements ?? [], skipped = saved?.skipped ?? [], by = saved?.by ?? null;
  if ((fresh || saved?.key !== key) && clips.length && sentences.length) {
    const spots = (await film.readMarkers(root)).filter((m) => m.spot);
    const answer = await withScratch(async (dir) => {
      await mkdir(dir, { recursive: true });
      const results = new Array(clips.length).fill(null);
      let next = 0;
      await Promise.all(Array.from({ length: Math.min(4, clips.length) }, async () => {
        while (next < clips.length) {
          const i = next++;
          signal?.throwIfAborted();
          try { results[i] = await sheetOf(root, clips[i], i + 1, dir, signal); }
          catch (error) { if (signal?.aborted) throw error; /* unreadable: left out */ }
        }
      }));
      const sheets = results.filter(Boolean);
      if (!sheets.length) return { value: { placed: [], skipped: [] }, by: null };
      return ask(arrangePrompt(sentences, spots, sheets), (text) => parseArrangement(text, sheets, sentences.length),
        { signal, images: sheets.map((c) => c.sheet) });
    });
    if (!answer.value) throw new HttpError(503, `Couldn't arrange the B-roll: ${answer.why ?? 'no AI editor answered'}`);
    placements = answer.value.placed.map((p) => ({ ...p, anchor: sentences[p.line].text }));
    skipped = answer.value.skipped;
    by = answer.by;
    await mkdir(join(root, '.autocut'), { recursive: true });
    await writeFile(join(root, SAVED), JSON.stringify({ key, by, placements, skipped, ...(not.length ? { notBroll: not } : {}) }, null, 2));
  } else if (notBroll && JSON.stringify(notBroll) !== JSON.stringify(saved?.notBroll ?? [])) {
    await mkdir(join(root, '.autocut'), { recursive: true });
    await writeFile(join(root, SAVED), JSON.stringify({ ...saved, notBroll }, null, 2));
  }
  const still = new Set(clips.map((c) => c.path));
  const placed = placeOnFilm(placements.filter((p) => still.has(p.path)), sentences, duration);
  const change = await film.changeProjectFilm(root, (_, latest) => {
    const value = withArrangement(latest.value, placed);
    return JSON.stringify(value.tracks) === JSON.stringify(latest.value.tracks) ? null : { value };
  });
  return { placed: placed.map(({ path, at, length, why }) => ({ path, at, length, why })), skipped, by, change };
}
