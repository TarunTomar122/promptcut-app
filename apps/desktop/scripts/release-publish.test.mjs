import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KEEP_VERSIONS, MAX_BYTES, bumpVersion, checkPaidConfig, publish, r2Bucket, releaseFiles } from './release-publish.mjs';

/** a build's output folder for arm64 at 0.6.0, as scripts/release.mjs leaves it */
function built() {
  const root = mkdtempSync(join(tmpdir(), 'publish-'));
  const out = join(root, '.release', 'arm64', 'out');
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'Promptcut-0.6.0-arm64-mac.zip'), 'zip bytes');
  writeFileSync(join(out, 'Promptcut-arm64.dmg'), 'dmg bytes!');
  return root;
}
const release060 = () => ({ arm64: releaseFiles('arm64', '0.6.0', built()) });

/** the bucket in memory, each put and delete in order; `sizes` stands in for objects too big to make */
function memoryBucket(initial = {}, sizes = {}) {
  const objects = new Map(Object.entries(initial));
  const puts = [];
  const removed = [];
  const ops = [];
  const size = (key) => sizes[key] ?? Buffer.byteLength(objects.get(key));
  const keep = (key, type, bytes) => { puts.push({ key, type }); ops.push(`put ${key}`); objects.set(key, bytes); };
  return {
    name: 'promptcut-releases', objects, puts, removed, ops,
    head: async (key) => (objects.has(key) ? size(key) : null),
    put: async (key, body, type) => keep(key, type, Buffer.from(body)),
    putFile: async (key, path, type) => keep(key, type, readFileSync(path)),
    list: async () => [...objects.keys()].map((key) => ({ key, size: size(key) })),
    text: async (key) => (objects.has(key) ? objects.get(key).toString() : null),
    sha512: async (key) => { ops.push(`read ${key}`); return createHash('sha512').update(objects.get(key)).digest('base64'); },
    remove: async (key) => { removed.push(key); ops.push(`remove ${key}`); objects.delete(key); },
  };
}

/** a bucket with versions 0.5.0 … 0.5.<n-1> already released, each with its dmg, zip and blockmap (`each`: the
    bytes of its dmg and of its zip, as if they were that big), latest.json naming `named` (the newest unless said) */
function releasedBucket(count, { each = 0, named = `0.5.${count - 1}`, latest = JSON.stringify({ version: named }) } = {}) {
  const initial = { 'latest.json': latest, 'notes/readme.txt': 'kept' };
  const sizes = {};
  for (let i = 0; i < count; i++) {
    for (const name of ['Promptcut-arm64.dmg', `Promptcut-0.5.${i}-arm64-mac.zip`, `Promptcut-0.5.${i}-arm64-mac.zip.blockmap`]) {
      initial[`desktop/0.5.${i}/${name}`] = 'x';
      if (each && !name.endsWith('.blockmap')) sizes[`desktop/0.5.${i}/${name}`] = each;
    }
  }
  return memoryBucket(initial, sizes);
}
const versionsIn = (keys) => [...new Set(keys.map((k) => /^desktop\/([^/]+)\//.exec(k)?.[1]).filter(Boolean))].sort();

test('versions go up a patch, a minor or a major', () => {
  assert.equal(bumpVersion('0.5.1'), '0.5.2');
  assert.equal(bumpVersion('0.5.1', 'minor'), '0.6.0');
  assert.equal(bumpVersion('0.5.1', 'major'), '1.0.0');
});

test('the files go up first, latest.json last, with each one’s SHA-512 and size', async () => {
  const bucket = memoryBucket();
  const latest = await publish({ version: '0.6.0', notes: 'Faster export.', files: release060(), bucket, log: () => {} });
  assert.deepEqual(bucket.puts.map((p) => p.key), ['desktop/0.6.0/Promptcut-0.6.0-arm64-mac.zip', 'desktop/0.6.0/Promptcut-arm64.dmg', 'latest.json']);
  assert.deepEqual(latest.files.arm64.zip, { key: 'desktop/0.6.0/Promptcut-0.6.0-arm64-mac.zip', sha512: createHash('sha512').update('zip bytes').digest('base64'), size: 9 });
  assert.equal(latest.files.arm64.dmg.size, 10);
  assert.deepEqual({ ...JSON.parse(bucket.objects.get('latest.json').toString()), publishedAt: null }, { ...latest, publishedAt: null });
});

test('a dry run uploads nothing; a published version is refused before anything changes', async () => {
  const files = release060();
  const dry = memoryBucket();
  const lines = [];
  await publish({ version: '0.6.0', files, bucket: dry, dryRun: true, log: (l) => lines.push(l) });
  assert.equal(dry.puts.length, 0);
  assert.ok(lines.filter((l) => l.includes('put')).every((l) => l.includes('would put')));
  const out = releasedBucket(12, { named: '0.6.0' });
  await assert.rejects(publish({ version: '0.6.0', files, bucket: out, log: () => {} }), /already out .*never changes/);
  assert.equal(out.puts.length + out.removed.length, 0);
});

test('an upload cut off before latest.json resumes: files already there with this build’s SHA-512 are kept, others put again', async () => {
  const files = release060();
  const bucket = releasedBucket(3);
  bucket.objects.set('desktop/0.6.0/Promptcut-0.6.0-arm64-mac.zip', readFileSync(files.arm64.zip));
  bucket.objects.set('desktop/0.6.0/Promptcut-arm64.dmg', Buffer.from('other bytes'));
  const lines = [];
  await publish({ version: '0.6.0', files, bucket, log: (l) => lines.push(l) });
  assert.deepEqual(bucket.puts.map((p) => p.key), ['desktop/0.6.0/Promptcut-arm64.dmg', 'latest.json']);
  assert.ok(lines.includes('  kept  desktop/0.6.0/Promptcut-0.6.0-arm64-mac.zip  (already there, the same SHA-512)'));
  assert.equal(bucket.objects.get('desktop/0.6.0/Promptcut-arm64.dmg').toString(), 'dmg bytes!');
});

test('latest.json without a valid version, or missing from a bucket with releases: refused, nothing changed', async () => {
  for (const latest of ['{ not json', '{"version":"latest"}', '{}', '{"version":["0.5.0"]}']) {
    const bucket = releasedBucket(12, { latest });
    await assert.rejects(publish({ version: '0.6.0', files: release060(), bucket, log: () => {} }), /no valid version: nothing was changed/);
    assert.equal(bucket.puts.length + bucket.removed.length, 0);
  }
  const missing = releasedBucket(3);
  missing.objects.delete('latest.json');
  await assert.rejects(publish({ version: '0.6.0', files: release060(), bucket: missing, log: () => {} }), /no latest\.json but holds notes\/readme\.txt, desktop\/0\.5\.0\//);
  assert.equal(missing.puts.length + missing.removed.length, 0);
  /* a bucket with no release yet has no latest.json: the first one goes up (the release server's notes aside) */
  const empty = memoryBucket({ 'usage-failing.json': '{}' });
  await publish({ version: '0.6.0', files: release060(), bucket: empty, log: () => {} });
  assert.equal(empty.puts.at(-1).key, 'latest.json');
});

test('no latest.json: resumed only when the bucket holds this build’s files alone, else refused, saying what is there', async () => {
  const files = release060();
  const resumed = memoryBucket({ 'desktop/0.6.0/Promptcut-0.6.0-arm64-mac.zip': readFileSync(files.arm64.zip), 'paused.json': '{}' });
  await publish({ version: '0.6.0', files, bucket: resumed, log: () => {} });
  assert.deepEqual(resumed.puts.map((p) => p.key), ['desktop/0.6.0/Promptcut-arm64.dmg', 'latest.json']);
  for (const [key, bytes] of [['notes/readme.txt', 'x'], ['desktop/0.6.0/Promptcut-arm64.dmg', 'another build']]) {
    const bucket = memoryBucket({ [key]: bytes });
    await assert.rejects(publish({ version: '0.6.0', files, bucket, log: () => {} }), new RegExp(`no latest\\.json but holds ${key.replaceAll('.', '\\.')}: nothing was changed`));
    assert.equal(bucket.puts.length + bucket.removed.length, 0);
  }
});

test('a version not newer than the one out is refused, nothing changed', async () => {
  const bucket = releasedBucket(3, { named: '0.7.0' });
  await assert.rejects(publish({ version: '0.6.0', files: release060(), bucket, log: () => {} }), /0\.6\.0 is not newer than 0\.7\.0/);
  assert.equal(bucket.puts.length + bucket.removed.length, 0);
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

test('files are streamed from disk with their length', async () => {
  const asked = [];
  const bucket = r2Bucket({ R2_ACCOUNT_ID: 'acct', R2_ACCESS_KEY_ID: 'AKID', R2_SECRET_ACCESS_KEY: 'shh-secret' }, async (url, init) => {
    asked.push({ init, bytes: Buffer.from(await new Response(init.body).arrayBuffer()).toString() });
    return new Response(null, { status: 200 });
  });
  await bucket.putFile('desktop/0.6.0/Promptcut-arm64.dmg', release060().arm64.dmg, 'application/x-apple-diskimage');
  assert.ok(asked[0].init.body instanceof ReadableStream);
  assert.equal(asked[0].bytes, 'dmg bytes!');
  assert.equal(asked[0].init.headers['content-length'], '10');
  assert.equal(asked[0].init.duplex, 'half');
});

test('after a release the newest 10 versions stay, only the new one with its dmg; older ones go whole, and what went is printed', async () => {
  const bucket = releasedBucket(12);
  const lines = [];
  await publish({ version: '0.6.0', files: release060(), bucket, log: (l) => lines.push(l) });
  const keys = [...bucket.objects.keys()];
  assert.equal(versionsIn(keys).length, KEEP_VERSIONS);
  /* 0.6.0 and 0.5.11 … 0.5.3 stay, those with their zip alone; 0.5.0, 0.5.1, 0.5.2 go */
  assert.deepEqual(versionsIn(bucket.removed.filter((k) => k.endsWith('.zip'))), ['0.5.0', '0.5.1', '0.5.2']);
  assert.deepEqual(keys.filter((k) => k.endsWith('.dmg')), ['desktop/0.6.0/Promptcut-arm64.dmg']);
  assert.ok(keys.filter((k) => k.startsWith('desktop/0.5.')).every((k) => k.endsWith('.zip')));
  assert.ok(bucket.objects.has('notes/readme.txt') && bucket.objects.has('latest.json'), 'what is not a version stays');
  assert.ok(bucket.ops.findIndex((o) => o.startsWith('remove')) > bucket.ops.indexOf('put latest.json'), 'deletions only once the new latest.json is in');
  assert.equal(bucket.puts.at(-1).key, 'latest.json');
  const removed = lines.filter((l) => l.includes('removed'));
  assert.deepEqual(removed.slice(0, 2), ['  removed  desktop/0.5.11/Promptcut-arm64.dmg  (0.00 GB)', '  removed  desktop/0.5.11/Promptcut-0.5.11-arm64-mac.zip.blockmap  (0.00 GB)']);
  assert.deepEqual(removed.slice(-3), ['  removed  desktop/0.5.2/  (3 files, 0.00 GB)', '  removed  desktop/0.5.1/  (3 files, 0.00 GB)', '  removed  desktop/0.5.0/  (3 files, 0.00 GB)']);
});

test('the version latest.json names is never deleted for age, even when it is not among the newest 10', async () => {
  const bucket = releasedBucket(12, { named: '0.5.0' });
  await publish({ version: '0.6.0', files: release060(), bucket, log: () => {} });
  assert.deepEqual(versionsIn(bucket.removed.filter((k) => k.endsWith('.zip'))), ['0.5.1', '0.5.2']);
  assert.ok(bucket.objects.has('desktop/0.5.0/Promptcut-0.5.0-arm64-mac.zip'));
});

test('a dry run says what it would remove and removes nothing', async () => {
  const bucket = releasedBucket(10);
  const lines = [];
  await publish({ version: '0.6.0', files: release060(), bucket, dryRun: true, log: (l) => lines.push(l) });
  assert.equal(bucket.removed.length + bucket.puts.length, 0);
  assert.ok(lines.includes('  would remove  desktop/0.5.0/  (3 files, 0.00 GB)'));
  assert.ok(lines.includes('  would remove  desktop/0.5.9/Promptcut-arm64.dmg  (0.00 GB)'));
});

test('a release that would take the bucket over 7.5 GB while it goes up beside the old ones is refused, nothing changed', async () => {
  assert.equal(MAX_BYTES, 7.5e9);
  /* 4 versions of 0.9 GB zip and dmg: 7.2 GB, and the new files on top */
  const bucket = releasedBucket(4, { each: 0.9e9 });
  await assert.rejects(publish({ version: '0.6.0', files: release060(), bucket: { ...bucket, list: async () => [...await bucket.list(), { key: 'notes/big.bin', size: 0.3e9 }] }, log: () => {} }),
    /7\.50 GB while 0\.6\.0 goes up .*over 7\.50 GB .*nothing was uploaded or removed/);
  assert.equal(bucket.puts.length + bucket.removed.length, 0);
  /* a file of this version already there (a retry keeps it) counts too */
  const retry = releasedBucket(4, { each: 0.9e9 });
  retry.objects.set('desktop/0.6.0/Promptcut-0.6.0-arm64-mac.zip.blockmap', 'x');
  await assert.rejects(publish({ version: '0.6.0', files: release060(), bucket: { ...retry, list: async () => (await retry.list()).map((o) => (o.key.startsWith('desktop/0.6.0/') ? { ...o, size: 0.4e9 } : o)) }, log: () => {} }),
    /over 7\.50 GB/);
  assert.equal(retry.puts.length + retry.removed.length, 0);
  const fits = releasedBucket(4, { each: 0.9e9 });
  await publish({ version: '0.6.0', files: release060(), bucket: fits, log: () => {} });
  assert.equal(fits.puts.at(-1).key, 'latest.json');
});

test('a paid build needs its release server (https) and its Dodo product', () => {
  const good = { updatesUrl: 'https://promptcut-releases.example.workers.dev', dodo: { productId: 'pdt_0NtaQrQ6hMmIxfRL4e2HL', businessId: 'bus_iyVDYhEmczkV1RYhCTsJK' } };
  assert.doesNotThrow(() => checkPaidConfig(good));
  assert.throws(() => checkPaidConfig({ ...good, updatesUrl: '' }), /desktop\.updatesUrl/);
  assert.throws(() => checkPaidConfig({ ...good, updatesUrl: 'http://promptcut-releases.example.workers.dev' }), /desktop\.updatesUrl/);
  assert.throws(() => checkPaidConfig({ ...good, dodo: { productId: '' } }), /productId, desktop\.dodo\.businessId/);
  assert.throws(() => checkPaidConfig(undefined), /nothing was built or uploaded/);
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
