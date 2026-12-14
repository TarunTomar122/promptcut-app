// @ts-check
import { createServer } from 'node:http';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { connect } from 'node:net';
import { launch } from '../../src/browser.mjs';
import { publicRequest, publicUrl, resolvePublic } from '../../src/public-network.mjs';
import { publicSourceUrl } from './asset-source-record.mjs';
import { freshAssetName } from './asset-sources.mjs';
import { imageSize, landing } from './providers/common.mjs';
import { endpoint, publicJson } from './broll-providers.mjs';

/** Chromium's HTTP proxy counts bytes in both directions, including encrypted CONNECT tunnels.
 * @param {AbortController} capture
 */
export async function publicProxy(capture, { limit = 64 << 20, connections = 32, request = publicRequest } = {}) {
  const signal = capture.signal;
  signal.throwIfAborted();
  let remaining = limit;
  let active = 0;
  const count = (/** @type {number} */ bytes) => {
    remaining -= bytes;
    if (remaining >= 0) return null;
    const error = new Error(`Web capture exceeded its ${limit} byte network budget.`);
    capture.abort(error);
    return error;
  };
  const headerBytes = (/** @type {string[]} */ headers, /** @type {string} */ start) =>
    Buffer.byteLength(start) + Buffer.byteLength(headers.join('\r\n')) + 4;
  const meter = () => new Transform({
    transform(chunk, _encoding, done) { done(count(chunk.length), chunk); },
  });
  const proxy = createServer(async (req, res) => {
    if (active >= connections) { res.writeHead(503, { connection: 'close' }).end(); return; }
    active++;
    try {
      const over = count(headerBytes(req.rawHeaders, `${req.method} ${req.url} HTTP/${req.httpVersion}`));
      if (over) throw over;
      const url = publicUrl(req.url ?? '');
      if (url.protocol !== 'http:' || (url.port && url.port !== '80') || !['GET', 'HEAD'].includes(req.method ?? '')) throw new Error();
      const headers = { ...req.headers };
      delete headers['proxy-connection'];
      delete headers['proxy-authorization'];
      const remote = await request(url, { method: req.method, headers, signal });
      const overHeaders = count(headerBytes(remote.rawHeaders, `HTTP/${remote.httpVersion} ${remote.statusCode} ${remote.statusMessage}`));
      if (overHeaders) { remote.destroy(); throw overHeaders; }
      const size = Number(remote.headers['content-length']);
      if (req.method !== 'HEAD' && size > remaining) {
        remote.destroy();
        throw count(size);
      }
      res.writeHead(remote.statusCode ?? 502, remote.headers);
      await pipeline(remote, meter(), res, { signal });
    } catch {
      if (!res.headersSent && !res.destroyed) res.writeHead(403);
      res.end();
    } finally { active--; }
  });
  /** @type {Set<import('node:net').Socket>} */
  const sockets = new Set();
  proxy.on('connection', (client) => {
    if (sockets.size >= connections || signal.aborted) { client.destroy(); return; }
    sockets.add(client);
    client.once('close', () => sockets.delete(client));
  });
  proxy.on('connect', async (req, client, head) => {
    client.on('error', () => client.destroy());
    if (active >= connections || signal.aborted) { client.destroy(); return; }
    active++;
    let connected = false;
    try {
      const authority = req.url ?? '';
      if (!/^(?:\[[a-f0-9:]+\]|[\w.-]+):443$/i.test(authority)) throw new Error();
      const url = publicUrl(`https://${authority}`);
      const { address } = await resolvePublic(url.hostname, undefined, signal);
      if (client.destroyed || signal.aborted) return;
      const remote = connect(443, address);
      connected = true;
      client.once('close', () => { active--; remote.destroy(); });
      remote.on('error', () => client.destroy());
      remote.once('close', () => client.destroy());
      remote.once('connect', () => {
        if (head.length && count(head.length)) { remote.destroy(); return; }
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) remote.write(head);
        const upstream = meter(), downstream = meter();
        upstream.on('error', () => remote.destroy());
        downstream.on('error', () => client.destroy());
        client.pipe(upstream).pipe(remote);
        remote.pipe(downstream).pipe(client);
      });
    } catch {
      client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    } finally { if (!connected) active--; }
  });
  const close = () => {
    signal.removeEventListener('abort', close);
    for (const socket of sockets) socket.destroy();
    proxy.close();
  };
  await new Promise((done, fail) => proxy.once('error', fail).listen(0, '127.0.0.1', () => done(null)));
  signal.addEventListener('abort', close, { once: true });
  if (signal.aborted) { close(); signal.throwIfAborted(); }
  const address = /** @type {import('node:net').AddressInfo} */ (proxy.address());
  return { url: `http://127.0.0.1:${address.port}`, close };
}

/** @param {string} value */
export function postUrl(value) {
  const url = publicUrl(value);
  const match = /^\/([a-z0-9_]+)\/status\/(\d+)\/?$/i.exec(url.pathname);
  if (!['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com'].includes(url.hostname) || url.port || !match) {
    throw new Error('post-shot needs a public X/Twitter post URL.');
  }
  return `https://twitter.com/${match[1]}/status/${match[2]}`;
}

/** @param {string} address @param {AbortSignal} signal @param {typeof publicJson} [json] */
export async function readPost(address, signal, json = publicJson) {
  const oembed = await json(endpoint('https://publish.twitter.com/oembed', { url: postUrl(address), omit_script: 'true', dnt: 'true' }), signal);
  if (typeof oembed?.html !== 'string') throw new Error('X returned no embeddable post.');
  return oembed;
}

/** @type {import('./providers/contract.mjs').Provider['run']} */
async function shot(verb, args, ctx) {
  const post = verb === 'post-shot';
  const address = post ? postUrl(String(args.url)) : publicUrl(String(args.url)).href;
  const capture = new AbortController();
  const timeout = AbortSignal.timeout(45_000);
  const outer = AbortSignal.any([ctx.signal, timeout]);
  const stop = () => capture.abort(outer.reason);
  if (outer.aborted) stop();
  else outer.addEventListener('abort', stop, { once: true });
  const proxy = post ? null : await publicProxy(capture).catch((error) => {
    outer.removeEventListener('abort', stop);
    throw error;
  });
  const browser = await launch({
    chromiumSandbox: true,
    args: ['--disable-quic', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
      ...(proxy ? [`--proxy-server=${proxy.url}`, '--proxy-bypass-list=<-loopback>'] : [])],
  }).catch((error) => {
    outer.removeEventListener('abort', stop);
    proxy?.close();
    throw error;
  });
  const cancel = () => { void browser.close().catch(() => {}); };
  capture.signal.addEventListener('abort', cancel, { once: true });
  try {
    capture.signal.throwIfAborted();
    const page = await browser.newPage({
      viewport: { width: post ? 700 : Number(args.width ?? 1440), height: 900 },
      deviceScaleFactor: 2,
      colorScheme: args.dark ? 'dark' : 'light', serviceWorkers: 'block', acceptDownloads: false,
    });
    page.setDefaultTimeout(10_000);
    await page.context().routeWebSocket('**/*', (socket) => socket.close());
    await page.context().route('**/*', (route) => {
      if (post || !['GET', 'HEAD'].includes(route.request().method())) return route.abort();
      try {
        const url = publicUrl(route.request().url());
        if (url.port) return route.abort();
        return route.continue();
      } catch { return route.abort(); }
    });
    /** @type {import('./asset-sources.mjs').Source} */
    const source = { provider: post ? 'x-oembed' : 'web', source_url: address, page_url: address, kind: verb };
    let bytes;
    let pageInfo;
    if (post) {
      const oembed = await readPost(address, capture.signal);
      const postText = await page.evaluate((html) => {
        const quote = new DOMParser().parseFromString(html, 'text/html').querySelector('blockquote');
        const paragraphs = [...(quote?.querySelectorAll('p') ?? [])].map((p) => {
          p.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
          return p.textContent ?? '';
        });
        const date = quote?.querySelector(':scope > a:last-child')?.textContent?.trim() ?? '';
        return { body: paragraphs.join('\n\n').trim(), date };
      }, String(oembed.html));
      if (!postText.body) throw new Error('The post has no public text in its oEmbed response.');
      const author = typeof oembed.author_name === 'string' ? oembed.author_name : '';
      const canonical = typeof oembed.url === 'string' ? postUrl(oembed.url) : address;
      source.page_url = canonical;
      const handle = new URL(canonical).pathname.split('/')[1];
      source.author = author || handle;
      source.attribution = `@${handle} on X`;
      source.title = postText.body.slice(0, 100);
      await page.setContent(`<!doctype html><meta charset="utf-8"><style>
        * { box-sizing: border-box; }
        :root { color-scheme: light dark; }
        body { margin: 0; font: 17px system-ui; }
        article { padding: 30px; border: 1px solid light-dark(#d8dce3, #333a44); border-radius: 20px;
          background: light-dark(#fff, #15191f); color: light-dark(#161b24, #f0f3f8); }
        header { display: flex; justify-content: space-between; gap: 20px; font-weight: 700; }
        small, footer { color: light-dark(#48566a, #aab8ca); }
        p { font-size: 23px; line-height: 1.42; white-space: pre-wrap; overflow-wrap: anywhere; }
        </style><article><header><div><span id="author"></span><br><small id="handle"></small></div><span>X</span></header><p></p><footer></footer></article>`);
      await page.evaluate(({ author, handle, body, date }) => {
        for (const [selector, text] of Object.entries({ '#author': author || handle, '#handle': '@' + handle, p: body, footer: date })) {
          const el = document.querySelector(selector);
          if (el) el.textContent = text;
        }
      }, { author, handle, ...postText });
      bytes = await page.locator('article').screenshot({ animations: 'disabled' });
    } else {
      const response = await page.goto(address, { waitUntil: 'domcontentloaded', timeout: 25_000 });
      if (!response?.ok() || !/^(text\/html|application\/xhtml\+xml)\b/i.test(response.headers()['content-type'] ?? '')) {
        throw new Error(`The page did not return web content (HTTP ${response?.status() ?? 'unknown'}).`);
      }
      await page.waitForLoadState('load', { timeout: 5000 }).catch(() => {});
      /* pages that reveal their content with scripts (fade-ins on scroll, hydration): settled before the shot */
      await page.waitForLoadState('networkidle', { timeout: 6000 }).catch(() => {});
      // Don't scroll a viewport capture away from the product (or its URL fragment).
      // Prime offscreen media for full-page captures only. Smooth scrolling can take
      // longer than the capture itself, so explicitly restore the starting position.
      if (args.full) await page.evaluate(async () => {
        const top = window.scrollY, left = window.scrollX;
        const tall = Math.min(4000, document.documentElement.scrollHeight);
        for (let y = 0; y < tall; y += 600) {
          window.scrollTo({ top: y, behavior: 'instant' });
          await new Promise((done) => setTimeout(done, 120));
        }
        window.scrollTo({ top, left, behavior: 'instant' });
      }).catch(() => {});
      await page.waitForTimeout(1500);
      /* any other cookie or consent popup, hidden (never answered): a fixed box that speaks of cookies or consent */
      await page.evaluate(() => {
        for (const el of document.querySelectorAll('body *')) {
          const style = getComputedStyle(el);
          if (style.position !== 'fixed' && style.position !== 'sticky') continue;
          const box = el.getBoundingClientRect();
          if (box.width * box.height > innerWidth * innerHeight * 0.7 && !/cookie|consent/i.test(el.id + el.className)) continue;
          if (/\b(cookies?|consent|gdpr)\b/i.test(el.textContent ?? '') && !el.querySelector('main, article, h1')) /** @type {HTMLElement} */ (el).style.setProperty('display', 'none', 'important');
        }
      }).catch(() => {});
      // Remove common consent overlays from this isolated capture without sending a consent action.
      await page.addStyleTag({ content: '#onetrust-banner-sdk, #onetrust-pc-sdk, .onetrust-pc-dark-filter, #CybotCookiebotDialog, #CybotCookiebotDialogBodyUnderlay, #didomi-host, .qc-cmp2-container { display: none !important }' }).catch(() => {});
      source.page_url = publicUrl(page.url()).href;
      source.title = await page.title();
      // Keep untrusted page copy separate from the project and the user's instructions.
      pageInfo = await page.evaluate(() => ({
        title: document.title.slice(0, 180),
        description: document.querySelector('meta[name="description"]')?.getAttribute('content')?.slice(0, 500),
        visibleText: document.body.innerText.trim().slice(0, 2400),
      }));
      if (typeof args['scroll-to'] === 'string') await page.getByText(args['scroll-to']).first().scrollIntoViewIfNeeded();
      const target = typeof args.selector === 'string' ? page.locator(args.selector).first() : null;
      const width = Number(args.width ?? 1440);
      const box = target ? await target.boundingBox() : null;
      const pixels = box ? box.width * box.height
        : args.full ? await page.evaluate(() => document.documentElement.scrollWidth * document.documentElement.scrollHeight) : width * 900;
      if (pixels * 4 > 24_000_000) throw new Error('The capture is too large. Use --selector, a smaller --width, or omit --full.');
      bytes = target ? await target.screenshot({ animations: 'disabled' }) : await page.screenshot({ fullPage: args.full === true, animations: 'disabled' });
    }
    const path = landing('image', args.out ?? freshAssetName(source.title || new URL(address).hostname), 'png');
    const size = imageSize(bytes);
    return { files: [{ path, bytes, source }], index: [{ src: path, kind: 'image', ...size }],
      receipt: { provider: source.provider, ...(pageInfo ? { untrustedPageContent: pageInfo } : {}), images: [{ src: path, ...size, bytes: bytes.length, page: publicSourceUrl(source.page_url) }] } };
  } catch (error) {
    capture.signal.throwIfAborted();
    throw error;
  } finally {
    outer.removeEventListener('abort', stop);
    capture.signal.removeEventListener('abort', cancel);
    capture.abort();
    await browser.close();
  }
}

/** @type {import('./providers/contract.mjs').Provider} */
export const webShots = {
  id: 'web-shots', name: 'Web captures', env: '', keysUrl: '', billingUrl: '',
  verbs: ['web-shot', 'post-shot'], ready: () => true, run: shot,
};
