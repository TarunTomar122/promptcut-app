import { readFile } from 'node:fs/promises';
import { HttpError, readable } from 'promptcut/plugin-server';
import { readTranscript } from 'promptcut/kernel/server/transcripts';
import { readVtt, vttSeconds, vttTime, writeVtt } from 'promptcut/kernel/webvtt';
import { MOTION_FPS, scanMotion } from './edit-vision.mjs';
import { hash, writeProjectAsset } from './layers.mjs';
import { round } from './planner.mjs';
import { probeVideo, readSpeech, transcribe, withScratch } from './speech.mjs';
import { OWNER, STATE, readAutoCutState } from './state.mjs';

const EDIT = 'data-pc-loading-edit';
const PART = 'data-pc-loading-part';
const overlap = (a, b) => a[0] < b[1] - .001 && b[0] < a[1] - .001;
const slotTime = (slots, at) => round(at - slots.reduce((saved, { from, to, rate }) =>
  saved + Math.max(0, Math.min(to, at) - from) * (1 - 1 / rate), 0));

export function idleWindows(samples, from, to, minimum, quiet, protectedRanges) {
  const still = [];
  let start = null;
  for (const sample of samples) {
    if (sample.fraction <= .003) start ??= sample.time - 1 / MOTION_FPS;
    else if (start !== null) { still.push([start, sample.time - 1 / MOTION_FPS]); start = null; }
  }
  if (start !== null) still.push([start, Math.min(to, samples.at(-1).time + 1 / MOTION_FPS)]);
  const candidates = still.flatMap(([a, b]) => quiet.map(([c, d]) => [Math.max(from, a, c), Math.min(to, b, d)]))
    .filter(([a, b]) => b - a >= minimum);
  for (const block of protectedRanges) {
    for (let i = candidates.length - 1; i >= 0; i--) {
      const range = candidates[i];
      if (!overlap(range, block)) continue;
      const [a, b] = range, [c, d] = block;
      candidates.splice(i, 1, ...[[a, c], [d, b]].filter(([x, y]) => y - x >= minimum));
    }
  }
  return candidates.map(([a, b]) => [round(a), round(b)]);
}

function withoutMarker(clip) {
  const { [EDIT]: _, [PART]: _part, ...attrs } = clip.attrs ?? {};
  const { attrs: _attrs, ...rest } = clip;
  return { ...rest, ...(Object.keys(attrs).length ? { attrs } : {}) };
}

function digest(film, clip) { return hash(film.clipTag(withoutMarker(clip))); }

async function captionFiles(root, value) {
  return Promise.all(value.tracks.filter((track) => track.captions).map(async (track) => {
    const { src } = track.captions;
    const text = await readFile(readable(root, src), 'utf8');
    return { track, text, vtt: readVtt(text) };
  }));
}

async function moveCaptions(root, captions, map, before = {}) {
  const paths = {};
  for (const { track, text, vtt } of captions) {
    if (!vtt.cues.some(({ start, end }) => map(start) !== start || map(end) !== end)) continue;
    if (track.locked) throw new HttpError(409, 'A locked caption track would need to move.');
    const src = track.captions.src;
    const prior = before[src];
    const live = prior && hash(text) === prior.hash && await readFile(readable(root, prior.src), 'utf8').catch(() => null);
    if (live && hash(live) === prior.originalHash) {
      track.captions.src = prior.src;
      continue;
    }
    const moved = writeVtt({ ...vtt, cues: vtt.cues.map((cue) => ({ ...cue, start: map(cue.start), end: map(cue.end),
      text: cue.text.replace(/<(\d{2,}:\d{2}(?::\d{2})?\.\d{3})>/g, (_, time) => `<${vttTime(map(vttSeconds(time)))}>`),
    })) });
    const path = await writeProjectAsset(root, `captions/loading-${hash(moved)}.vtt`, moved);
    paths[path] = { src, hash: hash(moved), originalHash: hash(text) };
    track.captions.src = path;
  }
  return paths;
}

async function bounds(root, film, clip) {
  const at = clip.at ?? 0;
  const native = clip.time?.length === 2 ? undefined : (await film.mediaFacts(readable(root, clip.src)))?.duration;
  if (!native && clip.time?.length !== 2) return [at, Infinity];
  return [at, at + film.clipSpan(clip, native, clip.id).length];
}

async function restore(root, film, value, track, clip) {
  let edit;
  try { edit = JSON.parse(clip.attrs[EDIT]); } catch { throw new HttpError(409, 'The loading edit’s state is unreadable.'); }
  const parts = track.clips.filter((part) => part.id === clip.id || part.attrs?.[PART] === clip.id);
  if (track.locked || parts.length !== edit.parts.length || parts.some((part, i) => digest(film, part) !== edit.parts[i])) {
    throw new HttpError(409, 'The sped-up pieces have changed on the timeline. Use film history to revisit the original edit.');
  }
  const inverse = edit.slots.map(({ from, to }) => ({
    start: slotTime(edit.slots, from), end: slotTime(edit.slots, to), from, to,
  }));
  const unmap = (time) => {
    const slot = inverse.findLast(({ start }) => start <= time);
    if (!slot) return time;
    if (time >= slot.end) return round(time + slot.to - slot.end);
    return round(slot.from + (time - slot.start) / (slot.end - slot.start) * (slot.to - slot.from));
  };
  const external = value.tracks.flatMap((row) => row.clips.filter((part) => !parts.includes(part)).map((part) => ({ row, part })));
  for (const { row, part } of external) {
    if ((part.at ?? 0) < inverse.at(-1).end) {
      const span = await bounds(root, film, part);
      if (inverse.some(({ start, end }) => overlap(span, [start, end]))) {
        throw new HttpError(409, 'Another edit crosses a sped-up stretch. Use film history to revisit the original edit.');
      }
    }
    const at = unmap(part.at ?? 0);
    if (at === (part.at ?? 0)) continue;
    if (row.locked) throw new HttpError(409, 'A locked track would need to move.');
    part.at = at;
  }
  const captions = await captionFiles(root, value);
  if (captions.some(({ vtt }) => vtt.cues.some((cue) => inverse.some(({ start, end }) => overlap([cue.start, cue.end], [start, end]))))) {
    throw new HttpError(409, 'A caption crosses a sped-up stretch. Use film history to revisit the original edit.');
  }
  await moveCaptions(root, captions, unmap, edit.captions);
  track.clips = track.clips.flatMap((item) => item === clip ? [edit.original] : parts.includes(item) ? [] : [item]);
  return { ...edit, unmap };
}

function quietRanges({ energy, quiet }) {
  const ranges = [...quiet];
  let start = null;
  for (let i = 0; i <= energy.length; i++) {
    if (energy[i] <= -55) start ??= i;
    else if (start !== null) { ranges.push([start / 100, i / 100]); start = null; }
  }
  const merged = [];
  for (const [from, to] of ranges.sort(([a], [b]) => a - b)) {
    const last = merged.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else merged.push([from, to]);
  }
  return merged;
}

async function speechRanges(root, clip, media, file, start, length, all, signal) {
  if (!media.audio) return { quiet: [[0, length]], words: [] };
  const transcript = await readTranscript(root, clip.src);
  const anchor = all.find((c) => c.id === (clip.attrs?.[OWNER] ?? clip.id));
  const saved = anchor ? await readAutoCutState(root, anchor) : null;
  return withScratch(async (dir) => {
    const speech = await readSpeech(file, start, length, dir, signal);
    const quiet = quietRanges(speech);
    const offset = (saved?.original.time?.[0] ?? 0) - start;
    const words = transcript ? transcript.lines.flatMap((line) => {
      const starts = (line.marks?.length ? line.marks.map((mark) => mark.startMs) : [line.startMs]);
      return starts.map((at, i) => ({ start: at / 1000 - start, end: (starts[i + 1] ?? line.endMs) / 1000 - start }));
    }) : saved?.original.src === clip.src && Array.isArray(saved?.analysis?.words)
      ? saved.analysis.words.map((w) => ({ start: w.start + offset, end: w.end + offset }))
      : quiet.some(([a, b]) => b - a >= 1) && speech.energy.some((db) => db > -52)
        ? await transcribe(speech.pcm, dir, signal, { quiet }) : [];
    return { quiet, words };
  });
}

export async function speedLoading(root, film, value, input, options, signal) {
  const candidates = value.tracks.flatMap((track) => track.clips.map((clip) => ({ track, clip })));
  const existing = candidates.find(({ clip }) => clip.attrs?.[EDIT]);
  const occupied = existing?.clip.id;
  let previous;
  try { previous = existing ? JSON.parse(existing.clip.attrs[EDIT]) : {}; }
  catch { throw new HttpError(409, 'The loading edit’s state is unreadable.'); }
  const config = options(previous);
  if (!(config.rate >= 2 && config.rate <= 12)) throw new HttpError(400, 'Choose a playback speed from 2× to 12×.');
  if (existing && input.clipId && input.clipId !== occupied && !candidates.some(({ clip }) => clip.id === input.clipId && clip.attrs?.[PART] === occupied)) {
    throw new HttpError(409, 'There is already a loading edit on another clip. Revise or remove that edit first.');
  }
  const videos = candidates.filter(({ track, clip }) => !track.hidden && !clip.disabled && film.kindOf(clip) === 'video');
  const match = existing ?? (input.clipId ? candidates.find(({ clip }) => clip.id === input.clipId) : videos.length === 1 ? videos[0] : null);
  if (config.remove && !existing) return { clips: [], removed: 0 };
  if (!match || film.kindOf(match.clip) !== 'video') throw new HttpError(400, 'Choose the video clip to speed up by clipId.');
  const prior = existing ? await restore(root, film, value, existing.track, existing.clip) : null;
  if (config.remove) return { clips: [], removed: prior.slots.length };
  const { track } = match;
  const clip = prior ? track.clips.find((item) => item.id === occupied) : match.clip;
  if (track.hidden || track.locked || clip.disabled || clip.reverse || film.clipSpeed(clip) !== 1 ||
      clip.overrides?.some((override) => override.at != null || Object.keys(override).some((key) => key !== 'fade')) ||
      film.declarations(clip.style ?? '').some(([key]) => key.startsWith('animation'))) {
    throw new HttpError(400, 'Choose a forward 1× video without timed picture effects on an unlocked, visible track.');
  }
  const file = readable(root, clip.src);
  const media = await probeVideo(file);
  const { from: source, to: out, length } = film.clipSpan(clip, media.duration, clip.id);
  const at = clip.at ?? 0, end = round(at + length);
  const focus = prior ? prior.range : {};
  const from = Math.max(at, (input.from != null && prior ? prior.unmap(input.from) : input.from) ?? focus.from ?? at);
  const to = Math.min(end, (input.to != null && prior ? prior.unmap(input.to) : input.to) ?? focus.to ?? end);
  const minimum = input.minSeconds ?? prior?.minSeconds ?? 2.5;
  const fade = film.fittedFade(film.clipFade(clip), length) ?? [0, 0];
  const external = value.tracks.flatMap((row) => row.clips.filter((part) => part !== clip).map((part) => ({ row, part })));
  const captions = await captionFiles(root, value);
  const blocked = [
    ...await Promise.all(external.filter(({ part }) => (part.at ?? 0) < to).map(({ part }) => bounds(root, film, part))),
    ...captions.flatMap(({ vtt }) => vtt.cues.map((cue) => [cue.start, cue.end])),
  ];
  let windows = [];
  if (to - from >= minimum) {
    const signalRange = await Promise.all([
      scanMotion(file, source + from - at, source + to - at, signal),
      speechRanges(root, clip, media, file, source, length, candidates.map(({ clip }) => clip), signal),
    ]);
    const [motion, { quiet, words }] = signalRange;
    windows = idleWindows(motion.samples.map((sample) => ({ ...sample, time: sample.time + at - source })),
      Math.max(from, at + fade[0]), Math.min(to, end - fade[1]), minimum, quiet.map(([a, b]) => [a + at, b + at]),
      [...blocked, ...words.map((w) => [at + w.start - .25, at + w.end + .25])]);
  }
  if (!windows.length) {
    if (prior) throw new HttpError(409, 'No quiet loading stretches matched this revision. The existing edit is still in place.');
    return { clips: [], secondsSaved: 0, note: 'No quiet, low-motion stretches were free of other clips and captions.' };
  }
  const rate = config.rate;
  const slots = windows.map(([from, to]) => ({ from, to, rate }));
  const map = (time) => slotTime(slots, time);
  for (const { row, part } of external) {
    const next = map(part.at ?? 0);
    if (next === (part.at ?? 0)) continue;
    if (row.locked) throw new HttpError(409, 'A locked track would need to move.');
    part.at = next;
  }
  const paths = await moveCaptions(root, captions, map);
  const cuts = [...new Set([at, ...windows.flat(), end])].sort((a, b) => a - b);
  const used = new Set(value.tracks.flatMap((row) => row.clips.map((part) => part.id)));
  const parts = cuts.slice(1).map((finish, i) => {
    const start = cuts[i];
    const speed = slots.some((slot) => Math.abs(slot.from - start) <= .001 && Math.abs(slot.to - finish) <= .001) ? rate : 1;
    const time = [round(source + start - at), finish === end ? out : round(source + finish - at)];
    const id = i ? film.clipIdFor(`loading-${clip.id}-${i}.mp4`, used) : clip.id;
    used.add(id);
    const overrides = film.fittedFade([i ? 0 : fade[0], finish === end ? fade[1] : 0], (finish - start) / speed);
    const part = film.trimAudioLanes(clip, { ...clip, id, time, speed, at: map(start), overrides: overrides ? [{ fade: overrides }] : undefined });
    if (i && part.attrs?.[STATE]) {
      const { [STATE]: _, ...attrs } = part.attrs;
      part.attrs = { ...attrs, [OWNER]: clip.id };
    }
    const { lanes } = film.clipAudio(part);
    if (speed === 1 || !Object.keys(lanes).length) return part;
    const retimed = Object.entries(lanes).map(([name, curve]) => [name, curve.map(([t, gain]) => [t / speed, gain])]);
    return film.withAudioLanes(part, Object.fromEntries(retimed));
  });
  const state = { original: clip, slots, rate, range: { from, to }, minSeconds: minimum, captions: paths, parts: parts.map((part) => digest(film, part)) };
  const marked = parts.map((part, i) => ({ ...part, attrs: { ...part.attrs, ...(i ? { [PART]: clip.id } : { [EDIT]: JSON.stringify(state) }) } }));
  track.clips = track.clips.flatMap((item) => item === clip ? marked : [item]);
  return { clips: marked.filter((part) => part.speed === rate).map((part) => part.id), rate, secondsSaved: round(end - map(end)),
    ranges: slots.map(({ from, to }) => ({ from: map(from), to: map(to), rate })) };
}
