import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { resolvePublic } from '../../src/public-network.mjs';
import { creditsMarkdown, downloadAsset, listAssetSources, saveSourcedAsset, saveSourcedAssets } from './asset-sources.mjs';
import { bringIn, moveFile } from './files.mjs';
import { madeFile, noteMade } from './media-made.mjs';

const png = Buffer.from('89504e470d0a1a0a', 'hex');
const fake = (headers, bytes = [png], statusCode = 200) => Object.assign(Readable.from(bytes), { statusCode, headers });

test('only public HTTP media can be downloaded, including across redirects and DNS', async () => {
  let calls = 0;
  const request = async () => { calls++; return fake({ location: 'http://[::ffff:7f00:1]/picture' }, [], 302); };
  for (const address of ['http://2130706433/image.png', 'http://10.1.2.3/a', 'http://169.254.169.254/a', 'file:///etc/hosts']) {
    await assert.rejects(downloadAsset(address, { request }), /public HTTP/);
  }
  assert.equal(calls, 0);
  await assert.rejects(downloadAsset('https://example.com/picture', { request }), /public HTTP/);
  assert.equal(calls, 1);
  await assert.rejects(resolvePublic('example.com', async () => [
    { address: '8.8.8.8', family: 4 }, { address: '192.168.1.10', family: 4 },
  ]), /Private or reserved/);
  await assert.rejects(resolvePublic('[64:ff9b::a00:1]'), /Private or reserved/);
});

test('media rejects HTML, misleading MIME, oversized headers and oversized streams', async () => {
  const url = 'https://example.com/picture';
  const withResponse = (response) => downloadAsset(url, { request: async () => response });
  await assert.rejects(withResponse(fake({ 'content-type': 'text/html' })), /Unsupported content type/);
  await assert.rejects(withResponse(fake({ 'content-type': 'image/png' }, [Buffer.from('<html>')])), /do not match/);
  await assert.rejects(withResponse(fake({ 'content-type': 'image/png', 'content-length': String(65 << 20) })), /exceeds/);
  const chunk = Buffer.alloc(1 << 20);
  await assert.rejects(withResponse(fake({ 'content-type': 'image/png' }, Array(65).fill(chunk))), /exceeds/);
  assert.equal((await withResponse(fake({ 'content-type': 'image/png' }))).ext, 'png');
});

test('sourced assets preserve matching provenance on collisions and moves', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'promptcut-asset-sources-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = 'assets/image/candidate.png';
  const source = { provider: 'commons', kind: 'image', query: 'test', source_url: 'https://example.com/a.png', author: 'A', license: 'CC BY' };
  const { source: record } = await saveSourcedAsset(root, { path, bytes: png, source });
  assert.deepEqual(JSON.parse(await readFile(join(root, path + '.source.json'), 'utf8')), record);
  assert.equal(record.license_url, null);
  await assert.rejects(saveSourcedAsset(root, { path, bytes: Buffer.from('other'), source: { ...source, author: 'B' } }), /already exists/);
  assert.deepEqual(await readFile(join(root, path)), png);
  assert.equal((await listAssetSources(root))[0].source.author, 'A');
  await writeFile(join(root, 'assets/image/local.png'), png);
  const moved = await moveFile(root, path, 'assets/image/renamed.png');
  assert.equal(moved.path, 'assets/image/renamed.png');
  const files = await listAssetSources(root);
  assert.equal(files.length, 2);
  assert.equal(files.find((f) => f.path.endsWith('/local.png')).source, null);
  assert.equal(files.find((f) => f.path === moved.path).source.author, 'A');
  assert.match(await creditsMarkdown(root), /renamed\.png.*CC BY.*example\.com/);
  await mkdir(join(root, 'elsewhere'));
  await symlink(tmpdir(), join(root, 'assets/video'), 'dir');
  await assert.rejects(saveSourcedAsset(root, { path: 'assets/video/no.mp4', bytes: png, source }), /inside the project/);
});

test('a stalled DNS lookup respects the capture abort', async () => {
  const capture = new AbortController();
  const pending = resolvePublic('stalled.example', () => new Promise(() => {}), capture.signal);
  capture.abort(new Error('capture expired'));
  await assert.rejects(pending, /capture expired/);
});

test('GIF batch failure rolls back the clip and both sidecars', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'promptcut-gif-batch-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const video = 'assets/video/reaction.mp4';
  const poster = 'assets/video/reaction-poster.jpg';
  await mkdir(join(root, 'assets/video'), { recursive: true });
  await writeFile(join(root, poster), 'prior poster');
  const source = { provider: 'commons', kind: 'gif', source_url: 'https://sample.example/reaction.gif' };
  await assert.rejects(saveSourcedAssets(root, [
    { path: video, bytes: Buffer.from('video'), source },
    { path: poster, bytes: Buffer.from('poster'), source: { ...source, kind: 'gif-poster' } },
  ]), /No files from this acquisition were committed/);
  assert.deepEqual(await readdir(join(root, 'assets/video')), ['reaction-poster.jpg']);
  assert.equal(await readFile(join(root, poster), 'utf8'), 'prior poster');
});

test('imports keep sanitized provenance under the assigned filename, and credits flag unknown rights and modifications', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'promptcut-source-import-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const old = join(root, 'old'), project = join(root, 'new');
  await mkdir(old);
  await mkdir(join(project, 'assets/image'), { recursive: true });
  const path = 'assets/image/poster.png';
  const source = { provider: 'commons', kind: 'gif-poster', source_url: 'https://user:secret@cdn.example/poster.gif?signature=secret#fragment',
    page_url: 'https://www.youtube.com/watch?v=abcdefghijk&token=secret#fragment', license: 'CC BY-SA 4.0',
    attribution: 'Creator notice at https://example.com/credit?token=secret.', modified: ['Extracted a still poster frame'] };
  await saveSourcedAsset(old, { path, bytes: png, source });
  await writeFile(join(project, path), 'name already used');
  const [imported] = await bringIn(project, 'assets/image', [join(old, path)], 'copy');
  assert.equal(imported, 'assets/image/poster 2.png');
  const sidecar = await readFile(join(project, imported + '.source.json'), 'utf8');
  assert.doesNotMatch(sidecar, /secret|signature|fragment/);
  const parsed = JSON.parse(sidecar);
  assert.equal(parsed.source_url, 'https://cdn.example/poster.gif');
  assert.equal(parsed.page_url, 'https://www.youtube.com/watch?v=abcdefghijk');
  assert.equal(parsed.attribution, 'Creator notice at https://example.com/credit.');
  assert.equal(parsed.share_alike, true);
  await saveSourcedAsset(project, { path: 'assets/image/browser.png', bytes: png, source: { provider: 'browser', kind: 'screenshot', source_url: 'https://example.com/' } });
  const [known, check] = (await creditsMarkdown(project)).split('## Check before publishing');
  assert.match(known, /Share-alike applies/);
  assert.match(known, /Modified.+Extracted a still poster frame/);
  assert.doesNotMatch(known, /browser\.png/);
  assert.match(check, /browser\.png.+unknown/);

  await noteMade(project, { verb: 'web-shot', args: { url: source.source_url }, paths: [], via: 'web', by: 'Web',
    files: [imported], index: [{ src: imported, from: { sourceUrl: source.page_url, credit: source.attribution } }] });
  const history = await readFile(madeFile(project), 'utf8');
  assert.match(history, /https:\/\/cdn.example\/poster.gif/);
  assert.match(history, /watch\?v=abcdefghijk/);
  assert.doesNotMatch(history, /secret|signature|fragment/);
});
