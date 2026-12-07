import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KEEP_VERSIONS, MAX_BYTES, bumpVersion, prune, publish, r2Bucket, releaseFiles } from './release-publish.mjs';

/** a build's output folder for arm64 at 0.6.0, as scripts/release.mjs leaves it */
function built() {
  const root = mkdtempSync(join(tmpdir(), 'publish-'));
  const out = join(root, '.release', 'arm64', 'out');
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'Promptcut-0.6.0-arm64-mac.zip'), 'zip bytes');
  writeFileSync(join(out, 'Promptcut-arm64.dmg'), 'dmg bytes!');
  return root;
}

/** the bucket in memory, each put and delete in order; `sizes` stands in for objects too big to make */
function memoryBucket(initial = {}, sizes = {}) {
  const objects = new Map(Object.entries(initial));
  const puts = [];
  const removed = [];
  const ops = [];
  const size = (key) => sizes[key] ?? Buffer.byteLength(objects.get(key));
  return {
    name: 'promptcut-releases', objects, puts, removed, ops,
    head: async (key) => (objects.has(key) ? size(key) : null),
    put: async (key, body, type) => { puts.push({ key, type }); ops.push(`put ${key}`); objects.set(key, Buffer.from(body)); },
    list: async (prefix = '') => [...objects.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key, size: size(key) })),
    text: async (key) => (objects.has(key) ? objects.get(key).toString() : null),
    remove: async (key) => { removed.push(key); ops.push(`remove ${key}`); objects.delete(key); },
  };
}

/** a bucket with versions 0.5.0 … 0.5.<n-1> already released, each with its dmg, zip, blockmap and release.json
    (`each`: the bytes of each version, as if it were that big), latest.json naming `named` (the newest unless said) */
function releasedBucket(count, { each = 0, named = `0.5.${count - 1}` } = {}) {
  const initial = { 'latest.json': JSON.stringify({ version: named }), 'notes/readme.txt': 'kept' };
  const sizes = {};
  for (let i = 0; i < count; i++) {
    for (const name of ['Promptcut-arm64.dmg', `Promptcut-0.5.${i}-arm64-mac.zip`, `Promptcut-0.5.${i}-arm64-mac.zip.blockmap`, 'release.json']) {
      initial[`desktop/0.5.${i}/${name}`] = 'x';
      if (each) sizes[`desktop/0.5.${i}/${name}`] = each / 4;
    }
  }
  return memoryBucket(initial, sizes);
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
  assert.ok(lines.filter((l) => l.includes('put')).every((l) => l.includes('would put')));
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

test('after a release, every version but the newest 10 goes, all its files, and what went is printed', async () => {
  const bucket = releasedBucket(12);
  const files = { arm64: releaseFiles('arm64', '0.6.0', built()) };
  const lines = [];
  await publish({ version: '0.6.0', files, bucket, log: (l) => lines.push(l) });
  const versions = [...new Set([...bucket.objects.keys()].map((k) => /^desktop\/([^/]+)\//.exec(k)?.[1]).filter(Boolean))];
  assert.equal(versions.length, KEEP_VERSIONS);
  assert.ok(versions.includes('0.6.0'));
  /* 0.6.0 and 0.5.11 … 0.5.3 stay; 0.5.0, 0.5.1, 0.5.2 go */
  assert.deepEqual([...new Set(bucket.removed.map((k) => k.split('/')[1]))].sort(), ['0.5.0', '0.5.1', '0.5.2']);
  assert.equal(bucket.removed.length, 12, 'dmg, zip, blockmap and release.json of each');
  assert.ok(bucket.removed.every((k) => !bucket.puts.some((p) => p.key === k)));
  assert.ok(bucket.objects.has('notes/readme.txt') && bucket.objects.has('latest.json'), 'what is not a version stays');
  assert.ok(bucket.ops.findLastIndex((o) => o.startsWith('remove')) < bucket.ops.findIndex((o) => o.startsWith('put')), 'old versions go before the upload');
  assert.equal(bucket.puts.at(-1).key, 'latest.json');
  assert.deepEqual(lines.filter((l) => l.includes('removed')), [
    '  removed  desktop/0.5.2/  (4 files, 0.00 GB)', '  removed  desktop/0.5.1/  (4 files, 0.00 GB)', '  removed  desktop/0.5.0/  (4 files, 0.00 GB)',
  ]);
});

test('the version latest.json names is never deleted, even when it is not among the newest 10', async () => {
  const bucket = releasedBucket(12, { named: '0.5.0' });
  await publish({ version: '0.6.0', files: { arm64: releaseFiles('arm64', '0.6.0', built()) }, bucket, log: () => {} });
  assert.deepEqual([...new Set(bucket.removed.map((k) => k.split('/')[1]))].sort(), ['0.5.1', '0.5.2']);
  assert.ok([...bucket.objects.keys()].some((k) => k.startsWith('desktop/0.5.0/')));
  const alone = releasedBucket(12);
  assert.deepEqual((await prune({ bucket: alone, keep: ['0.5.0'], objects: await alone.list(), log: () => {} })).sort(), ['0.5.1']);
});

test('a dry run says what it would remove and removes nothing', async () => {
  const bucket = releasedBucket(10);
  const lines = [];
  await publish({ version: '0.6.0', files: { arm64: releaseFiles('arm64', '0.6.0', built()) }, bucket, dryRun: true, log: (l) => lines.push(l) });
  assert.equal(bucket.removed.length + bucket.puts.length, 0);
  assert.deepEqual(lines.filter((l) => l.includes('remove')), ['  would remove  desktop/0.5.0/  (4 files, 0.00 GB)']);
});

test('an upload that would take the bucket over 7.5 GB (75% of the free 10 GB) is refused before anything is uploaded', async () => {
  assert.equal(MAX_BYTES, 7.5e9);
  const bucket = memoryBucket({ 'desktop/0.5.0/Promptcut-arm64.dmg': 'x' }, { 'desktop/0.5.0/Promptcut-arm64.dmg': MAX_BYTES - 10 });
  await assert.rejects(publish({ version: '0.6.0', files: { arm64: releaseFiles('arm64', '0.6.0', built()) }, bucket, log: () => {} }), /over 7\.50 GB .*: nothing was uploaded/);
  assert.equal(bucket.puts.length + bucket.removed.length, 0);
});

test('the cleanup runs before the size check: old versions make room for the new one', async () => {
  /* 11 versions of 0.7 GB = 7.7 GB; keeping the newest 10 with the new one leaves 9 of them, 6.3 GB */
  const bucket = releasedBucket(11, { each: 0.7e9 });
  await publish({ version: '0.6.0', files: { arm64: releaseFiles('arm64', '0.6.0', built()) }, bucket, log: () => {} });
  assert.deepEqual([...new Set(bucket.removed.map((k) => k.split('/')[1]))].sort(), ['0.5.0', '0.5.1']);
  assert.equal(bucket.puts.at(-1).key, 'latest.json');
  /* 12 of them (8.4 GB): the newest 9 kept are still 6.3 GB, it fits; at 0.9 GB each they are 8.1 GB and it does not */
  const big = releasedBucket(12, { each: 0.9e9 });
  await assert.rejects(publish({ version: '0.6.0', files: { arm64: releaseFiles('arm64', '0.6.0', built()) }, bucket: big, log: () => {} }), /8\.10 GB/);
  assert.equal(big.puts.length, 0);
});

test('the bucket is listed page by page and objects deleted with signed links', async () => {
  const asked = [];
  const pages = [
    '<ListBucketResult><IsTruncated>true</IsTruncated><NextContinuationToken>t&amp;2</NextContinuationToken><Contents><Key>desktop/0.5.0/a.dmg</Key><Size>5</Size></Contents></ListBucketResult>',
    '<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>latest.json</Key><Size>7</Size></Contents></ListBucketResult>',
  ];
  const bucket = r2Bucket({ R2_ACCOUNT_ID: 'acct', R2_ACCESS_KEY_ID: 'AKID', R2_SECRET_ACCESS_KEY: 'shh-secret' }, async (url, init = {}) => {
    asked.push({ url: new URL(url), method: init.method ?? 'GET' });
    return init.method === 'DELETE' ? new Response(null, { status: 204 }) : new Response(pages.shift());
  });
  assert.deepEqual(await bucket.list(), [{ key: 'desktop/0.5.0/a.dmg', size: 5 }, { key: 'latest.json', size: 7 }]);
  assert.equal(asked[0].url.pathname, '/promptcut-releases');
  assert.equal(asked[0].url.searchParams.get('list-type'), '2');
  assert.equal(asked[1].url.searchParams.get('continuation-token'), 't&2');
  await bucket.remove('desktop/0.5.0/a.dmg');
  assert.deepEqual([asked[2].method, asked[2].url.pathname], ['DELETE', '/promptcut-releases/desktop/0.5.0/a.dmg']);
  assert.ok(asked.every((a) => !a.url.href.includes('shh-secret')));
});
