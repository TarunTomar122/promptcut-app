// @ts-check
/**
 * Optional skill catalog configured with PROMPTCUT_SKILLS_INDEX, a file or HTTPS address.
 * Downloads use the Git repository and pinned commit in that catalog. Installed skills keep their source
 * metadata and up to three earlier versions locally. The standard build has no configured catalog.
 */
import { appEnv } from '../../src/brand-compat.mjs';
import { VERSION } from '../../src/plugin-rules.mjs';
import { assertInstallable } from '../../src/plugin-check.mjs';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { cp, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { setSharedPref, setSharedPrefs, sharedHome, sharedPref } from '../../src/locations.mjs';
import { REVOKED_FILE, SKILL_NAME, SOURCE_FILE, TRUSTED_FILE, discoverDir, discoverFolder, officialSkillsDir, readSkill, revocations, skillSource, skillUid, skillsIn, trustedUids } from '../../src/skills.mjs';
import { approvedByPromptcut, trustedSigned } from '../../src/trust.mjs';
import { downloadFiles, listFiles } from './fetch-github.mjs';
import { moveToTrash } from './trash.mjs';
import { recycle } from './recycle-bin.mjs';

/** How long what the index said is fresh enough not to read it again when Discover opens. */
export const FRESH_MS = 10 * 60 * 1000;
/** The largest skill fetched for the catalog. */
const MAX_BYTES = 20 * 1024 * 1024;
export const REFRESH_TIMEOUT_MS = 15_000;

/** @typedef {{ path: string, size: number, sha256: string }} CatalogFile */
/** @typedef {{ name: string, repo: string, path: string, version: string, commit: string, files?: CatalogFile[], from?: string, via?: 'promptcut', owner?: string, notes?: string, minPromptcut?: string, approval?: { signature: string } }} IndexEntry
 *  `notes`: what changed in this version, in its author's words; `minPromptcut`: the oldest Promptcut it works in
 *  The via and owner fields describe previously installed records.
 */
/** @typedef {{ read: string, entries: IndexEntry[], listed?: IndexEntry[], incomplete?: string[] }} Catalog usable entries, the current index, and failed downloads */

export const catalogDir = discoverDir;

/** This Promptcut's version: a skill whose `minPromptcut` is above it is not installed nor updated here. */
export const PROMPTCUT_VERSION = /** @type {string} */ (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version);
/** A version as a skill gives it: `1.2.0`, maybe with a prerelease or build after it. */
/* a version, as every version is (src/plugin-rules.mjs) */
const SEMVER = VERSION;

/** a against b, as versions: negative when a is older; a prerelease is older than its release, a build is ignored.
 * @param {string} a @param {string} b */
export function compareVersions(a, b) {
  const split = (/** @type {string} */ v) => { const [core = '', pre = ''] = (v.split('+')[0] ?? '').split(/-(.*)/s); return { core: core.split('.').map(Number), pre }; };
  const x = split(a), y = split(b);
  for (let i = 0; i < 3; i += 1) if ((x.core[i] ?? 0) !== (y.core[i] ?? 0)) return (x.core[i] ?? 0) - (y.core[i] ?? 0);
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return x.pre.localeCompare(y.pre, 'en', { numeric: true });
}

/** Whether this Promptcut is new enough for what needs `min` (none: any). @param {string | undefined} min */
export const promptcutMeets = (min, version = PROMPTCUT_VERSION) => !min || compareVersions(version, min) >= 0;
const indexFile = () => join(catalogDir(), 'index.json');

/** The account and repository of a GitHub address. @param {string} repo */
const repoOf = (repo) => {
  const [, owner, name] = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)$/.exec(repo) ?? [];
  return { owner, repo: name };
};
/** Where a skill of the index is kept in the catalog. */
const catalogFolder = discoverFolder;
const uidOf = (/** @type {IndexEntry} */ e) => skillUid('official', e.name, { from: 'link', address: e.repo });

/** The list of the plugins Promptcut trusts last taken, signed (src/trust.mjs), beside trusted.json. */
const TRUST_SIGNED_FILE = 'trusted-signed.json';
/** That list as it was kept, still Promptcut's signature, or null. */
function readTrustSigned() {
  try { return trustedSigned(JSON.parse(readFileSync(join(catalogDir(), TRUST_SIGNED_FILE), 'utf8'))); } catch { return null; }
}

/** A pinned file manifest avoids GitHub's anonymous tree API and detects incomplete downloads. @param {unknown} value @returns {CatalogFile[] | null} */
export function manifestFiles(value) {
  if (!Array.isArray(value) || !value.length || value.length > 512) return null;
  const seen = new Set();
  let total = 0;
  for (const file of value) {
    if (typeof file?.path !== 'string' || file.path.includes('\\') || file.path.split('/').some((/** @type {string} */ p) => !p || p === '.' || p === '..')
      || seen.has(file.path) || !Number.isSafeInteger(file.size) || file.size < 0 || !/^[a-f0-9]{64}$/.test(file.sha256 ?? '')) return null;
    seen.add(file.path);
    total += file.size;
  }
  /* a skill's SKILL.md, or a plugin's manifest (src/plugin-manifest.mjs) */
  if (!(seen.has('SKILL.md') || seen.has('plugin.json')) || total > MAX_BYTES) return null;
  return value.map(({ path, size, sha256 }) => ({ path, size, sha256 }));
}

const KNOWN_KINDS = new Set(['skill', 'workbench']);
/* a folder of a repository: names joined by slashes, none of them `.` or `..`; or the repository's top */
const REPO_PATH = /^(?:[\w.-]+(?:\/[\w.-]+)*)?$/;

/**
 * The entries of an index that are well formed (as promptcut/community checks them); the rest are left out. A skill
 * shared from Promptcut (`via: promptcut`: its account, its version and every file) is one too.
 * @param {unknown} index @returns {IndexEntry[]}
 */
export function indexEntries(index) {
  const skills = /** @type {any} */ (index)?.version === 1 && Array.isArray(/** @type {any} */ (index).skills) ? /** @type {any[]} */ (/** @type {any} */ (index).skills) : [];
  /* the kinds this app adds (a workbench is a skill with a page); a kind listed later (a connector…) waits for an app that knows it */
  const known = (/** @type {any} */ e) => (e?.kind === undefined || KNOWN_KINDS.has(e.kind)) && typeof e?.name === 'string' && SKILL_NAME.test(e.name)
    && typeof e.version === 'string' && SEMVER.test(e.version);
  const from = (/** @type {any} */ e) => ({
    ...(typeof e.from === 'string' && SOURCE_ADDRESS.test(e.from) ? { from: e.from } : {}),
    ...(typeof e.notes === 'string' && e.notes.trim() ? { notes: e.notes.trim().slice(0, 500) } : {}),
    ...(typeof e.minPromptcut === 'string' && /^\d+\.\d+\.\d+$/.test(e.minPromptcut) ? { minPromptcut: e.minPromptcut } : {}),
    /* Promptcut's signature on this version, for one that runs outside a page's sandbox (src/trust.mjs) */
    ...(typeof e.approval?.signature === 'string' ? { approval: { signature: e.approval.signature } } : {}),
  });
  return skills.flatMap((e) => {
    if (!known(e)) return [];
    if (typeof e.repo !== 'string' || !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(e.repo) || typeof e.path !== 'string' || !REPO_PATH.test(e.path)
      || e.path.split('/').some((/** @type {string} */ p) => p === '.' || p === '..') || typeof e.commit !== 'string' || !/^[0-9a-f]{40}$/.test(e.commit)
      || (e.files !== undefined && !manifestFiles(e.files))) return [];
    return [{ name: e.name, repo: e.repo, path: e.path, version: e.version, commit: e.commit, ...(e.files ? { files: /** @type {CatalogFile[]} */ (manifestFiles(e.files)) } : {}), ...from(e) }];
  });
}

/**
 * Other community indexes the person added (as Blender's third-party repositories are): read after Promptcut's own,
 * each an https address or a file on this computer, at most ten. What they list is shown as not Promptcut's, not
 * reviewed by it, and always asks before it is installed; it never takes the place of one of Promptcut's (its uid), and
 * only Promptcut's own index withdraws anything (`revoked`).
 */
const SOURCE_ADDRESS = /^(https:\/\/\S{4,500}|\/\S{1,500}|[A-Za-z]:[\\/]\S{1,500})$/;
export function communitySources(/** @type {string} */ home = sharedHome()) {
  const kept = sharedPref('communitySources', home);
  return Array.isArray(kept) ? [...new Set(kept.filter((a) => typeof a === 'string' && SOURCE_ADDRESS.test(a)))].slice(0, 10) : [];
}
/** @param {string[]} list @param {string} [home] */
export function setCommunitySources(list, home = sharedHome()) {
  const bad = list.find((a) => typeof a !== 'string' || !SOURCE_ADDRESS.test(a));
  if (bad !== undefined) throw new Error(`Not an index address: ${String(bad)} (an https address, or a file on this computer).`);
  setSharedPref('communitySources', [...new Set(list)].slice(0, 10), home);
}
/** Where each listed skill came from, by uid: the other index's address (none: Promptcut's own). @param {Catalog | null} [catalog] */
export function entrySources(catalog = readCatalog()) {
  return new Map((catalog?.listed ?? catalog?.entries ?? []).flatMap((e) => (e.from ? [[uidOf(e), e.from]] : [])));
}

/** What the index said when last read, or null when it never was. @returns {Catalog | null} */
export function readCatalog() {
  try {
    const raw = JSON.parse(readFileSync(indexFile(), 'utf8'));
    return typeof raw?.read === 'string' && Number.isFinite(Date.parse(raw.read)) && Array.isArray(raw.entries) ? {
      read: raw.read, entries: indexEntries({ version: 1, skills: raw.entries }),
      ...(Array.isArray(raw.listed) ? { listed: indexEntries({ version: 1, skills: raw.listed }) } : {}),
      ...(Array.isArray(raw.incomplete) ? { incomplete: raw.incomplete.filter((/** @type {unknown} */ v) => typeof v === 'string') } : {}),
    } : null;
  } catch { return null; }
}

/**
 * Read the index again, and fetch each skill it names at its commit that is not kept yet; those it no longer names are
 * let go. → what it says now, or throws when it cannot be read (what was read before stays).
 * @param {{ signal?: AbortSignal, timeoutMs?: number, hosts?: import('./fetch-github.mjs').GitHubHosts, fetch?: typeof fetch }} [options]
 * @returns {Promise<Catalog>}
 */
export async function refreshCatalog({ signal: caller, timeoutMs = REFRESH_TIMEOUT_MS, hosts, fetch: get = fetch } = {}) {
  const control = new AbortController();
  const abort = () => control.abort(caller?.reason);
  caller?.addEventListener('abort', abort, { once: true });
  if (caller?.aborted) abort();
  const timer = setTimeout(() => control.abort(new Error('Discover timed out.')), timeoutMs);
  try { return await refresh({ signal: control.signal, hosts, get }); }
  finally { clearTimeout(timer); caller?.removeEventListener('abort', abort); }
}

/** @param {{ signal: AbortSignal, hosts?: import('./fetch-github.mjs').GitHubHosts, get: typeof fetch }} options @returns {Promise<Catalog>} */
async function refresh({ signal, hosts, get }) {
  const before = readCatalog();
  const from = appEnv.PROMPTCUT_SKILLS_INDEX;
  if (!from || !SOURCE_ADDRESS.test(from)) throw new Error('No skill catalog is configured.');
  /** @param {string} at */
  const readIndex = async (at) => {
    /* Promptcut's own: its service */
    let read;
    if (/^https:\/\//.test(at)) {
      /* asked past any cache between (a file host may keep one for minutes): what the index says now */
      const url = new URL(at);
      url.searchParams.set('read', String(Date.now()));
      const res = await get(url, { signal, headers: { accept: 'application/json' }, cache: 'no-store' });
      if (!res.ok) throw new Error(`The skills index answered ${res.status}.`);
      read = await res.json();
    } else read = JSON.parse(await readFile(at, 'utf8'));
    if (read?.version !== 1 || !Array.isArray(read.skills)) throw new Error('The skills index is not valid.');
    return read;
  };
  const index = await readIndex(from);
  const listed = indexEntries(index);
  if (index.skills.length && !listed.length) throw new Error('The skills index has no valid entries.');
  /* the other indexes the person added, after Promptcut's own: never in place of one of its uids, nor of an earlier one's;
     one that cannot be read now is left out, the rest go on */
  const taken = new Set(listed.map(uidOf));
  for (const other of communitySources()) {
    try {
      for (const e of indexEntries(await readIndex(other))) {
        if (taken.has(uidOf(e))) continue;
        taken.add(uidOf(e));
        listed.push({ ...e, from: other });
      }
    } catch { /* unreadable now: its skills are not offered until it is */ }
  }
  /** @type {IndexEntry[]} */
  const entries = [];
  /** @type {string[]} */
  const incomplete = [];
  const queue = [...listed];
  const one = async (/** @type {IndexEntry} */ e) => {
    const folder = catalogFolder(e);
    if (complete(e, folder)) { entries.push(e); return; }
    const at = repoOf(e.repo);
    const work = `${folder}.fetching-${process.pid}-${randomUUID()}`;
    try {
      const files = e.files ?? await listFiles(at, e.commit, e.path ? e.path.split('/') : [], { signal, hosts });
      if (files.reduce((n, f) => n + f.size, 0) > MAX_BYTES) throw new Error('The skill is too large.');
      await mkdir(work, { recursive: true });
      await downloadFiles(at, e.commit, e.path ? e.path.split('/') : [], files, { dir: work, signal, hosts });
      await writeFile(join(work, SOURCE_FILE), `${JSON.stringify({ repo: e.repo, path: e.path, commit: e.commit, version: e.version }, null, 2)}\n`);
      if (!complete(e, work)) throw new Error('The skill download is incomplete.');
      await rm(folder, { recursive: true, force: true });
      await rename(work, folder);
      entries.push(e);
    } catch {
      incomplete.push(uidOf(e));
      const old = before?.entries.find((k) => uidOf(k) === uidOf(e));
      if (old && complete(old, catalogFolder(old))) entries.push(old);
    } finally { await rm(work, { recursive: true, force: true }); }
  };
  const worker = async () => { for (let e = queue.shift(); e; e = queue.shift()) await one(e); };
  await Promise.all(Array.from({ length: Math.min(3, queue.length) }, worker));
  entries.sort((a, b) => listed.findIndex((e) => uidOf(e) === uidOf(a)) - listed.findIndex((e) => uidOf(e) === uidOf(b)));
  /* what the index no longer names: the catalog's own copies, never anything installed */
  const kept = new Set(entries.map((e) => catalogFolder(e)));
  for (const owner of safeList(catalogDir())) {
    const dir = join(catalogDir(), owner);
    if (owner === 'index.json' || !existsSync(dir)) continue;
    for (const one of safeList(dir)) if (!kept.has(join(dir, one))) await rm(join(dir, one), { recursive: true, force: true });
  }
  const catalog = { read: new Date().toISOString(), entries, listed, incomplete };
  await mkdir(catalogDir(), { recursive: true });
  /* what Promptcut withdrew, kept as the index said it, so it holds offline (src/skills.mjs revocationOf) */
  const withdrawn = `${join(catalogDir(), REVOKED_FILE)}.${randomUUID()}.tmp`;
  await writeFile(withdrawn, `${JSON.stringify(revocations(index.revoked), null, 2)}\n`);
  await rename(withdrawn, join(catalogDir(), REVOKED_FILE));
  /* what Promptcut trusts (src/skills.mjs pluginTrusted: one installed runs from the start), as its index carries it
     signed with Promptcut's key (src/trust.mjs): a list not signed so is not taken, and one older than the list taken
     before leaves that one as it was, so an old list sent again cannot trust again a plugin Promptcut no longer trusts */
  const trustKept = readTrustSigned();
  const signed = trustedSigned(/** @type {any} */ (index).trustedSigned, { after: trustKept?.at ?? null });
  const stale = !signed && trustKept && trustedSigned(/** @type {any} */ (index).trustedSigned);
  const trustedList = signed ? trustedUids(signed.trusted) : stale && trustKept ? trustedUids(trustKept.trusted) : [];
  if (signed) {
    const signing = `${join(catalogDir(), TRUST_SIGNED_FILE)}.${randomUUID()}.tmp`;
    await writeFile(signing, `${JSON.stringify(signed, null, 2)}\n`);
    await rename(signing, join(catalogDir(), TRUST_SIGNED_FILE));
  }
  const trusting = `${join(catalogDir(), TRUSTED_FILE)}.${randomUUID()}.tmp`;
  await writeFile(trusting, `${JSON.stringify(trustedList, null, 2)}\n`);
  await rename(trusting, join(catalogDir(), TRUSTED_FILE));
  const temporary = `${indexFile()}.${randomUUID()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(catalog, null, 2)}\n`);
  await rename(temporary, indexFile());
  return catalog;
}

/** @param {IndexEntry} entry @param {string} folder */
function complete(entry, folder) {
  if (!readSkill(folder, 'official') || skillSource(folder)?.commit !== entry.commit) return false;
  return !entry.files || entry.files.every((file) => {
    try { const bytes = readFileSync(join(folder, ...file.path.split('/'))); return bytes.length === file.size && createHash('sha256').update(bytes).digest('hex') === file.sha256; }
    catch { return false; }
  });
}

/** the reading under way, which every asker waits for */
/** @type {Promise<Catalog> | null} */
let reading = null;

/**
 * Discover read again, unless it was read less than `fresh` ms ago (then what it said then), one reading at a time
 * however many ask: Studio as it starts, Discover as it opens, an empty conversation's first cards.
 * @param {{ fresh?: number }} [options] @returns {Promise<Catalog>}
 */
export async function readDiscover({ fresh = 0 } = {}) {
  const now = readCatalog();
  if (now && !now.incomplete?.length && Date.now() - Date.parse(now.read) < fresh) return Promise.resolve(now);
  reading ??= refreshCatalog().finally(() => { reading = null; });
  return reading;
}

/** A folder's entries, none when it is not there. @param {string} dir */
function safeList(dir) {
  try { return readdirSync(dir); } catch { return []; }
}

/**
 * Discover's skills: each the index names, as kept at its commit, with its entry. @param {Catalog | null} [catalog]
 * @returns {Array<import('../../src/skills.mjs').Skill & { entry: IndexEntry }>}
 */
export function catalogSkills(catalog = readCatalog()) {
  return (catalog?.entries ?? []).flatMap((entry) => {
    const skill = readSkill(catalogFolder(entry), 'official');
    return skill ? [{ ...skill, entry }] : [];
  });
}

/**
 * What a newer version brings that the installed one did not: more scripts, hosts its page may reach, a page, a
 * program, an element in the editor. Said before the update, so more is never taken without asking (none: nothing more).
 * @param {import('../../src/skills.mjs').Skill} now @param {import('../../src/skills.mjs').Skill | null} next
 * @returns {{ scripts?: number, network?: string[], page?: true, program?: true, element?: true } | undefined}
 */
export function updateAdds(now, next) {
  if (!next) return undefined;
  const hosts = (next.network?.domains ?? []).filter((d) => !(now.network?.domains ?? []).includes(d));
  const adds = {
    ...(next.scripts.length > now.scripts.length ? { scripts: next.scripts.length - now.scripts.length } : {}),
    ...(hosts.length ? { network: hosts } : {}),
    ...(next.page && !now.page ? { page: /** @type {const} */ (true) } : {}),
    ...(next.program && !now.program ? { program: /** @type {const} */ (true) } : {}),
    ...(next.element && !now.element ? { element: /** @type {const} */ (true) } : {}),
  };
  return Object.keys(adds).length ? adds : undefined;
}

/**
 * How each installed skill stands against the index, by uid: a newer commit there (`update`, with what it brings
 * more: updateAdds), or none at all (`retired`). Nothing is said before the index was ever read. @param {Catalog | null} [catalog]
 * `notes`: what changed, as its author said; `needsPromptcut`: the newer Promptcut it needs, which this one is not.
 * `unsigned`: it runs outside a page's sandbox and Promptcut did not sign its approval, so it waits for the person.
 * @returns {Map<string, { update?: { version: string, commit: string, adds?: ReturnType<typeof updateAdds>, unsigned?: true, notes?: string, needsPromptcut?: string }, retired?: true }>}
 */
export function installedStanding(catalog = readCatalog()) {
  const out = new Map();
  if (!catalog) return out;
  const offered = new Map((catalog.listed ?? catalog.entries).map((entry) => [uidOf(entry), entry]));
  for (const skill of skillsIn(officialSkillsDir(), 'official')) {
    const source = skillSource(skill.folder);
    if (!source) continue;
    const entry = offered.get(skill.uid);
    if (!entry) out.set(skill.uid, { retired: true });
    else if (entry.commit !== source.commit) {
      const next = readSkill(catalogFolder(entry), 'official');
      const adds = updateAdds(skill, next);
      /* a version that runs outside a page's sandbox (a program, an element in the editor, scripts an agent runs)
         updates by itself only when Promptcut signed its approval (src/trust.mjs); one not signed waits for the person */
      const outside = Boolean(next && (next.program || next.element || next.scripts.length));
      const unsigned = outside && !approvedByPromptcut(skill.uid, entry.version, entry.commit, entry.approval);
      out.set(skill.uid, { update: { version: entry.version, commit: entry.commit, ...(adds ? { adds } : {}), ...(unsigned ? { unsigned: /** @type {const} */ (true) } : {}), ...(entry.notes ? { notes: entry.notes } : {}),
        ...(promptcutMeets(entry.minPromptcut) ? {} : { needsPromptcut: /** @type {string} */ (entry.minPromptcut) }) } });
    }
  }
  return out;
}

/** An installed skill by uid, or null. @param {string} uid */
const installedOne = (uid) => skillsIn(officialSkillsDir(), 'official').find((k) => k.uid === uid) ?? null;

/**
 * Install a skill Discover shows, at its commit there (or put that commit in place of one installed: an update, the
 * old one to the trash). → the skill installed. @param {string} uid
 */
export async function installSkill(uid) {
  if (readCatalog()?.incomplete?.includes(uid)) throw Object.assign(new Error('This skill could not be refreshed. Try Discover again before installing it.'), { status: 503 });
  const from = catalogSkills().find((k) => k.uid === uid);
  if (!from) throw Object.assign(new Error('Discover has no such skill: read the index again.'), { status: 404 });
  if (!promptcutMeets(from.entry.minPromptcut)) throw Object.assign(new Error(`This version needs Promptcut ${from.entry.minPromptcut} or later: update Promptcut first.`), { status: 409, needsPromptcut: from.entry.minPromptcut });
  /* checked by the one standard before it is put in place (src/plugin-check.mjs) */
  assertInstallable(from.folder, uid);
  const dir = officialSkillsDir();
  await mkdir(dir, { recursive: true });
  const there = installedOne(uid);
  const to = there?.folder ?? join(dir, uid.replace('/', '-'));
  const staging = `${to}.installing-${process.pid}`;
  await rm(staging, { recursive: true, force: true });
  await cp(from.folder, staging, { recursive: true });
  await keepPrevious(uid, to);
  await rename(staging, to);
  const made = readSkill(to, 'official');
  if (!made) throw new Error(`${basename(to)} is not a skill.`);
  return made;
}

/** Where the versions a skill had are kept, by uid. @param {string} uid */
const previousDir = (uid) => join(dirname(officialSkillsDir()), 'skills-previous', uid.replace('/', '-'));
/** How many earlier versions of a skill are kept on this computer. */
const PREVIOUS_KEPT = 3;

/**
 * The installed one put aside as an earlier version (`<version>-<commit>`), the newest three kept and older ones to
 * the trash; none installed, nothing. @param {string} uid @param {string} folder
 */
async function keepPrevious(uid, folder) {
  if (!existsSync(folder)) return;
  const source = skillSource(folder);
  if (!source) { await moveToTrash(folder); return; }
  const dir = previousDir(uid);
  await mkdir(dir, { recursive: true });
  const name = `${String(source.version ?? 'unknown').replace(/[^\w.+-]/g, '_')}-${source.commit.slice(0, 12)}`;
  if (existsSync(join(dir, name))) await moveToTrash(join(dir, name));
  await rename(folder, join(dir, name));
  const kept = await Promise.all(safeList(dir).map(async (n) => ({ n, at: (await stat(join(dir, n)).catch(() => null))?.mtimeMs ?? 0 })));
  for (const old of kept.sort((a, b) => b.at - a.at).slice(PREVIOUS_KEPT)) await moveToTrash(join(dir, old.n));
}

/** An earlier version of a skill kept on this computer, by its version: its folder, or null. @param {string} uid @param {string} version */
function previousKept(uid, version) {
  const dir = previousDir(uid);
  for (const n of safeList(dir)) if (skillSource(join(dir, n))?.version === version && readSkill(join(dir, n), 'official')) return join(dir, n);
  return null;
}

/** Versions already kept on this computer. @param {string} uid */
export async function skillVersions(uid) {
  const there = installedOne(uid);
  const installed = there ? skillSource(there.folder)?.version ?? null : null;
  const pinned = /** @type {Record<string, string>} */ (sharedPref('skillPinned') ?? {})[uid] ?? null;
  const dir = previousDir(uid);
  const versions = safeList(dir).flatMap((name) => {
    const folder = join(dir, name);
    const source = skillSource(folder);
    return source?.version && readSkill(folder, 'official')
      ? [{ version: source.version, at: statSync(folder).mtime.toISOString(), here: true, meets: true }]
      : [];
  }).sort((a, b) => compareVersions(b.version, a.version));
  return { installed, auto: autoUpdates(uid), pinned, versions };
}

/** Whether a skill updates by itself: unless the person turned that off for it, or went back to an earlier version. @param {string} uid */
export const autoUpdates = (uid) => !(/** @type {Record<string, boolean>} */ (sharedPref('skillAutoUpdateOff') ?? {}))[uid] && !(/** @type {Record<string, string>} */ (sharedPref('skillPinned') ?? {}))[uid];

/** Turn a skill's updating by itself on or off; on again, it is no longer held at a version gone back to. @param {string} uid @param {boolean} on */
export function setAutoUpdate(uid, on) {
  const off = { .../** @type {Record<string, boolean>} */ (sharedPref('skillAutoUpdateOff') ?? {}) };
  const pinned = { .../** @type {Record<string, string>} */ (sharedPref('skillPinned') ?? {}) };
  if (on) { delete off[uid]; delete pinned[uid]; } else off[uid] = true;
  setSharedPrefs({ skillAutoUpdateOff: off, skillPinned: pinned });
}

/** Restore an installed skill from its local history. @param {string} uid @param {string} version */
export async function rollbackSkill(uid, version) {
  if (!SEMVER.test(version)) throw Object.assign(new Error('version: as the skill gives it, 1.2.0'), { status: 400 });
  const there = installedOne(uid);
  if (!there) throw Object.assign(new Error('That skill is not installed.'), { status: 404 });
  const to = there.folder;
  const staging = `${to}.installing-${process.pid}`;
  await rm(staging, { recursive: true, force: true });
  const kept = previousKept(uid, version);
  try {
    if (kept) await cp(kept, staging, { recursive: true });
    else throw Object.assign(new Error(`Version ${version} is not on this computer.`), { status: 404 });
    if (!readSkill(staging, 'official')) throw new Error(`Version ${version} is not a skill.`);
    await keepPrevious(uid, to);
    await rename(staging, to);
  } finally { await rm(staging, { recursive: true, force: true }); }
  if (kept) await rm(kept, { recursive: true, force: true });
  setSharedPrefs({ skillPinned: { .../** @type {Record<string, string>} */ (sharedPref('skillPinned') ?? {}), [uid]: version } });
  const made = readSkill(to, 'official');
  if (!made) throw new Error(`${basename(to)} is not a skill.`);
  return made;
}

/**
 * Each installed skill of Promptcut's index with a newer version, put in place by itself: unless the person turned that
 * off for it or went back to an earlier version, the update takes more than it has (it asks: `adds`), or needs a
 * newer Promptcut. Another index's are never updated by themselves (Promptcut did not review them). What was updated is
 * kept for the person to see (`skillUpdatedByItself`, the newest twenty). → what was updated.
 * @param {Catalog | null} [catalog]
 */
export async function autoUpdateSkills(catalog = readCatalog()) {
  /** @type {Array<{ uid: string, version: string, notes?: string, at: string }>} */
  const done = [];
  const others = entrySources(catalog);
  for (const [uid, standing] of installedStanding(catalog)) {
    const next = standing.update;
    if (!next || next.adds || next.unsigned || next.needsPromptcut || others.has(uid) || !autoUpdates(uid)) continue;
    try {
      const made = await installSkill(uid);
      done.push({ uid, version: made.version ?? next.version, ...(next.notes ? { notes: next.notes } : {}), at: new Date().toISOString() });
    } catch { /* tried again the next time the index is read */ }
  }
  if (done.length) setSharedPref('skillUpdatedByItself', [...done, .../** @type {any[]} */ (sharedPref('skillUpdatedByItself') ?? [])].slice(0, 20));
  return done;
}

/** Uninstall a skill: its folder to the recycle bin. → whether it was installed. @param {string} uid */
export async function uninstallSkill(uid) {
  const there = installedOne(uid);
  if (!there) return false;
  await recycle(there.folder, 'skill');
  return true;
}
