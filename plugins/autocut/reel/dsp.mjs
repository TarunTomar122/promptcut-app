/**
 * The sound of a reel, read in plain JS from mono PCM (16–22 kHz floats, as ffmpeg gives them): how strongly the sound
 * changes moment to moment (spectral flux), the song's tempo and beat grid fitted over its whole length, and the sharp
 * hits of its first seconds (camera-shutter clicks, claps) found in time to a couple of milliseconds, grouped into
 * bursts. Pure: no files, no processes.
 */

const r3 = (t) => Math.round(t * 1000) / 1000;

/** In-place radix-2 FFT of `re`/`im` (length a power of two). */
export function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
  }
}

/**
 * Spectral flux: per hop, how much louder the log spectrum got (rises only), summed over its bins. `rate` is its
 * values per second; value i describes the moment i / rate (the hop's window centre).
 * @param {Float32Array} pcm @param {number} sr
 */
export function spectralFlux(pcm, sr, { n = 1024, hop = 128 } = {}) {
  const frames = Math.max(0, Math.floor((pcm.length - n) / hop) + 1);
  const env = new Float32Array(frames);
  const win = new Float32Array(n).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n));
  const bins = n / 2, lowest = Math.max(1, Math.round((30 * n) / sr));
  let prev = new Float32Array(bins);
  const re = new Float64Array(n), im = new Float64Array(n);
  for (let f = 0; f < frames; f++) {
    const at = f * hop;
    for (let i = 0; i < n; i++) { re[i] = pcm[at + i] * win[i]; im[i] = 0; }
    fft(re, im);
    const mag = new Float32Array(bins);
    let sum = 0;
    for (let k = lowest; k < bins; k++) {
      mag[k] = Math.log1p(1000 * Math.hypot(re[k], im[k]) / n);
      if (f) sum += Math.max(0, mag[k] - prev[k]);
    }
    env[f] = sum;
    prev = mag;
  }
  /* each value describes its window's centre: shift by half a window so index i is at i / rate */
  const shift = Math.round(n / 2 / hop);
  const out = new Float32Array(frames + shift);
  out.set(env, shift);
  return { env: out, rate: sr / hop };
}

/** The envelope less its moving average (a second around each value), negatives cut: what stands out. */
function standOut(env, rate) {
  const w = Math.max(1, Math.round(rate / 2));
  const out = new Float32Array(env.length);
  let acc = 0;
  const sums = new Float64Array(env.length + 1);
  for (let i = 0; i < env.length; i++) { acc += env[i]; sums[i + 1] = acc; }
  for (let i = 0; i < env.length; i++) {
    const a = Math.max(0, i - w), b = Math.min(env.length, i + w + 1);
    out[i] = Math.max(0, env[i] - (sums[b] - sums[a]) / (b - a));
  }
  return out;
}

const at = (env, x) => {
  const i = Math.floor(x);
  if (i < 0 || i + 1 >= env.length) return 0;
  return env[i] + (env[i + 1] - env[i]) * (x - i);
};

/**
 * The tempo: the beat period whose autocorrelation of the envelope is strongest, weighted toward ~110 BPM (an octave
 * either side counts for less), so a song is not read at double or half its speed. `clarity` (0–1): how much the
 * best period stands above the rest; music with a beat is well above 0.2, speech near 0.
 */
export function estimateTempo(env, rate, { min = 60, max = 190 } = {}) {
  const e = standOut(env, rate);
  const lo = Math.floor((60 / max) * rate), hi = Math.ceil((60 / min) * rate);
  let mean = 0;
  for (const v of e) mean += v;
  mean /= e.length || 1;
  const x = e.map((v) => v - mean);
  let zero = 0;
  for (const v of x) zero += v * v;
  const ac = new Float64Array(hi + 2);
  for (let lag = lo - 1; lag <= hi + 1; lag++) {
    let s = 0;
    for (let i = 0; i + lag < x.length; i++) s += x[i] * x[i + lag];
    ac[lag] = s / (zero || 1);
  }
  let best = -1, bestScore = -Infinity;
  const scores = [];
  for (let lag = lo; lag <= hi; lag++) {
    /* a beat period is confirmed by its double and half */
    const v = ac[lag] + 0.5 * (2 * lag <= hi + 1 ? ac[2 * lag] ?? 0 : 0);
    const bpm = (60 * rate) / lag;
    const score = v * Math.exp(-0.5 * (Math.log2(bpm / 110) / 0.9) ** 2);
    scores.push(score);
    if (score > bestScore) { bestScore = score; best = lag; }
  }
  if (best < 0) return { period: 0.5, bpm: 120, clarity: 0 };
  /* parabolic peak */
  const a = ac[best - 1], b = ac[best], c = ac[best + 1];
  const d = a - 2 * b + c;
  const lag = d ? best + (0.5 * (a - c)) / d : best;
  const sorted = [...scores].sort((p, q) => q - p);
  const median = sorted[Math.floor(sorted.length / 2)];
  return { period: lag / rate, bpm: (60 * rate) / lag, clarity: Math.max(0, Math.min(1, ac[best] - Math.max(0, median))) };
}

/**
 * A beat grid fitted to the envelope over the whole `duration`: the period (searched ±3 % around `period`, a tenth of
 * a millisecond at a time) and the phase whose beats land on the most sound. Returns the first beat at or after 0.
 */
export function fitBeatGrid(env, rate, period, duration) {
  const e = standOut(env, rate);
  let best = { score: -Infinity, period, phase: 0 };
  for (let p = period * 0.97; p <= period * 1.03; p += 0.0001) {
    const count = Math.floor(duration / p);
    for (let ph = 0; ph < p; ph += 0.002) {
      let s = 0;
      for (let k = 0; k <= count; k++) {
        const t = ph + k * p;
        if (t >= duration) break;
        s += at(e, t * rate);
      }
      s /= count + 1;
      if (s > best.score) best = { score: s, period: p, phase: ph };
    }
  }
  /* the phase to the millisecond */
  for (let ph = best.phase - 0.002; ph <= best.phase + 0.002; ph += 0.0002) {
    if (ph < 0) continue;
    let s = 0, n = 0;
    for (let t = ph; t < duration; t += best.period) { s += at(e, t * rate); n++; }
    if (n && s / n > best.score) best = { ...best, score: s / n, phase: ph };
  }
  return { period: Math.round(best.period * 10000) / 10000, first: r3(best.phase), bpm: Math.round((600 / best.period)) / 10 };
}

/** The beats of a grid from 0 to `duration`. */
export const beatTimes = ({ period, first }, duration) => {
  const out = [];
  for (let k = 0; first + k * period <= duration + 1e-9; k++) out.push(r3(first + k * period));
  return out;
};

/**
 * Sharp hits between `from` and `to` seconds: the sound above ~2.5 kHz (a two-pole high-pass), its energy every
 * `step` seconds in log, and where that jumps up most (each the largest within 25 ms, well above the window's
 * typical jump). Times to the millisecond.
 * @param {Float32Array} pcm @param {number} sr
 */
export function sharpOnsets(pcm, sr, { from = 0, to = 4, step = 0.002, cutoff = 2500, rise = 6 } = {}) {
  const a = Math.max(0, Math.floor(from * sr)), b = Math.min(pcm.length, Math.ceil(to * sr));
  /* a second-order (RBJ) high-pass */
  const w0 = (2 * Math.PI * cutoff) / sr, alpha = Math.sin(w0) / (2 * Math.SQRT1_2), cos = Math.cos(w0);
  const a0 = 1 + alpha;
  const b0 = (1 + cos) / 2 / a0, b1 = -(1 + cos) / a0, b2 = (1 + cos) / 2 / a0, a1 = (-2 * cos) / a0, a2 = (1 - alpha) / a0;
  const hop = Math.max(1, Math.round(step * sr));
  const energy = [];
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0, acc = 0, n = 0;
  for (let i = a; i < b; i++) {
    const x = pcm[i];
    const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x; y2 = y1; y1 = y;
    acc += y * y; n++;
    if (n === hop) { energy.push(10 * Math.log10(acc / n + 1e-10)); acc = 0; n = 0; }
  }
  /* the rise over 4 ms: a click's energy jumps tens of dB in a few milliseconds */
  const lag = Math.max(1, Math.round(0.004 / step));
  const jump = energy.map((v, i) => (i >= lag ? Math.max(0, v - energy[i - lag]) : 0));
  const sorted = [...jump].sort((p, q) => p - q);
  const typical = sorted[Math.floor(sorted.length * 0.6)] ?? 0;
  const span = Math.max(1, Math.round(0.025 / step));
  const hits = [];
  for (let i = 0; i < jump.length; i++) {
    const v = jump[i];
    if (v < typical + rise) continue;
    let top = true;
    for (let j = Math.max(0, i - span); j <= Math.min(jump.length - 1, i + span); j++) {
      if (jump[j] > v || (jump[j] === v && j < i)) { top = false; break; }
    }
    if (!top) continue;
    /* the start of the rise: the hop where the jump first passed half of its peak; and where the sound first left
       the quiet before it (the 30 ms before the hit), which a click's first, softer transient may be */
    let s = i;
    while (s > 0 && jump[s - 1] > v / 2) s--;
    let quiet = Infinity;
    for (let j = Math.max(0, i - 2 * span); j < Math.max(0, i - Math.round(span / 2)); j++) quiet = Math.min(quiet, energy[j]);
    let e = Math.max(0, s - lag);
    while (e > 0 && i - e < span && energy[e - 1] > quiet + 10) e--;
    const t = r3(from + (s - lag / 2) * step);
    hits.push({ t, first: Math.min(t, r3(from + e * step)), strength: Math.round(v * 10) / 10 });
  }
  return hits;
}

/** The gap most hits are apart from the next (a density over 3 ms), between `least` and `most` seconds. */
function commonGap(times, least, most) {
  const gaps = [];
  for (let i = 0; i < times.length; i++) {
    for (let j = i + 1; j < Math.min(times.length, i + 2); j++) {
      const d = times[j] - times[i];
      if (d >= least && d <= most) gaps.push(d);
    }
  }
  let best = 0, bestScore = 0;
  for (let g = least; g <= most; g += 0.001) {
    let score = 0;
    for (const d of gaps) score += Math.exp(-0.5 * ((d - g) / 0.003) ** 2);
    if (score > bestScore) { bestScore = score; best = g; }
  }
  return best;
}

/**
 * Bursts: runs of at least `least` hits on an even grid (a camera shutter's clicks, a drum roll), the grid's gap the
 * one most hits are apart (under `most` seconds). A run follows the grid from a hit, refitting it as it goes: a grid
 * point with a hit within a fifth of the gap counts; hits between points are strays; one point without a hit is a
 * missed click, two of three a pause, which ends the burst. The clicks are the fitted grid's points, moved to where
 * the first click's sound begins; the burst ends on its last hit (a final click a little off the grid included).
 */
export function burstsOf(hits, { least = 5, most = 0.15 } = {}) {
  const list = hits.map((h) => (typeof h === 'number' ? { t: h, first: h } : { t: h.t, first: h.first ?? h.t })).sort((p, q) => p.t - q.t);
  const times = list.map((h) => h.t);
  const g0 = commonGap(times, 0.03, most);
  if (!g0) return [];
  const out = [];
  let i = 0;
  while (i < list.length) {
    let a = times[i], g = g0;
    const members = [[0, a]];
    let last = 0;
    const missed = [];
    for (let k = 1; missed.filter((m) => m > k - 4).length < 2; k++) {
      const want = a + k * g;
      let near = -1;
      for (let j = i; j < times.length && times[j] <= want + 0.2 * g; j++) {
        if (Math.abs(times[j] - want) <= 0.2 * g && (near < 0 || Math.abs(times[j] - want) < Math.abs(times[near] - want))) near = j;
      }
      if (near < 0) { missed.push(k); continue; }
      members.push([k, times[near]]);
      last = k;
      /* the grid refitted (least squares) on the hits so far */
      const n = members.length;
      const mk = members.reduce((s, [x]) => s + x, 0) / n, mt = members.reduce((s, [, y]) => s + y, 0) / n;
      let cov = 0, v = 0;
      for (const [x, y] of members) { cov += (x - mk) * (y - mt); v += (x - mk) ** 2; }
      g = cov / v;
      a = mt - g * mk;
    }
    if (members.length >= least) {
      const lead = Math.max(0, Math.min(g / 3, list[i].t - list[i].first));
      const clicks = Array.from({ length: last + 1 }, (_, k) => r3(a - lead + k * g));
      const lastHit = members.at(-1)[1];
      const tail = times.find((t) => t > lastHit + 0.2 * g && t <= lastHit + 1.2 * g);
      const endAt = tail ?? lastHit;
      out.push({ start: clicks[0], end: r3(Math.max(clicks.at(-1), endAt)), gap: Math.round(g * 10000) / 10000, clicks });
      while (i < list.length && times[i] <= endAt + 0.2 * g) i++;
    } else i++;
  }
  return out;
}

/**
 * Where the cold open's flashes cut, on the bursts' clicks: every `step`-th click of each burst, so each flash lasts
 * about `each` seconds (the reference's own flash length), from 0, and the last click of the last burst the end of
 * the cold open. Null when no burst begins before `before` seconds.
 */
export function flashCuts(bursts, each, before = 3) {
  const used = bursts.filter((b) => b.start < before);
  if (!used.length) return null;
  const cuts = [0];
  for (const burst of used) {
    /* every n-th click of the burst, n from the reference's flash length; the burst's own clicks are kept, not a grid */
    const step = Math.max(1, Math.round(each / burst.gap));
    for (let k = 0; k < burst.clicks.length - 1; k += step) {
      const t = burst.clicks[k];
      if (t - cuts.at(-1) >= 0.05) cuts.push(t);
    }
  }
  const end = used.at(-1).end;
  if (end - cuts.at(-1) < Math.min(0.08, each / 2)) cuts.pop();
  cuts.push(end);
  return { cuts: cuts.map(r3), end: r3(end) };
}

/** Shot lengths between cuts, their median and spread, and the cold open: the run of very short shots at the start. */
export function shotStats(cuts, duration, { flash = 0.45 } = {}) {
  const edges = [0, ...cuts.filter((t) => t > 0.02 && t < duration - 0.02), duration];
  const shots = edges.slice(1).map((t, i) => r3(t - edges[i]));
  const sorted = [...shots].sort((a, b) => a - b);
  const q = (f) => sorted[Math.min(sorted.length - 1, Math.floor(f * sorted.length))] ?? 0;
  let k = 0;
  while (k < shots.length && shots[k] <= flash) k++;
  /* a cold open is a run of flashes at the start that the rest of the reel is clearly slower than */
  const rest = shots.slice(k).sort((a, b) => a - b);
  const restMedian = rest[Math.floor(rest.length / 2)] ?? 0;
  const coldOpen = k >= 3 && edges[k] < duration * 0.4 && restMedian > 1.8 * (edges[k] / k) ? { end: r3(edges[k]), count: k, each: r3(edges[k] / k) } : null;
  if (!coldOpen) k = 0;
  const body = shots.slice(k);
  const bodySorted = [...body].sort((a, b) => a - b);
  return {
    cuts: edges.length - 2, shots: shots.length, median: q(0.5), p25: q(0.25), p75: q(0.75), longest: sorted.at(-1) ?? 0,
    bodyMedian: bodySorted[Math.floor(bodySorted.length / 2)] ?? 0, coldOpen, lengths: shots,
  };
}

/**
 * Music or speech: speech pauses (many quiet 50 ms frames against its loud ones) and has no steady beat; music
 * rarely drops out and repeats. A guess, with its measures.
 * @param {Float32Array} pcm @param {number} sr @param {number} clarity estimateTempo's
 */
export function soundKind(pcm, sr, clarity) {
  const hop = Math.round(0.05 * sr);
  const rms = [];
  for (let i = 0; i + hop <= pcm.length; i += hop) {
    let s = 0;
    for (let j = i; j < i + hop; j++) s += pcm[j] * pcm[j];
    rms.push(Math.sqrt(s / hop));
  }
  const sorted = [...rms].sort((a, b) => a - b);
  const loud = sorted[Math.floor(sorted.length * 0.9)] || 1e-9;
  const quiet = rms.filter((v) => v < loud * 0.1).length / (rms.length || 1);
  const silent = loud < 1e-3;
  const kind = silent ? 'silent' : quiet > 0.18 && clarity < 0.25 ? 'speech' : 'music';
  return { kind, quiet: Math.round(quiet * 100) / 100, clarity: Math.round(clarity * 100) / 100 };
}
