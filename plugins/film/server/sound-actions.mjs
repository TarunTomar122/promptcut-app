import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, extname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fingerprint } from 'promptcut/kernel/media-fingerprint';
import { SOURCE_SUFFIX, readAssetSource } from 'promptcut/kernel/server/asset-sources';
import { writeAtomic } from 'promptcut/kernel/server/atomic';
import { projectFiles } from 'promptcut/kernel/server/folder-files';
import { inside } from 'promptcut/kernel/server/files';
import { readTranscript } from 'promptcut/kernel/server/transcripts';
import { mixLoudness } from 'promptcut/kernel/server/derived';
import { dbGain, gainAt } from 'promptcut/kernel/sound-engine';
import { audioClips, fileOf, mix, open } from '../lib/shared.mjs';
import { clipAudio, clipFade, clipSounds, clipSpan, fittedFade, kindOf, readFilm, sliceAudioCurve, srcHref,
  voiceEdits, withAudioLanes } from '../lib/film-doc.mjs';
import { MIX_GAIN } from '../lib/sound-mix.mjs';
import { loudnessOf } from '../lib/loudness.mjs';
import { selectionClips } from '../lib/render-ranges.mjs';
import { mediaFacts } from '../lib/host.mjs';
import { changeProjectFilm, readProjectFilm } from './film.mjs';
import { musicCandidates, projectSoundRoles, publicSound, sfxLibrary } from './sound-library.mjs';
import { audioFFmpeg, audioInput, decodePcm, denoiseFor, duckCurve, JOIN, loopFit, loopMusic, ms, noiseFloor, quietestStretch,
  STEREO, validateCues, voiceFilters, WAV } from './sound-dsp.mjs';
import { keepHeard, listenSfx } from './sfx-listen.mjs';
import { chooseSounds, findMoments, sparseMoments } from './sfx-auto.mjs';
import { findOnline } from './sfx-online.mjs';

const DIALOGUE = 'voice';
const VOICE_DIR = 'assets/audio/vo/processed';
const RETIRED_WAIT = 24 * 60 * 60 * 1000;
const speechRanges = (spans, from, to) => spans.map(([a, b]) => ({ from: Math.max(from, a), to: Math.min(to, b) })).filter((x) => x.to > x.from);
const soundKind = (clip) => ['sound', 'video'].includes(kindOf(clip));
const idFor = (name) => `${name}-${randomUUID().slice(0, 12)}`;
const quiet = { lufs: null, peak: null };
const overlaps = (row, from, to) => row.at < to && row.end > from;
const seconds = (value) => Number.isFinite(value) && value >= 0;
const href = (src) => '/' + srcHref(src).replace(/^\//, '');

/** What is heard in a film (its value), as a key: each sounding clip and its track's mute (titles, pictures, looks left out). */
const heardKey = (value) => JSON.stringify((value?.tracks ?? []).flatMap((track) => (track.clips ?? []).filter((clip) => soundKind(clip))
  .map((clip) => [track.hidden, track.muted, clip.id, clip.src, clip.at, clip.time, clip.speed, clip.reverse, clip.volume, clip.disabled,
    clip.overrides, clip.attrs?.['data-audio-gain'], clip.attrs?.['data-voice-edits']])));

/** The film's sounding clips and range; `given`: that film value (one not written yet) instead of the project's. */
async function load(root, input, given) {
  const film = given ? { ...readFilm(given), value: given, rev: null } : await readProjectFilm(root);
  if (!film.doc) throw new Error(film.problems.join('\n'));
  const files = new Map();
  let duration = 0, unknown = false;
  const rows = [];
  const identities = new Map();
  const roleOf = projectSoundRoles();
  for (const [index, track] of film.doc.tracks.entries()) {
    for (const clip of track.clips ?? []) {
      const at = clip.at ?? 0;
      const kind = kindOf(clip);
      let facts;
      if (soundKind(clip)) {
        if (!files.has(clip.src)) files.set(clip.src, await mediaFacts(fileOf(root, '', href(clip.src))));
        facts = files.get(clip.src);
      }
      if (!facts?.duration && clip.time?.length !== 2) { if (!track.hidden) unknown = true; continue; }
      const span = clipSpan(clip, facts?.duration, clip.id);
      const end = at + span.length;
      if (!track.hidden) duration = Math.max(end, duration);
      if (!soundKind(clip)) continue;
      const role = roleOf(clip, track);
      const edit = voiceEdits(clip);
      let regions = [];
      if (edit && facts?.audio) {
        if (!identities.has(clip.src)) identities.set(clip.src, audioIdentity(root, clip.src));
        if (await identities.get(clip.src) === edit.identity) {
          const available = await Promise.all(edit.regions.map(async (r) => await existsAudio(root, r.src) ? r : null));
          regions = available.filter(Boolean);
        }
      }
      rows.push({ clip, track, index, at, end, role, facts, span, kind, regions,
        volume: track.hidden || track.muted || clip.disabled ? 0 : (clip.volume ?? 1) });
    }
  }
  if (unknown) {
    const preview = await open(root);
    try { duration = preview.film.meta.duration ?? duration; } finally { await preview.close(); }
  }
  const from = ms(input.start ?? 0), to = ms(input.end ?? duration);
  if (!seconds(from) || !seconds(to) || to <= from || to > duration + 0.001) {
    throw new Error('Use an increasing start/end range in film seconds, inside the film.');
  }
  return { root, rev: film.rev, heard: heardKey(film.value), doc: film.doc, rows, from, to, duration };
}

async function audioIdentity(root, src) {
  try { return await fingerprint(fileOf(root, '', href(src))); } catch { return null; }
}

async function existsAudio(root, src) {
  try { return (await stat(fileOf(root, '', href(src)))).isFile(); } catch { return false; }
}

function sound(row) {
  if (!row.facts?.audio || !(row.volume > 0)) return [];
  return clipSounds(row.clip, row.span, row.at, row.volume, row.regions).map((s) => ({ ...s, src: href(s.src) }));
}

async function measure(root, sounds, from, to) {
  if (!sounds.length || to <= from) return quiet;
  return mixLoudness(root, sounds.map((s) => ({ ...s, at: s.at - from })), to - from);
}

async function inWindows(clips, ranges, file, signal) {
  const selected = selectionClips(clips, ranges);
  const duration = ranges.reduce((sum, r) => sum + r.to - r.from, 0);
  if (!selected.length || duration <= 0) return null;
  await mix(selected, duration, file, WAV, { signal });
  const { lufs } = await loudnessOf(file, signal);
  return Number.isFinite(lufs) ? lufs : null;
}

async function speechWindows(state, folder, signal) {
  const { root, from, to, rows, duration } = state;
  const start = Math.max(0, from - 0.4), end = Math.min(Math.max(duration, to), to + 0.15);
  const voices = rows.filter((r) => r.role === DIALOGUE && overlaps(r, start, end)).flatMap(sound);
  if (!voices.length) return [];
  const clips = audioClips(root, '', voices, start);
  if (!clips.length) return [];
  const file = join(folder, 'speech.wav');
  await mix(clips, end - start, file, WAV, { signal });
  const { lufs, peak } = await loudnessOf(file, signal);
  if (!Number.isFinite(peak) || peak < -65) return [];
  const gate = Math.max(-65, Math.min(-30, (Number.isFinite(lufs) ? lufs : peak) - 15));
  const log = await audioFFmpeg(['-i', file, '-af', `silencedetect=noise=${gate}dB:d=0.12`, '-f', 'null', '-'], signal);
  const spans = [];
  let at = 0;
  for (const [, type, time] of log.matchAll(/silence_(start|end): (-?[\d.]+)/g)) {
    const t = Math.max(0, Math.min(end - start, Number(time)));
    if (type === 'start' && t > at) spans.push([start + at, start + t]);
    at = type === 'start' ? Infinity : t;
  }
  if (end - start > at) spans.push([start + at, end]);
  return spans;
}

async function inScratch(state, use) {
  const dir = await mkdtemp(join(tmpdir(), 'promptcut-sound-'));
  const created = [];
  try {
    return await use(dir, async (path) => {
      const file = inside(state.root, path);
      await mkdir(dirname(file), { recursive: true });
      created.push(file);
      return file;
    });
  } catch (error) {
    await Promise.allSettled(created.map((file) => rm(file, { force: true })));
    throw error;
  } finally { await rm(dir, { recursive: true, force: true }); }
}

/** The film changed while effects were planned from it: planned again (autoSfx), never placed on the old plan. */
class StaleFilm extends Error {}

async function commit(state, change, { exact = false, signal } = {}) {
  return changeProjectFilm(state.root, (value, current) => {
    signal?.throwIfAborted();
    /* changed meanwhile: fine when what is heard is as it was (a title moved, a picture swapped); only a change of the
       sound itself asks for the work to be done again. Effects planned from the pictures (`exact`) need the film as it was. */
    if (state.rev !== current.rev) {
      if (exact) throw new StaleFilm('The film changed while the effects were planned.');
      if (heardKey(value) !== state.heard) throw new Error('The sound changed while this was prepared. Try it again on the timeline as it is now.');
    }
    change(value.tracks);
    const { doc, problems } = readFilm(value);
    if (!doc) throw new Error(problems.join('\n'));
    return { value };
  });
}

function applyRows(tracks, updates) {
  for (const track of tracks) {
    if (track.clips) track.clips = track.clips.flatMap((clip) => updates.has(clip.id) ? updates.get(clip.id) : [clip]);
  }
}

// Replace a lane only inside the indicated window. The 12 ms transitions avoid hard gain steps.
function setLane(row, name, from, to, points) {
  const { clip, at, end } = row;
  const lanes = clipAudio(clip).lanes;
  const a = Math.max(0, from - at), b = Math.min(end - at, to - at);
  const before = lanes[name] ?? [[0, 1]];
  if (a === 0 && b === end - at && points.every(([, g]) => g === 1)) delete lanes[name];
  else {
    const start = a > 0 ? Math.min(a + JOIN, (a + b) / 2) : a;
    const end = b < row.end - at ? Math.max(b - JOIN, (a + b) / 2) : b;
    const inner = points.filter(([t]) => t > start && t < end);
    lanes[name] = [
      ...before.filter(([t]) => t < a),
      ...(a > 0 ? [[a, gainAt(before, a)]] : []),
      [start, gainAt(points, start)], ...inner, ...(end > start ? [[end, gainAt(points, end)]] : []),
      ...(b > end ? [[b, gainAt(before, b)]] : []), ...before.filter(([t]) => t > b),
    ];
  }
  return withAudioLanes(clip, lanes);
}

function volumeFades(length, inSec, outSec) {
  const [a, b] = fittedFade([inSec, outSec], length) ?? [0, 0];
  return [[0, a ? 0 : 1], ...(a > 0 && a < length ? [[a, 1]] : []),
    ...(b > 0 && length - b > a ? [[length - b, 1]] : []), [length, b ? 0 : 1]];
}

function put(tracks, role, clip, occupied, duration) {
  const at = clip.at ?? 0;
  let index = tracks.findIndex((t, i) => t.attrs?.['data-sound-role'] === role && !t.locked && !t.hidden && !t.muted
    && !occupied.some((x) => x.index === i && overlaps(x, at, at + duration)));
  if (index < 0) {
    index = tracks.length;
    tracks.push({ clips: [], attrs: { title: role === 'music' ? 'Music' : 'Sound effects', 'data-sound-role': role } });
  }
  tracks[index].clips.push(clip);
  occupied.push({ index, at, end: at + duration });
}

function choose(state, input, role, allowed = () => true) {
  const chosen = state.rows.filter((r) => allowed(r) && (!role || r.role === role) && (!input.clip || r.clip.id === input.clip)
    && (!Array.isArray(input.clips) || input.clips.includes(r.clip.id))
    && (input.track == null || r.index + 1 === input.track) && overlaps(r, state.from, state.to));
  if (chosen.some((r) => r.track.locked)) throw new Error('The selected sound is on a locked track.');
  if (!chosen.length) throw new Error('The range has no matching sound. Run sound-inspect for clip IDs and track numbers.');
  return chosen;
}

function sliceMusic(row, from, to, id) {
  const { clip, span, at } = row;
  const a = from - at, b = to - at;
  const lanes = clipAudio(clip).lanes;
  const cut = Object.fromEntries(Object.entries(lanes).map(([name, curve]) => [name, sliceAudioCurve(curve, a, b)]));
  const fade = clipFade(clip);
  if (fade) cut.fade = sliceAudioCurve(lanes.fade ?? volumeFades(span.length, ...fade), a, b);
  const length = b - a;
  const edge = Math.min(JOIN, length / 2);
  if (from > at) cut['edge-in'] = volumeFades(length, edge, 0);
  if (to < row.end) cut['edge-out'] = volumeFades(length, 0, edge);
  const time = (clip.reverse ? [span.to - b * span.speed, span.to - a * span.speed]
    : [span.from + a * span.speed, span.from + b * span.speed]).map(ms);
  if (time[1] <= time[0] || ms(to) <= ms(from)) return [];
  return [withAudioLanes({ ...clip, id, at: from, time, overrides: clip.overrides?.filter((o) => o.at !== undefined) }, cut)];
}

export async function library(root, input) {
  if ((input.start != null || input.end != null) && !root && input.end == null) throw new Error('Give both range endpoints outside a project.');
  let length = input.length;
  if (input.start != null || input.end != null) {
    if (root) { const state = await load(root, input); length = state.to - state.from; }
    else {
      length = input.end - (input.start ?? 0);
      if (!(length > 0)) throw new Error('The end must come after the start.');
    }
  }
  if (input.kind === 'sfx') {
    const query = input.mood?.toLowerCase();
    const entries = [];
    for (const item of await sfxLibrary(root)) {
      if (input.id && item.id !== input.id) continue;
      const sound = await heard(root, item).catch(() => null);
      const entry = { ...item, kind: sound?.kind, problem: sound ? sound.problem : 'could not be played', length: item.length ?? sound?.features.end };
      if (!query || [item.id, item.title, entry.kind, ...(item.tags ?? [])].some((value) => value?.toLowerCase().includes(query))) entries.push(entry);
      if (entries.length >= (input.limit ?? 16)) break;
    }
    return entries.map(publicSound);
  }
  return (await musicCandidates({ ...input, length })).map(publicSound);
}

export async function music(root, input, signal) {
  const state = await load(root, input);
  const { from, to } = state;
  const length = to - from;
  const op = input.op;
  const limited = (op === 'remove' || op === 'swap') && !input.clip && input.track == null;
  const selectable = (row) => row.kind === 'sound' && (!limited || row.clip.attrs?.['data-music-bed'] === 'true');
  if (limited && !state.rows.some((r) => r.role === 'music' && selectable(r) && overlaps(r, from, to))) {
    throw new Error('No agent-placed music in this range. Give a clip ID or track to edit music placed by hand.');
  }
  const rows = op === 'add' ? [] : choose(state, input, 'music', selectable);
  return inScratch(state, async (dir, publish) => {
    const updates = new Map();
    if (op === 'duck' || op === 'unduck') {
      const spans = op === 'duck' ? await speechWindows(state, dir, signal) : [];
      for (const row of rows) {
        const points = duckCurve(spans.map(([a, b]) => [a - row.at, b - row.at]), row.end - row.at, input.depth ?? 8);
        const { lanes } = clipAudio(row.clip);
        if (lanes['auto-duck']) lanes.duck = lanes['auto-duck'];
        delete lanes['auto-duck'];
        const clip = withAudioLanes({ ...row.clip, attrs: { ...row.clip.attrs, 'data-sound-manual': 'true' } }, lanes);
        updates.set(row.clip.id, [setLane({ ...row, clip }, 'duck', from, to, points)]);
      }
      signal?.throwIfAborted();
      await commit(state, (tracks) => applyRows(tracks, updates));
      return { clips: [...updates.keys()], speechWindows: spans.length, depth: op === 'duck' ? (input.depth ?? 8) : 0 };
    }
    const occupied = state.rows.filter((r) => !rows.includes(r));
    for (const row of rows) {
      const a = row.at < from ? sliceMusic(row, row.at, from, row.clip.id) : [];
      const b = row.end > to ? sliceMusic(row, to, row.end, a.length ? idFor('music') : row.clip.id) : [];
      updates.set(row.clip.id, [...a, ...b]);
      if (a.length) occupied.push({ ...row, end: from });
      if (b.length) occupied.push({ ...row, at: to });
    }
    if (op === 'remove') {
      await commit(state, (tracks) => {
        applyRows(tracks, updates);
        for (let i = tracks.length - 1; i >= 0; i--) {
          if (!tracks[i].clips?.length && tracks[i].attrs?.['data-sound-role'] === 'music') tracks.splice(i, 1);
        }
      });
      return { clips: [...updates.keys()], removedRange: [from, to] };
    }
    const [item] = await musicCandidates({ id: input.id, mood: input.id ? undefined : input.mood ?? 'chill', energy: input.energy, length, limit: 1 });
    if (!item) throw new Error('No licensed track matched. Run sound-library to find a track ID.');
    const loops = loopFit(item.duration, length, Number(item.bpm));
    const slug = item.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'music';
    const name = idFor(slug);
    const path = `assets/audio/music/${name}${loops.count > 1 ? '.wav' : extname(item.file)}`;
    const out = await publish(path);
    if (loops.count > 1) await loopMusic(item.file, out, length, loops, signal);
    else await copyFile(item.file, out);
    const sidecar = await publish(path + SOURCE_SUFFIX);
    await writeFile(sidecar, JSON.stringify({ ...item.source,
      modified: [...item.source.modified ?? [], ...(loops.count > 1 ? ['Crossfaded loops for timeline use'] : [])],
    }, null, 2) + '\n');
    const credit = await readAssetSource(sidecar);
    if (!credit?.source_url || !credit.attribution) throw new Error('The music track lacks usable source credits.');
    const spans = input.duck === false ? [] : await speechWindows(state, dir, signal);
    const depth = input.depth ?? 8;
    const defaults = [input.fadeIn ?? 1, input.fadeOut ?? 2];
    const edge = fittedFade(defaults, length).map((t) => Math.floor(t * 1000) / 1000);
    const duck = spans.length ? duckCurve(spans.map(([a, b]) => [a - from, b - from]), length, depth) : null;
    const ranges = spans.length ? speechRanges(spans, from, to) : [{ from, to }];
    const voices = audioClips(root, '', state.rows.filter((r) => r.role === DIALOGUE).flatMap(sound));
    const dialogue = spans.length ? await inWindows(voices, ranges, join(dir, 'speech-level.wav'), signal) : null;
    const target = dialogue == null ? -22 : Math.min(-26, dialogue - 18);
    const bed = audioClips(root, '', [{ src: href(path), at: from, from: 0, to: length, fade: edge, ...(duck ? { gains: [duck] } : {}) }]);
    const natural = input.db == null ? await inWindows(bed, ranges, join(dir, 'music-level.wav'), signal) : null;
    const db = input.db ?? (natural == null ? -12 : Math.max(-50, Math.min(6, target - natural)));
    let clip = { id: name, src: path, at: from, time: [0, length], volume: dbGain(db), overrides: [{ fade: edge }],
      attrs: { title: item.title, 'data-music-bed': 'true' } };
    const automatic = input.db == null && input.depth == null && input.duck !== false;
    if (automatic) clip.attrs[MIX_GAIN] = `1:${clip.volume}`;
    else clip.attrs['data-sound-manual'] = 'true';
    if (duck) clip = withAudioLanes(clip, { [automatic ? 'auto-duck' : 'duck']: duck });
    signal?.throwIfAborted();
    await commit(state, (tracks) => {
      applyRows(tracks, updates);
      put(tracks, 'music', clip, occupied, length);
    });
    return { clip: name, range: [from, to], track: publicSound(item), loops: loops.count, db, target, speechWindows: spans.length };
  });
}

function sourceWindow(row, start, end) {
  const a = Math.max(row.at, start) - row.at, b = Math.min(row.end, end) - row.at;
  return row.clip.reverse ? [row.span.to - b * row.span.speed, row.span.to - a * row.span.speed]
    : [row.span.from + a * row.span.speed, row.span.from + b * row.span.speed];
}

/** Drop the portion to replace or restore; the rest can keep referencing the same short proxy. */
function subtractRegions(regions, from, to) {
  return regions.flatMap((r) => {
    if (r.to <= from || r.from >= to) return [r];
    const left = r.from < from ? [{ ...r, to: from }] : [];
    const right = r.to > to ? [{ ...r, from: to, offset: r.offset + to - r.from }] : [];
    return [...left, ...right];
  });
}

/** Retire only generated fragments absent from every timeline, after a grace period for queued renders and undo. */
export async function sweepVoiceProxies(root, now = Date.now()) {
  const dir = inside(root, VOICE_DIR);
  const names = (await readdir(dir, { withFileTypes: true }).catch(() => [])).filter(
    (entry) => entry.isFile() && /^dialogue-[a-f0-9]{8}-[a-f0-9]{3}\.wav$/.test(entry.name),
  ).map((entry) => entry.name);
  if (!names.length) return 0;

  const candidates = new Set(names);
  const timelines = [...(await projectFiles(root, { sizes: false })).keys()].filter((name) => /(^|\/)film\.html$/.test(name));
  for (const filename of timelines) {
    const source = await readFile(join(root, filename), 'utf8').catch(() => null);
    if (source == null) return 0;
    for (const match of source.matchAll(/dialogue-[a-f0-9]{8}-[a-f0-9]{3}\.wav/g)) candidates.delete(match[0]);
  }
  const ledger = join(root, '.promptcut', 'retired-voice-proxies.json');
  let prior = {};
  try { prior = JSON.parse(await readFile(ledger, 'utf8')) ?? {}; } catch { /* first sweep */ }
  const pending = {};
  let gone = 0;
  for (const name of candidates) {
    const at = Number.isFinite(prior[name]) ? prior[name] : now;
    if (now - at < RETIRED_WAIT) pending[name] = at;
    else {
      await rm(join(dir, name), { force: true });
      gone++;
    }
  }
  if (candidates.size || Object.keys(prior).length) {
    await mkdir(dirname(ledger), { recursive: true });
    await writeAtomic(ledger, JSON.stringify(pending) + '\n');
  }
  return gone;
}

export async function voice(root, input, signal, onHistory) {
  signal?.throwIfAborted();
  const state = await load(root, input);
  if (input.expectedRevision && state.rev !== input.expectedRevision) throw new Error('The timeline changed before voice cleanup.');
  const { from, to } = state;
  const rows = choose(state, input, input.clip || input.clips || input.track != null ? null : DIALOGUE)
    .filter((row) => row.facts?.audio && (input.restore || row.volume > 0) && !isRoom(row.clip));
  if (!rows.length) throw new Error('No audible dialogue in this range.');
  const result = await inScratch(state, async (_dir, publish) => {
    const before = await measure(root, rows.flatMap(sound), from, to);
    const updates = new Map();
    const afterRows = [];
    const identities = new Map();
    const denoise = !input.restore && input.denoise !== false && /\bafftdn\b/.test(await filtersText(signal));
    /* how hard to denoise: by each recording's noise floor, measured once over the raw take, never over one cut piece */
    const floors = new Map(), noise = [];
    for (const row of rows) {
      const { clip } = row;
      const [a, b] = sourceWindow(row, from, to);
      const attrs = { ...clip.attrs };
      for (const key of ['data-voice-edits', 'data-voice-proxy', 'data-voice-source-window', 'data-voice-windows']) delete attrs[key];
      if (!identities.has(clip.src)) identities.set(clip.src, audioIdentity(root, clip.src));
      const identity = await identities.get(clip.src);
      if (!identity && !input.restore) throw new Error(`${clip.src}: original dialogue is unavailable.`);
      const regions = subtractRegions(row.regions, a, b);
      if (!input.restore) {
        const original = fileOf(root, '', href(clip.src));
        const { input, map, format } = audioInput(original, clip.stream, a, b);
        const src = `${VOICE_DIR}/${idFor('dialogue')}.wav`;
        let strength = false;
        if (denoise) {
          const key = `${clip.src}\0${clip.stream ?? 1}`;
          if (!floors.has(key)) {
            floors.set(key, decodePcm(original, { to: Math.min(row.facts.duration, 300), stream: clip.stream, rate: 16000, signal })
              .then(({ pcm, rate }) => noiseFloor(pcm, rate), () => null));
            noise.push({ src: clip.src, floor: await floors.get(key), ...denoiseFor(await floors.get(key)) });
          }
          strength = denoiseFor(await floors.get(key));
        }
        const filters = [format, ...voiceFilters(strength), 'asetpts=N/SR/TB', `apad=whole_dur=${b - a}`, `atrim=duration=${b - a}`];
        await audioFFmpeg(['-v', 'error', ...input, ...map, '-af', filters.join(','), ...WAV, await publish(src)], signal);
        regions.push({ src, from: a, to: b, offset: 0 });
        regions.sort((x, y) => x.from - y.from);
      }
      if (regions.length) attrs['data-voice-edits'] = JSON.stringify({ source: clip.src, stream: clip.stream ?? 1, identity, regions });
      const next = { ...clip, attrs };
      updates.set(clip.id, [next]);
      afterRows.push({ ...row, clip: next, regions });
    }
    const after = await measure(root, afterRows.flatMap(sound), from, to);
    signal?.throwIfAborted();
    const saved = await commit(state, (tracks) => applyRows(tracks, updates), { signal, exact: Boolean(input.expectedRevision) });
    onHistory?.({ before: saved.current, after: { text: saved.text, rev: saved.rev } });
    return { range: [from, to], clips: [...updates.keys()], before, after, denoise, ...(noise.length ? { noise } : {}) };
  });
  await sweepVoiceProxies(root).catch(() => {});
  return result;
}

async function filtersText(signal) {
  // ffmpeg's filter inventory is printed on stdout.
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const { stdout } = await promisify(execFile)('ffmpeg', ['-hide_banner', '-filters'], { signal, windowsHide: true, timeout: 20_000 });
  return stdout;
}

async function wordAt(state, phrase, near) {
  if (typeof phrase !== 'string' || !phrase.trim()) throw new Error('A word cue needs transcript text.');
  const wanted = [...phrase.toLowerCase().matchAll(/[\p{L}\p{N}]+/gu)].map((m) => m[0]).join(' ');
  if (!wanted) throw new Error('A word cue needs transcript text.');
  const found = [];
  const transcripts = new Map();
  for (const row of state.rows.filter((r) => r.role === DIALOGUE && r.volume && !r.clip.reverse && overlaps(r, state.from, state.to))) {
    if (!transcripts.has(row.clip.src)) transcripts.set(row.clip.src, await readTranscript(state.root, row.clip.src));
    for (const line of transcripts.get(row.clip.src)?.lines ?? []) {
      const words = [...line.text.toLowerCase().matchAll(/[\p{L}\p{N}]+/gu)];
      const count = wanted.split(' ').length;
      for (let i = 0; i + count <= words.length; i++) {
        if (words.slice(i, i + count).map((m) => m[0]).join(' ') !== wanted) continue;
        const mark = line.marks?.find((m) => m.index === words[i].index);
        const source = (mark?.startMs ?? (i === 0 ? line.startMs : NaN)) / 1000;
        const at = row.at + (source - row.span.from) / row.span.speed;
        if (at >= Math.max(state.from, row.at) && at < Math.min(state.to, row.end)) found.push(at);
      }
    }
  }
  const matches = [...new Set(found.map(ms))];
  if (!matches.length) throw new Error(`No timed transcript match for "${phrase}". Supply a timeline second or transcribe this clip.`);
  if (matches.length > 1 && near == null) throw new Error(`"${phrase}" occurs at ${matches.join(', ')}s. Give a nearby second or narrow the range.`);
  return matches.sort((a, b) => Math.abs(a - near) - Math.abs(b - near))[0];
}

/** A number from 0 to 1 that is always the same for the same words (each cue's variety is the same every time). @param {string} key */
function steady(key) {
  let h = 2166136261;
  for (const c of key) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return ((h >>> 0) % 10_000) / 10_000;
}

/** Where an effect clip already on the film hits: its cue (`data-sfx-at`), else its start. */
const hitOf = (row) => {
  const at = Number(row.clip.attrs?.['data-sfx-at']);
  return Number.isFinite(at) ? at : row.at;
};
const isAuto = (clip) => clip.attrs?.['data-sfx-auto'] === 'true' && clip.attrs?.['data-sound-manual'] !== 'true';
/** An effect the edit placed for `owner` (an Auto Cut cut's clip ID; none: sound-auto run on its own), on a track it may change. */
const ownAuto = (row, owner) => isAuto(row.clip) && (row.clip.attrs?.['data-sfx-owner'] ?? null) === (owner ?? null)
  && !row.track.locked && row.clip.attrs?.['data-locked'] !== 'true';
/** A licence that asks for credit: anything but CC0 or the public domain. */
const asksCredit = (source) => Boolean(source?.license) && !/^(cc0|cc-?0|public ?domain|pdm)\b/i.test(String(source.license).trim());
const isRoom = (clip) => clip.attrs?.['data-room-tone'] === 'true';
/** The effects on the film a new cue must keep its distance from. */
const effectsOn = (rows, leaving = new Set()) => rows.filter((row) => row.role === 'sfx' && row.volume > 0 && !leaving.has(row.clip.id) && !isRoom(row.clip))
  .map((row) => ({ at: hitOf(row), id: row.clip.attrs?.['data-sfx-id'] ?? row.clip.src }));

/** A library entry heard (sfx-listen): its kind, whether it is fit to use, the point that lands on the cue. */
async function heard(root, item, signal) {
  const name = [item.title, item.id, ...(item.tags ?? [])].join(' ');
  return listenSfx(item.file, { root, from: item.from ?? 0, length: item.length ?? 10, name, signal });
}

/** The cues asked for, checked: each to a sound of the library and a second in the range. */
const transitionSound = item => /whoosh|woosh|swoosh|sweep|riser|swish|transition/i.test([item.id, item.title, ...(item.tags ?? [])].join(' '));

async function cueList(state, pending, auto = false) {
  const catalog = await sfxLibrary(state.root);
  const cues = [];
  for (const raw of pending) {
    const cue = Array.isArray(raw) ? { at: raw[0], id: raw[1], peak: raw[2] } : raw;
    const item = catalog.find((x) => x.id === cue.id);
    if (!item) throw new Error(`Unknown sound "${cue.id}". Run sound-library --kind sfx.`);
    if (item.shutter && cue.shutter !== true) throw new Error('Reserve clicks for camera shutters. Set shutter to true for that beat.');
    const time = cue.word ? await wordAt(state, cue.word, cue.near ?? cue.at) : cue.at ?? state.from;
    const at = seconds(time) ? ms(time) : NaN;
    if (!seconds(at) || at < state.from || at >= state.to) throw new Error(`Cue at ${at}s is outside the selected range.`);
    const transition = transitionSound(item);
    const peak = cue.peak ?? (transition ? -16 : item.peak ?? -30);
    if (!Number.isFinite(peak) || peak < -48 || peak > -6) throw new Error('SFX peaks must be between -48 and -6 dBFS.');
    cues.push({ at, id: item.id, item, peak, manual: cue.peak != null || (transition && !auto) });
  }
  return cues;
}

/**
 * Each cue as a clip of its own file, in one ffmpeg pass. It lands by its own sound: a hit's first transient, a
 * whoosh's or riser's loudest point is put on the cue's second (the clip starts that much before it; a swell that
 * would start before the film is cut at the front), the room before the sound trimmed to 10 ms. All of it up to that
 * point is kept, then at most 3 s of what follows. Shaped to sit around speech: a 9 kHz low-pass; a 120 Hz high-pass
 * unless it is a hit; a dip at 2.8 kHz in a whoosh or riser. Its level is the clip's: the cue's peak target, varied by
 * up to 1 dB (`data-sfx-trim`, which the sound balance keeps). A sound already used on the film is also pitched a
 * little, the same way each time.
 */
async function renderCues(state, cues, existing, { auto = false, owner = null } = {}, publish, signal) {
  const additions = [];
  const uses = new Map();
  for (const e of existing) uses.set(e.id, (uses.get(e.id) ?? 0) + 1);
  for (const { at, id, item, peak, manual } of cues) {
    const facts = await mediaFacts(item.file);
    const { features, kind, sync } = await heard(state.root, item, signal);
    const repeat = !manual && (uses.get(id) ?? 0) > 0;
    uses.set(id, (uses.get(id) ?? 0) + 1);
    const rate = 2 ** ((repeat ? (steady(`${id}@${at}:pitch`) * 2 - 1) * 1.5 : 0) / 12);
    const trim = manual ? 0 : ms(steady(`${id}@${at}:gain`) * 2 - 1);
    /* on the source's clock: the part used, and its point that lands on the cue */
    const skip = Math.max(0, features.lead - 0.01);
    let start = (item.from ?? 0) + skip, lead = sync - skip;
    let span = Math.min(item.length != null ? item.length - skip : Math.min((features.end > 0 ? features.end + 0.08 : 2) - skip, lead + 3, 10),
      (facts?.duration ?? 0) - start);
    let clipAt = ms(at - lead / rate);
    // At the opening, start the full sound at zero. Trimming a sweep
    // to its peak can leave only milliseconds of audio.
    if (clipAt < 0 && manual) clipAt = 0;
    if (clipAt < 0) {
      const cut = -clipAt * rate;
      start += cut; span -= cut; lead -= cut; clipAt = 0;
    }
    const length = Math.floor(Math.min(span / rate, state.to - clipAt) * 1000) / 1000;
    if (length < 0.012) throw new Error(`The cue ${id} has too little room or its file is missing.`);
    const fadeIn = Math.min(JOIN, length / 4, Math.max(0.001, lead / rate / 2));
    const fadeOut = Math.min(JOIN * 4, length / 4);
    const name = idFor('sfx');
    const path = `assets/audio/sfx/${name}.wav`;
    const log = await audioFFmpeg(['-v', 'info', '-ss', String(start), '-t', String(span), '-i', item.file, '-map', '0:a:0', '-vn', '-af', [
      STEREO, 'asetpts=N/SR/TB', ...(rate !== 1 ? [`asetrate=${ms(48000 * rate)}`, 'aresample=48000'] : []),
      ...(kind !== 'hit' ? ['highpass=f=120'] : []), ...(kind === 'whoosh' || kind === 'riser' ? ['equalizer=f=2800:t=o:w=1.5:g=-3'] : []),
      'lowpass=f=9000', `afade=d=${fadeIn}`, `afade=t=out:st=${ms(length - fadeOut)}:d=${fadeOut}`, `apad=whole_dur=${length}`, `atrim=0:${length}`,
      'astats=measure_perchannel=none:measure_overall=Peak_level'].join(','), ...WAV, await publish(path)], signal);
    const max = Number(log.match(/Peak level dB: (-?[\d.]+|-inf)/)?.[1]);
    if (!Number.isFinite(max) || max < -89) throw new Error(`The cue ${id} is silent.`);
    if (item.source) {
      await writeFile(await publish(path + '.source.json'), JSON.stringify({ ...item.source, kind: 'audio',
        modified: [...(item.source.modified ?? []), 'Trimmed and filtered'] }, null, 2) + '\n');
    }
    additions.push({ id: name, src: path, at: clipAt, time: [0, length], volume: Number(dbGain(peak + trim - max).toPrecision(6)),
      attrs: { title: item.title, 'data-sfx-id': id, 'data-sfx-at': String(at), 'data-sfx-kind': kind,
        /* a level the balance set (as a music bed's is), not one set by hand: the balance still sets it */
        ...(manual ? {} : { [MIX_GAIN]: `1:${Number(dbGain(peak + trim - max).toPrecision(6))}` }),
        ...(trim ? { 'data-sfx-trim': String(trim) } : {}), ...(auto ? { 'data-sfx-auto': 'true' } : {}),
        ...(auto && owner ? { 'data-sfx-owner': String(owner) } : {}), ...(asksCredit(item.source) ? { 'data-credit-required': 'true' } : {}),
        ...(manual ? { 'data-sound-manual': 'true', 'data-sfx-peak': String(peak) } : {}) } });
  }
  await keepHeard(state.root);
  return additions;
}

/** The effects put on the tracks, those they replace taken off. */
function placeEffects(tracks, rows, replaced, additions) {
  if (replaced.size) dropClips(tracks, replaced);
  const occupied = rows.filter((row) => !replaced.has(row.clip.id));
  for (const clip of additions) put(tracks, 'sfx', clip, occupied, clip.time[1]);
}

const said = (additions) => additions.map((clip) => ({ id: clip.id, at: Number(clip.attrs['data-sfx-at']), start: clip.at,
  sound: clip.attrs['data-sfx-id'], kind: clip.attrs['data-sfx-kind'] }));

/** Place effects by hand: one, or a cue sheet (see renderCues for how each lands and sounds). */
export async function sfx(root, input, signal, onHistory) {
  const state = await load(root, input);
  if (Boolean(input.cues) === Boolean(input.id)) throw new Error('Supply one sound ID or a cue list.');
  const cues = await cueList(state, input.cues ?? [{ id: input.id, at: input.at, word: input.word, near: input.near, peak: input.peak, shutter: input.shutter }]);
  const existing = effectsOn(state.rows);
  const warning = validateCues([...existing, ...cues]);
  return inScratch(state, async (_dir, publish) => {
    const additions = await renderCues(state, cues, existing, {}, publish, signal);
    signal?.throwIfAborted();
    const saved = await commit(state, (tracks) => placeEffects(tracks, state.rows, new Set(), additions));
    onHistory?.({ before: saved.current, after: { text: saved.text, rev: saved.rev } });
    return { clips: said(additions), warning };
  });
}

/** Take these clips off the film (never off a locked track), and an effects track they leave empty with them. */
function dropClips(tracks, ids) {
  for (let i = tracks.length - 1; i >= 0; i--) {
    const track = tracks[i];
    if (track.locked || !track.clips?.some((clip) => ids.has(clip.id))) continue;
    track.clips = track.clips.filter((clip) => !ids.has(clip.id));
    if (!track.clips.length && ['sfx', 'room'].includes(track.attrs?.['data-sound-role'] ?? (track.attrs?.['data-room-tone'] ? 'room' : ''))) tracks.splice(i, 1);
  }
}

/**
 * Sound effects for the edit, only when the person asks for them: the moments that want one (sfx-auto findMoments: a
 * graphic popping on or sliding in, never a cut), kept sparse, the same sound for each kind all through.
 * Run again, it replaces the effects it placed before and leaves those placed by hand. `remove`: only takes its own
 * off. `dry`: says the cue sheet, places nothing. `owner`: they are an Auto Cut cut's (its clip ID): only those it
 * placed for that cut are replaced or taken off, never another cut's or sound-auto's own, never any on a locked track.
 * `value`: planned on that film (Auto Cut's, not written yet) and given back changed ({ value }); nothing is written.
 * Otherwise planned and placed on one reading of the project's film: changed meanwhile, it is planned again.
 */
export async function autoSfx(root, input = {}, signal, onHistory) {
  for (let tries = 0; ; tries++) {
    try { return await autoSfxOnce(root, input, signal, onHistory); }
    catch (error) {
      if (!(error instanceof StaleFilm) || tries >= 2) throw error;
    }
  }
}

async function autoSfxOnce(root, input, signal, onHistory) {
  const state = await load(root, {}, input.value);
  const from = input.start ?? 0, to = Math.min(input.end ?? state.duration, state.duration);
  /* a cut's own wherever they are (a shortened cut leaves none behind); sound-auto's own in the range asked */
  const own = state.rows.filter((row) => ownAuto(row, input.owner) && (input.owner || (hitOf(row) >= from && hitOf(row) < to)));
  const replaced = new Set(own.map((row) => row.clip.id));
  const finish = async (additions, result) => {
    if (!replaced.size && !additions.length) return result;
    if (input.value) {
      const value = structuredClone(input.value);
      placeEffects(value.tracks, state.rows, replaced, additions);
      const { doc, problems } = readFilm(value);
      if (!doc) throw new Error(problems.join('\n'));
      return { ...result, value };
    }
    const saved = await commit(state, (tracks) => placeEffects(tracks, state.rows, replaced, additions), { exact: true });
    onHistory?.({ before: saved.current, after: { text: saved.text, rev: saved.rev } });
    return result;
  };
  if (input.remove) return finish([], { cues: [], removed: replaced.size });
  const others = state.rows.filter((row) => row.role === 'sfx' && row.volume > 0 && !replaced.has(row.clip.id) && !isRoom(row.clip));
  const lengths = new Map(state.rows.map((row) => [String(row.clip.id), row.span.length]));
  const moments = findMoments(state.doc.tracks, { stage: state.doc.stage, lengths }).filter((m) => m.at >= from && m.at < to);
  const kept = sparseMoments(moments, { duration: state.duration, taken: others.map(hitOf) });
  const sounds = [];
  for (const item of await sfxLibrary(root)) {
    try { sounds.push({ ...item, ...(await heard(root, item, signal)) }); } catch { /* a file that will not play is no candidate */ }
  }
  await keepHeard(root);
  const existing = effectsOn(state.rows, replaced);
  const { cues: chosen, skipped } = chooseSounds(kept, sounds, existing);
  const sheet = chosen.map((cue) => ({ at: cue.at, id: cue.id, for: cue.for }));
  if (input.dry) return { moments: moments.length, cues: sheet, skipped };
  if (!chosen.length) return finish([], { moments: moments.length, cues: [], skipped, removed: replaced.size });
  const cues = await cueList(state, chosen, true);
  const warning = validateCues([...existing, ...cues]);
  return inScratch(state, async (_dir, publish) => {
    const additions = await renderCues(state, cues, existing, { auto: true, owner: input.owner }, publish, signal);
    signal?.throwIfAborted();
    return finish(additions, { moments: moments.length, cues: sheet, skipped, clips: said(additions), ...(replaced.size ? { replaced: replaced.size } : {}), warning });
  });
}

/**
 * Room tone, only when the person asks: the take's own quietest stretch with the room in it (2.5 s; else 1 s played
 * forward then back), cleaned as the dialogue was if it was, looped and laid only across the gaps between the
 * dialogue clips, with short fades into the talking. Clips of the dialogue (not set by hand): the sound balance plays
 * them at the talking's usual level, so the room matches across each join. Run again, it replaces its own; `remove`
 * takes it off.
 */
export async function roomTone(root, input = {}, signal, onHistory) {
  const state = await load(root, input);
  const own = new Set(state.rows.filter((row) => isRoom(row.clip) && !row.track.locked && overlaps(row, state.from, state.to)).map((row) => row.clip.id));
  const write = async (change, result) => {
    const saved = await commit(state, change);
    onHistory?.({ before: saved.current, after: { text: saved.text, rev: saved.rev } });
    return result;
  };
  if (input.remove) return own.size ? write((tracks) => dropClips(tracks, own), { removed: own.size }) : { removed: 0 };
  const voices = state.rows.filter((row) => row.role === DIALOGUE && row.facts?.audio && row.volume > 0 && !isRoom(row.clip)
    && overlaps(row, state.from, state.to)).sort((a, b) => a.at - b.at);
  if (!voices.length) throw new Error('No audible dialogue in this range.');
  /* the gaps between the talking clips */
  const spans = [];
  for (const row of voices) {
    const last = spans.at(-1);
    if (last && row.at <= last[1] + 0.05) last[1] = Math.max(last[1], row.end);
    else spans.push([row.at, row.end]);
  }
  const gaps = spans.slice(1).map(([start], i) => [spans[i][1], start]);
  if (!gaps.length) {
    const result = { gaps: 0, removed: own.size, note: 'The dialogue has no gaps between its clips, so there is nothing to fill.' };
    return own.size ? write((tracks) => dropClips(tracks, own), result) : result;
  }
  const cover = new Map();
  for (const row of voices) cover.set(row.clip.src, (cover.get(row.clip.src) ?? 0) + row.end - row.at);
  const take = voices.find((row) => row.clip.src === [...cover].sort((a, b) => b[1] - a[1])[0][0]);
  const file = fileOf(root, '', href(take.clip.src));
  const { pcm, rate } = await decodePcm(file, { to: Math.min(take.facts.duration, 300), stream: take.clip.stream, rate: 16000, signal });
  let quiet = quietestStretch(pcm, rate, 2.5), length = 2.5;
  if (!quiet) { quiet = quietestStretch(pcm, rate, 1); length = 1; }
  if (!quiet) throw new Error('This take has no quiet stretch with the room in it, so there is no room tone to use.');
  const cleaned = Boolean(voiceEdits(take.clip)) ? voiceFilters(denoiseFor(noiseFloor(pcm, rate))) : [];
  const EDGE = 0.05;
  const longest = Math.max(...gaps.map(([a, b]) => b - a)) + 2 * EDGE;
  return inScratch(state, async (dir, publish) => {
    const { input: source, map, format } = audioInput(file, take.clip.stream, quiet.at, quiet.at + length);
    const tone = join(dir, 'tone.wav');
    const shaped = `${format},asetpts=N/SR/TB,${[...cleaned, `apad=whole_dur=${length}`, `atrim=duration=${length}`].join(',')}`;
    /* a short stretch played forward then back: no jump where the loop meets itself */
    const room = `[${map[1]}]${shaped}`;
    const graph = length < 2 ? `${room},asplit[a][b];[b]areverse[r];[a][r]concat=n=2:v=0:a=1[t]` : `${room}[t]`;
    await audioFFmpeg(['-v', 'error', ...source, '-filter_complex', graph, '-map', '[t]', ...WAV, tone], signal);
    const toneLength = length < 2 ? length * 2 : length;
    const bedLength = ms(longest + 2);
    let loop = tone, loopLength = toneLength;
    if (bedLength > 200) {
      loop = join(dir, 'bed.wav');
      await loopMusic(tone, loop, 200, loopFit(toneLength, 200), signal);
      loopLength = 200;
    }
    const name = idFor('room-tone');
    const path = `assets/audio/room/${name}.wav`;
    await loopMusic(loop, await publish(path), bedLength, loopFit(loopLength, bedLength), signal);
    const clips = gaps.map(([a, b], i) => {
      const at = ms(Math.max(0, a - EDGE)), span = ms(b + EDGE - at), offset = ms((i * 0.37) % Math.max(0.001, bedLength - span));
      return { id: `${name}-${i + 1}`, src: path, at, time: [offset, ms(offset + span)], overrides: [{ fade: [EDGE, EDGE] }],
        attrs: { title: 'Room tone', 'data-room-tone': 'true', 'data-sound-role': DIALOGUE } };
    });
    signal?.throwIfAborted();
    return write((tracks) => {
      if (own.size) dropClips(tracks, own);
      tracks.push({ clips, attrs: { title: 'Room tone', 'data-room-tone': 'true' } });
    }, { clips: clips.length, gaps: gaps.map(([a, b]) => [ms(a), ms(b)]), from: take.clip.src, at: quiet.at, length, level: quiet.level,
      ...(cleaned.length ? { cleaned: true } : {}), ...(own.size ? { replaced: own.size } : {}) });
  });
}

/** Effects found online (Openverse), heard and kept in the project; see sfx-online. */
export async function find(root, input, signal) {
  return findOnline(root, { term: input.term ?? input.mood, n: input.n ?? input.limit, kind: input.kind, signal });
}

export async function adjust(root, input) {
  const state = await load(root, input);
  const { from, to } = state;
  const op = input.op ?? 'adjust';
  if (op === 'adjust' && input.db == null && input.fadeIn == null && input.fadeOut == null) throw new Error('Give a gain or fade to set.');
  const matches = op === 'unsolo' ? [] : choose(state, input);
  if (op !== 'unsolo' && !input.clip && input.track == null) throw new Error('Give a clip ID or one-based track number.');
  const targets = op === 'solo' || op === 'unsolo'
    ? state.rows.filter((r) => !r.track.hidden && overlaps(r, from, to)) : matches;
  if (targets.some((r) => r.track.locked && (op === 'solo' || clipAudio(r.clip).lanes.solo?.length))) {
    throw new Error('A locked track intersects the solo range.');
  }
  const updates = new Map();
  for (const row of targets) {
    let { clip } = row;
    const a = Math.max(0, from - row.at), b = Math.min(row.end - row.at, to - row.at);
    const entire = a === 0 && b === row.end - row.at;
    if (op === 'adjust') {
      if (input.db != null) {
        if (entire) {
          const lanes = clipAudio(clip).lanes;
          delete lanes.level;
          clip = withAudioLanes({ ...clip, volume: dbGain(input.db) }, lanes);
        } else if ((clip.volume ?? 1) > 0) {
          clip = setLane(row, 'level', from, to, [[a, dbGain(input.db) / (clip.volume ?? 1)]]);
        } else throw new Error('Unmute the clip before setting its level in a subrange.');
        clip = { ...clip, attrs: { ...clip.attrs, 'data-sound-manual': 'true' } };
      }
      if (input.fadeIn != null || input.fadeOut != null) {
        const prior = clipFade(clip) ?? [0, 0];
        const fade = [input.fadeIn ?? (entire && row.kind === 'sound' ? prior[0] : 0), input.fadeOut ?? (entire && row.kind === 'sound' ? prior[1] : 0)];
        const points = volumeFades(b - a, ...fade).map(([t, g]) => [t + a, g]);
        // A range fade reaches its endpoint, then the original level comes back over a short ramp.
        const adjusted = { ...row, clip };
        if (entire && row.kind === 'sound') {
          const lanes = clipAudio(clip).lanes;
          delete lanes.fade;
          const fitted = fittedFade(fade, b - a).map((t) => Math.floor(t * 1000) / 1000);
          clip = withAudioLanes({ ...clip, overrides: [...(clip.overrides ?? []).filter((o) => o.at !== undefined), { fade: fitted }] }, lanes);
        } else clip = setLane(adjusted, 'fade', from, Math.min(row.end, to + JOIN), points);
      }
    } else if (op === 'mute' || op === 'unmute') {
      if (op === 'unmute' && entire && clip.volume === 0) clip = { ...clip, volume: 1 };
      clip = setLane({ ...row, clip }, 'mute', from, to, [[a, op === 'mute' ? 0 : 1]]);
    } else if (op === 'solo' || clipAudio(clip).lanes.solo) {
      clip = setLane(row, 'solo', from, to, [[a, op === 'solo' && !matches.includes(row) ? 0 : 1]]);
    }
    if (clip !== row.clip) updates.set(clip.id, [clip]);
  }
  await commit(state, (tracks) => {
    applyRows(tracks, updates);
    if (op === 'unmute' && input.track != null && tracks[input.track - 1].muted) {
      const onTrack = state.rows.filter((row) => row.index === input.track - 1);
      if (onTrack.some((row) => row.at < from || row.end > to)) throw new Error('Unmuting a Studio-muted track requires its full time range.');
      delete tracks[input.track - 1].muted;
    }
  });
  return { range: [from, to], clips: [...updates.keys()], operation: op };
}

export async function inspect(root, input, signal) {
  const state = await load(root, input);
  const { from, to, rows } = state;
  const chosen = rows.filter((r) => overlaps(r, from, to) && (input.track == null || r.index + 1 === input.track)
    && (!input.clip || r.clip.id === input.clip));
  return inScratch(state, async (dir) => {
    const groups = Map.groupBy(chosen, (r) => r.index);
    const tracks = [];
    for (const [index, clips] of groups) {
      const measured = await measure(root, clips.flatMap(sound), from, to);
      tracks.push({ track: index + 1, name: clips[0].track.attrs?.title, ...measured, clips: clips.map((r) => ({
        id: r.clip.id, src: r.clip.src, start: r.at, end: r.end, role: r.role, db: r.volume > 0 ? 20 * Math.log10(r.volume) : null,
        fade: clipFade(r.clip), automation: Object.keys(clipAudio(r.clip).lanes), processed: r.regions.some((p) => p.from < r.span.to && p.to > r.span.from),
      })) });
    }
    const measured = await measure(root, chosen.flatMap(sound), from, to);
    const musicSounds = chosen.filter((r) => r.role === 'music').flatMap(sound);
    const voices = chosen.filter((r) => r.role === DIALOGUE).flatMap(sound);
    const windows = musicSounds.length && voices.length ? await speechWindows({ ...state, rows: chosen }, dir, signal) : [];
    let musicUnderSpeech = null;
    if (windows.length) {
      const ranges = speechRanges(windows, from, to);
      if (ranges.length) {
        const loud = (sounds, name) => inWindows(audioClips(root, '', sounds), ranges, join(dir, `${name}.wav`), signal);
        const voiceLufs = await loud(voices, 'voice');
        const musicLufs = await loud(musicSounds, 'music');
        const gap = voiceLufs != null && musicLufs != null ? Math.round((voiceLufs - musicLufs) * 10) / 10 : null;
        musicUnderSpeech = { voiceLufs, musicLufs, gap, tooLoud: gap == null ? null : gap < 16 };
      }
    }
    return { range: [from, to], ...measured, clipping: measured.peak >= 0 && measured.peak !== null, tracks, musicUnderSpeech };
  });
}

// The drawer and agent use the same catalog, peak normalization and cue timing.
export async function soundChoices(root) {
  const [film, catalog] = await Promise.all([readProjectFilm(root), sfxLibrary(root)]);
  const roleOf = projectSoundRoles();
  const placed = (film.doc?.tracks ?? []).flatMap(track => (track.clips ?? []).flatMap(clip => {
    if (kindOf(clip) !== 'sound' || !(clip.attrs?.['data-sfx-id'] || roleOf(clip, track) === 'sfx')) return [];
    const at = Number(clip.attrs?.['data-sfx-at'] ?? clip.at ?? 0);
    return [{ id: clip.id, at, title: clip.attrs?.title || clip.src.split('/').pop(), locked: !!track.locked }];
  }));
  const items = catalog.map(item => ({ id: item.id, name: item.title.replace(/^Kenney /, ''),
    transition: transitionSound(item), local: !!item.local }));
  return { items: items.sort((a, b) => Number(b.transition) - Number(a.transition)), placed };
}

export async function previewEffect(root, id, signal) {
  const state = { root, from: 0, to: 20 };
  const cues = await cueList(state, [{ id, at: 12, peak: -8, shutter: true }]);
  return inScratch(state, async dir => {
    const file = join(dir, 'cue.wav');
    const [clip] = await renderCues(state, cues, [], {}, async path => path.endsWith('.json') ? file + '.json' : file, signal);
    const out = join(dir, 'preview.wav');
    await audioFFmpeg(['-i', file, '-af', 'volume=' + clip.volume, '-c:a', 'pcm_s16le', out], signal);
    return readFile(out);
  });
}

export async function placeEffect(root, { id, at, peak, replace }, signal, onHistory) {
  if (!Number.isFinite(at) || !Number.isFinite(peak)) throw new Error('Choose a time and level.');
  const state = await load(root, {});
  const replaced = new Set();
  if (replace != null) {
    const row = state.rows.find(row => row.clip.id === replace);
    if (!row || row.kind !== 'sound' || (row.role !== 'sfx' && !row.clip.attrs?.['data-sfx-id'])
      || row.track.locked || row.clip.attrs?.['data-locked'] === 'true' || Math.abs(hitOf(row) - at) > 0.001)
      throw new Error('This sound moved or is locked. Choose it again.');
    replaced.add(replace);
  }
  const cues = await cueList(state, [{ id, at, peak, shutter: true }]);
  return inScratch(state, async (_dir, publish) => {
    const additions = await renderCues(state, cues, effectsOn(state.rows, replaced), {}, publish, signal);
    const saved = await commit(state, tracks => placeEffects(tracks, state.rows, replaced, additions), { exact: true, signal });
    onHistory?.({ before: saved.current, after: { text: saved.text, rev: saved.rev } });
    return { clips: said(additions) };
  });
}
