/**
 * Archive footage for the Launch film, from the Internet Archive: films searched (advancedsearch), their files listed
 * (metadata), a small derivative downloaded into the project's cache, and only the seconds a shot needs cut out of it
 * into the project's assets/archive/, each with its `.source.json` beside it (who made it, where it is from, its
 * licence) for the film's credits.
 *
 * Only films whose licence says public domain or a Creative Commons licence that allows commercial use and changes are
 * taken (CC0, the Public Domain Mark, CC BY, CC BY-SA), and only from collections whose licences are kept by the
 * archive rather than asserted by whoever uploaded them: the Prelinger Archives first, US government films and NASA's
 * after. Searches and downloads are keyless; the person's archive keys are read (from their files, at the moment one is
 * needed) only when a file answers that it needs a sign-in, and never written anywhere.
 *
 * Polite: a few requests at a time, a User-Agent that says what is asking, every download cached.
 *
 * Every shot cut is also kept in the person's Saved library, `Archive footage/<film>/<shot>.mp4` with its `.source.json`
 * (keepFootage), so the Library shows all the archive footage of every film in one place.
 */
import { constants, createWriteStream } from 'node:fs';
import { copyFile, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { savedLibrary } from 'promptcut/plugin-server';
import { ffmpeg } from './sheet.mjs';

export const ARCHIVE = 'https://archive.org';
export const USER_AGENT = 'Promptcut/0.5 (video editor; archive footage search)';
/** The collections searched, in order: the first is preferred. */
export const COLLECTIONS = Object.freeze(['prelinger', 'nasa', 'FedFlix']);
/**
 * Collections of US federal government films, public domain in the US though the archive states no licence for most of
 * their items: taken as public domain, with a warning in the credits to check for material of others in them.
 */
const GOVERNMENT = new Set(['nasa', 'FedFlix']);
const GOVERNMENT_LICENSE = 'Public Domain (US government work)';
const FIELDS = ['identifier', 'title', 'year', 'licenseurl', 'collection', 'creator', 'downloads', 'subject'];
/* films about war, weapons or hate are left out whatever they show: their shots are not a launch film's */
export const UNFIT = /\b(war|wartime|weapons?|atomic|nuclear|bombs?|bombing|army|navy|naval|military|combat|propaganda|nazi|hitler|soldiers?|troops|battle|missiles?|civil defense|racis\w*|execution|crime|drugs?|venereal|surgery)\b/i;
const CACHE = '.promptcut/cache/archive';
/** The largest small derivative downloaded whole (bytes): of a longer film only a stretch is read. */
const WHOLE_BYTES = 16 << 20;
/* the person's archive keys: files they name (each holding one value), read only when an item needs a sign-in */
const KEY_FILES = {
  access: process.env.PROMPTCUT_ARCHIVE_ACCESS_FILE || null,
  secret: process.env.PROMPTCUT_ARCHIVE_SECRET_FILE || null,
};

/** A few at a time: the archive is shared. */
function limiter(most) {
  let active = 0;
  const waiting = [];
  const next = () => { if (active < most && waiting.length) { active++; waiting.shift()(); } };
  return async (work) => {
    await new Promise((resolve) => { waiting.push(resolve); next(); });
    try { return await work(); } finally { active--; next(); }
  };
}
const polite = limiter(3);
const downloads = limiter(2);

/**
 * What a licence URL allows: its name for the credits, or null when it is not one taken by default (no licence, a
 * non-commercial or no-derivatives one, anything else). `nonCommercial` also takes CC BY-NC(-SA) when the person says so.
 */
export function licenseOf(url, { nonCommercial = false } = {}) {
  const u = String(url ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/+$/, '');
  if (!u.startsWith('creativecommons.org/')) return null;
  if (/^creativecommons\.org\/licenses\/publicdomain/.test(u)) return 'Public Domain';
  if (/^creativecommons\.org\/publicdomain\/mark/.test(u)) return 'Public Domain Mark 1.0';
  if (/^creativecommons\.org\/publicdomain\/zero/.test(u)) return 'CC0 1.0';
  const cc = /^creativecommons\.org\/licenses\/(by(?:-nc)?(?:-sa)?|by-nc-nd|by-nd)\/([\d.]+)/.exec(u);
  if (!cc) return null;
  const [, kind, version] = cc;
  if (kind.includes('nd')) return null;
  if (kind.includes('nc') && !nonCommercial) return null;
  return `CC ${kind.toUpperCase()} ${version}`;
}

/** Search terms made safe for the archive's query language: words only, joined as alternatives. */
export function queryTerms(terms) {
  const list = (Array.isArray(terms) ? terms : [terms]).map((t) => String(t ?? '').toLowerCase().replace(/[^\p{L}\p{N}\s-]+/gu, ' ').replace(/\s+/g, ' ').trim())
    .filter(Boolean).slice(0, 8);
  return list.map((t) => (t.includes(' ') ? `"${t}"` : t)).join(' OR ');
}

/**
 * The advancedsearch URL for films about `terms` in `collection`, most watched first: films whose title or subjects
 * name them (`named`, which finds films that show the thing), or any that mention them (`any`).
 */
export function searchUrl(terms, { collection = 'prelinger', rows = 12, page = 1, scope = 'named' } = {}) {
  const words = queryTerms(terms);
  const about = scope === 'named' ? `(title:(${words}) OR subject:(${words}))` : `(${words})`;
  const q = `${about} AND mediatype:(movies) AND collection:(${collection})`;
  const params = new URLSearchParams({ q, rows: String(rows), page: String(page), output: 'json' });
  for (const field of FIELDS) params.append('fl[]', field);
  params.append('sort[]', 'downloads desc');
  return `${ARCHIVE}/advancedsearch.php?${params}`;
}

async function readKeys() {
  if (!KEY_FILES.access || !KEY_FILES.secret) return null;
  const [access, secret] = await Promise.all([readFile(KEY_FILES.access, 'utf8'), readFile(KEY_FILES.secret, 'utf8')]);
  return `LOW ${access.trim()}:${secret.trim()}`;
}

/** A request to the archive: politely, and once more signed in when it answers that it needs that. */
export async function archiveFetch(url, { fetch = globalThis.fetch, signal, keys = readKeys } = {}) {
  return polite(async () => {
    let response = await fetch(url, { headers: { 'user-agent': USER_AGENT }, signal, redirect: 'follow' });
    if (response.status === 401 || response.status === 403) {
      let authorization = null;
      try { authorization = await keys(); } catch { /* no keys: the answer stands */ }
      if (authorization) response = await fetch(url, { headers: { 'user-agent': USER_AGENT, authorization }, signal, redirect: 'follow' });
    }
    if (!response.ok) throw new Error(`The Internet Archive answered ${response.status} for ${new URL(url).pathname}.`);
    return response;
  });
}

const text = (value) => (Array.isArray(value) ? value[0] : value) == null ? null : String(Array.isArray(value) ? value[0] : value);

/**
 * Films about `terms`, from the collections in order until `want` are found: each with its identifier, title, year,
 * licence (only those `licenseOf` takes) and page, for the credits.
 */
export async function searchArchive(terms, { want = 6, collections = COLLECTIONS, nonCommercial = false, fetch, signal, skip = new Set() } = {}) {
  const found = [];
  for (const [collection, scope] of ['named', 'any'].flatMap((scope) => collections.map((c) => [c, scope]))) {
    if (found.length >= want) break;
    const response = await archiveFetch(searchUrl(terms, { collection, scope, rows: Math.max(12, want * 3) }), { fetch, signal });
    const docs = (await response.json())?.response?.docs ?? [];
    for (const doc of docs) {
      const identifier = text(doc.identifier);
      const stated = text(doc.licenseurl);
      const license = stated ? licenseOf(stated, { nonCommercial }) : GOVERNMENT.has(collection) ? GOVERNMENT_LICENSE : null;
      const about = [text(doc.title), ...(Array.isArray(doc.subject) ? doc.subject : [doc.subject])].join(' ');
      if (!identifier || !license || UNFIT.test(about) || skip.has(identifier) || found.some((f) => f.identifier === identifier)) continue;
      found.push({ identifier, title: text(doc.title) ?? identifier, year: Number(text(doc.year)) || null, creator: text(doc.creator),
        license, licenseUrl: text(doc.licenseurl), collection, page: `${ARCHIVE}/details/${encodeURIComponent(identifier)}` });
      if (found.length >= want) break;
    }
  }
  return found;
}

/** A file of an item at the archive. */
export const fileUrl = (identifier, name) => `${ARCHIVE}/download/${encodeURIComponent(identifier)}/${name.split('/').map(encodeURIComponent).join('/')}`;

/**
 * The item's video derivatives (never its original): `small`, the one downloaded to look through (the 512Kb MPEG4,
 * else the smallest), and `best`, the one shots are cut from (the h.264, else the small one).
 */
export function derivatives(files) {
  const videos = (files ?? []).filter((f) => f?.source === 'derivative' && /\.(mp4|m4v)$/i.test(String(f.name ?? ''))
    && /mpeg4|h\.264/i.test(String(f.format ?? '')))
    .map((f) => ({ name: String(f.name), format: String(f.format), size: Number(f.size) || 0, length: Number(f.length) || 0,
      w: Number(f.width) || 0, h: Number(f.height) || 0 }));
  if (!videos.length) return null;
  const by = (format) => videos.find((f) => f.format.toLowerCase() === format);
  const small = by('512kb mpeg4') ?? [...videos].sort((a, b) => a.size - b.size)[0];
  const best = by('h.264') ?? by('h.264 ia') ?? by('mpeg4') ?? small;
  return { small, best };
}

/** An item's derivatives as the metadata API lists them. */
export async function itemFiles(identifier, { fetch, signal } = {}) {
  const response = await archiveFetch(`${ARCHIVE}/metadata/${encodeURIComponent(identifier)}`, { fetch, signal });
  const meta = await response.json();
  return derivatives(meta?.files);
}

/**
 * The part of the film to look through, from its small derivative, in the project's cache (fetched once): all of a
 * short film, a stretch of a long one (`window` seconds after its titles; only those bytes are read). Its path and the
 * film second it starts at (`offset`). Null when the film has no small derivative.
 */
export async function download(root, item, { window = 150, part = 0, fetch, signal } = {}) {
  const file = item.files?.small;
  if (!file) return null;
  const dir = join(root, CACHE, item.identifier.replace(/[^\w.-]+/g, '_'));
  await mkdir(dir, { recursive: true });
  const whole = file.size > 0 && file.size <= WHOLE_BYTES;
  if (whole && part > 0) return null;
  if (whole) {
    const path = join(dir, file.name.replace(/[^\w.-]+/g, '_'));
    const have = await stat(path).catch(() => null);
    if (have?.size === file.size) return { path, offset: 0 };
    return downloads(async () => {
      const response = await archiveFetch(fileUrl(item.identifier, file.name), { fetch, signal });
      const part = `${path}.part-${process.pid}`;
      try {
        await pipeline(Readable.fromWeb(/** @type {any} */ (response.body)), createWriteStream(part), { signal });
        await rename(part, path);
      } finally {
        await rm(part, { force: true });
      }
      return { path, offset: 0 };
    });
  }
  const length = file.length || 0;
  /* the stretches of a long film one after another, after its titles */
  const offset = (length > window + 60 ? Math.min(60, Math.round(length * 0.1)) : 0) + part * window;
  if (part > 0 && length && offset > length - 20) return null;
  const span = length ? Math.min(window, length - offset) : window;
  const path = join(dir, `window-${offset}-${Math.round(span)}.mp4`);
  if ((await stat(path).catch(() => null))?.size) return { path, offset };
  return downloads(async () => {
    const part = `${path}.part.mp4`;
    try {
      await ffmpeg(['-y', '-user_agent', USER_AGENT, '-rw_timeout', '30000000', '-ss', String(offset), '-i', fileUrl(item.identifier, file.name),
        '-t', String(span), '-an', '-sn', '-dn', '-vf', 'scale=trunc(iw*sar/2)*2:trunc(ih/2)*2,setsar=1', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '20', part], { signal });
      await rename(part, path);
    } finally {
      await rm(part, { force: true });
    }
    return { path, offset };
  });
}

/** The credits record beside a cut (the shape of the project's other sourced assets). */
export function sourceRecord(item, { from, length, query }) {
  const year = item.year ? ` (${item.year})` : '';
  const holder = item.collection === 'prelinger' ? 'Prelinger Archives' : item.collection === 'nasa' ? 'NASA' : item.collection === 'FedFlix' ? 'FedFlix (US government films)' : null;
  return {
    provider: 'internet-archive', kind: 'video', query: query ?? null,
    source_url: fileUrl(item.identifier, item.files?.best?.name ?? item.files?.small?.name ?? ''), page_url: item.page,
    title: `${item.title}${year}`, author: item.creator ?? null, publisher: holder, license: item.license,
    license_url: item.licenseUrl ?? null,
    attribution: `"${item.title}"${year}${holder ? `, ${holder}` : ''}, via the Internet Archive (${item.page}). ${item.license}.`,
    share_alike: /-SA\b/.test(item.license),
    ...(item.license === GOVERNMENT_LICENSE ? { warning: 'The archive states no licence: a US federal government film, public domain in the US. Check it holds no material of others, and that no endorsement is implied, before publishing.' } : {}),
    modified: [`Cut to ${from.toFixed(2)}–${(from + length).toFixed(2)} s of the film, without its sound`, 'Cropped and graded in the film'],
    fetched_at: new Date().toISOString(),
    identifier: item.identifier, year: item.year ?? null, collection: item.collection,
  };
}

/**
 * `length` seconds of the item from `from`, into the project's assets/archive/ (a small H.264, no sound) with its
 * `.source.json`. Read from the better derivative at the archive (only those seconds are fetched); when that cannot be
 * read, from the downloaded small one. The cut is cached: the same seconds are not cut again.
 */
export async function cutShot(root, item, { from, length, query, signal } = {}) {
  const name = `${item.identifier.replace(/[^\w-]+/g, '_').slice(0, 48)}-${Math.round(from * 100)}-${Math.round(length * 100)}.mp4`;
  const rel = `assets/archive/${name}`;
  const out = join(root, rel);
  if (!(await stat(out).catch(() => null))?.size) {
    await mkdir(dirname(out), { recursive: true });
    const cache = join(root, CACHE, 'cuts', name);
    if (!(await stat(cache).catch(() => null))?.size) {
      await mkdir(dirname(cache), { recursive: true });
      const encode = ['-an', '-sn', '-dn', '-vf', 'scale=trunc(iw*sar/2)*2:trunc(ih/2)*2,setsar=1,fps=30', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18',
        '-pix_fmt', 'yuv420p', '-movflags', '+faststart'];
      const part = `${cache}.part.mp4`;
      /* the better derivative read at the archive (film seconds), else the stretch looked through (its own seconds) */
      const sources = [
        item.files?.best && item.files.best !== item.files.small ? { url: fileUrl(item.identifier, item.files.best.name), at: from } : null,
        item.local ? { url: item.local, at: from - (item.offset ?? 0) } : null,
      ].filter((x) => x !== null && x.at >= 0);
      let done = false;
      for (const { url, at } of sources) {
        try {
          const remote = /^https?:/.test(url);
          await (remote ? polite : (work) => work())(() => ffmpeg(['-y', ...(remote ? ['-user_agent', USER_AGENT, '-rw_timeout', '30000000'] : []),
            '-ss', at.toFixed(3), '-i', url, '-t', length.toFixed(3), ...encode, part], { signal }));
          if ((await stat(part).catch(() => null))?.size) { done = true; break; }
        } catch (error) {
          if (signal?.aborted) throw error;
        }
      }
      if (!done) throw new Error(`Couldn't cut ${item.identifier} at ${from.toFixed(1)} s.`);
      await rename(part, cache);
    }
    await writeFile(out, await readFile(cache));
  }
  const record = `${JSON.stringify(sourceRecord(item, { from, length, query }), null, 2)}\n`;
  await writeFile(`${out}.source.json`, record);
  /* kept in the library too; the film is made whether or not it could be */
  await keepFootage(out, record, footagePlace(item, name)).catch(() => {});
  return rel;
}

/** The folder of Saved the archive shots are kept in, one folder a film. */
export const ARCHIVE_FOOTAGE = 'Archive footage';

/**
 * Where a shot is kept in Saved: `Archive footage/<the film's title (its year)>/<shot>`, the title made safe for a
 * folder's name (its identifier when it has none).
 */
export function footagePlace(item, name) {
  const title = String(item.title ?? '').normalize('NFC').replace(/[\/\\:*?"<>|\p{Cc}]+/gu, ' ').replace(/\s+/g, ' ').trim()
    .replace(/^\.+/, '').slice(0, 80).trim();
  const film = title || String(item.identifier ?? 'Film').replace(/[^\w.-]+/g, '_');
  const year = item.year && !film.includes(String(item.year)) ? ` (${item.year})` : '';
  return [ARCHIVE_FOOTAGE, `${film}${year}`, name];
}

/**
 * A shot (`file`, its credits `record`) kept in Saved at `place` (footagePlace): cloned where the disk allows it (APFS),
 * else copied; nothing is done when it is there already. `library`: Saved's folder (made when it is not there).
 */
export async function keepFootage(file, record, place, { library = savedLibrary } = {}) {
  const to = join(await library(), ...place);
  const size = (await stat(file)).size;
  if ((await stat(to).catch(() => null))?.size !== size) {
    await mkdir(dirname(to), { recursive: true });
    /* a hidden name while it is written: the library lists no half-copied shot */
    const part = join(dirname(to), `.${place.at(-1)}.part-${process.pid}`);
    try {
      /* FICLONE: a clone of the same blocks on APFS (no room taken), a plain copy where the disk cannot clone */
      await copyFile(file, part, constants.COPYFILE_FICLONE);
      await rename(part, to);
    } finally {
      await rm(part, { force: true });
    }
  }
  await writeFile(`${to}.source.json`, record);
  return to;
}
