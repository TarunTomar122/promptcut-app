// @ts-check
import { randomUUID } from 'node:crypto';
import { link, mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { inside, listFiles } from './files.mjs';
import { tempPath } from './atomic.mjs';
import { SOURCE_SUFFIX, publicSourceUrl, readAssetSource, sourceRecord } from './asset-source-record.mjs';
import { AUDIO, MEDIA } from '../../src/media-download.mjs';
export { SOURCE_SUFFIX, readAssetSource, restrictions } from './asset-source-record.mjs';
export { downloadAsset, downloadAudio } from '../../src/media-download.mjs';

/** @typedef {import('./asset-source-record.mjs').Source} Source */
/** @typedef {{ path: string, bytes: Uint8Array, source: Source }} SourcedAsset */

/** @param {string} name */
export function freshAssetName(name) {
  return `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 65) || 'b-roll'}-${randomUUID().slice(0, 8)}`;
}

/** Stage the whole acquisition before publishing. Exclusive links prevent overwriting other runs.
 * @param {string} root @param {SourcedAsset[]} files
 */
export async function saveSourcedAssets(root, files) {
  const batch = files.map(({ path, bytes, source }) => {
    const picture = /^assets\/(?:image|video)\/[^/\\:]+$/.test(path) && Object.values(MEDIA).some((ext) => path.endsWith('.' + ext));
    const effect = /^assets\/audio\/sfx\/[^/\\:]+$/.test(path) && Object.values(AUDIO).some((ext) => path.endsWith('.' + ext));
    if (!picture && !effect) throw new Error('Expected an image, video or sound effect asset path.');
    const asset = inside(root, path);
    const sidecar = inside(root, path + SOURCE_SUFFIX);
    const record = sourceRecord(source);
    if (!record.source_url) throw new Error('The asset needs a valid HTTP(S) source URL.');
    return { path, bytes, record, asset, sidecar, temp: tempPath(dirname(asset) + '/.asset'), sourceTemp: tempPath(dirname(asset) + '/.source') };
  });
  /** @type {string[]} */
  const published = [];
  let at = '';
  try {
    for (const file of batch) {
      await mkdir(dirname(file.asset), { recursive: true });
      await writeFile(file.temp, file.bytes, { flag: 'wx' });
      await writeFile(file.sourceTemp, JSON.stringify(file.record, null, 2) + '\n', { flag: 'wx' });
    }
    for (const file of batch) {
      at = file.path;
      await link(file.sourceTemp, file.sidecar);
      published.push(file.sidecar);
    }
    for (const file of batch) {
      at = file.path;
      await link(file.temp, file.asset);
      published.push(file.asset);
    }
  } catch (error) {
    const rollback = await Promise.allSettled(published.reverse().map((path) => rm(path, { force: true })));
    const leftovers = rollback.flatMap((result, i) => result.status === 'rejected' ? [published[i]] : []);
    if (leftovers.length) throw new Error(`The acquisition failed and these paths could not be rolled back: ${leftovers.join(', ')}.`, { cause: error });
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'EEXIST') throw new Error(`${at} already exists. No files from this acquisition were committed. Choose a different --out name.`);
    throw error;
  } finally {
    await Promise.allSettled(batch.flatMap(({ temp, sourceTemp }) => [rm(temp, { force: true }), rm(sourceTemp, { force: true })]));
  }
  return batch.map(({ path, bytes, record }) => ({ src: path, bytes: bytes.byteLength, source: record }));
}

/** @param {string} root @param {SourcedAsset} file */
export async function saveSourcedAsset(root, file) {
  return (await saveSourcedAssets(root, [file]))[0];
}

/** @param {string} root */
export async function listAssetSources(root) {
  const { files } = await listFiles(root);
  return Promise.all(files.filter(({ path }) => path.startsWith('assets/')).map(async ({ path, kind, size }) => {
    let source = null;
    try { source = await readAssetSource(inside(root, path + SOURCE_SUFFIX)); } catch { /* linked assets may be external */ }
    return { path, kind, size, source };
  }));
}

/** @param {string} root @param {{ paths?: readonly string[], required?: readonly string[], empty?: boolean }} [options] */
export async function creditsMarkdown(root, { paths, required = [], empty = true } = {}) {
  const assets = paths
    ? await Promise.all([...new Set(paths)].map(async (path) => ({
      path, source: await readAssetSource(inside(root, path + SOURCE_SUFFIX)).catch(() => null),
    })))
    : await listAssetSources(root);
  const usable = new Set(assets.filter(({ source }) => source?.attribution && source.source_url && source.license && source.license !== 'unknown').map(({ path }) => path));
  const missing = required.find((path) => !usable.has(path));
  if (missing) throw new Error(`Music credits are missing for ${missing}. Restore its .source.json before exporting.`);
  assets.sort((a, b) => a.path.localeCompare(b.path));
  const escaped = (/** @type {unknown} */ value) => String(value ?? '').replace(/[\r\n]+/g, ' ').replace(/[<>\\`*_[\]]/g, '\\$&');
  const link = (/** @type {unknown} */ value) => {
    const url = publicSourceUrl(value);
    return url ? `<${url}>` : '';
  };
  /** @type {string[]} */
  const known = [];
  /** @type {string[]} */
  const check = [];
  for (const { path, source } of assets) {
    if (!source) continue;
    const { title, author, publisher, provider, license, license_url, page_url, source_url, attribution, share_alike, modified, sync_permission } = source;
    const detail = [title, author, publisher ? `Publisher ${publisher}` : null, provider].filter(Boolean).map(escaped).join(' · ');
    const notes = [share_alike ? 'Share-alike applies.' : '', sync_permission ? `Sync permission ${link(sync_permission.url)}.` : '', ...modified.map((change) => `Modified — ${escaped(change)}.`)];
    const exact = source.kind === 'audio' ? attribution?.replace(/[\r\n]+/g, ' ') : null;
    const line = `- ${escaped(path)} — ${detail}. ${escaped(license)}. ${[link(license_url), link(page_url || source_url), exact ? '' : escaped(attribution), ...notes].filter(Boolean).join(' ')}`;
    (license === 'unknown' || provider === 'itunes' ? check : known).push(exact ? `${line}\n  ${exact}` : line);
  }
  if (!empty && !known.length && !check.length) return '';
  return ['# Asset credits', '', ...known, ...(check.length ? [...(known.length ? [''] : []), '## Check before publishing', '', ...check] : []),
    ...(!known.length && !check.length ? ['No sourced assets recorded.'] : []), ''].join('\n');
}
