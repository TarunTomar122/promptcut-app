// @ts-check
/**
 * Promptcut's library (music packs and archive footage), downloaded once during setup into the person's Saved library:
 * the release's manifest names one archive per pack, with every file in it, its size and licence, and the archive's
 * checksum. A pack all of whose files are already there is not downloaded again; a file already there is never written
 * over (the person may have changed it). Each file keeps the `.source.json` beside it that says where it is from, its
 * licence and the credit to give.
 *
 *   GET  library-setup   { bytes, ready, received?, error?, packs: [{ name, kind, bytes, files, installed }] }
 *   POST library-setup   downloads the packs not there yet (answers at once, as GET)
 */
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { createWriteStream, existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { HttpError, json } from './http.mjs';
import { libraryRoot } from './saved.mjs';

const run = promisify(execFile);
export const LIBRARY_RELEASE = process.env.PROMPTCUT_LIBRARY_RELEASE || 'https://github.com/TarunTomar122/promptcut-library/releases/download/library-v1';

/** @typedef {{ asset: string, kind: string, bytes: number, sha256: string, files: { path: string, bytes: number, license?: string }[] }} Pack */

/** @type {{ packs: Pack[] } | null} */
let manifest = null;
/** @type {{ received: number } | null} */
let job = null;
/** @type {string | undefined} */
let failure;

export async function readManifest() {
  if (manifest) return manifest;
  const response = await fetch(`${LIBRARY_RELEASE}/manifest.json`, { redirect: 'follow' });
  if (!response.ok) throw new Error(`The library's list answered ${response.status}.`);
  const got = /** @type {{ packs?: Pack[] }} */ (await response.json());
  if (!Array.isArray(got.packs)) throw new Error('The library list is not readable.');
  manifest = { packs: got.packs };
  return manifest;
}

/** Whether every file of `pack` is already in Saved (`root`). */
export const installed = (/** @type {Pack} */ pack, /** @type {string} */ root) => pack.files.every((f) => existsSync(join(root, f.path)));

/** A pack's name as the person reads it: "Cinematic", "Archive footage". */
export const packName = (/** @type {Pack} */ pack) => pack.kind === 'footage' ? 'Archive footage' : (pack.files[0]?.path.split('/')[1] ?? pack.asset);

/** One pack fetched, checked against its checksum and unpacked into `root`, keeping files already there. */
async function fetchPack(/** @type {Pack} */ pack, /** @type {string} */ root, /** @type {(n: number) => void} */ add) {
  const dir = await mkdtemp(join(tmpdir(), 'promptcut-library-'));
  try {
    const file = join(dir, pack.asset);
    const response = await fetch(`${LIBRARY_RELEASE}/${encodeURIComponent(pack.asset)}`, { redirect: 'follow' });
    if (!response.ok || !response.body) throw new Error(`${packName(pack)} answered ${response.status}.`);
    const hash = createHash('sha256');
    await pipeline(Readable.fromWeb(/** @type {any} */ (response.body)), async function* (chunks) {
      for await (const chunk of chunks) { hash.update(chunk); add(chunk.length); yield chunk; }
    }, createWriteStream(file));
    if (hash.digest('hex') !== pack.sha256) throw new Error(`${packName(pack)} did not download whole. Try again.`);
    /* -k: a file already in the library stays as it is */
    await run('tar', ['-xkf', file, '-C', root]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function downloadAll(/** @type {Pack[]} */ packs, /** @type {string} */ root, /** @type {{ received: number }} */ progress) {
  for (const pack of packs) {
    if (installed(pack, root)) { progress.received += pack.bytes; continue; }
    await fetchPack(pack, root, (n) => { progress.received += n; });
  }
}

export async function librarySetupRoute(/** @type {import('node:http').IncomingMessage} */ req, /** @type {import('node:http').ServerResponse} */ res, /** @type {string[]} */ parts) {
  if (parts.length || !['GET', 'POST'].includes(req.method ?? '')) throw new HttpError(404, 'No such setup action.');
  const root = await libraryRoot();
  let packs;
  try { packs = (await readManifest()).packs; } catch (error) {
    return json(res, 200, { bytes: 0, ready: false, packs: [], error: `Couldn't reach Promptcut's library (${/** @type {Error} */ (error).message}).` });
  }
  const bytes = packs.reduce((sum, p) => sum + p.bytes, 0);
  const missing = packs.filter((p) => !installed(p, root));
  if (req.method === 'POST' && !job && missing.length) {
    failure = undefined;
    const progress = { received: 0 };
    job = progress;
    void downloadAll(packs, root, progress)
      .catch((error) => { failure = /** @type {Error} */ (error).message; })
      .finally(() => { job = null; });
  }
  return json(res, 200, {
    bytes, ready: !missing.length && !job, ...(job ? { received: job.received } : {}), ...(failure ? { error: failure } : {}),
    packs: packs.map((p) => ({ name: packName(p), kind: p.kind, bytes: p.bytes, files: p.files.length, installed: installed(p, root) })),
  });
}
