import { readFile } from 'node:fs/promises';
import { HttpError, readable } from 'promptcut/plugin-server';
import { readTranscript } from 'promptcut/kernel/server/transcripts';
import { readVtt, vttSeconds, vttTime, writeVtt } from 'promptcut/kernel/webvtt';
import { MOTION_FPS, scanMotion } from './edit-vision.mjs';
import { hash, writeProjectAsset } from './layers.mjs';
import { measureSpeech, round } from './planner.mjs';
import { probeVideo, readSpeech, transcribe, withScratch } from './speech.mjs';
import { OWNER, STATE, readAutoCutState } from './state.mjs';
import { carryFraming, framing, framingModes, withoutFraming } from './framing.mjs';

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

function digest(film, clip, legacy = false) {
  clip = withoutMarker(clip);
  if (!legacy) {
    clip = film.withoutMixGain(withoutFraming(film, clip));
    const attrs = { ...clip.attrs };
    for (const key of Object.keys(attrs)) if (key === STATE || key.startsWith('data-voice-')) delete attrs[key];
    clip = { ...clip, attrs };
  }
  return hash(film.clipTag(clip));
}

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

function loadingState(film, value, validate) {
  const rows = value?.tracks ?? [];
  const markerTrack = rows.find((track) => track.clips.some((clip) => clip.attrs?.[EDIT]));
  if (!markerTrack) return null;
  const marker = markerTrack.clips.find((clip) => clip.attrs?.[EDIT]);
  let edit;
  try { edit = JSON.parse(marker.attrs[EDIT]); } catch { throw new HttpError(409, 'The loading edit’s state is unreadable.'); }
  const legacy = !edit.groups;
  const groups = edit.groups ?? [{
    original: edit.original, ids: markerTrack.clips.filter((clip) => clip.id === marker.id || clip.attrs?.[PART] === marker.id).map((clip) => clip.id), digests: edit.parts,
  }];
  const byId = new Map(rows.flatMap((row) => row.clips.map((clip) => [clip.id, { row, clip }])));
  const groupsInFilm = groups.map((group) => {
    const anchor = byId.get(group.original.id);
    if (!anchor || (validate && (group.ids.length !== group.digests.length || group.ids.some((id, i) => {
      const found = byId.get(id);
      return found?.row !== anchor.row || digest(film, found.clip, legacy) !== group.digests[i];
    })))) throw new HttpError(409, 'The sped-up pieces have changed on the timeline. Use film history to revisit the original edit.');
    return { ...group, ...anchor };
  });
  const allIds = new Set(groups.flatMap(({ ids }) => ids));
  const inverse = edit.slots.map(({ from, to }) => ({ start: slotTime(edit.slots, from), end: slotTime(edit.slots, to), from, to }));
  const unmap = (time) => {
    const slot = inverse.findLast(({ start }) => start <= time);
    if (!slot) return time;
    if (time >= slot.end) return round(time + slot.to - slot.end);
    return round(slot.from + (time - slot.start) / (slot.end - slot.start) * (slot.to - slot.from));
  };
  const original = edit.original ?? groups[0].original;
  const sourceStart = original.time?.[0] ?? 0;
  const sourceSlots = edit.sourceSlots ?? edit.slots.map(({ from, to }) => [round(sourceStart + from - (original.at ?? 0)), round(sourceStart + to - (original.at ?? 0))]);
  return { ...edit, original, marker, groups: groupsInFilm, allIds, inverse, unmap, sourceSlots };
}

function projectTiming(value, loading) {
  const restored = new Map(loading.groups.map(({ original, clip }) => {
    const state = clip.attrs?.[STATE];
    return [clip.id, state ? { ...original, attrs: { ...original.attrs, [STATE]: state } } : original];
  }));
  for (const track of value.tracks) track.clips = track.clips.flatMap((clip) => {
    if (restored.has(clip.id)) return [restored.get(clip.id)];
    if (loading.allIds.has(clip.id)) return [];
    const at = loading.unmap(clip.at ?? 0);
    return [at === (clip.at ?? 0) ? clip : { ...clip, at }];
  });
}

/** Recover the underlying cut for a fingerprint without touching its published captions. */
const belongsTo = (loading, owner) => loading?.groups.some(({ original }) => original.id === owner || original.attrs?.[OWNER] === owner);
const hasLoading = (value) => value?.tracks.some((track) => track.clips.some((clip) => clip.attrs?.[EDIT]));

export function loadingBase(film, value, owner) {
  if (!hasLoading(value)) return value;
  const base = structuredClone(value);
  let loading = loadingState(film, base, false);
  if (belongsTo(loading, owner)) loading = loadingState(film, base, true);
  projectTiming(base, loading);
  for (const track of base.tracks) {
    const prior = track.captions && loading.captions?.[track.captions.src];
    if (prior) track.captions.src = prior.src;
  }
  return base;
}

async function restore(root, film, value, validate = true) {
  const loading = loadingState(film, value, validate);
  if (loading.groups.some(({ row }) => row.locked)) throw new HttpError(409, 'A locked track would need to move.');
  for (const track of value.tracks) for (const clip of track.clips) {
    if (loading.allIds.has(clip.id)) continue;
    if ((clip.at ?? 0) < loading.inverse.at(-1).end) {
      const span = await bounds(root, film, clip);
      if (loading.inverse.some(({ start, end }) => overlap(span, [start, end]))) {
        throw new HttpError(409, 'Another edit crosses a sped-up stretch. Use film history to revisit the original edit.');
      }
    }
    if (track.locked && loading.unmap(clip.at ?? 0) !== (clip.at ?? 0)) throw new HttpError(409, 'A locked track would need to move.');
  }
  const captions = await captionFiles(root, value);
  if (captions.some(({ vtt }) => vtt.cues.some((cue) => loading.inverse.some(({ start, end }) => overlap([cue.start, cue.end], [start, end]))))) {
    throw new HttpError(409, 'A caption crosses a sped-up stretch. Use film history to revisit the original edit.');
  }
  await moveCaptions(root, captions, loading.unmap, loading.captions);
  projectTiming(value, loading);
  return loading;
}

export async function loadingForRecut(root, film, value, owner, force) {
  if (!hasLoading(value)) return null;
  const copy = structuredClone(value);
  const loading = loadingState(film, copy, false);
  if (!belongsTo(loading, owner)) return null;
  return { value: copy, edit: await restore(root, film, copy, !force) };
}

/** Restyling applies the same change to every split part and its unsplit source clip. */
export function restyleLoading(film, value, styleClip) {
  const loading = loadingState(film, value, false);
  if (!loading) return;
  const clips = new Map(value.tracks.flatMap((track) => track.clips.map((clip) => [clip.id, clip])));
  const previous = JSON.parse(clips.get(loading.marker.id).attrs[EDIT]);
  const groups = loading.groups.map(({ original, ids }) => ({
    original: styleClip(original), ids, digests: ids.map((id) => digest(film, clips.get(id))),
  }));
  if (groups.every((group, i) => JSON.stringify(group.original) === JSON.stringify(loading.groups[i].original))) return;
  delete previous.parts;
  delete previous.original;
  clips.get(loading.marker.id).attrs[EDIT] = JSON.stringify({ ...previous, groups });
}

export function loadingAudio(pcm) {
  // Normalize from a high percentile of non-silent frame peaks so a long silent wait cannot hide quiet speech.
  const peaks = [];
  for (let start = 0; start < pcm.length; start += 160) {
    let peak = 0;
    for (let i = start; i < Math.min(start + 160, pcm.length); i++) peak = Math.max(peak, Math.abs(pcm[i]));
    if (peak > 1) peaks.push(peak);
  }
  peaks.sort((a, b) => a - b);
  const gain = Math.max(1, 12000 / (peaks[Math.floor(peaks.length * .95)] || 12000));
  const normalized = gain > 1 ? Int16Array.from(pcm, (sample) => Math.max(-32768, Math.min(32767, Math.round(sample * gain)))) : pcm;
  return { pcm: normalized, hasSignal: peaks.length > 0, quiet: quietRanges(measureSpeech(normalized)) };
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
  const transcript = await readTranscript(root, clip.src);
  const anchor = all.find((c) => c.id === (clip.attrs?.[OWNER] ?? clip.id));
  const saved = anchor ? await readAutoCutState(root, anchor) : null;
  return withScratch(async (dir) => {
    const speech = media.audio ? loadingAudio((await readSpeech(file, start, length, dir, signal)).pcm) : null;
    const quiet = speech?.quiet ?? [[0, length]];
    const offset = (saved?.original.time?.[0] ?? 0) - start;
    const transcriptWords = transcript?.lines.flatMap((line) => {
      const starts = (line.marks?.length ? line.marks.map((mark) => mark.startMs) : [line.startMs]);
      return starts.map((at, i) => ({ start: at / 1000 - start, end: (starts[i + 1] ?? line.endMs) / 1000 - start }));
    }) ?? [];
    const cached = saved?.original.src === clip.src && Array.isArray(saved?.analysis?.words)
      ? saved.analysis.words.map((w) => ({ start: w.start + offset, end: w.end + offset }))
      : null;
    const words = [...transcriptWords, ...(cached ?? [])];
    if (!words.length && speech?.hasSignal && quiet.some(([a, b]) => b - a >= 1)) {
      words.push(...await transcribe(speech.pcm, dir, signal, { quiet }));
    }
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
  if (existing && !config.remove && previous.groups && previous.sourceRange && config.rate === previous.rate &&
      (input.minSeconds == null || input.minSeconds === previous.minSeconds) &&
      ['from', 'to'].every((key) => input[key] == null || input[key] === previous.request?.[key])) {
    const loading = loadingState(film, value, true);
    const clips = candidates.filter(({ clip }) => loading.allIds.has(clip.id) &&
      film.kindOf(clip) === 'video' && film.clipSpeed(clip) === config.rate).map(({ clip }) => clip.id);
    return loadingReport(loading.slots, config.rate, clips);
  }
  const videos = candidates.filter(({ track, clip }) => !track.hidden && !clip.disabled && film.kindOf(clip) === 'video');
  const match = existing ?? (input.clipId ? candidates.find(({ clip }) => clip.id === input.clipId) : videos.length === 1 ? videos[0] : null);
  if (config.remove && !existing) return { clips: [], removed: 0 };
  if (!match || film.kindOf(match.clip) !== 'video') throw new HttpError(400, 'Choose the video clip to speed up by clipId.');
  const priorValue = existing ? structuredClone(value) : null;
  const prior = existing ? await restore(root, film, value) : null;
  const preserveFraming = (report) => {
    if (!prior) return report;
    const bases = new Set(prior.groups.map(({ original }) => original.id));
    const before = priorValue.tracks.flatMap((track) => track.clips)
      .filter((clip) => prior.allIds.has(clip.id) && framingModes.some((mode) => framing(clip, mode)));
    const after = value.tracks.flatMap((track) => track.clips)
      .filter((clip) => film.kindOf(clip) === 'video' && (bases.has(clip.id) || clip.attrs?.[PART] === prior.marker.id));
    carryFraming(film, priorValue, value, before, after);
    return report;
  };
  if (config.remove) return preserveFraming({ clips: [], removed: prior.slots.length });
  if (prior?.groups.length > 1) {
    if (['from', 'to', 'minSeconds'].some((key) => input[key] != null && input[key] !== (prior.request?.[key] ?? prior[key]))) {
      throw new HttpError(409, 'This loading edit spans a new cut. Remove it before choosing a new range.');
    }
    const owner = prior.original.attrs?.[OWNER] ?? prior.original.id;
    const native = await probeVideo(readable(root, prior.original.src));
    return preserveFraming(await carryLoading(root, film, value, owner, { ...prior, rate: config.rate }, native.duration));
  }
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
  const request = {};
  const bound = (key, fallback) => {
    const asked = input[key];
    const previousRequest = prior?.request?.[key] ?? prior?.range?.[key];
    if (asked != null || previousRequest != null) request[key] = asked ?? previousRequest;
    if (prior && (asked == null || asked === previousRequest)) {
      return prior.sourceRange?.[key] ?? source + (prior.range?.[key] ?? fallback) - at;
    }
    return source + (asked == null ? fallback : prior ? prior.unmap(asked) : asked) - at;
  };
  const sourceRange = { from: round(Math.max(source, bound('from', at))), to: round(Math.min(out, bound('to', end))) };
  const from = round(at + sourceRange.from - source), to = round(at + sourceRange.to - source);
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
  return preserveFraming(await applyLoading(root, film, value, [{ clip, track, source, out }], slots, {
    rate, sourceRange, request, minSeconds: minimum,
    sourceSlots: slots.map(({ from, to }) => [round(source + from - at), round(source + to - at)]),
  }, captions));
}

export async function carryLoading(root, film, value, owner, edit, duration) {
  const targets = [];
  const slots = [];
  for (const track of value.tracks) for (const clip of track.clips) {
    const isVideo = film.kindOf(clip) === 'video';
    if (clip.src !== edit.original.src || !(clip.id === owner || clip.attrs?.[OWNER] === owner || track.attrs?.[OWNER] === owner)
      || (!isVideo && !clip.sound)) continue;
    const { from: source, to: out } = film.clipSpan(clip, duration, clip.id);
    const at = clip.at ?? 0;
    const matches = edit.sourceSlots.filter((slot) => overlap(slot, [source, out]));
    if (!matches.length) continue;
    targets.push({ clip, track, source, out });
    if (isVideo) for (const [a, b] of matches) slots.push({
      from: round(at + Math.max(a, source) - source), to: round(at + Math.min(b, out) - source), rate: edit.rate,
    });
  }
  if (!slots.length) return { clips: [], secondsSaved: 0 };
  const chosen = new Set(targets.map(({ clip }) => clip));
  const captionTracks = await captionFiles(root, value);
  const last = Math.max(...slots.map(({ to }) => to));
  const external = value.tracks.flatMap((track) => track.clips.filter((clip) => !chosen.has(clip) && (clip.at ?? 0) < last));
  const blocked = [...await Promise.all(external.map((clip) => bounds(root, film, clip))),
    ...captionTracks.flatMap(({ vtt }) => vtt.cues.map(({ start, end }) => [start, end]))];
  const clear = slots.filter(({ from, to }) => !blocked.some((span) => overlap(span, [from, to]))).sort((a, b) => a.from - b.from);
  if (!clear.length) return { clips: [], secondsSaved: 0 };
  const affected = targets.filter(({ clip, source, out }) => clear.some(({ from, to }) =>
    overlap([from, to], [clip.at ?? 0, (clip.at ?? 0) + out - source])));
  return applyLoading(root, film, value, affected, clear, {
    rate: edit.rate, sourceRange: edit.sourceRange, sourceSlots: edit.sourceSlots, request: edit.request, minSeconds: edit.minSeconds,
  }, captionTracks, owner);
}

async function applyLoading(root, film, value, targets, slots, settings, captions, cutOwner) {
  const map = (time) => slotTime(slots, time);
  const chosen = new Set(targets.map(({ clip }) => clip));
  for (const row of value.tracks) for (const part of row.clips) {
    if (chosen.has(part)) continue;
    const next = map(part.at ?? 0);
    if (next === (part.at ?? 0)) continue;
    if (row.locked) throw new HttpError(409, 'A locked track would need to move.');
    part.at = next;
  }
  const paths = await moveCaptions(root, captions, map);
  const used = new Set(value.tracks.flatMap((row) => row.clips.map((part) => part.id)));
  const groups = [];
  const marker = targets.find(({ clip }) => film.kindOf(clip) === 'video').clip.id;
  let first;
  const clips = [];
  for (const { clip, track, source, out } of targets) {
    const at = clip.at ?? 0, end = round(at + out - source);
    const fade = film.fittedFade(film.clipFade(clip), end - at) ?? [0, 0];
    const windows = slots.filter(({ from, to }) => overlap([from, to], [at, end]))
      .map(({ from, to }) => [Math.max(at, from), Math.min(end, to)]);
    const cuts = [...new Set([at, ...windows.flat(), end])].sort((a, b) => a - b);
    const parts = cuts.slice(1).map((finish, i) => {
      const start = cuts[i];
      const speed = windows.some(([a, b]) => a === start && b === finish) ? settings.rate : 1;
      const time = [round(source + start - at), finish === end ? out : round(source + finish - at)];
      const id = i ? film.clipIdFor(`loading-${clip.id}-${i}.mp4`, used) : clip.id;
      used.add(id);
      const overrides = film.fittedFade([i ? 0 : fade[0], finish === end ? fade[1] : 0], (finish - start) / speed);
      let part = film.trimAudioLanes(clip, { ...clip, id, time, speed, at: map(start), overrides: overrides ? [{ fade: overrides }] : undefined });
      if (i && (part.attrs?.[STATE] || clip.id === cutOwner)) {
        const { [STATE]: _, ...attrs } = part.attrs ?? {};
        part.attrs = { ...attrs, [OWNER]: clip.id };
      }
      const { lanes } = film.clipAudio(part);
      if (speed !== 1 && Object.keys(lanes).length) {
        const retimed = Object.entries(lanes).map(([name, curve]) => [name, curve.map(([t, gain]) => [t / speed, gain])]);
        part = film.withAudioLanes(part, Object.fromEntries(retimed));
      }
      if (id === marker) first = part;
      else part.attrs = { ...part.attrs, [PART]: marker };
      if (speed !== 1 && film.kindOf(clip) === 'video') clips.push(id);
      return part;
    });
    // The Auto Cut pointer can change without changing the loading edit; the live anchor supplies it on restore.
    const { attrs, ...original } = withoutMarker(clip);
    if (attrs) delete attrs[STATE];
    groups.push({ original: Object.keys(attrs ?? {}).length ? { ...original, attrs } : original,
      ids: parts.map(({ id }) => id), digests: parts.map((part) => digest(film, part)) });
    track.clips = track.clips.flatMap((item) => item === clip ? parts : [item]);
  }
  const { [STATE]: pointer, ...attrs } = first.attrs ?? {};
  first.attrs = { ...attrs, [EDIT]: JSON.stringify({ ...settings, slots, captions: paths, groups }), ...(pointer ? { [STATE]: pointer } : {}) };
  return loadingReport(slots, settings.rate, clips);
}

function loadingReport(slots, rate, clips) {
  return { clips, rate, secondsSaved: round(slots.reduce((sum, { from, to, rate }) => sum + (to - from) * (1 - 1 / rate), 0)),
    ranges: slots.map(({ from, to, rate }) => ({ from: slotTime(slots, from), to: slotTime(slots, to), rate })) };
}
