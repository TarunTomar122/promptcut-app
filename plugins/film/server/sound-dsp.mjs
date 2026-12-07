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
  const graph = [`[0:a:0]${STEREO},asplit=${count}${parts.join('')}`];
  let left = parts[0];
  for (let i = 1; i < count; i++) {
    const next = i === count - 1 ? '[loop]' : `[x${i}]`;
    graph.push(`${left}${parts[i]}acrossfade=d=${cross}:c1=tri:c2=tri${next}`);
    left = next;
  }
  await audioFFmpeg(['-v', 'error', ...input, '-filter_complex', graph.join(';'), '-map', '[loop]', '-t', String(duration), ...WAV, out], signal);
}

/**
 * How hard to denoise a recording with this noise floor (dBFS, its quietest tenth): a quiet room barely (6 dB, the
 * noise taken as -45 dB), a noisy one up to 18 dB, the noise taken where it was measured.
 * @param {number | null} floor
 */
export function denoiseFor(floor) {
  if (!Number.isFinite(floor) || floor < -62) return { nr: 6, nf: -45 };
  const nr = Math.round(Math.max(6, Math.min(18, 6 + (floor + 60) * 0.4)));
  const nf = Math.round(Math.max(-80, Math.min(-20, floor + 1)));
  return { nr, nf };
}

/** The level of the quietest tenth of a sound, in 50 ms steps (mono samples): its noise floor, in dBFS. @param {Float32Array} pcm @param {number} rate */
export function noiseFloor(pcm, rate) {
  const size = Math.round(rate * 0.05);
  const levels = [];
  for (let i = 0; i + size <= pcm.length; i += size) {
    let sum = 0;
    for (let j = i; j < i + size; j++) sum += pcm[j] * pcm[j];
    levels.push(10 * Math.log10(sum / size + 1e-20));
  }
  if (!levels.length) return null;
  levels.sort((a, b) => a - b);
  return Math.round(levels[Math.floor(levels.length * 0.1)] * 10) / 10;
}

/** `denoise`: off, on (gentle), or how hard ({ nr, nf }: denoiseFor). */
export const voiceFilters = (denoise = true) => [
  'highpass=f=80', ...(denoise ? [`afftdn=nr=${denoise === true ? 6 : denoise.nr}:nf=${denoise === true ? -45 : denoise.nf}`] : []),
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

export function validateCues(cues) {
  const ordered = cues.toSorted((a, b) => a.at - b.at);
  const last = new Map();
  let start = 0, densest = 0;
  for (const [i, cue] of ordered.entries()) {
    if (cue.id === ordered[i - 1]?.id) throw new Error(`Repeat at ${cue.at}s: vary back-to-back sounds.`);
    if (cue.at - (last.get(cue.id) ?? -Infinity) < 3) throw new Error(`Repeat at ${cue.at}s: wait at least 3 seconds before reusing that sound.`);
    last.set(cue.id, cue.at);
    while (cue.at - ordered[start].at >= 30) start++;
    densest = Math.max(densest, i - start + 1);
    if (densest > 9) throw new Error(`Too many cues near ${cue.at}s: at most 9 in any 30 seconds.`);
  }
  return densest > 4 ? `${densest} effects in a 30-second window. Check whether adjacent hits can share one cue.` : null;
}
