import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createReleaseFeed, replaceable, swapApp } from './release-update.mjs';

const BUNDLE = 'pro.promptcut.desktop';
const mac = process.platform === 'darwin';

/** A tiny "app": Promptcut.app with an Info.plist, at `version`, under `dir`. */
function fakeApp(dir, { version, id = BUNDLE }) {
  const app = join(dir, 'Promptcut.app');
  mkdirSync(join(app, 'Contents', 'MacOS'), { recursive: true });
  writeFileSync(join(app, 'Contents', 'MacOS', 'Promptcut'), `#!/bin/sh\necho ${version}\n`, { mode: 0o755 });
  writeFileSync(join(app, 'Contents', 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>${id}</string>
<key>CFBundleShortVersionString</key><string>${version}</string>
</dict></plist>
`);
  return app;
}

/** The release server and its download, on this computer: `release` is what /latest answers (its url filled in). */
async function fakeServer({ zip, release }) {
  const asked = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      asked.push({ path: req.url, body: body ? JSON.parse(body) : null });
      if (req.method === 'POST' && req.url === '/latest') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ...release, url: `http://127.0.0.1:${server.address().port}/files/release.zip?sig=short-lived` }));
      } else if (req.url.startsWith('/files/release.zip')) {
        res.writeHead(200, { 'content-type': 'application/zip', 'content-length': zip.length });
        res.end(zip);
      } else { res.writeHead(404); res.end(); }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}/`, asked, close: () => server.close() };
}

function zipOf(app) {
  const zip = join(mkdtempSync(join(tmpdir(), 'release-zip-')), 'release.zip');
  execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', app, zip]);
  return readFileSync(zip);
}

const credentials = () => ({ key: 'PC-KEY', instance: 'lki_1', token: 'signed' });

test('check: the key and instance are sent; a newer version is offered, the same one is not', async () => {
  const server = await fakeServer({ zip: Buffer.from('zip'), release: { version: '0.6.0', notes: 'Faster export.', sha512: 'x', size: 3 } });
  try {
    for (const [version, event] of [['0.5.1', 'update-available'], ['0.6.0', 'update-not-available']]) {
      const feed = createReleaseFeed({ url: server.url, credentials, version, bundleId: BUNDLE, dir: mkdtempSync(join(tmpdir(), 'upd-')), arch: 'arm64' });
      const events = [];
      for (const name of ['checking-for-update', 'update-available', 'update-not-available']) feed.on(name, (info) => events.push([name, info?.version]));
      await feed.checkForUpdates();
      assert.deepEqual(events, [['checking-for-update', undefined], [event, '0.6.0']]);
    }
    assert.deepEqual(server.asked[0], { path: '/latest', body: { key: 'PC-KEY', instance: 'lki_1', token: 'signed', arch: 'arm64' } });
  } finally { server.close(); }
});

test('check refused by the server (a key it does not take) is an error with its status', async () => {
  const feed = createReleaseFeed({ url: 'https://x.invalid', credentials, version: '0.5.1', bundleId: BUNDLE, dir: tmpdir(), fetch: async () => new Response('', { status: 403 }) });
  await assert.rejects(feed.checkForUpdates(), (error) => error.statusCode === 403);
});

test('a server that paused itself says so (the app says updates are paused, not that they failed)', async () => {
  const { classifyUpdateError } = await import('./update-controller.mjs');
  const feed = createReleaseFeed({ url: 'https://x.invalid', credentials, version: '0.5.1', bundleId: BUNDLE, dir: tmpdir(), fetch: async () => Response.json({ paused: true }, { status: 503 }) });
  await assert.rejects(feed.checkForUpdates(), (error) => classifyUpdateError(error) === 'paused');
  const busy = createReleaseFeed({ url: 'https://x.invalid', credentials, version: '0.5.1', bundleId: BUNDLE, dir: tmpdir(), fetch: async () => Response.json({ error: 'unavailable' }, { status: 503 }) });
  await assert.rejects(busy.checkForUpdates(), (error) => classifyUpdateError(error) === 'unavailable');
});

test('a download whose SHA-512 is not the release’s is refused, and nothing is kept', { skip: !mac && 'macOS (ditto)' }, async () => {
  const zip = zipOf(fakeApp(mkdtempSync(join(tmpdir(), 'new-')), { version: '0.6.0' }));
  const server = await fakeServer({ zip, release: { version: '0.6.0', sha512: createHash('sha512').update('other bytes').digest('base64'), size: zip.length } });
  const dir = join(mkdtempSync(join(tmpdir(), 'upd-')), 'update');
  try {
    const feed = createReleaseFeed({ url: server.url, credentials, version: '0.5.1', bundleId: BUNDLE, dir });
    let downloaded = false;
    feed.on('update-downloaded', () => { downloaded = true; });
    await assert.rejects(feed.downloadUpdate(), { code: 'ERR_BAD_FILE' });
    assert.equal(downloaded, false);
    assert.equal(feed.staged(), null);
    assert.equal(existsSync(dir), false);
  } finally { server.close(); }
});

test('an app that is another app, or another version, is refused', { skip: !mac && 'macOS (ditto, plutil)' }, async () => {
  for (const inside of [{ version: '0.6.0', id: 'com.example.other' }, { version: '0.5.9' }]) {
    const zip = zipOf(fakeApp(mkdtempSync(join(tmpdir(), 'new-')), inside));
    const server = await fakeServer({ zip, release: { version: '0.6.0', sha512: createHash('sha512').update(zip).digest('base64'), size: zip.length } });
    try {
      const feed = createReleaseFeed({ url: server.url, credentials, version: '0.5.1', bundleId: BUNDLE, dir: join(mkdtempSync(join(tmpdir(), 'upd-')), 'update') });
      await assert.rejects(feed.downloadUpdate(), { code: 'ERR_BAD_FILE' });
      assert.equal(feed.staged(), null);
    } finally { server.close(); }
  }
});

test('the release downloads with progress, unpacks, and takes the old app’s place in a test “Applications”', { skip: !mac && 'macOS (ditto, plutil)' }, async () => {
  const zip = zipOf(fakeApp(mkdtempSync(join(tmpdir(), 'new-')), { version: '0.6.0' }));
  const server = await fakeServer({ zip, release: { version: '0.6.0', sha512: createHash('sha512').update(zip).digest('base64'), size: zip.length } });
  const root = mkdtempSync(join(tmpdir(), 'swap-'));
  const applications = join(root, 'Applications');
  const trashDir = join(root, 'Trash');
  mkdirSync(applications);
  mkdirSync(trashDir);
  const current = fakeApp(applications, { version: '0.5.1' });
  try {
    const feed = createReleaseFeed({ url: server.url, credentials, version: '0.5.1', bundleId: BUNDLE, dir: join(root, 'data', 'update') });
    const progress = [];
    feed.on('download-progress', ({ percent }) => progress.push(percent));
    let downloaded = null;
    feed.on('update-downloaded', ({ version }) => { downloaded = version; });
    await feed.downloadUpdate();
    assert.equal(downloaded, '0.6.0');
    assert.equal(progress.at(-1), 100);
    assert.match(feed.staged(), /Promptcut\.app$/);

    await swapApp({ current, next: feed.staged(), trash: async (path) => renameSync(path, join(trashDir, 'Promptcut.app')) });
    assert.match(readFileSync(join(current, 'Contents', 'Info.plist'), 'utf8'), /<string>0\.6\.0<\/string>/);
    assert.equal(execFileSync(join(current, 'Contents', 'MacOS', 'Promptcut'), { encoding: 'utf8' }).trim(), '0.6.0');
    assert.match(readFileSync(join(trashDir, 'Promptcut.app', 'Contents', 'Info.plist'), 'utf8'), /<string>0\.5\.1<\/string>/);
    assert.deepEqual(readdirSync(applications), ['Promptcut.app'], 'nothing left beside it');
    assert.equal(existsSync(join(root, 'data', 'update', 'app', 'Promptcut.app')), false, 'moved, not copied');
  } finally { server.close(); }
});

test('a swap that cannot put the new app in leaves the old one where it was', async () => {
  const applications = mkdtempSync(join(tmpdir(), 'swap-fail-'));
  const current = fakeApp(applications, { version: '0.5.1' });
  let trashed = false;
  await assert.rejects(swapApp({ current, next: join(applications, 'missing', 'Promptcut.app'), trash: async () => { trashed = true; } }));
  assert.equal(trashed, false);
  assert.match(readFileSync(join(current, 'Contents', 'Info.plist'), 'utf8'), /<string>0\.5\.1<\/string>/);
  assert.deepEqual(readdirSync(applications), ['Promptcut.app']);
});

test('the old app goes only once the new one is in; a last rename that fails puts the old one back', async () => {
  const { rename } = await import('node:fs/promises');
  const applications = mkdtempSync(join(tmpdir(), 'swap-back-'));
  const current = fakeApp(applications, { version: '0.5.1' });
  const order = [];
  const trash = async (path) => { order.push(readdirSync(applications).sort()); await rename(path, join(applications, '..', `trashed-${process.hrtime.bigint()}`)); };
  /* the new one cannot go in */
  const failing = async (from, to) => { if (from.endsWith('.new')) throw Object.assign(new Error('busy'), { code: 'EBUSY' }); return rename(from, to); };
  await assert.rejects(swapApp({ current, next: fakeApp(mkdtempSync(join(tmpdir(), 'new-')), { version: '0.6.0' }), trash, move: failing }), { code: 'EBUSY' });
  assert.deepEqual(order, []);
  assert.match(readFileSync(join(current, 'Contents', 'Info.plist'), 'utf8'), /<string>0\.5\.1<\/string>/);
  assert.deepEqual(readdirSync(applications), ['Promptcut.app']);

  await swapApp({ current, next: fakeApp(mkdtempSync(join(tmpdir(), 'new-')), { version: '0.6.0' }), trash });
  assert.deepEqual(order, [['.Promptcut.app.old', 'Promptcut.app']], 'trashed once the new one is in');
  assert.match(readFileSync(join(current, 'Contents', 'Info.plist'), 'utf8'), /<string>0\.6\.0<\/string>/);
  assert.deepEqual(readdirSync(applications), ['Promptcut.app']);
});

test('a release whose zip has a path out of its folder, or a link out of the app, is refused, and nothing is kept', { skip: !mac && 'macOS (ditto, zipinfo)' }, async () => {
  const outside = join(mkdtempSync(join(tmpdir(), 'evil-')), 'evil.zip');
  execFileSync('/usr/bin/python3', ['-I', '-c', 'import sys, zipfile\nz = zipfile.ZipFile(sys.argv[1], "w")\nz.writestr("../escaped.txt", "x")\nz.writestr("Promptcut.app/Contents/Info.plist", "x")\nz.close()', outside]);
  const linked = fakeApp(mkdtempSync(join(tmpdir(), 'new-')), { version: '0.6.0' });
  symlinkSync('/etc/hosts', join(linked, 'Contents', 'hosts'));
  for (const zip of [readFileSync(outside), zipOf(linked)]) {
    const server = await fakeServer({ zip, release: { version: '0.6.0', sha512: createHash('sha512').update(zip).digest('base64'), size: zip.length } });
    const dir = join(mkdtempSync(join(tmpdir(), 'upd-')), 'update');
    try {
      const feed = createReleaseFeed({ url: server.url, credentials, version: '0.5.1', bundleId: BUNDLE, dir });
      await assert.rejects(feed.downloadUpdate(), { code: 'ERR_BAD_FILE' });
      assert.equal(existsSync(dir), false);
      assert.equal(existsSync(join(dir, '..', 'escaped.txt')), false);
    } finally { server.close(); }
  }
});

test('a download cut off midway fails, and the part downloaded is deleted', async () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'upd-')), 'update');
  const fetch = async (url) => (url.endsWith('/latest')
    ? Response.json({ version: '0.6.0', url: 'https://files.example/release.zip', sha512: 'x', size: 100 })
    : new Response(new ReadableStream({ pull(controller) { controller.enqueue(new Uint8Array(40)); controller.error(Object.assign(new Error('reset'), { code: 'ECONNRESET' })); } })));
  const feed = createReleaseFeed({ url: 'https://releases.example', credentials, version: '0.5.1', bundleId: BUNDLE, dir, fetch });
  await assert.rejects(feed.downloadUpdate(), { code: 'ECONNRESET' });
  assert.equal(existsSync(dir), false);
});

test('an update server or a link that is not HTTPS is not used', async () => {
  let asked = 0;
  const plain = createReleaseFeed({ url: 'http://releases.example', credentials, version: '0.5.1', bundleId: BUNDLE, dir: tmpdir(), fetch: async () => { asked++; return Response.json({}); } });
  await assert.rejects(plain.checkForUpdates(), /HTTPS/);
  assert.equal(asked, 0);
  const link = createReleaseFeed({ url: 'https://releases.example', credentials, version: '0.5.1', bundleId: BUNDLE, dir: tmpdir(), fetch: async () => Response.json({ version: '0.6.0', url: 'http://files.example/a.zip', sha512: 'x' }) });
  await assert.rejects(link.checkForUpdates(), /not a release/);
});

test('a release without a positive size is not one', async () => {
  for (const size of [undefined, 0, -5, '100']) {
    const feed = createReleaseFeed({ url: 'https://releases.example', credentials, version: '0.5.1', bundleId: BUNDLE, dir: tmpdir(),
      fetch: async () => Response.json({ version: '0.6.0', url: 'https://files.example/a.zip', sha512: 'x', size }) });
    await assert.rejects(feed.checkForUpdates(), /not a release/, String(size));
  }
});

test('an app run from the disk image, moved aside by macOS, or in a folder it cannot write is not replaced', async () => {
  assert.equal(await replaceable('/Volumes/Promptcut/Promptcut.app'), false);
  assert.equal(await replaceable('/private/var/folders/x/AppTranslocation/1234/d/Promptcut.app'), false);
  const locked = mkdtempSync(join(tmpdir(), 'ro-'));
  chmodSync(locked, 0o555);
  try {
    assert.equal(await replaceable(join(locked, 'Promptcut.app')), process.getuid?.() === 0);
  } finally { chmodSync(locked, 0o755); }
  assert.equal(await replaceable(join(mkdtempSync(join(tmpdir(), 'apps-')), 'Promptcut.app')), true);
});
