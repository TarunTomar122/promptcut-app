// @ts-check
/**
 * Grades made ready for the Mac's own renderer: each clip's `--pc-lut` list (its files, in order) evaluated as one
 * transform and baked into the same 65-point grid a High delivery's graded copy is made with (seekable.mjs
 * bakedGrade: the same parser, the same operations, Float64 between the files), written as the chip reads it: size³
 * RGBA float32 texels, native-endian, red fastest, alpha 1. The values are the bake's own float32 (a `.cube` rounds
 * them to six decimals; nothing is rounded here), and those past 0–1 are kept: the renderer clamps after the lookup.
 *
 * Lists that parse to the same operations share one file (a shot's ProcessList id changes nothing), a costly first
 * file shared by several lists (a camera's input transform) is evaluated once, and the grid is filled in slabs by a
 * few worker threads. A file already in `dir` is used as it is.
 */
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { join, relative } from 'node:path';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { compile, parseColorTransform } from 'promptcut/color';

/** Points a side: seekable.mjs BAKED_SIZE, what a graded copy's LUT has. */
export const MAC_GRADE_SIZE = 65;
/** Bump when the file's layout or the way it is evaluated changes: files made before are not used. */
const VERSION = 1;
const TRANSFORM = /\.(ctf|clf)$/i;
/** Planes of blue a task fills: small enough that a cancel is quick and every worker has work. */
const SLAB = 5;
const MARK = 'promptcut-mac-grade';

/** A list this helper does not make a grid for: the caller grades that clip the old way. `code`: 'unsupported'. */
export class UnsupportedGrade extends Error {
  /** @param {string} message @param {unknown} [cause] */
  constructor(message, cause) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'UnsupportedGrade';
    this.code = 'unsupported';
  }
}

/** @typedef {{ path: string, text: string }[]} Inputs files to evaluate, in order */
/** @typedef {{ id: number, kind: 'grid' | 'lut', key: string, inputs: Inputs, size: number, from: number, to: number, grid?: SharedArrayBuffer, out?: SharedArrayBuffer }} Task */

/** @type {Map<string, (r: number, g: number, b: number, out: Float64Array) => void>} */
const compiled = new Map();
/** @param {string} key @param {Inputs} inputs */
function functionOf(key, inputs) {
  let run = compiled.get(key);
  if (!run) {
    run = compile(inputs.flatMap((input) => parseColorTransform(input.text, input.path)));
    if (compiled.size >= 8) compiled.delete(/** @type {string} */ (compiled.keys().next().value));
    compiled.set(key, run);
  }
  return run;
}

/**
 * One task: planes `from`–`to` of blue. 'grid': `inputs` at the grid's own points, into `grid` (Float64 RGB).
 * 'lut': `inputs` at `grid`'s values (or the grid's own points without one), into `out` (float32 RGBA). False when a
 * value is not a finite number.
 * @param {Task} task
 */
function fill({ kind, key, inputs, size, from, to, grid, out }) {
  const run = functionOf(key, inputs);
  const last = size - 1, v = new Float64Array(3);
  const source = grid ? new Float64Array(grid) : null;
  if (kind === 'grid') {
    const target = /** @type {Float64Array} */ (source);
    let k = from * size * size * 3;
    for (let b = from; b < to; b++) for (let g = 0; g < size; g++) for (let r = 0; r < size; r++, k += 3) {
      run(r / last, g / last, b / last, v);
      target[k] = v[0]; target[k + 1] = v[1]; target[k + 2] = v[2];
    }
    return true;
  }
  const target = new Float32Array(/** @type {SharedArrayBuffer} */ (out));
  let k = from * size * size * 3, j = from * size * size * 4, fine = true;
  for (let b = from; b < to; b++) for (let g = 0; g < size; g++) for (let r = 0; r < size; r++, k += 3, j += 4) {
    if (source) run(source[k], source[k + 1], source[k + 2], v);
    else run(r / last, g / last, b / last, v);
    target[j] = v[0]; target[j + 1] = v[1]; target[j + 2] = v[2]; target[j + 3] = 1;
    if (!(Number.isFinite(target[j]) && Number.isFinite(target[j + 1]) && Number.isFinite(target[j + 2]))) fine = false;
  }
  return fine;
}

if (!isMainThread && workerData === MARK && parentPort) {
  const port = parentPort;
  port.on('message', (/** @type {Task} */ task) => {
    try { port.postMessage({ id: task.id, fine: fill(task) }); }
    catch (error) { port.postMessage({ id: task.id, error: error instanceof Error ? error.message : String(error) }); }
  });
}

/** How many threads fill the grids: a few, leaving the encoder and the app their cores. @param {number} tasks */
const threads = (tasks) => Math.max(1, Math.min(tasks, 6, availableParallelism() - 2));

/**
 * Run `tasks` in order on a few workers (here, a slab at a time, where a worker can't be started). `before(task)` as
 * each is handed out, `after(task, fine)` as each comes back; either may throw, which ends the run.
 * @param {Task[]} tasks @param {AbortSignal | undefined} signal
 * @param {(task: Task) => void} before @param {(task: Task, fine: boolean) => void} after
 */
async function runTasks(tasks, signal, before, after) {
  if (!tasks.length) return;
  /** @type {Worker[]} */
  const workers = [];
  try {
    for (let i = threads(tasks.length); i > 0; i--) workers.push(new Worker(new URL(import.meta.url), { workerData: MARK }));
  } catch {
    for (const worker of workers.splice(0)) void worker.terminate();
  }
  if (!workers.length) {
    for (const task of tasks) {
      signal?.throwIfAborted();
      before(task);
      after(task, fill(task));
      await new Promise((resolve) => setImmediate(resolve));
    }
    return;
  }
  const aborted = () => signal?.reason ?? new DOMException('This operation was aborted', 'AbortError');
  let stop = () => {};
  try {
    await new Promise((resolve, reject) => {
      let next = 0, left = tasks.length;
      /** @type {Map<number, Task>} */
      const out = new Map();
      stop = () => reject(aborted());
      signal?.addEventListener('abort', stop, { once: true });
      const give = (/** @type {Worker} */ worker) => {
        if (next >= tasks.length) return;
        const task = tasks[next++];
        try { before(task); } catch (error) { return reject(error); }
        out.set(task.id, task);
        worker.postMessage(task);
      };
      for (const worker of workers) {
        worker.on('error', reject);
        worker.on('exit', () => reject(new Error('Color worker stopped.')));
        worker.on('message', (/** @type {{ id: number, fine?: boolean, error?: string }} */ said) => {
          const task = /** @type {Task} */ (out.get(said.id));
          out.delete(said.id);
          if (said.error !== undefined) return reject(new UnsupportedGrade(said.error));
          try { after(task, said.fine !== false); } catch (error) { return reject(error); }
          if (--left === 0) resolve(undefined);
          else give(worker);
        });
        give(worker);
      }
    });
  } finally {
    signal?.removeEventListener('abort', stop);
    await Promise.all(workers.map((worker) => { worker.removeAllListeners(); return worker.terminate(); }));
  }
}

/** A file's operations as a name of what they do, whatever the file is called. @param {string} path @param {string} text */
function opsKey(path, text) {
  const ops = parseColorTransform(text, path);
  const canonical = JSON.stringify(ops, (_, value) => {
    if (ArrayBuffer.isView(value)) return [value.constructor.name, Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('base64')];
    if (typeof value === 'number' && !Number.isFinite(value)) return String(value);
    return Object.is(value, -0) ? '-0' : value;
  });
  return { count: ops.length, key: createHash('sha256').update(canonical).digest('hex') };
}

/**
 * Each list of `chains` baked for the renderer, in `dir`.
 * @param {{ root: string, chains: string[][], dir: string, signal?: AbortSignal }} options `root`: the project's
 *   folder (files are named from it in errors); `chains`: each clip's LUT files in order, absolute; `dir`: an
 *   existing folder the grids are written in (and found in, made before)
 * @returns {Promise<({ file: string, size: number } | null)[]>} in `chains`' order: the grid's file (absolute) and its
 *   points a side; null for a list that changes nothing (empty). Lists that do the same share a file. Throws
 *   UnsupportedGrade for a list that can't be baked here, the signal's reason when cancelled.
 */
export async function macGrades({ root, chains, dir, signal }) {
  signal?.throwIfAborted();
  const size = MAC_GRADE_SIZE, bytes = size ** 3 * 16;
  /** @type {Map<string, { key: string, count: number, text: string }>} each file read once */
  const files = new Map();
  const fileOf = (/** @type {string} */ path) => {
    let facts = files.get(path);
    if (!facts) {
      const name = relative(root, path) || path;
      let text;
      try { text = readFileSync(path, 'utf8'); } catch (error) { throw new UnsupportedGrade(`${name}: can't be read`, error); }
      if (/^#[ \t]*promptcut-mix\b/.test(text)) throw new UnsupportedGrade(`${name}: a look that grades a person and the background apart`);
      try { facts = { ...opsKey(path, text), text }; } catch (error) { throw new UnsupportedGrade(`${name}: ${error instanceof Error ? error.message : error}`, error); }
      files.set(path, facts);
    }
    return facts;
  };
  /** @typedef {{ file: string, paths: string[], keys: string[], shared: boolean, out?: SharedArrayBuffer, left: number, fine: boolean, part?: string }} Job */
  /** @type {Map<string, Job>} the grids to make, by their file */
  const jobs = new Map();
  const result = chains.map((paths) => {
    if (!paths.length) return null;
    /* as a graded copy: a list without a transform file is ffmpeg's own LUTs one after another, not one baked grid */
    if (!paths.some((path) => TRANSFORM.test(path))) throw new UnsupportedGrade(`${paths.map((path) => relative(root, path) || path).join(', ')}: no color transform file (.ctf, .clf)`);
    const facts = paths.map(fileOf);
    if (!facts.some((f) => f.count)) return null;
    const name = createHash('sha256').update([MARK, VERSION, size, ...facts.map((f) => f.key)].join('\0')).digest('hex').slice(0, 24);
    const file = join(dir, `mac-grade-${name}.rgba32f`);
    let made = false;
    try { made = statSync(file).size === bytes; } catch { /* not made yet */ }
    if (!made && !jobs.has(file)) jobs.set(file, { file, paths, keys: facts.map((f) => f.key), shared: false, left: 0, fine: true });
    return { file, size };
  });
  if (!jobs.size) return result;

  /* a first file several lists share is evaluated once, kept in Float64 as the bake keeps it between files */
  /** @type {Map<string, { path: string, grid: SharedArrayBuffer | undefined, jobs: Job[] }>} */
  const firsts = new Map();
  for (const job of jobs.values()) {
    if (job.paths.length < 2) continue;
    const first = firsts.get(job.keys[0]) ?? { path: job.paths[0], grid: undefined, jobs: [] };
    first.jobs.push(job);
    firsts.set(job.keys[0], first);
  }
  const inputsOf = (/** @type {string[]} */ paths) => paths.map((path) => ({ path, text: /** @type {{ text: string }} */ (files.get(path)).text }));
  let id = 0;
  /** @type {Task[]} */
  const grids = [];
  for (const [key, first] of firsts) {
    if (first.jobs.length < 2) continue;
    first.grid = new SharedArrayBuffer(size ** 3 * 24);
    for (const job of first.jobs) job.shared = true;
    for (let from = 0; from < size; from += SLAB) grids.push({ id: id++, kind: 'grid', key, inputs: inputsOf([first.path]), size, from, to: Math.min(size, from + SLAB), grid: first.grid });
  }
  /** @type {Map<Task, Job>} */
  const owner = new Map();
  for (const job of jobs.values()) {
    const paths = job.shared ? job.paths.slice(1) : job.paths, keys = job.shared ? job.keys.slice(1) : job.keys;
    const grid = job.shared ? firsts.get(job.keys[0])?.grid : undefined;
    for (let from = 0; from < size; from += SLAB) {
      owner.set({ id: id++, kind: 'lut', key: keys.join('\0'), inputs: inputsOf(paths), size, from, to: Math.min(size, from + SLAB), grid }, job);
      job.left++;
    }
  }
  /** @type {Set<string>} */
  const parts = new Set();
  /** @type {Promise<void>[]} */
  const writing = [];
  try {
    await runTasks(grids, signal, () => {}, () => {});
    await runTasks([...owner.keys()], signal, (task) => {
      const job = /** @type {Job} */ (owner.get(task));
      /* a grid's memory only while it is being filled */
      task.out = job.out ??= new SharedArrayBuffer(bytes);
    }, (task, fine) => {
      const job = /** @type {Job} */ (owner.get(task));
      if (!fine) job.fine = false;
      if (--job.left) return;
      if (!job.fine) throw new UnsupportedGrade(`${job.paths.map((path) => relative(root, path) || path).join(', ')}: gives values that are not numbers`);
      const part = `${job.file}.part-${process.pid}-${randomBytes(4).toString('hex')}`;
      parts.add(part);
      const body = new Uint8Array(/** @type {SharedArrayBuffer} */ (job.out));
      job.out = undefined;
      const write = writeFile(part, body, { signal }).then(() => { renameSync(part, job.file); parts.delete(part); });
      // An abort can reject a write while runTasks is still stopping workers.
      // Observe it immediately and keep the original promise for Promise.all below.
      void write.catch(() => {});
      writing.push(write);
    });
    await Promise.all(writing);
    signal?.throwIfAborted();
  } catch (error) {
    await Promise.allSettled(writing);
    for (const part of parts) rmSync(part, { force: true });
    throw error;
  }
  return result;
}
