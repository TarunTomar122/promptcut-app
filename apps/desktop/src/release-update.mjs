/**
 * Updates from Promptcut's own release server (apps/release-worker), for an app that is not Apple-signed yet, so
 * Squirrel.Mac cannot install it. Nothing downloads until the person clicks Update (updates.mjs):
 *
 *   check     POST <updatesUrl>/latest { key, instance, token, arch } → { version, notes, url, sha512, size } over HTTPS:
 *             the server's latest.json, `url` good for minutes
 *   download  the .zip, by the app itself (so macOS never quarantines it), its SHA-512 and size checked against what
 *             the server said; its entries checked (no absolute paths, no `..`), unpacked with ditto, no link in it
 *             pointing out of the app, and the app inside must be this app (bundle id) at that version
 *   install   swapApp: the new app beside the old one, a rename each way, the old one to the Trash only then
 *
 * A feed with electron-updater's events (checking-for-update, update-available, update-not-available,
 * download-progress, update-downloaded), so update-controller.mjs drives it as it drives electron-updater. Reads no
 * Electron module, so `node --test` can use it.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { constants, createWriteStream } from 'node:fs';
import { access, mkdir, readdir, readlink, rename, rm } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { isNewer } from './update-controller.mjs';

const run = promisify(execFile);
const badFile = (what) => Object.assign(new Error(what), { code: 'ERR_BAD_FILE' });
/** HTTPS, or this computer (the tests' server) */
const secure = (url) => /^https:\/\//.test(url) || /^http:\/\/127\.0\.0\.1[:/]/.test(url);

/** A plist value of the app's Info.plist, read with macOS's plutil. */
async function plistValue(app, key) {
  const { stdout } = await run('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', join(app, 'Contents', 'Info.plist')]);
  return stdout.trim();
}

/** Whether the app at `bundle` can be replaced where it is: not run from the disk image, nor moved aside by macOS (App Translocation). */
export async function replaceable(bundle) {
  if (bundle.startsWith('/Volumes/') || bundle.includes('/AppTranslocation/')) return false;
  return access(dirname(bundle), constants.W_OK).then(() => true, () => false);
}

/**
 * @param {{ url: string, credentials: () => { key: string, instance: string, token?: string | null } | null, version: string,
 *           bundleId: string, dir: string, arch?: string, fetch?: typeof fetch }} options
 * `dir`: where downloads and the unpacked app go (the app's data folder), emptied before each download.
 */
export function createReleaseFeed({ url, credentials, version, bundleId, dir, arch = process.arch, fetch: get = fetch }) {
  const feed = new EventEmitter();
  const base = url.replace(/\/+$/, '');
  /** the release the last check found, and the app unpacked from it */
  let release = null;
  let staged = null;
  const offline = (error) => Object.assign(new Error('offline'), { code: error?.cause?.code ?? 'ENOTFOUND' });

  async function latest() {
    const sent = credentials();
    if (!sent) throw Object.assign(new Error('no license'), { statusCode: 403 });
    if (!secure(base)) throw new Error('the update server is not HTTPS');
    const res = await get(`${base}/latest`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...sent, arch }), signal: AbortSignal.timeout(20_000),
    }).catch((error) => { throw offline(error); });
    const body = await res.json().catch(() => null);
    /* the server paused itself to stay in its free allowance (apps/release-worker): the app is fine, updates wait */
    if (res.status === 503 && body?.paused === true) throw Object.assign(new Error('updates paused'), { code: 'ERR_UPDATES_PAUSED' });
    if (!res.ok) throw Object.assign(new Error(`update server ${res.status}`), { statusCode: res.status });
    if (!/^\d+\.\d+\.\d+$/.test(body?.version ?? '') || typeof body.url !== 'string' || !secure(body.url) || typeof body.sha512 !== 'string'
      || !(Number.isInteger(body.size) && body.size > 0)) throw new Error('not a release');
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

  /** The release, downloaded and unpacked (`update-downloaded` once it is ready); throws when anything is not right, and keeps nothing. */
  feed.downloadUpdate = async () => {
    /* asked again for a fresh link: the one the check got may have expired since */
    const want = await latest();
    if (!isNewer(want.version, version)) throw new Error('nothing newer');
    release = want;
    staged = null;
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true });
    try {
      staged = await download(want);
    } catch (error) {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
    feed.emit('update-downloaded', { version: want.version });
  };

  async function download(want) {
    const zip = join(dir, `update-${want.version}.zip`);
    const res = await get(want.url, { signal: AbortSignal.timeout(30 * 60_000) }).catch((error) => { throw offline(error); });
    if (!res.ok || !res.body) throw Object.assign(new Error(`download ${res.status}`), { statusCode: res.status });
    const total = want.size;
    const hash = createHash('sha512');
    let got = 0;
    let shown = -1;
    await pipeline(Readable.fromWeb(res.body), async function* (chunks) {
      for await (const chunk of chunks) {
        hash.update(chunk);
        got += chunk.length;
        const percent = total ? Math.min(100, Math.floor((got / total) * 100)) : 0;
        if (percent !== shown) { shown = percent; feed.emit('download-progress', { percent }); }
        yield chunk;
      }
    }, createWriteStream(zip)).catch((error) => { throw error?.code ? error : offline(error); });
    /* the SHA-512 (base64, as electron-builder's feeds have it) latest.json gives */
    if (hash.digest('base64') !== want.sha512 || got !== want.size) throw badFile('the download is not the release (SHA-512 or size)');

    const { stdout } = await run('/usr/bin/zipinfo', ['-1', zip], { maxBuffer: 64 * 1024 * 1024 });
    if (stdout.split('\n').some((name) => name.startsWith('/') || name.split('/').includes('..'))) throw badFile('the release has a path out of its folder');
    const into = join(dir, 'app');
    await mkdir(into);
    await run('/usr/bin/ditto', ['-x', '-k', zip, into]);
    await rm(zip, { force: true });
    const apps = (await readdir(into)).filter((name) => name.endsWith('.app'));
    if (apps.length !== 1) throw badFile('the release has no app in it');
    const app = join(into, apps[0]);
    for (const entry of await readdir(into, { recursive: true, withFileTypes: true })) {
      if (!entry.isSymbolicLink()) continue;
      const link = join(entry.parentPath, entry.name);
      const target = await readlink(link);
      const to = resolve(dirname(link), target);
      if (isAbsolute(target) || !to.startsWith(app + sep)) throw badFile('the release has a link out of the app');
    }
    const [id, appVersion] = await Promise.all([plistValue(app, 'CFBundleIdentifier'), plistValue(app, 'CFBundleShortVersionString')]).catch(() => []);
    if (id !== bundleId || appVersion !== want.version) throw badFile('the release is not this app at its version');
    return app;
  }

  /** the unpacked app, once downloaded; `unstage` forgets it (a swap that failed took it), so Update downloads again */
  feed.staged = () => staged;
  feed.unstage = () => { staged = null; };
  feed.notes = () => (typeof release?.notes === 'string' ? release.notes : '');
  return feed;
}

/**
 * Put the app at `next` where the app at `current` is. The new one is first moved beside it (copied when it is on
 * another volume), so what follows are two renames on one volume: the current one to `.<name>.old`, the new one into
 * its place. Should the second fail, the old one is renamed back: on any failure the app is as it was. Only then does
 * the old one go to the Trash (`trash`, Electron's shell.trashItem), or is deleted when the Trash cannot take it.
 * @param {{ current: string, next: string, trash: (path: string) => Promise<void>, move?: typeof rename }} options
 * `move`: fs's rename (a test's, to make one fail).
 */
export async function swapApp({ current, next, trash, move = rename }) {
  const incoming = join(dirname(current), `.${basename(current)}.new`);
  const old = join(dirname(current), `.${basename(current)}.old`);
  await rm(incoming, { recursive: true, force: true });
  await rm(old, { recursive: true, force: true });
  try {
    await move(next, incoming).catch(async (error) => {
      if (error?.code !== 'EXDEV') throw error;
      /* ditto keeps the app's permissions, links and signatures */
      await run('/usr/bin/ditto', [next, incoming]);
    });
    await move(current, old);
  } catch (error) {
    await rm(incoming, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
  try {
    await move(incoming, current);
  } catch (error) {
    await move(old, current);
    await rm(incoming, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
  await trash(old).catch(() => rm(old, { recursive: true, force: true })).catch(() => {});
}
