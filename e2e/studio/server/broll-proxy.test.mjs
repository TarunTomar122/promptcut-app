import assert from 'node:assert/strict';
import { createServer, get } from 'node:http';
import { test } from 'node:test';
import { launch } from '../../../packages/promptcut/src/browser.mjs';
import { publicProxy } from '../../../packages/promptcut/studio/server/broll-capture.mjs';

test('Chromium reaches an HTTP page through the capture proxy, which blocks a private redirect and aborts oversized streams', { timeout: 25_000 }, async (t) => {
  const seen = [];
  const upstream = createServer((req, res) => {
    seen.push(req.url);
    if (req.url === '/redirect') { res.writeHead(302, { location: 'http://127.0.0.1/private' }).end(); return; }
    res.writeHead(200, { 'content-type': 'text/html' });
    if (req.url === '/too-large') {
      res.write('<h1>');
      res.end(Buffer.alloc(96 << 10, 'x'));
    } else res.end('<h1>Through the capture proxy</h1>');
  });
  await new Promise((done) => upstream.listen(0, '127.0.0.1', done));
  t.after(() => upstream.close());
  const capture = new AbortController();
  const proxy = await publicProxy(capture, {
    limit: 64 << 10,
    request: (url, { signal }) => new Promise((resolve, reject) => {
      assert.equal(url.hostname, 'capture-fixture.example');
      get({ hostname: '127.0.0.1', port: upstream.address().port, path: url.pathname, signal, agent: false }, resolve).on('error', reject);
    }),
  });
  t.after(proxy.close);
  const browser = await launch({ chromiumSandbox: true, args: ['--disable-quic', `--proxy-server=${proxy.url}`, '--proxy-bypass-list=<-loopback>'] });
  t.after(() => browser.close());
  capture.signal.addEventListener('abort', () => { void browser.close().catch(() => {}); }, { once: true });
  const page = await browser.newPage();
  const site = 'http://capture-fixture.example';
  assert.equal((await page.goto(site + '/page')).status(), 200);
  assert.equal(await page.locator('h1').textContent(), 'Through the capture proxy');
  const png = await page.screenshot();
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  const redirect = await page.goto(site + '/redirect').catch(() => null);
  assert(redirect === null || redirect.status() === 403);
  assert(!seen.includes('/private'));
  await page.goto(site + '/too-large').catch(() => {});
  assert.equal(capture.signal.aborted, true);
  assert.match(capture.signal.reason.message, /byte network budget/);
});
