/**
 * Archive footage for any video: real shots of what the person (or their agent) asks for — "vintage computers",
 * "city traffic at night", "rocket launch", "hands typing" — from free sources whose licences allow commercial use
 * and changes, cut into the project (assets/archive/, each with its `.source.json` for the credits) and kept in the
 * Library's Archive footage, with a contact sheet of them to look at before using any.
 *
 * Sources, mixed so one search brings variety:
 *  - `archive`: the Internet Archive's Prelinger Archives, NASA and US government films (launch/archive.mjs: its licence
 *    rules, politeness and the person's keys as there).
 *  - `nasa`: NASA's Image and Video Library (images-api.nasa.gov): NASA's own footage, public domain in the US.
 *  - `commons`: Wikimedia Commons videos under CC0, a public domain mark, CC BY or CC BY-SA (named, never assumed).
 *
 * Each video found is looked through in a small, low copy of a stretch of it (its shots found by scene detection),
 * and the longest steady shots are cut from the better copy, only those seconds read. Films about war, weapons or
 * hate are left out whatever they show. Keyless; polite (a few requests at a time, a User-Agent that says what asks).
 */
import { createHash } from 'node:crypto';
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { ARCHIVE_FOOTAGE, fileUrl, itemFiles, keepFootage, licenseOf, searchArchive, sourceRecord, UNFIT, USER_AGENT } from './launch/archive.mjs';
import { ffmpeg, grab, probe, sceneCuts, sheet, tone, writeJpeg } from './launch/sheet.mjs';

export const FOOTAGE_SOURCES = Object.freeze(['archive', 'nasa', 'commons']);
const CACHE = '.promptcut/cache/footage';
const NASA = 'https://images-api.nasa.gov';
const COMMONS = 'https://commons.wikimedia.org/w/api.php';
const NASA_LICENSE = 'Public Domain (NASA)';
/** How much of a video is looked through for its shots (seconds), and where that starts (past any titles). */
const LOOK = 60;

function limit(most) {
  let active = 0;
  const waiting = [];
  const next = () => { if (active < most && waiting.length) { active++; waiting.shift()(); } };
  return async (work) => {
    await new Promise((resolve) => { waiting.push(resolve); next(); });
    try { return await work(); } finally { active--; next(); }
  };
}
const polite = limit(3);

async function getJson(url, { fetch = globalThis.fetch, signal } = {}) {
  return polite(async () => {
    const response = await fetch(url, { headers: { 'user-agent': USER_AGENT }, signal, redirect: 'follow' });
    if (!response.ok) throw new Error(`${new URL(url).host} answered ${response.status}.`);
    return response.json();
  });
}

/** A search's words on their own, longest first, after the whole phrase (sources that match every word find little
    for "vintage computers"; "computers" finds plenty). */
const wordsOf = (query) => [...new Set(query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 3))].sort((a, b) => b.length - a.length);
/* talks, lectures and slides: an hour of a person at a lectern is no footage */
const BORING = /\b(talk|lecture|vortrag|conference|keynote|interview|presentation|webinar|podcast|panel|slides?|tutorial|screencast|briefing|news ?conference)\b|\bvcf\w*\b|\b(ccc|fosdem|wikimania)\b/i;
const clean = (s) => String(s ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

/* ── the sources: each finds videos as `{ provider, id, title, year, creator, license, licenseUrl, page, url, peek }`
   (`url`: the copy shots are cut from; `peek`: a smaller one to look through) ── */

async function fromArchive(query, { want, fetch, signal }) {
  const items = await searchArchive([query, ...wordsOf(query)], { want, fetch, signal });
  const results = await Promise.all(items.map(async (item) => {
    const files = await itemFiles(item.identifier, { fetch, signal }).catch(() => null);
    if (!files) return null;
    return { provider: 'archive', id: item.identifier, title: item.title, year: item.year, creator: item.creator, license: item.license,
      licenseUrl: item.licenseUrl, page: item.page, url: fileUrl(item.identifier, files.best.name), peek: fileUrl(item.identifier, files.small.name),
      item: { ...item, files } };
  }));
  return results.filter(Boolean);
}

/** NASA's videos about `query`: their mobile copy to look through and cut from (720p or so), the small one else. */
export async function fromNasa(query, { want, fetch, signal }) {
  const items = [];
  for (const q of [query, ...wordsOf(query)]) {
    if (items.length >= want * 2) break;
    const got = await getJson(`${NASA}/search?${new URLSearchParams({ q, media_type: 'video', page_size: String(Math.max(6, want * 2)) })}`, { fetch, signal });
    for (const it of got?.collection?.items ?? []) if (!items.some((x) => x?.data?.[0]?.nasa_id === it?.data?.[0]?.nasa_id)) items.push(it);
  }
  const candidates = items.filter((it) => {
    const m = it?.data?.[0];
    return m?.nasa_id && !UNFIT.test(`${m.title} ${(m.keywords ?? []).join(' ')} ${m.description ?? ''}`) && !BORING.test(String(m.title));
  });
  const usable = async (it) => {
    const m = it.data[0];
    const assets = await getJson(it.href, { fetch, signal }).catch(() => null);
    const files = (Array.isArray(assets) ? assets : []).map((h) => String(h).replace(/^http:/, 'https:')).filter((h) => /\.mp4$/i.test(h));
    const pick = (...kinds) => kinds.map((k) => files.find((f) => f.includes(`~${k}.mp4`))).find(Boolean);
    const url = pick('mobile', 'medium', 'small', 'orig'), peek = pick('small', 'mobile', 'preview', 'medium') ?? url;
    if (!url) return null;
    return { provider: 'nasa', id: m.nasa_id, title: clean(m.title) || m.nasa_id, year: Number(String(m.date_created ?? '').slice(0, 4)) || null,
      creator: clean(m.photographer || m.center) || 'NASA', license: NASA_LICENSE, licenseUrl: 'https://www.nasa.gov/nasa-brand-center/images-and-media/',
      page: `https://images.nasa.gov/details/${encodeURIComponent(m.nasa_id)}`, url, peek,
      warning: 'NASA media are generally not under copyright in the US, but may show people, logos or material of others: check before publishing, and imply no NASA endorsement.' };
  };
  /* the first `want` with a usable copy, in order: looked up twice as many at a time, then the next ones while short */
  const out = [];
  const step = Math.max(2, want * 2);
  for (let i = 0; i < candidates.length && out.length < want; i += step) {
    for (const found of await Promise.all(candidates.slice(i, i + step).map(usable))) {
      if (found && out.length < want) out.push(found);
    }
  }
  return out;
}

/** What a Commons licence allows: its name, or null when it is not one taken (never assumed from silence). */
export function commonsLicense(short, url) {
  const fromUrl = url ? licenseOf(url) : null;
  if (fromUrl) return fromUrl;
  const s = String(short ?? '').trim();
  if (/^(cc0|public domain|pd\b|pdm)/i.test(s)) return s.toUpperCase().startsWith('CC0') ? 'CC0 1.0' : 'Public Domain';
  return null;
}

/** Commons videos about `query`: their 480p or 360p copy (transcoded by Commons) to look through and cut from. */
export async function fromCommons(query, { want, fetch, signal }) {
  const params = new URLSearchParams({
    action: 'query', format: 'json', generator: 'search', gsrsearch: `filetype:video ${query}`, gsrnamespace: '6', gsrlimit: String(Math.max(8, want * 3)),
    prop: 'imageinfo|videoinfo', iiprop: 'url|size|extmetadata|mediatype', viprop: 'derivatives',
    iiextmetadatafilter: 'LicenseShortName|LicenseUrl|Artist|ObjectName|DateTimeOriginal|ImageDescription|AttributionRequired',
  });
  const got = await getJson(`${COMMONS}?${params}`, { fetch, signal });
  const pages = Object.values(got?.query?.pages ?? {}).sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  const out = [];
  for (const p of pages) {
    if (out.length >= want) break;
    const info = p?.imageinfo?.[0], meta = info?.extmetadata ?? {};
    const value = (k) => clean(meta[k]?.value);
    const license = commonsLicense(value('LicenseShortName'), value('LicenseUrl'));
    const title = value('ObjectName') || String(p.title ?? '').replace(/^File:/, '').replace(/\.\w+$/, '');
    if (!info?.url || !license || UNFIT.test(`${title} ${value('ImageDescription')}`) || BORING.test(`${title} ${p.title}`)) continue;
    const derived = (p.videoinfo?.[0]?.derivatives ?? []).map((d) => String(d.src ?? '')).filter(Boolean);
    const sized = (h) => derived.find((d) => d.includes(`.${h}p.`) && /\.(webm|mov|mp4)$/i.test(d));
    const url = sized(720) ?? sized(480) ?? sized(360) ?? info.url, peek = sized(360) ?? sized(240) ?? url;
    out.push({ provider: 'commons', id: String(p.title), title, year: Number(value('DateTimeOriginal').slice(0, 4)) || null, creator: value('Artist') || null,
      license, licenseUrl: value('LicenseUrl') || null, page: info.descriptionurl ?? `https://commons.wikimedia.org/wiki/${encodeURIComponent(String(p.title))}`, url, peek });
  }
  return out;
}

const SEARCH = { archive: fromArchive, nasa: fromNasa, commons: fromCommons };

/* ── a video looked through, its shots cut ── */

const slug = (s) => String(s).replace(/^File:/, '').replace(/\.\w+$/, '').replace(/[^\w-]+/g, '_').replace(/_+/g, '_').slice(0, 44);
const keyOf = (s) => createHash('sha1').update(s).digest('hex').slice(0, 10);

/** A stretch of the video in a small copy (cached): its path, and the video's second it starts at. */
async function lookAt(root, video, { signal }) {
  const facts = await polite(() => probe(video.peek, { signal })).catch(() => null);
  const length = facts?.duration || 0;
  const offset = length > LOOK + 30 ? Math.min(45, Math.round(length * 0.08)) : 0;
  const path = join(root, CACHE, `${video.provider}-${keyOf(video.id)}-${offset}.mp4`);
  if (!(await stat(path).catch(() => null))?.size) {
    await mkdir(dirname(path), { recursive: true });
    const part = `${path}.part.mp4`;
    try {
      await polite(() => ffmpeg(['-y', '-user_agent', USER_AGENT, '-rw_timeout', '30000000', '-ss', String(offset), '-i', video.peek, '-t', String(LOOK),
        '-an', '-sn', '-dn', '-vf', 'scale=-2:240,setsar=1', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '26', part], { signal }));
      await rename(part, path);
    } finally { await rm(part, { force: true }); }
  }
  const got = await probe(path, { signal });
  return { path, offset, span: got.duration, aspect: got.aspect };
}

/**
 * The shots worth cutting in a stretch: the spans between scene changes at least `seconds` long, longest first, a
 * frame from the middle of each not near-black, near-white or flat (a title card, a fade, a blank).
 */
async function shotsIn(look, seconds, most, { signal }) {
  const cuts = [0, ...(await sceneCuts(look.path, { threshold: 0.32, signal })), look.span];
  const spans = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const a = cuts[i] + 0.2, b = cuts[i + 1] - 0.2;
    if (b - a >= seconds) spans.push({ a, b });
  }
  spans.sort((x, y) => (y.b - y.a) - (x.b - x.a));
  const out = [];
  for (const s of spans) {
    if (out.length >= most) break;
    const at = s.a + Math.max(0, (s.b - s.a - seconds) / 2);
    const frame = await grab(look.path, at + seconds / 2, 96, 54, { signal }).catch(() => null);
    const t = frame ? tone(frame) : null;
    if (!t || t.mean < 22 || t.mean > 238 || t.spread < 14) continue;
    out.push(at);
  }
  return out;
}

/** The credits record beside a cut, for any of the sources (the Internet Archive's as launch/archive.mjs writes it). */
export function footageRecord(video, { from, length, query }) {
  if (video.provider === 'archive') return sourceRecord(video.item, { from, length, query });
  const year = video.year ? ` (${video.year})` : '';
  const via = video.provider === 'nasa' ? 'NASA Image and Video Library' : 'Wikimedia Commons';
  return {
    provider: video.provider === 'nasa' ? 'nasa-images' : 'wikimedia-commons', kind: 'video', query: query ?? null,
    source_url: video.url, page_url: video.page, title: `${video.title}${year}`, author: video.creator ?? null,
    publisher: video.provider === 'nasa' ? 'NASA' : null, license: video.license, license_url: video.licenseUrl ?? null,
    attribution: `"${video.title}"${year}${video.creator ? ` by ${video.creator}` : ''}, via ${via} (${video.page}). ${video.license}.`,
    share_alike: /-SA\b/.test(video.license),
    ...(video.warning ? { warning: video.warning } : {}),
    modified: [`Cut to ${from.toFixed(2)}–${(from + length).toFixed(2)} s of the video, without its sound`],
    fetched_at: new Date().toISOString(),
  };
}

/** `length` seconds of the video from `from`, into assets/archive/ (H.264, no sound) with its credits, and kept in the Library. */
async function cutFrom(root, video, { from, length, query, signal }) {
  const name = `${video.provider}-${slug(video.id)}-${keyOf(video.id)}-${Math.round(from * 100)}-${Math.round(length * 100)}.mp4`;
  const rel = `assets/archive/${name}`;
  const out = join(root, rel);
  if (!(await stat(out).catch(() => null))?.size) {
    await mkdir(dirname(out), { recursive: true });
    const part = `${out}.part.mp4`;
    try {
      await polite(() => ffmpeg(['-y', '-user_agent', USER_AGENT, '-rw_timeout', '30000000', '-ss', from.toFixed(3), '-i', video.url, '-t', length.toFixed(3),
        '-an', '-sn', '-dn', '-vf', "scale='min(1920,trunc(iw*sar/2)*2)':-2,setsar=1,fps=30", '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18',
        '-pix_fmt', 'yuv420p', '-movflags', '+faststart', part], { signal }));
      /* a cut with no picture (a seek past what the server would give): none */
      const made = await probe(part, { signal }).catch(() => null);
      if (!(made?.duration > Math.min(1, length / 2)) || !made.w) throw new Error(`Nothing could be cut from “${video.title}” at ${from.toFixed(1)} s.`);
      await rename(part, out);
    } finally { await rm(part, { force: true }); }
  }
  const record = `${JSON.stringify(footageRecord(video, { from, length, query }), null, 2)}\n`;
  await writeFile(`${out}.source.json`, record);
  const film = `${clean(video.title).replace(/[/\\:*?"<>|]+/g, ' ').slice(0, 80) || slug(video.id)}${video.year && !String(video.title).includes(String(video.year)) ? ` (${video.year})` : ''}`;
  await keepFootage(out, record, [ARCHIVE_FOOTAGE, film, name]).catch(() => {});
  return rel;
}

/** One a source, then the next: a search's videos mixed across its sources. */
const interleave = (lists) => {
  const out = [];
  for (let i = 0; lists.some((l) => i < l.length); i++) for (const l of lists) if (i < l.length) out.push(l[i]);
  return out;
};

/**
 * Footage of `query`: `count` shots (1–8) of about `seconds` each (1.5–12), at most two from one video, from
 * `sources` (all by default), cut into the project. Returns each shot (its file, where it is from, its licence and
 * the credit line) and a contact sheet of them (`sheet`, project-relative) to look at before using them.
 */
export async function findFootage(root, { query, count = 4, seconds = 4, sources = FOOTAGE_SOURCES, signal, fetch, progress = () => {} } = {}) {
  const what = String(query ?? '').trim().slice(0, 120);
  if (!what) throw new Error('Say what the footage should show.');
  const want = Math.max(1, Math.min(8, Math.round(Number(count) || 4)));
  const length = Math.max(1.5, Math.min(12, Number(seconds) || 4));
  const using = (Array.isArray(sources) && sources.length ? sources : FOOTAGE_SOURCES).filter((s) => SEARCH[s]);
  progress({ step: 'search', status: 'running', message: `Looking for “${what}” in ${using.join(', ')}` });
  const found = await Promise.all(using.map((s) => SEARCH[s](what, { want: Math.max(3, want), fetch, signal }).catch((error) => {
    if (signal?.aborted) throw error;
    return [];
  })));
  const videos = interleave(found);
  progress({ step: 'search', status: 'done', message: `${videos.length} videos found` });
  if (!videos.length) return { query: what, shots: [], sheet: null, note: 'Nothing free to use was found for that: try other words (what is seen, not what it means).' };

  const shots = [];
  const per = want >= 6 ? 2 : 1;
  for (const video of videos) {
    if (shots.length >= want) break;
    signal?.throwIfAborted();
    try {
      progress({ step: 'look', status: 'running', message: `Looking through “${video.title}”` });
      const look = await lookAt(root, video, { signal });
      const moments = await shotsIn(look, length, Math.min(per, want - shots.length), { signal });
      for (const at of moments) {
        const from = look.offset + at;
        const file = await cutFrom(root, video, { from, length, query: what, signal });
        const record = footageRecord(video, { from, length, query: what });
        shots.push({ file, seconds: length, source: video.provider, title: video.title, page: video.page, license: video.license,
          credit: record.attribution, ...(record.warning ? { warning: record.warning } : {}), ...(record.share_alike ? { shareAlike: true } : {}) });
      }
    } catch (error) {
      if (signal?.aborted) throw error;
    }
  }
  /* the contact sheet: a frame from the middle of each, numbered as listed */
  let contact = null;
  if (shots.length) {
    const tiles = [];
    for (const shot of shots) {
      const tile = await grab(join(root, shot.file), shot.seconds / 2, 320, 180, { signal }).catch(() => null);
      if (tile) tiles.push(tile);
    }
    contact = `${CACHE}/sheet-${keyOf(`${what}:${shots.map((s) => s.file).join(',')}`)}.jpg`;
    await mkdir(dirname(join(root, contact)), { recursive: true });
    await writeJpeg(sheet(tiles, Math.min(4, tiles.length), { names: shots.map((_, i) => String(i + 1)), marks: false }), join(root, contact), { signal });
  }
  progress({ step: 'look', status: 'done' });
  return { query: what, shots, sheet: contact, ...(shots.length < want ? { note: `Only ${shots.length} usable shot${shots.length === 1 ? '' : 's'} found: try broader words for more.` } : {}) };
}
