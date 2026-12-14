/** The agent searches by subject, reads a numbered contact sheet, then imports individual shots.
 * Remote results never supply the request host or any local filename. */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { HttpError, inside } from 'promptcut/plugin-server';
import { recordingCache } from './recordings.mjs';
import { ffmpeg, probe, sheet, writeJpeg } from './launch/sheet.mjs';

const site = 'https://www.destockd.com';
const rights = 'Check the source record for third-party rights before publishing. Commercial clearance is unverified.';
const pathOf = (root, path) => relative(root, path).replaceAll('\\', '/');
const valid = (film, shot) =>
  typeof film === 'string' &&
  film.length > 0 &&
  film.length <= 360 &&
  film !== '.' &&
  film !== '..' &&
  !/[\/\\\x00-\x1f\x7f]/.test(film) &&
  typeof shot === 'string' &&
  /^shot_\d{1,7}$/.test(shot);
const slug = (film, shot) => encodeURIComponent(film).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase()) + '/' + shot;

async function get(url, limit, { signal, fetch = globalThis.fetch }) {
  const timer = AbortSignal.timeout(limit > 4e6 ? 90000 : 18000);
  const res = await fetch(url, { redirect: 'error', signal: signal ? AbortSignal.any([signal, timer]) : timer });
  if (!res.ok || !res.body || Number(res.headers.get('content-length')) > limit) {
    await res.body?.cancel();
    throw new HttpError(502, res.ok ? 'Destockd file is too large.' : 'Destockd returned HTTP ' + res.status);
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > limit) throw new HttpError(502, 'Destockd file is too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function details(path, options) {
  const data = await get(site + '/api/' + path, 2 << 20, options);
  try {
    return JSON.parse(data.toString());
  } catch {
    throw new HttpError(502, 'Destockd returned unreadable metadata.');
  }
}

async function saveShot(root, value, options) {
  const [film, shot, extra] = value.split('/');
  if (extra !== undefined || !valid(film, shot)) throw new HttpError(400, 'Use a shot ID from a Destockd search.');
  const key = slug(film, shot);
  const info = await details('shot/' + key, options);
  if (info?.film !== film || info.shot !== shot) throw new HttpError(502, 'Destockd shot identity changed.');
  const video = 'https://clips.destockd.com/clips/' + key + '.mp4';
  const source = {
    provider: 'Destockd', kind: 'video', title: film + ' / ' + shot, source_url: video,
    source: site + '/#/shot/' + key, license: 'unknown', warning: rights, fetched_at: new Date().toISOString(),
  };
  if (/^https:\/\/archive\.org\/details\/[\w.-]+$/.test(info.archive_url)) source.archive = info.archive_url;
  if (/^https:\/\/catalog\.archives\.gov\/id\/\d+$/.test(info.national_archives_url))
    source.record = info.national_archives_url;
  source.page_url = source.record ?? source.archive ?? video;
  const assets = inside(root, 'assets');
  await mkdir(assets, { recursive: true });
  const folder = await mkdtemp(join(assets, 'Destockd-'));
  try {
    const bytes = await get(video, 128 << 20, options);
    if (bytes.toString('ascii', 4, 8) !== 'ftyp') throw new HttpError(502, 'Expected an MP4 from Destockd.');
    const file = join(folder, shot + '.mp4');
    await writeFile(file, bytes, { flag: 'wx', signal: options.signal });
    const facts = await probe(file, options);
    if (!(facts.w && facts.h && facts.duration > 0)) throw new HttpError(502, 'No usable video in the shot.');
    await writeFile(file + '.source.json', JSON.stringify(source, null, 2), { flag: 'wx', signal: options.signal });
    return { file: pathOf(root, file), ...facts, ...source };
  } catch (error) {
    await rm(folder, { recursive: true, force: true });
    throw error;
  }
}

export async function destockd(root, { query, save = false, count = 9 }, options = {}) {
  options.signal?.throwIfAborted();
  if (
    typeof query !== 'string' ||
    !query.trim() ||
    typeof save !== 'boolean' ||
    !Number.isInteger(count) ||
    count < 1 ||
    count > 16
  )
    throw new HttpError(400, 'Give a visual search term and a count from 1 to 16.');
  if (save) return saveShot(root, query, options);
  if (query.length > 160 || /https?:\/\//i.test(query))
    throw new HttpError(400, 'Search with a short visual description without links.');
  const data = await details('search?q=' + encodeURIComponent(query.trim()), options);
  if (!Array.isArray(data?.results)) throw new HttpError(502, 'No search response from Destockd.');
  const ids = [
    ...new Map(
      data.results.filter((row) => valid(row?.film, row?.shot)).map((row) => [row.film + '/' + row.shot, row]),
    ).entries(),
  ].slice(0, count);
  const results = ids.map(([id], i) => ({ number: i + 1, id, preview: false }));
  const tiles = [];
  const names = [];
  for (let i = 0; i < ids.length; i += 2) {
    const batch = await Promise.allSettled(
      ids.slice(i, i + 2).map(async ([, row]) => {
        const input = await get(site + '/keyframes/' + slug(row.film, row.shot) + '.jpg', 4 << 20, options);
        const data = await ffmpeg(
          [
            '-f',
            'image2pipe',
            '-c:v',
            'mjpeg',
            '-i',
            'pipe:0',
            '-frames:v',
            '1',
            '-vf',
            'scale=320:180:force_original_aspect_ratio=decrease,pad=320:180:(ow-iw)/2:(oh-ih)/2',
            '-f',
            'rawvideo',
            '-pix_fmt',
            'rgb24',
            'pipe:1',
          ],
          { input, signal: options.signal, timeoutMs: 12000 },
        );
        if (data.length !== 320 * 180 * 3) throw new Error('Unreadable frame');
        return { w: 320, h: 180, data };
      }),
    );
    options.signal?.throwIfAborted();
    batch.forEach((item, j) => {
      if (item.status !== 'fulfilled') return;
      results[i + j].preview = true;
      names.push(String(i + j + 1));
      tiles.push(item.value);
    });
  }
  let contactSheet;
  if (tiles.length) {
    const folder = await mkdtemp(join(await recordingCache(root, 'destockd'), 'search-'));
    const file = join(folder, 'shots.jpg');
    await writeJpeg(sheet(tiles, Math.ceil(Math.sqrt(tiles.length)), { marks: false, names }), file, options);
    contactSheet = pathOf(root, file);
  }
  return { results, contactSheet, rights };
}
