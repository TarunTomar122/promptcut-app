import { HttpError, library, readable } from 'promptcut/plugin-server';
import { pictureSpans } from './broll-words.mjs';
import { hash } from './layers.mjs';
import { faceTracks, scanMotion } from './edit-vision.mjs';
import { mediaFacts } from './reel/media.mjs';
import { OWNER, STATE } from './state.mjs';
import { speedLoading } from './speed-loading.mjs';
import { clearFraming, framing, ownedFraming } from './framing.mjs';

const clamp = (n, low, high) => Math.max(low, Math.min(high, n));
const fixed = (n) => Number(n.toFixed(4));
const animation = ({ name, duration }) => `${name} ${duration}s ease-in-out both`;
const conflicts = /^(?:transform(?:-origin)?|translate|rotate|scale|animation(?:-.*)?|object-position|left|top|width|height)$/;

function compatible(film, { clip, track }) {
  const style = film.declarations(clip.style ?? '');
  const fit = style.findLast(([key]) => key === 'object-fit')?.[1];
  return !track.locked && !clip.box && !clip.reverse && (!fit || ['cover', 'contain', 'fill'].includes(fit))
    && !style.some(([key]) => conflicts.test(key)) && !clip.overrides?.some(({ style }) => style &&
      Object.keys(style).some((key) => conflicts.test(key.replace(/[A-Z]/g, (letter) => '-' + letter.toLowerCase()))));
}

function pose(film, stage, { clip, facts }, focus, scale) {
  if (scale === 1) return 'translate: 0px 0px; scale: 1';
  const style = Object.fromEntries(film.declarations(clip.style ?? ''));
  const fit = style['object-fit'] === 'cover' ? Math.max : Math.min;
  const ratio = fit(stage.w / facts.w, stage.h / facts.h);
  const w = style['object-fit'] === 'fill' ? stage.w : facts.w * ratio;
  const h = style['object-fit'] === 'fill' ? stage.h : facts.h * ratio;
  const x = style['--pc-flip-x'] === '-1' ? 1 - focus.x : focus.x;
  const shift = (p, size, frame) => {
    const limit = (scale - 1) * Math.min(size, frame) / 2;
    return fixed(clamp((.5 - p) * size * scale, -limit, limit));
  };
  return `translate: ${shift(x, w, stage.w)}px ${shift(focus.y, h, stage.h)}px; scale: ${scale}`;
}

function install(film, value, span, mode, config, poses) {
  const duration = fixed(span.end - span.at);
  const name = `pc-${mode}-${hash(span.clip.id)}`;
  const edit = { name, duration, ...config };
  const keyframes = new Map(poses.map(([t, focus, scale]) => [
    fixed(clamp(t / duration, 0, 1) * 100), pose(film, value.stage, span, focus, scale),
  ]));
  (value.keyframes ??= {})[name] = [...keyframes].sort(([a], [b]) => a - b).map(([at, style]) => `${at}% { ${style}; }`).join(' ');
  const style = [span.clip.style, `animation: ${animation(edit)}`].filter(Boolean).join('; ');
  return { ...span.clip, style, attrs: { ...span.clip.attrs, [ownedFraming(mode)]: JSON.stringify(edit) } };
}

// A local change that lasts several samples is useful even when there is no cursor metadata.
export function zoomWindows(samples, from, to) {
  const windows = [];
  for (const { time, focus } of samples) {
    if (!focus || time < from || time > to) continue;
    const last = windows.at(-1);
    if (last && time - last.last <= .75 && Math.hypot(focus.x - last.x, focus.y - last.y) <= .22) {
      last.last = time;
      last.x += (focus.x - last.x) / ++last.count;
      last.y += (focus.y - last.y) / last.count;
    } else windows.push({ first: time, last: time, count: 1, ...focus });
  }
  const usable = windows.filter((w) => w.count >= 2);
  return usable.flatMap((focus, i) => {
    const left = i ? (usable[i - 1].last + focus.first) / 2 : from;
    const right = i + 1 < usable.length ? (focus.last + usable[i + 1].first) / 2 : to;
    const start = Math.max(left, focus.first - .45), end = Math.min(right, focus.last + .7);
    if (end - start < .65) return [];
    const ramp = Math.min(.38, (end - start) / 3);
    return [{ start, in: start + ramp, out: end - ramp, end, focus }];
  });
}

const hasJump = (a, b) => a.track === b.track && a.clip.src === b.clip.src && Math.abs(a.end - b.at) <= .005
  && Math.abs(b.trim - (a.trim + a.length)) > .02;

/** Hold through an occasional missed sample, then ease to the unzoomed frame. */
export function punchPoses(samples, from, to, speed, scale) {
  const out = [];
  const local = (time) => (time - from) / speed;
  const ramp = .4 * speed;
  const hold = .6;
  for (const [i, face] of samples.entries()) {
    const before = samples[i - 1];
    if (!before && face.time - from <= .25) out.push([0, face, scale]);
    else if (!before || face.time - before.time > hold + ramp) {
      const resume = before ? before.time + hold + ramp : from;
      out.push([local(Math.max(resume, face.time - ramp)), null, 1]);
    }
    out.push([local(face.time), face, scale]);
    const next = samples[i + 1];
    const end = next?.time ?? to;
    if (end - face.time > hold + ramp) {
      out.push([local(face.time + hold), face, scale], [local(face.time + hold + ramp), null, 1]);
    } else if (!next) out.push([local(to), face, scale]);
  }
  if (out[0]?.[0] > 0) out.unshift([0, null, 1]);
  if (out.at(-1)?.[0] < local(to)) out.push([local(to), null, 1]);
  return out;
}

async function punch(film, value, spans, config, root, signal) {
  const groups = [];
  for (const span of spans.sort((a, b) => a.at - b.at)) {
    const group = groups.findLast((g) => hasJump(g.at(-1), span));
    if (group) group.push(span);
    else groups.push([span]);
  }
  const targets = groups.flatMap((group) => {
    const eligible = group.filter((span, i) => i && (i - 1) % config.every === 0 && compatible(film, span));
    return eligible.length ? [eligible] : [];
  });
  const tracks = await faceTracks(film, targets.map((group) => ({
    file: readable(root, group[0].clip.src), from: group[0].trim,
    to: Math.max(...group.map(({ trim, length }) => trim + length)),
  })), signal);
  const replacements = new Map();
  for (const [i, group] of targets.entries()) {
    for (const [j, span] of group.entries()) {
      const last = span.trim + span.length;
      const samples = tracks[i].filter(({ time }) => time >= span.trim && time < last);
      const nearest = tracks[i].reduce((best, item) => Math.abs(item.time - span.trim) < Math.abs((best?.time ?? Infinity) - span.trim) ? item : best, null);
      if (!samples.length && nearest && Math.abs(nearest.time - span.trim) <= .3) samples.push({ ...nearest, time: span.trim });
      if (!samples.length) continue;
      // If every cut punches, alternate strong and subtle framing so each boundary still reads as a change.
      const scale = config.every === 1 && j % 2 ? fixed(1 + (config.scale - 1) / 2) : config.scale;
      const poses = punchPoses(samples, span.trim, last, span.speed, scale);
      replacements.set(span.clip.id, install(film, value, span, 'punch-in', config, poses));
    }
  }
  return replacements;
}

async function screenZoom(film, value, spans, config, root, input, signal) {
  const replacements = new Map();
  const previous = new Map();
  for (const span of spans) {
    if (!compatible(film, span) || !span.facts.w || span.facts.w / span.facts.h < 1.1 && !input.clipId) continue;
    const from = Math.max(span.trim, span.trim + ((config.from ?? span.at) - span.at) * span.speed);
    const to = Math.min(span.trim + span.length, span.trim + ((config.to ?? span.end) - span.at) * span.speed);
    if (to - from < .65) continue;
    const file = readable(root, span.clip.src);
    const key = JSON.stringify([file, from, to]);
    if (!previous.has(key)) {
      const motion = await scanMotion(file, from, to, signal);
      const namedScreen = /(?:^|[\s_/-])(?:screens?(?:[\s_-]?(?:record|capture))?|screencast)/i.test(span.clip.src);
      const windows = input.clipId || motion.interfaceLike || namedScreen ? zoomWindows(motion.samples, from, to) : [];
      if (windows.length && !input.clipId) {
        const times = [.08, .29, .5, .71, .92].map((part) => from + (to - from) * part);
        const [faces] = await faceTracks(film, [{ file, times }], signal);
        if (faces.length >= 2) windows.length = 0;
      }
      previous.set(key, windows);
    }
    const windows = previous.get(key);
    if (!windows.length) continue;
    const poses = [[0, null, 1], ...windows.flatMap((w) => [
      [w.start, w.focus, 1], [w.in, w.focus, config.scale], [w.out, w.focus, config.scale], [w.end, w.focus, 1],
    ].map(([t, focus, z]) => [(t - span.trim) / span.speed, focus, z])), [span.end - span.at, null, 1]];
    replacements.set(span.clip.id, install(film, value, span, 'screen-zoom', config, poses));
  }
  return replacements;
}

export function editOptions(mode, input, last = {}) {
  const note = input.note ?? '';
  const mentioned = /\b(\d+(?:\.\d+)?)\s*[%×]/.exec(note) ?? /\b(\d+(?:\.\d+)?)\s*x\b/i.exec(note);
  const lower = /\b(?:less|smaller|subtler|back off|dial (?:it )?back)\b/i.test(note);
  const removal = /\b(?:remove|undo|turn off|disable|get rid of)\b|^\s*no (?:zoom|punch)[.!]?\s*$|\b(?:normal|original) speed\b/i.test(note);
  const remove = input.remove ?? removal;
  const baseline = mode === 'punch-in' ? 1.18 : 1.5;
  const amount = mentioned ? Number(mentioned[1]) / (mentioned[0].includes('%') ? 100 : 1) : null;
  if (mode === 'speed-loading') return { remove, rate: input.rate ?? amount ?? (lower ? Math.max(2, (last.rate ?? 6) - 2) : last.rate ?? 6) };
  const every = input.every ?? (/\bevery (?:jump )?cut\b/i.test(note) ? 1 : /\b(?:fewer|only some|every third)\b/i.test(note) ? 3 : last.every ?? 2);
  return { remove, scale: input.scale ?? amount ?? (lower ? Math.max(1.05, fixed((last.scale ?? baseline) - (mode === 'punch-in' ? .06 : .15))) : last.scale ?? baseline), every,
    ...(mode === 'screen-zoom' ? { from: input.from ?? last.from, to: input.to ?? last.to } : {}) };
}

export async function editTimeline(root, mode, input, { progress = () => {}, signal = AbortSignal.timeout(180_000) } = {}) {
  if (input.from != null && input.to != null && input.from >= input.to) throw new HttpError(400, 'The end must be after the start.');
  const film = await library('film');
  const current = await film.readProjectFilm(root);
  if (!current.value) throw new HttpError(409, 'Open a readable film first.');
  if (!current.value.tracks.some((track) => track.clips.length)) throw new HttpError(400, 'Put the video on the timeline first.');
  progress({ step: mode, status: 'running' });
  const value = structuredClone(current.value);
  let result;
  if (mode === 'speed-loading') {
    result = await speedLoading(root, film, value, input, (last) => editOptions(mode, input, last), signal);
  } else {
    const all = value.tracks.flatMap((track) => track.clips);
    const selected = all.find((clip) => clip.id === input.clipId);
    if (input.clipId && !selected) throw new HttpError(400, 'The requested clip does not exist.');
    const anchor = selected?.attrs?.[OWNER] ?? selected?.id;
    const isAutoAnchor = anchor && all.some((clip) => clip.id === anchor && clip.attrs?.[STATE]);
    const hasAutoCut = !anchor && all.some((clip) => clip.attrs?.[STATE]);
    const scope = (clip) => film.kindOf(clip) === 'video' && (mode === 'punch-in'
      ? anchor ? clip.id === anchor || clip.attrs?.[OWNER] === anchor || (!isAutoAnchor && clip.src === selected?.src)
        : !hasAutoCut || clip.attrs?.[STATE] || clip.attrs?.[OWNER]
      : !selected || clip.id === selected.id);
    const last = all.find((clip) => scope(clip) && framing(clip, mode));
    const config = editOptions(mode, input, last ? framing(last, mode) : undefined);
    if (!config.remove && mode === 'screen-zoom' && /no zoom (?:in|on|for) the (?:first|opening|intro)/i.test(input.note ?? '') && input.from == null) {
      throw new HttpError(400, 'Supply the timeline time where zooming should begin as from.');
    }
    if (config.from != null && config.to != null && config.from >= config.to) throw new HttpError(400, 'The end must be after the start.');
    if (!(config.scale > 1 && config.scale <= (mode === 'punch-in' ? 1.5 : 2.5))) throw new HttpError(400, 'Choose a zoom scale within the tool’s range.');
    const names = new Set();
    for (const track of value.tracks) if (!track.locked) {
      track.clips = track.clips.map((clip) => scope(clip) ? clearFraming(film, clip, mode, names) : clip);
    }
    const filtered = { tracks: value.tracks.map((track) => ({ ...track, clips: track.clips.filter(scope) })) };
    const spans = config.remove ? [] : await pictureSpans(root, film, filtered, { factsOf: (file) => mediaFacts(file, signal) });
    const next = config.remove ? new Map() : mode === 'punch-in'
      ? await punch(film, value, spans, config, root, signal)
      : await screenZoom(film, value, spans, config, root, input, signal);
    const liveNames = new Set();
    for (const track of value.tracks) track.clips = track.clips.map((clip) => {
      const updated = next.get(clip.id) ?? clip;
      for (const name of names) if (updated.style?.includes(name) && !next.has(clip.id)) liveNames.add(name);
      return updated;
    });
    if (names.size) {
      value.keyframes ??= {};
      for (const name of names) if (!liveNames.has(name) && ![...next.values()].some((clip) => framing(clip, mode)?.name === name)) delete value.keyframes[name];
    }
    result = { clips: [...next.keys()], removed: config.remove ? names.size : 0, scale: config.scale,
      ...(!config.remove && !next.size ? { note: 'No suitable framing was found. Existing manual framing and locked tracks are skipped.' } : {}) };
  }
  signal.throwIfAborted();
  const html = film.filmHtml(value, current.text);
  const checked = film.readFilmFile(html);
  if (!checked.value || checked.problems.length) throw new HttpError(409, checked.problems.join('\n') || 'This edit did not make a readable film.');
  const change = await film.changeProjectFilm(root, (_, latest) => {
    if (latest.rev !== current.rev) throw new HttpError(409, 'The film changed during analysis. Run this again on the current edit.');
    return html === latest.text ? null : { value };
  });
  progress({ step: mode, status: 'done' });
  return { revision: change?.rev ?? current.rev, ...result };
}
