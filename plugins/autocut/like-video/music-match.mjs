/**
 * Music like a video's: the sound of a piece of music as a few numbers (its profile: tempo and how clear its beat is,
 * where its energy sits from bass to air, how bright, how noisy or tonal, and how busy), and the
 * free tracks of Promptcut's music catalogue nearest to it.
 *
 * The same profile is taken of every catalogue track (scripts/build-music-catalogue.mjs) and of the music under a reference
 * video: its music alone when its voice was taken out (src/music-split), else what is heard in its pauses (the
 * spectrum) and the clearer of its whole beat and its kick (to 110 Hz). Levels are left out: music under a voice is
 * quiet, and how clear its beat is and how busy it is are left out too when a voice is over it.
 */
import { estimateTempo, fft } from '../reel/dsp.mjs';

export const PROFILE_SR = 22050;
const N = 2048, HOP = 1024;
/* the bands, Hz: sub and bass, low mids, mids, presence, air */
const BANDS = [0, 150, 500, 2000, 6000, Infinity];
const r3 = (x) => Math.round(x * 1000) / 1000;

/**
 * How much new sound each moment brings (spectral flux, half-wave, log-compressed, as reel/dsp.mjs spectralFlux), over
 * the whole spectrum and over the kick's bins alone (to 110 Hz, where a voice hardly reaches), in one pass.
 */
function fluxes(pcm, sr, { n = 1024, hop = 256, kickHz = 110 } = {}) {
  const frames = Math.max(0, Math.floor((pcm.length - n) / hop) + 1);
  const env = new Float32Array(frames), kick = new Float32Array(frames);
  const win = new Float32Array(n).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n));
  const bins = n / 2, lowest = Math.max(1, Math.round((30 * n) / sr)), top = Math.round((kickHz * n) / sr);
  let prev = new Float32Array(bins), mag = new Float32Array(bins);
  const re = new Float64Array(n), im = new Float64Array(n);
  for (let f = 0; f < frames; f++) {
    const at = f * hop;
    for (let i = 0; i < n; i++) { re[i] = pcm[at + i] * win[i]; im[i] = 0; }
    fft(re, im);
    let sum = 0, low = 0;
    for (let k = lowest; k < bins; k++) {
      mag[k] = Math.log1p((1000 * Math.hypot(re[k], im[k])) / n);
      if (!f) continue;
      const rise = Math.max(0, mag[k] - prev[k]);
      sum += rise;
      if (k <= top) low += rise;
    }
    env[f] = sum; kick[f] = low;
    [prev, mag] = [mag, prev];
  }
  return { env, kick, rate: sr / hop };
}

/**
 * The profile of music as heard in `pcm` (mono at `sr`). `mixed`: a voice plays over it, so the spectrum is read from
 * its quietest frames and the beat from whichever of the whole and the kick is clearer. Null when there is too little
 * to hear.
 * @param {Float32Array} pcm @param {{ sr?: number, mixed?: boolean }} [options]
 */
export function musicProfile(pcm, { sr = PROFILE_SR, mixed = false } = {}) {
  /* past a short intro, at most two and a half minutes */
  const skip = pcm.length > 40 * sr ? 5 * sr : 0;
  const part = pcm.subarray(skip, Math.min(pcm.length, skip + 150 * sr));
  const frames = Math.floor((part.length - N) / HOP) + 1;
  if (frames < 40) return null;
  const win = new Float32Array(N).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
  const re = new Float64Array(N), im = new Float64Array(N);
  const bins = N / 2;
  const edge = BANDS.map((hz) => Math.min(bins, Math.round((hz * N) / sr)));
  const each = [];
  for (let f = 0; f < frames; f++) {
    const at = f * HOP;
    let power = 0;
    for (let i = 0; i < N; i++) { const v = part[at + i] * win[i]; re[i] = v; im[i] = 0; power += v * v; }
    const db = 10 * Math.log10(power / N + 1e-12);
    if (db < -70) continue;
    fft(re, im);
    const bands = new Float64Array(BANDS.length - 1);
    let total = 0, weighted = 0, logSum = 0, count = 0;
    for (let k = 1; k < bins; k++) {
      const p = re[k] * re[k] + im[k] * im[k];
      total += p;
      weighted += p * ((k * sr) / N);
      logSum += Math.log(p + 1e-20);
      count++;
      for (let b = 0; b < bands.length; b++) if (k >= edge[b] && k < edge[b + 1]) { bands[b] += p; break; }
    }
    if (!(total > 0)) continue;
    const flatness = Math.exp(logSum / count) / (total / count);
    each.push({ db, bands: Array.from(bands, (p) => p / total), centroid: weighted / total, flatness });
  }
  if (each.length < 30) return null;
  /* under a voice: the quietest fifth of the frames that still have sound, where the music is alone or nearly */
  let use = each;
  if (mixed) {
    const sorted = each.map((e) => e.db).sort((a, b) => a - b);
    const loud = sorted[Math.floor(sorted.length * 0.95)];
    /* not the room's own hiss in its silences (more than 35 dB under the voice), nor the very quietest left */
    const quiet = each.filter((e) => e.db > loud - 35).sort((a, b) => a.db - b.db);
    const skip = Math.floor(quiet.length * 0.05);
    use = quiet.slice(skip, skip + Math.max(30, Math.floor(quiet.length * 0.2)));
  }
  const mean = (pick) => use.reduce((s, e) => s + pick(e), 0) / use.length;
  const bands = BANDS.slice(0, -1).map((_, b) => mean((e) => e.bands[b]));
  /* the beat: over the whole of it, or under a voice its kick when that is clearer */
  const { env, kick, rate } = fluxes(part, sr);
  let tempo = estimateTempo(env, rate);
  if (mixed) {
    const low = estimateTempo(kick, rate);
    if (low.clarity > tempo.clarity) tempo = low;
  }
  /* how busy: onsets a second, the envelope's peaks well over its median */
  const sortedEnv = Float32Array.from(env).sort();
  const bar = sortedEnv[Math.floor(sortedEnv.length * 0.5)] * 2.2 + 1e-9;
  let onsets = 0;
  for (let i = 1; i + 1 < env.length; i++) if (env[i] > bar && env[i] >= env[i - 1] && env[i] > env[i + 1]) { onsets++; i += Math.round(rate * 0.07); }
  return {
    bpm: r3(tempo.bpm), beat: r3(tempo.clarity),
    bands: bands.map(r3), centroid: Math.round(mean((e) => e.centroid)), flatness: r3(mean((e) => e.flatness)),
    busy: r3(onsets / (env.length / rate)),
    ...(mixed ? { mixed: true } : {}),
  };
}

/* a profile as numbers to compare: logs where people hear ratios. The last two (how busy, how clear the beat) are
   the voice's as much as the music's when a voice is over it, so they count only between clean profiles. */
const vector = (p) => [
  ...p.bands.map((s) => Math.log10(Math.max(s, 1e-4))),
  Math.log2(Math.max(p.centroid, 50)),
  Math.log10(Math.max(p.flatness, 1e-4)),
  Math.log2(1 + p.busy),
  p.beat,
];
const WEIGHTS = [1, 1.2, 1, 1, 0.8, 1.4, 0.7, 1.1, 1.3];
const CLEAN_ONLY = 2;

/** How far a tempo is from another, in octaves, a double or half counting nearly as the same. */
function tempoGap(a, b) {
  const d = Math.abs(Math.log2(a / b));
  return Math.min(d, Math.abs(d - 1) + 0.15);
}

/**
 * The catalogue's tracks nearest the profile, nearest first: each with its distance and why it is near, said short.
 * `tracks`: catalogue entries with a `profile`.
 * @param {ReturnType<typeof musicProfile>} profile @param {{ id: string, profile: any }[]} tracks
 */
export function nearestMusic(profile, tracks, { limit = 3 } = {}) {
  const usable = tracks.filter((t) => t.profile);
  if (!profile || !usable.length) return [];
  /* each number counted by how much it varies over the catalogue */
  const all = usable.map((t) => vector(t.profile));
  const spread = all[0].map((_, i) => {
    const values = all.map((v) => v[i]);
    const m = values.reduce((s, v) => s + v, 0) / values.length;
    return Math.max(1e-3, Math.sqrt(values.reduce((s, v) => s + (v - m) ** 2, 0) / values.length));
  });
  const mine = vector(profile);
  return usable.map((track, n) => {
    const v = all[n];
    let sum = 0;
    const count = profile.mixed || track.profile.mixed ? v.length - CLEAN_ONLY : v.length;
    for (let i = 0; i < count; i++) sum += WEIGHTS[i] * ((v[i] - mine[i]) / spread[i]) ** 2;
    /* tempo counts as much as its beats are heard, in both */
    const beat = Math.min(profile.beat, track.profile.beat);
    sum += 6 * Math.min(1, beat * 3) * (tempoGap(profile.bpm, track.profile.bpm) / 0.25) ** 2;
    return { track, distance: Math.sqrt(sum) };
  }).sort((a, b) => a.distance - b.distance).slice(0, limit).map(({ track, distance }) => ({ ...track, distance: r3(distance), why: whyNear(profile, track.profile) }));
}

/** What the two have in common, in a few words: their tempo when both have a beat, and how they sound. */
export function whyNear(a, b) {
  const words = [];
  if (a.beat >= 0.12 && b.beat >= 0.12 && tempoGap(a.bpm, b.bpm) < 0.08) words.push(`about ${Math.round(b.bpm)} BPM`);
  else if (!a.mixed && !b.mixed && a.beat < 0.08 && b.beat < 0.08) words.push('no strong beat');
  const bright = (p) => (p.centroid > 1000 ? 'bright' : p.centroid < 400 ? 'warm' : 'balanced');
  if (bright(a) === bright(b)) words.push(bright(b));
  const bass = (p) => p.bands[0] > 0.45 ? 'bass-heavy' : p.bands[0] < 0.15 ? 'light low end' : null;
  if (bass(a) && bass(a) === bass(b)) words.push(bass(b));
  const busy = (p) => (p.busy > 3.2 ? 'busy' : p.busy < 1.2 ? 'sparse' : null);
  if (!a.mixed && !b.mixed && busy(a) && busy(a) === busy(b)) words.push(busy(b));
  return words.join(', ');
}
