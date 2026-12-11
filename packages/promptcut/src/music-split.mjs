// @ts-check
/**
 * A video's music taken out from under its voice, on this computer: Spleeter's 2-stem model (Deezer, MIT; the ONNX
 * export of sherpa-onnx, fp16, 39 MB) finds what is voice and what is music in the sound's spectrum, and the music's
 * share of every bin is kept. Used when someone copies a talking-head video that has a song under its voice: that song
 * goes under theirs. It is not part of the app: the person downloads it (Settings → General → Music from a video),
 * each file checked against its sha256, into the shared home's models/spleeter-2stems.
 *
 * How it runs: the sound at 44.1 kHz stereo, a short-time Fourier transform (4096 points, hop 1024, Hann, not
 * centred); the magnitudes of its lowest 1024 bins (to 11 kHz) in blocks of 512 frames go through both models (voice,
 * accompaniment); the music's mask is a² / (v² + a²); above 11 kHz, where the models do not look, each frame's mask is
 * that of its top 256 bins. The masked spectrum turned back into sound is the music. On the app's WebAssembly
 * onnxruntime (as local-tts.mjs runs it).
 */
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { createRequire } from 'node:module';
import { dirname, join, sep } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import { sharedHome } from './locations.mjs';

const BASE = 'https://huggingface.co/csukuangfj/sherpa-onnx-spleeter-2stems-fp16/resolve/93ba771920ade509f8cbd6825b1a90856c797e08';
/** Each file: its name in the model's folder, where it is fetched from (pinned), its size and sha256. */
const FILES = /** @type {[string, string, number, string][]} */ ([
  ['vocals.onnx', `${BASE}/vocals.fp16.onnx`, 19681017, '24cef84aedcd1fe87c0b743ef3370ad34dc1fabf6c9014d6128a75a538c7b668'],
  ['accompaniment.onnx', `${BASE}/accompaniment.fp16.onnx`, 19681024, 'd14cea55793cc531a5875f5f4da08207d1c5ab9292e8e0099a104eecb014fcc0'],
]);
export const MUSIC_SPLIT_BYTES = FILES.reduce((n, f) => n + f[2], 0);
export const MUSIC_SPLIT_NAME = 'Music from a video';

/** Where the model is (or goes). */
export const musicSplitDir = () => join(sharedHome(), 'models', 'spleeter-2stems');
const okFile = () => join(musicSplitDir(), `.ok-${createHash('sha256').update(FILES.map((f) => f[3]).join()).digest('hex').slice(0, 12)}`);

/** Whether music can be taken out now. */
export const musicSplitReady = () => existsSync(okFile());

/** @type {{ received: number, done: Promise<void> } | null} */
let fetching = null;
/** @type {string | undefined} */
let lastError;
/** @type {AbortController | null} */
let stopping = null;

/** Where the model stands: ready, coming (how much is here), or what went wrong last. */
export function musicSplitState() {
  return {
    name: MUSIC_SPLIT_NAME, bytes: MUSIC_SPLIT_BYTES, ready: musicSplitReady(),
    ...(fetching ? { received: fetching.received } : {}),
    ...(lastError && !fetching && !musicSplitReady() ? { error: lastError } : {}),
  };
}

/**
 * The model fetched now (only when the person asks), each file checked as it comes and kept only when whole and right.
 * One fetch at a time: a second call waits for it.
 */
export function fetchMusicSplit() {
  if (fetching) return fetching.done;
  lastError = undefined;
  stopping = new AbortController();
  const signal = stopping.signal;
  const job = { received: 0, done: Promise.resolve() };
  job.done = (async () => {
    const dir = musicSplitDir();
    for (const [path, url, bytes, sha256] of FILES) {
      const target = join(dir, path);
      if (existsSync(target) && sum(readFileSync(target)) === sha256) { job.received += bytes; continue; }
      await fetchFile(target, url, bytes, sha256, signal, (n) => { job.received += n; });
    }
    writeFileSync(okFile(), '');
  })().catch((e) => { lastError = signal.aborted ? undefined : e instanceof Error ? e.message : String(e); })
    .finally(() => { fetching = null; stopping = null; });
  fetching = job;
  return job.done;
}

/** The model's files thrown away (a fetch running stopped first). */
export async function removeMusicSplit() {
  stopping?.abort();
  await fetching?.done;
  rmSync(musicSplitDir(), { recursive: true, force: true });
}

const sum = (/** @type {Buffer} */ bytes) => createHash('sha256').update(bytes).digest('hex');

/**
 * One file fetched to `target` under a name of its own until it is whole and checked.
 * @param {string} target @param {string} url @param {number} bytes @param {string} sha256 @param {AbortSignal} signal
 * @param {(n: number) => void} progress
 */
async function fetchFile(target, url, bytes, sha256, signal, progress) {
  const part = `${target}.part-${randomUUID()}`;
  const hash = createHash('sha256');
  let received = 0;
  await mkdir(dirname(target), { recursive: true });
  try {
    const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(30 * 60_000)]) });
    if (!response.ok || !response.body) throw new Error(`The music model download returned HTTP ${response.status}.`);
    await pipeline(Readable.fromWeb(/** @type {any} */ (response.body)), async function* (chunks) {
      for await (const chunk of chunks) {
        received += chunk.length;
        if (received > bytes) throw new Error('A music model file is bigger than it should be.');
        hash.update(chunk);
        progress(chunk.length);
        yield chunk;
      }
    }, createWriteStream(part, { flags: 'wx' }), { signal });
    if (received !== bytes) throw new Error('The music model download is incomplete.');
    if (hash.digest('hex') !== sha256) throw new Error('A music model file does not match its checksum.');
    await rename(part, target);
  } finally {
    await rm(part, { force: true });
  }
}

/* ── the split ── */

const RATE = 44100;
const NFFT = 4096;
const HOP = 1024;
/** The bins the models look at (to 11 kHz), and the frames of one block. */
const BINS_IN = 1024;
const BLOCK = 512;
/** The longest sound split: a reference's first minutes are its music. */
const MOST_SECONDS = 600;

/** The WebAssembly onnxruntime the app has (local-tts.mjs runtime). */
async function runtime() {
  const file = join(dirname(createRequire(import.meta.url).resolve('onnxruntime-web')), 'ort.wasm.min.mjs');
  const ort = await import(pathToFileURL(file).href);
  ort.env.wasm.wasmPaths = process.platform === 'win32' ? pathToFileURL(`${dirname(file)}${sep}`).href : `${dirname(file).split(sep).join('/')}/`;
  ort.env.wasm.numThreads = process.platform === 'win32' ? 1 : Math.max(1, Math.min(6, availableParallelism() - 2));
  ort.env.logLevel = 'error';
  return ort;
}

/** @param {string[]} args @param {{ input?: Buffer, signal?: AbortSignal }} [o] @returns {Promise<Buffer>} */
function ffmpeg(args, { input, signal } = {}) {
  return new Promise((done, fail) => {
    const child = execFile('ffmpeg', ['-v', 'error', '-nostdin', ...args], { encoding: 'buffer', maxBuffer: 1 << 30, ...(signal ? { signal } : {}) },
      (error, stdout, stderr) => (error ? fail(new Error(String(stderr || error.message).trim().slice(0, 300))) : done(stdout)));
    if (input) child.stdin?.end(input); else child.stdin?.end();
  });
}

/* a complex FFT in place, n a power of two */
const plans = new Map();
function fft(/** @type {Float64Array} */ re, /** @type {Float64Array} */ im, /** @type {number} */ n) {
  let p = plans.get(n);
  if (!p) {
    const bits = Math.log2(n), rev = new Uint32Array(n);
    for (let i = 0; i < n; i++) { let r = 0; for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b); rev[i] = r; }
    const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos((-2 * Math.PI * i) / n); sin[i] = Math.sin((-2 * Math.PI * i) / n); }
    plans.set(n, (p = { rev, cos, sin }));
  }
  const { rev, cos, sin } = p;
  for (let i = 0; i < n; i++) {
    const j = rev[i];
    if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1, step = n / size;
    for (let s = 0; s < n; s += size) {
      for (let k = 0; k < half; k++) {
        const wr = cos[k * step], wi = sin[k * step], a = s + k, b = a + half;
        const tr = re[b] * wr - im[b] * wi, ti = re[b] * wi + im[b] * wr;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
      }
    }
  }
}
const WINDOW = Float64Array.from({ length: NFFT }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / NFFT));
const BINS = NFFT / 2 + 1;

/** One channel's spectrum: frames × BINS, real and imaginary. @param {Float32Array} x @param {number} frames */
function stft(x, frames) {
  const RE = new Float32Array(frames * BINS), IM = new Float32Array(frames * BINS);
  const re = new Float64Array(NFFT), im = new Float64Array(NFFT);
  for (let f = 0; f < frames; f++) {
    for (let i = 0; i < NFFT; i++) { re[i] = (x[f * HOP + i] ?? 0) * WINDOW[i]; im[i] = 0; }
    fft(re, im, NFFT);
    for (let k = 0; k < BINS; k++) { RE[f * BINS + k] = re[k]; IM[f * BINS + k] = im[k]; }
  }
  return { RE, IM };
}

/** A spectrum back into `length` samples (overlap-add, the window's energy divided out). */
function istft(/** @type {Float32Array} */ RE, /** @type {Float32Array} */ IM, /** @type {number} */ frames, /** @type {number} */ length) {
  const total = NFFT + HOP * (frames - 1), out = new Float64Array(total), weight = new Float64Array(total);
  const re = new Float64Array(NFFT), im = new Float64Array(NFFT);
  for (let f = 0; f < frames; f++) {
    for (let k = 0; k < BINS; k++) { re[k] = RE[f * BINS + k]; im[k] = -IM[f * BINS + k]; }
    for (let k = BINS; k < NFFT; k++) { re[k] = RE[f * BINS + NFFT - k]; im[k] = IM[f * BINS + NFFT - k]; }
    fft(re, im, NFFT);
    for (let i = 0; i < NFFT; i++) { out[f * HOP + i] += (re[i] / NFFT) * WINDOW[i]; weight[f * HOP + i] += WINDOW[i] * WINDOW[i]; }
  }
  const y = new Float32Array(length);
  for (let i = 0; i < length && i < total; i++) y[i] = weight[i] > 1e-8 ? out[i] / weight[i] : 0;
  return y;
}

/**
 * The music under `file`'s voice, written to `out` (an .m4a, AAC). Returns its length in seconds and how loud the music
 * is next to the whole (0 to 1: near 0 means there was hardly any music to take).
 * @param {string} file @param {string} out @param {{ signal?: AbortSignal }} [o]
 */
export async function splitMusic(file, out, { signal } = {}) {
  if (!musicSplitReady()) throw new Error('The music model is not downloaded: Settings → General → Music from a video.');
  const raw = await ffmpeg(['-i', file, '-t', String(MOST_SECONDS), '-vn', '-f', 'f32le', '-ac', '2', '-ar', String(RATE), '-'], { signal });
  const all = new Float32Array(raw.buffer, raw.byteOffset, Math.floor(raw.length / 4));
  const n = all.length >> 1;
  if (n < RATE) throw new Error('The video has less than a second of sound.');
  const frames = 1 + Math.ceil(Math.max(0, n - NFFT) / HOP);
  const padded = NFFT + (frames - 1) * HOP;
  const channels = [0, 1].map((ch) => {
    const x = new Float32Array(padded);
    for (let i = 0; i < n; i++) x[i] = all[2 * i + ch];
    return x;
  });
  const specs = channels.map((x) => stft(x, frames));
  signal?.throwIfAborted();

  const ort = await runtime();
  const [voice, music] = await Promise.all(['vocals.onnx', 'accompaniment.onnx']
    .map((name) => ort.InferenceSession.create(readFileSync(join(musicSplitDir(), name)), { logSeverityLevel: 3 })));
  const blocks = Math.ceil(frames / BLOCK), plane = blocks * BLOCK * BINS_IN;
  const V = new Float32Array(2 * plane), A = new Float32Array(2 * plane);
  const size = BLOCK * BINS_IN;
  for (let b = 0; b < blocks; b++) {
    signal?.throwIfAborted();
    const x = new Float32Array(2 * size);
    for (let ch = 0; ch < 2; ch++) {
      const { RE, IM } = specs[ch];
      for (let t = 0; t < BLOCK; t++) {
        const f = b * BLOCK + t;
        if (f >= frames) break;
        for (let k = 0; k < BINS_IN; k++) x[ch * size + t * BINS_IN + k] = Math.hypot(RE[f * BINS + k], IM[f * BINS + k]);
      }
    }
    const feed = { x: new ort.Tensor('float32', x, [2, 1, BLOCK, BINS_IN]) };
    const [v, a] = await Promise.all([voice.run(feed), music.run(feed)]);
    const vd = /** @type {Float32Array} */ (v[voice.outputNames[0]].data), ad = /** @type {Float32Array} */ (a[music.outputNames[0]].data);
    for (let ch = 0; ch < 2; ch++) {
      V.set(vd.subarray(ch * size, (ch + 1) * size), ch * plane + b * size);
      A.set(ad.subarray(ch * size, (ch + 1) * size), ch * plane + b * size);
    }
  }
  await Promise.all([voice.release?.(), music.release?.()]);

  let musicEnergy = 0, allEnergy = 0;
  const outs = specs.map(({ RE, IM }, ch) => {
    const mRE = new Float32Array(RE.length), mIM = new Float32Array(IM.length);
    for (let t = 0; t < frames; t++) {
      let top = 0;
      for (let k = 0; k < BINS_IN; k++) {
        const i = ch * plane + t * BINS_IN + k, v2 = V[i] * V[i], a2 = A[i] * A[i];
        const m = (a2 + 5e-11) / (v2 + a2 + 1e-10);
        if (k >= BINS_IN - 256) top += m;
        mRE[t * BINS + k] = RE[t * BINS + k] * m; mIM[t * BINS + k] = IM[t * BINS + k] * m;
      }
      const m = top / 256;
      for (let k = BINS_IN; k < BINS; k++) { mRE[t * BINS + k] = RE[t * BINS + k] * m; mIM[t * BINS + k] = IM[t * BINS + k] * m; }
    }
    const y = istft(mRE, mIM, frames, n);
    for (let i = 0; i < n; i++) { musicEnergy += y[i] * y[i]; allEnergy += all[2 * i + ch] ** 2; }
    return y;
  });
  const pcm = Buffer.alloc(n * 8);
  for (let i = 0; i < n; i++) { pcm.writeFloatLE(outs[0][i], i * 8); pcm.writeFloatLE(outs[1][i], i * 8 + 4); }
  await mkdir(dirname(out), { recursive: true });
  const part = `${out}.part-${randomUUID()}.m4a`;
  try {
    await ffmpeg(['-y', '-f', 'f32le', '-ar', String(RATE), '-ac', '2', '-i', '-', '-c:a', 'aac', '-b:a', '192k', part], { input: pcm, signal });
    await rename(part, out);
  } finally {
    await rm(part, { force: true });
  }
  return { seconds: Math.round((n / RATE) * 1000) / 1000, share: allEnergy ? Math.round(Math.sqrt(musicEnergy / allEnergy) * 1000) / 1000 : 0 };
}
