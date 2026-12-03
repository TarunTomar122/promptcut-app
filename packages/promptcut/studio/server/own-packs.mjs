// @ts-check
/**
 * The person's own packs (the Library's 素材 › 我的, the chat's Assets): as the Community's packs are, so one is shared
 * as it is (internal/community-library-assets.md). Each is a folder of the library, `Promptcut Packs/<name>/`, its files
 * the pack's things and its folders the parts it names (its 二级); what it is (`.pack.json`, hidden from the library's
 * listings) holds the Community's pack fields — its name in each language, what it is for, who made it, its licence
 * and version — and the kind of things it holds.
 *
 * Its files are put there, renamed, moved and taken away as any of the library's (saved.mjs); this file makes one, says
 * what each is, and renames one.
 */
import { LEGACY_PACKS } from '../../src/brand-compat.mjs';
import { link, lstat, mkdir, readdir, readFile, rename, rmdir, stat, unlink } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { writeAtomic } from './atomic.mjs';
import { HttpError } from './http.mjs';
import { libraryPath, libraryRoot } from './saved.mjs';
import { moveAssetCatalog } from './asset-library.mjs';
import { shelfMoved } from './library-places.mjs';

/** The folder of the library the packs are in. */
export const PACKS = 'Promptcut Packs';
const PACK_FOLDERS = [PACKS, LEGACY_PACKS];
const PLAN = '.promptcut-packs-migration.json';
/** @type {Map<string, Promise<void>>} */
const migrations = new Map();

/** Move complete pack folders, including their metadata and sidecars. A collision gets a separate name. */
export async function migrateSavedPacks(root = '') {
  root ||= await libraryRoot();
  let started = migrations.get(root);
  if (!started) {
    started = migrate(root).finally(() => migrations.delete(root));
    migrations.set(root, started);
  }
  await started;
}

/** @param {string} root */
async function migrate(root) {
  const legacy = join(root, LEGACY_PACKS);
  const current = join(root, PACKS);
  const journal = join(root, PLAN);
  const exists = async (/** @type {string} */ path) => lstat(path).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  /** @type {[string, string][]} */
  let plan;
  const pending = await exists(journal);
  if (pending) {
    if (!pending.isFile()) throw new HttpError(409, 'The pack migration record must be a regular file.');
    plan = JSON.parse(await readFile(journal, 'utf8'));
  } else {
    if (!(await exists(legacy))?.isDirectory()) return;
    await mkdir(current, { recursive: true });
    if (!(await exists(current))?.isDirectory()) throw new HttpError(409, 'Choose a regular folder for Promptcut Packs.');
    const names = await readdir(legacy, { withFileTypes: true });
    const reserved = new Set((await readdir(current)).map((name) => name.normalize('NFC').toLowerCase()));
    plan = names.map((entry) => {
      const ext = entry.isDirectory() ? '' : extname(entry.name);
      const stem = ext ? entry.name.slice(0, -ext.length) : entry.name;
      let name = entry.name;
      for (let n = 2; reserved.has(name.normalize('NFC').toLowerCase()); n++) name = `${stem} ${n}${ext}`;
      reserved.add(name.normalize('NFC').toLowerCase());
      return [entry.name, name];
    });
    // Keep the destinations across a restart so identities and credit links can be repaired after a partial move.
    await writeAtomic(journal, JSON.stringify(plan), { mode: 0o600 });
  }
  if (!(await exists(current))?.isDirectory() || (await exists(legacy))?.isSymbolicLink()) {
    throw new HttpError(409, 'Choose a regular folder for Promptcut Packs.');
  }
  const credits = join(root, 'CREDITS.md');
  const creditInfo = await exists(credits);
  const original = creditInfo?.isFile() ? await readFile(credits, 'utf8') : null;
  let updated = original;
  if (!Array.isArray(plan) || plan.some((entry) => !Array.isArray(entry) || entry.length !== 2
    || entry.some((name) => typeof name !== 'string' || !name || /[/\\]/.test(name) || name === '.' || name === '..'))) {
    throw new HttpError(409, 'The pack migration record contains an invalid file name.');
  }
  for (const [before, after] of plan) {
    const from = join(legacy, before), to = join(current, after);
    const source = await exists(from), target = await exists(to);
    if (source) {
      if (target && (target.ino !== source.ino || target.dev !== source.dev)) {
        throw new HttpError(409, `The pack destination “${after}” is already in use.`);
      }
      if (source.isDirectory()) await rename(from, to);
      else {
        if (!target) await link(from, to);
        await unlink(from);
      }
    } else if (!target) {
      throw new HttpError(409, `The pack “${before}” could not be found.`);
    }
    const oldPath = `${LEGACY_PACKS}/${before}`, newPath = `${PACKS}/${after}`;
    await moveAssetCatalog(libraryPath(oldPath), libraryPath(newPath));
    shelfMoved(libraryPath(oldPath), libraryPath(newPath));
    updated = updated?.replaceAll(oldPath + '/', newPath + '/')
      .replaceAll(encodeURI(oldPath) + '/', encodeURI(newPath) + '/') ?? null;
  }
  await moveAssetCatalog(libraryPath(LEGACY_PACKS), libraryPath(PACKS));
  shelfMoved(libraryPath(LEGACY_PACKS), libraryPath(PACKS));
  if (updated !== null) {
    updated = updated.replaceAll(LEGACY_PACKS, PACKS).replaceAll(encodeURI(LEGACY_PACKS), encodeURI(PACKS));
    if (updated !== original) await writeAtomic(credits, updated, { mode: creditInfo?.mode });
  }
  if (await exists(legacy)) await rmdir(legacy);
  await unlink(journal);
}
const META = '.pack.json';
/** The kinds a pack of one's own can be: every kind of the chat's Assets but the voices (a voice is cloned, not filed). */
export const OWN_KINDS = ['media', 'filter', 'music', 'template', 'sound', 'text', 'sticker', 'effect', 'transition'];
const LANGUAGES = ['en', 'zh-CN', 'ja', 'ko', 'es'];
/* a pack's things: pictures, films, sounds; a page (a template, an effect, a transition, a text's motion); a look (a LUT) */
const MEDIA = /\.(mp4|mov|m4v|webm|mkv|png|jpe?g|gif|webp|avif|svg|bmp|mp3|wav|m4a|aac|flac|ogg|opus|html?|cube|3dl)$/i;

const clean = (/** @type {unknown} */ text) => String(text ?? '').trim().replace(/\s+/g, ' ').slice(0, 60);
/** A folder's name from a pack's: what a file system takes, never hidden. */
const folderName = (/** @type {string} */ name) => clean(name).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').replace(/^\.+/, '').trim() || 'Pack';

async function readMeta(/** @type {string} */ dir) {
  try { return JSON.parse(await readFile(join(dir, META), 'utf8')); } catch { return null; }
}

/** The media files under a folder, any depth (its hidden ones left out), by their paths from it. */
async function filesUnder(/** @type {string} */ dir, rel = '') {
  /** @type {string[]} */
  const found = [];
  const entries = await readdir(join(dir, rel), { withFileTypes: true }).catch(() => []);
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name.startsWith('.')) continue;
    const path = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) found.push(...await filesUnder(dir, path));
    else if (MEDIA.test(entry.name)) found.push(path);
  }
  return found;
}

/** A pack named by its folder: one of the packs', and there. */
async function packDir(/** @type {unknown} */ id) {
  if (typeof id !== 'string' || !id || id.includes('/') || id.includes('\\') || id.startsWith('.')) throw new HttpError(400, 'Name the pack.');
  const library = await libraryRoot();
  await migrateSavedPacks(library);
  for (const folder of PACK_FOLDERS) {
    const dir = join(library, folder, id);
    if (await readMeta(dir)) return dir;
  }
  throw new HttpError(404, 'No such pack.');
}

/** Every pack of the person's own: what it is, where, how much it holds, its parts, its first file (its cover). */
export async function ownPacks() {
  const library = await libraryRoot();
  await migrateSavedPacks(library);
  const packs = [];
  const found = new Set();
  for (const folder of PACK_FOLDERS) {
    const root = join(library, folder);
    const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const dir = join(root, entry.name);
      const meta = await readMeta(dir);
      if (!meta || found.has(entry.name)) continue;
      found.add(entry.name);
      const files = await filesUnder(dir);
      const parts = (await readdir(dir, { withFileTypes: true }).catch(() => [])).filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name).sort((a, b) => a.localeCompare(b));
      const at = `saved/${folder}/${entry.name}`;
      packs.push({
        id: entry.name, path: at, name: meta.name ?? {}, about: meta.about ?? '', kind: OWN_KINDS.includes(meta.kind) ? meta.kind : 'media',
        version: Number(meta.version) || 1, count: files.length, cover: files[0] ? `${at}/${files[0]}` : null, parts, createdAt: meta.createdAt ?? '',
      });
    }
  }
  packs.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)) || a.id.localeCompare(b.id));
  return { packs };
}

/** A pack made (`create`: its name and kind; answered with its folder), or renamed (`rename`). */
export async function editOwnPack(/** @type {unknown} */ body) {
  const { op, id, name, kind } = /** @type {{ op?: unknown, id?: unknown, name?: unknown, kind?: unknown }} */ (body ?? {});
  if (op === 'create') {
    if (typeof kind !== 'string' || !OWN_KINDS.includes(kind)) throw new HttpError(400, 'Say what kind of things the pack holds.');
    const library = await libraryRoot();
    await migrateSavedPacks(library);
    const root = join(library, PACKS);
    const legacy = new Set(await readdir(join(library, PACK_FOLDERS[1])).catch(() => []));
    await mkdir(root, { recursive: true });
    const base = folderName(String(name ?? ''));
    let folder = base;
    for (let n = 2; legacy.has(folder) || await stat(join(root, folder)).catch(() => null); n += 1) folder = `${base} ${n}`;
    await mkdir(join(root, folder));
    const text = clean(name) || folder;
    /* the Community's pack fields (its schema's), and what it holds */
    const meta = {
      name: Object.fromEntries(LANGUAGES.map((lang) => [lang, text])), about: '', by: '', license: 'CC0-1.0', version: 1, items: [],
      kind, createdAt: new Date().toISOString(),
    };
    await writeAtomic(join(root, folder, META), `${JSON.stringify(meta, null, 2)}\n`);
    return { id: folder, path: `saved/${PACKS}/${folder}` };
  }
  if (op === 'rename') {
    const dir = await packDir(id);
    const text = clean(name);
    if (!text) throw new HttpError(400, 'Give the pack a name.');
    const meta = await readMeta(dir);
    meta.name = Object.fromEntries(LANGUAGES.map((lang) => [lang, text]));
    meta.version = (Number(meta.version) || 1) + 1;
    await writeAtomic(join(dir, META), `${JSON.stringify(meta, null, 2)}\n`);
    return { id };
  }
  throw new HttpError(400, 'Say what to do with the pack.');
}
