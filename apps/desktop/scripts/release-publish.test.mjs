import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bumpVersion, publish, r2Bucket, releaseFiles } from './release-publish.mjs';

/** a build's output folder for arm64 at 0.6.0, as scripts/release.mjs leaves it */
function built() {
  const root = mkdtempSync(join(tmpdir(), 'publish-'));
  const out = join(root, '.release', 'arm64', 'out');
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'Promptcut-0.6.0-arm64-mac.zip'), 'zip bytes');
  writeFileSync(join(out, 'Promptcut-arm64.dmg'), 'dmg bytes!');
  return root;
}

/** the bucket in memory, each put in order */
function memoryBucket(initial = {}) {
  const objects = new Map(Object.entries(initial));
  const puts = [];
  return {
    name: 'promptcut-releases', objects, puts,
    head: async (key) => (objects.has(key) ? Buffer.byteLength(objects.get(key)) : null),
    put: async (key, body, type) => { puts.push({ key, type }); objects.set(key, Buffer.from(body)); },
  };
}

test('versions go up a patch, a minor or a major', () => {
  assert.equal(bumpVersion('0.5.1'), '0.5.2');
  assert.equal(bumpVersion('0.5.1', 'minor'), '0.6.0');
  assert.equal(bumpVersion('0.5.1', 'major'), '1.0.0');
});

test('the files go up first, latest.json last, with each one’s SHA-512 and size', async () => {
  const files = { arm64: releaseFiles('arm64', '0.6.0', built()) };
  const bucket = memoryBucket();
  const latest = await publish({ version: '0.6.0', notes: 'Faster export.', files, bucket, log: () => {} });
  assert.deepEqual(bucket.puts.map((p) => p.key), ['desktop/0.6.0/Promptcut-0.6.0-arm64-mac.zip', 'desktop/0.6.0/Promptcut-arm64.dmg', 'latest.json']);
  assert.deepEqual(latest.files.arm64.zip, { key: 'desktop/0.6.0/Promptcut-0.6.0-arm64-mac.zip', sha512: createHash('sha512').update('zip bytes').digest('base64'), size: 9 });
  assert.equal(latest.files.arm64.dmg.size, 10);
  assert.deepEqual({ ...JSON.parse(bucket.objects.get('latest.json').toString()), publishedAt: null }, { ...latest, publishedAt: null });
});

test('a dry run uploads nothing; a version already there is refused before latest.json moves', async () => {
  const files = { arm64: releaseFiles('arm64', '0.6.0', built()) };
  const dry = memoryBucket();
  const lines = [];
  await publish({ version: '0.6.0', files, bucket: dry, dryRun: true, log: (l) => lines.push(l) });
  assert.equal(dry.puts.length, 0);
  assert.ok(lines.every((l) => l.includes('would put')));
  const there = memoryBucket({ 'desktop/0.6.0/Promptcut-0.6.0-arm64-mac.zip': 'old' });
  await assert.rejects(publish({ version: '0.6.0', files, bucket: there, log: () => {} }), /never rebuilt/);
  assert.equal(there.objects.has('latest.json'), false);
});

test('no build there, no publish', () => {
  assert.throws(() => releaseFiles('x64', '0.6.0', built()), /build it first/);
});

test('the bucket is reached with signed links that never carry the secret, and is needed in full', async () => {
  assert.throws(() => r2Bucket({ R2_ACCOUNT_ID: 'acct' }), /R2_ACCESS_KEY_ID/);
  const asked = [];
  const bucket = r2Bucket({ R2_ACCOUNT_ID: 'acct', R2_ACCESS_KEY_ID: 'AKID', R2_SECRET_ACCESS_KEY: 'shh-secret' }, async (url, init) => {
    asked.push({ url, method: init.method });
    return new Response(null, { status: init.method === 'HEAD' ? 404 : 200 });
  });
  assert.equal(await bucket.head('latest.json'), null);
  await bucket.put('latest.json', '{}', 'application/json');
  assert.deepEqual(asked.map((a) => [a.method, new URL(a.url).host, new URL(a.url).pathname]), [
    ['HEAD', 'acct.r2.cloudflarestorage.com', '/promptcut-releases/latest.json'],
    ['PUT', 'acct.r2.cloudflarestorage.com', '/promptcut-releases/latest.json'],
  ]);
  assert.ok(asked.every((a) => !a.url.includes('shh-secret') && /X-Amz-Signature=[0-9a-f]{64}/.test(a.url)));
});
