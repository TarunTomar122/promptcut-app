/**
 * The sound of a talking-head video, read in plain JS from mono PCM (16 kHz floats): how long its pauses are (how
 * tightly it is cut), and whether music plays under the voice and how far under it. Pure: no files, no processes.
 *
 * Pauses: the level in 20 ms frames, a frame quiet when it is well under the voice's loud frames (and above the floor,
 * when a bed of music keeps the floor up); a pause is a run of quiet frames of 0.12 s or more between speech.
 * Music under the voice: the quietest frames (the pauses, where only the bed is left) against the voice's loud ones,
 * over the whole sound and in its bass (40–250 Hz, where a song's bass and kick play on through the pauses). A bed
 * keeps them some 16–25 dB under the voice; a room's own tone sits 30 dB or more under it. Between the two, a steady
 * beat in the top of the sound (a song's hats and snares, over 5 kHz, where a voice has little) decides it.
 */
import { estimateTempo, fft, spectralFlux } from '../reel/dsp.mjs';

export const SR = 16000;
const FRAME = 320; // 20 ms
const r2 = (v) => Math.round(v * 100) / 100;
const r3 = (v) => Math.round(v * 1000) / 1000;
const pct = (sorted, f) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(f * sorted.length)))] ?? -120;

/** Level of each 20 ms frame, in dB (full scale). */
export function frameLevels(pcm) {
  const out = new Float32Array(Math.floor(pcm.length / FRAME));
  for (let f = 0; f < out.length; f++) {
    let s = 0;
    for (let i = f * FRAME; i < (f + 1) * FRAME; i++) s += pcm[i] * pcm[i];
    out[f] = 10 * Math.log10(s / FRAME + 1e-12);
  }
  return out;
}

/**
 * The pauses between speech: their lengths in seconds, from `levels` (frameLevels). `quietBelow` is the level under
 * which a frame is a pause.
 */
export function pausesOf(levels, quietBelow, { least = 0.12 } = {}) {
  const step = FRAME / SR;
  const out = [];
  let run = 0, spoke = false;
  for (const db of levels) {
    if (db < quietBelow) { run++; continue; }
    if (spoke && run * step >= least) out.push(r2(run * step));
    run = 0;
    spoke = true;
  }
  return out;
}

/**
 * Sound's music level (MUSIC_DEPTH: the bed low 22 dB under the voice's loudness, medium 19, high 16) for pauses
 * `depth` dB under the voice's loud frames, as measured here over the whole sound. Measured the same way, an edit Sound
 * mixed (the music ducked under the voice) leaves its pauses some 9 dB further under: low about 31, medium 28, high 25.
 */
export function musicLevel(depth) {
  return depth >= 30 ? 'low' : depth >= 26.5 ? 'medium' : 'high';
}

/** The pace a pause pattern is cut to (planner.mjs PACES: tight keeps pauses near 0.22 s, natural 0.34, loose 0.57). */
export function paceFromPauses({ median, p75, longShare }) {
  if (!(median > 0)) return 'natural';
  if (p75 <= 0.4 && longShare <= 0.12) return 'tight';
  if (p75 >= 0.75 || longShare >= 0.35) return 'loose';
  return 'natural';
}

/** `pcm` high-passed at `hz` (two RBJ biquads, 24 dB an octave). */
export function highPass(pcm, hz, sr = SR) {
  const w = (2 * Math.PI * hz) / sr, alpha = Math.sin(w) / Math.SQRT2, cos = Math.cos(w), a0 = 1 + alpha;
  const b0 = (1 + cos) / 2 / a0, b1 = -(1 + cos) / a0, b2 = b0, a1 = (-2 * cos) / a0, a2 = (1 - alpha) / a0;
  let out = pcm;
  for (let pass = 0; pass < 2; pass++) {
    const y = new Float32Array(out.length);
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < out.length; i++) {
      const x = out[i];
      const v = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = x; y2 = y1; y1 = v; y[i] = v;
    }
    out = y;
  }
  return out;
}

/** How clearly a steady beat plays over 5 kHz in the first three minutes (estimateTempo's clarity, 0–1). */
export function topBeat(pcm, sr = SR) {
  const top = highPass(pcm.subarray(0, Math.min(pcm.length, 180 * sr)), 5000, sr);
  const { env, rate } = spectralFlux(top, sr);
  return env.length > rate * 8 ? estimateTempo(env, rate).clarity : 0;
}

/** The bass (40–250 Hz) of each frame starting at `starts`, in dB: 1024-sample windows. */
function bassOf(pcm, starts, n = 1024) {
  const lo = Math.round((40 * n) / SR), hi = Math.round((250 * n) / SR);
  const re = new Float64Array(n), im = new Float64Array(n);
  return starts.map((at) => {
    for (let i = 0; i < n; i++) { re[i] = (pcm[at + i] ?? 0) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n)); im[i] = 0; }
    fft(re, im);
    let sum = 0;
    for (let k = lo; k < hi; k++) sum += re[k] * re[k] + im[k] * im[k];
    return 10 * Math.log10(sum + 1e-12);
  });
}

const median = (values) => { const v = [...values].sort((a, b) => a - b); return v[v.length >> 1] ?? 0; };

/**
 * Whether music plays under the voice: how far under the voice's loud frames the pauses sit (dB, over the whole sound
 * and in its bass) and how clearly a beat plays over 5 kHz.
 */
export const bedUnder = ({ depth, bassDepth, beat }) => depth <= 25.5 || bassDepth <= 24 || ((depth <= 30 || bassDepth <= 28) && beat >= 0.12);

/**
 * What the sound says of the edit (see the top of this file). Returns `{ silent }` when there is nothing to hear; else
 * the voice's loud level, the pauses (count a minute, median, p75, the share over 0.6 s), the pace they mean, and
 * `music`: `{ under, depth (dB under the voice), tonal (flatness), level: low|medium|high }`.
 * @param {Float32Array} pcm mono at SR
 */
export function soundFacts(pcm) {
  const levels = frameLevels(pcm);
  if (levels.length < 50) return { silent: true };
  const sorted = Float32Array.from(levels).sort();
  const loud = pct(sorted, 0.95);
  if (loud < -55) return { silent: true };
  /* the part with sound: the digital silence before and after left out */
  const first = levels.findIndex((db) => db > loud - 40), last = levels.findLastIndex((db) => db > loud - 40);
  const active = levels.subarray(first, last + 1);
  const act = Float32Array.from(active).sort();
  const floor = pct(act, 0.08);
  const depth = loud - floor;
  /* the bass of the quietest tenth of the frames (the pauses) against that of the loudest 15 % (the voice) */
  const quietCut = pct(act, 0.1), loudCut = pct(act, 0.85);
  const quiet = [], voiced = [];
  for (let f = 0; f < active.length; f += 2) {
    if (active[f] <= quietCut && active[f] > loud - 45) quiet.push((first + f) * FRAME);
    else if (active[f] >= loudCut) voiced.push((first + f) * FRAME);
  }
  const thin = (list) => list.filter((_, i) => i % Math.max(1, Math.ceil(list.length / 1500)) === 0);
  const bassDepth = quiet.length && voiced.length ? median(bassOf(pcm, thin(voiced))) - median(bassOf(pcm, thin(quiet))) : 99;
  const beat = depth <= 30 || bassDepth <= 28 ? topBeat(pcm) : 0;
  const under = bedUnder({ depth, bassDepth, beat });
  const quietBelow = under ? floor + Math.max(4, Math.min(10, (depth - 8) / 2)) : Math.max(floor + 6, loud - 26);
  const pauses = pausesOf(active, quietBelow);
  const ps = [...pauses].sort((a, b) => a - b);
  const minutes = active.length * FRAME / SR / 60;
  const pause = { perMinute: r2(pauses.length / Math.max(minutes, 1 / 60)), median: ps.length ? pct(ps, 0.5) : 0,
    p75: ps.length ? pct(ps, 0.75) : 0, longShare: ps.length ? r2(ps.filter((p) => p > 0.6).length / ps.length) : 0 };
  const level = musicLevel(depth);
  return {
    silent: false, loud: r2(loud), floor: r2(floor), seconds: r3(active.length * FRAME / SR),
    pause, pace: paceFromPauses(pause),
    music: { under, depth: r2(depth), bassDepth: r2(bassDepth), beat: r3(beat), ...(under ? { level } : {}) },
  };
}
