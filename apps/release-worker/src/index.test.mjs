import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FREE, SAMPLE, MUSIC, guardUsage, handle, overLimits, presign, readUsage } from './index.mjs';

const NOW = Date.UTC(2026, 11, 7, 12, 0, 0);
const GB = 1e9;
const RELEASE = {
  version: '0.6.0', notes: 'Faster export.',
  files: {
    arm64: { zip: { key: 'desktop/0.6.0/Promptcut-0.6.0-arm64-mac.zip', sha512: 'zipsha', size: 100 }, dmg: { key: 'desktop/0.6.0/Promptcut-arm64.dmg', sha512: 'dmgsha', size: 200 } },
    x64: { zip: { key: 'desktop/0.6.0/Promptcut-0.6.0-x64-mac.zip', sha512: 'zipx', size: 101 } },
  },
};

/** a fake R2 binding: latest.json (or none), paused.json (`paused`: its body), and each read and write */
function fakeBucket({ release = RELEASE, paused = null } = {}) {
  const log = [];
  const objects = new Map([...(release ? [['latest.json', JSON.stringify(release)]] : []), ...(paused ? [['paused.json', JSON.stringify(paused)]] : [])]);
  const body = (key) => ({ json: async () => JSON.parse(objects.get(key)) });
  return {
    log, objects,
    get: async (key) => { log.push(`get ${key}`); return objects.has(key) ? body(key) : null; },
    head: async (key) => { log.push(`head ${key}`); return objects.has(key) ? { key } : null; },
    put: async (key, value) => { log.push(`put ${key}`); objects.set(key, value); },
    delete: async (key) => { log.push(`delete ${key}`); objects.delete(key); },
  };
}

const envWith = (bucket = fakeBucket()) => ({
  LICENSE_SECRET: 'license-secret-123', PRODUCT_ID: 'pdt_promptcut', BUSINESS_ID: 'bus_1',
  DODO_MODE: 'test', ACCOUNT_ID: 'acct', R2_BUCKET: 'promptcut-releases', R2_ACCESS_KEY_ID: 'AKID', R2_SECRET_ACCESS_KEY: 'shh-secret',
  CF_ANALYTICS_TOKEN: 'tok-secret', RELEASES: bucket,
});

/**
 * Dodo: validate is good for GOOD (any instance but lki_gone); activate answers `activate` ([status, body]); 'down'
 * answers 500 to all.
 */
function fakeDodo({ down = false, activate = [201, { id: 'lki_1', business_id: 'bus_1', product: { product_id: 'pdt_promptcut' } }] } = {}) {
  const calls = [];
  const fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ path: new URL(url).pathname, host: new URL(url).host, body });
    if (down) return new Response('', { status: 500 });
    if (url.endsWith('/activate')) return Response.json(activate[1], { status: activate[0] });
    if (url.endsWith('/deactivate')) return new Response(null, { status: 200 });
    return Response.json({ valid: body.license_key === 'GOOD' && body.license_key_instance_id !== 'lki_gone' });
  };
  return { fetch, calls };
}

const post = (path, env, dodo, body, cache = {}, now = NOW) =>
  handle(new Request(`https://releases.example${path}`, { method: 'POST', body: JSON.stringify(body) }), env, { fetch: dodo.fetch, now: () => now, cache });
/** activate through the worker, and the token it gives */
const tokenFor = async (env, dodo = fakeDodo()) => (await (await post('/activate', env, dodo, { license_key: 'GOOD', name: 'Mac' })).json()).token;

test('POST /activate: a Promptcut key is activated and its instance signed; another product’s is refused and given back', async () => {
  const env = envWith();
  const dodo = fakeDodo();
  const res = await post('/activate', env, dodo, { license_key: ' GOOD ', name: 'Studio MacBook' });
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.deepEqual({ ...body, token: typeof body.token }, { id: 'lki_1', business_id: 'bus_1', product: { product_id: 'pdt_promptcut' }, token: 'string' });
  assert.deepEqual(dodo.calls, [{ path: '/licenses/activate', host: 'test.dodopayments.com', body: { license_key: 'GOOD', name: 'Studio MacBook' } }]);

  for (const answer of [{ id: 'lki_x', business_id: 'bus_1', product: { product_id: 'pdt_other' } }, { id: 'lki_y', business_id: 'bus_2', product: { product_id: 'pdt_promptcut' } }]) {
    const other = fakeDodo({ activate: [201, answer] });
    const refused = await post('/activate', env, other, { license_key: 'GOOD', name: 'Mac' });
    assert.equal(refused.status, 403);
    assert.deepEqual(await refused.json(), { error: 'product' });
    assert.deepEqual(other.calls.at(-1), { path: '/licenses/deactivate', host: 'test.dodopayments.com', body: { license_key: 'GOOD', license_key_instance_id: answer.id } });
  }
});

test('POST /activate: Dodo’s refusals pass through (one Mac a key: 422); Dodo busy or down is 503', async () => {
  for (const [status, want] of [[404, 404], [403, 403], [422, 422], [429, 503], [500, 503]]) {
    const res = await post('/activate', envWith(), fakeDodo({ activate: [status, {}] }), { license_key: 'GOOD', name: 'Mac' });
    assert.equal(res.status, want, `Dodo ${status}`);
  }
  assert.equal((await post('/activate', { ...envWith(), PRODUCT_ID: '' }, fakeDodo(), { license_key: 'GOOD', name: 'Mac' })).status, 503, 'no product set: nothing is activated');
});

test('POST /latest: a good key with its signed instance gets the release and a 15-minute link to its zip', async () => {
  const env = envWith();
  const token = await tokenFor(env);
  const dodo = fakeDodo();
  const res = await post('/latest', env, dodo, { key: 'GOOD', instance: 'lki_1', token, arch: 'arm64' });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual({ ...body, url: undefined }, { version: '0.6.0', notes: 'Faster export.', url: undefined, sha512: 'zipsha', size: 100 });
  const link = new URL(body.url);
  assert.equal(link.host, 'acct.r2.cloudflarestorage.com');
  assert.equal(link.pathname, '/promptcut-releases/desktop/0.6.0/Promptcut-0.6.0-arm64-mac.zip');
  assert.equal(link.searchParams.get('X-Amz-Expires'), '900');
  assert.match(link.searchParams.get('X-Amz-Signature'), /^[0-9a-f]{64}$/);
  assert.ok(!body.url.includes('shh-secret'), 'the secret never leaves');
  assert.deepEqual(dodo.calls, [{ path: '/licenses/validate', host: 'test.dodopayments.com', body: { license_key: 'GOOD', license_key_instance_id: 'lki_1' } }]);
  const intel = await (await post('/latest', env, fakeDodo(), { key: 'GOOD', instance: 'lki_1', token, arch: 'x64' })).json();
  assert.equal(intel.sha512, 'zipx');
});

test('POST /latest: no token, a token for another instance, a bad key or a deactivated Mac is refused without a link', async () => {
  const env = envWith();
  const token = await tokenFor(env);
  const gone = await tokenFor(env, fakeDodo({ activate: [201, { id: 'lki_gone', business_id: 'bus_1', product: { product_id: 'pdt_promptcut' } }] }));
  for (const body of [{ key: 'GOOD', instance: 'lki_1' }, { key: 'GOOD', instance: 'lki_2', token }, { key: 'GOOD', instance: 'lki_1', token: `${token}x` },
    { key: 'BAD', instance: 'lki_1', token }, { key: 'GOOD', instance: 'lki_gone', token: gone }, {}]) {
    const res = await post('/latest', env, fakeDodo(), body);
    assert.equal(res.status, 403, JSON.stringify(body));
    assert.deepEqual(await res.json(), { error: 'license' });
  }
  assert.equal((await post('/latest', { ...env, LICENSE_SECRET: 'another' }, fakeDodo(), { key: 'GOOD', instance: 'lki_1', token })).status, 403, 'signed with another secret');
});

test('Dodo down or busy is 503 (the app tries again later), not a refusal; no release is 404; nothing else is served', async () => {
  const env = envWith();
  const token = await tokenFor(env);
  assert.equal((await post('/latest', env, fakeDodo({ down: true }), { key: 'GOOD', instance: 'lki_1', token })).status, 503);
  assert.equal((await post('/latest', envWith(fakeBucket({ release: null })), fakeDodo(), { key: 'GOOD', instance: 'lki_1', token })).status, 404);
  for (const [method, path] of [['POST', '/download'], ['GET', '/latest'], ['POST', '/kill'], ['GET', '/download/x']]) {
    assert.equal((await handle(new Request(`https://releases.example${path}`, { method }), env, { fetch: fakeDodo().fetch, cache: {} })).status, 404, path);
  }
});

const get = (path, env, cache = {}) => handle(new Request(`https://releases.example${path}`), env, { fetch: fakeDodo().fetch, now: () => NOW, cache });

test('GET /download: anyone is sent to a fresh 15-minute link to the newest .dmg, no license asked', async () => {
  const dodo = fakeDodo();
  const res = await handle(new Request('https://releases.example/download'), envWith(), { fetch: dodo.fetch, now: () => NOW, cache: {} });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const link = new URL(res.headers.get('location'));
  assert.equal(link.pathname, '/promptcut-releases/desktop/0.6.0/Promptcut-arm64.dmg');
  assert.equal(link.searchParams.get('X-Amz-Expires'), '900');
  assert.ok(!res.headers.get('location').includes('shh-secret'), 'the secret never leaves');
  assert.deepEqual(dodo.calls, [], 'no license check');
});

test('GET /sample: the sample video streamed with its size, readable from any page; none is 404; paused is 503', async () => {
  const bucket = fakeBucket();
  const bytes = new Uint8Array([1, 2, 3, 4]);
  bucket.get = async (key) => (key === SAMPLE ? { body: new Blob([bytes]).stream(), size: 4 } : null);
  bucket.head = async (key) => (key === SAMPLE ? { size: 4 } : null);
  const res = await get('/sample', envWith(bucket));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
  assert.equal(res.headers.get('content-type'), 'video/mp4');
  assert.equal(res.headers.get('content-length'), '4');
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), bytes);
  const head = await handle(new Request('https://releases.example/sample', { method: 'HEAD' }), envWith(bucket), { now: () => NOW, cache: {} });
  assert.equal(head.headers.get('content-length'), '4');
  assert.equal((await get('/sample', envWith())).status, 404);
  assert.equal((await get('/sample', envWith(fakeBucket({ paused: { soft: true } })))).status, 503);
});

test('GET /music/<id>.m4a: a catalogue track streamed, a Range as 206, HEAD its size; bad ids and missing are 404; paused is 503', async () => {
  const bucket = fakeBucket();
  const bytes = new Uint8Array([1, 2, 3, 4, 5, 6]);
  const asked = [];
  /* R2 as it answers: a range past the end is its error 10039 */
  bucket.get = async (key, options) => {
    const r = options?.range;
    asked.push([key, r ?? null]);
    if (key !== `${MUSIC}lofi-1.m4a`) return null;
    if (!r) return { body: new Blob([bytes]).stream(), size: 6 };
    if (r.offset >= 6) throw new Error('get: The requested range is not satisfiable (10039)');
    const offset = 'suffix' in r ? Math.max(0, 6 - r.suffix) : r.offset;
    const length = 'suffix' in r ? 6 - offset : Math.min(r.length ?? 6 - offset, 6 - offset);
    /* as R2 does: every field of the range there, the unused ones undefined */
    return { body: new Blob([bytes.slice(offset, offset + length)]).stream(), size: 6, range: { offset: r.offset, length: r.length, suffix: r.suffix } };
  };
  bucket.head = async (key) => (key === `${MUSIC}lofi-1.m4a` ? { size: 6 } : null);
  const ranged = (range) => handle(new Request('https://releases.example/music/lofi-1.m4a', { headers: { range } }), envWith(bucket), { now: () => NOW, cache: {} });
  const res = await get('/music/lofi-1.m4a', envWith(bucket));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
  assert.equal(res.headers.get('content-type'), 'audio/mp4');
  assert.equal(res.headers.get('content-length'), '6');
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), bytes);
  for (const [range, contentRange, body] of [['bytes=2-3', 'bytes 2-3/6', [3, 4]], ['bytes=4-', 'bytes 4-5/6', [5, 6]], ['bytes=-2', 'bytes 4-5/6', [5, 6]],
    ['bytes=-99', 'bytes 0-5/6', [1, 2, 3, 4, 5, 6]], ['bytes=3-99', 'bytes 3-5/6', [4, 5, 6]]]) {
    const part = await ranged(range);
    assert.equal(part.status, 206, range);
    assert.equal(part.headers.get('content-range'), contentRange, range);
    assert.equal(part.headers.get('content-length'), String(body.length), range);
    assert.deepEqual(new Uint8Array(await part.arrayBuffer()), new Uint8Array(body), range);
  }
  for (const range of ['bytes=5-2', 'bytes=-0', 'bytes=9-']) {
    const bad = await ranged(range);
    assert.equal(bad.status, 416, range);
    assert.equal(bad.headers.get('cache-control'), 'no-store');
  }
  assert.equal((await ranged('bytes=-')).status, 200, 'a range with no bounds is read as none');
  assert.equal((await ranged('items=0-1')).status, 200);
  const head = await handle(new Request('https://releases.example/music/lofi-1.m4a', { method: 'HEAD' }), envWith(bucket), { now: () => NOW, cache: {} });
  assert.equal(head.headers.get('content-length'), '6');
  for (const path of ['/music/nope.m4a', '/music/../latest.json', '/music/Lofi.m4a', '/music/lofi-1.mp3', '/music/']) {
    const missing = await get(path, envWith(bucket));
    assert.equal(missing.status, 404, path);
    if (path.startsWith('/music/')) assert.equal(missing.headers.get('cache-control'), path === '/music/../latest.json' ? missing.headers.get('cache-control') : 'no-store', path);
  }
  assert.ok(asked.every(([key]) => key.startsWith(MUSIC) && key.endsWith('.m4a')), 'only music/ is ever read');
  assert.equal((await get('/music/lofi-1.m4a', envWith(fakeBucket({ paused: { soft: true } })))).status, 503);
});

test('GET /download: no dmg for the chip is 404; paused is 503; the bucket failing is 503', async () => {
  assert.equal((await get('/download?arch=x64', envWith())).status, 404);
  assert.equal((await get('/download', envWith(fakeBucket({ release: null })))).status, 404);
  assert.equal((await get('/download', envWith(fakeBucket({ paused: { hard: true } })))).status, 503);
  const broken = { ...fakeBucket(), get: async () => { throw new Error('r2'); } };
  assert.equal((await get('/download', envWith(broken))).status, 503);
});

test('presigned URLs match AWS’s own example (Signature Version 4, query string)', async () => {
  /* docs.aws.amazon.com/AmazonS3/latest/API/sigv4-query-string-auth.html */
  const url = await presign({
    host: 'examplebucket.s3.amazonaws.com', path: '/test.txt', region: 'us-east-1',
    id: 'AKIAIOSFODNN7EXAMPLE', secret: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', expires: 86400, now: Date.UTC(2013, 4, 24),
  });
  assert.equal(new URL(url).searchParams.get('X-Amz-Signature'), 'aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404');
});

test('no signed instance: refused before the bucket is read at all', async () => {
  const bucket = fakeBucket({ paused: { hard: true } });
  for (const body of [{ key: 'GOOD', instance: 'lki_1', token: 'x' }, {}]) {
    assert.equal((await post('/latest', envWith(bucket), fakeDodo(), body)).status, 403);
  }
  assert.deepEqual(bucket.log, []);
});

test('paused (soft or hard): 503 { paused: true } without asking Dodo; one head() per 10 minutes, latest.json the same', async () => {
  const bucket = fakeBucket({ paused: { hard: true } });
  const env = envWith(bucket);
  const token = await tokenFor(env);
  const dodo = fakeDodo();
  const cache = {};
  const res = await post('/latest', env, dodo, { key: 'GOOD', instance: 'lki_1', token }, cache);
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { paused: true });
  await post('/latest', env, dodo, { key: 'GOOD', instance: 'lki_1', token }, cache, NOW + 60_000);
  assert.equal(dodo.calls.length, 0);
  assert.deepEqual(bucket.log, ['head paused.json'], 'read once within 10 minutes');
  await post('/latest', env, dodo, { key: 'GOOD', instance: 'lki_1', token }, cache, NOW + 11 * 60_000);
  assert.deepEqual(bucket.log, ['head paused.json', 'head paused.json']);

  const open = fakeBucket();
  const openEnv = envWith(open);
  const openToken = await tokenFor(openEnv);
  const openCache = {};
  for (let i = 0; i < 3; i++) assert.equal((await post('/latest', openEnv, fakeDodo(), { key: 'GOOD', instance: 'lki_1', token: openToken }, openCache)).status, 200);
  assert.deepEqual(open.log, ['head paused.json', 'get latest.json']);
});

/* ── the spending guard ── */

/** Cloudflare's GraphQL answer for this month: operations by action, storage by bucket and time */
function analytics({ classA = 0, classB = 0, deletes = 0, storage = [[1 * GB, 0]] } = {}) {
  return {
    data: { viewer: { accounts: [{
      r2OperationsAdaptiveGroups: [
        { sum: { requests: classA }, dimensions: { actionType: 'PutObject' } },
        { sum: { requests: classB }, dimensions: { actionType: 'GetObject' } },
        { sum: { requests: deletes }, dimensions: { actionType: 'DeleteObject' } },
      ],
      r2StorageAdaptiveGroups: storage.flatMap(([a, b], i) => [
        { max: { payloadSize: a, metadataSize: 1000 }, dimensions: { datetime: `2026-12-0${i + 1}T00:00:00Z`, bucketName: 'promptcut-releases' } },
        { max: { payloadSize: b, metadataSize: 0 }, dimensions: { datetime: `2026-12-0${i + 1}T00:00:00Z`, bucketName: 'other' } },
      ]),
    }] } },
    errors: null,
  };
}

function guard(answer, { paused = null } = {}) {
  const calls = [];
  const bucket = fakeBucket({ paused });
  const env = envWith(bucket);
  const fetch = async (url, init) => { calls.push({ url, init, body: JSON.parse(init.body) }); return Response.json(answer); };
  const writes = () => bucket.log.filter((line) => /^(put|delete) /.test(line));
  return { env, calls, bucket, writes, fetch, run: (at = NOW) => guardUsage(env, { fetch, now: () => at }) };
}

test('one GraphQL call for this month, with the token as a bearer; Class A, B and storage added up', async () => {
  const g = guard(analytics({ classA: 1200, classB: 34000, deletes: 9_999_999, storage: [[2 * GB, 1 * GB], [3 * GB, 0]] }));
  const usage = await readUsage(g.env, { fetch: g.fetch, now: () => NOW });
  assert.deepEqual(usage, { storageBytes: 3 * GB + 1000 + 1 * GB, classA: 1200, classB: 34000 }, 'deletes are free; each bucket at its largest');
  assert.equal(g.calls.length, 1);
  assert.equal(g.calls[0].url, 'https://api.cloudflare.com/client/v4/graphql');
  assert.equal(g.calls[0].init.headers.authorization, 'Bearer tok-secret');
  assert.deepEqual(g.calls[0].body.variables, { accountTag: 'acct', startDate: '2026-12-01T00:00:00.000Z', endDate: '2026-12-07T12:00:00.000Z' });
});

test('75% of the free allowance on any of the three pauses: storage 7.5 GB, Class A 750k, Class B 7.5M; 95% is hard', () => {
  const under = { storageBytes: 7.5 * GB - 1, classA: 749_999, classB: 7_499_999 };
  assert.deepEqual(overLimits(under), []);
  assert.deepEqual(overLimits({ ...under, storageBytes: 7.5 * GB }), ['storageBytes']);
  assert.deepEqual(overLimits({ ...under, classA: 750_000 }), ['classA']);
  assert.deepEqual(overLimits({ ...under, classB: 7_500_000 }), ['classB']);
  assert.deepEqual(overLimits({ ...under, classB: 9_499_999 }, 0.95), []);
  assert.deepEqual(overLimits({ ...under, classB: 9_500_000 }, 0.95), ['classB']);
  assert.deepEqual(FREE, { storageBytes: 10e9, classA: 1_000_000, classB: 10_000_000 });
});

test('over 75%: a soft paused.json, written once; back under (a new month), it is removed; under, nothing is written', async () => {
  const g = guard(analytics({ classB: 8_000_000 }));
  assert.deepEqual((await g.run()).over, ['classB']);
  assert.deepEqual(g.writes(), ['put paused.json']);
  assert.deepEqual({ ...JSON.parse(g.bucket.objects.get('paused.json')), usage: undefined }, { since: new Date(NOW).toISOString(), hard: false, over: ['classB'], usage: undefined });
  await g.run();
  assert.deepEqual(g.writes(), ['put paused.json']);

  const back = guard(analytics({ classB: 10 }), { paused: { hard: false } });
  assert.equal((await back.run()).paused, false);
  assert.deepEqual(back.writes(), ['delete paused.json']);
  const quiet = guard(analytics({ classB: 10 }));
  await quiet.run();
  assert.deepEqual(quiet.writes(), []);
});

test('at 95% the pause is hard; a hard pause stays, back under too, without even asking for usage', async () => {
  const g = guard(analytics({ classA: 950_000 }), { paused: { hard: false } });
  assert.equal((await g.run()).hard, true);
  assert.equal(JSON.parse(g.bucket.objects.get('paused.json')).hard, true);
  const after = guard(analytics({ classB: 10 }), { paused: { hard: true } });
  assert.equal((await after.run()).hard, true);
  assert.deepEqual(after.writes(), []);
  assert.equal(after.calls.length, 0);
  const almost = guard(analytics({ storage: [[0.949 * 10e9, 0]] }));
  assert.equal((await almost.run()).hard, false, '94.9% is a soft pause');
});

test('an answer that is not usage (a bad token) fails the run and leaves the pause as it was; it only notes since when', async () => {
  const g = guard({ data: null, errors: [{ message: 'not authorized' }] }, { paused: { hard: false } });
  await assert.rejects(g.run(), /analytics/);
  assert.deepEqual(g.writes(), ['put usage-failing.json']);
  assert.ok(g.bucket.objects.has('paused.json'));
});

test('a usage check failing for 24 hours in a row pauses (soft); the next one that works lifts it', async () => {
  const g = guard({ data: null, errors: [{ message: 'not authorized' }] });
  const HOUR = 60 * 60_000;
  await assert.rejects(g.run(NOW), /analytics/);
  assert.deepEqual(g.writes(), ['put usage-failing.json'], 'when it started failing, noted once');
  await assert.rejects(g.run(NOW + 23 * HOUR), /analytics/);
  assert.deepEqual(g.writes(), ['put usage-failing.json']);
  const logged = [];
  const error = console.error;
  console.error = (line) => logged.push(line);
  try { await assert.rejects(g.run(NOW + 24 * HOUR), /analytics/); } finally { console.error = error; }
  assert.deepEqual(g.writes(), ['put usage-failing.json', 'put paused.json']);
  assert.deepEqual(JSON.parse(g.bucket.objects.get('paused.json')).over, ['unchecked']);
  assert.equal(JSON.parse(g.bucket.objects.get('paused.json')).hard, false);
  assert.equal(logged.length, 1);
  await assert.rejects(g.run(NOW + 25 * HOUR), /analytics/);
  assert.equal(g.writes().length, 2, 'paused once');
  /* it works again, under the limits */
  const fixed = guard(analytics({ classB: 10 }));
  fixed.env.RELEASES = g.bucket;
  await guardUsage(fixed.env, { fetch: fixed.fetch, now: () => NOW + 26 * HOUR });
  assert.equal(g.bucket.objects.has('paused.json'), false);
  assert.equal(g.bucket.objects.has('usage-failing.json'), false);
});
