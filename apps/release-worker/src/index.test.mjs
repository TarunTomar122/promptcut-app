import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handle, presign } from './index.mjs';

const NOW = Date.UTC(2026, 11, 7, 12, 0, 0);
const RELEASE = {
  version: '0.6.0', notes: 'Faster export.',
  files: {
    arm64: { zip: { key: 'desktop/0.6.0/Promptcut-0.6.0-arm64-mac.zip', sha512: 'zipsha', size: 100 }, dmg: { key: 'desktop/0.6.0/Promptcut-arm64.dmg', sha512: 'dmgsha', size: 200 } },
    x64: { zip: { key: 'desktop/0.6.0/Promptcut-0.6.0-x64-mac.zip', sha512: 'zipx', size: 101 } },
  },
};

/** env with a fake R2 binding (latest.json or none) and test secrets */
const envWith = (release = RELEASE, { paused = false, reads = [] } = {}) => ({
  DODO_MODE: 'test', R2_ACCOUNT_ID: 'acct', R2_BUCKET: 'promptcut-releases', R2_ACCESS_KEY_ID: 'AKID', R2_SECRET_ACCESS_KEY: 'shh-secret',
  RELEASES: {
    get: async (key) => { reads.push(key); return key === 'latest.json' && release ? { json: async () => structuredClone(release) } : null; },
    head: async (key) => { reads.push(key); return key === 'paused.json' && paused ? { key } : null; },
  },
});

/** Dodo's validate: good for GOOD (any instance but lki_gone), else valid: false; 'down' answers 500 */
function fakeDodo({ down = false } = {}) {
  const calls = [];
  const fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, body });
    if (down) return new Response('', { status: 500 });
    return Response.json({ valid: body.license_key === 'GOOD' && body.license_key_instance_id !== 'lki_gone' });
  };
  return { fetch, calls };
}

const latest = (env, dodo, body) => handle(new Request('https://releases.example/latest', { method: 'POST', body: JSON.stringify(body) }), env, { fetch: dodo.fetch, now: () => NOW });

test('POST /latest: a good key and instance get the release and a 10-minute link to its zip', async () => {
  const dodo = fakeDodo();
  const res = await latest(envWith(), dodo, { key: 'GOOD', instance: 'lki_1', arch: 'arm64' });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual({ ...body, url: undefined }, { version: '0.6.0', notes: 'Faster export.', url: undefined, sha512: 'zipsha', size: 100 });
  const link = new URL(body.url);
  assert.equal(link.host, 'acct.r2.cloudflarestorage.com');
  assert.equal(link.pathname, '/promptcut-releases/desktop/0.6.0/Promptcut-0.6.0-arm64-mac.zip');
  assert.equal(link.searchParams.get('X-Amz-Expires'), '600');
  assert.match(link.searchParams.get('X-Amz-Signature'), /^[0-9a-f]{64}$/);
  assert.ok(!body.url.includes('shh-secret'), 'the secret never leaves');
  assert.deepEqual(dodo.calls, [{ url: 'https://test.dodopayments.com/licenses/validate', body: { license_key: 'GOOD', license_key_instance_id: 'lki_1' } }]);
  const intel = await (await latest(envWith(), dodo, { key: 'GOOD', instance: 'lki_1', arch: 'x64' })).json();
  assert.equal(intel.sha512, 'zipx');
});

test('POST /latest: a bad key, a deactivated Mac or no key at all is refused without a link', async () => {
  for (const body of [{ key: 'BAD', instance: 'lki_1' }, { key: 'GOOD', instance: 'lki_gone' }, {}]) {
    const res = await latest(envWith(), fakeDodo(), body);
    assert.equal(res.status, 403);
    assert.deepEqual(await res.json(), { error: 'license' });
  }
});

test('Dodo down is 503 (the app tries again later), not a refusal; no release is 404', async () => {
  assert.equal((await latest(envWith(), fakeDodo({ down: true }), { key: 'GOOD', instance: 'lki_1' })).status, 503);
  assert.equal((await latest(envWith(null), fakeDodo(), { key: 'GOOD', instance: 'lki_1' })).status, 404);
});

test('GET /download: a good key is sent on to the dmg; a bad one is not', async () => {
  const dodo = fakeDodo();
  const ok = await handle(new Request('https://releases.example/download?key=GOOD'), envWith(), { fetch: dodo.fetch, now: () => NOW });
  assert.equal(ok.status, 302);
  assert.match(ok.headers.get('location'), /^https:\/\/acct\.r2\.cloudflarestorage\.com\/promptcut-releases\/desktop\/0\.6\.0\/Promptcut-arm64\.dmg\?X-Amz-Algorithm=/);
  assert.deepEqual(dodo.calls[0].body, { license_key: 'GOOD' });
  const bad = await handle(new Request('https://releases.example/download?key=BAD'), envWith(), { fetch: dodo.fetch, now: () => NOW });
  assert.equal(bad.status, 403);
  assert.equal(bad.headers.get('location'), null);
  assert.equal((await handle(new Request('https://releases.example/other'), envWith(), { fetch: dodo.fetch })).status, 404);
});

test('presigned URLs match AWS’s own example (Signature Version 4, query string)', async () => {
  /* docs.aws.amazon.com/AmazonS3/latest/API/sigv4-query-string-auth.html */
  const url = await presign({
    host: 'examplebucket.s3.amazonaws.com', path: '/test.txt', region: 'us-east-1',
    id: 'AKIAIOSFODNN7EXAMPLE', secret: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', expires: 86400, now: Date.UTC(2013, 4, 24),
  });
  assert.equal(new URL(url).searchParams.get('X-Amz-Signature'), 'aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404');
});

test('paused: both answer 503 { paused: true } without asking Dodo; the bucket is read at most every 10 minutes', async () => {
  const dodo = fakeDodo();
  const reads = [];
  const env = envWith(RELEASE, { paused: true, reads });
  const res = await latest(env, dodo, { key: 'GOOD', instance: 'lki_1' });
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { paused: true });
  const page = await handle(new Request('https://releases.example/download?key=GOOD'), env, { fetch: dodo.fetch, now: () => NOW + 60_000 });
  assert.equal(page.status, 503);
  assert.equal(dodo.calls.length, 0);
  assert.deepEqual(reads, ['paused.json'], 'one read for both, within 10 minutes');
  await handle(new Request('https://releases.example/download?key=GOOD'), env, { fetch: dodo.fetch, now: () => NOW + 11 * 60_000 });
  assert.deepEqual(reads, ['paused.json', 'paused.json']);
});

test('not paused: latest.json is read once per 10 minutes too', async () => {
  const reads = [];
  const env = envWith(RELEASE, { reads });
  for (let i = 0; i < 3; i++) assert.equal((await latest(env, fakeDodo(), { key: 'GOOD', instance: 'lki_1' })).status, 200);
  assert.deepEqual(reads, ['paused.json', 'latest.json']);
});
