import { spawn } from 'node:child_process';
import { access, lstat, mkdtemp, open, readdir, rm } from 'node:fs/promises';
import { basename, join, relative } from 'node:path';
import { HttpError, PROMPTCUT_BIN } from 'promptcut/plugin-server';
import { nodeProgram } from 'promptcut/node-program';
import { footageIndex } from './footage-index.mjs';
import { processStart } from './recording-lock.mjs';
import { readCache, recordingCache, saveCache } from './recordings.mjs';

const JOB = /^index-job-[A-Za-z0-9]{6}$/;
const active = (status) => status === 'starting' || status === 'indexing' || status === 'stopping';
const stateFile = (dir) => join(dir, 'state.json');
const stopFile = (dir) => join(dir, 'stop');
const workerFile = (dir) => join(dir, 'worker.json');
const stopped = (dir) => access(stopFile(dir)).then(() => true, (error) => {
  if (error.code !== 'ENOENT') throw error;
  return false;
});

async function readJob(root, dir) {
  let state = await readCache(stateFile(dir));
  if (!state) return null;
  let status = state.status;
  if (active(status)) {
    if (!state.pid) Object.assign(state, await readCache(workerFile(dir)));
    const gone = state.pid ? (!state.processStart || await processStart(state.pid) !== state.processStart) : Date.now() - state.created > 60_000;
    if (gone) {
      const latest = await readCache(stateFile(dir));
      if (latest && !active(latest.status)) { state = latest; status = latest.status; }
      else status = 'interrupted';
    } else if (await stopped(dir)) status = 'stopping';
    else if (state.pid) status = 'indexing';
  }
  const { processStart: _start, ...publicState } = state;
  return { ...publicState, status, progress: relative(root, join(dir, 'progress.log')) };
}

export async function footageJobs(root, { stop, job }) {
  const cache = await recordingCache(root);
  if (job && !JOB.test(job)) throw new HttpError(400, 'Use an index job ID returned by --background.');
  const names = job ? [job] : (await readdir(cache)).filter((name) => JOB.test(name));
  const jobs = [];
  for (const id of names) {
    const dir = join(cache, id);
    if (!(await lstat(dir).catch(() => null))?.isDirectory()) continue;
    const state = await readJob(root, dir);
    if (!state) continue;
    if (stop && active(state.status)) {
      // A stop request belongs to the job directory, so a recycled PID can never be signalled.
      await saveCache(stopFile(dir), { requestedAt: Date.now() });
      jobs.push(await readJob(root, dir));
    } else jobs.push(state);
  }
  if (job && !jobs.length) throw new HttpError(400, 'That footage index job was not found in this project.');
  return { jobs: jobs.sort((a, b) => b.created - a.created) };
}

export async function startFootageJob(root, input) {
  const dir = await mkdtemp(join(await recordingCache(root), 'index-job-'));
  const id = basename(dir);
  const log = join(dir, 'progress.log');
  const state = { id, source: input.source ?? null, status: 'starting', pid: null, files: [], undescribed: 0, created: Date.now() };
  try {
    const file = await open(log, 'wx', 0o600);
    try {
      await saveCache(stateFile(dir), state);
      const node = nodeProgram();
      const child = spawn(node.command, [node.file(PROMPTCUT_BIN), 'footage', 'index', '--json', JSON.stringify(input)], {
        cwd: root, env: { ...node.env, PROMPTCUT_PLUGIN: 'autocut', PROMPTCUT_FOOTAGE_JOB: id },
        detached: true, stdio: ['ignore', file.fd, file.fd],
      });
      await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
      child.unref();
      // The worker writes its own PID on startup. This handoff covers the brief interval before it loads.
      await processStart(child.pid).then((start) => saveCache(workerFile(dir), { pid: child.pid, processStart: start })).catch(() => {});
      return { ...state, status: 'indexing', pid: child.pid, progress: relative(root, log) };
    } finally { await file.close(); }
  } catch (error) {
    await rm(dir, { force: true, recursive: true });
    throw error;
  }
}

export async function runFootageJob(root, id, input, options) {
  if (!JOB.test(id)) throw new Error('Invalid footage index job ID.');
  const dir = join(await recordingCache(root), id);
  if (!(await lstat(dir)).isDirectory()) throw new Error('Invalid footage index job directory.');
  const state = await readCache(stateFile(dir));
  if (state?.id !== id || state.status !== 'starting') throw new Error('This footage index job has already started.');
  Object.assign(state, { status: 'indexing', pid: process.pid, processStart: await processStart(process.pid) });
  await saveCache(stateFile(dir), state);
  const controller = new AbortController();
  const cancelIfRequested = async () => {
    try {
      if (await stopped(dir)) controller.abort(new Error('Footage indexing stopped.'));
    } catch (error) { controller.abort(error); }
  };
  const timer = setInterval(cancelIfRequested, 200);
  timer.unref();
  const cancel = () => controller.abort(new Error('Footage indexing stopped.'));
  process.once('SIGTERM', cancel);
  process.once('SIGINT', cancel);
  try {
    await cancelIfRequested();
    controller.signal.throwIfAborted();
    const result = await footageIndex(root, input, {
      ...options, signal: controller.signal,
      async onFile(file) {
        state.files.push(file);
        state.undescribed += file.undescribed;
        await saveCache(stateFile(dir), state);
      },
    });
    controller.signal.throwIfAborted();
    await saveCache(stateFile(dir), { ...state, ...result, status: 'complete', finished: Date.now() });
    return result;
  } catch (error) {
    const status = controller.signal.aborted ? 'stopped' : 'failed';
    await saveCache(stateFile(dir), { ...state, status, error: error.message, finished: Date.now() });
    if (status === 'stopped') return { id, status };
    throw error;
  } finally {
    clearInterval(timer);
    process.removeListener('SIGTERM', cancel);
    process.removeListener('SIGINT', cancel);
  }
}
