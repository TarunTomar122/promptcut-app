import { appEnv } from 'promptcut/kernel/brand-compat';
import { constants as fsConstants } from 'node:fs';
import { copyFile, mkdir, readFile, realpath, stat } from 'node:fs/promises';
import { basename, join, relative, resolve } from 'node:path';
import { chainOf, isImportedLut, partsOf, roleOf, withChain, withLayer, withoutLayer, withScreen } from 'promptcut/color';
import { HttpError, library, readable } from 'promptcut/plugin-server';
import { fittedLook, hash, lookStyle, mergeCaptionVtt, readLook, restyleVtt, timelineCaptionVtt, writeProjectAsset } from './layers.mjs';
import { cutPlan, PACES, planCuts, round } from './planner.mjs';
import { fitFades, frameTimes, joinFades, probeVideo, readSpeech, recoverSkipped, transcribe, withScratch } from './speech.mjs';
import { verifyPlan } from './verify.mjs';
import { withLookFile } from './looks.mjs';
import { backgroundMixer, takeLook, takeMatte } from './grade-fit.mjs';
import { gradeRange, takeCopy, takeGraded } from 'promptcut/kernel/seekable';
import { findRetakes, restartRanges } from './retakes.mjs';
import { carryFraming, framing, framingModes, withoutFraming } from './framing.mjs';
import { carryLoading, loadingBase, loadingForRecut, restyleLoading } from './speed-loading.mjs';

/* what the repeated-take pass finds: a new pass (2: false starts inside lines) is run again on a cut made before it */
const RETAKES_VERSION = 3;
/* the planner's own version: a plan made before restarts were found by timing, or before long wordless stretches were
   always cut, is made again (the words and the agent's retakes are kept) */
const PLAN_VERSION = 3;
export const EDITED = 'You changed this cut on the timeline. Applying will replace those changes.';
import { cuttableVideos, OWNER, STATE, STORE, readAutoCutState } from './state.mjs';
import { stepOnto } from './step-onto.mjs';
import { BROLL_OWNER, brollOccupied, isAutoBroll, mountBroll, stripAutoBroll } from './broll.mjs';
import { autoBroll } from './broll-auto.mjs';
import { publishBrollAssets } from './broll-assets.mjs';
import { balanceStage, DEFAULT_SOUND, soundSetting, soundSignature, withSoundSetting } from './sound.mjs';
export { STORE } from './state.mjs';
const sessionCache = new Map();
const frameTimesCache = new Map();

function cachedFrameTimes(key, file, from, duration, origin, signal) {
  if (key && frameTimesCache.has(key)) return Promise.resolve(frameTimesCache.get(key));
  const p = frameTimes(file, from, duration, origin, signal).then((frames) => {
    if (key) {
      frameTimesCache.set(key, frames);
      if (frameTimesCache.size > 64) frameTimesCache.delete(frameTimesCache.keys().next().value);
    }
    return frames;
  });
  p.catch(() => {});
  return p;
}
/** The take a clip plays, measured for its look to be fitted to it (grade-fit.mjs); null when it can't be. */
/* measured within the part of it the clip plays; with a face, `matte()` finds where its person is (takeMatte, asked
   once, only for a look with face color fixed), made when `build` (else only one made before), telling `onProgress` */
export const takeOf = async (root, film, clip, signal, build = false, onProgress) => {
  const file = readable(root, clip.src), take = await takeLook(film, root, file, signal, clip.time ?? null);
  if (!take?.skin) return take;
  let matte;
  return { ...take, matte: () => (matte ??= takeMatte(film, root, file, { signal, duration: take.duration, build, onProgress })) };
};
/* a kept grade whose matte is gone (the footage still the version it was made of): the matte made again, nothing refitted */
/* (said as it goes, the run's Stop stopping it: never made quietly) */
const MATTE_NAME = /^[0-9a-f]{24}\.mp4$/;
const keptMatte = async (root, film, clip, chain, signal, progress) => {
  for (const name of chain) {
    const mix = /^# promptcut-mix matte="([^"\n]+)" source="([^"\n]+)"/.exec(await readFile(join(root, name), 'utf8').catch(() => ''));
    /* the matte the LUT names (from its folder), in the project */
    const target = mix && resolve(root, name, '..', mix[1]);
    /* only a matte's own name, in the project's own matte folder (never a link out of it) */
    if (!target || relative(join(root, '.promptcut', 'cache', 'matte'), target) !== basename(target) || !MATTE_NAME.test(basename(target))
      || await stat(target).then(() => true, () => false)) continue;
    const file = readable(root, clip.src);
    if (!await stat(file).then((s) => `${s.size}:${s.mtimeMs}` === mix[2], () => false)) continue;
    /* not made: graded as one */
    const made = await takeMatte(film, root, file, { signal, onProgress: (fraction) => matteProgress(progress, fraction) }).catch(() => { signal?.throwIfAborted(); return null; });
    signal?.throwIfAborted();
    /* made where the LUT looks for it (a matte kept under another name, by an older version of its key, is copied there) */
    const at = made && resolve(root, made.path);
    if (at && at !== target) {
      const folder = join(root, '.promptcut', 'cache', 'matte');
      await mkdir(folder, { recursive: true });
      const [real, rootReal] = await Promise.all([realpath(folder), realpath(root)]).catch(() => []);
      /* never written through a link, never over a file made meanwhile */
      if (real && real === join(rootReal, '.promptcut', 'cache', 'matte')) {
        await copyFile(at, target, fsConstants.COPYFILE_FICLONE | fsConstants.COPYFILE_EXCL).catch(() => {});
      }
    }
    if (await stat(target).then((s) => s.isFile(), () => false)) progress({ step: 'matte', status: 'done' });
    else progress({ step: 'matte', status: 'error', message: 'The face color matte was not made: the look is shown as one.' });
  }
};
/** An Auto Cut look's own layer in a clip's grade (lookStyle's: the fitted LUT, with its mix line when face color is fixed). */
const OWN_LAYER = /(^|\/)autocut-[0-9a-f]{24}(?:-\d+)?\.cube$/;
/** Whether the clip's grade fixes face color now: its Auto Cut layer grades the person and the room apart. */
const faceColored = async (root, style) => {
  const layer = chainOf(style ?? '').findLast((name) => OWN_LAYER.test(name));
  return Boolean(layer) && (await readFile(readable(root, layer), 'utf8').catch(() => '')).startsWith('# promptcut-mix ');
};

function rememberAnalysis(signature, analysis) {
  sessionCache.delete(signature);
  sessionCache.set(signature, analysis);
  if (sessionCache.size > 12) sessionCache.delete(sessionCache.keys().next().value);
}
export const DEFAULT_MODULES = {
  cuts: { on: true, pace: 'natural', retakes: true },
  mirror: { on: false },
  sound: DEFAULT_SOUND,
  /* faceColor: the person and the room graded apart (a matte made of the take): never unless the person turns it on */
  look: { on: false, path: null, strength: 100, faceColor: false },
  captions: { on: true, style: 'quiet' },
  broll: { on: false, amount: 'few', sources: ['folder', 'web'] },
  arrange: { on: false },
  /* punch-ins: on by default, a still zoom on every other cut (wide, close, wide…) so a jump cut reads as a cut */
  punch: { on: true, scale: 112 },
  /* sound effects on the edit's moments (film autoSfx): never unless the person turns them on */
  sfx: { on: false },
};

const noVerification = () => ({ checked: 0, fixed: 0, restored: 0, remaining_issues: [] });

function clipWithoutState(film, clip) {
  const { [STATE]: _, ...attrs } = clip.attrs ?? {};
  return withoutProcessing(film, withoutFraming(film, { ...clip, attrs }));
}

/* Sound and voice processing can run between cuts without changing the underlying edit. */
function withoutProcessing(film, clip) {
  clip = film.withoutMixGain(clip);
  const entries = Object.entries(clip.attrs ?? {});
  if (!entries.some(([key]) => key.startsWith('data-voice-'))) return clip;
  const kept = entries.filter(([key]) => !key.startsWith('data-voice-'));
  const { attrs: _, ...rest } = clip;
  return kept.length ? { ...rest, attrs: Object.fromEntries(kept) } : rest;
}

function fingerprint(film, value, id) {
  const { clipTag } = film;
  const owned = value.tracks.flatMap((track) => {
    if (track.attrs?.[BROLL_OWNER] === id) return [];
    if (track.attrs?.[OWNER] === id) return [JSON.stringify({ ...track, clips: track.clips.map((clip) => withoutProcessing(film, clip)) })];
    const clips = track.clips.filter((clip) => clip.id === id || clip.attrs?.[OWNER] === id);
    return clips.length ? [clips.map((clip) => clipTag(clipWithoutState(film, clip)))] : [];
  });
  return hash(JSON.stringify(owned));
}

function ownedVideo(film, value, clipId, src) {
  return value.tracks.filter((track) => track.attrs?.[BROLL_OWNER] !== clipId).flatMap((track) =>
    track.clips.filter((clip) => clip.src === src && film.kindOf(clip) === 'video' && (clip.id === clipId || clip.attrs?.[OWNER] === clipId)));
}

function observedFingerprint(film, value, id) {
  return fingerprint(film, loadingBase(film, value, id), id);
}

async function sourceOf(root, { clipId, source }, initialFilm) {
  const film = await library('film');
  const current = initialFilm ?? await film.readProjectFilm(root);
  if (!current.value && current.text.trim()) throw new HttpError(409, current.problems.join('\n'));
  const tracks = current.value?.tracks ?? [];
  const all = tracks.flatMap((track) => track.clips).filter((clip) => film.kindOf(clip) === 'video' && !clip.attrs?.[OWNER]);
  /* asked for by id or source: any of them; else the talking head (cuttableVideos) */
  const videos = clipId || source ? all : cuttableVideos(film.kindOf, tracks);
  const matches = videos.filter((clip) => (!clipId || clip.id === clipId) && (!source || clip.src === source));
  if (matches.length > 1) throw new HttpError(400, 'Choose the source video by clipId.');
  let anchor = matches[0];
  const newClip = !anchor;
  if (!anchor) {
    if (!source || clipId || tracks.some((t) => t.clips.length)) {
      throw new HttpError(404, 'Select a video clip from the project, or supply source for an empty film.');
    }
    anchor = { id: film.clipIdFor(source, []), src: source, at: 0 };
  }
  const saved = await readAutoCutState(root, anchor);
  const drafted = anchor.attrs?.[DRAFT] ? (() => { try { return JSON.parse(anchor.attrs[DRAFT]); } catch { return null; } })() : null;
  return { root, film, current, anchor, original: saved?.original ?? drafted ?? withoutFraming(film, beforePreview(film, anchor)), newClip, saved };
}

const PREVIEW_BASE = 'data-promptcut-preview-base';
/** On a draft's first clip (the cut so far, shown while the rest is heard): the clip it was cut from, as JSON. */
const DRAFT = 'data-autocut-draft';
const PREVIEW_OWNED = 'data-promptcut-preview-owned';
const FLIP = '--pc-flip-x';
const LUT = '--pc-lut';
const styleText = (declarations) => declarations.map(([key, value]) => value ? `${key}: ${value}` : key).join('; ');
const mirrored = (film, style) => styleText([...film.declarations(style ?? '').filter(([key]) => key !== FLIP), [FLIP, '-1']]);

// Compare occurrences: a screen LUT can have the same path as an existing layer.
function chainDifference(from, other) {
  const remaining = [...other];
  return from.flatMap((path, index) => {
    const match = remaining.indexOf(path);
    if (match === -1) return [[index, path]];
    remaining.splice(match, 1);
    return [];
  });
}

/**
 * A clip's chain with the look of `before` (the chain the old look gave) changed for that of `after` (the new one's):
 * only the look's own files swapped, the rest of the clip's grade (its own layer the inspector writes, a filter) kept.
 */
function swapLook(chain, before, after) {
  const look = (path) => !['input', 'output'].includes(roleOf(path));
  const gone = chainDifference(before, after).map(([, path]) => path).filter(look);
  const added = chainDifference(after, before).map(([, path]) => path).filter(look);
  let next = [...chain];
  for (let i = 0; i < Math.max(gone.length, added.length); i++) {
    const old = gone[i], now = added[i];
    /* the new look where the old one was (one of the same kind), so what the person put after it stays after it */
    const at = old === undefined || now === undefined || isImportedLut(old) !== isImportedLut(now) ? -1 : next.lastIndexOf(old);
    if (at !== -1) { next[at] = now; continue; }
    if (old !== undefined) next = withoutLayer(next, old);
    if (now !== undefined) next = isImportedLut(now) ? withScreen(next, now, () => false) : withLayer(next, now);
  }
  return next;
}

function gradeChanges(before, shown) {
  const added = chainDifference(shown, before).map(([, path]) => [path, before.filter((entry) => entry === path).length]);
  return { added, removed: chainDifference(before, shown) };
}

function priorPreview(film, base, style) {
  const before = chainOf(base), live = chainOf(style);
  const layer = chainDifference(live, before).map(([, path]) => path)
    .findLast((path) => /^looks\/(?:luts\/)?autocut-[a-f0-9]{24}(?:-\d+)?\.cube$/.test(path));
  const shown = !layer ? before : isImportedLut(layer) ? withScreen(before, layer, () => false) : withLayer(before, layer);
  return { flip: film.declarations(base).findLast(([key]) => key === FLIP)?.[1] ?? null, grade: gradeChanges(before, shown) };
}

function beforePreview(film, clip) {
  const { [PREVIEW_BASE]: base, [PREVIEW_OWNED]: owned, ...attrs } = clip.attrs ?? {};
  if (base === undefined && owned === undefined) return clip;
  const { style, ...rest } = clip;
  const { flip, grade } = owned === undefined ? priorPreview(film, base, style) : JSON.parse(owned);
  let live = style;
  if (flip !== undefined) {
    const declarations = film.declarations(live ?? '');
    const index = declarations.findLastIndex(([key, value]) => key === FLIP && value === '-1');
    if (index !== -1) {
      declarations.splice(index, 1);
      if (flip !== null && !declarations.some(([key]) => key === FLIP)) declarations.splice(index, 0, [FLIP, flip]);
      live = styleText(declarations);
    }
  }
  if (grade?.added.length) {
    const chain = chainOf(live);
    let changed = false;
    for (const [path, priorCopies] of grade.added) {
      if (chain.filter((entry) => entry === path).length <= priorCopies) continue;
      chain.splice(chain.lastIndexOf(path), 1);
      changed = true;
    }
    if (changed) {
      for (const [index, path] of grade.removed) {
        const role = roleOf(path);
        const { input, output, after } = partsOf(chain);
        if (role === 'input') {
          if (!input) chain.unshift(path);
        } else if (role === 'output') {
          if (!output) chain.splice(chain.length - after.length, 0, path);
        } else if (!chain.includes(path)) chain.splice(index, 0, path);
      }
      live = withChain(live, chain);
    }
  }
  return { ...rest, ...(live ? { style: live } : {}), attrs };
}

/** The clip's picture with a look and mirror as the person picks them, before any cut: shown at once on the timeline. */
export async function previewLayers(root, input = {}, { onHistory } = {}) {
  const selection = await sourceOf(root, input);
  const { anchor, original, saved, film, current, newClip } = selection;
  if (saved) throw new HttpError(409, 'This clip is already cut: change its modules instead.');
  if (newClip) throw new HttpError(404, 'Put the footage on the timeline first.');
  const look = input.look ?? { on: false, path: null, strength: 100 };
  const read = await readLook(root, look);
  let style = original.style;
  const owned = {};
  if (input.mirror?.on) {
    const flip = film.declarations(style ?? '').findLast(([key]) => key === FLIP)?.[1] ?? null;
    if (flip !== '-1') {
      owned.flip = flip;
      style = mirrored(film, style);
    }
  }
  if (look.on) {
    const shown = await lookStyle(root, style, look, read, await takeOf(root, film, original));
    const grade = gradeChanges(chainOf(style), chainOf(shown));
    if (grade.added.length || grade.removed.length) {
      owned.grade = grade;
      style = shown;
    }
  }
  const value = structuredClone(current.value);
  const row = value.tracks.flatMap((track) => track.clips).find((clip) => clip.id === anchor.id);
  row.attrs = { ...original.attrs };
  if (Object.keys(owned).length) row.attrs[PREVIEW_OWNED] = JSON.stringify(owned);
  if (style) row.style = style; else delete row.style;
  const checked = film.readFilmFile(film.filmHtml(value, current.text));
  if (!checked.doc) throw new HttpError(422, checked.problems.join('\n'));
  const change = await film.changeProjectFilm(root, (_, latest) => {
    if (latest.rev !== current.rev) throw new HttpError(409, 'The film changed meanwhile. Try again.');
    return film.filmHtml(checked.value, current.text) === latest.text ? null : { value: checked.value };
  });
  if (change) onHistory?.({ before: change.current, after: { text: change.text, rev: change.rev } });
  return { clipId: anchor.id, revision: change?.rev ?? current.rev };
}

/**
 * The takes the Look panel's looks are fitted to measured now (takeLook: read only, kept in the project's cache; no look
 * fitted, nothing written to the film), so a look picked then is only fitted: the take of the clip asked for first,
 * then those of the film's other Auto Cut clips. Stopped by `signal` (a measure stopped is never kept). Says how many
 * it measured.
 * @param {string} root @param {{ clipId?: string, source?: string }} [input] @param {{ signal?: AbortSignal }} [options]
 */
export async function readTakes(root, input = {}, { signal } = {}) {
  const film = await library('film');
  const { original, current } = await sourceOf(root, input);
  const others = (current.value?.tracks ?? []).flatMap((track) => track.clips).filter((clip) => clip.attrs?.[STATE] && clip.id !== original.id);
  const takes = [original];
  for (const clip of others) takes.push(await sourceOf(root, { clipId: clip.id }).then((s) => s.original, () => null));
  const seen = new Set();
  let read = 0;
  for (const take of takes) {
    const id = JSON.stringify([take?.src, take?.time ?? null]);
    if (!take?.src || seen.has(id)) continue;
    seen.add(id);
    signal?.throwIfAborted();
    await takeLook(film, root, readable(root, take.src), signal, take.time ?? null);
    read++;
  }
  return { read };
}

/**
 * An Auto Cut caption track (`src`) in step with its clips as the timeline has them now (mergeCaptionVtt): made again
 * from the take's words and merged into the file there. `text` is null when the track is not Auto Cut's or nothing
 * would change; the timeline writes it, one step of its history.
 */
export async function captionsNow(root, src, planned = null) {
  const film = await library('film');
  const current = await film.readProjectFilm(root);
  const track = current.value?.tracks.find((t) => t.captions?.src === src && t.attrs?.[OWNER]);
  if (!track || track.locked) return { text: null };
  const { anchor, original, saved } = await sourceOf(root, { clipId: track.attrs[OWNER] }, current).catch(() => ({}));
  const words = saved?.analysis?.words;
  const style = saved?.modules?.captions?.style ?? 'quiet';
  if (!anchor || !words?.length || !saved.report?.duration_before) return { text: null };
  // A preview is read-only and can specify only timing. The saved take supplies the source and transcript.
  const clips = planned ? planned.clips.map(c => ({ ...c, id: anchor.id, src: original.src }))
    : ownedVideo(film, current.value, anchor.id, original.src);
  const fresh = timelineCaptionVtt(film, clips, words,
    original.time?.[0] ?? 0, saved.report.duration_before, style, saved.modules?.captions);
  const there = planned ? planned.text : await readFile(readable(root, src), 'utf8').catch(() => null);
  const merged = there && fresh ? mergeCaptionVtt(there, fresh, words) : null;
  return { text: merged && merged !== there ? merged : null };
}

export async function getModules(root, input = {}) {
  const { anchor, original, saved, current } = await sourceOf(root, input);
  const modules = { ...(saved?.modules ?? DEFAULT_MODULES), sound: soundSetting(current) ?? DEFAULT_SOUND };
  /* the switch as the film's grade is (an Undo, the inspector, an older cut), never only as last saved */
  modules.look = { ...DEFAULT_MODULES.look, ...modules.look };
  modules.look.faceColor = Boolean(modules.look.on) && await faceColored(root, anchor.style);
  return { clipId: anchor.id, source: original.src, applied: Boolean(saved), modules, report: saved?.report ?? null };
}

function mergeModules(current, patch) {
  const next = structuredClone({ ...DEFAULT_MODULES, ...current });
  for (const key of Object.keys(next)) {
    if (Object.hasOwn(patch ?? {}, key)) next[key] = { ...next[key], ...patch[key] };
  }
  return next;
}

/** Seconds as the person reads a length: 19:40, 1:02:05. */
export const clock = (seconds) => {
  const t = Math.max(0, Math.round(seconds));
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = String(t % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
};

async function stage(progress, step, perform, said = {}) {
  progress({ step, status: 'running', ...said });
  try {
    const value = await perform();
    progress({ step, status: 'done' });
    return value;
  } catch (error) {
    progress({ step, status: 'error', message: error.message });
    throw error;
  }
}

/* The edit as it is made, told to the timeline (it draws it: lib/live-edit): the words heard, `[start, end, text]`, and
   the cuts, `[start, end, reason, words]`, in seconds of the clip from its in point, rounded to centiseconds. */
const r2 = (t) => Math.round(t * 100) / 100;
const liveWords = (words) => words.map((w) => [r2(w.start), r2(w.end), String(w.text ?? '').trim()]);
const liveCuts = (removed) => removed.map((c) => [r2(c.start), r2(c.end), c.reason ?? '', String(c.text ?? '').slice(0, 40)]);
/** At most this many words in one event: a long take's whole transcript is sent once, in parts. */
const WORDS_AT_ONCE = 4000;
/** Which look it is (a bundled one by its id, from its preset or its LUT's file name), for the timeline to name it. */
const lookId = (look) => look?.preset ?? /\/promptcut-([a-z0-9-]+)-[0-9a-f]{8}\.cube$/.exec(look?.path ?? '')?.[1] ?? /\/([a-z0-9-]+)\.cube$/.exec(look?.path ?? '')?.[1] ?? 'custom';

async function analyze(selection, modules, { verify, force, preview, progress, signal, onHeard }) {
  const { root, film, original, saved } = selection;
  if (original.reverse || film.clipSpeed(original) !== 1 || original.disabled) {
    throw new HttpError(400, 'Auto Cut needs an enabled, forward-playing video clip at 1× speed.');
  }
  const file = readable(root, original.src);
  const [media, info, physical] = await Promise.all([probeVideo(file), stat(file), realpath(file)]);
  const { from, length } = film.clipSpan(original, media.duration, original.id);
  const duration = round(length);
  if (duration <= 0) throw new HttpError(400, 'The source clip is empty.');
  const signature = hash(JSON.stringify([4, physical, from, duration, info.size, info.ino, info.mtimeMs, appEnv.PROMPTCUT_WHISPER_MODEL, film.clipFade(original)]));
  const cache = sessionCache.get(signature) ?? (saved?.analysis?.signature === signature ? saved.analysis : null);
  const pace = modules.cuts.pace;
  const canCut = modules.cuts.on && media.audio;
  const needsWords = media.audio && (canCut || modules.captions.on || modules.broll.on);
  const analyzeAudio = needsWords && !cache?.words;
  const retakesOn = modules.cuts.retakes !== false;
  // A legacy plan has no repeated-take decisions, or older ones. Its transcript is still reusable.
  const planKey = `${retakesOn ? `${pace}:retakes${RETAKES_VERSION}` : pace}:plan${PLAN_VERSION}`;
  const cachedPlan = cache?.plans?.[planKey];
  const reuse = canCut && cachedPlan && !force
    && (cachedPlan.verified || (!verify && cachedPlan.preview === Boolean(preview)));
  /* the take's length told either way: the time left follows it */
  const live = { src: original.src, from: r2(from) };
  if (!analyzeAudio) progress({ step: 'transcribe', status: 'skipped', reason: needsWords ? 'cached' : 'disabled', length: duration, ...live,
    ...(cache?.words?.length ? { words: liveWords(cache.words.slice(0, WORDS_AT_ONCE)) } : {}) });
  return withScratch(async (tmp) => {
    const read = () => readSpeech(file, from, duration, tmp, signal);
    /* Start packet-timestamp probing immediately so it overlaps with transcription and retake detection. */
    const framesKey = signature ? `${signature}:${from}:${duration}:${media.start}` : null;
    const framesTask = canCut && !reuse ? cachedFrameTimes(framesKey, file, from, duration, media.start, signal) : null;
    let speech;
    const words = analyzeAudio ? await stage(progress, 'transcribe', async () => {
      progress({ step: 'transcribe', status: 'running', length: duration, fraction: 0, message: `Getting the sound of your ${clock(duration)} take`, ...live });
      speech = await read();
      progress({ step: 'transcribe', status: 'running', length: duration, fraction: 0, message: `0:00 of ${clock(duration)} heard`, ...live });
      let told = 0;
      /* heard a piece at a time: the person sees how far it has got and what it heard last */
      const keep = join(root, '.promptcut', 'cache', 'heard');
      const heard = await transcribe(speech.pcm, tmp, signal, { quiet: speech.quiet, key: signature, keep,
        onPiece: async ({ heard: at, length, words: so }) => {
          /* the cut of what is heard so far on the timeline, while the rest is heard */
          const drafted = at < length && onHeard ? await onHeard({ words: so, heard: at, length, from, media, quiet: speech.quiet }) : null;
          /* the words heard since the last piece, for the timeline to set down as they are heard */
          const fresh = so.slice(told, told + WORDS_AT_ONCE);
          told += fresh.length;
          progress({ step: 'transcribe', status: 'running', length, fraction: Math.min(1, at / length),
            message: drafted ? `Cut up to ${clock(at)} of ${clock(length)}: press play to watch it while the rest is heard` : `${clock(at)} of ${clock(length)} heard`,
            ...(so.length ? { said: so.slice(-8).map((w) => w.text).join(' ') } : {}), ...live, heard: r2(at), words: liveWords(fresh), fromWord: told - fresh.length });
        } });
      progress({ step: 'transcribe', status: 'running', length: duration, fraction: 1, message: 'Listening again where words were missed' });
      return recoverSkipped(speech.pcm, heard, speech.quiet, tmp, signal, (pcm, at, stop) => transcribe(pcm, at, stop, { keep }));
    }) : cache?.words;
    let retakeRanges = cache?.retakeVersion === RETAKES_VERSION ? cache?.retakeRanges : undefined;
    if (canCut && retakesOn && !retakeRanges && !reuse && !(force && cachedPlan)) {
      ({ ranges: retakeRanges } = await stage(progress, 'retakes', async () => {
        speech ??= await read();
        return findRetakes(words, { quiet: speech.quiet, signal });
      }, { message: `Comparing ${words.length.toLocaleString('en')} words for takes you said twice` }));
    } else {
      progress({ step: 'retakes', status: 'skipped', reason: canCut && retakesOn ? 'cached' : 'disabled' });
    }
    let plan = canCut && reuse ? cachedPlan.plan : cutPlan(duration, []);
    let checked = canCut && reuse ? cachedPlan.verify : noVerification();
    if (!canCut || reuse) {
      progress({ step: 'plan', status: 'skipped', reason: reuse ? 'cached' : 'disabled', ...(reuse ? { cuts: liveCuts(plan.removed) } : {}) });
      progress({ step: 'verify', status: 'skipped', reason: reuse ? 'cached' : 'disabled', ...(reuse ? { cuts: liveCuts(plan.removed) } : {}) });
    } else {
      let frames;
      await stage(progress, 'plan', async () => {
        const work = await Promise.all([speech ?? read(), framesTask ?? cachedFrameTimes(framesKey, file, from, duration, media.start, signal)]);
        [speech, frames] = work;
        plan = force && cachedPlan ? cachedPlan.plan : planCuts(words, duration, { pace, quiet: speech.quiet, hush: speech.hush, energy: verify || preview ? speech.energy : undefined, frames,
          retakeRanges: retakesOn ? [...retakeRanges, ...restartRanges(words, { agent: retakeRanges })] : [] });
      }, { message: `Choosing ${pace} cuts${retakeRanges?.length ? ` and keeping your best of ${retakeRanges.length} repeated takes` : ''}` });
      /* the words of a take heard before (none were sent while hearing), then the cuts chosen */
      if (!analyzeAudio && words?.length > WORDS_AT_ONCE) progress({ step: 'transcribe', status: 'skipped', ...live, words: liveWords(words.slice(WORDS_AT_ONCE, WORDS_AT_ONCE * 2)), fromWord: WORDS_AT_ONCE });
      progress({ step: 'plan', status: 'done', cuts: liveCuts(plan.removed) });
      if (verify && plan.removed.length) {
        const result = await stage(progress, 'verify', () => verifyPlan(plan, words, { ...speech, frames, fades: film.clipFade(original) ?? [0, 0] }, tmp, signal),
          { message: `Listening to each of ${plan.removed.length} cuts for clipped words` });
        ({ plan, verify: checked } = result);
        progress({ step: 'verify', status: 'done', cuts: liveCuts(plan.removed) });
      } else {
        progress({ step: 'verify', status: 'skipped', reason: verify ? 'no-cuts' : 'disabled' });
      }
    }
    const plans = { ...cache?.plans };
    if (canCut && !reuse) plans[planKey] = { plan, verify: checked, verified: verify, preview: Boolean(preview) };
    const { kept, ...summary } = plan;
    const report = { ...summary, verify: checked };
    const analysis = { signature, words, plans, retakeRanges, retakeVersion: RETAKES_VERSION };
    if (!force && (needsWords || cache)) rememberAnalysis(signature, analysis);
    return { plan, report, media, from, analysis };
  });
}

export async function inspectPlan(root, input, options = {}) {
  const selection = await sourceOf(root, input);
  const modules = mergeModules(selection.saved?.modules ?? DEFAULT_MODULES, {
    cuts: { on: true, ...(input.pace ? { pace: input.pace } : {}) }, captions: { on: false },
  });
  if (!Object.hasOwn(PACES, modules.cuts.pace)) throw new HttpError(400, 'Choose loose, natural or tight pace.');
  const { plan, report } = await analyze(selection, modules, { progress: () => {}, ...options, preview: true, verify: options.force === true });
  return { clipId: selection.anchor.id, source: selection.original.src, ...report,
    kept: plan.kept, timebase: 'relative-to-source-trim' };
}

/**
 * Punch-ins: which kept parts of a cut are framed closer (true) and which as shot (false). The framing changes at a
 * cut once it has held `hold` seconds, so a jump cut lands on a new framing and a run of quick cuts does not flicker.
 */
export function punchFraming(kept, { hold = 1.5 } = {}) {
  let close = false, held = 0;
  return kept.map(({ start, end }, i) => {
    if (i && held >= hold) { close = !close; held = 0; }
    held += end - start;
    return close;
  });
}

const BOX = new Set(['left', 'top', 'width', 'height']);

/**
 * A clip's style framed `scale` % closer on a `stage`: its box made larger about a point a little above the middle
 * (where a face to camera is), so the picture is cropped by the stage. Null when the clip has a box of its own.
 */
export function punchStyle(film, style, scale, stage) {
  const declarations = film.declarations(style ?? '');
  if (declarations.some(([key]) => BOX.has(key)) || !(scale > 100) || !stage?.w || !stage?.h) return null;
  const k = scale / 100, w = Math.round(stage.w * k), h = Math.round(stage.h * k);
  const left = Math.round(-(w - stage.w) / 2), top = Math.round(-(h - stage.h) * 0.4);
  return styleText([...declarations, ['left', `${left}px`], ['top', `${top}px`], ['width', `${w}px`], ['height', `${h}px`]]);
}

function clipRows(film, original, { plan, from, media }, style, punch = null) {
  const { kept, duration_before: duration, removed } = plan;
  const base = { ...original, ...(style ? { style } : {}) };
  if (!removed.length) return { video: [base], audio: [] };
  const close = punch ? punchStyle(film, style, punch.scale, punch.stage) : null;
  const framing = close ? punchFraming(kept) : [];
  const video = [], audio = [];
  const audible = media.audio && original.volume !== 0;
  const originalFade = film.clipFade(original) ?? [0, 0];
  let at = original.at ?? 0;
  for (const [i, { start, end }] of kept.entries()) {
    const id = i === 0 ? original.id : `autocut-${hash(original.id)}-v${i + 1}`;
    const time = [round(from + start), round(from + end)];
    const outer = [start === 0 ? originalFade[0] : 0, end === duration ? originalFade[1] : 0];
    const overrides = outer.some(Boolean) ? [{ fade: fitFades(outer, end - start) }] : undefined;
    video.push({ ...base, ...(framing[i] ? { style: close } : {}), id, at: round(at), time, overrides, ...(audible ? { volume: 0 } : {}),
      attrs: { ...original.attrs, ...(i ? { [OWNER]: original.id } : {}) } });
    if (audible) {
      const fade = joinFades({ start, end }, duration, originalFade);
      const attrs = Object.fromEntries(Object.entries(original.attrs ?? {}).filter(([key]) =>
        ['data-sound-manual', 'data-sound-role', 'data-audio-gain'].includes(key)));
      audio.push(film.trimAudioLanes(original, {
        sound: true, src: original.src, id: `autocut-${hash(original.id)}-a${i + 1}`, at: round(at), time,
        volume: original.volume, overrides: [{ fade }], ...(Object.keys(attrs).length ? { attrs } : {}),
      }));
    }
    at += end - start;
  }
  return { video, audio };
}

function makeFilm({ film, current, newClip, original }, prepared, style, captions, punch) {
  const id = original.id;
  const value = structuredClone(current.value ?? film.EMPTY_FILM);
  if (newClip) {
    putSource(film, current, value, original, prepared.media);
  }
  stripAutoBroll(value, id);
  /* the cut's sound already cleaned (the film's voice edits, kept by the source's own time): each new clip takes the
     cleaned pieces of the source it plays, whatever cut it came from (a new pace keeps what was cleaned; only what no
     clip played before is cleaned again, cleanVoiceGaps) */
  const pieces = new Map();
  for (const clip of value.tracks.filter((track) => track.attrs?.[OWNER] === id).flatMap((track) => track.clips)) {
    let edit = null;
    try { edit = clip.attrs?.['data-voice-edits'] ? JSON.parse(clip.attrs['data-voice-edits']) : null; } catch { /* unreadable: none */ }
    if (!edit?.regions?.length) continue;
    const key = JSON.stringify([edit.source, edit.stream ?? 1, edit.identity]);
    const got = pieces.get(key) ?? { ...edit, regions: [] };
    for (const r of edit.regions) if (!got.regions.some((x) => x.src === r.src && x.from === r.from)) got.regions.push(r);
    pieces.set(key, got);
  }
  const cleanedFor = (clip) => {
    for (const edit of pieces.values()) {
      if (edit.source !== clip.src || (edit.stream ?? 1) !== (clip.stream ?? 1)) continue;
      const [a, b] = clip.time ?? [];
      const regions = edit.regions.filter((r) => r.to > a && r.from < b).sort((x, y) => x.from - y.from);
      if (regions.length) return JSON.stringify({ source: edit.source, stream: edit.stream ?? 1, identity: edit.identity, regions });
    }
    return null;
  };
  value.tracks = value.tracks.filter((track) => track.attrs?.[OWNER] !== id || track.attrs?.[BROLL_OWNER] === id);
  const track = value.tracks.find((track) => track.clips.some((clip) => clip.id === id));
  const clips = clipRows(film, original, prepared, style, punch?.on ? { scale: punch.scale ?? 112, stage: value.stage } : null);
  clips.audio = clips.audio.map((clip) => {
    const voice = cleanedFor(clip);
    return voice ? { ...clip, attrs: { ...clip.attrs, 'data-voice-edits': voice } } : clip;
  });
  track.clips = track.clips.flatMap((clip) => clip.id === id ? clips.video : clip.attrs?.[OWNER] === id ? [] : [clip]);
  if (clips.audio.length) value.tracks.splice(value.tracks.indexOf(track) + 1, 0, {
    clips: clips.audio, attrs: { [OWNER]: id, title: 'Auto Cut audio' },
  });
  if (captions) value.tracks.unshift({ clips: [], attrs: { [OWNER]: id }, captions: { kind: 'captions', src: captions, label: 'Auto Cut' } });
  const ids = value.tracks.flatMap((row) => row.clips.map((clip) => clip.id));
  if (new Set(ids).size !== ids.length) throw new HttpError(409, 'A generated Auto Cut clip id already exists.');
  const checked = film.readFilmFile(film.filmHtml(value, current.text));
  if (!checked.doc) throw new HttpError(422, checked.problems.join('\n'));
  return checked.value;
}

// Old projects stored start times. Use their report to carry the original selection through a replan.
const KEEP_MATCH = 0.02;
function keepIntervals(keep, cuts) {
  return keep.map((decision) => {
    if (!Number.isFinite(decision)) return decision;
    const cut = cuts.find(({ start }) => Math.abs(decision - start) <= KEEP_MATCH);
    return cut ? [cut.start, cut.end] : decision;
  });
}

export function withKept(prepared, keep) {
  if (!Array.isArray(keep) || !keep.length) return prepared;
  const restored = [], removed = [];
  for (const cut of prepared.plan.removed) {
    const kept = keep.some((decision) => {
      if (Number.isFinite(decision)) return Math.abs(decision - cut.start) <= KEEP_MATCH;
      if (!Array.isArray(decision) || decision.length !== 2) return false;
      const [start, end] = decision;
      const shorter = Math.min(end - start, cut.end - cut.start);
      const overlap = Math.min(end, cut.end) - Math.max(start, cut.start);
      return shorter > 0 && overlap > 0 && overlap + 1e-9 >= shorter / 2;
    });
    (kept ? restored : removed).push(cut);
  }
  const plan = cutPlan(prepared.plan.duration_before, removed);
  const { kept: _spans, ...summary } = plan;
  return { ...prepared, plan, report: { ...prepared.report, ...summary, restored_cuts: restored } };
}

function putSource(film, current, value, clip, media) {
  if (!current.value || !film.readFilmFile(current.text).layout?.viewport) value.stage = { w: media.w, h: media.h };
  const track = value.tracks.find((track) => !track.locked && !track.captions && !track.clips.length);
  if (track) track.clips.push(clip);
  else value.tracks.push({ clips: [clip] });
}

/**
 * A new video's footage on the timeline at once (an empty film: Promptcut's start), so the person sees and can play it
 * while it is cut; the cut then works on that clip. Nothing is changed in a film that already has something in it.
 */
export async function placeSource(root, source, { signal } = {}) {
  signal?.throwIfAborted();
  const film = await library('film');
  const current = await film.readProjectFilm(root);
  if (current.value?.tracks.some((t) => t.clips.length) || (!current.value && current.text.trim())) return false;
  const media = await probeVideo(readable(root, source), signal);
  signal?.throwIfAborted();
  const value = structuredClone(current.value ?? film.EMPTY_FILM);
  putSource(film, current, value, { id: film.clipIdFor(source, []), src: source, at: 0 }, media);
  const checked = film.readFilmFile(film.filmHtml(value, current.text));
  if (!checked.doc) return false;
  const change = await film.changeProjectFilm(root, (_, latest) => {
    signal?.throwIfAborted();
    return latest.rev === current.rev ? { value: checked.value } : null;
  });
  return change?.rev ?? false;
}

export const applyModules = (root, input = {}, options = {}) =>
  withScratch((staged) => apply(root, input, { ...options, staged }));

/** Where a cut sits on the film: from its first clip's start to its last clip's end (its clip and those it owns). */
function cutRange(value, clipId) {
  const clips = (value?.tracks ?? []).flatMap((track) => track.clips ?? []).filter((clip) => clip.id === clipId || clip.attrs?.[OWNER] === clipId);
  if (!clips.length) return null;
  const spans = clips.map((clip) => {
    const at = clip.at ?? 0;
    const length = Array.isArray(clip.time) && clip.time.length === 2 ? (clip.time[1] - clip.time[0]) / (clip.speed || 1) : 0;
    return [at, at + length];
  });
  return [Math.min(...spans.map((x) => x[0])), Math.max(...spans.map((x) => x[1]))];
}

/**
 * The edit's own sound effects, put on the film value before it is balanced and written (one write, one undo step):
 * placed when the person turned Sound effects on (off by default: nothing is added unasked), placed again when the cut
 * changed, taken off when they turn it off. Only this cut's own, over the stretch it covers: another cut's, sound-auto's
 * and those placed by hand are never touched. A failure says so and leaves the film as it was. Returns the film value.
 */
export async function effectsStage(root, film, previous, modules, value, { progress = () => {}, signal, recut = false, clipId } = {}) {
  const on = modules.sfx?.on === true, was = previous.sfx?.on === true;
  if (!on && !was) return value;
  if (on && was && !recut) { progress({ step: 'sfx', status: 'skipped', reason: 'unchanged' }); return value; }
  progress({ step: 'sfx', status: 'running' });
  try {
    const range = cutRange(value, clipId);
    const scope = { owner: clipId, value, ...(range ? { start: range[0], end: range[1] } : {}) };
    const done = await film.autoSfx(root, on ? scope : { ...scope, remove: true }, signal);
    progress({ step: 'sfx', status: 'done' });
    return done?.value ?? value;
  } catch (error) {
    signal?.throwIfAborted();
    progress({ step: 'sfx', status: 'error', message: error.message });
    return value;
  }
}

/**
 * A look or mirror change on a cut changed by hand: each of the cut's video clips gets the new look and flip, every other
 * part of its style (a punch-in's framing, a change of the person's) and the cut itself as the person left it. The
 * state keeps its fingerprint (the cut as Auto made it), so a change of the cut itself still asks before replacing
 * theirs. Settings changes never rebuild the cut.
 */
async function restyle(root, selection, previous, modules, { progress, signal, onHistory, format, clean, updateAudio }) {
  const { film, current, anchor, original, saved } = selection;
  let analysis = saved.analysis;
  /* the grade worked out only when the look changed (the mirror alone leaves the clips' grade as it is), and a matte
     made only for the new one */
  const gradeChanged = JSON.stringify(previous.look) !== JSON.stringify(modules.look);
  /* face color: its matte made (told as it goes) only when the person turned it on; why it can't be, said */
  const faceTurned = Boolean(modules.look.faceColor) !== Boolean(previous.look.faceColor), said = [];
  let matting = false;
  /* the clips' style as the modules make it from the take's own (`look`: with the look fitted; the look the clips have
     now is read from them, never made again: an older one may have been fitted otherwise) */
  const styled = async (set, look, build) => {
    let style = set.mirror.on ? mirrored(film, original.style) : original.style;
    if (look && set.look.on) style = await lookStyle(root, style, set.look, await readLook(root, set.look),
      await takeOf(root, film, original, signal, build, build ? (fraction) => { matting = true; matteProgress(progress, fraction); } : undefined),
      build ? (message) => said.push(message) : undefined);
    return Object.fromEntries(film.declarations(style ?? ''));
  };
  const lookChanged = gradeChanged || JSON.stringify(previous.mirror) !== JSON.stringify(modules.mirror);
  const captionsChanged = JSON.stringify(previous.captions) !== JSON.stringify(modules.captions);
  /* captions turned on (or theirs unreadable): made from the words and the cut Auto Cut kept */
  let captions = null;
  const ownTrack = current.value?.tracks.find((track) => track.captions && track.attrs?.[OWNER] === anchor.id);
  /* only the style changed: the captions there now restyled (a word the person fixed stays fixed) */
  if (captionsChanged && modules.captions.on && previous.captions.on && ownTrack?.captions?.src) {
    const there = await readFile(readable(root, ownTrack.captions.src), 'utf8').catch(() => null);
    const text = there ? restyleVtt(there, modules.captions.style) : null;
    if (text) {
      progress({ step: 'captions', status: 'running', message: 'Restyling your captions' });
      captions = await writeProjectAsset(root, `captions/autocut-${hash(text)}.vtt`, text);
      progress({ step: 'captions', status: 'done' });
    }
  }
  if (captionsChanged && modules.captions.on && !captions) {
    // A first cut with speech features disabled has no transcript. Listen to
    // the take without planning cuts or writing intermediate timeline drafts.
    let duration = saved.report?.duration_before;
    if (!analysis?.words || !duration) {
      const heard = await analyze(selection, { ...modules, cuts: { ...modules.cuts, on: false } }, { progress, signal });
      analysis = heard.analysis;
      duration = heard.report.duration_before;
    }
    const words = analysis?.words;
    if (!words?.length) throw new HttpError(400, 'No speech found. Choose a clip with speech in New captions.');
    progress({ step: 'captions', status: 'running', message: 'Restyling your captions' });
    const text = timelineCaptionVtt(film, ownedVideo(film, current.value, anchor.id, original.src), words,
      original.time?.[0] ?? 0, duration, modules.captions.style, modules.captions);
    if (!text) throw new HttpError(400, 'No speech in the remaining clips. Choose another clip in New captions.');
    captions = await writeProjectAsset(root, `captions/autocut-${hash(text)}.vtt`, text);
    progress({ step: 'captions', status: 'done' });
  }
  if (lookChanged) progress({ step: 'look', status: 'running', message: 'Putting the look on your clips as they are' });
  let was = {}, now = {};
  if (lookChanged) {
    // A missing LUT or failed fit is a grade error. Rebuilding the cut can't repair it.
    [was, now] = [await styled(previous, false, false), await styled(modules, gradeChanged, Boolean(modules.look.faceColor))];
  }
  signal?.throwIfAborted();
  const keys = new Set([...Object.keys(was), ...Object.keys(now)].filter((key) => was[key] !== now[key]));
  if (gradeChanged) keys.add(LUT);
  let value = structuredClone(current.value);
  if (captionsChanged) {
    const at = value.tracks.findIndex((track) => track.captions && track.attrs?.[OWNER] === anchor.id);
    /* a new style: only the file it reads changes (the track hidden, locked or renamed stays so) */
    if (at >= 0 && captions) value.tracks[at] = { ...value.tracks[at], captions: { ...value.tracks[at].captions, src: captions } };
    else if (at >= 0) value.tracks.splice(at, 1);
    else if (captions) value.tracks.unshift({ clips: [], attrs: { [OWNER]: anchor.id }, captions: { kind: 'captions', src: captions, label: 'Auto Cut' } });
  }
  /* the clips first, then the state that points at them: a cut the person had not changed stays theirs-unchanged (its
     fingerprint follows), one they had changed keeps Auto Cut's (a change of the cut still asks before replacing) */
  const styleClip = (clip) => {
    if (!lookChanged || film.kindOf(clip) !== 'video' || (clip.id !== anchor.id && clip.attrs?.[OWNER] !== anchor.id)) return clip;
    const own = film.declarations(clip.style ?? '').filter(([key]) => !keys.has(key));
    let style = styleText([...own, ...[...keys].filter((key) => key !== LUT && now[key] != null).map((key) => [key, now[key]])]);
    /* the grade: the look's files changed in the clip's own chain, never the person's own color in it put out; the
       look it has is the Auto Cut layer there as saved */
    if (keys.has(LUT)) {
      const chain = chainOf(clip.style);
      style = withChain(style, swapLook(chain, [...chainOf(`${LUT}: ${was[LUT] ?? ''}`), ...chain.filter((name) => OWN_LAYER.test(name))], chainOf(`${LUT}: ${now[LUT] ?? ''}`)));
    }
    const next = { ...clip, style };
    if (!style) delete next.style;
    return next;
  };
  for (const track of value.tracks) {
    if (track.attrs?.[BROLL_OWNER] === anchor.id) continue;
    track.clips = track.clips.map(styleClip);
  }
  if (lookChanged && clean) restyleLoading(film, value, styleClip);
  /* face color as the grade now has it (turned on and nothing to fix: left off, and said why) */
  const anchored = value.tracks.flatMap((track) => track.clips).find((clip) => film.kindOf(clip) === 'video' && (clip.id === anchor.id || clip.attrs?.[OWNER] === anchor.id));
  const fixed = await faceColored(root, anchored?.style);
  modules = { ...modules, look: { ...modules.look, faceColor: modules.look.on && fixed } };
  if ((lookChanged && fixed && anchored && await bakeTake(root, original, anchored.style, signal, progress)) || matting) progress({ step: 'matte', status: 'done' });
  if (updateAudio) value = await updateAudio(value);
  const state = JSON.stringify({ ...saved, analysis, modules, ...(clean ? { fingerprint: observedFingerprint(film, value, anchor.id) } : {}) });
  const pointer = hash(state);
  for (const track of value.tracks) track.clips = track.clips.map((clip) => (clip.id === anchor.id ? { ...clip, attrs: { ...clip.attrs, [STATE]: pointer } } : clip));
  await writeProjectAsset(root, `${STORE}/${pointer}.json`, state, { exact: true });
  const change = await film.changeProjectFilm(root, (_, latest) => {
    signal?.throwIfAborted();
    if (latest.rev !== current.rev) throw new HttpError(409, 'The film changed while the look was put on. Try again.');
    return { value };
  }, { format });
  if (lookChanged) progress({ step: 'look', status: 'done' });
  if (change) onHistory?.({ before: change.current, after: { text: change.text, rev: change.rev }, ...(faceTurned ? { label: 'Fix face color' } : {}) });
  /* face color fixed (or why not): said once done, its Undo with it */
  const note = said.length ? { title: 'Face color', said: said[0] } : faceTurned && fixed ? { title: 'Face color fixed', said: 'Your skin is graded apart from the room', undo: 'Fix face color' } : {};
  return { clipId: anchor.id, source: original.src, revision: change?.rev ?? current.rev, modules, captions, restyled: true, ...(clean ? {} : { kept: 'edits' }), ...saved.report, ...note };
}

/** How far the matte of face color is made, told as the run's `matte` step. */
/* (the matte is the first 80% of it, the take's graded copy the rest: bakeTake) */
const matteProgress = (progress, fraction) => progress({ step: 'matte', status: 'running', fraction: 0.8 * fraction, message: `Fixing face color · ${Math.round(80 * fraction)}%` });

/**
 * Face color's picture, made before the film that shows it is written: one graded copy of the take (all of it, or the
 * part its clips play) by the clip's one LUT that grades the person apart, with the run's `signal` (its Stop stops it),
 * said as the last 20% of Fix face color. Every clip of the take then plays that copy from the first frame the film
 * shows (seekable.mjs gradeSoon finds it first): nothing is drawn by the LUT alone, nothing swaps in later. A clip whose
 * grade mixes nothing needs none. A copy that can't be made leaves the clips to their own copies, made as they play.
 */
async function bakeTake(root, clip, style, signal, progress) {
  const luts = chainOf(style ?? '');
  if (luts.length !== 1 || !await faceColored(root, style)) return false;
  const file = readable(root, clip.src), lut = readable(root, luts[0]);
  const range = gradeRange(clip.time ?? null);
  /* made before (face color on again, the take recut): nothing to do, nothing said */
  if (takeGraded(file, [lut], root, range ? [range.from, range.to] : null)) return false;
  const seconds = range ? range.to - range.from : (await probeVideo(file).catch(() => null))?.duration ?? 60;
  /* how far, by the time it has taken against what a copy of this many seconds takes (a quarter of them, about) */
  const began = Date.now(), expected = Math.max(4, seconds / 4) * 1000;
  const say = () => {
    const fraction = 0.8 + 0.19 * (1 - Math.exp(-(Date.now() - began) / expected));
    progress({ step: 'matte', status: 'running', fraction, message: `Fixing face color · ${Math.round(fraction * 100)}%` });
  };
  say();
  const ticking = setInterval(say, 1000);
  try { await takeCopy(file, [lut], root, { range, signal }); } finally { clearInterval(ticking); }
  signal?.throwIfAborted();
  return true;
}

async function apply(root, input, { progress = () => {}, signal, onHistory, staged, initialFilm, expectedRevision }) {
  signal?.throwIfAborted();
  const selection = await sourceOf(root, input, initialFilm);
  const { anchor, original, saved, film, current } = selection;
  if (expectedRevision && current.rev !== expectedRevision) throw new HttpError(409, 'The timeline changed before Auto cut. Your newer edit is safe.');
  const currentSound = soundSetting(current) ?? DEFAULT_SOUND;
  const previous = { ...DEFAULT_MODULES, ...saved?.modules, sound: currentSound };
  // The inspector or Undo may have replaced a mixed LUT since the last saved Auto settings.
  // Compare the explicit switch request with the grade on disk, just as getModules does.
  if (saved && typeof input.modules?.look?.faceColor === 'boolean') {
    previous.look = { ...previous.look, faceColor: Boolean(previous.look.on) && await faceColored(root, anchor.style) };
  }
  const patch = input.updateOnly && input.modules?.look?.on && !previous.look?.path
    ? await withLookFile(root, input.modules) : input.modules;
  const modules = mergeModules(previous, patch);
  const format = (text) => withSoundSetting(film, text, modules.sound);
  const same = (key) => JSON.stringify(previous[key]) === JSON.stringify(modules[key]);
  // A preset can resolve to the exact LUT already on disk. Only an explicit recut
  // may interpret identical settings as a request to build the timeline again.
  const unchanged = Object.keys(modules).every(same);
  if (input.updateOnly && !input.replaceEdits) {
    if (!saved) throw new HttpError(409, 'This cut is no longer on the timeline. Reopen Auto to choose a clip.');
    if (unchanged) return { ...saved.report, clipId: anchor.id, source: original.src, revision: current.rev, modules, restyled: true, unchanged: true };
  }
  // Rapid toggles can put audio and visual settings in a single patch.
  // Mix on the same working copy and commit both in one history entry.
  const updateAudio = same('sound') && same('sfx') ? null : async (value) => {
    const effects = await effectsStage(root, film, previous, modules, value, { progress, signal, clipId: anchor.id });
    return balanceStage(root, effects, modules.sound, progress, signal);
  };
  const ensureLoudness = async () => {
    if (modules.sound.on && (await film.readProjectSettings(root)).loudness == null) await film.patchProjectSettings(root, { loudness: -14 });
  };
  if (saved && !input.replaceEdits && updateAudio && Object.keys(modules).every((key) => key === 'sound' || key === 'sfx' || same(key))) {
    const value = await updateAudio(structuredClone(current.value));
    if (!same('sfx')) {
      const state = JSON.stringify({ ...saved, modules });
      const pointer = hash(state);
      for (const track of value.tracks) track.clips = track.clips.map((clip) => (clip.id === anchor.id ? { ...clip, attrs: { ...clip.attrs, [STATE]: pointer } } : clip));
      await writeProjectAsset(root, `${STORE}/${pointer}.json`, state, { exact: true });
    }
    const change = await film.changeProjectFilm(root, (_, latest) => {
      signal?.throwIfAborted();
      if (latest.rev !== current.rev) throw new HttpError(409, 'The film changed during Sound. Try again.');
      return { value };
    }, { format });
    onHistory?.({ before: change.current, after: { text: change.text, rev: change.rev } });
    await ensureLoudness();
    return { clipId: anchor.id, source: original.src, revision: change.rev, modules, ...saved.report };
  }
  const dressing = ['look', 'mirror', 'captions', 'sound', 'sfx'];
  let clean = false;
  if (saved) try { clean = observedFingerprint(film, current.value, anchor.id) === saved.fingerprint; }
  catch (error) { if (!(error instanceof HttpError)) throw error; }
  if (saved && !input.replaceEdits && !unchanged && Object.keys(modules).every((key) => dressing.includes(key) || same(key))) {
    const done = await restyle(root, selection, previous, modules, { progress, signal, onHistory, format, clean, updateAudio });
    if (updateAudio) await ensureLoudness();
    return done;
  }
  /* clips of the cut changed by hand: replaced only when the person says so (`replaceEdits`) */
  if (saved && !input.replaceEdits && !clean) {
    throw new HttpError(409, EDITED);
  }
  if (!Object.hasOwn(PACES, modules.cuts.pace)) throw new HttpError(400, 'Choose loose, natural or tight pace.');
  const loading = current.value && await loadingForRecut(root, film, current.value, anchor.id, input.replaceEdits);
  const base = loading ? { ...current, value: loading.value } : current;
  const liveAnchor = base.value?.tracks.flatMap((track) => track.clips).find((clip) => clip.id === anchor.id);
  const underlying = loading && !saved && liveAnchor ? liveAnchor : original;
  const buildOriginal = liveAnchor ? { ...underlying, at: liveAnchor.at ?? 0 } : underlying;
  const beforeClips = current.value ? ownedVideo(film, current.value, anchor.id, buildOriginal.src) : [];
  const hadFraming = beforeClips.some((clip) => framingModes.some((mode) => framing(clip, mode)));
  const build = { ...selection, original: buildOriginal, current: base };
  /* a cut made again with the same look keeps the grade on its clips as it is (never fitted again, nor changed by a
     newer fit); else the take is measured for the look while it is heard (a few seconds, once a take), and its matte
     begun when the look will need one */
  const kept = saved && modules.look.on && JSON.stringify(previous.look) === JSON.stringify(modules.look) ? chainOf(beforeClips[0]?.style ?? '') : [];
  const look = kept.length ? null : await readLook(root, modules.look);
  const taking = modules.look.on && look && !kept.length
    ? takeOf(root, film, original, signal, true, (fraction) => matteProgress(progress, fraction)).then((take) => {
      if (modules.look.faceColor && take?.matte && backgroundMixer(fittedLook(look, modules.look.strength, take).fit, take)) void take.matte();
      return take;
    }) : null;
  /* stopped before the look is reached: its measuring stopped too, never an unhandled rejection */
  taking?.catch(() => {});
  /* the cut so far on the timeline while the rest of the take is heard (a draft: never in the history, put back if the
     run does not finish); the last draft's revision is the one the finished cut replaces */
  let drafted = null;
  const onHeard = modules.cuts.on ? async ({ words, heard, length, from, media, quiet }) => {
    const edge = heard - 2;
    const planned = planCuts(words.filter((w) => w.end <= edge), length, { pace: modules.cuts.pace, quiet });
    const removed = planned.removed.filter((cut) => cut.end <= edge);
    if (!removed.length || loading || hadFraming) return null;
    const style = modules.mirror.on ? mirrored(film, original.style) : original.style;
    const value = makeFilm(build, { plan: cutPlan(length, removed), from, media }, style, null, modules.punch);
    /* the draft's first clip remembers the clip it was cut from, should the run end without putting it back */
    const first = value.tracks.flatMap((track) => track.clips).find((clip) => clip.id === original.id);
    if (first) first.attrs = { ...first.attrs, [DRAFT]: JSON.stringify(original) };
    const change = await film.changeProjectFilm(root, (_, latest) => (latest.rev !== (drafted?.rev ?? current.rev) ? null : { value }), { format })
      .catch(() => null);
    if (!change) return null;
    drafted = { rev: change.rev, value };
    return removed.reduce((t, cut) => Math.max(t, cut.end), 0) - removed.reduce((sum, cut) => sum + cut.end - cut.start, 0);
  } : null;
  /* the film as it was before the drafts; changed since by someone else (the chat, the person), only the drafts' own
     clips are put back, theirs kept */
  const putBack = async () => {
    if (!drafted || !current.value) return;
    /* the last draft still the film: the film as it was, to the byte (never written again from its value) */
    if (await film.restoreProjectFilmText(root, drafted.rev, current.text).then(() => true, () => false)) return;
    await film.changeProjectFilm(root, (_, latest) => {
      if (latest.rev === drafted.rev) return null;
      const value = latest.value && stepOnto(film.readFilmFile(film.filmHtml(drafted.value, current.text)).value, current.value, latest.value);
      return value ? { value } : null;
    }, { format }).catch(() => null);
  };
  try {
    return await finish();
  } catch (error) {
    await putBack();
    throw error;
  }
  async function finish() {
  const analyzed = await analyze(build, modules, { verify: input.verify !== false, progress, signal, onHeard: input.drafts === true ? onHeard : null });
  const previousCuts = [...(saved?.report?.restored_cuts ?? []), ...(saved?.report?.removed ?? [])];
  const keep = Array.isArray(modules.cuts.keep) ? keepIntervals(modules.cuts.keep, previousCuts) : null;
  const prepared = withKept(analyzed, keep);
  if (keep) modules.cuts.keep = keepIntervals(keep, prepared.report.restored_cuts ?? []);
  let style = modules.mirror.on ? mirrored(film, original.style) : original.style;
  if (modules.look.on && kept.length) {
    style = withChain(style, kept);
    await keptMatte(root, film, original, kept, signal, progress);
    progress({ step: 'look', status: 'skipped', reason: 'unchanged' });
  } else if (modules.look.on) style = await stage(progress, 'look', async () => lookStyle(root, style, modules.look, look, await taking,
    (message) => progress({ step: 'look', status: 'running', message })), { look: lookId(modules.look) });
  else progress({ step: 'look', status: 'skipped', reason: 'disabled' });
  /* face color as the grade has it (an older cut's look mixed by itself; one the take could not fix): the switch says so */
  modules.look = { ...modules.look, faceColor: modules.look.on && await faceColored(root, style) };
  if (modules.look.faceColor && await bakeTake(root, buildOriginal, style, signal, progress)) progress({ step: 'matte', status: 'done' });
  let captions = null;
  /* the same cut and the same caption settings: the captions there now are kept as they are (a word the person fixed
     in them stays fixed), never written again from what was heard */
  const ownCaptions = base.value?.tracks.find((track) => track.captions && track.attrs?.[OWNER] === anchor.id)?.captions?.src;
  const sameCut = saved && JSON.stringify(saved.report?.removed ?? null) === JSON.stringify(prepared.report?.removed ?? null);
  const unchangedCaptions = modules.captions.on && ownCaptions && sameCut && JSON.stringify(previous.captions) === JSON.stringify(modules.captions);
  let value = makeFilm(build, prepared, style, unchangedCaptions ? ownCaptions : null, modules.punch);
  if (loading) await carryLoading(root, film, value, anchor.id, loading.edit, prepared.media.duration);
  const rebuilt = ownedVideo(film, value, anchor.id, buildOriginal.src);
  if (hadFraming) carryFraming(film, current.value, value, beforeClips, rebuilt);
  if (unchangedCaptions) {
    captions = value.tracks.find((track) => track.captions && track.attrs?.[OWNER] === anchor.id)?.captions?.src;
    progress({ step: 'captions', status: 'skipped', reason: 'unchanged' });
  } else if (modules.captions.on && prepared.analysis.words?.length) {
    captions = await stage(progress, 'captions', async () => {
      const text = timelineCaptionVtt(film, rebuilt, prepared.analysis.words, prepared.from, prepared.report.duration_before, modules.captions.style, modules.captions);
      return text ? writeProjectAsset(root, `captions/autocut-${hash(text)}.vtt`, text) : null;
    }, { message: `Writing captions for ${prepared.analysis.words.length.toLocaleString('en')} words` });
    if (captions) value.tracks.unshift({ clips: [], attrs: { [OWNER]: anchor.id }, captions: { kind: 'captions', src: captions, label: 'Auto Cut' } });
  } else progress({ step: 'captions', status: 'skipped', reason: modules.captions.on ? 'no-speech' : 'disabled' });
  const { analysis, report } = prepared;
  let broll = [], pending = [];
  const previousBroll = current.value?.tracks.find((track) => track.attrs?.[BROLL_OWNER] === anchor.id);
  const reuseBroll = saved?.brollApplied === true && saved.analysis?.signature === analysis.signature
    && JSON.stringify(saved?.report?.removed) === JSON.stringify(report.removed)
    && JSON.stringify(saved?.modules?.broll) === JSON.stringify(modules.broll);
  if (modules.broll.on && reuseBroll) {
    broll = current.value.tracks.flatMap((track) => track.clips.filter((clip) =>
      isAutoBroll(track, clip, anchor.id) && !brollOccupied(value, clip.at ?? 0, (clip.at ?? 0) + clip.time[1] - clip.time[0])));
    mountBroll(value, broll, anchor.id, previousBroll);
    progress({ step: 'broll', status: 'skipped', reason: 'unchanged' });
  } else if (modules.broll.on && modules.broll.sources.length && analysis.words?.length) {
    ({ clips: broll, pending } = await stage(progress, 'broll', () => autoBroll(root, value, buildOriginal, prepared, modules.broll, {
      signal, staged, report: (message) => progress({ step: 'broll', status: 'skipped', reason: message }),
    })));
    mountBroll(value, broll, anchor.id, previousBroll);
  } else progress({ step: 'broll', status: 'skipped', reason: modules.broll.on ? 'no-speech-or-sources' : 'disabled' });
  const state = JSON.stringify({ version: 1, original: saved?.original ?? buildOriginal, modules, analysis, report, ...(modules.broll.on ? { brollApplied: true } : {}), fingerprint: observedFingerprint(film, value, anchor.id) });
  const pointer = hash(state);
  const row = value.tracks.flatMap((track) => track.clips).find((clip) => clip.id === anchor.id);
  row.attrs = { ...row.attrs, [STATE]: pointer };
  /* a clip the run left as it was (the same piece of the same file: a caption, mirror or look change) keeps its mix */
  if (current.value) {
    const prior = new Map(current.value.tracks.flatMap((track) => track.clips.map((clip) => [clip.id, clip])));
    for (const track of value.tracks) track.clips = track.clips.map((clip) => {
      const before = prior.get(clip.id);
      const marker = before?.attrs?.['data-sound-mix'];
      if (!marker || clip.src !== before.src || clip.volume === 0
          || JSON.stringify(clip.time) !== JSON.stringify(before.time)) return clip;
      const { lanes } = film.clipAudio(clip);
      const duck = film.clipAudio(before).lanes['auto-duck'];
      if (duck) lanes['auto-duck'] = duck;
      return film.withAudioLanes({ ...clip, volume: before.volume, attrs: { ...clip.attrs, 'data-sound-mix': marker } }, lanes);
    });
  }
  value = await effectsStage(root, film, previous, modules, value, { progress, signal, recut: true, clipId: anchor.id });
  /* the sound balanced again only when what is heard changed (a new cut, the Sound setting, the effects): a caption
     style, the mirror or the look leaves the mix as it is, at once */
  if (current.value && soundSignature(film, value, modules.sound) === soundSignature(film, current.value, currentSound)) {
    progress({ step: 'sound', status: 'skipped', reason: 'unchanged' });
  } else value = await balanceStage(root, value, modules.sound, progress, signal);
  signal?.throwIfAborted();
  progress({ step: 'write', status: 'running' });
  // Publish the immutable state and assets first. The film revision is the only pointer to the active configuration.
  await writeProjectAsset(root, `${STORE}/${pointer}.json`, state, { exact: true });
  const change = await publishBrollAssets(root, pending, () => film.changeProjectFilm(root, (_, latest) => {
    signal?.throwIfAborted();
    if (latest.rev !== (drafted?.rev ?? current.rev)) throw new HttpError(409, 'The film changed during Auto Cut. Run it again on the current edit.');
    if (!drafted && format(film.filmHtml(value, current.text)) === latest.text) return null;
    return { value };
  }, { format }));
  /* one step in the history, from the film as it was before the run (the drafts between are not steps) */
  if (change) onHistory?.({ before: drafted ? { text: current.text, rev: current.rev } : change.current, after: { text: change.text, rev: change.rev } });
  progress({ step: 'write', status: 'done' });
  if (modules.sound.on && (await film.readProjectSettings(root)).loudness == null) await film.patchProjectSettings(root, { loudness: -14 });
  return { clipId: anchor.id, source: original.src, revision: change?.rev ?? current.rev, modules, captions, broll: broll.map((clip) => clip.id), ...report };
  }
}
export const __fingerprintForTest = fingerprint;
