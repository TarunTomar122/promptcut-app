#!/usr/bin/env node
/**
 * A release, built and put where the release server (apps/release-worker) offers it:
 *
 *   pnpm --filter @promptcut/desktop release:publish [--minor | --major] [--arch=arm64,x64] [--notes "…"] [--dry-run] [--no-build]
 *
 *   1. package.json's version goes up (patch, unless --minor or --major);
 *   2. `release --unsigned` builds each chip's .dmg and .zip (scripts/release.mjs; default this Mac's chip);
 *   3. each file's SHA-512 (base64, as electron-builder's feeds have it) and size;
 *   4. they go to desktop/<version>/ in the R2 bucket through its S3 API, streamed from disk, then latest.json, which is
 *      what the release server offers: nobody gets a release before all its files are there. A version already there
 *      is refused (a version is never rebuilt: release a higher one).
 *
 * Before any upload the bucket is kept small (`plan`): the newest KEEP_VERSIONS versions stay (this one counted), only
 * this one with its .dmg, the others with their .zip alone; if that is still over MAX_BYTES (7.5 GB: 75% of R2's free
 * 10 GB), the oldest go until it fits, and the release is refused only when it does not fit by itself. What goes is
 * printed. When latest.json cannot be read, nothing is deleted.
 *
 * --dry-run does all but the upload and the deletions (it says what they would be, when the bucket's keys are set) and
 * puts the version back. --no-build takes the last build as it is (a retry).
 * The bucket: R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY (a token that can write it), and R2_BUCKET
 * (promptcut-releases unless set), from the environment: the package script loads ~/.config/promptcut-release/cloudflare.env
 * when it is there (node --env-file-if-exists; what the environment already has wins). Another file:
 * `node --use-env-proxy --env-file=<path> scripts/release-publish.mjs`. Nothing printed has them, nor a signed link.
 */
import { execFileSync } from 'node:child_process';
import { createReadStream, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { sha512Of } from './upload-release.mjs';
import { presign } from '../../release-worker/src/index.mjs';

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TYPES = { dmg: 'application/x-apple-diskimage', zip: 'application/zip' };
export const KEEP_VERSIONS = 10;
export const MAX_BYTES = 7.5e9;
const VERSION = /^desktop\/(\d+\.\d+\.\d+)\//;
const byVersion = (a, b) => b.split('.').map(Number).reduce((r, n, i) => r || n - Number(a.split('.')[i]), 0);
const gb = (bytes) => `${(bytes / 1e9).toFixed(2)} GB`;

/** x.y.z, one part up */
export function bumpVersion(version, part = 'patch') {
  const [major, minor, patch] = version.split('.').map(Number);
  if (part === 'major') return `${major + 1}.0.0`;
  if (part === 'minor') return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

/** The .zip and .dmg scripts/release.mjs made for `arch` at `version`. */
export function releaseFiles(arch, version, root = desktop) {
  const out = join(root, '.release', arch, 'out');
  const files = { zip: join(out, `Promptcut-${version}-${arch}-mac.zip`), dmg: join(out, `Promptcut-${arch}.dmg`) };
  for (const path of Object.values(files)) if (!existsSync(path)) throw new Error(`${path} is not there: build it first`);
  return files;
}

/** The bucket through R2's S3 API, with links signed here (the release server's own signing), over Node's fetch. */
export function r2Bucket(env = process.env, get = fetch) {
  const account = env.R2_ACCOUNT_ID?.trim();
  const id = env.R2_ACCESS_KEY_ID?.trim();
  const secret = env.R2_SECRET_ACCESS_KEY?.trim();
  if (!account || !id || !secret) throw new Error('R2_ACCOUNT_ID, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY are needed (a token that can write the releases bucket)');
  const name = env.R2_BUCKET?.trim() || 'promptcut-releases';
  const host = `${account}.r2.cloudflarestorage.com`;
  const url = (method, key, query) => presign({ method, host, path: key == null ? `/${name}` : `/${name}/${key}`, query, region: 'auto', id, secret, expires: 900, now: Date.now() });
  const put = async (key, init) => {
    const res = await get(await url('PUT', key), { method: 'PUT', ...init });
    if (!res.ok) throw new Error(`could not upload ${key} to ${name} (${res.status})`);
  };
  return {
    name,
    /** an object's size, or null when it is not there */
    async head(key) {
      const res = await get(await url('HEAD', key), { method: 'HEAD' });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`could not look for ${key} in ${name} (${res.status})`);
      return Number(res.headers.get('content-length'));
    },
    put: (key, body, type) => put(key, { body, headers: { 'content-type': type } }),
    /** a file, streamed from disk */
    putFile: (key, path, type) => put(key, {
      body: Readable.toWeb(createReadStream(path)), duplex: 'half', headers: { 'content-type': type, 'content-length': String(statSync(path).size) },
    }),
    /** every object: { key, size } (ListObjectsV2, a page at a time) */
    async list() {
      const objects = [];
      let token = null;
      do {
        const res = await get(await url('GET', null, { 'list-type': '2', ...(token ? { 'continuation-token': token } : {}) }));
        if (!res.ok) throw new Error(`could not list ${name} (${res.status})`);
        const xml = await res.text();
        for (const [, entry] of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
          objects.push({ key: unxml(/<Key>([\s\S]*?)<\/Key>/.exec(entry)?.[1] ?? ''), size: Number(/<Size>(\d+)<\/Size>/.exec(entry)?.[1] ?? 0) });
        }
        token = /<IsTruncated>true<\/IsTruncated>/.test(xml) ? unxml(/<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/.exec(xml)?.[1] ?? '') : null;
      } while (token);
      return objects;
    },
    /** an object's text, or null when it is not there */
    async text(key) {
      const res = await get(await url('GET', key));
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`could not read ${key} in ${name} (${res.status})`);
      return res.text();
    },
    async remove(key) {
      const res = await get(await url('DELETE', key), { method: 'DELETE' });
      if (!res.ok && res.status !== 404) throw new Error(`could not delete ${key} from ${name} (${res.status})`);
    },
  };
}

/**
 * What goes before `version` is uploaded, and what the bucket then holds. `objects`: the bucket's, as listed;
 * `uploads`: the release's files; `named`: the version latest.json names (null: none), undefined when it could not be
 * read, and then nothing goes. Of the other versions the newest KEEP_VERSIONS - 1 stay with their .zip alone (the
 * one latest.json names stays whatever its age); then, while the bucket would be over MAX_BYTES, the oldest go whole.
 * @returns {{ remove: { key: string, size: number }[], total: number }}
 */
export function plan({ objects, version, uploads, named }) {
  const of = (object) => VERSION.exec(object.key)?.[1];
  const held = objects.filter((o) => of(o) !== version);
  const remove = new Set();
  const total = () => [...held, ...uploads].reduce((n, o) => n + (remove.has(o) ? 0 : o.size), 0);
  if (named !== undefined) {
    const versions = [...new Set(held.map(of).filter(Boolean))].sort(byVersion);
    versions.forEach((v, i) => {
      for (const o of held) if (of(o) === v && ((i >= KEEP_VERSIONS - 1 && v !== named) || !o.key.endsWith('.zip'))) remove.add(o);
    });
    for (const v of versions.reverse()) {
      if (total() <= MAX_BYTES) break;
      for (const o of held) if (of(o) === v) remove.add(o);
    }
  }
  return { remove: [...remove], total: total() };
}

/**
 * Make room (plan), refusing a release that does not fit, then upload each chip's files and latest.json last.
 * Returns latest.json.
 * @param {{ version: string, notes?: string, files: Record<string, { zip: string, dmg: string }>,
 *           bucket: Pick<ReturnType<typeof r2Bucket>, 'name' | 'head' | 'put' | 'putFile' | 'list' | 'remove' | 'text'> | null, dryRun?: boolean,
 *           log?: (line: string) => void }} options
 */
export async function publish({ version, notes = '', files, bucket, dryRun = false, log = console.log }) {
  const latest = { version, notes, publishedAt: new Date().toISOString(), files: {} };
  const uploads = [];
  for (const [arch, kinds] of Object.entries(files)) {
    latest.files[arch] = {};
    for (const [kind, path] of Object.entries(kinds)) {
      const key = `desktop/${version}/${basename(path)}`;
      const size = statSync(path).size;
      latest.files[arch][kind] = { key, sha512: await sha512Of(path), size };
      uploads.push({ key, path, size, type: TYPES[kind] });
    }
  }
  /* what the bucket holds (read when it can be: a dry run without the bucket's keys skips it) */
  if (bucket) {
    const held = await bucket.list();
    if (held.some((o) => VERSION.exec(o.key)?.[1] === version)) throw new Error(`desktop/${version}/ is already in ${bucket.name}: a version is never rebuilt, release a higher one`);
    /** latest.json's version; none on a bucket with no release yet; undefined when it cannot be read */
    const named = await bucket.text('latest.json').then((text) => {
      const value = text === null && !held.some((o) => VERSION.test(o.key)) ? null : JSON.parse(text).version;
      return value === null || /^\d+\.\d+\.\d+$/.test(value) ? value : undefined;
    }).catch(() => undefined);
    const { remove, total } = plan({ objects: held, version, uploads, named });
    if (total > MAX_BYTES) {
      throw new Error(`${bucket.name} would hold ${gb(total)} with ${version}, over ${gb(MAX_BYTES)} (75% of R2's free 10 GB)${named === undefined ? ', and latest.json couldn’t be read, so no old version was removed' : ''}: nothing was uploaded or removed.`);
    }
    if (named === undefined) log('  latest.json couldn’t be read: nothing removed');
    for (const o of remove) if (!dryRun) await bucket.remove(o.key);
    report({ remove, held, dryRun, log });
  }
  for (const file of uploads) {
    log(`  ${dryRun ? 'would put' : 'put'}  ${file.key}  ${(file.size / 1e6).toFixed(1)} MB`);
    if (dryRun || !bucket) continue;
    await bucket.putFile(file.key, file.path, file.type);
    if ((await bucket.head(file.key)) !== file.size) throw new Error(`${file.key} in ${bucket.name} is not what was sent`);
  }
  log(`  ${dryRun ? 'would put' : 'put'}  latest.json  (${version})`);
  if (!dryRun && bucket) await bucket.put('latest.json', `${JSON.stringify(latest, null, 2)}\n`, 'application/json');
  return latest;
}

/** What went, newest version first: a whole version as its folder, else each file. */
function report({ remove, held, dryRun, log }) {
  const word = dryRun ? 'would remove' : 'removed';
  const versions = [...new Set(remove.map((o) => VERSION.exec(o.key)[1]))].sort(byVersion);
  for (const version of versions) {
    const gone = remove.filter((o) => VERSION.exec(o.key)[1] === version);
    const all = held.filter((o) => VERSION.exec(o.key)?.[1] === version);
    if (gone.length === all.length) log(`  ${word}  desktop/${version}/  (${gone.length} files, ${gb(gone.reduce((n, o) => n + o.size, 0))})`);
    else for (const o of gone) log(`  ${word}  ${o.key}  (${gb(o.size)})`);
  }
  if (!remove.length) log('  nothing to remove');
}

/** text from S3's XML (&amp; and the like) */
const unxml = (text) => text.replace(/&(amp|lt|gt|quot|apos);/g, (_, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[e]);

async function main() {
  const { values } = parseArgs({ options: {
    minor: { type: 'boolean' }, major: { type: 'boolean' }, arch: { type: 'string' }, notes: { type: 'string' },
    'dry-run': { type: 'boolean' }, 'no-build': { type: 'boolean' },
  } });
  const env = process.env;
  const dryRun = Boolean(values['dry-run']);
  const arches = (values.arch ?? (process.arch === 'arm64' ? 'arm64' : 'x64')).split(',').map((a) => a.trim());
  if (!arches.every((a) => a === 'arm64' || a === 'x64')) throw new Error('--arch takes arm64, x64 or both');
  /* the bucket first: a missing token stops before a build of many minutes (a dry run uses it to say what it would
     remove, when its keys are set) */
  const bucket = dryRun && !env.R2_SECRET_ACCESS_KEY ? null : r2Bucket(env);

  const pkgFile = join(desktop, 'package.json');
  const pkgText = readFileSync(pkgFile, 'utf8');
  const was = JSON.parse(pkgText).version;
  const version = values['no-build'] ? was : bumpVersion(was, values.major ? 'major' : values.minor ? 'minor' : 'patch');
  try {
    if (!values['no-build']) {
      writeFileSync(pkgFile, pkgText.replace(`"version": "${was}"`, `"version": "${version}"`));
      console.log(`Promptcut ${was} → ${version}`);
      for (const arch of arches) execFileSync(process.execPath, [join(desktop, 'scripts/release.mjs'), '--unsigned', `--arch=${arch}`], { cwd: desktop, stdio: 'inherit' });
    }
    const files = Object.fromEntries(arches.map((arch) => [arch, releaseFiles(arch, version)]));
    const latest = await publish({ version, notes: values.notes ?? '', files, bucket, dryRun });
    console.log(`\nlatest.json${dryRun ? ' (not uploaded)' : ` in ${bucket?.name}`}:\n${JSON.stringify(latest, null, 2)}`);
    if (!dryRun) console.log(`\nPromptcut ${version} is out. Commit the version: git commit -am "Promptcut ${version}"`);
  } finally {
    if (dryRun && !values['no-build']) writeFileSync(pkgFile, pkgText);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => { console.error(error instanceof Error ? error.message : String(error)); process.exit(1); });
}
