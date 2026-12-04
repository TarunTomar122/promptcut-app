// @ts-check
/**
 * yt-dlp, the downloader that fetches a video a person links to (a reel, a YouTube video): Promptcut's own copy in the
 * shared home's `tools/` (the official build for this system from yt-dlp's GitHub releases, downloaded once, on first
 * need or from setup), else one the person installed (Homebrew, their PATH). Sites change often, so Promptcut's copy
 * updates itself every few days, and at once when a download fails (`freshYtDlp`).
 */
import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, chmod, mkdir, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { promisify } from 'node:util';
import { sharedHome } from './locations.mjs';

const run = promisify(execFile);
const RELEASES = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download';
/** Promptcut's copy is updated when it is older than this. */
const UPDATE_AFTER_MS = 3 * 24 * 3600 * 1000;

/** The build of yt-dlp for this system, as its releases name it. */
export const buildName = (platform = process.platform) => (platform === 'darwin' ? 'yt-dlp_macos' : platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp_linux');
/** Where Promptcut keeps its own copy. */
export const ownYtDlp = () => join(sharedHome(), 'tools', process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');

const runs = async (/** @type {string} */ file) => access(file, constants.X_OK).then(() => true, () => false);

/** yt-dlp where it can be run: PROMPTCUT_YT_DLP, Promptcut's own copy, else the person's; null when there is none. */
export async function findYtDlp() {
  if (process.env.PROMPTCUT_YT_DLP) return process.env.PROMPTCUT_YT_DLP;
  if (await runs(ownYtDlp())) return ownYtDlp();
  const dirs = [...(process.env.PATH ?? '').split(delimiter), '/opt/homebrew/bin', '/usr/local/bin', join(homedir(), '.local/bin'), '/usr/bin'];
  for (const dir of dirs) if (dir && await runs(join(dir, 'yt-dlp'))) return join(dir, 'yt-dlp');
  return null;
}

/** @type {{ received: number, bytes: number, done: Promise<string> } | null} */
let installing = null;
/** @type {string | undefined} */
let lastError;

/** The state for setup: whether yt-dlp is there, whose, and a download in progress. */
export async function ytDlpState() {
  const file = await findYtDlp();
  return { ready: Boolean(file), own: file === ownYtDlp(), ...(installing ? { received: installing.received, bytes: installing.bytes } : {}), ...(lastError && !file ? { error: lastError } : {}) };
}

/** Promptcut's own copy downloaded (once at a time): its path. */
export function installYtDlp({ fetch = globalThis.fetch } = {}) {
  if (installing) return installing.done;
  const job = { received: 0, bytes: 0, done: Promise.resolve('') };
  job.done = (async () => {
    const file = ownYtDlp();
    const part = `${file}.part`;
    try {
      await mkdir(join(sharedHome(), 'tools'), { recursive: true });
      const response = await fetch(`${RELEASES}/${buildName()}`, { redirect: 'follow' });
      if (!response.ok || !response.body) throw new Error(`GitHub answered ${response.status}.`);
      job.bytes = Number(response.headers.get('content-length')) || 0;
      const chunks = [];
      for await (const chunk of /** @type {AsyncIterable<Uint8Array>} */ (/** @type {unknown} */ (response.body))) { chunks.push(chunk); job.received += chunk.length; }
      await writeFile(part, Buffer.concat(chunks));
      await chmod(part, 0o755);
      await run(part, ['--version'], { timeout: 60_000 });
      await rename(part, file);
      lastError = undefined;
      return file;
    } catch (error) {
      await rm(part, { force: true });
      lastError = `Couldn't download the link downloader (${/** @type {Error} */ (error).message}).`;
      throw new Error(lastError);
    } finally {
      installing = null;
    }
  })();
  installing = job;
  return job.done;
}

/** yt-dlp to run now: found, else Promptcut's own downloaded; an old own copy is updated in the background. */
export async function ensureYtDlp() {
  const found = await findYtDlp();
  if (!found) return installYtDlp();
  if (found === ownYtDlp()) {
    const age = Date.now() - ((await stat(found).catch(() => null))?.mtimeMs ?? 0);
    if (age > UPDATE_AFTER_MS) void freshYtDlp().catch(() => {});
  }
  return found;
}

/** Promptcut's own copy brought up to date (`-U`); false when there is no own copy or it could not update. */
export async function freshYtDlp() {
  const file = ownYtDlp();
  if (!(await runs(file))) return false;
  try {
    await run(file, ['-U'], { timeout: 120_000 });
    const now = new Date();
    await utimes(file, now, now);
    return true;
  } catch { return false; }
}
