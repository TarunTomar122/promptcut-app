/**
 * The pictures the Launch film's agent looks at: frames read as raw RGB with ffmpeg, set out on numbered sheets with
 * tick marks every tenth along each frame's edges (so a place in a frame can be said as a fraction), written as JPEG.
 * Also ffmpeg's scene changes in a film (where its shots begin). ffmpeg here may have no drawtext: the numbers are
 * drawn from a small pixel font of our own.
 */
import { spawn } from 'node:child_process';
import { kill } from 'promptcut/kernel/media-tools';

/** ffmpeg run to its end: its stdout as bytes (or text). */
export function ffmpeg(args, { signal, input, text = false, timeoutMs = 0, idleMs = 0 } = {}) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const proc = spawn('ffmpeg', ['-hide_banner', '-nostdin', '-loglevel', 'error', ...args], { stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    const out = [], err = [];
    let failure;
    const cancel = () => kill(proc);
    const expire = (message) => { failure = new Error(message); kill(proc); };
    const timer = timeoutMs && setTimeout(() => expire('ffmpeg timed out.'), timeoutMs);
    const idle = idleMs && setTimeout(() => expire('ffmpeg stopped reporting progress.'), idleMs);
    signal?.addEventListener('abort', cancel, { once: true });
    proc.stdout.on('data', (chunk) => { idle && idle.refresh(); out.push(chunk); });
    proc.stderr.on('data', (chunk) => { if (err.length < 64) err.push(chunk); });
    proc.on('error', (error) => { failure ??= error; });
    proc.on('close', (code) => {
      clearTimeout(timer);
      clearTimeout(idle);
      signal?.removeEventListener('abort', cancel);
      if (signal?.aborted) reject(signal.reason);
      else if (failure) reject(failure);
      else if (code === 0) { const bytes = Buffer.concat(out); resolve(text ? bytes.toString('utf8') : bytes); }
      else reject(new Error(`ffmpeg failed: ${Buffer.concat(err).toString('utf8').trim().slice(-300)}`));
    });
    if (input) {
      proc.stdin.on('error', (error) => { if (error.code !== 'EPIPE') failure ??= error; });
      proc.stdin.end(input);
    }
  });
}

/** A raw RGB picture: `w` × `h`, three bytes a pixel. */
export const picture = (w, h, fill = 0) => ({ w, h, data: Buffer.alloc(w * h * 3, fill) });

/** One frame of a video at `t` seconds, fitted into `w` × `h` (letterboxed in black). */
export async function grab(file, t, w, h, { signal, timeoutMs = 30_000 } = {}) {
  const fit = `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1`;
  const data = await ffmpeg(['-ss', String(Math.max(0, t)), '-i', file, '-frames:v', '1', '-vf', fit, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { signal, timeoutMs });
  if (data.length < w * h * 3) throw new Error(`No frame at ${t} s.`);
  return { w, h, data: data.subarray(0, w * h * 3) };
}

/** How a frame reads: its mean brightness and its spread (0–255). A black, white or flat frame is no shot. */
export function tone(pic) {
  let sum = 0, sq = 0, n = 0;
  for (let i = 0; i < pic.data.length; i += 3 * 7) {
    const y = 0.2126 * pic.data[i] + 0.7152 * pic.data[i + 1] + 0.0722 * pic.data[i + 2];
    sum += y; sq += y * y; n++;
  }
  const mean = sum / n;
  return { mean, spread: Math.sqrt(Math.max(0, sq / n - mean * mean)) };
}

/** `src` copied into `dst` with its top-left at x, y (clipped to `dst`). */
export function paste(dst, src, x, y) {
  for (let row = 0; row < src.h; row++) {
    const ty = y + row;
    if (ty < 0 || ty >= dst.h) continue;
    const from = Math.max(0, -x), to = Math.min(src.w, dst.w - x);
    if (to <= from) continue;
    src.data.copy(dst.data, (ty * dst.w + x + from) * 3, (row * src.w + from) * 3, (row * src.w + to) * 3);
  }
}

function fill(dst, x, y, w, h, [r, g, b]) {
  for (let yy = Math.max(0, y); yy < Math.min(dst.h, y + h); yy++) {
    for (let xx = Math.max(0, x); xx < Math.min(dst.w, x + w); xx++) {
      const at = (yy * dst.w + xx) * 3;
      dst.data[at] = r; dst.data[at + 1] = g; dst.data[at + 2] = b;
    }
  }
}

/* a 5×7 pixel font: the letters and digits the sheets are numbered with */
const GLYPHS = {
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01111', '10000', '10000', '10000', '10000', '10000', '01111'],
  D: ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01111', '10000', '10000', '10011', '10001', '10001', '01111'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  J: ['00111', '00010', '00010', '00010', '00010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  0: ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  1: ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  2: ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
  3: ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  4: ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  5: ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  6: ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  7: ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  8: ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  9: ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
};
/** The letters a sheet can be named by (A, B…): those the font draws. */
export const SHEET_LETTERS = 'ABCDEFGHJK';

/** `text` drawn in white on a black plate at x, y, each font pixel `scale` pixels. */
export function label(dst, text, x, y, scale = 3) {
  const chars = [...String(text)].filter((c) => GLYPHS[c]);
  const pad = scale * 2;
  fill(dst, x, y, chars.length * 6 * scale - scale + 2 * pad, 7 * scale + 2 * pad, [0, 0, 0]);
  chars.forEach((c, i) => GLYPHS[c].forEach((row, gy) => [...row].forEach((on, gx) => {
    if (on === '1') fill(dst, x + pad + i * 6 * scale + gx * scale, y + pad + gy * scale, scale, scale, [255, 255, 255]);
  })));
}

/** Tick marks every tenth along a frame's four edges (longer at the half), so a place in it can be read off. */
export function ticks(dst, x, y, w, h) {
  for (let i = 1; i < 10; i++) {
    const long = i === 5 ? 14 : 8;
    const px = x + Math.round((w * i) / 10), py = y + Math.round((h * i) / 10);
    for (const [ax, ay, aw, ah] of [[px - 1, y, 3, long], [px - 1, y + h - long, 3, long], [x, py - 1, long, 3], [x + w - long, py - 1, long, 3]]) {
      fill(dst, ax - 1, ay - 1, aw + 2, ah + 2, [0, 0, 0]);
      fill(dst, ax, ay, aw, ah, [255, 220, 40]);
    }
  }
}

/**
 * A sheet: `tiles` (raw pictures) in a grid of `cols`, each in a cell as large as the largest (centred, on dark grey),
 * named by its label, with tick marks on the picture's own edges if asked.
 */
export function sheet(tiles, cols, { names = [], marks = true, gap = 6 } = {}) {
  const w = Math.max(...tiles.map((t) => t.w)), h = Math.max(...tiles.map((t) => t.h));
  const rows = Math.ceil(tiles.length / cols);
  const out = picture(cols * (w + gap) - gap, rows * (h + gap) - gap, 40);
  tiles.forEach((tile, i) => {
    const x = (i % cols) * (w + gap) + Math.floor((w - tile.w) / 2), y = Math.floor(i / cols) * (h + gap) + Math.floor((h - tile.h) / 2);
    paste(out, tile, x, y);
    if (marks) ticks(out, x, y, tile.w, tile.h);
    if (names[i]) label(out, names[i], (i % cols) * (w + gap) + 12, Math.floor(i / cols) * (h + gap) + 12);
  });
  return out;
}

/** A raw picture written as a JPEG. */
export async function writeJpeg(pic, file, { signal, timeoutMs = 30_000 } = {}) {
  await ffmpeg(['-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${pic.w}x${pic.h}`, '-i', 'pipe:0', '-frames:v', '1', '-q:v', '4', file], { signal, timeoutMs, input: pic.data });
}

/** Where a film's shots change (seconds), by ffmpeg's scene score, read at a small size so it is quick. */
export async function sceneCuts(file, { threshold = 0.3, signal } = {}) {
  const text = await ffmpeg(['-i', file, '-an', '-sn', '-vf', `scale=160:-2,select='gt(scene,${threshold})',metadata=print:file=-`, '-f', 'null', '-'], { signal, text: true });
  return [...text.matchAll(/pts_time:([\d.]+)/g)].map((m) => Number(m[1])).filter(Number.isFinite);
}

/** A video's length, picture size and display aspect. */
export async function probe(file, { signal } = {}) {
  const { execFile } = await import('node:child_process');
  const stdout = await new Promise((resolve, reject) => execFile('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries',
    'stream=width,height,sample_aspect_ratio:format=duration', '-of', 'json', file], { signal, maxBuffer: 1 << 20 },
  (error, out) => (error ? reject(error) : resolve(out))));
  const info = JSON.parse(String(stdout));
  const s = info.streams?.[0] ?? {};
  const [sn, sd] = String(s.sample_aspect_ratio ?? '1:1').split(':').map(Number);
  const sar = sn > 0 && sd > 0 ? sn / sd : 1;
  return { duration: Number(info.format?.duration) || 0, w: s.width ?? 0, h: s.height ?? 0, aspect: s.width && s.height ? (s.width * sar) / s.height : 4 / 3 };
}

/**
 * Where a frame has a horizon: the row (a fraction of its height from the top) of the strongest long, level edge
 * between a band above and a band below, read in eight strips across the frame so a slightly tilted or curved line
 * still counts. `strength`: how many strips agree (0–1) times how sharp the change is (0–1). Searched between `from`
 * and `to` (fractions; the frame's edges are left out, where a letterbox would read as a horizon).
 */
export function horizonOf(pic, { from = 0.1, to = 0.9 } = {}) {
  const { w, h, data } = pic;
  const luma = new Float32Array(w * h);
  for (let i = 0, p = 0; i < luma.length; i++, p += 3) luma[i] = 0.2126 * data[p] + 0.7152 * data[p + 1] + 0.0722 * data[p + 2];
  const STRIPS = 8, band = Math.max(2, Math.round(h * 0.025)), slack = Math.max(1, Math.round(h * 0.02));
  const strip = Math.floor(w / STRIPS);
  /* each strip's change from the band above a row to the band below it (signed: darker below is negative) */
  const change = Array.from({ length: STRIPS }, () => new Float32Array(h));
  for (let s = 0; s < STRIPS; s++) {
    const x0 = s * strip, x1 = x0 + strip;
    const rows = new Float32Array(h);
    for (let y = 0; y < h; y++) { let sum = 0; for (let x = x0; x < x1; x++) sum += luma[y * w + x]; rows[y] = sum / strip; }
    for (let y = band; y < h - band; y++) {
      let above = 0, below = 0;
      for (let k = 1; k <= band; k++) { above += rows[y - k]; below += rows[y + k - 1]; }
      change[s][y] = (below - above) / band;
    }
  }
  let best = { y: 0.5, strength: 0, agree: 0, sharp: 0 };
  const lo = Math.max(band + slack, Math.round(h * from)), hi = Math.min(h - band - slack, Math.round(h * to));
  for (let y = lo; y < hi; y++) {
    for (const sign of [1, -1]) {
      let agree = 0, sharp = 0;
      for (let s = 0; s < STRIPS; s++) {
        let most = 0;
        for (let dy = -slack; dy <= slack; dy++) most = Math.max(most, sign * change[s][y + dy] - Math.abs(dy) * 0.5);
        if (most > 10) { agree++; sharp += Math.min(most, 80); }
      }
      const strength = (agree / STRIPS) * (agree ? Math.min(1, sharp / agree / 60) : 0);
      if (strength > best.strength + 1e-6 || (Math.abs(strength - best.strength) <= 1e-6 && sharp > best.sharp)) best = { y: y / h, strength, agree: agree / STRIPS, sharp };
    }
  }
  return { y: Math.round(best.y * 1000) / 1000, strength: Math.round(best.strength * 1000) / 1000, agree: best.agree };
}
