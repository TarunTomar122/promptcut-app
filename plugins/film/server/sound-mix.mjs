import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fingerprint, held } from 'promptcut/kernel/media-fingerprint';
import { audioChannels, knowAudioChannels, mix, soundSources } from 'promptcut/kernel/media-tools';
import { fileOf } from 'promptcut/kernel/media-links';
import { loudnessOf } from 'promptcut/kernel/server/derived';
import { clipAudio, clipSounds, clipSpan, kindOf, srcHref, voiceEdits, withAudioLanes } from '../lib/film-doc.mjs';
import { mediaFacts } from '../lib/host.mjs';
import { applyMixGain, handSetGain, MIX_GAIN, planMix } from '../lib/sound-mix.mjs';
import { audioFFmpeg, audioInput, WAV } from './sound-dsp.mjs';
import { hearRole } from './sound-kind.mjs';
import { projectSoundRoles } from './sound-library.mjs';

const measured = new Map();
/* what each clip measured and what each dropped file was heard to be, kept in the project (`.promptcut/cache`), so a
   film is not measured clip by clip again each time the app opens */
const kept = new Map();
const keptFile = (root) => join(root, '.promptcut', 'cache', 'sound-measure.json');
const keyOf = (key) => createHash('sha1').update(key).digest('hex');
function keptFor(root) {
  if (!kept.has(root)) {
    kept.set(root, readFile(keptFile(root), 'utf8').then((text) => {
      const got = JSON.parse(text);
      return got?.version === 1 ? { levels: got.levels ?? {}, roles: got.roles ?? {}, dirty: false } : null;
    }).catch(() => null).then((got) => got ?? { levels: {}, roles: {}, dirty: false }));
    if (kept.size > 32) kept.delete(kept.keys().next().value);
  }
  return kept.get(root);
}
async function keep(root) {
  const store = await keptFor(root);
  if (!store.dirty) return;
  store.dirty = false;
  /* the newest 4000 levels kept */
  const levels = Object.entries(store.levels);
  if (levels.length > 4000) store.levels = Object.fromEntries(levels.slice(-4000));
  const file = keptFile(root), part = `${file}.${process.pid}.part`;
  await mkdir(join(root, '.promptcut', 'cache'), { recursive: true });
  await writeFile(part, JSON.stringify({ version: 1, levels: store.levels, roles: store.roles }));
  await rename(part, file);
}
const href = (src) => '/' + srcHref(src).replace(/^\//, '');

function speechIn(log, lufs, length) {
  if (!Number.isFinite(lufs)) return [];
  const gate = Math.max(-65, lufs - 15);
  const spans = [];
  let start = null, end = 0;
  for (const [, t, m] of log.matchAll(/\bt:\s*([\d.]+)\s+TARGET:.*?\bM:\s*(-?[\d.]+|-inf)/g)) {
    const time = Math.min(Number(t), length);
    if (Number(m) >= gate) {
      start ??= Math.max(0, time - 0.4);
      end = time;
    } else if (start != null) {
      spans.push([start, end]);
      start = null;
    }
  }
  if (start != null) spans.push([start, end]);
  return spans;
}

async function measure(inputs, length, voice) {
  await knowAudioChannels(inputs);
  const clips = inputs.filter(({ file, stream }) => audioChannels(file, stream) > 0);
  if (!clips.length) return {};
  const [only] = clips;
  const meter = 'ebur128=peak=true';
  let log;
  if (clips.length === 1 && only.at === 0 && only.speed === 1 && !only.reverse && !only.fade && !only.gains?.length) {
    const { input, map, format } = audioInput(only.file, only.stream, only.from, only.to);
    log = await audioFFmpeg([...input, ...map, '-af', `${format},${meter}`, '-f', 'null', '-']);
  } else {
    const folder = await mkdtemp(join(tmpdir(), 'promptcut-mix-measure-'));
    try {
      const wav = join(folder, 'clip.wav');
      await mix(clips, length, wav, WAV);
      log = await audioFFmpeg(['-i', wav, '-af', meter, '-f', 'null', '-']);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  }
  const levels = loudnessOf(log);
  return { ...levels, ...(voice ? { speech: speechIn(log, levels.lufs, length) } : {}) };
}

/** A clip's file name, as the person knows it. */
const nameOf = (clip) => { try { return decodeURIComponent(String(clip.src ?? '').split(/[\\/]/).pop() || 'a clip'); } catch { return 'a clip'; } };

/**
 * Plan against the actual trims and dialogue patches the film plays. Returns null for a no-op.
 * `options.onStep(message)` says what it is on when that takes a moment (hearing what a dropped file is, measuring a
 * clip not measured before); `options.onChanges(changes)` gets each clip it set: its name, what it is (voice, music, an
 * effect), its volume before and after, and whether it now dips under the voice.
 */
export async function balanceSound(root, value, options, signal) {
  const onStep = typeof options?.onStep === 'function' ? options.onStep : () => {};
  const store = await keptFor(root);
  const files = new Map();
  function media(src) {
    if (!files.has(src)) files.set(src, (async () => {
      const file = fileOf(root, '', href(src));
      const info = await stat(file).catch(() => null);
      return info?.isFile() && held(info) ? { file, version: [info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs] } : null;
    })());
    return files.get(src);
  }
  const roleOf = projectSoundRoles({ guess: false });
  /* the films' pictures: a sound playing one of their files is that picture's own sound (the cut's audio of the
     talking head), the talking, never heard as music for a phone's hum or a room's bass */
  const fileOfSrc = (src) => String(src ?? '').split('#')[0];
  const pictures = new Set(value.tracks.flatMap((track) => track.clips.filter((clip) => kindOf(clip) === 'video').map((clip) => fileOfSrc(clip.src))));
  /* a picture's own sound an earlier balance marked as music (its mark, its level the balance's): a voice again, unmarked */
  const unmark = new Set();
  const sources = value.tracks.flatMap((track) => track.hidden || track.muted ? [] : track.clips.flatMap((clip) => {
    const kind = kindOf(clip);
    if (clip.disabled || clip.volume === 0 || !['sound', 'video'].includes(kind)) return [];
    const own = kind === 'sound' && pictures.has(fileOfSrc(clip.src));
    let named = roleOf(clip, track);
    if (own && named === 'music' && clip.attrs?.['data-sound-role'] === 'music' && clip.attrs?.[MIX_GAIN] && clip.attrs?.['data-sound-manual'] !== 'true') {
      named = undefined;
      if (clip.id != null) unmark.add(clip.id);
    }
    /* a video's own sound is the talking; an audio file nothing names is heard in row() */
    const role = named ?? (kind === 'video' || own ? 'voice' : undefined);
    const fixed = track.locked || clip.attrs?.['data-locked'] === 'true' || handSetGain(clip);
    return role === undefined || role === 'voice' || role === 'dialogue' || !fixed && ['music', 'sfx'].includes(role) ? [{ clip, role, fixed }] : [];
  }));
  const identities = new Map();
  /* the clips nothing named, by what they were heard to be */
  const heard = new Map();
  let fresh = 0;
  async function row({ clip, role, fixed }) {
    const source = await media(clip.src);
    if (!source) return null;
    /* dropped on the timeline with nothing to say what it is: an effect, music or a voice, by how it sounds */
    if (role === undefined) {
      const known = keyOf(JSON.stringify([source.file, source.version]));
      role = store.roles[known];
      if (!role) {
        onStep(`Listening to ${nameOf(clip)}`);
        role = await hearRole(source.file, source.version).catch(() => null);
        if (role) { store.roles[known] = role; store.dirty = true; }
        role ??= 'voice';
      }
      heard.set(clip.id, role);
    }
    const voice = role === 'voice' || role === 'dialogue';
    if (fixed && !voice) return null;
    const facts = await mediaFacts(source.file);
    if (!facts?.audio) return null;
    let span;
    try { span = clipSpan(clip, facts.duration, clip.id); }
    catch { return null; } // A missing or stale trim should not stall the other clips.
    if (span.length <= 0) return null;
    const edit = voiceEdits(clip);
    let patches = [];
    if (edit) {
      if (!identities.has(source.file)) identities.set(source.file, fingerprint(source.file).catch(() => null));
      if (await identities.get(source.file) === edit.identity) {
        patches = (await Promise.all(edit.regions.map(async (patch) => await media(patch.src) ? patch : null))).filter(Boolean);
      }
    }
    const { lanes } = clipAudio(clip);
    // Measure at unity without the mixer’s own envelope. Keep other gain lanes and fade timing.
    if (!fixed) delete lanes['auto-duck'];
    const sounds = clipSounds(withAudioLanes(clip, lanes), span, 0, 1, patches);
    const inputs = soundSources(root, '', sounds.map((sound) => ({ ...sound, src: href(sound.src) })), 0);
    if (!inputs.length) return null;
    const versions = await Promise.all(sounds.map(({ src }) => media(src)));
    const key = JSON.stringify([inputs, versions, voice]);
    const disk = keyOf(key);
    if (!measured.has(key) && store.levels[disk]) measured.set(key, Promise.resolve(store.levels[disk]));
    if (!measured.has(key)) {
      fresh++;
      onStep(sources.length <= 3 ? `Checking ${nameOf(clip)}` : `${Math.min(sources.length, rows.length + fresh)} of ${sources.length} clips`);
      const task = measure(inputs, span.length, voice);
      void task.then((levels) => { store.levels[disk] = levels; store.dirty = true; }, () => {});
      measured.set(key, task);
      void task.catch(() => measured.delete(key));
      if (measured.size > 4096) measured.delete(measured.keys().next().value);
    }
    return { id: clip.id, role, fixed, at: clip.at ?? 0, length: span.length, volume: clip.volume, ...await measured.get(key) };
  }
  const rows = [];
  for (let i = 0; i < sources.length; i += 4) {
    signal?.throwIfAborted();
    const batch = await Promise.allSettled(sources.slice(i, i + 4).map(row));
    for (const item of batch) {
      if (item.status === 'fulfilled' && item.value) rows.push(item.value);
      else if (item.status === 'rejected') throw item.reason;
    }
  }
  if (fresh || store.dirty) await keep(root).catch(() => {});
  signal?.throwIfAborted();
  const plan = planMix(rows, options);
  const roles = new Map(rows.map((row) => [row.id, row.role]));
  const changes = [];
  const tracks = value.tracks.map((track) => ({ ...track, clips: track.clips.map((clip) => {
    const level = plan.get(clip.id);
    const set = level ? applyMixGain(clip, level) : clip;
    /* music or an effect it heard and set a level for is marked as that (`data-sound-role`, as a role picked by hand
       is), so the timeline names its track Music, not a second Voice; an undo of the balance takes the mark back too */
    const as = set !== clip && clip.id != null ? heard.get(clip.id) ?? roles.get(clip.id) : undefined;
    const marked = clip.attrs?.['data-sound-role'] || track.attrs?.['data-sound-role'];
    let next = !marked && (as === 'music' || as === 'sfx') ? { ...set, attrs: { ...set.attrs, 'data-sound-role': as } } : set;
    if (unmark.has(clip.id)) {
      const { 'data-sound-role': _wrong, ...attrs } = next.attrs ?? {};
      next = { ...next, attrs };
    }
    if (next !== clip) changes.push({ id: clip.id, name: nameOf(clip), role: roles.get(clip.id) ?? 'voice', from: clip.volume ?? 1, to: next.volume ?? 1, ducked: Boolean(level?.duck) });
    return next;
  }) }));
  if (changes.length) options?.onChanges?.(changes);
  return changes.length ? { ...value, tracks } : null;
}
