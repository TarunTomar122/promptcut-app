/**
 * Visual moments: an optional, detailed picture overview of one video for an agent to inspect.
 *
 * Uniform samples miss a product held up for three seconds or a slide change in a screen recording. This reads the
 * whole video as tiny frames (48 px wide) with ffmpeg on the CPU, splits it where the pixels change and picks the
 * most different stretches, with every second of the video assigned to one returned sample.
 *
 * Cost stays bounded. Short or light videos are decoded at 4–8 analysis frames a second. Long or heavy ones (multi-hour,
 * 4K) are read at their keyframes only, then the stretches between keyframes that changed most are decoded in full until
 * the time budget is spent. Memory holds about 1.5 KB per analysed frame and at most `MAX_FRAMES` frames.
 *
 * Every property is a pixel measurement. Nothing here guesses what is in a picture.
 */
import { spawn } from 'node:child_process';
import { kill } from 'promptcut/kernel/media-tools';

const W = 48;                  // analysis width in pixels
const MAX_FRAMES = 12_000;     // stored frames, at most ~18 MB
const PIXEL_RATE = 4e8;        // conservative first guess of CPU decode speed, source pixels a second (≈50 fps of noisy 4K)
const round = (t, p = 1000) => Math.round(t * p) / p;

function run(args, { signal, idleMs = 60_000, onStdout, onStderrLine } = {}) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const proc = spawn('ffmpeg', ['-hide_banner', '-nostdin', ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let failure, rest = '', tail = '';
    const cancel = () => kill(proc);
    const idle = setTimeout(() => { failure = new Error('ffmpeg stopped reporting progress.'); kill(proc); }, idleMs);
    signal?.addEventListener('abort', cancel, { once: true });
    proc.stdout.on('data', chunk => { idle.refresh(); onStdout?.(chunk); });
    proc.stderr.on('data', chunk => {
      idle.refresh();
      const text = rest + chunk.toString('latin1');
      const lines = text.split('\n');
      rest = lines.pop();
      for (const line of lines) { onStderrLine?.(line); if (!/showinfo/.test(line)) tail = (tail + line + '\n').slice(-600); }
    });
    proc.on('error', error => { failure ??= error; });
    proc.on('close', code => {
      clearTimeout(idle);
      signal?.removeEventListener('abort', cancel);
      if (rest) onStderrLine?.(rest);
      if (signal?.aborted) reject(signal.reason);
      else if (failure) reject(failure);
      else resolve({ code, error: tail.trim() });
    });
  });
}

async function probe(file, signal) {
  signal?.throwIfAborted();
  const out = await new Promise((resolve, reject) => {
    const proc = spawn('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries',
      'stream=width,height,avg_frame_rate,r_frame_rate,start_time,codec_name,nb_frames:stream_side_data=rotation:stream_disposition=attached_pic:format=start_time,duration',
      '-of', 'json', file], { stdio: ['ignore', 'pipe', 'ignore'] });
    const chunks = [];
    const cancel = () => kill(proc);
    const timer = setTimeout(cancel, 30_000);
    signal?.addEventListener('abort', cancel, { once: true });
    proc.stdout.on('data', c => chunks.push(c));
    proc.on('error', reject);
    proc.on('close', code => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      if (signal?.aborted) return reject(signal.reason);
      try { resolve(code === 0 ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null); } catch { resolve(null); }
    });
  });
  const s = out?.streams?.[0];
  if (!s || !(s.width > 0 && s.height > 0) || s.disposition?.attached_pic) return null;
  const rate = r => { const [a, b] = String(r ?? '').split('/').map(Number); return a > 0 && b > 0 ? a / b : 0; };
  const rotation = Math.abs(Number(s.side_data_list?.find(d => d.rotation != null)?.rotation ?? 0)) % 180 === 90;
  const fps = rate(s.avg_frame_rate) || rate(s.r_frame_rate) || 30;
  return {
    w: rotation ? s.height : s.width, h: rotation ? s.width : s.height, codec: s.codec_name,
    fps: fps > 0 && fps < 1000 ? fps : 30,
    start: Number(out.format?.start_time ?? s.start_time) || 0,
    duration: Number(out.format?.duration) || 0,
  };
}

/** One decode run: tiny RGB frames on stdout, their timestamps from showinfo on stderr, paired in order. */
async function decode(file, { start, length, keys = false, rate = 0, H, signal, offset, onFrame }) {
  const size = W * H * 3;
  const times = [], pics = [];
  let pending = Buffer.alloc(0);
  const pair = () => { while (times.length && pics.length) onFrame(times.shift() - offset, pics.shift()); };
  const args = [
    ...(keys ? ['-discard', 'nokey', '-skip_frame', 'nokey'] : ['-skip_loop_filter', 'all']),
    '-threads', '0',
    ...(start > 0 ? ['-ss', String(start + offset)] : []), ...(length > 0 ? ['-t', String(length)] : []),
    '-copyts', '-i', file, '-map', '0:v:0', '-an', '-sn', '-dn',
    '-vf', [rate ? `fps=${rate}` : '', `scale=${W}:${H}:flags=area`, 'format=rgb24', 'showinfo'].filter(Boolean).join(','),
    ...(rate ? [] : ['-fps_mode', 'passthrough']), '-f', 'rawvideo', 'pipe:1'];
  const result = await run(args, {
    signal,
    onStdout: chunk => {
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      let at = 0;
      while (pending.length - at >= size) { pics.push(Buffer.from(pending.subarray(at, at + size))); at += size; }
      pending = pending.subarray(at);
      pair();
    },
    onStderrLine: line => {
      if (!line.includes('showinfo') || !line.includes(' n:')) return;
      const m = /pts_time:\s*(-?[\d.e+-]+)/.exec(line);
      if (m) { times.push(Number(m[1])); pair(); }
    },
  });
  pair();
  return result;
}

/** Per-frame measurements kept for the whole video: tiny luma, a 64-bin colour histogram and tone. */
function measure(t, rgb, H) {
  const n = W * H, gray = new Uint8Array(n), hist = new Float32Array(64);
  let sum = 0, sq = 0, sat = 0;
  for (let i = 0, p = 0; i < n; i++, p += 3) {
    const r = rgb[p], g = rgb[p + 1], b = rgb[p + 2];
    const y = (54 * r + 183 * g + 19 * b) >> 8;
    gray[i] = y; sum += y; sq += y * y;
    sat += Math.max(r, g, b) - Math.min(r, g, b);
    hist[(r >> 6) * 16 + (g >> 6) * 4 + (b >> 6)]++;
  }
  for (let i = 0; i < 64; i++) hist[i] /= n;
  let flat = 0, edge = 0, cells = 0;
  for (let y = 0; y < H - 1; y++) for (let x = 0; x < W - 1; x++) {
    const i = y * W + x, d = Math.abs(gray[i + 1] - gray[i]) + Math.abs(gray[i + W] - gray[i]);
    if (d < 3) flat++; else if (d > 48) edge++;
    cells++;
  }
  const mean = sum / n;
  return { t, gray, hist, mean, spread: Math.sqrt(Math.max(0, sq / n - mean * mean)), sat: sat / n,
    flat: flat / cells, edge: edge / cells };
}

function histDistance(a, b) {
  let d = 0;
  for (let i = 0; i < 64; i++) d += Math.abs(a[i] - b[i]);
  return d / 2;
}

/** Mean absolute luma difference (0–1) of b shifted by dx, dy against a, over their overlap; also the share changed a lot. */
function shifted(a, b, H, dx, dy, w = W, h = H, step = 1) {
  let sum = 0, count = 0, big = 0;
  for (let y = Math.max(0, dy); y < Math.min(h, h + dy); y += step) {
    for (let x = Math.max(0, dx); x < Math.min(w, w + dx); x += step) {
      const d = Math.abs(a[y * w + x] - b[(y - dy) * w + (x - dx)]);
      sum += d; count++; if (d > 24) big++;
    }
  }
  return count ? { diff: sum / count / 255, area: big / count } : { diff: 1, area: 1 };
}

const half = (g, H) => {
  const w = W / 2, h = H >> 1, out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = 2 * y * W + 2 * x;
    out[y * w + x] = (g[i] + g[i + 1] + g[i + W] + g[i + W + 1]) >> 2;
  }
  return out;
};

/** The global shift that best explains b from a: coarse search at half size, refined at full size. */
function motion(a, b, H) {
  const zero = shifted(a.gray, b.gray, H, 0, 0);
  if (zero.diff < 0.004) return { ...zero, zero: zero.diff, dx: 0, dy: 0 };
  a.small ??= half(a.gray, H); b.small ??= half(b.gray, H);
  const w = W / 2, h = H >> 1;
  let best = { diff: Infinity }, bx = 0, by = 0;
  for (let dy = -3; dy <= 3; dy++) for (let dx = -4; dx <= 4; dx++) {
    const r = shifted(a.small, b.small, H, dx, dy, w, h);
    if (r.diff < best.diff - 1e-6 || (Math.abs(r.diff - best.diff) < 1e-6 && Math.abs(dx) + Math.abs(dy) < Math.abs(bx) + Math.abs(by))) { best = r; bx = dx; by = dy; }
  }
  let fine = zero, fx = 0, fy = 0;
  for (let dy = 2 * by - 1; dy <= 2 * by + 1; dy++) for (let dx = 2 * bx - 1; dx <= 2 * bx + 1; dx++) {
    if (Math.abs(dx) > W / 4 || Math.abs(dy) > H / 4) continue;
    const r = shifted(a.gray, b.gray, H, dx, dy);
    if (r.diff < fine.diff - 1e-6) { fine = r; fx = dx; fy = dy; }
  }
  if (!fx && !fy) return { ...fine, zero: zero.diff, dx: 0, dy: 0 };
  // Sub-pixel: fit a parabola through the neighbours of the best shift on each axis.
  const sub = (m, p) => { const den = m.diff - 2 * fine.diff + p.diff; return den > 1e-9 ? Math.max(-.5, Math.min(.5, (m.diff - p.diff) / (2 * den))) : 0; };
  const sx = sub(shifted(a.gray, b.gray, H, fx - 1, fy), shifted(a.gray, b.gray, H, fx + 1, fy));
  const sy = sub(shifted(a.gray, b.gray, H, fx, fy - 1), shifted(a.gray, b.gray, H, fx, fy + 1));
  return { ...fine, zero: zero.diff, dx: fx + sx, dy: fy + sy };
}

/** How different two pictures look, 0 (same) to 1. Colour mix and layout count equally. */
function distance(a, b, H) {
  return 0.5 * histDistance(a.hist, b.hist) + 0.5 * Math.min(1, 3 * shifted(a.gray, b.gray, H, 0, 0, W, H, 2).diff);
}

const median = v => { if (!v.length) return 0; const s = [...v].sort((x, y) => x - y); return s[s.length >> 1]; };

/** Split the frames where the picture changes and stays changed, or drifts too far from where the stretch began. */
function segment(frames, H) {
  const steps = [];
  for (let i = 1; i < frames.length; i++) {
    const a = frames[i - 1], b = frames[i], m = motion(a, b, H);
    steps.push({ ...m, hist: histDistance(a.hist, b.hist), dt: b.t - a.t });
  }
  const segments = [];
  let begin = 0, anchor = 0, kind = 'start', area = null;
  const noise = [], raw = [];
  const close = (end, next) => segments.push({ from: begin, to: end, kind, area, next });
  for (let i = 1; i < frames.length; i++) {
    const s = steps[i - 1];
    const level = median(noise.slice(-12));
    const jump = Math.max(0.025, 5 * level);
    const panned = (s.dx || s.dy) && s.diff < 0.6 * s.zero;
    const abrupt = (s.hist > 0.3 && s.zero > 0.04) || (!panned && s.diff > jump && s.area > 0.02);
    let persist = abrupt;
    if (abrupt && i + 1 < frames.length) {
      // A flash, a blur or one wild frame is not a new stretch: the next frame must stay nearer the new picture.
      const back = distance(frames[i - 1], frames[i + 1], H), on = distance(frames[i], frames[i + 1], H);
      persist = on < back || on < 0.05;
    }
    if (persist) {
      close(i - 1, i);
      begin = anchor = i; kind = 'cut'; area = round(s.area, 100); noise.length = 0; raw.length = 0;
      continue;
    }
    noise.push(s.diff); raw.push(s.zero);
    // Far from where the stretch began, or (on a still picture such as a screen) a part of it now reads differently.
    const still = raw.length >= 3 && median(raw.slice(-12)) < 0.006;
    if (distance(frames[anchor], frames[i], H) > 0.22 || (still && shifted(frames[anchor].gray, frames[i].gray, H, 0, 0).area > 0.05)) {
      close(i - 1, i);
      begin = anchor = i; kind = 'drift'; area = null;
    }
  }
  close(frames.length - 1, null);
  return { segments, steps };
}

function describe(seg, frames, steps, H) {
  const { from, to } = seg;
  const n = to - from + 1;
  // The steadiest frame away from the edges: a cut or a fade's in-between frames are poor pictures.
  let rep = from, best = Infinity;
  const lo = n >= 3 ? from + 1 : from, hi = n >= 3 ? to - 1 : to;
  for (let i = lo; i <= hi; i++) {
    const before = i > from ? steps[i - 1].zero : 0, after = i < to ? steps[i].zero : 0;
    const center = Math.abs(i - (from + to) / 2) / Math.max(1, n);
    const flatPenalty = frames[i].spread < 6 ? 1 : 0;
    const score = before + after + 0.02 * center + flatPenalty;
    if (score < best) { best = score; rep = i; }
  }
  const inner = steps.slice(from, to);
  const dts = inner.map(s => s.dt).filter(d => d > 0);
  const dense = dts.length && median(dts) <= 1.01;
  const change = inner.reduce((a, s) => a + s.zero, 0) / Math.max(1e-9, dts.reduce((a, d) => a + d, 0));
  // Whole-picture shift, read over consecutive frames and over half-second pairs (slow drift moves under a pixel a step).
  const read = k => {
    let x = 0, y = 0, path = 0, time = 0, hits = 0, pairs = 0;
    for (let j = from; j + k <= to; j += k) {
      const m = k === 1 ? steps[j] : motion(frames[j], frames[j + k], H);
      pairs++;
      if (!((m.dx || m.dy) && m.diff < 0.6 * m.zero && m.zero > 0.008)) continue;
      hits++; x += m.dx; y += m.dy; path += Math.hypot(m.dx, m.dy); time += frames[j + k].t - frames[j].t;
    }
    return { x, y, path, time, share: pairs ? hits / pairs : 0 };
  };
  const steady = dts.length ? median(dts) : 1;
  const k = Math.max(1, Math.round(0.5 / steady));
  const shift = [read(1), ...(k > 1 && to - from >= 2 * k ? [read(k)] : [])].reduce((p, q) => (q.share > p.share ? q : p));
  const f = frames[rep];
  const out = {
    at: round(f.t), start: seg.start, end: seg.end, frames: n, entry: seg.kind,
    ...(seg.area != null ? { changedArea: seg.area } : {}),
    tone: { brightness: round(f.mean / 255, 100), contrast: round(f.spread / 255, 100), colour: round(f.sat / 255, 100),
      flatArea: round(f.flat, 100), edges: round(f.edge, 100) },
  };
  if (dense && n >= 3) {
    const pattern = change < 0.01 ? 'still' : shift.share < 0.5 ? 'changing'
      : Math.hypot(shift.x, shift.y) >= 0.5 * shift.path ? 'shift' : 'shake';
    out.movement = { pattern, change: round(change, 1000),
      ...(pattern === 'shift' && shift.time > 0 ? { shift: { x: round(shift.x / W / shift.time, 100), y: round(shift.y / H / shift.time, 100) } } : {}),
      ...(pattern === 'shake' && shift.time > 0 ? { shake: round(shift.path / W / shift.time, 100) } : {}) };
  }
  return { out, frame: f };
}

function choose(items, limit, duration, H) {
  const picked = [];
  const longest = items.reduce((b, it, i) => (it.out.end - it.out.start > items[b].out.end - items[b].out.start ? i : b), 0);
  const taken = new Set([longest]);
  picked.push(longest);
  const slot = duration / limit;
  const minD = new Float64Array(items.length).fill(Infinity), minT = new Float64Array(items.length).fill(Infinity);
  const update = j => { for (let i = 0; i < items.length; i++) {
    minD[i] = Math.min(minD[i], distance(items[i].frame, items[j].frame, H));
    minT[i] = Math.min(minT[i], Math.abs(items[i].out.at - items[j].out.at));
  } };
  update(longest);
  while (picked.length < limit) {
    let bi = -1, bs = -Infinity;
    for (let i = 0; i < items.length; i++) {
      if (taken.has(i) || items[i].transition) continue;
      const len = items[i].out.end - items[i].out.start;
      const score = minD[i] + 0.35 * Math.min(1, minT[i] / slot) + 0.05 * Math.min(1, len / slot) - (items[i].out.frames < 2 ? 0.05 : 0);
      if (score > bs) { bs = score; bi = i; }
    }
    // Stop early on near-identical leftovers: a still video needs few pictures.
    if (bi < 0 || minD[bi] < 0.03 && minT[bi] < slot) break;
    taken.add(bi); picked.push(bi); update(bi);
  }
  return picked.sort((a, b) => items[a].out.at - items[b].out.at);
}

/**
 * Pick up to `limit` (1–60) source times worth looking at in one video. Options: `signal`, `limit`, `budgetMs`
 * (decode time to spend beyond the probe and keyframe pass, default 15 s) and `mode` ('auto' | 'dense' | 'keyframes').
 *
 * Returns { samples, mode, duration, source, analysis, analysedFrames, stretches, rate?, denseUntil?, keySpacing?,
 * refinedGaps?, elapsedMs, timings, notes? } or { samples: [], skipped, notes } for media without a decodable picture.
 * Each sample: `at` (the steadiest analysed frame), `start`–`end` (its stretch, source seconds; `start` is the first
 * analysed frame seen changed and `precision` the gap before it), `frames`, `entry` ('start' | 'cut' | 'drift' | 'build'),
 * `changedArea` (share of the picture that changed at a cut), `tone` (0–1: brightness, contrast, colour, flatArea, edges),
 * `movement` ({ pattern: 'still' | 'shift' | 'shake' | 'changing', change a second, shift {x, y} in frame sizes a second
 * (x > 0: the view moves right, content leaves left) or shake }), and `similar` (the other stretches that look nearest
 * to this sample: count, seconds, first ranges, farthest distance). Own stretches plus similar ones cover every second.
 */
export async function visualMoments(file, duration, { signal, limit = 12, budgetMs = 15_000, mode: force = 'auto' } = {}) {
  signal?.throwIfAborted();
  const started = Date.now();
  limit = Math.max(1, Math.min(60, Math.floor(Number(limit)) || 12));
  const info = await probe(file, signal).catch(error => { signal?.throwIfAborted(); throw error; }).catch(() => null);
  if (!info) return { samples: [], skipped: 'no-video', notes: ['No decodable video picture.'] };
  const dur = Number.isFinite(duration) && duration > 0 ? duration : info.duration;
  const H = Math.max(8, Math.min(128, 2 * Math.round(W * info.h / info.w / 2)));
  const base = { source: { w: info.w, h: info.h, fps: round(info.fps, 100), codec: info.codec }, analysis: { w: W, h: H } };
  if (!(dur > 0)) return { ...base, samples: [], skipped: 'no-duration', notes: ['Duration unknown.'] };

  const frames = [];
  const notes = [];
  const add = (t, rgb) => {
    if (!(t >= -0.05) || t > dur + 0.5 || frames.length >= MAX_FRAMES) return;
    frames.push(measure(Math.max(0, t), rgb, H));
  };
  const pixels = info.w * info.h;
  const timings = { probe: Date.now() - started };
  const lap = name => { timings[name] = Date.now() - started - Object.values(timings).reduce((a, b) => a + b, 0); };
  const rate = Math.min(dur <= 120 ? 8 : 4, (MAX_FRAMES - 500) / dur);
  // Decode speed depends on the codec and the picture far more than on size: start dense when the conservative
  // estimate allows it, measure the real speed, and hand the rest to the keyframe pass if it would overrun.
  let pixelRate = PIXEL_RATE, mode, refined = 0, partial = false, denseUntil = 0, keySpacing = 0;
  if (dur < 0.6) {
    mode = 'every-frame';
    const r = await decode(file, { H, signal, offset: info.start, onFrame: add });
    partial = r.code !== 0;
    denseUntil = dur;
  } else if (force === 'dense' || (force !== 'keyframes' && rate >= 1)) {
    const stop = new AbortController(), STOP = new Error('switch to keyframes');
    const linked = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
    let last = 0, first = null;
    try {
      const r = await decode(file, { H, rate, signal: linked, offset: info.start, onFrame: (t, rgb) => {
        add(t, rgb);
        const now = Date.now();
        first ??= { t, now };
        last = Math.max(last, t);
        // Project from the speed after the first frame, so decoder start-up is not counted as per-second cost.
        const run = now - first.now, covered = last - first.t;
        if (force !== 'dense' && run > 400 && covered > 0 && now - started + run / covered * (dur - last) > budgetMs) stop.abort(STOP);
      } });
      partial = r.code !== 0;
      denseUntil = dur;
    } catch (error) {
      if (error !== STOP || signal?.aborted) throw error;
      denseUntil = last;
    }
    if (last > 0) pixelRate = Math.max(1e7, last * info.fps * pixels / Math.max(1, Date.now() - started) * 1000);
    mode = denseUntil >= dur ? 'dense' : 'dense-then-keyframes';
    lap('dense');
  }
  if (denseUntil < dur) {
    mode ??= 'keyframes';
    const r = await decode(file, { H, keys: true, start: denseUntil, signal, offset: info.start, onFrame: (t, rgb) => {
      if (t > denseUntil + 0.01) add(t, rgb);
    } });
    partial ||= r.code !== 0;
    lap('keyframes');
    frames.sort((a, b) => a.t - b.t);
    const keys = frames.filter(f => f.t > denseUntil + 0.01);
    keySpacing = keys.length > 1 ? median(keys.slice(1).map((f, i) => f.t - keys[i].t)) : dur - denseUntil;
    // Fill the keyframe gaps that changed most (and long gaps, where a brief shot could hide) until the budget runs out.
    const gaps = [];
    for (let i = Math.max(0, frames.length - keys.length - 1); i + 1 < frames.length; i++) {
      const gap = frames[i + 1].t - frames[i].t;
      if (gap > 1.5 / 4) gaps.push({ a: frames[i].t, b: frames[i + 1].t, score: distance(frames[i], frames[i + 1], H) + 0.1 * Math.min(1, gap / 10) });
    }
    if (frames.length && dur - frames.at(-1).t > 1) gaps.push({ a: frames.at(-1).t, b: dur, score: 0.1 });
    // Choose the most changed gaps that fit the budget, then decode touching gaps as one run (one decoder start-up).
    gaps.sort((x, y) => y.score - x.score);
    let overhead = 120, planned = Date.now() - started;
    const secondCost = () => info.fps * pixels / pixelRate * 1000;
    const chosen = [];
    for (const g of gaps) {
      if (g.score < 0.03) continue;
      const cost = (g.b - g.a) * secondCost() + overhead / 2;
      if (planned + cost > budgetMs) continue;
      chosen.push(g); planned += cost;
    }
    chosen.sort((x, y) => x.a - y.a);
    const runs = [];
    for (const g of chosen) {
      const prev = runs.at(-1);
      if (prev && Math.abs(prev.b - g.a) < 1e-3) { prev.b = g.b; prev.score = Math.max(prev.score, g.score); prev.gaps++; }
      else runs.push({ ...g, gaps: 1 });
    }
    runs.sort((x, y) => y.score - x.score);
    for (const g of runs) {
      const cost = (g.b - g.a) * secondCost() + overhead;
      if (Date.now() - started + cost > budgetMs || frames.length >= MAX_FRAMES - 64) continue;
      const begun = Date.now();
      let firstAt = 0;
      await decode(file, { start: g.a, length: g.b - g.a, rate: 4, H, signal, offset: info.start, onFrame: (t, rgb) => {
        firstAt ||= Date.now();
        if (t > g.a + 0.05 && t < g.b - 0.05) add(t, rgb);
      } });
      refined += g.gaps;
      // Learn this file's real decoder start-up and speed from every run.
      if (firstAt) overhead = 0.5 * overhead + 0.5 * (firstAt - begun);
      const work = Math.max(1, Date.now() - begun - overhead);
      pixelRate = 0.5 * pixelRate + 0.5 * Math.max(1e7, (g.b - g.a) * info.fps * pixels / work * 1000);
    }
    const skipped = gaps.length - refined;
    lap('gaps');
    if (skipped) notes.push(`From ${round(denseUntil, 10)} s on, keyframes are about ${round(keySpacing, 10)} s apart; ${skipped} of ${gaps.length} gaps between them were not decoded (unchanged ends or time budget), so a shot shorter than such a gap can be missed.`);
  }
  signal?.throwIfAborted();
  frames.sort((a, b) => a.t - b.t);
  if (frames.length >= MAX_FRAMES) notes.push(`Stopped storing at ${MAX_FRAMES} analysed frames.`);
  if (partial) notes.push('ffmpeg reported a decode error; results cover the frames it could read.');
  if (!frames.length) return { ...base, mode, samples: [], skipped: 'no-frames', notes: [...notes, 'No frames could be decoded.'] };

  const { segments: cuts, steps } = segment(frames, H);
  // A still stretch whose picture slowly builds up (typing, a list filling in) ends unlike its start: split it where
  // half of that change has happened, up to four pieces, so the end state can be looked at too.
  const pieceMin = Math.max(2, dur / (2 * limit));
  const build = (seg, depth) => {
    const { from, to } = seg;
    if (depth > 1 || to - from < 4 || frames[to].t - frames[from].t < 2 * pieceMin) return [seg];
    const total = shifted(frames[from].gray, frames[to].gray, H, 0, 0).diff;
    if (total < 0.004 || median(steps.slice(from, to).map(x => x.zero)) > 0.006) return [seg];
    let m = from + 1;
    while (m < to && shifted(frames[from].gray, frames[m].gray, H, 0, 0).diff < total / 2) m++;
    if (frames[m].t - frames[from].t < pieceMin || frames[to].t - frames[m].t < pieceMin) return [seg];
    return [...build({ ...seg, to: m - 1, next: m }, depth + 1), ...build({ from: m, to, kind: 'build', area: null, next: seg.next }, depth + 1)];
  };
  const segments = cuts.flatMap(seg => build(seg, 0));
  for (const seg of segments) {
    // The change happened after the previous analysed frame and by this one: `start` is the first frame seen changed.
    seg.start = seg.from === 0 ? 0 : round(frames[seg.from].t);
    seg.end = seg.next == null ? round(dur) : round(frames[seg.next].t);
    seg.precision = seg.from === 0 ? 0 : round(frames[seg.from].t - frames[seg.from - 1].t);
  }
  const items = segments.map(seg => { const d = describe(seg, frames, steps, H); d.out.precision = seg.precision; return d; });
  // A short stretch that sits between its neighbours in looks is the middle of a fade or a wipe, not a shot.
  items.forEach((it, i) => {
    if (i === 0 || i + 1 === items.length || it.out.end - it.out.start > 0.8) return;
    const a = items[i - 1].frame, b = items[i + 1].frame, x = it.frame;
    const ab = distance(a, b, H), ax = distance(a, x, H), xb = distance(x, b, H);
    if (ab > 0.08 && ax < ab && xb < ab && ax + xb < 1.6 * ab) it.transition = true;
  });
  const picked = choose(items, limit, dur, H);
  const owners = new Map(picked.map(i => [i, []]));
  items.forEach((it, i) => {
    if (owners.has(i)) return;
    let best = picked[0], bd = Infinity;
    for (const p of picked) { const d = distance(it.frame, items[p].frame, H); if (d < bd) { bd = d; best = p; } }
    owners.get(best).push({ start: it.out.start, end: it.out.end, distance: round(bd, 100) });
  });
  const samples = picked.map(i => {
    const own = owners.get(i);
    const out = { ...items[i].out };
    if (own.length) out.similar = { stretches: own.length, seconds: round(own.reduce((a, s) => a + s.end - s.start, 0), 10),
      first: own.slice(0, 6).map(s => [s.start, s.end]), farthest: Math.max(...own.map(s => s.distance)) };
    return out;
  });
  return {
    ...base, mode, duration: round(dur), samples,
    analysedFrames: frames.length, stretches: segments.length,
    ...(denseUntil > 0 && mode !== 'every-frame' ? { rate: round(rate, 100), denseUntil: round(denseUntil) } : {}),
    ...(mode.includes('keyframes') ? { keySpacing: round(keySpacing, 100), refinedGaps: refined } : {}),
    elapsedMs: Date.now() - started, timings: (lap('analysis'), timings),
    ...(notes.length ? { notes } : {}),
  };
}
