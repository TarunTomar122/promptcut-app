// @ts-check
/** Bundled assets and local library preferences. */
import { appEnv, currentLibraryPath } from '../../src/brand-compat.mjs';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, normalize, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setSharedPref, sharedHome, sharedPref } from '../../src/locations.mjs';
import { SKILL_UID } from '../../src/skills.mjs';
import { ownVoiceKeys } from './voice-store.mjs';


/** What a path names the library by (`promptcut/<id>`), as `saved/` names Saved. */
export const BUILT_IN = 'promptcut';

/** The library's folder. */
export const builtInRoot = () => appEnv.PROMPTCUT_BUILT_IN_LIBRARY || fileURLToPath(new URL('../../library', import.meta.url));

/** A place in the library. */
const SAFE_PLACE = /^[\w.-]+(?:\/[\w.-]+)*$/;

/** The cache for models already present on this computer. */
export const libraryCache = () => appEnv.PROMPTCUT_LIBRARY_CACHE || join(sharedHome(), 'library');

/**
 * A place under one of the library's folders, as a path: never one that leaves it (`..`, an absolute path, a link out
 * of it). Not files.mjs's `inside`, whose project rules (and what it loads) a search has no need of.
 * @param {string} root @param {string} rel
 */
function inside(root, rel) {
  if (!rel || rel.includes('\0')) throw new Error('which file?');
  const at = resolve(root, normalize(rel.split('/').join(sep)));
  const back = relative(root, at);
  const out = (/** @type {string} */ path) => !path || path === '..' || path.startsWith(`..${sep}`) || isAbsolute(path);
  if (out(back) || (existsSync(at) && out(relative(realpathSync(root), realpathSync(at))))) throw new Error(`${rel} is not in the library`);
  return at;
}

/** A place of the library on this computer: in the package, else among the fetched ones; null for neither. */
function located(/** @type {string} */ rel) {
  for (const root of [builtInRoot(), libraryCache()]) {
    let at;
    try { at = inside(root, rel); } catch { return null; }
    if (existsSync(at)) {
      /* A failed bundle stays resumable, but is not offered as complete. Older complete caches need no marker. */
      if (root === libraryCache() && statSync(at).isDirectory() && existsSync(join(at, '.partial'))) continue;
      return at;
    }
  }
  return null;
}

/** A library path already on this computer. */
export async function fetchLibrary(/** @type {unknown} */ rel) {
  if (typeof rel !== 'string' || !SAFE_PLACE.test(rel) || rel.split('/').some((part) => part === '..' || part === '.')) return null;
  return located(rel);
}

/** @type {Map<string, { mtime: number, value: unknown }>} */
const kept = new Map();

/** A JSON file of the library as it is (`empty` when there is none); read again when it changes. @param {string} name @param {unknown} empty */
function read(name, empty) {
  const file = join(builtInRoot(), name);
  if (!existsSync(file)) return empty;
  const mtime = statSync(file).mtimeMs;
  const was = kept.get(file);
  if (was?.mtime === mtime) return was.value;
  const value = JSON.parse(readFileSync(file, 'utf8'));
  kept.set(file, { mtime, value });
  return value;
}

/** @typedef {{ id: string, name: Record<string, string>, cid?: string, source?: { url?: string }, cat: string, group: string, kind: string, src?: string, lut?: string, sample?: string, music?: string, credit?: string, license?: string }} LibraryItem */

/** @type {{ source: unknown, index: { version: number, groups: Record<string, { id: string, name: Record<string, string> }[]>, items: LibraryItem[], packs: [], starter: [] } } | null} */
let localIndex = null;

/** The catalog of assets that are part of this installation. */
export function libraryIndex() {
  const own = /** @type {{ version: number, groups?: Record<string, { id: string, name: Record<string, string> }[]>, items: LibraryItem[] }} */ (
    read('index.json', { version: 1, groups: {}, items: [] })
  );
  if (localIndex?.source === own) return localIndex.index;
  const root = builtInRoot();
  const hasFile = (/** @type {string} */ name) => {
    try { return statSync(inside(root, name), { throwIfNoEntry: false })?.isFile() === true; } catch { return false; }
  };
  const items = own.items.filter((item) => {
    if (item.kind === 'page' && (!item.src || !hasFile(`${item.id}/saved.json`) || !hasFile(`${item.id}/files/${item.src}`))) return false;
    if (item.kind === 'sound' && !hasFile(item.id)) return false;
    if (item.kind === 'look' && !item.lut) return false;
    return [item.lut, item.sample, item.music].every((file) => !file || hasFile(file));
  }).map((item) => item.kind === 'textmotion' ? { slot: item.group, ...item } : item);
  const used = new Set(items.map((item) => `${item.cat}/${item.group}`));
  const groups = Object.fromEntries(Object.entries(own.groups ?? {}).map(([cat, rows]) => [
    cat, rows.filter((group) => used.has(`${cat}/${group.id}`)),
  ]));
  const index = { ...own, groups, items, packs: /** @type {[]} */ ([]), starter: /** @type {[]} */ ([]) };
  localIndex = { source: own, index };
  return index;
}

/** @param {unknown} id */
export function resolveLibraryId(id) {
  return typeof id === 'string' && libraryIndex().items.some((item) => item.id === id) ? id : null;
}

/** Looks shipped before the current eight, by the look that took each one's place (a project or recipe naming one keeps working). */
/** @type {Readonly<Record<string, string>>} */
export const LEGACY_LOOKS = Object.freeze({ 'warm-film': 'golden-room', 'pastel-film': 'portra-film', 'clean-bright': 'clean-natural', moody: 'moody-night', mono: 'classic-chrome' });

/** A shipped LUT look by slug or catalog id. Resolve only against the bundled index and files.
 * @param {string} id
 */
export function bundledLook(id) {
  const named = currentLibraryPath(id).replace(/^(?:promptcut\/)?luts\//, '');
  const slug = Object.hasOwn(LEGACY_LOOKS, named) ? LEGACY_LOOKS[named] : named;
  if (!/^[a-z0-9-]+$/.test(slug)) return null;
  const own = /** @type {{ items: { id: string, kind: string, lut?: string, strength?: number }[] }} */ (read('index.json', { items: [] }));
  const item = own.items.find((it) => it.id === `luts/${slug}` && it.kind === 'look');
  if (!item || item.lut !== `luts/${slug}.cube`) return null;
  const path = inside(builtInRoot(), item.lut);
  return existsSync(path) ? { path, slug, strength: item.strength ?? 100 } : null;
}

/** Absolute path of a shipped .cube, or null for an unknown look. @param {string} id */
export const bundledLut = (id) => bundledLook(id)?.path ?? null;

/** Memoized `libraryVoices()` keyed by the cached `voices.json` object reference. */
let voicesCache = /** @type {{ catalog: unknown, root: string, result: { version: number, providers: { id: string }[], voices: { provider: string, id: string, sample?: string }[] } } | null} */ (null);

/** The voices as library/voices.json has them: the services (each with its voice-over models) and their voices. */
export function libraryVoices() {
  const catalog = /** @type {{ version: number, providers: { id: string }[], voices: { provider: string, id: string, sample?: string }[] }} */ (
    read('voices.json', { version: 1, providers: [], voices: [] })
  );
  const root = builtInRoot();
  if (voicesCache && voicesCache.catalog === catalog && voicesCache.root === root) return voicesCache.result;
  const voices = catalog.voices.filter((voice) => {
    if (!voice.sample) return false;
    try { return statSync(inside(root, voice.sample), { throwIfNoEntry: false })?.isFile() === true; } catch { return false; }
  });
  const providers = new Set(voices.map((voice) => voice.provider));
  const result = { ...catalog, voices, providers: catalog.providers.filter((provider) => providers.has(provider.id)) };
  voicesCache = { catalog, root, result };
  return result;
}

/**
 * The voices with those the services add of their own (contract.mjs `libraryVoices`: Doubao's podcast pairs, `pair`,
 * its two `members`): a pair's id is its two voices' ("a+b"), as `promptcut get tts --voice` takes it.
 * @param {{ voices: object[] }} voices @param {readonly { libraryVoices?: () => Record<string, unknown>[] }[]} services
 */
export function withPairs(voices, services) {
  return { ...voices, voices: [...voices.voices, ...services.flatMap((p) => p.libraryVoices?.() ?? []).filter((voice) => typeof voice.sample === 'string' && libraryFile(voice.sample))] };
}

/** A voice's id among the starred things: `voice:<service>/<its id there>`. */
export const voiceKey = (/** @type {{ provider: string, id: string }} */ v) => `voice:${v.provider}/${v.id}`;

/** Every id a star can be on: the index's things and the voices. */
function starrable() {
  return new Set([
    ...(/** @type {{ items: { id: string }[] }} */ (libraryIndex())).items.map((item) => item.id),
    ...(/** @type {{ voices: { provider: string, id: string }[] }} */ (libraryVoices())).voices.map(voiceKey),
    ...ownVoiceKeys(),
  ]);
}

/** A file of the library on this computer by its place there (a poster, a preview, a page, a sound), or null when there is none. */
export function libraryFile(/** @type {unknown} */ rel) {
  if (typeof rel !== 'string' || !rel) return null;
  const file = located(rel);
  return file && statSync(file).isFile() ? file : null;
}

/** A still of a bundled effect for the drawer. Its transparent page sits over the current
 * project frame. Use the same frame hook as the film, without starting the standalone loop. */
export function effectTile(/** @type {string} */ html) {
  const hold = `<script>
window.filmHost = true;
window.addEventListener('load', () => {
  window.film?.frame?.(1.25);
  for (const animation of document.getAnimations()) {
    animation.currentTime = 1250;
    animation.pause();
  }
}, { once: true });
</script>`;
  return html.replace(/<head\b[^>]*>/i, tag => tag + hold);
}

/** Where the starred things are kept in the shared prefs.json. */
const FAVORITES = 'libraryFavorites';

/** A file of the person's own library starred: by its identity there (asset-library.mjs), so it stays starred as it moves. */
export const SAVED_STAR = /^saved:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Keep skill stars by UID so they survive going offline or moving between Installed and Discover. */
function favoriteIds(/** @type {unknown} */ ids) {
  if (!Array.isArray(ids)) return [];
  const known = starrable();
  return [...new Set(ids.filter((id) => typeof id === 'string' && (known.has(id) || SAVED_STAR.test(id) || (id.startsWith('skill:') && SKILL_UID.test(id.slice(6))))))].map(String);
}

export function libraryFavorites() {
  return favoriteIds(sharedPref(FAVORITES));
}

export function setLibraryFavorites(/** @type {unknown} */ ids) {
  const next = favoriteIds(ids);
  setSharedPref(FAVORITES, next);
  return next;
}
