// After make-entries.py, run with Node and ffmpeg from the checkout. Chromium comes from the package's browser.
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from 'promptcut/browser';

const root = new URL('../', import.meta.url);
const { items } = JSON.parse(await readFile(new URL('../index.json', root), 'utf8'));
const types = { html: 'text/html', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript', svg: 'image/svg+xml', ttf: 'font/ttf' };
const server = createServer(async (req, res) => {
  if (!/^\/[a-z-]+\/files\/[a-zA-Z0-9.-]+$/.test(req.url)) return res.writeHead(404).end();
  const type = types[req.url.split('.').at(-1)];
  if (!type) return res.writeHead(404).end();
  try {
    const data = await readFile(new URL(req.url.slice(1), root));
    res.writeHead(200, { 'content-type': type }).end(data);
  } catch { res.writeHead(404).end(); }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const tmp = await mkdtemp(join(tmpdir(), 'promptcut-kit-'));
let browser;
try {
  browser = await launch();
  const page = await browser.newPage({ viewport: { width: 640, height: 360 } });
  await page.addInitScript(() => { window.filmHost = {}; });
  for (const { id, src } of items.filter((item) => item.cat === 'broll' && !['broll/bar-chart', 'broll/terminal'].includes(item.id))) {
    const folder = id.split('/')[1];
    if (process.argv.length > 2 && !process.argv.slice(2).includes(folder)) continue;
    const out = fileURLToPath(new URL(folder + '/', root));
    await page.goto(`http://127.0.0.1:${server.address().port}/${folder}/files/${src}`);
    await page.evaluate(() => film.ready.then(() => film.frame(1.4)));
    await page.screenshot({ path: join(out, 'poster.jpg'), type: 'jpeg', quality: 90 });
    for (let i = 0; i < 45; i++) {
      await page.evaluate((t) => film.frame(t), i / 15);
      await page.screenshot({ path: join(tmp, `${String(i).padStart(3, '0')}.jpg`), type: 'jpeg', quality: 90 });
    }
    execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-framerate', '15', '-i', join(tmp, '%03d.jpg'),
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', join(out, 'preview.mp4')]);
    console.log(id);
  }
} finally {
  await browser?.close();
  server.close();
  await rm(tmp, { force: true, recursive: true });
}
