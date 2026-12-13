import { createHash } from 'node:crypto';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fingerprint, held } from 'promptcut/kernel/media-fingerprint';
import { audioChannels, knowAudioChannels, mix, soundIndex, soundSources } from 'promptcut/kernel/media-tools';
import { fileOf } from 'promptcut/kernel/media-links';
import { loudnessOf } from 'promptcut/kernel/server/derived';
import { clipAudio, clipSounds, clipSpan, kindOf, srcHref, voiceEdits, withAudioLanes } from '../lib/film-doc.mjs';
import { mediaFacts } from '../lib/host.mjs';
import { applyMixGain, handSetGain, MIX_GAIN, planMix } from '../lib/sound-mix.mjs';
import { audioFFmpeg, audioInput, WAV } from './sound-dsp.mjs';
import { hearRole } from './sound-kind.mjs';
import { projectSoundRoles } from './sound-library.mjs';
import { projectCache } from './project-cache.mjs';

const measured = new Map();
/* what each clip measured and what each dropped file was heard to be, kept in the project (`.promptcut/cache`), so a
   film is not measured clip by clip again each time the app opens */
const kept = projectCache('sound-measure.json', () => ({ levels: {}, roles: {} }), (store) => {
  /* the newest 4000 levels kept */
  const levels = Object.entries(store.levels);
  if (levels.length > 4000) store.levels = Object.fromEntries(levels.slice(-4000));
});
const keyOf = (key) => createHash('sha1').update(key).digest('hex');
const keptFor = (root) => kept.open(root);
const keep = (root) => kept.save(root);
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

const METER = 'ebur128=peak=true';
/** Levels (and, for a voice, its speech) from an ebur128 log. */
function levelsOf(log, length, voice) {
  const levels = loudnessOf(log);
  return { ...levels, ...(voice ? { speech: speechIn(log, levels.lufs, length) } : {}) };
}
/** The sounds of `inputs` a meter can hear (a silent video's has none). */
async function audible(inputs) {
  await knowAudioChannels(inputs);
  return inputs.filter(({ file, stream }) => audioChannels(file, stream) > 0);
}
/** One plain trim of one file, at the start, at its own speed, with nothing on it: read straight from the file. */
const plain = (clips) => clips.length === 1 && clips[0].at === 0 && clips[0].speed === 1 && !clips[0].reverse && !clips[0].fade && !clips[0].gains?.length;

async function measure(inputs, length, voice) {
  const clips = await audible(inputs);
  if (!clips.length) return {};
  const [only] = clips;
  let log;
  if (plain(clips)) {
    const { input, map, format } = audioInput(only.file, only.stream, only.from, only.to);
    log = await audioFFmpeg([...input, ...map, '-af', `${format},${METER}`, '-f', 'null', '-']);
  } else {
    const folder = await mkdtemp(join(tmpdir(), 'promptcut-mix-measure-'));
    try {
      const wav = join(folder, 'clip.wav');
      await mix(clips, length, wav, WAV);
      log = await audioFFmpeg(['-i', wav, '-af', METER, '-f', 'null', '-']);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  }
  return levelsOf(log, length, voice);
}

/* plain trims metered in one ffmpeg, each through its own named meter (the same filters, the same numbers, as one at
   a time): a film cut into many trims of a few files is not an ffmpeg started per trim */
const TOGETHER = 12;
/** Each meter's lines of a log, by its number. */
function metersOf(log) {
  const meters = new Map();
  let at = null;
  for (const line of log.split('\n')) {
    const named = /^\[ebur128@m(\d+) @ [^\]]*\]\s?(.*)$/.exec(line);
    if (named) {
      at = Number(named[1]);
      if (!meters.has(at)) meters.set(at, []);
      meters.get(at).push(named[2]);
    } else if (at != null && /^(\s|$)/.test(line)) meters.get(at).push(line); // its summary
    else at = null;
  }
  return meters;
}
/** `jobs` ({ clip, length, voice }, each a plain trim) metered together; a run or a meter that fails is metered alone. */
async function measureTogether(jobs) {
  if (jobs.length === 1) return [null];
  const input = [], graph = [], output = [];
  jobs.forEach(({ clip }, i) => {
    const { input: own, format } = audioInput(clip.file, clip.stream, clip.from, clip.to);
    input.push(...own);
    graph.push(`[${i}:a:${soundIndex(clip.stream)}]${format},${METER.replace('ebur128', `ebur128@m${i}`)}[m${i}]`);
    output.push('-map', `[m${i}]`, '-f', 'null', '-');
  });
  const meters = await audioFFmpeg([...input, '-filter_complex', graph.join(';'), ...output]).then(metersOf, () => new Map());
  return jobs.map(({ length, voice }, i) => {
    const log = meters.get(i)?.join('\n');
    return log?.includes('Summary:') ? levelsOf(log, length, voice) : null;
  });
}

/** `work` on each of `items`, at most `limit` at once, the answers in order; the first failure once all have settled. */
async function inTurn(items, limit, work, signal) {
  const answers = new Array(items.length);
  let next = 0, failure = null;
  const worker = async () => {
    while (next < items.length && !failure) {
      const i = next++;
      try {
        signal?.throwIfAborted();
        answers[i] = await work(items[i], i);
      } catch (error) { failure ??= { error }; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  if (failure) throw failure.error;
  return answers;
}

/** A clip's file name, as the person knows it. */
const nameOf = (clip) => { try { return decodeURIComponent(String(clip.src ?? '').split(/[\\/]/).pop() || 'a clip'); } catch { return 'a clip'; } };

/**
 * Plan against the actual trims and dialogue patches the film plays. Returns null for a no-op.
 * `options.onStep(message)` says what it is on when that takes a moment (hearing what a dropped file is, measuring a
 * clip not measured before); `options.onChanges(changes)` gets each clip it set: its name, what it is (voice, music, an
 * effect), its volume before and after, and whether it now dips under the voice. `options.onMeasurements(rows, identities)` gets
 * what each clip it weighed measured, before it plans, set or not: `{ id, name, role, heard, fixed, at, length, volume,
 * lufs, peak, fresh }`, with `speech` (the clip's talking, [start, end] clip seconds) for a voice and `trim` for an
 * effect trimmed by its placer; `lufs`/`peak` null when it could not tell, `fresh` when measured now, not kept.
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
  /* a file's facts once a balance, however many trims of it there are */
  const factsOf = new Map();
  const facts = (file) => {
    if (!factsOf.has(file)) factsOf.set(file, Promise.all([mediaFacts(file), knowAudioChannels([file], signal)]).then(([info]) => info));
    return factsOf.get(file);
  };
  /* the clips nothing named, by what they were heard to be */
  const heard = new Map();
  /* what a clip plays and the key its levels are kept by, or null when it plays nothing to measure */
  async function prepare({ clip, role, fixed }) {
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
    const known = await facts(source.file);
    if (!known?.audio) return null;
    let span;
    try { span = clipSpan(clip, known.duration, clip.id); }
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
    const trim = Number(clip.attrs?.['data-sfx-trim']);
    return { key, disk: keyOf(key), inputs, voice, name: nameOf(clip),
      row: { id: clip.id, role, fixed, at: clip.at ?? 0, length: span.length, volume: clip.volume, ...(trim ? { trim } : {}) } };
  }
  const prepared = (await inTurn(sources, 4, prepare, signal)).filter(Boolean);
  /* what is not measured yet, once each; kept as asked before anything waits, so a balance meanwhile waits on it too */
  const jobs = [];
  for (const item of prepared) {
    const { key, disk } = item;
    if (!measured.has(key) && store.levels[disk]) measured.set(key, Promise.resolve(store.levels[disk]));
    if (!measured.has(key)) {
      const job = { ...item, ...Promise.withResolvers() };
      void job.promise.then((levels) => { store.levels[disk] = levels; store.dirty = true; }, () => measured.delete(key));
      measured.set(key, job.promise);
      if (measured.size > 4096) measured.delete(measured.keys().next().value);
      jobs.push(job);
    }
    item.levels = measured.get(key);
  }
  const fresh = jobs.length;
  if (fresh) {
    try {
      await knowAudioChannels(jobs.flatMap((job) => job.inputs), signal);
      const plainJobs = [], loose = [];
      for (const job of jobs) {
        const clips = job.inputs.filter(({ file, stream }) => audioChannels(file, stream) > 0);
        if (clips.length && plain(clips)) plainJobs.push({ ...job, clip: clips[0] });
        else loose.push([job]);
      }
      const tasks = [];
      const size = Math.min(TOGETHER, Math.ceil(plainJobs.length / 4));
      for (let i = 0; i < plainJobs.length; i += size) tasks.push(plainJobs.slice(i, i + size));
      tasks.push(...loose);
      const pendingKeys = new Set(jobs.map(job => job.key));
      const ready = prepared.filter(item => !pendingKeys.has(item.key)).length;
      let started = 0;
      await inTurn(tasks, 4, async (task) => {
        started += task.length;
        onStep(sources.length <= 3 ? `Checking ${task.map((job) => job.name).join(', ')}` : `${Math.min(sources.length, ready + started)} of ${sources.length} clips`);
        const levels = await measureTogether(task.map(({ clip, row, voice }) => ({ clip, length: row.length, voice })));
        // Keep the four-worker ceiling even on ffmpeg versions without named meters.
        for (const [i, job] of task.entries()) {
          signal?.throwIfAborted();
          if (levels[i]) job.resolve(levels[i]);
          else await measure(job.inputs, job.row.length, job.voice).then(job.resolve, job.reject);
        }
      }, signal);
    } finally {
      /* none left waiting (a stop part way): asked again next time */
      const stopped = signal?.aborted ? signal.reason : new Error('not measured');
      for (const job of jobs) job.reject(stopped);
    }
  }
  const rows = [];
  for (const item of prepared) rows.push({ ...item.row, ...await item.levels });
  if (typeof options?.onMeasurements === 'function') {
    const measuredNow = new Set(jobs.map((job) => job.key));
    options.onMeasurements(rows.map((row, i) => ({ id: row.id, name: prepared[i].name, role: row.role, heard: heard.has(row.id),
      fixed: Boolean(row.fixed), at: row.at, length: row.length, volume: row.volume ?? 1, lufs: row.lufs ?? null, peak: row.peak ?? null,
      ...(row.speech ? { speech: row.speech.map(([a, b]) => [a, b]) } : {}), ...(row.trim ? { trim: row.trim } : {}),
      fresh: measuredNow.has(prepared[i].key) })), prepared.map(item => item.disk));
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
