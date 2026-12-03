// @ts-check
import { lstat, readFile, writeFile } from 'node:fs/promises';

export const SOURCE_SUFFIX = '.source.json';

/** @typedef {{ provider: string, kind: string, query?: string | null, source_url: string, page_url?: string | null, title?: string | null, author?: string | null, publisher?: string | null, license?: string | null, license_url?: string | null, attribution?: string | null, warning?: string | null, modified?: string[], fetched_at?: string, sync_permission?: { video: true, commercial?: boolean, url: string } }} Source */

/** Drop request credentials and parameters unless the host and value identify a public resource. @param {unknown} value */
export function publicSourceUrl(value) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    const video = ['youtube.com', 'www.youtube.com'].includes(url.hostname) && url.pathname === '/watch'
      ? url.searchParams.get('v') : null;
    url.username = '';
    url.password = '';
    url.search = '';
    url.hash = '';
    if (video && /^[\w-]{11}$/.test(video)) url.searchParams.set('v', video);
    return url.href;
  } catch { return null; }
}

/** Attribution can include links in otherwise useful text. @param {string} text */
export const sourceText = (text) => text.replace(/https?:\/\/[^\s<>"'`]+/gi, (url) => {
  const bare = url.replace(/[),.;!?]+$/, '');
  return (publicSourceUrl(bare) ?? '') + url.slice(bare.length);
});

/** @param {Pick<Source, 'license' | 'license_url'>} source */
export function restrictions({ license, license_url }) {
  const words = `${license ?? ''} ${publicSourceUrl(license_url) ?? ''}`;
  return {
    nc: /\bNC\b|non[ -]?commercial/i.test(words),
    nd: /\bND\b|no[ -]?deriv(?:ative)?s?/i.test(words),
    sa: /\bSA\b|share[ -]?alike/i.test(words),
  };
}

/** @param {Source} source */
export function sourceRecord(source) {
  const clean = (/** @type {unknown} */ value) => typeof value === 'string' && value ? sourceText(value) : null;
  const grant = source.sync_permission;
  const grantUrl = publicSourceUrl(grant?.url);
  return {
    ...(grant?.video === true && grantUrl ? { sync_permission: { video: true, commercial: grant.commercial === true, url: grantUrl } } : {}),
    provider: /^open[ -]?film(?:\.dev)?$/i.test(source.provider) ? 'promptcut' : source.provider, query: clean(source.query), source_url: publicSourceUrl(source.source_url),
    page_url: publicSourceUrl(source.page_url), title: clean(source.title), author: clean(source.author),
    publisher: clean(source.publisher), license: clean(source.license) || 'unknown', license_url: publicSourceUrl(source.license_url),
    attribution: clean(source.attribution), ...(source.warning ? { warning: clean(source.warning) } : {}), share_alike: restrictions(source).sa,
    modified: Array.isArray(source.modified) ? source.modified.filter((part) => typeof part === 'string').map(sourceText) : [],
    fetched_at: source.fetched_at || new Date().toISOString(), kind: source.kind,
  };
}

/** @param {string} path absolute sidecar path */
export async function readAssetSource(path) {
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.size > 4 << 20) return null;
    const value = JSON.parse(await readFile(path, 'utf8'));
    if (typeof value?.provider === 'string' && typeof value.kind === 'string' && typeof value.source_url === 'string') return sourceRecord(value);
  } catch { /* legacy and local assets may have no usable sidecar */ }
  return null;
}

/** @param {string} from @param {string} to */
export async function carryAssetSource(from, to) {
  const record = await readAssetSource(from + SOURCE_SUFFIX);
  if (!record?.source_url) return false;
  await writeFile(to + SOURCE_SUFFIX, JSON.stringify(record, null, 2) + '\n', { flag: 'wx' });
  return true;
}
