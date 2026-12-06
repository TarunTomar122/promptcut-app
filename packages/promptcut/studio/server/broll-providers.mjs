// @ts-check
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { imageSize, landing } from './providers/common.mjs';
import { publicSourceUrl, restrictions, sourceRecord } from './asset-source-record.mjs';
import { downloadAsset, freshAssetName } from './asset-sources.mjs';
import { fetchPublic } from '../../src/public-network.mjs';
import { ffmpeg } from '../../src/media-tools.mjs';

const exec = promisify(execFile);

/** @typedef {import('./providers/contract.mjs').Provider} Provider */
/** @typedef {import('./providers/contract.mjs').RunContext} RunContext */
/** @typedef {import('./asset-sources.mjs').Source} Source */
/** @typedef {Omit<Source, 'provider' | 'query' | 'kind'> & { w?: number, h?: number, dur?: number }} Hit */

/** @param {string} url @param {Record<string, string>} params */
export const endpoint = (url, params) => `${url}?${new URLSearchParams(params)}`;

/** @param {string} url @param {AbortSignal} [signal] */
export async function publicJson(url, signal) {
  const { bytes } = await fetchPublic(url, { limit: 4 << 20, signal, accept: 'application/json' });
  try { return JSON.parse(bytes.toString()); }
  catch { throw new Error(`${new URL(url).hostname} did not return JSON.`); }
}

const text = (/** @type {unknown} */ value) => typeof value === 'string' ? value : null;
const untag = (/** @type {unknown} */ value) => text(value)?.replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim() || null;

/** @param {any} data @returns {Hit[]} */
export function openverseHits(data) {
  return (data?.results ?? []).filter((/** @type {any} */ hit) => hit?.url && hit.license).map((/** @type {any} */ hit) => ({
    source_url: hit.url, page_url: hit.foreign_landing_url, title: text(hit.title), author: text(hit.creator),
    license: [/^(by|sampling)/i.test(hit.license) ? 'CC ' + hit.license.toUpperCase() : hit.license.toUpperCase(), hit.license_version].filter(Boolean).join(' '),
    license_url: text(hit.license_url), attribution: text(hit.attribution),
  }));
}

/** @param {any} data @param {string} verb @param {unknown} orientation @returns {Hit[]} */
export function commonsHits(data, verb, orientation) {
  return Object.values(/** @type {Record<string, any>} */ (data?.query?.pages ?? {})).sort((a, b) => a.index - b.index).flatMap((page) => {
    const i = page.imageinfo?.[0];
    const meta = i?.extmetadata;
    const license = untag(meta?.LicenseShortName?.value);
    if (!i?.url || !license) return [];
    if (verb === 'gif-search' && i.mime !== 'image/gif') return [];
    if (verb === 'image-search' && !/^image\/(png|jpeg|webp|avif)$/.test(i.mime ?? '')) return [];
    if (verb === 'video-search' && !/^video\/(webm|mp4|ogg|quicktime)$/.test(i.mime ?? '')) return [];
    const shape = i.width === i.height ? 'square' : i.width > i.height ? 'landscape' : 'portrait';
    if (orientation && shape !== orientation) return [];
    const title = String(page.title).replace(/^File:/, '').replace(/\.[^.]+$/, '');
    const author = untag(meta?.Artist?.value);
    const licenseUrl = text(meta?.LicenseUrl?.value);
    return [{
      source_url: verb === 'image-search' && !restrictions({ license, license_url: licenseUrl }).nd ? i.thumburl || i.url : i.url,
      page_url: i.descriptionurl, title, author, license, license_url: licenseUrl,
      attribution: untag(meta?.Attribution?.value) || (author ? `${title} by ${author}, via Wikimedia Commons (${license})` : null),
      w: i.width, h: i.height, dur: i.duration,
    }];
  });
}

const APP_ICON_WARNING = 'Apple promotional use — check terms before publishing.';

/** @param {any} data @param {string} query @returns {Hit[]} */
export function appIconHits(data, query) {
  const rank = (/** @type {any} */ hit) => {
    const name = String(hit.trackName ?? '').toLowerCase();
    const q = query.toLowerCase();
    return name === q ? 0 : name.startsWith(q + ' ') || name.startsWith(q + ':') ? 1 : 2;
  };
  return (data?.results ?? []).filter((/** @type {any} */ hit) => hit?.artworkUrl512 || hit?.artworkUrl100)
    .sort((/** @type {any} */ a, /** @type {any} */ b) => rank(a) - rank(b)).map((/** @type {any} */ hit) => ({
      source_url: hit.artworkUrl512 || hit.artworkUrl100, page_url: hit.trackViewUrl, title: text(hit.trackName),
      publisher: text(hit.sellerName) || text(hit.artistName), attribution: 'Artwork from the Apple App Store',
      license: 'Apple promotional use — check terms',
      license_url: 'https://developer.apple.com/library/archive/documentation/AudioVideo/Conceptual/iTuneSearchAPI/index.html',
    }));
}

/** @param {Buffer} bytes @param {string} dir @param {AbortSignal} signal */
async function gifFiles(bytes, dir, signal) {
  const input = join(dir, 'source.gif');
  const video = join(dir, 'loop.mp4');
  const poster = join(dir, 'poster.jpg');
  await writeFile(input, bytes);
  const options = { signal, timeoutMs: 25_000 };
  // Store a single playable cycle. The timeline can repeat it for any duration.
  await ffmpeg(['-f', 'gif', '-ignore_loop', '1', '-i', input, '-map', '0:v:0', '-an', '-t', '30',
    '-vf', "scale='min(1280,iw)':-2,pad=ceil(iw/2)*2:ceil(ih/2)*2", '-pix_fmt', 'yuv420p', '-c:v', 'libx264',
    '-movflags', '+faststart', video], options).done;
  const { stdout } = await exec('ffprobe', ['-v', 'error', '-select_streams', 'v:0',
    '-show_entries', 'stream=nb_frames,width,height,duration', '-of', 'json', video], { encoding: 'utf8', timeout: 5000, signal });
  const stream = JSON.parse(stdout)?.streams?.[0];
  // Static GIFs are indexed alongside animations on public repositories.
  if (!(Number(stream?.nb_frames) > 1)) return null;
  await ffmpeg(['-i', video, '-frames:v', '1', '-q:v', '2', poster], options).done;
  const dur = Number(stream.duration);
  let truncated = false;
  if (dur >= 29.9) {
    const probe = await exec('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', input],
      { encoding: 'utf8', timeout: 5000, signal });
    truncated = Number(probe.stdout) > 30;
  }
  return { bytes: await readFile(video), poster: await readFile(poster), size: { w: stream.width, h: stream.height, dur }, truncated };
}

/** Whether a title says every word of a query that counts (three letters or more, a plural taken as its singular). */
export function onTopic(/** @type {string | null | undefined} */ title, /** @type {string} */ query) {
  const words = (/** @type {string} */ value) => (value.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).map((w) => w.replace(/s$/, ''));
  const have = new Set(words(title ?? ''));
  const want = words(query).filter((w) => w.length >= 3);
  return want.length > 0 && want.every((w) => have.has(w));
}

/** @param {string} provider @param {string} verb @param {Record<string, unknown>} args @param {RunContext} ctx @param {Hit[]} hits @param {typeof downloadAsset} download */
async function collect(provider, verb, args, ctx, hits, download) {
  const query = String(args.prompt);
  const asked = Number(args.n ?? 1);
  const animation = verb === 'gif-search';
  hits = hits.filter((hit) => {
    const { nc, nd } = restrictions(hit);
    return (!nc || args['allow-nc'] === true) && (!nd || (!animation && args['allow-nd'] === true));
  });
  /* a keyless GIF search finds archive animations, not reactions: only one whose title says what was asked for, so an
     off-topic loop never lands on a film (a reaction needs a GIF service: GIPHY or KLIPY in Settings) */
  if (animation) hits = hits.filter((hit) => onTopic(hit.title, query));
  if (args.preview === true && hits.length) return { files: [], index: [], receipt: {
    provider, query, hits: hits.slice(0, asked).map((hit) => sourceRecord({ ...hit, provider, query, kind: 'gif' })), landed: 0,
  } };
  const video = verb === 'video-search' || animation;
  const icon = verb === 'app-icon';
  const name = text(args.out) ?? freshAssetName(query);
  const accept = animation ? 'image/gif' : video ? 'video/*' : 'image/*';
  /** @type {(import('./providers/contract.mjs').RunResult['files'][number] & { source: Source })[]} */
  const files = [];
  const index = [];
  /** @type {Record<string, unknown>[]} */
  const rows = [];
  for (const hit of hits) {
    if (rows.length >= asked) break;
    ctx.signal.throwIfAborted();
    const stem = rows.length ? `${name.replace(/\.[a-z0-9]{2,4}$/i, '')}_${rows.length + 1}` : name;
    try {
      const input = await download(hit.source_url, { signal: ctx.signal, accept });
      const source = { ...hit, ...(icon ? { warning: APP_ICON_WARNING } : {}), kind: animation ? 'gif' : video ? 'video' : icon ? 'app-icon' : 'image', query, provider };
      let bytes = input.bytes;
      let poster;
      const modified = [];
      /** @type {{ w?: number, h?: number, dur?: number }} */
      let size = video ? { w: hit.w, h: hit.h, dur: hit.dur } : {};
      if (animation || icon && input.ext !== 'png') {
        const temp = await mkdtemp(join(tmpdir(), 'promptcut-broll-'));
        try {
          if (animation) {
            const clip = await gifFiles(bytes, temp, ctx.signal);
            if (!clip) continue;
            ({ bytes, poster, size } = clip);
            modified.push('Converted to MP4');
            if (clip.truncated) modified.push('Limited to the first 30 seconds');
          } else {
            const dest = join(temp, 'icon.png');
            const inputPath = join(temp, 'source.' + input.ext);
            await writeFile(inputPath, bytes);
            await ffmpeg(['-i', inputPath, '-frames:v', '1', dest], { signal: ctx.signal, timeoutMs: 10_000 }).done;
            bytes = await readFile(dest);
            modified.push('Converted to PNG');
          }
        } finally { await rm(temp, { recursive: true, force: true }); }
      }
      const dir = video ? 'video' : 'image';
      const src = landing(dir, stem, animation ? 'mp4' : icon ? 'png' : input.ext);
      if (!video) size = imageSize(bytes) ?? {};
      const posterPath = poster ? landing('video', `${stem.replace(/\.[a-z0-9]{2,4}$/i, '')}-poster`, 'jpg') : null;
      files.push({ path: src, bytes, source: { ...source, modified } });
      if (posterPath && poster) files.push({ path: posterPath, bytes: poster, source: { ...source, kind: 'gif-poster', modified: [...modified, 'Extracted a still poster frame'] } });
      index.push({ src, kind: dir, ...size, from: { mode: 'search', prompt: query, provider, sourceUrl: publicSourceUrl(hit.page_url), credit: hit.attribution } });
      rows.push({ src, ...size, bytes: bytes.length, credit: source.attribution ?? null, page: publicSourceUrl(source.page_url),
        license: source.license ?? null, ...(posterPath ? { poster: posterPath, loop: true } : {}) });
    } catch (error) {
      ctx.signal.throwIfAborted();
      ctx.say(`Skipped ${provider} result: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (!rows.length) throw new Error(`${provider} found no downloadable ${animation ? 'animated GIFs' : 'media'} for "${query}". Try other words or --via another provider.`);
  return { files, index, receipt: { provider, [video ? 'clips' : 'images']: rows, asked, landed: rows.length, ...(icon ? { warning: APP_ICON_WARNING } : {}) } };
}

/** @param {string} id @param {string} name @param {string} site @param {Provider['verbs']} verbs @param {Provider['run']} run @returns {Provider} */
const keyless = (id, name, site, verbs, run) => ({ id, name, verbs, env: '', keysUrl: site, billingUrl: site, ready: () => true, run });

export function createPublicProviders({ json = publicJson, download = downloadAsset } = {}) {
  const openverse = keyless('openverse', 'Openverse', 'https://openverse.org/', ['image-search', 'gif-search'], async (verb, args, ctx) => {
    const data = await json(endpoint('https://api.openverse.org/v1/images/', {
      q: String(args.prompt), page_size: String(Number(args.n ?? 1) + 7), mature: 'false',
      ...(verb === 'gif-search' ? { extension: 'gif' } : {}),
    }), ctx.signal);
    return collect('openverse', verb, args, ctx, openverseHits(data), download);
  });

  const commons = keyless('commons', 'Wikimedia Commons', 'https://commons.wikimedia.org/', ['image-search', 'gif-search', 'video-search'], async (verb, args, ctx) => {
    const video = verb === 'video-search';
    const gif = verb === 'gif-search';
    const data = await json(endpoint('https://commons.wikimedia.org/w/api.php', {
      action: 'query', format: 'json', generator: 'search', gsrnamespace: '6', gsrlimit: String(Number(args.n ?? 1) + 12),
      gsrsearch: `${String(args.prompt)} filetype:${video ? 'video' : 'bitmap'}${gif ? ' filemime:gif' : ''}`,
      prop: 'imageinfo', iiprop: 'url|mime|size|extmetadata',
      iiextmetadatafilter: 'Artist|LicenseShortName|LicenseUrl|Attribution',
      ...(!video && !gif ? { iiurlwidth: '1600' } : {}),
    }), ctx.signal);
    return collect('commons', verb, args, ctx, commonsHits(data, verb, args.orientation), download);
  });

  const appStore = keyless('itunes', 'Apple App Store', 'https://performance-partners.apple.com/search-api', ['app-icon'], async (verb, args, ctx) => {
    const query = String(args.prompt);
    const byId = /^\d+$/.test(query);
    const address = byId ? endpoint('https://itunes.apple.com/lookup', { id: query, country: 'us' })
      : endpoint('https://itunes.apple.com/search', { term: query, entity: 'software', country: 'us', limit: '15' });
    const data = await json(address, ctx.signal);
    return collect('itunes', verb, args, ctx, appIconHits(data, query), download);
  });

  return { openverse, commons, appStore };
}

export const { openverse, commons, appStore } = createPublicProviders();
