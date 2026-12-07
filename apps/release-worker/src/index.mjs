/**
 * Promptcut's release server, a Cloudflare Worker. Releases sit in a private R2 bucket; only a good license key gets a
 * link to one, and the link lasts 10 minutes.
 *
 *   POST /latest   { key, instance, arch }  → { version, notes, url, sha512, size }   the update .zip (the app)
 *   GET  /download?key=…&arch=arm64         → 302 to the .dmg                         (the website's download page)
 *
 * The key is checked with Dodo Payments' public validate endpoint (with this Mac's instance, from the app). What is
 * released is the bucket's latest.json (apps/desktop/scripts/release-publish.mjs writes it):
 *   { version, notes, files: { arm64: { zip: { key, sha512, size }, dmg: {…} }, x64: {…} } }
 * Secrets (R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY) are env bindings; nothing here logs a request, a key or a secret.
 *
 * While the bucket has paused.json (usage.mjs, the daily cron: 75% of R2's free allowance reached), both answer
 * 503 { paused: true } and the app says updates are paused. paused.json and latest.json are read at most every 10
 * minutes per Worker instance.
 */
import { PAUSED, guardUsage } from './usage.mjs';

const DODO = { live: 'https://live.dodopayments.com', test: 'https://test.dodopayments.com' };
const EXPIRES_S = 600;
const CACHE_MS = 10 * 60_000;

export default {
  fetch: (request, env) => handle(request, env),
  scheduled: (_event, env, ctx) => ctx.waitUntil(guardUsage(env)),
};

/** what was read from the bucket lately, per bucket binding: { [key]: { at, value } } */
const cache = new WeakMap();
async function cached(env, key, now, read) {
  const kept = cache.get(env.RELEASES) ?? {};
  cache.set(env.RELEASES, kept);
  if (kept[key] && now - kept[key].at < CACHE_MS) return kept[key].value;
  const value = await read();
  kept[key] = { at: now, value };
  return value;
}

/** @param {Request} request @param {Record<string, any>} env */
export async function handle(request, env, { fetch: get = fetch, now = Date.now } = {}) {
  const url = new URL(request.url);
  try {
    if (['/latest', '/download'].includes(url.pathname) && await cached(env, PAUSED, now(), async () => Boolean(await env.RELEASES.head(PAUSED)))) {
      return json({ paused: true }, 503);
    }
    if (request.method === 'POST' && url.pathname === '/latest') {
      const body = await request.json().catch(() => ({}));
      if (!(await licensed(env, get, body?.key, body?.instance))) return json({ error: 'license' }, 403);
      const { release, file } = await latest(env, body?.arch, 'zip', now);
      if (!file) return json({ error: 'no release' }, 404);
      return json({ version: release.version, notes: release.notes ?? '', url: await link(env, file.key, now), sha512: file.sha512, size: file.size });
    }
    if (request.method === 'GET' && url.pathname === '/download') {
      if (!(await licensed(env, get, url.searchParams.get('key'), null))) return new Response('That license key isn’t valid.', { status: 403 });
      const { file } = await latest(env, url.searchParams.get('arch'), 'dmg', now);
      if (!file) return new Response('No release yet.', { status: 404 });
      return new Response(null, { status: 302, headers: { location: await link(env, file.key, now), 'cache-control': 'no-store' } });
    }
    return new Response('Not found', { status: 404 });
  } catch {
    return json({ error: 'unavailable' }, 503);
  }
}

const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

/** Dodo says the key is good (and, from the app, still activated on this Mac). Dodo down is an error, not a no. */
async function licensed(env, get, key, instance) {
  if (typeof key !== 'string' || !key.trim() || key.length > 200) return false;
  const res = await get(`${DODO[env.DODO_MODE] ?? DODO.live}/licenses/validate`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ license_key: key.trim(), ...(typeof instance === 'string' && instance ? { license_key_instance_id: instance } : {}) }),
  });
  if (res.status >= 500) throw new Error('dodo');
  return res.status === 200 && (await res.json().catch(() => null))?.valid === true;
}

async function latest(env, arch, kind, now) {
  const release = await cached(env, 'latest.json', now(), async () => {
    const object = await env.RELEASES.get('latest.json');
    return object ? object.json() : null;
  });
  return { release, file: release?.files?.[arch === 'x64' ? 'x64' : 'arm64']?.[kind] ?? null };
}

const link = (env, key, now) => presign({
  host: `${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`, path: `/${env.R2_BUCKET}/${key}`, region: 'auto',
  id: env.R2_ACCESS_KEY_ID, secret: env.R2_SECRET_ACCESS_KEY, expires: EXPIRES_S, now: now(),
});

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
