/**
 * Arrange B-roll: the person's own clips (videos and pictures they put in the project's Media) placed over the
 * talking head where each shows what is being said, cut to the line, on a B-roll track of its own.
 *
 * Each clip is looked at (a strip of frames, or the picture) by the person's own AI agent with the cut's numbered
 * sentences and B-roll spots; it answers where each fits (the line and the word it lands on, which part of the clip,
 * how long, and why) or why it fits nowhere. The placements are kept (`.autocut/arrange.json`) by the words they land
 * on, so a later cut moves them with their lines without asking again; new clips, or a script that changed, are asked
 * about again. A placed clip the person moved or trimmed is theirs from then on: left where they put it.
 */
import { execFile } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { HttpError, library, readable, writeAtomic } from 'promptcut/plugin-server';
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
    && !/^assets\/(?:audio|broll|captions|inspiration\/|brief\/|like-video\/|\.)/i.test(path) && !/\.source\.json$/i.test(path) && !used.has(path) && !not.has(path))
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
    return { ...clip, n, aspect: info.w / info.h, sheet: out, still: true, duration: 0, shape, line: `c${n}.jpg — C${n}: a still picture, ${shape}` };
  }
  const times = [0.1, 0.37, 0.63, 0.9].map((f) => round(info.duration * f));
  /* Single ffmpeg invocation for all 4 seeks + scale + hstack instead of 5 sequential spawns. */
  const inputs = times.flatMap((t) => ['-ss', String(t), '-i', file]);
  const scales = times.map((_, i) => `[${i}:v]scale=-2:200[v${i}]`).join(';');
  const stack = `${times.map((_, i) => `[v${i}]`).join('')}hstack=inputs=${times.length}`;
  await exec('ffmpeg', ['-v', 'error', '-y', ...inputs, '-filter_complex', `${scales};${stack}`, '-frames:v', '1', out], { signal });
  return { ...clip, n, aspect: info.w / info.h, sheet: out, still: false, duration: info.duration, shape,
    line: `c${n}.jpg — C${n}: a video ${round(info.duration)} s, ${shape}; its frames left to right at ${times.map((t) => `${t} s`).join(', ')}` };
}

export function arrangePrompt(sentences, spots, sheets, context) {
  return [
    'Edit a visual sequence from the creator’s footage. Read the transcript and inspect each attached frame strip. Choose the moments, rhythm and framing that serve this story. You can leave the speaker on screen.',
    context,
    'Use the available clips accurately. Avoid implying a stand-in shows a specific person, product or event. Preserve important details and leave room for visible captions.',
    'Transcript (line, time, words)',
    ...sentences.map((s, i) => `[${i}] ${clock(s.start)} ${s.text}`),
    spots.length && 'Optional ideas already marked on the timeline',
    ...spots.map((m) => `- ${clock(m.t)}–${clock(m.end ?? m.t)} ${m.name ?? ''}`),
    'Source frames',
    ...sheets.map((c) => c.line),
    'Return only a JSON array. For each placement give clip id, line number, word on which it starts, source start "from" in seconds, "length" in seconds, "fit" (cover or contain) and a brief "why". Source sound stays muted. Separate excerpts of one video are fine. Avoid overlaps. For unused material give clip and "skip" with a reason.',
    '[{"clip":"C1","line":12,"word":"foot","from":4.0,"length":2.4,"fit":"cover","why":"…"},{"clip":"C2","skip":"…"}]',
  ].filter(Boolean).join('\n');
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
    if (!clip) continue;
    const repeat = seen.has(clip.path);
    if (repeat && (clip.still || !Number.isFinite(item.from) || !(item.length > 0))) continue;
    seen.add(clip.path);
    if (typeof item.skip === 'string' || !Number.isInteger(item.line) || item.line < 0 || item.line >= lines) {
      if (!repeat) skipped.push({ path: clip.path, why: String(item.skip ?? 'It fits nowhere in this video.').slice(0, 200) });
      continue;
    }
    const from = clip.still ? 0 : Math.max(0, Number(item.from) || 0);
    const length = Number(item.length) > 0 ? Number(item.length) : STILL_LENGTH;
    if (!Number.isFinite(from + length) || (!clip.still && from >= clip.duration)) continue;
    if (placed.some(p => p.path === clip.path && p.from < from + length && from < p.from + p.length)) continue;
    placed.push({ path: clip.path, kind: clip.kind, still: clip.still, duration: clip.duration, line: item.line,
      timing: 'word', fit: item.fit === 'contain' ? 'contain' : 'cover',
      word: String(item.word ?? ''), from, length,
      why: String(item.why ?? '').slice(0, 200) });
  }
  return { placed, skipped: skipped.filter(s => !placed.some(p => p.path === s.path)) };
}

const normal = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * Where each placement goes on the film now: on its line (found by its words, so a cut that moved it carries it along),
 * starting just before its word, as long as asked (within the clip and the film), none overlapping, none at the start.
 */
export function placeOnFilm(placements, sentences, duration) {
  // Preserve timing on saved plans. Fresh plans choose actual word starts
  // and explicit durations, including intentional gaps and short inserts.
  if (placements[0]?.timing === 'word') {
    const shots = [];
    for (const p of placements) {
      const matches = (line) => line && normal(line.text) === normal(p.anchor ?? '');
      const line = matches(sentences[p.line]) ? sentences[p.line] : sentences.find(matches);
      if (!line) continue;
      const indexed = line.words[p.wordIndex];
      const word = indexed && wordKey(indexed.text) === wordKey(p.word) ? indexed :
        line.words.find(w => wordKey(w.text) === wordKey(p.word)) ?? line.words[0];
      const at = round(word.start);
      const length = round(Math.min(p.length, duration - at, p.still ? Infinity : p.duration - p.from));
      if (length > 0) shots.push({ ...p, at, length });
    }
    shots.sort((a, b) => a.at - b.at);
    const kept = [];
    for (const shot of shots) {
      const last = kept.at(-1);
      if (last?.at === shot.at) continue;
      if (last && last.at + last.length > shot.at) last.length = round(shot.at - last.at);
      kept.push(shot);
    }
    return kept;
  }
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
export function withArrangement(value, placed, accepted = []) {
  const next = structuredClone(value);
  let track = next.tracks.find((t) => t.attrs?.[ARRANGE_TRACK]);
  /* this tool's clips left exactly as they were placed go; one the person touched in any way (moved, trimmed, cropped,
     graded, its sound changed) stays, theirs, and its file is not placed a second time */
  const theirs = new Set();
  const generated = new Set();
  for (const t of next.tracks) {
    t.clips = t.clips.flatMap((clip) => {
      const mark = clip.attrs?.[ARRANGED];
      if (!mark) return [clip];
      let was = null;
      try { was = JSON.parse(mark); } catch { /* unreadable: theirs */ }
      /* the sound balance's own level and dip are not the person's touch */
      const { [ARRANGED]: _, title: _why, 'data-sound-role': _role, 'data-sound-mix': mixed, 'data-audio-gain': gain, ...rest } = clip.attrs;
      const { id: _id, attrs: _attrs, src: _src, at, time, style, ...more } = clip;
      if (mixed || (was?.muted && more.volume === 0)) delete more.volume;
      let lanes = {};
      try { lanes = gain ? JSON.parse(gain) : {}; } catch { lanes = { unreadable: true }; }
      if (Object.keys(lanes).some((lane) => lane !== 'auto-duck')) rest['data-audio-gain'] = gain;
      const same = was && Math.abs((at ?? 0) - was.at) < 0.002 && JSON.stringify(time) === JSON.stringify(was.time)
        && (!was.src || (was.src === clip.src && (!was.muted || clip.volume === 0)))
        && (style ?? '') === (was.style ?? 'object-fit: cover') && !Object.keys(more).length && !Object.keys(rest).length;
      if (same) { generated.add(clip); return [clip]; }
      theirs.add(clip.src);
      if (was?.src) theirs.add(was.src);
      const { [ARRANGED]: _gone, ...attrs } = clip.attrs;
      return [{ ...clip, attrs }];
    });
  }
  // A take can have several excerpts. If the person takes ownership of
  // one, keep its siblings in place too. That source is now excluded from
  // automatic placement, so dropping them would lose unrelated shots.
  for (const t of next.tracks) {
    t.clips = t.clips.flatMap(clip => {
      if (!generated.has(clip)) return [clip];
      if (!theirs.has(clip.src)) return [];
      const { [ARRANGED]: _gone, ...attrs } = clip.attrs;
      return [{ ...clip, attrs }];
    });
  }
  placed = placed.filter(p => !theirs.has(p.path) && !track?.clips.some(clip => {
    const at = clip.at ?? 0;
    const length = clip.time ? (clip.time[1] - clip.time[0]) / (clip.speed || 1) : Infinity;
    return p.at < at + length - .001 && at < p.at + p.length - .001;
  }));
  accepted.push(...placed);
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
      const modern = p.timing === 'word';
      const muted = modern && !p.still;
      const { w, h } = next.stage ?? {};
      const inset = p.inset && w < h && p.aspect > 1.25;
      const height = inset && Math.min((p.maxHeight ?? .32)*h, .9*w/p.aspect);
      const width = inset && Math.round(height*p.aspect);
      const style = inset ? `object-fit: contain; left: ${Math.round((w-width)/2)}px; top: ${Math.round(p.inset*h)}px; width: ${width}px; height: ${Math.round(height)}px`
        : modern && p.fit === 'contain' ? 'object-fit: contain; background-color: black' : 'object-fit: cover';
      const mark = { at: p.at, time, src: p.path, style, muted };
      track.clips.push({ src: p.path, id, at: p.at, time, style, ...(muted ? { volume: 0 } : {}),
        attrs: { [ARRANGED]: JSON.stringify(mark), ...(p.still || muted ? {} : { 'data-sound-role': 'music' }), ...(p.why ? { title: p.why } : {}) } });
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
export async function arrangeBroll(root, { signal, ask = askAgent, fresh = false, notBroll, expectedRevision, copyClips, captionLine, faceBottom, referenceShare } = {}) {
  const film = await library('film');
  const before = await film.readProjectFilm(root);
  if (!before.value) throw new HttpError(404, 'Open a film with a talking-head clip first.');
  const saved = await readSaved(root);
  const not = notBroll ?? saved?.notBroll ?? [];
  const candidates = await ownClips(root, before.value, not);
  // A copy request can only draw from footage classified as B-roll for this run.
  const clips = copyClips ? candidates.filter(c => copyClips.includes(c.path)) : candidates;
  const { words, duration, revision, context } = await filmWords(root, signal);
  const check = (rev) => {
    signal?.throwIfAborted();
    if (rev !== before.rev || (expectedRevision && rev !== expectedRevision)) {
      throw new HttpError(409, 'The timeline changed while arranging B-roll. Your newer edit is safe.');
    }
  };
  check(revision);
  const sentences = sentencesOf(words);
  const key = hash(JSON.stringify([clips.map((c) => [c.path, c.size]), sentences.map((s) => normal(s.text))]));
  let plan;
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
      const direction = copyClips && Number.isFinite(referenceShare)
        ? [context, `In the reference, roughly ${Math.round(referenceShare * 100)}% of samples show cutaways. Use this as a guide to pacing where the material fits.`].filter(Boolean).join('\n')
        : context;
      const proposal = await ask(arrangePrompt(sentences, spots, sheets, direction), (text) => parseArrangement(text, sheets, sentences.length),
        { signal, images: sheets.map((c) => c.sheet) });
      signal?.throwIfAborted();
      if (proposal.value || !copyClips) return proposal;
      return { value: localArrangement(sheets, sentences, duration, captionLine, faceBottom, referenceShare), by: 'local' };
    });
    signal?.throwIfAborted();
    if (!answer.value) throw new HttpError(503, `Couldn't arrange the B-roll: ${answer.why ?? 'no AI editor answered'}`);
    placements = answer.value.placed.map((p) => ({ ...p, anchor: sentences[p.line].text }));
    skipped = answer.value.skipped;
    by = answer.by;
    plan = { key, by, placements, skipped, ...(not.length ? { notBroll: not } : {}) };
  } else if (notBroll && JSON.stringify(notBroll) !== JSON.stringify(saved?.notBroll ?? [])) {
    plan = { ...saved, notBroll };
  }
  const still = new Set(clips.map((c) => c.path));
  const placed = placeOnFilm(placements.filter((p) => still.has(p.path)), sentences, duration);
  const accepted = [];
  const change = await film.changeProjectFilm(root, (_, latest) => {
    check(latest.rev);
    const value = withArrangement(latest.value, placed, accepted);
    return JSON.stringify(value.tracks) === JSON.stringify(latest.value.tracks) ? null : { value };
  });
  // A rejected or cancelled proposal must never become the next saved plan.
  let warning;
  if (plan) try {
    await mkdir(join(root, '.autocut'), { recursive: true });
    await writeAtomic(join(root, SAVED), JSON.stringify(plan, null, 2));
  } catch (error) {
    // A cache failure must not discard the undo step for a successful edit.
    warning = `Couldn't save this arrangement for reuse: ${error.message}`;
  }
  return { ...(warning ? { warning } : {}), placed: accepted.map(({ path, at, length, why }) => ({ path, at, length, why })), skipped, by, change };
}

// A local first pass for Copy only. Use a named word when available, otherwise
// use the supplied footage in order at phrase boundaries. Never reuse a clip.
// Keep the word index as repeated words can occur within a single sentence.
export function localArrangement(sheets, sentences, duration, captionLine, faceBottom, referenceShare) {
  const words = sentences.flatMap((s, line) => s.words.map((w, index) => ({ ...w, line, index })));
  const placed = [], skipped = [];
  // Fit a wide insert in the larger space above or below the speech
  // captions, staying below the speaker. Use a full cut if neither fits.
  const top = faceBottom ?? .56;
  const line = (captionLine ?? 90) / 100;
  const below = Math.max(top, line + .06);
  const inset = .96 - below >= line - .055 - top ? below : top;
  const maxHeight = Math.min(.32, (inset === below ? .96 : line - .055) - inset);
  const available = Math.max(0, duration - .7);
  // Sampled coverage is an estimate. Allow a readable hold per insert,
  // particularly when the test take is much shorter than its reference.
  const coverage = Number.isFinite(referenceShare) ? duration * referenceShare : available;
  const count = Math.min(sheets.length, Math.floor(available / 1.25));
  const hold = count ? Math.min(3, available / count, Math.max(1, coverage / count)) : 0;
  for (const clip of sheets) {
    const i = placed.length;
    const terms = normal(clip.path.split('/').pop().replace(/\.[^.]+$/, '')).split(' ').filter(t => t.length >= 4);
    const target = duration * (i + .6) / (count + .4);
    const starts = words.filter(w => w.start > .4 && duration - w.start >= .75 &&
      placed.every(p => Math.abs(sentences[p.line].words[p.wordIndex].start - w.start) >= 1.1));
    const score = w => Math.abs(w.start-target) - (terms.includes(normal(w.text)) ? duration : 0) -
      (!w.index || /[,;.!?]$/.test(sentences[w.line].words[w.index-1].text) ? .55 : 0);
    const word = starts.sort((a,b) => score(a)-score(b))[0];
    if (!word || i >= count || (!clip.still && clip.duration < .35)) {
      skipped.push({ path: clip.path, why: 'No free speech beat long enough for this clip.' });
      continue;
    }
    placed.push({ path: clip.path, kind: clip.kind, still: clip.still, duration: clip.duration,
      ...(Number.isFinite(clip.aspect) && clip.aspect > 1.25 && maxHeight >= .12 ? { aspect: clip.aspect, inset, maxHeight } : {}),
      line: word.line, word: word.text, wordIndex: word.index, timing: 'word', from: 0,
      length: Math.min(hold, clip.still ? Infinity : clip.duration), fit: 'contain',
      why: terms.includes(normal(word.text)) ? 'Matched a word in the clip name.' : 'Placed on a speech beat. Review the timing.' });
  }
  return { placed, skipped };
}
