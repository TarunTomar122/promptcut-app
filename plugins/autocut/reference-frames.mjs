// Faster reference study: the scene pass also lists every decoded frame (its
// presentation tick and key flag). The storyboard then decodes only from the
// keyframe before each wanted frame, segments in parallel, instead of the whole
// film a second time. Every segment is checked tick for tick against the scene
// pass. Anything uncertain returns null and the caller decodes the film again.
import { spawn } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { parseSceneLog } from './reel/reference.mjs';

const MAX_LOG = 64 << 20;

/** ffmpeg at info level: stdout bytes and the showinfo lines of stderr. */
function ffmpegLog(args, { signal, max = MAX_LOG } = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn('ffmpeg', ['-hide_banner', '-nostdin', '-nostats', '-loglevel', 'info', ...args], { stdio: ['ignore', 'pipe', 'pipe'], signal });
    const out = [];
    let size = 0, err = '', tail = '', over = false;
    proc.stdout.on('data', d => {
      size += d.length;
      if (size > max) { over = true; proc.kill('SIGKILL'); } else out.push(d);
    });
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', d => {
      // Keep only showinfo lines; the rest is an ordinary progress log.
      const text = tail + d;
      const lines = text.split('\n');
      tail = lines.pop();
      for (const line of lines) if (line.includes('Parsed_showinfo')) err += line + '\n';
      if (err.length > max) { over = true; proc.kill('SIGKILL'); }
      if (tail.length > 1 << 16) tail = '';
    });
    proc.on('error', reject);
    proc.on('close', code => {
      if (tail.includes('Parsed_showinfo')) err += tail;
      if (over) reject(new Error('ffmpeg: output too large'));
      else if (code !== 0) reject(new Error(`ffmpeg: exit ${code}`));
      else resolve({ stdout: Buffer.concat(out), log: err });
    });
  });
}

/** showinfo's time base and frames: { tb: [num, den], frames: [{ pts, key }] }, or null when unreadable. */
export function parseShowinfo(log) {
  let tb = null;
  const frames = [];
  for (const line of String(log).split('\n')) {
    const config = line.match(/config in time_base: (\d+)\/(\d+)/);
    if (config) {
      if (tb) return null; // a second graph or reconfiguration: not one stream
      tb = [Number(config[1]), Number(config[2])];
      continue;
    }
    const m = line.match(/\] n:\s*(\d+) pts:\s*(-?\d+|NOPTS) .* iskey:([01])/);
    if (!m) continue;
    if (Number(m[1]) !== frames.length || m[2] === 'NOPTS') return null;
    frames.push({ pts: Number(m[2]), key: m[3] === '1' });
  }
  if (!tb || !(tb[0] > 0 && tb[1] > 0) || !frames.length) return null;
  if (!frames.every(f => Number.isSafeInteger(f.pts))) return null;
  return { tb, frames };
}

/**
 * The scene pass of `sceneCuts`, unchanged, plus a list of every frame. One decode.
 * Returns { cuts, index } where index may be null when the frame list is unreadable.
 */
export async function sceneStudy(file, { threshold = 0.3, signal } = {}) {
  const { stdout, log } = await ffmpegLog(['-i', file, '-an', '-vf',
    `scale=144:-2,showinfo=checksum=0,select='gt(scene,${threshold})',metadata=print:file=-`, '-f', 'null', '-'], { signal, max: MAX_LOG });
  return { cuts: parseSceneLog(stdout.toString()), index: parseShowinfo(log) };
}

/**
 * The frames `setpts=PTS-STARTPTS,select='gte(t,T)*lt(prev_selected_t,T)+…'` keeps: for each
 * target the first frame at or after it, merged when two targets share one. Uses the
 * same double arithmetic as ffmpeg's select (t = (pts - STARTPTS) * num/den, T parsed
 * from its 6-decimal text). Null when a target sits within a few ulps of a frame time
 * (uncertain) or frames are not in increasing order.
 */
export function pickFrames(index, targets) {
  const { tb: [num, den], frames } = index;
  const q = num / den, p0 = frames[0].pts;
  const times = frames.map(f => (f.pts - p0) * q);
  for (let i = 1; i < times.length; i++) if (!(times[i] > times[i - 1])) return null;
  // The arithmetic matches ffmpeg exactly; the hair only absorbs a libc strtod
  // that is not correctly rounded (a few ulps), never a real frame interval.
  const hair = 1e-12;
  const picked = new Set();
  for (const target of targets) {
    const T = Number(target.toFixed(6));
    let i = times.findIndex(t => t >= T);
    if (i < 0) continue; // after the last frame: ffmpeg selects nothing
    if (times[i] !== T && times[i] - T < hair * Math.max(1, T)) return null;
    if (i > 0 && T - times[i - 1] < hair * Math.max(1, T)) return null;
    picked.add(i);
  }
  return [...picked].sort((a, b) => a - b);
}

/** Segments: each wanted frame with the keyframe at or before it, grouped by keyframe. */
export function segmentsOf(index, picked) {
  const groups = new Map();
  for (const i of picked) {
    let k = i;
    while (k > 0 && !index.frames[k].key) k--;
    if (!index.frames[k].key) return null;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(i);
  }
  return [...groups].map(([key, wanted]) => ({ key, wanted }));
}

async function pool(items, limit, work) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await work(items[i]);
    }
  }));
  return results;
}

/**
 * Decode only the needed segments. `chain` is the per-frame filter (scale, pad), the
 * same one a full pass would use after select. Returns raw rgb24 frames in order, or
 * null when any segment cannot be verified tick for tick.
 */
export async function segmentFrames(file, index, picked, { chain, w, h, signal, concurrency, maxDecoders = 4 } = {}) {
  const segments = segmentsOf(index, picked);
  if (!segments?.length) return null;
  const { tb: [num, den], frames } = index;
  const q = num / den, step = frames.length > 1 ? (frames[1].pts - frames[0].pts) * q : 0;
  const size = w * h * 3;
  const limit = concurrency ?? Math.max(1, Math.min(maxDecoders, Math.floor(availableParallelism() / 2)));
  const stop = new AbortController();
  const both = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
  const results = await pool(segments, limit, async ({ key, wanted }) => {
    if (both.aborted) return null;
    const local = [0, ...wanted.map(i => i - key).filter(n => n > 0)];
    // Seek between the keyframe and its next frame. Without accurate seek ffmpeg
    // starts decoding exactly at that keyframe; the check below proves it.
    const into = (frames[key].pts - frames[0].pts) * q;
    const next = frames[key + 1] ? (frames[key + 1].pts - frames[0].pts) * q : into + Math.max(step, 0.001);
    const ss = key === 0 ? null : into + Math.min((next - into) / 4, 0.002);
    // -copyts keeps source ticks: each frame must sit at its scene-pass tick plus
    // one constant offset, measured on the segment that starts at frame 0.
    const args = ['-copyts', ...(ss == null ? [] : ['-noaccurate_seek', '-ss', ss.toFixed(6)]), '-i', file, '-an', '-vf',
      `select='${local.map(n => `eq(n,${n})`).join('+')}',showinfo=checksum=0,${chain}`,
      '-fps_mode', 'passthrough', '-frames:v', String(local.length), '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'];
    let run;
    try { run = await ffmpegLog(args, { signal: both, max: (local.length + 1) * size }); }
    catch (e) { signal?.throwIfAborted(); stop.abort(); return null; }
    const seen = parseShowinfo(run.log);
    const ok = seen && seen.tb[0] === num && seen.tb[1] === den && seen.frames.length === local.length &&
      run.stdout.length === local.length * size && seen.frames[0].key &&
      local.every((n, j) => seen.frames[j].pts - frames[key + n].pts === seen.frames[0].pts - frames[key].pts);
    if (!ok) { stop.abort(); return null; }
    const offset = seen.frames[0].pts - frames[key].pts;
    const out = new Map();
    local.forEach((n, j) => { if (wanted.includes(key + n)) out.set(key + n, run.stdout.subarray(j * size, (j + 1) * size)); });
    return { key, offset, out };
  });
  signal?.throwIfAborted();
  // The first segment decodes from the start with no seek, so its offset is the
  // true one. A seek that landed on another keyframe shows a different offset.
  if (results.some(r => !r) || results[0].key !== 0 || results.some(r => r.offset !== results[0].offset)) return null;
  const all = new Map(results.flatMap(r => [...r.out]));
  return picked.map(i => ({ w, h, data: all.get(i) }));
}
