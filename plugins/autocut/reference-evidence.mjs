// Measured evidence for a reference study: per-shot picture light, contrast and colour from frames that were really
// decoded inside each shot, the film's pace, and its sound's level and (only when clear) tempo. Numbers and their
// limits only. No style rules, presets or judgement: the editing agent decides what they mean.
//
// No second full decode. Pictures come from the storyboard frames already in memory, a keyframe-only pass (the
// decoder skips every other frame) and, when the scene pass listed every frame, short verified segments for shots
// that still have no picture. Sound is one mono read of the audio stream.
import { spawn } from 'node:child_process';
import { readPcm } from './reel/media.mjs';
import { estimateTempo, fitBeatGrid, shotStats, soundKind, spectralFlux } from './reel/dsp.mjs';
import { parseShowinfo, segmentFrames, segmentsOf } from './reference-frames.mjs';

export const EVIDENCE_VERSION = 1;
export const SR = 11025;
const LONG = 128; // long side of the small sample pictures
const MOST_KEYFRAMES = 1500;
const MOST_SEGMENT_SHOTS = 60;
const r3 = n => Math.round(n * 1000) / 1000;
const r1 = n => Math.round(n * 10) / 10;
const db = v => (v > 0 ? 20 * Math.log10(v) : -Infinity);
const sign = n => (n > 0 ? '+' : '') + n;
const dbText = v => (Number.isFinite(v) ? `${r1(v)} dBFS` : 'digital silence');

/** Small sample size for a picture, long side 128, both even. */
export function sampleSize(w, h) {
  const even = n => Math.max(2, 2 * Math.round(n / 2));
  return w >= h ? { w: LONG, h: even(LONG * h / w) } : { w: even(LONG * w / h), h: LONG };
}

/** The picture inside a storyboard cell: its padding removed (decrease + centred pad), one pixel inset per padded side. */
export function cellContent(cellW, cellH, srcW, srcH) {
  const a = srcW / srcH;
  let cw = cellW, ch = cellH;
  if (a > cellW / cellH) ch = Math.min(cellH, Math.round(cellW / a)); else cw = Math.min(cellW, Math.round(cellH * a));
  const x0 = Math.floor((cellW - cw) / 2), y0 = Math.floor((cellH - ch) / 2);
  const ix = cw < cellW ? 1 : 0, iy = ch < cellH ? 1 : 0;
  return { x0: x0 + ix, y0: y0 + iy, x1: x0 + cw - ix, y1: y0 + ch - iy };
}

const lumaAt = (d, i) => (0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]) / 255;

/** Dark bands along each edge of one picture's content, as fractions of it. Null when the whole picture is dark. */
export function edgeBands({ w, data }, rect, { dark = 24 / 255, mean = 16 / 255 } = {}) {
  const line = (horizontal, k) => {
    let max = 0, sum = 0, n = 0;
    const [a, b] = horizontal ? [rect.x0, rect.x1] : [rect.y0, rect.y1];
    for (let j = a; j < b; j++) {
      const v = lumaAt(data, 3 * (horizontal ? k * w + j : j * w + k));
      if (v > max) max = v;
      sum += v; n++;
    }
    return max <= dark && sum / n <= mean;
  };
  const run = (horizontal, from, to, step) => { let n = 0; for (let k = from; k !== to && line(horizontal, k); k += step) n++; return n; };
  const H = rect.y1 - rect.y0, W = rect.x1 - rect.x0;
  const top = run(true, rect.y0, rect.y1, 1), bottom = run(true, rect.y1 - 1, rect.y0 - 1, -1);
  if (top + bottom >= 0.9 * H) return null;
  const left = run(false, rect.x0, rect.x1, 1), right = run(false, rect.x1 - 1, rect.x0 - 1, -1);
  return { top: top / H, bottom: bottom / H, left: left / W, right: right / W };
}

/**
 * Bars of the film: per side, the band that is dark in every picture with content (2 % or more, else none), plus
 * 1.5 % for the soft edge where scaling blends the bar into the picture.
 */
export function filmBars(samples) {
  const seen = samples.map(s => edgeBands(s.frame, s.rect)).filter(Boolean);
  const bars = { top: 0, bottom: 0, left: 0, right: 0 };
  if (!seen.length) return bars;
  for (const side of Object.keys(bars)) {
    const least = Math.min(...seen.map(b => b[side]));
    bars[side] = least >= 0.02 ? r3(least + 0.015) : 0;
  }
  return bars;
}

const inside = (rect, bars) => {
  const W = rect.x1 - rect.x0, H = rect.y1 - rect.y0;
  return { x0: rect.x0 + Math.ceil(bars.left * W), x1: rect.x1 - Math.ceil(bars.right * W),
    y0: rect.y0 + Math.ceil(bars.top * H), y1: rect.y1 - Math.ceil(bars.bottom * H) };
};

/**
 * One picture's numbers, over `rect`. Code values as displayed (gamma encoded, 0–1), not scene light.
 * exposure: mean Rec.709 luma. p02/p50/p98: luma percentiles. contrast: p98 − p02. sd: luma standard deviation.
 * clipped/crushed: share at ≥ 250 / ≤ 5 of 255. warmth: mean (R − B)/255 over all pixels (the scale of the other
 * reference cards). colour: mean saturation (max − min)/max. cast/tint: (R − B)/255 and (G − (R + B)/2)/255 over
 * near-neutral pixels only (saturation < 0.2, luma 0.1–0.9), with their share `neutral`.
 */
export function frameStats({ w, data }, rect) {
  const hist = new Uint32Array(256);
  let n = 0, sum = 0, sq = 0, warm = 0, sat = 0, clip = 0, crush = 0, nn = 0, cast = 0, tint = 0;
  for (let y = rect.y0; y < rect.y1; y++) for (let x = rect.x0; x < rect.x1; x++) {
    const i = 3 * (y * w + x), r = data[i], g = data[i + 1], b = data[i + 2];
    const code = 0.2126 * r + 0.7152 * g + 0.0722 * b, v = code / 255;
    hist[Math.min(255, Math.round(code))]++;
    n++; sum += v; sq += v * v; warm += (r - b) / 255;
    if (code >= 250) clip++;
    if (code <= 5) crush++;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), s = max ? (max - min) / max : 0;
    sat += s;
    if (s < 0.2 && v >= 0.1 && v <= 0.9) { nn++; cast += (r - b) / 255; tint += (g - (r + b) / 2) / 255; }
  }
  if (!n) return null;
  const pct = f => { let c = 0; const want = f * n; for (let k = 0; k < 256; k++) { c += hist[k]; if (c >= want) return k / 255; } return 1; };
  const mean = sum / n, p02 = pct(0.02), p98 = pct(0.98);
  return {
    exposure: r3(mean), p02: r3(p02), p50: r3(pct(0.5)), p98: r3(p98), contrast: r3(p98 - p02),
    sd: r3(Math.sqrt(Math.max(0, sq / n - mean * mean))), clipped: r3(clip / n), crushed: r3(crush / n),
    warmth: r3(warm / n), colour: r3(sat / n),
    neutral: r3(nn / n), cast: nn / n >= 0.05 ? r3(cast / nn) : null, tint: nn / n >= 0.05 ? r3(tint / nn) : null,
  };
}

/** ffmpeg at info level: raw stdout and the showinfo lines of its log. */
function ffmpegShowinfo(args, { signal, max }) {
  return new Promise((resolve, reject) => {
    const proc = spawn('ffmpeg', ['-hide_banner', '-nostdin', '-nostats', '-loglevel', 'info', ...args], { stdio: ['ignore', 'pipe', 'pipe'], signal });
    const out = [];
    let size = 0, log = '', tail = '', over = false;
    proc.stdout.on('data', d => { size += d.length; if (size > max) { over = true; proc.kill('SIGKILL'); } else out.push(d); });
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', d => {
      const lines = (tail + d).split('\n');
      tail = lines.pop();
      if (tail.length > 1 << 16) tail = '';
      for (const line of lines) if (line.includes('Parsed_showinfo')) log += line + '\n';
    });
    proc.on('error', reject);
    proc.on('close', code => {
      if (tail.includes('Parsed_showinfo')) log += tail;
      if (over) reject(new Error('ffmpeg: output too large'));
      else if (code !== 0) reject(new Error(`ffmpeg: exit ${code}`));
      else resolve({ stdout: Buffer.concat(out), log });
    });
  });
}

/**
 * Every keyframe, small, with its presentation tick. The decoder skips the other frames, so this costs a fraction
 * of a full decode. Also the first presented frame's tick, the clock's zero when the scene pass listed no frames.
 * Start it early; it never rejects (null when unreadable).
 */
export async function keyframePass(file, facts, signal) {
  const { w, h } = sampleSize(facts.w, facts.h);
  const size = w * h * 3;
  try {
    const [keys, first] = await Promise.all([
      ffmpegShowinfo(['-skip_frame', 'nokey', '-i', file, '-an', '-vf', `showinfo=checksum=0,scale=${w}:${h}`,
        '-fps_mode', 'passthrough', '-frames:v', String(MOST_KEYFRAMES), '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'],
      { signal, max: (MOST_KEYFRAMES + 1) * size }),
      ffmpegShowinfo(['-i', file, '-an', '-vf', 'showinfo=checksum=0', '-frames:v', '1', '-f', 'null', '-'], { signal, max: 1 << 16 }),
    ]);
    const seen = parseShowinfo(keys.log), zero = parseShowinfo(first.log);
    if (!seen || !zero || seen.tb[0] !== zero.tb[0] || seen.tb[1] !== zero.tb[1] || keys.stdout.length !== seen.frames.length * size) return null;
    return {
      tb: seen.tb, p0: zero.frames[0].pts, w, h, capped: seen.frames.length >= MOST_KEYFRAMES,
      frames: seen.frames.map((f, i) => ({ pts: f.pts, key: f.key, frame: { w, h, data: keys.stdout.subarray(i * size, (i + 1) * size) } })),
    };
  } catch { signal?.throwIfAborted(); return null; }
}

/** Where each shot's own pictures can be: its span less a lead and tail when a transition may blend it with the next. */
export function safeSpans(rows, duration, fps) {
  const frame = 1 / fps;
  return rows.map(([start, kind], i) => {
    const end = rows[i + 1]?.[0] ?? duration, length = end - start;
    const soft = k => k && k !== 'cut' && k !== 'start';
    const lead = soft(kind) ? Math.min(0.5, 0.25 * length) : 0;
    const tail = soft(rows[i + 1]?.[1]) ? Math.min(0.5, 0.25 * length) : 1.5 * frame;
    return { start, end, from: start + lead, to: end - tail };
  });
}

/** The shot whose safe span holds all of [lo, hi], or −1. */
const shotOf = (spans, lo, hi) => spans.findIndex(s => lo >= s.from && hi < s.to && s.to > s.from);

const median = values => { const v = [...values].sort((a, b) => a - b); return v.length ? v[Math.floor(v.length / 2)] : null; };
const quantile = (values, f) => { const v = [...values].sort((a, b) => a - b); return v.length ? v[Math.min(v.length - 1, Math.floor(f * v.length))] : null; };

/**
 * Pictures for each shot. `story`: { frames, targets, aligned } from the storyboard. `keys`: keyframePass's.
 * `index`: the scene pass's frame list or null. Returns { samples, perShot (arrays of sample indices), keyNote }.
 */
export async function collectPictures({ file, facts, rows, index, story, keys, signal }) {
  const spans = safeSpans(rows, facts.duration, facts.fps);
  const samples = [];
  const notes = [];
  const exact = index ? (() => { const q = index.tb[0] / index.tb[1], p0 = index.frames[0].pts; return index.frames.map(f => (f.pts - p0) * q); })() : null;
  // Storyboard pictures: only when each one's time is known. With the scene pass's list the frame is the first at or
  // after its target; without it allow three nominal frames, since a variable rate can stretch the gap.
  if (story?.aligned) {
    const rect = cellContent(story.frames[0].w, story.frames[0].h, facts.w, facts.h);
    story.targets.forEach((t, i) => {
      let lo = t, hi = t + 3 / facts.fps;
      if (exact) {
        const T = Number(t.toFixed(6)), k = exact.findIndex(x => x >= T);
        if (k < 0) return;
        lo = hi = exact[k];
      }
      samples.push({ t: r3(lo), lo, hi, frame: story.frames[i], rect, source: 'storyboard' });
    });
  }
  if (keys) {
    const q = keys.tb[0] / keys.tb[1];
    const known = index && index.tb[0] === keys.tb[0] && index.tb[1] === keys.tb[1] ? new Set(index.frames.map(f => f.pts)) : null;
    const p0 = known ? index.frames[0].pts : keys.p0;
    let unmatched = 0;
    for (const k of keys.frames) {
      if (!k.key || (known && !known.has(k.pts))) { unmatched++; continue; }
      const t = (k.pts - p0) * q;
      samples.push({ t: r3(t), lo: t, hi: t, frame: k.frame, rect: { x0: 0, y0: 0, x1: keys.w, y1: keys.h }, source: 'keyframe' });
    }
    if (unmatched) notes.push(`${unmatched} keyframe pictures were left out: their time could not be matched to the scene pass.`);
    if (keys.capped) notes.push(`Only the first ${MOST_KEYFRAMES} keyframes were read.`);
  } else notes.push('The keyframe pass could not be read; pictures come from the storyboard and short segments only.');
  const perShot = spans.map(() => []);
  samples.forEach((s, i) => {
    const k = shotOf(spans, s.lo, s.hi);
    // The storyboard and the keyframe pass can hold the same frame: count it once.
    if (k >= 0 && !perShot[k].some(j => s.lo === s.hi && samples[j].lo === s.lo && samples[j].hi === s.hi)) perShot[k].push(i);
  });
  // Shots still without a picture: the middle frame of each, decoded from its own keyframe and checked tick for tick.
  // Skipped when the segments together would decode more than a third of the film.
  const missing = perShot.map((v, i) => (v.length ? -1 : i)).filter(i => i >= 0);
  if (index && exact && missing.length) {
    const want = new Map();
    for (const s of missing.slice(0, MOST_SEGMENT_SHOTS)) {
      const ids = exact.map((t, k) => (t >= spans[s].from && t < spans[s].to ? k : -1)).filter(k => k >= 0);
      if (ids.length) want.set(ids[Math.floor(ids.length / 2)], s);
    }
    // The first segment must start at frame 0: it fixes the clock every other segment is checked against.
    const picked = [...new Set([0, ...want.keys()])].sort((a, b) => a - b);
    const groups = segmentsOf(index, picked);
    const span = groups?.reduce((n, g) => n + Math.max(...g.wanted) - g.key + 1, 0) ?? Infinity;
    if (want.size && span <= index.frames.length / 3) {
      const { w, h } = sampleSize(facts.w, facts.h);
      const maxDecoders = Math.max(1, Math.floor(4 * 1440 * 2560 / (facts.w * facts.h)));
      const got = await segmentFrames(file, index, picked, { chain: `scale=${w}:${h}`, w, h, signal, maxDecoders }).catch(e => { signal?.throwIfAborted(); return null; });
      if (got) picked.forEach((k, j) => {
        if (!want.has(k)) return;
        samples.push({ t: r3(exact[k]), lo: exact[k], hi: exact[k], frame: got[j], rect: { x0: 0, y0: 0, x1: w, y1: h }, source: 'segment' });
        perShot[want.get(k)].push(samples.length - 1);
      });
      else notes.push('Segments for shots without a keyframe could not be verified and were skipped.');
    } else if (want.size) notes.push('Shots without a keyframe were not decoded separately: it would cost close to a full decode.');
  }
  return { samples, perShot, spans, notes };
}

/** Per-shot and film picture numbers from collectPictures' samples, with bars found across the film removed. */
export function pictureEvidence({ samples, perShot, spans }) {
  const bars = filmBars(samples);
  const stats = samples.map(s => frameStats(s.frame, inside(s.rect, bars)));
  const shots = perShot.map((ids, i) => {
    const got = ids.map(k => stats[k]).filter(Boolean);
    if (!got.length) return { n: 0 };
    const mid = key => { const v = got.map(s => s[key]).filter(x => x != null); return v.length ? r3(median(v)) : null; };
    const out = { n: got.length, times: ids.map(k => samples[k].t).sort((a, b) => a - b), sources: [...new Set(ids.map(k => samples[k].source))] };
    for (const key of ['exposure', 'p02', 'p98', 'contrast', 'sd', 'clipped', 'crushed', 'warmth', 'colour', 'cast', 'tint']) out[key] = mid(key);
    if (got.length > 1) out.exposureRange = r3(Math.max(...got.map(s => s.exposure)) - Math.min(...got.map(s => s.exposure)));
    const flags = [];
    if (out.sd < 0.03) flags.push('flat picture');
    if (out.clipped >= 0.05) flags.push('clipped highlights');
    if (out.crushed >= 0.2) flags.push('crushed shadows');
    if (out.cast == null) flags.push('few neutral pixels');
    if (flags.length) out.flags = flags;
    out.length = r3(spans[i].end - spans[i].start);
    return out;
  });
  // Film numbers weight each sampled shot by its length; the spread shows how much shots differ from each other.
  const measured = shots.filter(s => s.n);
  const film = {};
  const covered = measured.reduce((n, s) => n + s.length, 0);
  for (const key of ['exposure', 'contrast', 'warmth', 'colour', 'cast']) {
    const v = measured.filter(s => s[key] != null);
    const total = v.reduce((n, s) => n + s.length, 0);
    if (!total) { film[key] = null; continue; }
    film[key] = { mean: r3(v.reduce((n, s) => n + s[key] * s.length, 0) / total),
      p10: r3(quantile(v.map(s => s[key]), 0.1)), p90: r3(quantile(v.map(s => s[key]), 0.9)) };
  }
  const duration = spans.at(-1)?.end ?? 0;
  return { bars, shots, film, sampledShots: measured.length, coverage: duration ? r3(covered / duration) : 0, pictures: stats.filter(Boolean).length };
}

/** Pace from the shot boundaries: lengths, cuts a minute, the cold open, and the median shot in each third. */
export function paceEvidence(rows, duration) {
  const cuts = rows.slice(1).map(r => r[0]);
  const s = shotStats(cuts, duration);
  const thirds = [0, 1, 2].map(k => {
    const from = k * duration / 3, to = (k + 1) * duration / 3;
    const lengths = rows.map(([t], i) => ({ t, len: (rows[i + 1]?.[0] ?? duration) - t }))
      .filter(({ t, len }) => t + len / 2 >= from && t + len / 2 < to).map(x => x.len);
    return lengths.length ? r3(median(lengths)) : null;
  });
  return { shots: rows.length, cutsPerMinute: r1(cuts.length / (duration / 60)), median: s.median, p25: s.p25, p75: s.p75,
    longest: s.longest, shortest: r3(Math.min(...s.lengths)), coldOpen: s.coldOpen, thirds,
    visualChanges: rows.reduce((n, r) => n + (r[2]?.length ?? 0), 0) };
}

/**
 * Sound evidence from mono PCM at `sr`. Levels are unweighted RMS in dBFS (not LUFS). Tempo is reported only when
 * the sound reads as music with a clear beat; otherwise the measure is kept and the tempo left out.
 */
export function soundEvidence(pcm, sr, rows, duration, { clear = 0.3 } = {}) {
  let peak = 0;
  for (const v of pcm) { const a = Math.abs(v); if (a > peak) peak = a; }
  const rms = (a, b) => { let s = 0; for (let i = a; i < b; i++) s += pcm[i] * pcm[i]; return b > a ? Math.sqrt(s / (b - a)) : 0; };
  const shots = rows.map(([t], i) => {
    const end = rows[i + 1]?.[0] ?? duration;
    const a = Math.floor(t * sr), b = Math.min(pcm.length, Math.floor(end * sr));
    if (b - a < 0.1 * sr) return null;
    const level = db(rms(a, b));
    return { level: Number.isFinite(level) ? r1(level) : null, silent: !(level > -60) };
  });
  const hop = Math.round(0.4 * sr), windows = [];
  for (let i = 0; i + hop <= pcm.length; i += hop) windows.push(db(rms(i, i + hop)));
  const silent = !(db(peak) > -60);
  const out = { seconds: r1(pcm.length / sr), peak: Number.isFinite(db(peak)) ? r1(db(peak)) : null, silent, shots };
  if (silent || !windows.length) return out;
  const live = windows.filter(v => v > -60);
  out.level = { p10: r1(quantile(live, 0.1)), p50: r1(quantile(live, 0.5)), p95: r1(quantile(live, 0.95)) };
  out.range = r1(out.level.p95 - out.level.p10);
  out.quiet = r3(windows.filter(v => !(v > Math.max(-60, out.level.p95 - 30))).length / windows.length);
  const { env, rate } = spectralFlux(pcm, sr);
  const tempo = estimateTempo(env, rate);
  const kind = soundKind(pcm, sr, tempo.clarity);
  out.kind = kind.kind;
  out.clarity = r3(tempo.clarity);
  if (kind.kind === 'music' && tempo.clarity >= clear) {
    // The grid over at most the first 90 s: enough to place beats, and the fit's cost grows with length.
    const span = Math.min(pcm.length / sr, 90);
    const grid = fitBeatGrid(env.subarray(0, Math.ceil(span * rate)), rate, tempo.period, span);
    out.tempo = { bpm: grid.bpm, period: grid.period, first: grid.first };
    const cuts = rows.slice(1).map(r => r[0]).filter(t => t < span);
    if (cuts.length >= 4) {
      const tol = 0.06;
      const near = cuts.filter(t => { const k = (t - grid.first) / grid.period; return Math.abs(k - Math.round(k)) * grid.period <= tol; }).length;
      out.cutsOnBeat = { within: tol, share: r3(near / cuts.length), chance: r3(Math.min(1, 2 * tol / grid.period)), cuts: cuts.length };
    }
  }
  return out;
}

/** Read the sound for soundEvidence. Never rejects: null when there is none or it cannot be read. */
export async function readSound(file, facts, signal) {
  if (!facts.audio) return null;
  try { return await readPcm(file, { sr: SR, most: Math.ceil(facts.duration) + 1, signal }); }
  catch { signal?.throwIfAborted(); return null; }
}

const num = v => (v == null ? 'n/a' : String(v));

/** The evidence as a VIDEO.md part. Lines per shot start like the timeline's (#NN start-end) so they can be joined. */
export function evidenceMarkdown({ picture, pace, sound, audio, notes = [], failed = null }) {
  const head = ['# Measured evidence', '',
    'Measurements of the viewing copy, not style advice. Weigh them against the storyboard and the footage.', ''];
  const limits = ['## How measured and limits', '',
    '- Picture numbers are display code values from 0 to 1 (gamma encoded, Rec.709 luma), measured on small decoded frames. They are not scene light. Log, HDR or wrongly tagged footage is measured as encoded.',
    '- Each shot uses only frames decoded inside it (storyboard samples, keyframes, or one verified frame for shots with none), away from soft transitions. One or two frames can miss changes within a shot. `n` says how many were used.',
    '- Bars: dark bands present in every picture with content are left out. A shot that is dark at an edge on purpose can narrow them; bars that come and go are measured as picture.',
    '- warmth: mean (R − B), so red or orange objects read as warm. cast and tint: the same over near-neutral pixels only, nearer to the white balance of the grade; n/a when under 5 % of pixels are neutral.',
    '- Shot boundaries are estimates (see VIDEO.md). Pace inherits their errors: a missed dissolve joins two shots.',
    '- Sound levels are unweighted RMS in dBFS, not loudness (LUFS). Tempo is given only when the sound reads as music with a clear beat (clarity ≥ 0.3); it can be half or double the felt tempo, and is one tempo for the whole sound (changes are not followed). Beat positions can be about 30 ms off, so cuts on the beat are counted within 60 ms and set against chance. Speech, sparse or rubato music get no tempo.',
    ''];
  if (failed) return [...head, `Not measured: ${failed}`, '', ...limits].join('\n');
  const p = picture, f = p.film;
  const range = x => (x ? `${x.mean} (shots p10 ${x.p10}, p90 ${x.p90})` : 'n/a');
  const film = ['## Picture', '',
    `Sampled ${p.sampledShots} of ${p.shots.length} shots, ${Math.round(p.coverage * 100)} % of the running time, from ${p.pictures} pictures.`,
    `Bars removed: top ${p.bars.top}, bottom ${p.bars.bottom}, left ${p.bars.left}, right ${p.bars.right} (fractions of the picture).`,
    `Exposure ${range(f.exposure)}. Contrast ${range(f.contrast)}. Warmth ${range(f.warmth)}. Cast ${range(f.cast)}. Colour ${range(f.colour)}.`,
    'Film values are weighted by shot length over sampled shots.', ''];
  const t = pace.thirds.map(num).join(' / ');
  const paceLines = ['## Pace', '',
    `${pace.shots} shots, ${pace.cutsPerMinute} cuts a minute. Shot length median ${pace.median} s (p25 ${pace.p25}, p75 ${pace.p75}), shortest ${pace.shortest}, longest ${pace.longest}.`,
    `Median length of the shots centred in each third of the film: ${t} s.` + (pace.coldOpen ? ` Opens with ${pace.coldOpen.count} quick shots (about ${pace.coldOpen.each} s each) up to ${pace.coldOpen.end} s.` : ''),
    `Visual changes inside shots (beats): ${pace.visualChanges}.`, ''];
  let soundLines;
  if (!audio) soundLines = ['## Sound', '', 'No audio stream.', ''];
  else if (!sound) soundLines = ['## Sound', '', 'The audio stream could not be read.', ''];
  else if (sound.silent) soundLines = ['## Sound', '', `Silent: peak ${dbText(sound.peak ?? -Infinity)}.`, ''];
  else {
    soundLines = ['## Sound', '',
      `Read ${sound.seconds} s. Level (0.4 s windows) p10 ${sound.level.p10}, median ${sound.level.p50}, p95 ${sound.level.p95} dBFS; range ${sound.range} dB; peak ${sound.peak} dBFS. Quiet windows (30 dB under p95): ${Math.round(sound.quiet * 100)} %.`,
      `Reads as ${sound.kind} (a guess from pauses and beat clarity). Beat clarity ${sound.clarity}.` +
        (sound.tempo ? ` Tempo about ${sound.tempo.bpm} BPM, first beat ${sound.tempo.first} s.` : ' No tempo: the beat is not clear enough to state one.'),
      ...(sound.cutsOnBeat ? [`Cuts within ${sound.cutsOnBeat.within * 1000} ms of a beat: ${Math.round(sound.cutsOnBeat.share * 100)} % of ${sound.cutsOnBeat.cuts} (chance about ${Math.round(sound.cutsOnBeat.chance * 100)} %).`] : []),
      ''];
  }
  const lines = p.shots.map((s, i) => {
    const span = picture.spans[i];
    const head = `#${String(i + 1).padStart(2, '0')} ${span.start}-${span.end}`;
    const a = sound && !sound.silent ? sound.shots[i] : null;
    const level = !audio ? '' : !sound ? '' : sound.silent ? ' | sound silent' : a ? ` | sound ${a.silent ? 'silent' : a.level + ' dBFS'}` : ' | sound n/a';
    if (!s.n) return `${head} | picture not sampled${level}`;
    return `${head} | n ${s.n} ${s.sources.join('+')} @${s.times.length > 6 ? s.times.slice(0, 6).join(',') + ',…' : s.times.join(',')}` +
      ` | exposure ${s.exposure} (p02 ${s.p02}, p98 ${s.p98}${s.exposureRange != null ? `, range ${s.exposureRange}` : ''})` +
      ` | contrast ${s.contrast} sd ${s.sd} | warmth ${sign(s.warmth)} cast ${s.cast == null ? 'n/a' : sign(s.cast)} tint ${s.tint == null ? 'n/a' : sign(s.tint)}` +
      ` | colour ${s.colour} | clipped ${s.clipped} crushed ${s.crushed}` + (s.flags ? ` | ${s.flags.join(', ')}` : '') + level;
  });
  return [...head, ...paceLines, ...soundLines, ...film,
    '## Per shot', '', '```videomd-evidence', ...lines, '```', '',
    ...(notes.length ? ['## Notes', '', ...notes.map(n => `- ${n}`), ''] : []), ...limits].join('\n');
}

/** All of it. `keys` and `pcm` are the promises started early (keyframePass, readSound). */
export async function referenceEvidence({ file, facts, rows, index, story, keys, pcm, signal }) {
  const pictures = await collectPictures({ file, facts, rows, index, story, keys: await keys, signal });
  const picture = { ...pictureEvidence(pictures), spans: pictures.spans };
  const pace = paceEvidence(rows, facts.duration);
  const samples = await pcm;
  const sound = samples?.length ? soundEvidence(samples, SR, rows, facts.duration) : null;
  return { picture, pace, sound, audio: facts.audio, notes: pictures.notes };
}
