import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { after, before, test } from 'node:test';

/* the library's host: a folder served as promptcut.dev/library serves the published parts, counting what is asked */
const host = mkdtempSync(join(tmpdir(), 'library-host-'));
const put = (rel, body) => { mkdirSync(join(host, rel, '..'), { recursive: true }); writeFileSync(join(host, rel), body); };
put('voices/demo/calm.m4a', 'm4a bytes');
put('models/demo/files.json', JSON.stringify(['config.json', 'onnx/model.onnx']));
put('models/demo/config.json', '{}');
put('models/demo/onnx/model.onnx', 'onnx bytes');
/** @type {string[]} */
const asked = [];
const server = createServer((req, res) => {
  asked.push(req.url ?? '');
  /* only what is in the fake library's folder */
  const at = resolve(host, decodeURIComponent(req.url ?? '').replace(/^\/library\//, ''));
  try {
    if (!at.startsWith(host + sep)) throw new Error('outside');
    res.end(readFileSync(at));
  } catch { res.writeHead(404); res.end(); }
});

before(async () => {
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  const address = /** @type {import('node:net').AddressInfo} */ (server.address());
  process.env.PROMPTCUT_LIBRARY_URL = `http://127.0.0.1:${address.port}/library`;
  process.env.PROMPTCUT_LIBRARY_CACHE = mkdtempSync(join(tmpdir(), 'library-cache-'));
  process.env.PROMPTCUT_BUILT_IN_LIBRARY = mkdtempSync(join(tmpdir(), 'library-package-'));
});
after(() => server.close());

process.env.PROMPTCUT_PLUGINS = fileURLToPath(new URL('../../../../plugins/', import.meta.url));
const { fetchLibrary, libraryCache, libraryFile, libraryFileFetched, notHere } = await import('./library.mjs');


test('a published voice sample is fetched on first use, kept, and never asked for again', async () => {
  assert.equal(libraryFile('voices/demo/calm.m4a'), null, 'not on this computer yet');
  const [one, two] = await Promise.all([libraryFileFetched('voices/demo/calm.m4a'), libraryFileFetched('voices/demo/calm.m4a')]);
  assert.equal(one, join(libraryCache(), 'voices/demo/calm.m4a'));
  assert.equal(two, one, 'two asking at once share one fetch');
  assert.equal(readFileSync(one, 'utf8'), 'm4a bytes');
  const before = asked.length;
  assert.equal(await libraryFileFetched('voices/demo/calm.m4a'), one);
  assert.equal(libraryFile('voices/demo/calm.m4a'), one);
  assert.equal(asked.length, before, 'kept: no second fetch');
});

test('checking preview files distinguishes a cached sample and an uncached one without downloading either', () => {
  const voice = 'voices/demo/cached.m4a';
  const example = 'voices/demo/uncached.m4a';
  mkdirSync(join(libraryCache(), voice, '..'), { recursive: true });
  writeFileSync(join(libraryCache(), voice), 'sample bytes');
  const before = asked.length;
  assert.deepEqual(notHere([voice, example, 'voices/../outside']), [example]);
  assert.equal(asked.length, before);
});

test('a published folder comes with every file its list names', async () => {
  const folder = await fetchLibrary('models/demo');
  assert.equal(folder, join(libraryCache(), 'models/demo'));
  for (const file of ['config.json', 'onnx/model.onnx']) assert.ok(libraryFile(`models/demo/${file}`), file);
});

test('an incomplete bundle retries the missing files instead of being offered as complete', async () => {
  const { existsSync } = await import('node:fs');
  put('models/retry/files.json', JSON.stringify(['config.json', 'files/image.png']));
  put('models/retry/config.json', '{}');
  assert.equal(await fetchLibrary('models/retry'), null);
  const folder = join(libraryCache(), 'models/retry');
  assert.equal(existsSync(join(folder, '.partial')), true);
  put('models/retry/files/image.png', 'complete image');
  assert.equal(await fetchLibrary('models/retry'), folder);
  assert.equal(readFileSync(join(folder, 'files/image.png'), 'utf8'), 'complete image');
  assert.equal(existsSync(join(folder, '.partial')), false);
});

test('a file and its folder asked for at once share one download', async () => {
  put('models/parallel/files.json', JSON.stringify(['config.json', 'files/image.png']));
  put('models/parallel/config.json', '{}');
  put('models/parallel/files/image.png', 'one image');
  const [file, bundle] = await Promise.all([
    fetchLibrary('models/parallel/files/image.png'), fetchLibrary('models/parallel'),
  ]);
  assert.equal(file, join(libraryCache(), 'models/parallel/files/image.png'));
  assert.equal(bundle, join(libraryCache(), 'models/parallel'));
  assert.equal(asked.filter((url) => url.endsWith('/parallel/files/image.png')).length, 1);
});

test('nothing is fetched for what is not published, missing, or outside the library', async () => {
  const before = asked.length;
  assert.equal(await fetchLibrary('text/text/poster.jpg'), null, 'not published, and not in this package here: never fetched');
  assert.equal(asked.length, before);
  assert.equal(await fetchLibrary('voices/demo/no-such-thing.m4a'), null);
  assert.equal(libraryFile('voices/demo/no-such-thing.m4a'), null, 'nothing half-written is left');
  assert.equal(await fetchLibrary('voices/../../outside.mp3'), null);
  assert.equal(await fetchLibrary(''), null);
});

test('which things of the Community still need fetching before they go in (a sound, a template and its music), and fetching one', async () => {
  const { notHere, fetchItem, refreshCommunity, resolveLibraryId } = await import('./library.mjs');
  const { serveCommunity, published, officialPacks, useFakeCommunity } = await import('../fake-community.mjs');
  const served = await serveCommunity({ pub: published(officialPacks()) });
  const restore = useFakeCommunity(served.url);
  try {
    await refreshCommunity();
    const place = (/** @type {string} */ cid) => /** @type {string} */ (resolveLibraryId(cid));
    const [trip, rain, neon, rise] = ['template/travel-vlog', 'sound/rain', 'text/style-neon', 'text/in-rise'].map(place);
    /* a text style and an animation are what they say: nothing to fetch */
    assert.deepEqual(notHere([trip, rain, neon, rise, 'nothing']), [trip, rain]);
    assert.equal(await fetchItem(trip), true, 'the template and the music it plays');
    assert.equal(await fetchItem(rain), true);
    assert.deepEqual(notHere([trip, rain]), [], 'here now');
    assert.equal(await fetchItem('nothing'), false);
    assert.deepEqual(notHere('not a list'), []);
  } finally { restore(); await served.close(); }
});
