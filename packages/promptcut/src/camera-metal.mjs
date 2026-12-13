// @ts-check
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { kill } from './media-tools.mjs';

// The desktop archive is read by Electron and its unpacked copy by Node.
// Resolve both to the same signed runtime. Never search project folders or PATH.
const modulePath = fileURLToPath(import.meta.url);
const packaged = /^(.*\/Contents\/Resources)\/app\.asar(?:\.unpacked)?\//.exec(modulePath);
const helper = packaged ? packaged[1] + '/runtime/camera/camera-denoise'
  : fileURLToPath(new URL('../.dev/camera-denoise', import.meta.url));
const ff = ['-nostdin', '-v', 'error', '-y'];

/**
 * Split at the spatial filter. NUT keeps timestamps through both pipes, unlike
 * rawvideo or a guessed input frame rate. Resolve only after all three processes
 * close, even on cancellation, before the caller can reuse the part path.
 * @param {string[]} input @param {string} before @param {string} after
 * @param {string[]} coding @param {string} target @param {string} cwd
 * @param {AbortSignal} [signal] @param {(frames: number) => void} [onFrames]
 * @param {{lut: string, full: boolean, clean?: boolean}} [grade]
 */
export async function cameraMetal(input, before, after, coding, target, cwd, signal, onFrames, grade) {
  // An older denoise executable ignores arguments. A distinct path keeps
  // mixed installations from producing a successful but ungraded file.
  const tool = grade ? helper + '-lut' : helper;
  if (process.platform !== 'darwin' || !existsSync(tool) || signal?.aborted) return false;
  const reading = spawn('ffmpeg', [...ff, '-threads', '4', '-filter_threads', '4', ...input, '-map', '0:v:0',
    '-vf', before, '-c:v', 'rawvideo', '-fps_mode', 'passthrough', '-enc_time_base', 'demux', '-f', 'nut', '-'],
    { cwd, stdio: ['ignore', 'pipe', 'ignore'] });
  // Hand the pipe to the next process directly. A ten-second 1080p job
  // would otherwise relay nearly 2 GB through the Studio JS event loop.
  const filtering = spawn(tool, grade ? [grade.clean ? '--clean-grade' : grade.full ? '--grade-full' : '--grade-tv', grade.lut] : [], { cwd, stdio: [reading.stdout, 'pipe', 'ignore'] });
  const writing = spawn('ffmpeg', [...ff, '-progress', 'pipe:1', '-stats_period', '0.5', '-filter_threads', '5', '-copyts', '-i', '-', '-map', '0:v:0',
    '-fps_mode', 'passthrough', '-enc_time_base', 'demux', '-vf', after, ...coding, target],
    { cwd, stdio: [filtering.stdout, 'pipe', 'ignore'] });
  // Close our duplicates so a downstream failure also ends the upstream writer.
  reading.stdout.destroy();
  filtering.stdout.destroy();
  const stages = [reading, filtering, writing];
  const stop = () => stages.forEach(kill);
  // A wedged GPU must not hold the export forever. Refresh only on an
  // actual frame advance, then use the ordinary software retry on a stall.
  const idle = setTimeout(stop, 60_000).unref();
  let rest = '', written = 0;
  writing.stdout.on('data', (chunk) => {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop() ?? '';
    for (const line of lines) {
      const frames = Number(/^frame=(\d+)/.exec(line)?.[1]);
      if (frames > written) {
        idle.refresh();
        written = frames;
        onFrames?.(frames);
      }
    }
  });
  const tasks = stages.map(child => new Promise((resolve, reject) => {
    child.on('error', stop);
    child.once('close', code => code === 0 ? resolve(true) : reject(new Error('Camera stage failed')));
  }));
  signal?.addEventListener('abort', stop, { once: true });
  if (signal?.aborted) stop();
  try {
    await Promise.all(tasks);
    return true;
  } catch {
    stop();
    await Promise.allSettled(tasks);
    return false;
  } finally {
    clearTimeout(idle);
    signal?.removeEventListener('abort', stop);
  }
}

/**
 * AVFoundation and Metal share decoder and encoder surfaces on Apple silicon.
 * The caller checks the stream and timestamps before accepting the result.
 * @param {string} file @param {string} target @param {string} lut
 * @param {{full:boolean, bits:number, gop:number, range?:{from:number,to:number}}} spec
 * @param {AbortSignal} [signal] @param {(frames:number)=>void} [progress]
 */
export async function gradeDirect(file, target, lut, spec, signal, progress) {
  const tool = helper.replace(/camera-denoise$/, 'grade-direct');
  const { full, bits, gop, range } = spec;
  if (process.platform !== 'darwin' || process.arch !== 'arm64' || signal?.aborted || !existsSync(tool) ||
      (range && (!Number.isInteger(range.from) || !Number.isInteger(range.to) || range.from < 0 || range.to <= range.from))) return false;
  const proc = spawn(tool, [file, target, lut, full ? '1' : '0', String(Math.round(bits)), String(gop),
    String(range?.from ?? 0), String(range?.to ?? 0)], {stdio: ['ignore','pipe','ignore']});
  const stop = () => kill(proc);
  const idle = setTimeout(stop, 60_000).unref();
  let last = 0, rest = '';
  proc.stdout.on('data', chunk => {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop() ?? '';
    for (const line of lines) if (Number(line) > last) {
      idle.refresh();
      last = Number(line);
      progress?.(last);
    }
  });
  signal?.addEventListener('abort', stop, {once:true});
  try {
    if (signal?.aborted) stop();
    return await new Promise(resolve => {
      proc.once('error', () => resolve(false));
      proc.once('close', code => resolve(code === 0 && !signal?.aborted));
    });
  } finally {
    signal?.removeEventListener('abort', stop);
    clearTimeout(idle);
  }
}
