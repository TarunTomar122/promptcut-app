// @ts-check
/**
 * Sound effects from Openverse (openverse.org: millions of free sounds, no key): searched by word, each downloaded and
 * listened to (sfx-listen), the fit ones kept in the project under assets/audio/sfx/ with a `.source.json` beside
 * each, so the credit goes with it into every film that uses it. CC0 and CC BY only, unless asked otherwise; never a
 * non-commercial or no-derivatives licence (an effect is always trimmed and mixed).
 */
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, extname, join } from 'node:path';
import { fetchPublic } from 'promptcut/kernel/public-network';
import { downloadAudio, freshAssetName, readAssetSource, restrictions, saveSourcedAssets, SOURCE_SUFFIX } from 'promptcut/kernel/server/asset-sources';
import { listenSfx } from './sfx-listen.mjs';
import { mediaFacts } from '../lib/host.mjs';

export const FOUND_DIR = 'assets/audio/sfx';
const API = 'https://api.openverse.org/v1/audio/';
const LONGEST_MS = 8000;

/** @typedef {{ source_url: string, page_url: string | null, title: string | null, author: string | null, license: string,
 *   license_url: string | null, attribution: string | null, durationMs: number | null, id: string | null }} AudioHit */

const text = (/** @type {unknown} */ value) => (typeof value === 'string' && value.trim() ? value.trim() : null);

/** What a licence's own page must be for each code kept: a result whose code and page disagree is not plainly that licence. */
const LICENSE_PAGES = /** @type {Record<string, RegExp>} */ ({
  cc0: /^https?:\/\/creativecommons\.org\/publicdomain\/zero\/1\.0\/?$/i,
  by: /^https?:\/\/creativecommons\.org\/licenses\/by\/[\d.]+\/?$/i,
  'by-sa': /^https?:\/\/creativecommons\.org\/licenses\/by-sa\/[\d.]+\/?$/i,
});

/**
 * Openverse's audio results as hits: those with a file and a licence the film may use. `licenses`: the Openverse
 * licence codes kept (CC0 and CC BY by default); a non-commercial or no-derivatives one never, nor a share-alike one
 * unless asked for, nor one whose licence page says another licence than its code. Longer than eight seconds (as
 * Openverse says; the file itself is measured once it is here) is not an effect.
 * @param {any} data @param {{ licenses?: string[] }} [options] @returns {AudioHit[]}
 */
export function openverseAudioHits(data, { licenses = ['cc0', 'by'] } = {}) {
  return (Array.isArray(data?.results) ? data.results : []).flatMap((/** @type {any} */ hit) => {
    const code = String(hit?.license ?? '').toLowerCase();
    if (!text(hit?.url) || !licenses.includes(code)) return [];
    const license = code === 'cc0' ? 'CC0 1.0' : ['CC', code.toUpperCase(), text(hit.license_version)].filter(Boolean).join(' ');
    const page = text(hit.license_url);
    if (page && !LICENSE_PAGES[code]?.test(page)) return [];
    const { nc, nd, sa } = restrictions({ license, license_url: page ?? undefined });
    if (nc || nd || (sa && !licenses.includes('by-sa'))) return [];
    const durationMs = Number.isFinite(hit.duration) ? hit.duration : null;
    if (durationMs != null && durationMs > LONGEST_MS) return [];
    const title = text(hit.title), author = text(hit.creator);
    return [{
      id: text(hit.id), source_url: hit.url, page_url: text(hit.foreign_landing_url), title, author, license,
      license_url: text(hit.license_url), durationMs,
      attribution: text(hit.attribution) ?? (title ? `"${title}"${author ? ` by ${author}` : ''}, ${license}, via Openverse` : null),
    }];
  });
}

/** @param {string} url @param {AbortSignal} [signal] */
export async function publicJson(url, signal) {
  const { bytes } = await fetchPublic(url, { limit: 4 << 20, signal, accept: 'application/json' });
  try { return JSON.parse(bytes.toString()); } catch { throw new Error('Openverse did not answer with JSON.'); }
}

/**
 * Search Openverse for `term`, download the first few hits, listen to each and keep up to `n` fit ones in the project.
 * Returns what was kept (each by its sound ID, to use with sound-sfx) and what was turned down, and why.
 * @param {string} root
 * @param {{ term: string, n?: number, kind?: string, allowSa?: boolean, signal?: AbortSignal,
 *   json?: (url: string, signal?: AbortSignal) => Promise<any>, download?: typeof downloadAudio }} input
 */
export async function findOnline(root, { term, n = 3, kind, allowSa = false, signal, json = publicJson, download = downloadAudio }) {
  const query = String(term ?? '').trim();
  if (!query) throw new Error('Say what sound to look for, such as "whoosh".');
  const want = Math.max(1, Math.min(8, Math.round(n)));
  const params = new URLSearchParams({ q: query, license: allowSa ? 'cc0,by,by-sa' : 'cc0,by', page_size: '20', mature: 'false' });
  const data = await json(`${API}?${params}`, signal);
  const hits = openverseAudioHits(data, { licenses: allowSa ? ['cc0', 'by', 'by-sa'] : ['cc0', 'by'] });
  const kept = [], turned = [];
  const temp = await mkdtemp(join(tmpdir(), 'promptcut-sfx-find-'));
  try {
    for (const hit of hits) {
      if (kept.length >= want || turned.length >= want * 3) break;
      signal?.throwIfAborted();
      let got;
      try { got = await download(hit.source_url, { signal }); }
      catch (error) {
        signal?.throwIfAborted();
        turned.push({ title: hit.title, why: `could not download (${error instanceof Error ? error.message : String(error)})` });
        continue;
      }
      const file = join(temp, `${kept.length + turned.length}.${got.ext}`);
      await writeFile(file, got.bytes);
      /* its length measured, not taken from Openverse's word for it */
      const seconds = (await mediaFacts(file).catch(() => null))?.duration;
      if (!(seconds > 0)) { turned.push({ title: hit.title, why: 'could not be played' }); continue; }
      if (seconds > LONGEST_MS / 1000) { turned.push({ title: hit.title, why: 'too long for an effect' }); continue; }
      let heard;
      try { heard = await listenSfx(file, { name: hit.title ?? query }); }
      catch { turned.push({ title: hit.title, why: 'could not be played' }); continue; }
      if (heard.problem) { turned.push({ title: hit.title, why: heard.problem }); continue; }
      if (kind && heard.kind !== kind) { turned.push({ title: hit.title, why: `sounds like a ${heard.kind}, not a ${kind}` }); continue; }
      const name = `${freshAssetName(hit.title ?? query)}.${got.ext}`;
      const path = `${FOUND_DIR}/${name}`;
      const [saved] = await saveSourcedAssets(root, [{ path, bytes: got.bytes, source: {
        provider: 'openverse', kind: 'sfx', query, source_url: hit.source_url, page_url: hit.page_url ?? undefined,
        title: hit.title ?? undefined, author: hit.author ?? undefined, license: hit.license, license_url: hit.license_url ?? undefined,
        attribution: hit.attribution ?? undefined,
      } }]);
      kept.push({ id: foundId(path), title: hit.title, kind: heard.kind, length: heard.features.end - heard.features.lead,
        credit: saved.source.attribution, license: saved.source.license });
    }
  } finally { await rm(temp, { recursive: true, force: true }); }
  if (!hits.length) return { term: query, kept, turned, note: `Openverse has no free sound effect for "${query}". Try a plainer word.` };
  return { term: query, kept, turned, ...(kept.length ? {} : { note: 'None of these sounded right. Try other words.' }) };
}

/** A found sound's ID: `found/` and its file name. @param {string} path */
export const foundId = (path) => `found/${basename(path)}`;

/** The sounds found online and kept in a project, as sound library entries (with their credits). @param {string} root */
export async function foundSounds(root) {
  const dir = join(root, FOUND_DIR);
  const names = await readdir(dir).catch(() => /** @type {string[]} */ ([]));
  const result = [];
  for (const name of names.sort()) {
    if (name.startsWith('.') || name.endsWith(SOURCE_SUFFIX) || /^sfx-[0-9a-f-]{12}\.wav$/.test(name)) continue;
    const source = await readAssetSource(join(dir, name + SOURCE_SUFFIX));
    if (!source || source.kind !== 'sfx' || !source.source_url || !source.license || source.license === 'unknown') continue;
    result.push({ id: foundId(name), file: join(dir, name), title: source.title ?? basename(name, extname(name)),
      tags: [source.query].filter(Boolean), found: true, source: { ...source, kind: 'audio' } });
  }
  return result;
}
