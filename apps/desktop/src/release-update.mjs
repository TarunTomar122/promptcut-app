/**
 * Updates from Promptcut's own release server (apps/release-worker), for an app that is not Apple-signed yet, so
 * Squirrel.Mac cannot install it. Nothing downloads until the person clicks Update (licensed-updates.mjs):
 *
 *   check     POST <updatesUrl>/latest { key, instance, arch } → { version, notes, url, sha512, size }, `url` good for minutes
 *   download  the .zip, by the app itself (so macOS never quarantines it), its SHA-512 and size checked; unpacked with
 *             ditto, and the app inside must be this app (bundle id) at that version
 *   install   this app's bundle set aside, the new one moved into its place, the old one to the Trash (swapApp)
 *
 * A feed with electron-updater's events (checking-for-update, update-available, update-not-available,
 * download-progress, update-downloaded), so update-controller.mjs drives it as it drives electron-updater. Reads no
 * Electron module, so `node --test` can use it.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { createWriteStream } from 'node:fs';
import { mkdir, readdir, rename, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { isNewer } from './update-controller.mjs';

const run = promisify(execFile);
const badFile = (what) => Object.assign(new Error(what), { code: 'ERR_BAD_FILE' });

/** A plist value of the app's Info.plist, read with macOS's plutil. */
async function plistValue(app, key) {
  const { stdout } = await run('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', join(app, 'Contents', 'Info.plist')]);
  return stdout.trim();
}

/**
 * @param {{ url: string, credentials: () => { key: string, instance: string } | null, version: string, bundleId: string,
 *           dir: string, arch?: string, fetch?: typeof fetch }} options
 * `dir`: where downloads and the unpacked app go (the app's data folder), emptied before each download.
 */
export function createReleaseFeed({ url, credentials, version, bundleId, dir, arch = process.arch, fetch: get = fetch }) {
  const feed = new EventEmitter();
  const base = url.replace(/\/+$/, '');
  /** the release the last check found, and the app unpacked from it */
  let release = null;
  let staged = null;

  async function latest() {
    const sent = credentials();
    if (!sent) throw Object.assign(new Error('no license'), { statusCode: 403 });
    let res;
    try {
      res = await get(`${base}/latest`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...sent, arch }), signal: AbortSignal.timeout(20_000),
      });
    } catch (error) {
      throw Object.assign(new Error('offline'), { code: error?.cause?.code ?? 'ENOTFOUND' });
    }
    const body = await res.json().catch(() => null);
    /* the server paused itself to stay in its free allowance (apps/release-worker): the app is fine, updates wait */
    if (res.status === 503 && body?.paused === true) throw Object.assign(new Error('updates paused'), { code: 'ERR_UPDATES_PAUSED' });
    if (!res.ok) throw Object.assign(new Error(`update server ${res.status}`), { statusCode: res.status });
    if (!/^\d+\.\d+\.\d+$/.test(body?.version ?? '') || typeof body.url !== 'string' || typeof body.sha512 !== 'string') throw new Error('not a release');
    return body;
  }

  feed.checkForUpdates = async () => {
    feed.emit('checking-for-update');
    const found = await latest();
    if (isNewer(found.version, version)) {
      release = found;
      feed.emit('update-available', { version: found.version });
    } else {
      feed.emit('update-not-available', { version: found.version });
    }
    return {};
  };

  /** The release, downloaded and unpacked (`update-downloaded` once it is ready); throws when anything is not right. */
  feed.downloadUpdate = async () => {
    /* asked again for a fresh link: the one the check got may have expired since */
    const want = await latest();
    if (!isNewer(want.version, version)) throw new Error('nothing newer');
    release = want;
    staged = null;
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true });
    const zip = join(dir, `update-${want.version}.zip`);

    const res = await get(want.url, { signal: AbortSignal.timeout(30 * 60_000) }).catch((error) => {
      throw Object.assign(new Error('offline'), { code: error?.cause?.code ?? 'ENOTFOUND' });
    });
    if (!res.ok || !res.body) throw Object.assign(new Error(`download ${res.status}`), { statusCode: res.status });
    const total = Number(want.size) || Number(res.headers.get('content-length')) || 0;
    const hash = createHash('sha512');
    const out = createWriteStream(zip);
    let got = 0;
    let shown = -1;
    try {
      for await (const chunk of res.body) {
        hash.update(chunk);
        got += chunk.length;
        if (!out.write(chunk)) await new Promise((resolve) => out.once('drain', resolve));
        const percent = total ? Math.min(100, Math.floor((got / total) * 100)) : 0;
        if (percent !== shown) { shown = percent; feed.emit('download-progress', { percent }); }
      }
    } finally {
      await new Promise((resolve) => out.end(resolve));
    }
    const digest = hash.digest();
    /* electron-builder's feeds give SHA-512 in base64; hex is taken too */
    if (![digest.toString('base64'), digest.toString('hex')].includes(want.sha512) || (want.size && got !== Number(want.size))) {
      await rm(dir, { recursive: true, force: true });
      throw badFile('the download is not the release (SHA-512 or size)');
    }

    const into = join(dir, 'app');
    await mkdir(into);
    await run('/usr/bin/ditto', ['-x', '-k', zip, into]);
    await rm(zip, { force: true });
    const apps = (await readdir(into)).filter((name) => name.endsWith('.app'));
    if (apps.length !== 1) throw badFile('the release has no app in it');
    const app = join(into, apps[0]);
    const [id, appVersion] = await Promise.all([plistValue(app, 'CFBundleIdentifier'), plistValue(app, 'CFBundleShortVersionString')]).catch(() => []);
    if (id !== bundleId || appVersion !== want.version) {
      await rm(dir, { recursive: true, force: true });
      throw badFile('the release is not this app at its version');
    }
    staged = app;
    feed.emit('update-downloaded', { version: want.version });
  };

  /** the unpacked app, once downloaded */
  feed.staged = () => staged;
  feed.notes = () => (typeof release?.notes === 'string' ? release.notes : '');
  return feed;
}

/** Move `from` to `to`, across volumes too (ditto keeps the app's permissions, links and signatures). */
async function move(from, to) {
  try {
    await rename(from, to);
  } catch (error) {
    if (error?.code !== 'EXDEV') throw error;
    await run('/usr/bin/ditto', [from, to]);
    await rm(from, { recursive: true, force: true });
  }
}

/**
 * Put the app at `next` where the app at `current` is. The current one is set aside first (a hidden folder beside it,
 * same volume, so it is a rename), and put back if the new one cannot go in: on any failure the app is as it was. Then
 * the old one goes to the Trash (`trash`, Electron's shell.trashItem), or is deleted when the Trash cannot take it.
 * @param {{ current: string, next: string, trash: (path: string) => Promise<void> }} options
 */
export async function swapApp({ current, next, trash }) {
  const aside = join(dirname(current), `.${basename(current, '.app')}-previous`);
  await rm(aside, { recursive: true, force: true });
  await mkdir(aside);
  const old = join(aside, basename(current));
  try {
    await rename(current, old);
  } catch (error) {
    await rm(aside, { recursive: true, force: true });
    throw error;
  }
  try {
    await move(next, current);
  } catch (error) {
    await rm(current, { recursive: true, force: true }).catch(() => {});
    await rename(old, current);
    await rm(aside, { recursive: true, force: true });
    throw error;
  }
  await trash(old).catch(() => {});
  await rm(aside, { recursive: true, force: true }).catch(() => {});
}
