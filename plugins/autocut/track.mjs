import { readFile } from 'node:fs/promises';
import { HttpError, library, readable } from 'promptcut/plugin-server';
import { chainOf, withChain } from 'promptcut/color';
import { withLookFile } from './looks.mjs';
import { LOOKS } from './recipes.mjs';
import { takeOf } from './edit.mjs';
import { readLook, lookStyle, hash, writeProjectAsset, restyleVtt } from './layers.mjs';
import { soundSetting, withSoundSetting, mixSound } from './sound.mjs';
import { changeCuts, makeCaptions } from './track-speech.mjs';

const owner = 'auto-main';
const check = (ok, message) => { if (!ok) throw new HttpError(409, message); };
const settings = (track, key) => {
  try { return JSON.parse(track.attrs?.['data-auto-' + key] ?? 'null'); } catch { return null; }
};
function set(track, key, value) {
  track.attrs = { ...track.attrs, ['data-auto-' + key]: JSON.stringify(value) };
}
function reflected(film, clip, value) {
  const css = Object.fromEntries(film.declarations(clip.style ?? ''));
  const names = (css.animation ?? css['animation-name'] ?? '').split(/[\s,]+/);
  const base = Object.entries(value.keyframes ?? {}).some(([name, body]) => {
    if (!names.includes(name)) return false;
    const frames = [...body.matchAll(/\{([^{}]*)\}/g)];
    return frames.length >= 2 && frames.every(([, frame]) => {
      const f = Object.fromEntries(film.declarations(frame));
      return /^-1(?:\.0+)?\s+1(?:\.0+)?$/.test(f.scale) || f.transform === 'scaleX(-1)';
    });
  });
  return base !== (css['--pc-flip-x'] === '-1');
}

function target(film, value) {
  const track = value?.tracks.findLast(t => !t.captions && !t.attrs?.['data-promptcut-arrange-track']
    && t.clips.some(c => film.kindOf(c) === 'video'));
  const clips = track?.clips.filter(c => film.kindOf(c) === 'video' && !c.attrs?.['data-promptcut-broll-owner']
    && !c.attrs?.['data-promptcut-arranged']) ?? [];
  if (!clips.length) return null;
  return { track, clips, captions: value.tracks.filter(t => t.captions?.kind === 'captions') };
}

export function trackSettings(film, current) {
  const { value } = current;
  const main = target(film, value);
  if (!main) return null;
  const { clips, track, captions } = main;
  const path = clips.map(c => chainOf(c.style).at(-1)).find(Boolean);
  const match = /\/bundled-([a-z0-9-]+)-(\d+)-[a-f0-9]+\.cube$/.exec(path ?? '');
  const look = settings(track, 'look');
  const sound = soundSetting(current, { on: clips.some(c => !!c.attrs?.['data-sound-mix']), music: 'medium' });
  const cuts = settings(track, 'cuts');
  return { title: track.attrs?.title ?? 'Main video', revision: current.rev, first: clips[0].id, modules: {
    mirror: { on: clips.every(c => reflected(film, c, value)) },
    look: { on: !!path || (look?.on === true && look.strength === 0), preset: look?.preset ?? match?.[1] ?? (path ? null : 'clean-natural'), strength: look?.strength ?? Number(match?.[2] ?? 90), faceColor: !!look?.faceColor },
    captions: { on: captions.some(t => !t.hidden), style: settings(track, 'captions')?.style ?? 'quiet' },
    cuts: { on: !!cuts?.on, pace: cuts?.pace ?? 'natural', retakes: cuts?.retakes !== false },
    sound, sfx: { on: value.tracks.some(t => t.clips.some(c => c.attrs?.['data-sfx-owner'] === owner)) },
  } };
}

async function grade(root, film, main, requested, before, signal) {
  const { track, clips } = main;
  const { on, strength, faceColor } = requested;
  const preset = requested.preset ?? 'clean-natural';
  check(LOOKS.includes(preset) && Number.isFinite(strength) && strength >= 0 && strength <= 100, 'Choose a look and strength.');
  const restoring = on && !before.on && requested.preset === before.preset && strength === before.strength && faceColor === before.faceColor;
  const saved = 'data-auto-saved-look';
  const takes = new Map();
  let uniform;
  const alerts = new Set();
  const { look } = await withLookFile(root, { look: { on, strength, faceColor: !!faceColor, preset: on ? preset : null } });
  const read = on ? await readLook(root, look) : null;
  for (const clip of clips) {
    signal.throwIfAborted();
    const layers = chainOf(clip.style);
    const previous = clip.attrs?.[saved];
    if (!on) {
      if (layers.length) {
        clip.attrs = { ...clip.attrs, [saved]: JSON.stringify(layers) };
        clip.style = withChain(clip.style, []);
      }
    } else if (restoring && previous) {
      const paths = JSON.parse(previous);
      check(Array.isArray(paths) && paths.every(p => typeof p === 'string' && /^looks\/[\w./-]+$/.test(p) && !p.includes('..')), 'Choose a new look to replace this grade.');
      clip.style = withChain(clip.style, paths);
      delete clip.attrs[saved];
    } else {
      if (previous) delete clip.attrs[saved];
      if (faceColor && !takes.has(clip.src)) takes.set(clip.src, await takeOf(root, film, clip, signal, true));
      const base = withChain(clip.style ?? '', []);
      if (faceColor) clip.style = await lookStyle(root, base, look, read, takes.get(clip.src), msg => alerts.add(msg));
      else {
        uniform ??= chainOf(await lookStyle(root, '', look, read));
        clip.style = withChain(base, uniform);
      }
    }
    if (!clip.style) delete clip.style;
  }
  set(track, 'look', { on, preset: requested.preset, strength, faceColor: !!faceColor });
  return [...alerts].join(' ');
}

export async function changeTrack(root, input, signal, record, committing = () => {}) {
  const film = await library('film');
  const current = await film.readProjectFilm(root);
  const state = trackSettings(film, current);
  check(state && state.revision === input?.revision, 'The timeline changed. Check Auto and try again.');
  const { key, setting } = input;
  check(Object.hasOwn(state.modules, key) && typeof setting?.on === 'boolean', 'Choose an Auto setting.');
  let value = structuredClone(current.value);
  const main = target(film, value);
  const { track, clips, captions } = main;
  check(!track.locked && !clips.some(c => c.attrs?.['data-locked'] === 'true'), 'Unlock the main video track first.');
  const { on } = setting;
  let message = '';
  let format = text => text;
  if (key === 'mirror') {
    for (const clip of clips) {
      if (reflected(film, clip, value) === on) continue;
      const list = film.declarations(clip.style ?? '');
      const next = list.filter(([name]) => name !== '--pc-flip-x');
      if (Object.fromEntries(list)['--pc-flip-x'] !== '-1') next.push(['--pc-flip-x', '-1']);
      if (next.length) clip.style = next.map(([k, v]) => k + ': ' + v).join('; ');
      else delete clip.style;
    }
  } else if (key === 'look') {
    message = await grade(root, film, main, setting, state.modules.look, signal);
  } else if (key === 'captions') {
    check(!captions.some(t => t.locked), 'Unlock captions first.');
    const { style } = setting;
    check(['quiet','bold','boxed'].includes(style), 'Choose a caption style.');
    if (on && !captions.length) {
      const src = await makeCaptions(root, film, clips, style, signal);
      value.tracks.unshift({ clips: [], captions: { kind: 'captions', label: 'Captions', src } });
    }
    for (const t of captions) {
      if (on) delete t.hidden; else t.hidden = true;
      if (on && style !== state.modules.captions.style) {
        const text = restyleVtt(await readFile(readable(root, t.captions.src), 'utf8'), style);
        check(text, 'No captions to style yet.');
        t.captions.src = await writeProjectAsset(root, 'captions/auto-' + hash(text) + '.vtt', text);
      }
    }
    set(track, key, { style });
  } else if (key === 'sound') {
    const { music } = setting;
    check(['low','medium','high'].includes(music), 'Choose a music level.');
    format = text => withSoundSetting(film, text, { on, music });
    if (on) value = await mixSound(root, value, { on, music }, signal) ?? value;
    else for (const t of value.tracks) if (!t.locked) t.clips = t.clips.map(c => c.attrs?.['data-locked'] === 'true' ? c : film.withoutMixGain(c));
  } else if (key === 'sfx') {
    const result = await film.autoSfx(root, { value, owner, remove: !on }, signal);
    if (result.value) value = result.value;
    if (on && !result.cues.length) message = 'No suitable moments for effects in this cut.';
  } else if (key === 'cuts') {
    message = await changeCuts(root, film, value, main, setting, settings(track, 'cuts'), signal);
  }
  signal.throwIfAborted();
  const checked = film.readFilmFile(format(film.filmHtml(value, current.text)));
  check(checked.doc, checked.problems.join('\n'));
  committing();
  const change = await film.changeProjectFilm(root, (_, latest) => {
    signal.throwIfAborted();
    check(latest.rev === current.rev, 'The timeline changed. Your latest edit was kept.');
    return format(film.filmHtml(value, current.text)) === latest.text ? null : { value };
  }, { format });
  if (change) record({ before: change.current, after: { text: change.text, rev: change.rev } });
  return { main: trackSettings(film, change ? { value, text: change.text, rev: change.rev } : current), message };
}
