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
 *      what the release server offers: nobody gets a release before all its files are there. A published version is
 *      refused (it never changes: release a higher one); one an upload cut off is resumed, its files already there
 *      kept when they have this build's SHA-512.
 *   5. only then is the bucket kept small (`plan`): the newest KEEP_VERSIONS versions stay (this one counted), only
 *      this one with its .dmg, the others with their .zip alone. What goes is printed.
 *
 * Refused before anything changes: a paid build without its release server and Dodo product in product.json, a
 * latest.json unreadable or without a version (or missing from a bucket that holds more than this build's files), a
 * version not newer than the one out, and a release that would take the bucket over MAX_BYTES (7.5 GB: 75% of R2's
 * free 10 GB) while it goes up beside the old ones.
 *
 * --dry-run does all but the upload and the deletions (it says what they would be, when the bucket's keys are set) and
 * puts the version back. --no-build takes the last build as it is (a retry).
 * The bucket: R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY (a token that can write it), and R2_BUCKET
 * (promptcut-releases unless set), from the environment: the package script loads ~/.config/promptcut-release/cloudflare.env
 * when it is there (node --env-file-if-exists; what the environment already has wins). Another file:
 * `node --use-env-proxy --env-file=<path> scripts/release-publish.mjs`. Nothing printed has them, nor a signed link.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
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
/** what the release server (apps/release-worker) keeps in the bucket itself */
const WORKER_FILES = ['paused.json', 'usage-failing.json'];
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
    /** an object's SHA-512 (base64), read through */
    async sha512(key) {
      const res = await get(await url('GET', key));
      if (!res.ok || !res.body) throw new Error(`could not read ${key} in ${name} (${res.status})`);
      const hash = createHash('sha512');
      for await (const chunk of res.body) hash.update(chunk);
      return hash.digest('base64');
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
 * What goes once `version` is out, and what the bucket then holds. `objects`: the bucket's, as listed; `uploads`: the
 * release's files; `named`: the version latest.json named before (null: none). Of the other versions the newest
 * KEEP_VERSIONS - 1 stay with their .zip alone (the one latest.json named stays whatever its age). (Over MAX_BYTES
 * never: publish refuses before, while the old ones are all still there.)
 * @returns {{ remove: { key: string, size: number }[], total: number }}
 */
export function plan({ objects, version, uploads, named }) {
  const of = (object) => VERSION.exec(object.key)?.[1];
  const held = objects.filter((o) => of(o) !== version);
  const remove = new Set();
  const total = () => [...held, ...uploads].reduce((n, o) => n + (remove.has(o) ? 0 : o.size), 0);
  const versions = [...new Set(held.map(of).filter(Boolean))].sort(byVersion);
  versions.forEach((v, i) => {
    for (const o of held) if (of(o) === v && ((i >= KEEP_VERSIONS - 1 && v !== named) || !o.key.endsWith('.zip'))) remove.add(o);
  });
  return { remove: [...remove], total: total() };
}

/**
 * Upload each chip's files (or keep those an upload cut off left, when they are this build), check them, then write
 * latest.json, and only then delete what `plan` says: nothing latest.json points to goes before the new one is in
 * place. Refused, with nothing changed, when latest.json is unreadable or has no version, when the version is not
 * newer than the one out (published versions never change), when there is no latest.json but the bucket holds more than
 * this build's files, or when the bucket would go over MAX_BYTES with the new files and latest.json in it beside
 * everything already there. Returns latest.json.
 * @param {{ version: string, notes?: string, files: Record<string, { zip: string, dmg: string }>,
 *           bucket: Pick<ReturnType<typeof r2Bucket>, 'name' | 'head' | 'put' | 'putFile' | 'list' | 'remove' | 'text' | 'sha512'> | null,
 *           dryRun?: boolean, log?: (line: string) => void }} options
 */
export async function publish({ version, notes = '', files, bucket, dryRun = false, log = console.log }) {
  const latest = { version, notes, publishedAt: new Date().toISOString(), files: {} };
  const uploads = [];
  for (const [arch, kinds] of Object.entries(files)) {
    latest.files[arch] = {};
    for (const [kind, path] of Object.entries(kinds)) {
      const key = `desktop/${version}/${basename(path)}`;
      const file = { key, sha512: await sha512Of(path), size: statSync(path).size };
      latest.files[arch][kind] = file;
      uploads.push({ ...file, path, type: TYPES[kind] });
    }
  }
  const of = (object) => VERSION.exec(object.key)?.[1];
  const manifest = `${JSON.stringify(latest, null, 2)}\n`;
  let held = [];
  let live = null;
  /** uploads already in the bucket, this build's (a publish cut off before latest.json) */
  const kept = new Set();
  /* what the bucket holds (read when it can be: a dry run without the bucket's keys skips it) */
  if (bucket) {
    held = await bucket.list();
    const text = await bucket.text('latest.json');
    /** a file of this version already there is this build's (read once) */
    const checked = new Map();
    const sameBuild = (o) => {
      const upload = uploads.find((u) => u.key === o.key);
      if (!checked.has(o.key)) checked.set(o.key, Boolean(upload) && o.size === upload.size && bucket.sha512(o.key).then((sha) => sha === upload.sha512));
      return checked.get(o.key);
    };
    if (text === null) {
      /* no latest.json: a bucket with nothing in it but this build's files (a first publish cut off), and the release
         server's own notes */
      const other = [];
      for (const o of held) if (!WORKER_FILES.includes(o.key) && !(of(o) === version && await sameBuild(o))) other.push(o.key);
      if (other.length) {
        throw new Error(`${bucket.name} has no latest.json but holds ${other.slice(0, 5).join(', ')}${other.length > 5 ? ` and ${other.length - 5} more` : ''}: nothing was changed. Put latest.json back, or empty the bucket, first.`);
      }
    } else {
      try { live = JSON.parse(text); } catch { /* checked next */ }
      if (typeof live?.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(live.version)) throw new Error(`latest.json in ${bucket.name} has no valid version: nothing was changed. Fix it first.`);
    }
    if (live?.version === version) throw new Error(`${version} is already out in ${bucket.name}: a published version never changes, release a higher one`);
    if (live && byVersion(live.version, version) <= 0) throw new Error(`${version} is not newer than ${live.version}, out in ${bucket.name}: nothing was changed. Release a higher one.`);
    for (const o of held.filter((h) => of(h) === version)) if (await sameBuild(o)) kept.add(o.key);
    /* the most it holds: everything there now (old versions go only after latest.json moves), the new files over any
       of the same name, and the new latest.json */
    const after = new Map(held.map((o) => [o.key, o.size]));
    for (const u of uploads) after.set(u.key, u.size);
    after.set('latest.json', Buffer.byteLength(manifest));
    const peak = [...after.values()].reduce((n, size) => n + size, 0);
    if (peak > MAX_BYTES) {
      throw new Error(`${bucket.name} would hold ${gb(peak)} while ${version} goes up (old versions go only after latest.json moves), over ${gb(MAX_BYTES)} (75% of R2's free 10 GB): nothing was uploaded or removed.`);
    }
  }
  for (const file of uploads) {
    if (kept.has(file.key)) { log(`  kept  ${file.key}  (already there, the same SHA-512)`); continue; }
    log(`  ${dryRun ? 'would put' : 'put'}  ${file.key}  ${(file.size / 1e6).toFixed(1)} MB`);
    if (dryRun || !bucket) continue;
    await bucket.putFile(file.key, file.path, file.type);
    if ((await bucket.head(file.key)) !== file.size) throw new Error(`${file.key} in ${bucket.name} is not what was sent`);
  }
  log(`  ${dryRun ? 'would put' : 'put'}  latest.json  (${version})`);
  if (!dryRun && bucket) await bucket.put('latest.json', manifest, 'application/json');
  if (bucket) {
    const { remove } = plan({ objects: held, version, uploads, named: live?.version ?? null });
    for (const o of remove) if (!dryRun) await bucket.remove(o.key);
    report({ remove, held, dryRun, log });
  }
  return latest;
}

/**
 * The bucket's settings for a paid build (product.json `desktop`): the release server's HTTPS address and the Dodo
 * product it sells. Throws what is missing: a build without them would sell an app that can't be activated or updated.
 * @param {{ updatesUrl?: string, dodo?: { productId?: string, businessId?: string } }} desktop
 */
export function checkPaidConfig(desktop) {
  const missing = [];
  let url = null;
  try { url = new URL(String(desktop?.updatesUrl ?? '')); } catch { /* missing */ }
  if (url?.protocol !== 'https:') missing.push('desktop.updatesUrl (the release server, https://…)');
  if (!/^pdt_\w+$/.test(desktop?.dodo?.productId ?? '')) missing.push('desktop.dodo.productId');
  if (!/^bus_\w+$/.test(desktop?.dodo?.businessId ?? '')) missing.push('desktop.dodo.businessId');
  if (missing.length) throw new Error(`packages/promptcut/product.json needs ${missing.join(', ')} for a paid build: nothing was built or uploaded.`);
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
  /* a paid build only with its release server and product (fails closed); a dry run says so and goes on */
  try {
    checkPaidConfig(JSON.parse(readFileSync(join(dirname(createRequire(import.meta.url).resolve('promptcut/package.json')), 'product.json'), 'utf8')).desktop);
  } catch (error) {
    if (!dryRun) throw error;
    console.warn(`(dry run) ${error.message}`);
  }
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
