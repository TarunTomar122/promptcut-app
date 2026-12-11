/**
 * Promptcut's release server, a Cloudflare Worker. Releases sit in a private R2 bucket; only a Promptcut license key
 * gets a link to one, and the link lasts 15 minutes.
 *
 *   POST /activate { license_key, name }              → Dodo's activation, plus `token`   (the app's license screen)
 *   POST /latest   { key, instance, token, arch }     → { version, notes, url, sha512, size }   the update .zip
 *
 * Dodo Payments' public license endpoints need no API key, but only activate says which product a key is for. So the
 * app activates through here: a key of any other product (PRODUCT_ID, BUSINESS_ID) is refused and its activation given
 * back, and the instance of one that is ours is signed (`token`, HMAC with LICENSE_SECRET). /latest takes only a
 * signed instance, and asks Dodo's validate that the key is still good on it. What is released is the bucket's
 * latest.json (apps/desktop/scripts/release-publish.mjs writes it):
 *   { version, notes, files: { arm64: { zip: { key, sha512, size }, dmg: {…} }, x64: {…} } }
 * Secrets (R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, CF_ANALYTICS_TOKEN, LICENSE_SECRET) are env bindings; nothing here
 * logs a request, a key or a secret.
 *
 * The spending guard (`guardUsage`, the hourly cron): this month's R2 use on the account, from Cloudflare's GraphQL
 * Analytics API in one call. At 75% of R2's free allowance on any of storage, Class A or Class B operations it writes
 * paused.json; back under (operations start over on the 1st), it deletes it. At 95% it writes paused.json with
 * `hard: true`, which stays until it is deleted by hand (README). A check failing for 24 hours pauses too (soft). While paused.json is there /latest answers 503
 * { paused: true } and the app says updates are paused. It and latest.json are read at most every 10 minutes per
 * Worker instance.
 */
import { Buffer } from 'node:buffer';
import { createHmac, timingSafeEqual } from 'node:crypto';

const DODO = { live: 'https://live.dodopayments.com', test: 'https://test.dodopayments.com' };
const EXPIRES_S = 900;
const DAY_MS = 24 * 60 * 60_000;
const CACHE_MS = 10 * 60_000;
export const PAUSED = 'paused.json';
/** since when the usage check has failed without a break (the cron's own note) */
export const FAILING = 'usage-failing.json';
export const FREE = Object.freeze({ storageBytes: 10e9, classA: 1_000_000, classB: 10_000_000 });
export const SHARE = 0.75;
export const HARD_SHARE = 0.95;

export default {
  fetch: (request, env) => handle(request, env),
  scheduled: (_event, env, ctx) => ctx.waitUntil(guardUsage(env)),
};

/** what was read from the bucket lately, per Worker instance: { [key]: { at, value } } */
const memory = {};
async function cached(cache, key, now, read) {
  if (cache[key] && now - cache[key].at < CACHE_MS) return cache[key].value;
  const value = await read();
  cache[key] = { at: now, value };
  return value;
}

/**
 * @param {Request} request @param {Record<string, any>} env
 * @param {{ fetch?: typeof fetch, now?: () => number, cache?: Record<string, { at: number, value: any }> }} [options]
 */
export async function handle(request, env, { fetch: get = fetch, now = Date.now, cache = memory } = {}) {
  const url = new URL(request.url);
  if (['GET', 'HEAD'].includes(request.method) && url.pathname === '/download') return download(env, url, now, cache);
  if (['GET', 'HEAD'].includes(request.method) && url.pathname === '/sample') return sampleVideo(env, request, now, cache);
  if (['GET', 'HEAD'].includes(request.method) && url.pathname.startsWith('/music/')) return musicTrack(env, request, url, now, cache);
  if (request.method !== 'POST' || !['/activate', '/latest'].includes(url.pathname)) return new Response('Not found', { status: 404 });
  try {
    const body = await request.json().catch(() => ({}));
    if (url.pathname === '/activate') return await activate(env, get, body);
    /* the signature first: a request without one costs no read of the bucket */
    if (!signed(env, body?.instance, body?.token)) return json({ error: 'license' }, 403);
    if (await cached(cache, PAUSED, now(), async () => Boolean(await env.RELEASES.head(PAUSED)))) return json({ paused: true }, 503);
    if (!(await licensed(env, get, body?.key, body.instance))) return json({ error: 'license' }, 403);
    const release = await cached(cache, 'latest.json', now(), async () => (await env.RELEASES.get('latest.json'))?.json() ?? null);
    const file = release?.files?.[body?.arch === 'x64' ? 'x64' : 'arm64']?.zip;
    if (!file) return json({ error: 'no release' }, 404);
    return json({ version: release.version, notes: release.notes ?? '', url: await link(env, file.key, now), sha512: file.sha512, size: file.size });
  } catch {
    return json({ error: 'unavailable' }, 503);
  }
}

/**
 * GET /download (?arch=x64): the newest release's .dmg for anyone, a link that never changes (promptcut.pro/download
 * points here). The app is locked without a license, so the installer needs none; it is sent on to a fresh 15-minute
 * link, never one that a release can break. Paused by the spending guard: no download either.
 */
async function download(env, url, now, cache) {
  const text = (body, status) => new Response(body, { status, headers: { 'content-type': 'text/plain;charset=UTF-8', 'cache-control': 'no-store' } });
  try {
    if (await cached(cache, PAUSED, now(), async () => Boolean(await env.RELEASES.head(PAUSED)))) return text('Downloads are paused for a little while. Please try again later.', 503);
    const release = await cached(cache, 'latest.json', now(), async () => (await env.RELEASES.get('latest.json'))?.json() ?? null);
    const file = release?.files?.[url.searchParams.get('arch') === 'x64' ? 'x64' : 'arm64']?.dmg;
    if (!file) return text('There is no download for this Mac yet.', 404);
    return new Response(null, { status: 302, headers: { location: await link(env, file.key, now), 'cache-control': 'no-store' } });
  } catch {
    return text('Downloads are unavailable right now. Please try again in a minute.', 503);
  }
}

/** The app's sample video (home: "Try a sample video"), kept in the bucket at SAMPLE (release:publish never removes it). */
export const SAMPLE = 'sample/promptcut-sample.mp4';

/**
 * GET /sample: the sample video itself, streamed from the bucket for the app's page to read (so any origin may), or a
 * HEAD for its size. Paused by the spending guard like the rest.
 */
async function sampleVideo(env, request, now, cache) {
  const open = { 'access-control-allow-origin': '*', 'cache-control': 'no-store' };
  try {
    if (await cached(cache, PAUSED, now(), async () => Boolean(await env.RELEASES.head(PAUSED)))) return new Response('Paused', { status: 503, headers: open });
    const object = request.method === 'HEAD' ? await env.RELEASES.head(SAMPLE) : await env.RELEASES.get(SAMPLE);
    if (!object) return new Response('No sample video', { status: 404, headers: open });
    const headers = { ...open, 'content-type': 'video/mp4', 'content-length': String(object.size) };
    return new Response(request.method === 'HEAD' ? null : object.body, { headers });
  } catch {
    return new Response('Unavailable', { status: 503, headers: open });
  }
}

/** The music catalogue's tracks, kept in the bucket under MUSIC (release:publish only ever removes desktop/<version>/). */
export const MUSIC = 'music/';
const TRACK = /^\/music\/([a-z0-9][a-z0-9-]{0,79})\.m4a$/;

/**
 * GET /music/<id>.m4a: one catalogue track, streamed for the app to download or its page to play (so any origin may),
 * a part of it for a Range (206), or a HEAD for its size. Paused by the spending guard like the rest.
 */
async function musicTrack(env, request, url, now, cache) {
  const open = { 'access-control-allow-origin': '*', 'accept-ranges': 'bytes' };
  const kept = { ...open, 'cache-control': 'public, max-age=86400' };
  const none = { ...open, 'cache-control': 'no-store' };
  const id = TRACK.exec(url.pathname)?.[1];
  if (!id) return new Response('Not found', { status: 404, headers: none });
  try {
    if (await cached(cache, PAUSED, now(), async () => Boolean(await env.RELEASES.head(PAUSED)))) return new Response('Paused', { status: 503, headers: none });
    const key = `${MUSIC}${id}.m4a`;
    if (request.method === 'HEAD') {
      const head = await env.RELEASES.head(key);
      if (!head) return new Response('No such track', { status: 404, headers: none });
      return new Response(null, { headers: { ...kept, 'content-type': 'audio/mp4', 'content-length': String(head.size) } });
    }
    const asked = byteRange(request.headers.get('range'));
    if (asked === false) return new Response(null, { status: 416, headers: { ...none, 'content-range': 'bytes */*' } });
    let object;
    try { object = await env.RELEASES.get(key, asked ? { range: asked } : undefined); } catch (error) {
      /* R2's "range not satisfiable" */
      if (asked && /10039|range/i.test(String(error?.message ?? error))) return new Response(null, { status: 416, headers: { ...none, 'content-range': 'bytes */*' } });
      throw error;
    }
    if (!object) return new Response('No such track', { status: 404, headers: none });
    const headers = { ...kept, 'content-type': 'audio/mp4' };
    if (!asked) return new Response(object.body, { headers: { ...headers, 'content-length': String(object.size) } });
    const size = object.size;
    /* R2 says the range it read with every field there, the ones not used undefined */
    const part = object.range ?? asked;
    const suffix = part.suffix != null;
    const start = suffix ? Math.max(0, size - part.suffix) : Math.min(part.offset ?? 0, size);
    const length = Math.min(suffix ? size - start : part.length ?? size - start, size - start);
    if (!(length > 0)) return new Response(null, { status: 416, headers: { ...none, 'content-range': `bytes */${size}` } });
    return new Response(object.body, { status: 206, headers: { ...headers, 'content-length': String(length), 'content-range': `bytes ${start}-${start + length - 1}/${size}` } });
  } catch {
    return new Response('Unavailable', { status: 503, headers: none });
  }
}

/** A Range header as R2 takes it: undefined for none (or one we do not read: the whole is sent), false for one that cannot be met. */
function byteRange(header) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header ?? '');
  if (!m || (!m[1] && !m[2])) return undefined;
  if (!m[1]) return Number(m[2]) > 0 ? { suffix: Number(m[2]) } : false;
  const offset = Number(m[1]);
  if (!m[2]) return { offset };
  const last = Number(m[2]);
  return last >= offset ? { offset, length: last - offset + 1 } : false;
}

const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const dodo = (env, get, path, body) => get(`${DODO[env.DODO_MODE] ?? DODO.live}/licenses/${path}`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});
const goodKey = (key) => typeof key === 'string' && Boolean(key.trim()) && key.length <= 200;
const sign = (env, instance) => createHmac('sha256', env.LICENSE_SECRET).update(`${env.PRODUCT_ID}\0${instance}`).digest('base64url');

/** the token is this worker's signature of the instance (no LICENSE_SECRET or PRODUCT_ID set: nothing is) */
function signed(env, instance, token) {
  if (!env.LICENSE_SECRET || !env.PRODUCT_ID || typeof instance !== 'string' || !instance || typeof token !== 'string') return false;
  const want = Buffer.from(sign(env, instance));
  const given = Buffer.from(token);
  return given.length === want.length && timingSafeEqual(given, want);
}

/** Dodo's activation, kept only for a key of PRODUCT_ID (of BUSINESS_ID); Dodo's refusals passed on as they are. */
async function activate(env, get, body) {
  if (!env.LICENSE_SECRET || !env.PRODUCT_ID || !env.BUSINESS_ID) return json({ error: 'unavailable' }, 503);
  const key = body?.license_key;
  if (!goodKey(key) || typeof body?.name !== 'string') return json({ error: 'license' }, 404);
  const res = await dodo(env, get, 'activate', { license_key: key.trim(), name: body.name.slice(0, 100) });
  if (res.status === 429 || res.status >= 500) return json({ error: 'unavailable' }, 503);
  const got = await res.json().catch(() => null);
  if ((res.status !== 200 && res.status !== 201) || typeof got?.id !== 'string') return json({ error: 'license' }, res.ok ? 502 : res.status);
  if (got.product?.product_id !== env.PRODUCT_ID || got.business_id !== env.BUSINESS_ID) {
    await dodo(env, get, 'deactivate', { license_key: key.trim(), license_key_instance_id: got.id }).catch(() => {});
    return json({ error: 'product' }, 403);
  }
  return json({ id: got.id, business_id: got.business_id, product: { product_id: got.product.product_id }, token: sign(env, got.id) }, 201);
}

/** Dodo says the key is good and still activated on this Mac. Dodo down or busy is an error, not a no. */
async function licensed(env, get, key, instance) {
  if (!goodKey(key)) return false;
  const res = await dodo(env, get, 'validate', { license_key: key.trim(), license_key_instance_id: instance });
  if (res.status >= 500 || res.status === 429) throw new Error('dodo');
  return res.status === 200 && (await res.json().catch(() => null))?.valid === true;
}

const link = (env, key, now) => presign({
  host: `${env.ACCOUNT_ID}.r2.cloudflarestorage.com`, path: `/${env.R2_BUCKET}/${key}`, region: 'auto',
  id: env.R2_ACCESS_KEY_ID, secret: env.R2_SECRET_ACCESS_KEY, expires: EXPIRES_S, now: now(),
});

/* ── the spending guard ── */

/* developers.cloudflare.com/r2/pricing: what each operation is billed as (deletes are free) */
const CLASS_A = new Set(['ListBuckets', 'PutBucket', 'ListObjects', 'PutObject', 'CopyObject', 'CompleteMultipartUpload', 'CreateMultipartUpload',
  'LifecycleStorageTierTransition', 'ListMultipartUploads', 'UploadPart', 'UploadPartCopy', 'ListParts', 'PutBucketEncryption', 'PutBucketCors',
  'PutBucketLifecycleConfiguration']);
const CLASS_B = new Set(['HeadBucket', 'HeadObject', 'GetObject', 'UsageSummary', 'GetBucketEncryption', 'GetBucketLocation', 'GetBucketCors',
  'GetBucketLifecycleConfiguration']);

const QUERY = `query R2Usage($accountTag: string!, $startDate: Time, $endDate: Time) {
  viewer { accounts(filter: { accountTag: $accountTag }) {
    r2OperationsAdaptiveGroups(limit: 10000, filter: { datetime_geq: $startDate, datetime_leq: $endDate }) { sum { requests } dimensions { actionType } }
    r2StorageAdaptiveGroups(limit: 10000, filter: { datetime_geq: $startDate, datetime_leq: $endDate }, orderBy: [datetime_DESC]) {
      max { payloadSize metadataSize } dimensions { datetime bucketName }
    }
  } }
}`;

/** This month's use: Class A and B operations so far, and storage (each bucket's largest this month, added up). */
export async function readUsage(env, { fetch: get = fetch, now = Date.now } = {}) {
  const at = new Date(now());
  const res = await get('https://api.cloudflare.com/client/v4/graphql', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${env.CF_ANALYTICS_TOKEN}` },
    body: JSON.stringify({ query: QUERY, variables: {
      accountTag: env.ACCOUNT_ID, startDate: new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1)).toISOString(), endDate: at.toISOString(),
    } }),
  });
  const body = await res.json().catch(() => null);
  const account = body?.data?.viewer?.accounts?.[0];
  if (!res.ok || body?.errors?.length || !account) throw new Error(`analytics ${res.status}`);
  const usage = { storageBytes: 0, classA: 0, classB: 0 };
  for (const group of account.r2OperationsAdaptiveGroups ?? []) {
    const type = group.dimensions?.actionType;
    if (CLASS_A.has(type)) usage.classA += group.sum?.requests ?? 0;
    else if (CLASS_B.has(type)) usage.classB += group.sum?.requests ?? 0;
  }
  const buckets = new Map();
  for (const group of account.r2StorageAdaptiveGroups ?? []) {
    const name = group.dimensions?.bucketName ?? '';
    buckets.set(name, Math.max(buckets.get(name) ?? 0, (group.max?.payloadSize ?? 0) + (group.max?.metadataSize ?? 0)));
  }
  for (const bytes of buckets.values()) usage.storageBytes += bytes;
  return usage;
}

/** Which of storage, classA, classB are at `share` of the free allowance or past it. */
export const overLimits = (usage, share = SHARE) => Object.keys(FREE).filter((what) => usage[what] >= FREE[what] * share);

/**
 * The hourly check: a hard pause at 95% stays; else pause at 75% or lift it below. Writes only on a change. A check
 * that has failed for 24 hours without a break pauses too (soft: the next check that works lifts it).
 */
export async function guardUsage(env, options = {}) {
  const now = options.now ?? Date.now;
  const marker = await env.RELEASES.get(PAUSED);
  /* unreadable counts as hard: a pause nobody can read is lifted by hand */
  const held = marker ? await marker.json().catch(() => ({ hard: true })) : null;
  if (held?.hard) return { hard: true, paused: true };
  const write = (value) => env.RELEASES.put(PAUSED, JSON.stringify({ since: new Date(now()).toISOString(), ...value }));
  let usage;
  try {
    usage = await readUsage(env, options);
  } catch (error) {
    const failing = await env.RELEASES.get(FAILING);
    const since = failing ? Date.parse((await failing.json().catch(() => null))?.since) : NaN;
    if (!(since <= now())) await env.RELEASES.put(FAILING, JSON.stringify({ since: new Date(now()).toISOString() }));
    else if (now() - since >= DAY_MS && !held) {
      console.error('The R2 usage check has failed for 24 hours: updates are paused until it works again.');
      await write({ hard: false, over: ['unchecked'] });
    }
    throw error;
  }
  if (await env.RELEASES.head(FAILING)) await env.RELEASES.delete(FAILING);
  const hard = overLimits(usage, HARD_SHARE);
  if (hard.length) { await write({ hard: true, over: hard, usage }); return { usage, over: hard, hard: true, paused: true }; }
  const over = overLimits(usage);
  if (over.length && !held) await write({ hard: false, over, usage });
  else if (!over.length && held) await env.RELEASES.delete(PAUSED);
  return { usage, over, hard: false, paused: over.length > 0 };
}

/* ── an S3 presigned URL (AWS Signature Version 4, query string), which R2's S3 API takes; the release command
      (apps/desktop/scripts/release-publish.mjs) uploads with it too ── */
const encoder = new TextEncoder();
const hex = (buffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');
const rfc3986 = (text) => encodeURIComponent(text).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
async function hmac(key, text) {
  const k = await crypto.subtle.importKey('raw', typeof key === 'string' ? encoder.encode(key) : key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return crypto.subtle.sign('HMAC', k, encoder.encode(text));
}

export async function presign({ method = 'GET', host, path, query: extra = {}, region, id, secret, expires, now }) {
  const amzDate = new Date(now).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const day = amzDate.slice(0, 8);
  const scope = `${day}/${region}/s3/aws4_request`;
  const uri = path.split('/').map(rfc3986).join('/');
  const query = [
    ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'], ['X-Amz-Credential', `${id}/${scope}`], ['X-Amz-Date', amzDate],
    ['X-Amz-Expires', String(expires)], ['X-Amz-SignedHeaders', 'host'], ...Object.entries(extra),
  ].map(([k, v]) => `${rfc3986(k)}=${rfc3986(v)}`).sort().join('&');
  const request = [method, uri, query, `host:${host}`, '', 'host', 'UNSIGNED-PAYLOAD'].join('\n');
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, hex(await crypto.subtle.digest('SHA-256', encoder.encode(request)))].join('\n');
  let key = await hmac(`AWS4${secret}`, day);
  for (const part of [region, 's3', 'aws4_request']) key = await hmac(key, part);
  return `https://${host}${uri}?${query}&X-Amz-Signature=${hex(await hmac(key, toSign))}`;
}
