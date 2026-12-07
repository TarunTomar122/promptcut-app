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
import { audioFFmpeg, audioInput, denoiseFor, duckCurve, JOIN, loopFit, loopMusic, ms, noiseFloor,
  STEREO, validateCues, voiceFilters, WAV } from './sound-dsp.mjs';
import { listenSfx } from './sfx-listen.mjs';
import { chooseSounds, findMoments, sparseMoments } from './sfx-auto.mjs';
import { findOnline } from './sfx-online.mjs';
import { quietestStretch } from './room-tone.mjs';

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

async function load(root, input) {
  const film = await readProjectFilm(root);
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

/** What is heard in a film, as a key: each sounding clip and its track's mute (a title, a picture, a look left out). */

/** The film changed while effects were planned from it: planned again (autoSfx), never placed on the old plan. */
class StaleFilm extends Error {}

async function commit(state, change, { exact = false } = {}) {
  return changeProjectFilm(state.root, (value, current) => {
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
  const state = await load(root, input);
  const { from, to } = state;
  const rows = choose(state, input, input.clip || input.clips || input.track != null ? null : DIALOGUE)
    .filter((row) => row.facts?.audio && (input.restore || row.volume > 0));
  if (!rows.length) throw new Error('No audible dialogue in this range.');
  const result = await inScratch(state, async (_dir, publish) => {
    const before = await measure(root, rows.flatMap(sound), from, to);
    const updates = new Map();
    const afterRows = [];
    const identities = new Map();
    const denoise = !input.restore && input.denoise !== false && /\bafftdn\b/.test(await filtersText(signal));
    const noise = [];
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
        /* how hard to denoise: by the noise floor of this stretch of the recording */
        let strength = false;
        if (denoise) {
          const floor = await floorOf(original, clip.stream, a, b).catch(() => null);
          strength = denoiseFor(floor);
          noise.push({ clip: clip.id, floor, ...strength });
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
    const saved = await commit(state, (tracks) => applyRows(tracks, updates));
    onHistory?.({ before: saved.current, after: { text: saved.text, rev: saved.rev } });
    return { range: [from, to], clips: [...updates.keys()], before, after, denoise, ...(noise.length ? { noise } : {}) };
  });
  await sweepVoiceProxies(root).catch(() => {});
  return result;
}

/** The noise floor of a recording between two of its seconds (its first 60 s), in dBFS. */
async function floorOf(file, stream, a, b) {
  return noiseFloor(await takePcm(file, stream, a, Math.min(b, a + 60)), 16000);
}

/** A recording's sound between two of its seconds, mono at 16 kHz (read as 16-bit: five minutes is under 10 MB). */
async function takePcm(file, stream, a, b) {
  const { input, map } = audioInput(file, stream, a, b);
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const { stdout } = await promisify(execFile)('ffmpeg', ['-nostdin', '-v', 'error', ...input, ...map, '-ac', '1', '-ar', '16000', '-f', 's16le', '-'],
    { windowsHide: true, encoding: 'buffer', maxBuffer: 32 << 20, timeout: 120_000 });
  const samples = new Float32Array(stdout.length >> 1);
  for (let i = 0; i < samples.length; i++) samples[i] = stdout.readInt16LE(i * 2) / 32768;
  return samples;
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

/** A library entry heard (sfx-listen): its kind, whether it is fit to use, the point that lands on the cue. */
async function heard(root, item) {
  const name = [item.title, item.id, ...(item.tags ?? [])].join(' ');
  return listenSfx(item.file, { root, from: item.from ?? 0, length: item.length ?? 10, name });
}

/**
 * Place effects. Each lands by its own sound: a hit's first transient, a whoosh's or riser's loudest point is put on
 * the cue's second (the clip starts that much before it; a swell that would start before the film is cut at the
 * front). Its tail is trimmed where it has died away. A sound used again on the film is varied a little (pitch within
 * a semitone and a half, level within a decibel), the same way each time; `pan` (-1 left to 1 right) moves it.
 * `auto`: these are the edit's own effects (autoSfx), replacing those it placed before.
 */
export async function sfx(root, input, signal, onHistory) {
  const state = await load(root, input);
  const { rows, from, to } = state;
  if (Boolean(input.cues) === Boolean(input.id)) throw new Error('Supply one sound ID or a cue list.');
  const pending = input.cues ?? [{ id: input.id, at: input.at, word: input.word, near: input.near, peak: input.peak, shutter: input.shutter, pan: input.pan }];
  const catalog = await sfxLibrary(root);
  const cues = [];
  for (const raw of pending) {
    const cue = Array.isArray(raw) ? { at: raw[0], id: raw[1], peak: raw[2] } : raw;
    const item = catalog.find((x) => x.id === cue.id);
    if (!item) throw new Error(`Unknown sound "${cue.id}". Run sound-library --kind sfx.`);
    if (item.shutter && cue.shutter !== true) throw new Error('Reserve clicks for camera shutters. Set shutter to true for that beat.');
    const time = cue.word ? await wordAt(state, cue.word, cue.near ?? cue.at) : cue.at ?? from;
    const at = seconds(time) ? ms(time) : NaN;
    if (!seconds(at) || at < from || at >= to) throw new Error(`Cue at ${at}s is outside the selected range.`);
    const peak = cue.peak ?? item.peak ?? -30;
    if (!Number.isFinite(peak) || peak < -32 || peak > -27) throw new Error('SFX peaks must be between -32 and -27 dBFS.');
    const pan = cue.pan ?? 0;
    if (!Number.isFinite(pan) || pan < -1 || pan > 1) throw new Error('Pan goes from -1 (left) to 1 (right).');
    cues.push({ at, id: item.id, item, peak, pan, manual: cue.peak != null });
  }
  const [autoFrom, autoTo] = input.autoRange ?? [0, Infinity];
  const replaced = new Set(input.auto ? rows.filter((row) => ownAuto(row, input.owner) && hitOf(row) >= autoFrom && hitOf(row) < autoTo).map((row) => row.clip.id) : []);
  if (input.rev && state.rev !== input.rev) throw new StaleFilm('The film changed while the effects were planned.');
  const existing = rows.filter((row) => row.role === 'sfx' && row.volume > 0 && !replaced.has(row.clip.id) && !isRoom(row.clip))
    .map((row) => ({ at: hitOf(row), id: row.clip.attrs?.['data-sfx-id'] ?? row.clip.src }));
  const warning = validateCues([...existing, ...cues]);
  return inScratch(state, async (dir, publish) => {
    const additions = [];
    const uses = new Map(existing.map((e) => [e.id, 0]));
    for (const e of existing) uses.set(e.id, uses.get(e.id) + 1);
    for (const [i, { at, id, item, peak, pan, manual }] of cues.entries()) {
      const facts = await mediaFacts(item.file);
      const sound = await heard(root, item);
      const { features, kind } = sound;
      /* a sound already used on the film, varied a little: pitch (which changes its length) and level */
      const repeat = (uses.get(id) ?? 0) > 0;
      uses.set(id, (uses.get(id) ?? 0) + 1);
      const semitones = repeat ? ms((steady(`${id}@${at}:pitch`) * 2 - 1) * 1.5) : 0;
      const rate = 2 ** (semitones / 12);
      const level = manual ? peak : Math.max(-32, Math.min(-27, peak + ms((steady(`${id}@${at}:gain`) * 2 - 1))));
      /* on the source's clock: the part used, and its point that lands on the cue */
      let start = item.from ?? 0;
      let lead = sound.sync;
      const heardEnd = features.end > 0 ? features.end + 0.08 : 2;
      /* all of it up to the point on the cue (a riser's long swell), then at most 3 s of what follows; 10 s in all at most */
      const through = Math.min(heardEnd, lead + 3, 10);
      let span = Math.min(item.length ?? through, (facts?.duration ?? 0) - start);
      let clipAt = ms(at - lead / rate);
      if (clipAt < 0) {
        const cut = -clipAt * rate;
        start += cut; span -= cut; lead -= cut; clipAt = 0;
      }
      const length = Math.floor(Math.min(span / rate, to - clipAt) * 1000) / 1000;
      if (length < 0.012) throw new Error(`The cue ${id} has too little room or its file is missing.`);
      const temp = join(dir, `sfx-${i}.wav`);
      const fadeIn = Math.min(JOIN, length / 4, Math.max(0.001, lead / rate / 2));
      const fadeOut = Math.min(JOIN * 4, length / 4);
      const pitch = rate !== 1 ? [`asetrate=${ms(48000 * rate)}`, 'aresample=48000'] : [];
      const panned = pan ? [`pan=stereo|c0=${ms(Math.min(1, 1 - pan))}*c0|c1=${ms(Math.min(1, 1 + pan))}*c1`] : [];
      await audioFFmpeg(['-v', 'error', '-ss', String(start), '-t', String(span), '-i', item.file, '-map', '0:a:0', '-vn',
        '-af', [STEREO, 'asetpts=N/SR/TB', ...pitch, ...panned, 'lowpass=f=9000', `afade=d=${fadeIn}`, `afade=t=out:st=${ms(length - fadeOut)}:d=${fadeOut}`,
          `apad=whole_dur=${length}`, `atrim=0:${length}`].join(','), ...WAV, temp], signal);
      const log = await audioFFmpeg(['-i', temp, '-af', 'volumedetect', '-f', 'null', '-'], signal);
      const max = Number(log.match(/max_volume: (-?[\d.]+) dB/)?.[1]);
      if (!Number.isFinite(max) || max < -89) throw new Error(`The cue ${id} is silent.`);
      const name = idFor('sfx');
      const path = `assets/audio/sfx/${name}.wav`;
      await audioFFmpeg(['-v', 'error', '-i', temp, '-af', `volume=${ms(level - max)}dB`, ...WAV, await publish(path)], signal);
      if (item.source) {
        await writeFile(await publish(path + '.source.json'), JSON.stringify({ ...item.source, kind: 'audio',
          modified: [...(item.source.modified ?? []), 'Trimmed, filtered and level-matched'] }, null, 2) + '\n');
      }
      additions.push({ id: name, src: path, at: clipAt, time: [0, length], attrs: { title: item.title, 'data-sfx-id': id,
        'data-sfx-at': String(at), 'data-sfx-kind': kind, ...(input.auto ? { 'data-sfx-auto': 'true' } : {}),
        ...(input.auto && input.owner ? { 'data-sfx-owner': String(input.owner) } : {}),
        ...(asksCredit(item.source) ? { 'data-credit-required': 'true' } : {}),
        ...(manual ? { 'data-sound-manual': 'true' } : {}) } });
    }
    signal?.throwIfAborted();
    const saved = await commit(state, (tracks) => {
      if (replaced.size) dropClips(tracks, replaced);
      const occupied = rows.filter((row) => !replaced.has(row.clip.id));
      for (const clip of additions) put(tracks, 'sfx', clip, occupied, clip.time[1]);
    }, { exact: Boolean(input.rev) });
    onHistory?.({ before: saved.current, after: { text: saved.text, rev: saved.rev } });
    return { clips: additions.map((clip) => ({ id: clip.id, at: Number(clip.attrs['data-sfx-at']), start: clip.at, sound: clip.attrs['data-sfx-id'],
      kind: clip.attrs['data-sfx-kind'] })), ...(replaced.size ? { replaced: replaced.size } : {}), warning };
  });
}

/** Take these clips off the film, and an effects track they leave empty with them. */
function dropClips(tracks, ids) {
  for (let i = tracks.length - 1; i >= 0; i--) {
    const track = tracks[i];
    if (track.locked || !track.clips?.some((clip) => ids.has(clip.id))) continue;
    track.clips = track.clips.filter((clip) => !ids.has(clip.id));
    if (!track.clips.length && track.attrs?.['data-sound-role'] === 'sfx') tracks.splice(i, 1);
  }
}

/**
 * Sound effects for the edit, only when the person asks for them: the moments that want one (sfx-auto findMoments: a
 * picture or card coming on, a punch-in, a clip that starts to move), kept sparse, one fitting and varied sound each,
 * placed by `sfx` so its rules, levels and credits hold. Run again, it replaces the effects it placed before and
 * leaves those placed by hand. `remove`: only takes its own effects off. `dry`: says the cue sheet, places nothing.
 */
export async function autoSfx(root, input = {}, signal, onHistory) {
  /* planned from one reading of the film and placed only on that same film: changed meanwhile, planned again */
  for (let tries = 0; ; tries++) {
    try { return await autoSfxOnce(root, input, signal, onHistory); }
    catch (error) {
      if (!(error instanceof StaleFilm) || tries >= 2) throw error;
    }
  }
}

/**
 * `owner`: the effects are an Auto Cut cut's (its clip ID): only those it placed for that cut are replaced or taken
 * off, never another cut's, never sound-auto's own, never any on a locked track. Without it, only sound-auto's own.
 */
async function autoSfxOnce(root, input, signal, onHistory) {
  const state = await load(root, {});
  const from = input.start ?? 0, to = Math.min(input.end ?? state.duration, state.duration);
  const owner = input.owner ?? null;
  const own = state.rows.filter((row) => ownAuto(row, owner) && hitOf(row) >= from && hitOf(row) < to);
  if (input.remove) {
    if (!own.length) return { cues: [], removed: 0 };
    const ids = new Set(own.map((row) => row.clip.id));
    const saved = await commit(state, (tracks) => dropClips(tracks, ids), { exact: true });
    onHistory?.({ before: saved.current, after: { text: saved.text, rev: saved.rev } });
    return { cues: [], removed: ids.size };
  }
  const others = state.rows.filter((row) => row.role === 'sfx' && row.volume > 0 && !own.includes(row) && !isRoom(row.clip));
  const moments = findMoments(state.doc.tracks, state.doc).filter((m) => m.at >= from && m.at < to);
  const kept = sparseMoments(moments, { duration: state.duration, taken: others.map(hitOf) });
  const sounds = [];
  for (const item of await sfxLibrary(root)) {
    try { sounds.push({ ...item, ...(await heard(root, item)) }); } catch { /* a file that will not play is no candidate */ }
  }
  const { cues, skipped } = chooseSounds(kept, sounds, others.map((row) => ({ id: row.clip.attrs?.['data-sfx-id'] ?? row.clip.src, at: hitOf(row) })));
  const sheet = cues.map((cue) => ({ at: cue.at, id: cue.id, for: cue.for }));
  if (input.dry) return { moments: moments.length, cues: sheet, skipped };
  if (!cues.length) {
    if (!own.length) return { moments: moments.length, cues: [], skipped, removed: 0 };
    const ids = new Set(own.map((row) => row.clip.id));
    const saved = await commit(state, (tracks) => dropClips(tracks, ids), { exact: true });
    onHistory?.({ before: saved.current, after: { text: saved.text, rev: saved.rev } });
    return { moments: moments.length, cues: [], skipped, removed: ids.size };
  }
  const placed = await sfx(root, { auto: true, owner, rev: state.rev, autoRange: [from, to], start: 0, end: state.duration,
    cues: cues.map(({ id, at, pan }) => ({ id, at, ...(pan ? { pan } : {}) })) }, signal, onHistory);
  return { moments: moments.length, cues: sheet, skipped, clips: placed.clips, ...(placed.replaced ? { replaced: placed.replaced } : {}), warning: placed.warning };
}

/**
 * Room tone under the dialogue, only when the person asks: the take's own quietest half-second with the room in it
 * (room-tone.mjs), looped with short crossfades under all the talking, 3 dB under the take, so a cut never falls to
 * digital silence. It sits on a track of its own, set by hand (the balance leaves it be). Run again, it replaces its
 * own; `remove` takes it off.
 */
export async function roomTone(root, input = {}, signal, onHistory) {
  const state = await load(root, input);
  const ids = new Set(state.rows.filter((row) => isRoom(row.clip)).map((row) => row.clip.id));
  const history = (saved) => onHistory?.({ before: saved.current, after: { text: saved.text, rev: saved.rev } });
  if (input.remove) {
    if (!ids.size) return { removed: 0 };
    history(await commit(state, (tracks) => dropClips(tracks, ids)));
    return { removed: ids.size };
  }
  const voices = state.rows.filter((row) => row.role === DIALOGUE && row.facts?.audio && row.volume > 0 && !isRoom(row.clip)
    && overlaps(row, state.from, state.to));
  if (!voices.length) throw new Error('No audible dialogue in this range.');
  /* the take: the recording that carries most of the talking */
  const cover = new Map();
  for (const row of voices) cover.set(row.clip.src, (cover.get(row.clip.src) ?? 0) + row.end - row.at);
  const main = [...cover].sort((a, b) => b[1] - a[1])[0][0];
  const take = voices.find((row) => row.clip.src === main);
  const file = fileOf(root, '', href(take.clip.src));
  const quiet = quietestStretch(await takePcm(file, take.clip.stream, 0, Math.min(take.facts.duration, 300)), 16000);
  if (!quiet) throw new Error('This take has no quiet stretch with the room in it, so there is no room tone to use.');
  const from = ms(Math.max(state.from, Math.min(...voices.map((row) => row.at))));
  const to = ms(Math.min(state.to, Math.max(...voices.map((row) => row.end))));
  const span = ms(to - from);
  if (span < 0.5) throw new Error('The dialogue here is too short for room tone.');
  return inScratch(state, async (dir, publish) => {
    const { input: source, map, format } = audioInput(file, take.clip.stream, quiet.at, quiet.at + 0.5);
    const tone = join(dir, 'tone.wav');
    await audioFFmpeg(['-v', 'error', ...source, ...map, '-af', `${format},asetpts=N/SR/TB,apad=whole_dur=0.5,atrim=duration=0.5`, ...WAV, tone], signal);
    let loop = tone, length = 0.5;
    if (span > 20) {
      loop = join(dir, 'bed.wav');
      await loopMusic(tone, loop, 20, loopFit(0.5, 20), signal);
      length = 20;
    }
    const name = idFor('room-tone');
    const path = `assets/audio/room/${name}.wav`;
    await loopMusic(loop, await publish(path), span, loopFit(length, span), signal);
    const edge = fittedFade([0.3, 0.3], span).map((x) => Math.floor(x * 1000) / 1000);
    const clip = { id: name, src: path, at: from, time: [0, span], volume: Number((take.volume * dbGain(-3)).toPrecision(6)), overrides: [{ fade: edge }],
      attrs: { title: 'Room tone', 'data-room-tone': 'true', 'data-sound-role': 'sfx', 'data-sound-manual': 'true' } };
    signal?.throwIfAborted();
    const saved = await commit(state, (tracks) => {
      if (ids.size) dropClips(tracks, ids);
      tracks.push({ clips: [clip], attrs: { title: 'Room tone', 'data-sound-role': 'sfx' } });
    });
    history(saved);
    return { clip: name, range: [from, to], from: take.clip.src, at: quiet.at, level: quiet.level, db: -3, ...(ids.size ? { replaced: ids.size } : {}) };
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
