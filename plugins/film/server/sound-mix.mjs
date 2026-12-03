import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fingerprint, held } from 'promptcut/kernel/media-fingerprint';
import { audioChannels, knowAudioChannels, mix, soundSources } from 'promptcut/kernel/media-tools';
import { fileOf } from 'promptcut/kernel/media-links';
import { loudnessOf } from 'promptcut/kernel/server/derived';
import { clipAudio, clipSounds, clipSpan, kindOf, srcHref, voiceEdits, withAudioLanes } from '../lib/film-doc.mjs';
import { mediaFacts } from '../lib/host.mjs';
import { applyMixGain, handSetGain, planMix } from '../lib/sound-mix.mjs';
import { audioFFmpeg, audioInput, WAV } from './sound-dsp.mjs';
import { hearRole } from './sound-kind.mjs';
import { projectSoundRoles } from './sound-library.mjs';

const measured = new Map();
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

/** Plan against the actual trims and dialogue patches the film plays. Returns null for a no-op. */
export async function balanceSound(root, value, options, signal) {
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
  const sources = value.tracks.flatMap((track) => track.hidden || track.muted ? [] : track.clips.flatMap((clip) => {
    const kind = kindOf(clip);
    if (clip.disabled || clip.volume === 0 || !['sound', 'video'].includes(kind)) return [];
    /* a video's own sound is the talking; an audio file nothing names is heard in row() */
    const role = roleOf(clip, track) ?? (kind === 'video' ? 'voice' : undefined);
    const fixed = track.locked || clip.attrs?.['data-locked'] === 'true' || handSetGain(clip);
    return role === undefined || role === 'voice' || role === 'dialogue' || !fixed && ['music', 'sfx'].includes(role) ? [{ clip, role, fixed }] : [];
  }));
  const identities = new Map();
  async function row({ clip, role, fixed }) {
    const source = await media(clip.src);
    if (!source) return null;
    /* dropped on the timeline with nothing to say what it is: an effect, music or a voice, by how it sounds */
    role ??= await hearRole(source.file, source.version).catch(() => 'voice');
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
    if (!measured.has(key)) {
      const task = measure(inputs, span.length, voice);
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
  signal?.throwIfAborted();
  const plan = planMix(rows, options);
  let changed = false;
  const tracks = value.tracks.map((track) => ({ ...track, clips: track.clips.map((clip) => {
    const level = plan.get(clip.id);
    const next = level ? applyMixGain(clip, level) : clip;
    changed ||= next !== clip;
    return next;
  }) }));
  return changed ? { ...value, tracks } : null;
}
