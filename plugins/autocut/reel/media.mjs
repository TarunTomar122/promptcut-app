/**
 * The few media helpers the reel pipeline shares: ffprobe as JSON, ffmpeg run to a file or to bytes, a tool found where
 * the person's shell would find it, raw RGB pictures composed and written as JPEG, and a clip's clock time said as a
 * person would ("6:45am").
 */
import { execFile, spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);

/** ffprobe's JSON of a file: its format, streams and their side data. */
export async function probeJson(file, signal) {
  const { stdout } = await exec('ffprobe', ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', file], { signal, timeout: 30_000, killSignal: 'SIGKILL', maxBuffer: 8 << 20 });
  return JSON.parse(stdout);
}

/** A picture or video's facts: its length, its size as shown (a rotation applied), its rotation, when it was recorded. */
export async function mediaFacts(file, signal) {
  const info = await probeJson(file, signal);
  const video = (info.streams ?? []).find((s) => s.codec_type === 'video' && s.width && s.height && s.disposition?.attached_pic !== 1);
  const audio = (info.streams ?? []).some((s) => s.codec_type === 'audio');
  const rotation = Number(video?.side_data_list?.find((d) => d.rotation != null)?.rotation ?? video?.tags?.rotate ?? 0) || 0;
  const turned = Math.abs(rotation) % 180 === 90;
  const w = video ? (turned ? video.height : video.width) : 0, h = video ? (turned ? video.width : video.height) : 0;
  const duration = Number(video?.duration ?? info.format?.duration) || 0;
  const created = info.format?.tags?.creation_time ?? video?.tags?.creation_time ?? null;
  const rate = String(video?.avg_frame_rate ?? video?.r_frame_rate ?? '30/1').split('/').map(Number);
  const fps = rate[1] ? rate[0] / rate[1] : rate[0] || 30;
  return { duration, w, h, rotation, audio, video: Boolean(video), created, fps: Number.isFinite(fps) && fps > 0 ? fps : 30,
    shape: !w || !h ? 'unknown' : h > w * 1.1 ? 'portrait' : w > h * 1.1 ? 'landscape' : 'square' };
}

/** ffmpeg's output as bytes (its stdout). */
export function ffmpegBytes(args, { signal, max = 512 << 20 } = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn('ffmpeg', ['-hide_banner', '-nostdin', '-loglevel', 'error', ...args], { stdio: ['ignore', 'pipe', 'pipe'], signal });
    const chunks = [];
    let size = 0, err = '';
    proc.stdout.on('data', (d) => {
      size += d.length;
      if (size > max) proc.kill('SIGKILL');
      else chunks.push(d);
    });
    proc.stderr.on('data', (d) => { err += d; });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0 && size <= max) resolve(Buffer.concat(chunks));
      else reject(new Error(size > max ? 'ffmpeg gave more than expected' : `ffmpeg: ${err.trim().slice(-300) || `exit ${code}`}`));
    });
  });
}

/** ffmpeg writing a file (its args name it). */
export async function ffmpegRun(args, { signal, input } = {}) {
  await new Promise((resolve, reject) => {
    const proc = spawn('ffmpeg', ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y', ...args], { stdio: [input ? 'pipe' : 'ignore', 'ignore', 'pipe'], signal });
    let err = '';
    proc.stderr.on('data', (d) => { err += d; });
    proc.on('error', reject);
    proc.on('close', (code) => (code === 0 ? resolve(undefined) : reject(new Error(`ffmpeg: ${err.trim().slice(-300) || `exit ${code}`}`))));
    if (input) {
      proc.stdin.on('error', reject);
      proc.stdin.end(input);
    }
  });
}

/** Mono float PCM of a file's first sound, at `sr` Hz, its first `most` seconds. */
export async function readPcm(file, { sr = 22050, most = 240, signal } = {}) {
  const bytes = await ffmpegBytes(['-i', file, '-map', '0:a:0', '-vn', '-ac', '1', '-ar', String(sr), '-t', String(most), '-f', 'f32le', 'pipe:1'], { signal });
  const pcm = new Float32Array(bytes.length >> 2);
  for (let i = 0; i < pcm.length; i++) pcm[i] = bytes.readFloatLE(i * 4);
  return pcm;
}

/** A command-line tool where the person's shell would find it, or null. */
export async function findTool(name) {
  const own = process.env[`PROMPTCUT_${name.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`];
  if (own) return own;
  const dirs = [...(process.env.PATH ?? '').split(delimiter), '/opt/homebrew/bin', '/usr/local/bin', join(homedir(), '.local/bin'), '/usr/bin'];
  for (const dir of dirs) {
    if (!dir) continue;
    const file = join(dir, name);
    if (await access(file, constants.X_OK).then(() => true, () => false)) return file;
  }
  return null;
}

/** A clock time as a person writes it in a label: "6:45am", "12:10pm". */
export function clockLabel(date, clock = '12h') {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return '';
  const h = d.getHours(), m = d.getMinutes();
  if (clock === '24h') return `${h}:${String(m).padStart(2, '0')}`;
  return `${h % 12 || 12}:${String(m).padStart(2, '0')}${h < 12 ? 'am' : 'pm'}`;
}

/* a 5×7 pixel font for the clip numbers drawn on the sheets the agent reads (ffmpeg here may have no drawtext) */
const GLYPHS = {
  C: ['01111', '10000', '10000', '10000', '10000', '10000', '01111'],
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

/** A raw RGB picture: `w` × `h`, three bytes a pixel. */
export const picture = (w, h, fill = 0) => ({ w, h, data: Buffer.alloc(w * h * 3, fill) });

/** A raw picture shrunk to `w` pixels wide (its proportions kept), each pixel the average of those it covers. */
export function shrink(src, w) {
  if (w >= src.w) return src;
  const h = Math.max(1, Math.round((w * src.h) / src.w));
  const out = picture(w, h);
  const fx = src.w / w, fy = src.h / h;
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * fy), y1 = Math.max(y0 + 1, Math.floor((y + 1) * fy));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x * fx), x1 = Math.max(x0 + 1, Math.floor((x + 1) * fx));
      let r = 0, g = 0, b = 0, n = 0;
      for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) {
        const at = (yy * src.w + xx) * 3;
        r += src.data[at]; g += src.data[at + 1]; b += src.data[at + 2]; n++;
      }
      const to = (y * w + x) * 3;
      out.data[to] = r / n; out.data[to + 1] = g / n; out.data[to + 2] = b / n;
    }
  }
  return out;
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

/** `text` (C, S and digits) drawn in white on a black plate at x, y, each font pixel `scale` pixels. */
export function label(dst, text, x, y, scale = 4) {
  const chars = [...String(text)].filter((c) => GLYPHS[c]);
  const pad = scale * 2;
  const w = chars.length * 6 * scale - scale + 2 * pad, h = 7 * scale + 2 * pad;
  for (let py = 0; py < h; py++) for (let px = 0; px < w; px++) {
    const tx = x + px, ty = y + py;
    if (tx < 0 || ty < 0 || tx >= dst.w || ty >= dst.h) continue;
    const gx = px - pad, gy = py - pad;
    const ci = Math.floor(gx / (6 * scale)), cx = Math.floor((gx % (6 * scale)) / scale), cy = Math.floor(gy / scale);
    const on = gx >= 0 && gy >= 0 && cy < 7 && ci < chars.length && cx < 5 && GLYPHS[chars[ci]][cy][cx] === '1';
    const v = on ? 255 : 0;
    const at = (ty * dst.w + tx) * 3;
    dst.data[at] = v; dst.data[at + 1] = on ? 255 : 0; dst.data[at + 2] = on ? 255 : 0;
  }
}

/** A raw picture written as a JPEG. */
export async function writeJpeg(pic, file, signal) {
  await ffmpegRun(['-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${pic.w}x${pic.h}`, '-i', 'pipe:0', '-frames:v', '1', '-q:v', '4', file], { signal, input: pic.data });
}
