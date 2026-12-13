// Local audio processing. Sources are resolved by the caller, and filter expressions use checked numbers.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { audioChannels, soundIndex, sourceAudioClock } from 'promptcut/kernel/media-tools';
import { dbGain } from 'promptcut/kernel/sound-engine';
import { sliceAudioCurve, VOICE_JOIN } from '../lib/film-doc.mjs';

const run = promisify(execFile);
export const JOIN = VOICE_JOIN;
export const ms = (n) => Math.round(n * 1000) / 1000;
export const WAV = ['-c:a', 'pcm_f32le', '-ar', '48000'];
export const STEREO = 'aresample=48000,aformat=channel_layouts=stereo';

export async function audioFFmpeg(args, signal) {
  const opts = { windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeout: 600_000, signal };
  const { stderr } = await run('ffmpeg', ['-nostdin', '-hide_banner', '-nostats', '-y', ...args], opts);
  return stderr;
}

/** Two source starts less than one attack/release apart stay under one duck. */
export function duckCurve(windows, length, depth = 8) {
  const merged = [];
  for (const [start, end] of windows.toSorted((a, b) => a[0] - b[0])) {
    if (end <= -0.4 || start >= length + 0.15) continue;
    const prev = merged.at(-1);
    if (prev && start - prev[1] <= 0.55) prev[1] = Math.max(prev[1], end);
    else merged.push([start, end]);
  }
  const low = dbGain(-depth);
  const raw = merged.flatMap(([start, end]) => [[start - 0.15, 1], [start, low], [end, low], [end + 0.4, 1]]);
  if (!raw.length) return [[0, 1]];
  return sliceAudioCurve(raw, 0, length);
}

export function loopFit(sourceLength, length, bpm) {
  if (sourceLength >= length) return { span: length, count: 1, cross: 0 };
  const bar = bpm > 0 ? 240 / bpm : 0;
  const span = bar && sourceLength >= 2 * bar ? ms(Math.floor(sourceLength / bar) * bar) : Math.floor(sourceLength * 1000) / 1000;
  if (span < 0.05) throw new Error('The music sample is too short to loop.');
  const cross = Math.min(0.08, ms(span / 4));
  return { span, cross, count: Math.ceil((length - cross) / (span - cross)) };
}

export async function loopMusic(file, out, duration, plan, signal) {
  const { span, cross, count } = plan;
  const input = ['-t', String(span), '-i', file, '-vn'];
  const parts = Array.from({ length: count }, (_, i) => `[s${i}]`);
  if (count > 256) throw new Error('Use a longer music track for this range.');
  /* one piece (a bed no longer than its sample): nothing to join */
  const graph = [count === 1 ? `[0:a:0]${STEREO}[loop]` : `[0:a:0]${STEREO},asplit=${count}${parts.join('')}`];
  let left = parts[0];
  for (let i = 1; i < count; i++) {
    const next = i === count - 1 ? '[loop]' : `[x${i}]`;
    graph.push(`${left}${parts[i]}acrossfade=d=${cross}:c1=tri:c2=tri${next}`);
    left = next;
  }
  await audioFFmpeg(['-v', 'error', ...input, '-filter_complex', graph.join(';'), '-map', '[loop]', '-t', String(duration), ...WAV, out], signal);
}

/** Digital silence: a frame at or under this (dBFS) is a gap an edit left, not a room. */
export const SILENT = -88;
/** Room tone is quiet: no stretch louder than this (dBFS) is room, whatever the take is like. */
export const ROOM_CEILING = -45;
const STEP = 0.05;

/**
 * A recording's sound, mono, read as 16-bit (five minutes at 16 kHz is under 10 MB): its own sample rate unless `rate`
 * is given (said back as `rate`). `stream`: which of its sounds (from 1).
 * @param {string} file @param {{ from?: number, to?: number, stream?: number, rate?: number, signal?: AbortSignal }} [options]
 * @returns {Promise<{ pcm: Float32Array, rate: number }>}
 */
export async function decodePcm(file, { from = 0, to, stream, rate, signal } = {}) {
  const { stdout, stderr } = await run('ffmpeg', ['-nostdin', '-hide_banner', '-nostats', ...(from > 0 ? ['-ss', String(from)] : []),
    ...(to > from ? ['-t', String(to - from)] : []), '-i', file, '-map', `0:a:${soundIndex(stream)}`, '-vn', '-ac', '1',
    ...(rate ? ['-ar', String(rate)] : []), '-f', 's16le', '-'], { windowsHide: true, encoding: 'buffer', maxBuffer: 32 << 20, timeout: 120_000, signal });
  const heard = rate ?? Number(/Audio:.*?(\d+) Hz/.exec(stderr.toString())?.[1]);
  if (!(heard > 0)) throw new Error('Could not read the sound.');
  const pcm = new Float32Array(stdout.length >> 1);
  for (let i = 0; i < pcm.length; i++) pcm[i] = stdout.readInt16LE(i * 2) / 32768;
  return { pcm, rate: heard };
}

/** Its level in 50 ms frames, dBFS. @param {Float32Array} pcm @param {number} rate */
export function frameLevels(pcm, rate) {
  const size = Math.round(rate * STEP);
  const levels = [];
  for (let i = 0; i + size <= pcm.length; i += size) {
    let sum = 0;
    for (let j = i; j < i + size; j++) sum += pcm[j] * pcm[j];
    levels.push(10 * Math.log10(sum / size + 1e-20));
  }
  return levels;
}

/** Its noise floor: the quietest tenth of its frames, digital silence left out (dBFS); null when all of it is silence. @param {Float32Array} pcm @param {number} rate */
export function noiseFloor(pcm, rate) {
  const levels = frameLevels(pcm, rate).filter((db) => db > SILENT).sort((a, b) => a - b);
  return levels.length ? Math.round(levels[Math.floor(levels.length * 0.1)] * 10) / 10 : null;
}

/**
 * How hard to denoise a recording with this noise floor (dBFS, measured over the whole take): a quiet room barely
 * (6 dB, the noise taken as -45 dB), a noisy one up to 12 dB (more makes a voice sound robotic), the noise taken just
 * under where it was measured.
 * @param {number | null} floor
 */
export function denoiseFor(floor) {
  if (!Number.isFinite(floor) || floor < -62) return { nr: 6, nf: -45 };
  const nr = Math.round(Math.max(6, Math.min(12, 6 + (floor + 60) * 0.3)));
  const nf = Math.round(Math.max(-80, Math.min(-20, floor - 2)));
  return { nr, nf };
}

/**
 * Where the quietest stretch of `length` seconds starts that still has the room in it: never one with digital silence
 * in it, never one louder than the take's quietest tenth by 10 dB (talking), never one over ROOM_CEILING (a take that
 * never stops talking or playing). Null when the take has no such stretch.
 * @param {Float32Array} pcm @param {number} rate @param {number} [length] @returns {{ at: number, level: number } | null}
 */
export function quietestStretch(pcm, rate, length = 0.5) {
  const levels = frameLevels(pcm, rate);
  const count = Math.round(length / STEP);
  const audible = levels.filter((db) => db > SILENT).sort((a, b) => a - b);
  if (levels.length < count || !audible.length) return null;
  const ceiling = Math.min(audible[Math.floor(audible.length * 0.1)] + 10, ROOM_CEILING);
  let best = null;
  for (let k = 0; k + count <= levels.length; k++) {
    const part = levels.slice(k, k + count);
    if (part.some((db) => db <= SILENT || db > ceiling)) continue;
    const level = 10 * Math.log10(part.reduce((sum, db) => sum + 10 ** (db / 10), 0) / count);
    if (!best || level < best.level) best = { at: ms(k * STEP), level: Math.round(level * 10) / 10 };
  }
  return best;
}

/** `denoise`: off, on (gentle), or how hard ({ nr, nf }: denoiseFor).
 * audioInput supplies 48 kHz. afftdn delays the samples by two 12.5 ms hops.
 * Flush the tail before removing this delay so each word stays on its source clock. */
export const voiceFilters = (denoise = true) => [
  'highpass=f=80', ...(denoise ? [
    'apad=pad_len=1200',
    `afftdn=nr=${denoise === true ? 6 : denoise.nr}:nf=${denoise === true ? -45 : denoise.nf}`,
    'atrim=start_sample=1200', 'asetpts=N/SR/TB',
  ] : []),
  'deesser=i=0.25:m=0.35:f=0.5',
  'acompressor=threshold=0.1:ratio=2:attack=15:release=120:knee=2.8:makeup=1.5',
  'equalizer=f=2800:t=o:w=1.25:g=1.5',
];

/** On the source clock, with gaps and delay preserved. Keep mono at the level used by Studio's mixer. */
export function audioInput(file, stream, from, to) {
  const map = ['-map', `0:a:${soundIndex(stream)}`, '-vn'];
  const input = ['-ss', String(from), '-t', String(to - from), '-i', file];
  const format = audioChannels(file, stream) === 1 ? 'pan=stereo|c0=c0|c1=c0,' + STEREO : STEREO;
  return { input, map, format: `${sourceAudioClock(48000)},${format}` };
}

/** Seconds after which the same effect may play again, even straight after itself. */
export const REUSE = 8;

export function validateCues(cues) {
  const ordered = cues.toSorted((a, b) => a.at - b.at);
  const last = new Map();
  let start = 0, densest = 0;
  for (const [i, cue] of ordered.entries()) {
    /* the same sound again: fine 8 s on (it is varied a little); sooner only with another between, never under 3 s */
    const since = cue.at - (last.get(cue.id) ?? -Infinity);
    if (cue.id === ordered[i - 1]?.id && since < REUSE) throw new Error(`Repeat at ${cue.at}s: vary back-to-back sounds, or leave ${REUSE} seconds between them.`);
    if (since < 3) throw new Error(`Repeat at ${cue.at}s: wait at least 3 seconds before reusing that sound.`);
    last.set(cue.id, cue.at);
    while (cue.at - ordered[start].at >= 30) start++;
    densest = Math.max(densest, i - start + 1);
    if (densest > 9) throw new Error(`Too many cues near ${cue.at}s: at most 9 in any 30 seconds.`);
  }
  return densest > 4 ? `${densest} effects in a 30-second window. Check whether adjacent hits can share one cue.` : null;
}
