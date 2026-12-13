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
import { keepHeard, listenSfx } from './sfx-listen.mjs';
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
});
/** Whether a licence is plainly CC0 or CC BY: its code one of them, its page (when there is one) that licence's. */
const plainly = (/** @type {string} */ code, /** @type {string | null | undefined} */ page) => Object.hasOwn(LICENSE_PAGES, code) && (!page || LICENSE_PAGES[code].test(page));

/**
 * Openverse's audio results as hits: those with a file and plainly CC0 or CC BY (code and licence page agreeing; never
 * share-alike, non-commercial or no-derivatives). Longer than eight seconds (as Openverse says; the file itself is
 * measured once it is here) is not an effect.
 * @param {any} data @returns {AudioHit[]}
 */
export function openverseAudioHits(data) {
  return (Array.isArray(data?.results) ? data.results : []).flatMap((/** @type {any} */ hit) => {
    const code = String(hit?.license ?? '').toLowerCase();
    const page = text(hit.license_url);
    if (!text(hit?.url) || !plainly(code, page)) return [];
    const license = code === 'cc0' ? 'CC0 1.0' : ['CC', code.toUpperCase(), text(hit.license_version)].filter(Boolean).join(' ');
    const { nc, nd, sa } = restrictions({ license, license_url: page ?? undefined });
    if (nc || nd || sa) return [];
    const durationMs = Number.isFinite(hit.duration) ? hit.duration : null;
    if (durationMs != null && durationMs > LONGEST_MS) return [];
    const title = text(hit.title), author = text(hit.creator);
    return [{
      id: text(hit.id), source_url: hit.url, page_url: text(hit.foreign_landing_url), title, author, license, license_url: page, durationMs,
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
 * Search Openverse for `term` and go through its page of results until `n` fit ones are kept in the project: each
 * downloaded, measured and listened to. One found before (the same file) is not downloaded again; it is said as kept.
 * Returns what was kept (each by its sound ID, to use with sound-sfx) and what was turned down, and why.
 * @param {string} root
 * @param {{ term: string, n?: number, kind?: string, signal?: AbortSignal,
 *   json?: (url: string, signal?: AbortSignal) => Promise<any>, download?: typeof downloadAudio }} input
 */
export async function findOnline(root, { term, n = 3, kind, signal, json = publicJson, download = downloadAudio }) {
  const query = String(term ?? '').trim();
  if (!query) throw new Error('Say what sound to look for, such as "whoosh".');
  const want = Math.max(1, Math.min(8, Math.round(n)));
  const params = new URLSearchParams({ q: query, license: 'cc0,by', page_size: '20', mature: 'false' });
  const hits = openverseAudioHits(await json(`${API}?${params}`, signal));
  /* a source record keeps an address without its query: compared the same way */
  const bare = (/** @type {string} */ url) => { try { const u = new URL(url); u.search = ''; u.hash = ''; return u.href; } catch { return url; } };
  const known = new Map((await foundSounds(root)).flatMap(({ id, file, title, source }) =>
    source.source_url ? [[bare(source.source_url), { id, file, title, source }]] : []));
  const kept = [], turned = [];
  const temp = await mkdtemp(join(tmpdir(), 'promptcut-sfx-find-'));
  try {
    for (const hit of hits) {
      if (kept.length >= want) break;
      signal?.throwIfAborted();
      const there = known.get(bare(hit.source_url));
      if (there) {
        const sounds = kind ? (await listenSfx(there.file, { root, name: there.title, signal })).kind : null;
        if (sounds && sounds !== kind) turned.push({ title: there.title, why: `sounds like a ${sounds}, not a ${kind}` });
        else kept.push({ id: there.id, title: there.title, credit: there.source.attribution, license: there.source.license, already: true });
        continue;
      }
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
      const seconds = (await mediaFacts(file).catch(() => null))?.duration ?? 0;
      if (!(seconds > 0)) { turned.push({ title: hit.title, why: 'could not be played' }); continue; }
      if (seconds > LONGEST_MS / 1000) { turned.push({ title: hit.title, why: 'too long for an effect' }); continue; }
      let heard;
      try { heard = await listenSfx(file, { root, name: hit.title ?? query, signal }); }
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
      /* the same file twice in one page of results: kept once */
      known.set(bare(hit.source_url), { id: foundId(path), file: join(root, path), title: hit.title ?? basename(name, extname(name)), source: saved.source });
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
    await keepHeard(root);
  }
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
    /* kept by an earlier version under a licence no longer taken (share-alike): left out, by the same check as a search */
    const code = /^cc0\b/i.test(source?.license ?? '') ? 'cc0' : /^cc by(?: [\d.]+)?$/i.test(source?.license?.trim() ?? '') ? 'by' : '';
    if (!source || source.kind !== 'sfx' || !source.source_url || !plainly(code, source.license_url)) continue;
    result.push({ id: foundId(name), file: join(dir, name), title: source.title ?? basename(name, extname(name)),
      tags: [source.query].filter(Boolean), found: true, source: { ...source, kind: 'audio' } });
  }
  return result;
}
