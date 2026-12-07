#!/usr/bin/env node
/**
 * A release, built and put where the release server (apps/release-worker) offers it:
 *
 *   pnpm --filter @promptcut/desktop release:publish [--minor | --major] [--arch=arm64,x64] [--notes "…"] [--dry-run] [--no-build]
 *
 *   1. package.json's version goes up (patch, unless --minor or --major);
 *   2. `release --unsigned` builds each chip's .dmg and .zip (scripts/release.mjs; default this Mac's chip);
 *   3. each file's SHA-512 (base64, as electron-builder's feeds have it) and size;
 *   4. they go to desktop/<version>/ in the R2 bucket through its S3 API, then latest.json, which is what the release
 *      server offers: nobody gets a release before all its files are there. A file already there is refused (a
 *      version is never rebuilt: release a higher one).
 *
 * Before any upload, the bucket is kept small: every version older than the newest KEEP_VERSIONS (this one counted)
 * is deleted, all its files (never the one latest.json names, nor this one), and what went is printed. Then, if the
 * bucket would still go over MAX_BYTES with this release (7.5 GB: 75% of R2's free 10 GB), nothing is uploaded.
 *
 * --dry-run does all but the upload and the deletions (it says what they would be, when the bucket's keys are set) and
 * puts the version back. --no-build takes the last build as it is (a retry).
 * The bucket: R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY (a token that can write it), and R2_BUCKET
 * (promptcut-releases unless set), read from ~/.config/promptcut-release/cloudflare.env (another: --env-file <path> when
 * run with node, PROMPTCUT_RELEASE_ENV_FILE=<path> through pnpm; what the environment already has wins). Nothing printed
 * has them, nor a signed link.
 *
 * --unkill removes the release server's killed.json (its hard stop at 95% of R2's free allowance) and does nothing else.
 *
 * The S3 calls go through Node's fetch (with --use-env-proxy, so a proxy in the environment is used as other tools
 * use it). Should Node's TLS handshake with R2 fail, as it has on one Mac, they go through the system's curl instead
 * (PROMPTCUT_R2_TRANSPORT=curl forces it): the same signed links, the link in a private config file, never in argv.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { readFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { sha512Of } from './upload-release.mjs';
import { presign } from '../../release-worker/src/index.mjs';

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TYPES = { dmg: 'application/x-apple-diskimage', zip: 'application/zip' };
export const ENV_FILE = join(homedir(), '.config', 'promptcut-release', 'cloudflare.env');
export const KILLED = 'killed.json';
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

/** The bucket through R2's S3 API, with links signed here (the release server's own signing). */
/** A request through the system's curl, answered as fetch would: the signed link in a private config file. */
export function curlFetch(url, { method = 'GET', body, headers = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'promptcut-r2-'));
  const config = join(dir, 'curl.conf');
  writeFileSync(config, `url = "${url}"\n`, { mode: 0o600 });
  try {
    const args = ['-sS', '--include', '--config', config, ...(method === 'HEAD' ? ['--head'] : ['--request', method]),
      ...Object.entries(headers).flatMap(([k, v]) => ['--header', `${k}: ${v}`]), ...(body == null ? [] : ['--data-binary', '@-'])];
    const r = spawnSync('/usr/bin/curl', args, { input: body == null ? undefined : body, maxBuffer: 64 * 1024 * 1024 });
    if (r.status !== 0) throw new Error(`curl could not reach R2 (${r.status}): ${String(r.stderr).trim().split('\n').pop()}`);
    /* the last response's head (a 100 Continue may come first), then its body */
    let out = r.stdout;
    let at;
    for (;;) {
      at = out.indexOf('\r\n\r\n');
      const head = out.subarray(0, at).toString();
      if (!/^HTTP\/\S+ 1\d\d/.test(head)) break;
      out = out.subarray(at + 4);
    }
    const lines = out.subarray(0, at).toString().split('\r\n');
    const status = Number(lines[0].split(' ')[1]);
    const head = new Headers(lines.slice(1).map((l) => [l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 1).trim()]));
    return Promise.resolve(new Response([101, 204, 205, 304].includes(status) || method === 'HEAD' ? null : out.subarray(at + 4), { status, headers: head }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Node's fetch, or curl from the first TLS handshake that fails (and from then on). */
function fetchOrCurl(env) {
  let useCurl = env.PROMPTCUT_R2_TRANSPORT === 'curl';
  return async (url, init) => {
    if (useCurl) return curlFetch(url, init);
    try {
      return await fetch(url, init);
    } catch (error) {
      const why = `${error?.cause?.code ?? ''} ${error?.cause?.message ?? ''}`;
      if (!/EPROTO|ERR_SSL|handshake|ECONNRESET/i.test(why)) throw error;
      console.warn('  Node could not reach R2 over TLS; using curl');
      useCurl = true;
      return curlFetch(url, init);
    }
  };
}

/** The bucket's keys: the environment's, then the env file's (not printed). */
export function bucketEnv(file = ENV_FILE, env = process.env) {
  const kept = {};
  if (existsSync(file)) {
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      const m = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
      if (m) kept[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
    }
  }
  return { ...kept, ...Object.fromEntries(Object.entries(env).filter(([, v]) => v)) };
}

export function r2Bucket(env = process.env, get = fetchOrCurl(env)) {
  const account = env.R2_ACCOUNT_ID?.trim();
  const id = env.R2_ACCESS_KEY_ID?.trim();
  const secret = env.R2_SECRET_ACCESS_KEY?.trim();
  if (!account || !id || !secret) throw new Error('R2_ACCOUNT_ID, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY are needed (a token that can write the releases bucket)');
  const name = env.R2_BUCKET?.trim() || env.PROMPTCUT_RELEASES_BUCKET?.trim() || 'promptcut-releases';
  const host = `${account}.r2.cloudflarestorage.com`;
  const url = (method, key) => presign({ method, host, path: `/${name}/${key}`, region: 'auto', id, secret, expires: 900, now: Date.now() });
  return {
    name,
    /** an object's size, or null when it is not there */
    async head(key) {
      const res = await get(await url('HEAD', key), { method: 'HEAD' });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`could not look for ${key} in ${name} (${res.status})`);
      return Number(res.headers.get('content-length'));
    },
    async put(key, body, type) {
      const res = await get(await url('PUT', key), { method: 'PUT', body, headers: { 'content-type': type } });
      if (!res.ok) throw new Error(`could not upload ${key} to ${name} (${res.status})`);
    },
    /** every object under `prefix`: { key, size } (ListObjectsV2, a page at a time) */
    async list(prefix = '') {
      const objects = [];
      let token = null;
      do {
        const query = { 'list-type': '2', prefix, ...(token ? { 'continuation-token': token } : {}) };
        const res = await get(await presign({ host, path: `/${name}`, query, region: 'auto', id, secret, expires: 900, now: Date.now() }));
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
 * Delete the versions past the newest KEEP_VERSIONS (prune), check the bucket stays under MAX_BYTES, then upload each
 * chip's files and latest.json last. Returns latest.json.
 * @param {{ version: string, notes?: string, files: Record<string, { zip: string, dmg: string }>,
 *           bucket: Pick<ReturnType<typeof r2Bucket>, 'name' | 'head' | 'put' | 'list' | 'remove' | 'text'> | null, dryRun?: boolean,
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
  /* what the bucket holds (read when it can be: a dry run without the bucket's keys skips it), old versions first out */
  const held = bucket ? await bucket.list() : null;
  if (held) {
    let named = null;
    try { named = JSON.parse((await bucket.text('latest.json')) ?? 'null')?.version ?? null; } catch { /* none readable */ }
    const gone = await prune({ bucket, keep: [version, named], objects: [...held, ...uploads], dryRun, log });
    const after = [...held.filter((o) => !gone.includes(VERSION.exec(o.key)?.[1] ?? '')), ...uploads].reduce((n, o) => n + o.size, 0);
    if (after > MAX_BYTES) throw new Error(`${bucket.name} would hold ${gb(after)} with this release, over ${gb(MAX_BYTES)} (75% of R2's free 10 GB): nothing was uploaded. Keep fewer versions.`);
  }
  for (const file of uploads) {
    log(`  ${dryRun ? 'would put' : 'put'}  ${file.key}  ${(file.size / 1e6).toFixed(1)} MB`);
    if (dryRun || !bucket) continue;
    if ((await bucket.head(file.key)) !== null) throw new Error(`${file.key} is already in ${bucket.name}: a version is never rebuilt, release a higher one`);
    await bucket.put(file.key, await readFile(file.path), file.type);
    if ((await bucket.head(file.key)) !== file.size) throw new Error(`${file.key} in ${bucket.name} is not what was sent`);
  }
  log(`  ${dryRun ? 'would put' : 'put'}  latest.json  (${version})`);
  if (!dryRun && bucket) await bucket.put('latest.json', `${JSON.stringify(latest, null, 2)}\n`, 'application/json');
  return latest;
}

/**
 * Delete every version older than the newest KEEP_VERSIONS (all of desktop/<v>/), never one of `keep` (the one
 * latest.json names, the one being released). `objects`: the bucket's, as listed. Returns the versions removed.
 */
export async function prune({ bucket, keep, objects, dryRun = false, log = console.log }) {
  const versions = [...new Set(objects.map((o) => VERSION.exec(o.key)?.[1]).filter(Boolean))].sort(byVersion);
  const old = versions.slice(KEEP_VERSIONS).filter((v) => !keep.includes(v));
  for (const version of old) {
    const files = objects.filter((o) => VERSION.exec(o.key)?.[1] === version);
    const bytes = files.reduce((n, o) => n + o.size, 0);
    if (!dryRun) for (const file of files) await bucket.remove(file.key);
    log(`  ${dryRun ? 'would remove' : 'removed'}  desktop/${version}/  (${files.length} files, ${gb(bytes)})`);
  }
  if (!old.length) log(`  nothing to remove: ${versions.length} version${versions.length === 1 ? '' : 's'} kept (at most ${KEEP_VERSIONS})`);
  return old;
}

/** text from S3's XML (&amp; and the like) */
const unxml = (text) => text.replace(/&(amp|lt|gt|quot|apos);/g, (_, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[e]);

async function main() {
  const { values } = parseArgs({ options: {
    minor: { type: 'boolean' }, major: { type: 'boolean' }, arch: { type: 'string' }, notes: { type: 'string' },
    'dry-run': { type: 'boolean' }, 'no-build': { type: 'boolean' }, 'env-file': { type: 'string' }, unkill: { type: 'boolean' },
  } });
  /* --env-file works when run with node itself (Node reads that flag too); through pnpm, PROMPTCUT_RELEASE_ENV_FILE */
  const envFile = values['env-file'] ?? process.env.PROMPTCUT_RELEASE_ENV_FILE;
  const env = bucketEnv(envFile ? resolve(envFile) : ENV_FILE);
  if (values.unkill) {
    const bucket = r2Bucket(env);
    const was = await bucket.head(KILLED);
    await bucket.remove(KILLED);
    console.log(was === null ? `${bucket.name} had no ${KILLED}: updates were not stopped.` : `Removed ${KILLED} from ${bucket.name}: updates are on again (within 10 minutes).`);
    return;
  }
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
