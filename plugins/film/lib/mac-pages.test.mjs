import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { deflateSync, inflateSync } from 'node:zlib';
import { launch, serve } from './host.mjs';
import { MacPagesUnsupported, cropOf, macPages, stretches } from './mac-pages.mjs';

/** A PNG of one color, w × h. */
function png(w, h, [r, g, b]) {
  const crc = (/** @type {Buffer} */ buf) => { let c = ~0; for (const x of buf) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; };
  const chunk = (/** @type {string} */ type, /** @type {Buffer} */ data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]), out = Buffer.alloc(8 + data.length + 4);
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc(body), 8 + data.length);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3).map((_, i) => [r, g, b][i % 3])]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head),
    chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: h }, () => row)))), chunk('IEND', Buffer.alloc(0))]);
}

/** A PNG's pixels (8 bits, RGB or RGBA, not interlaced): `at(x, y)` is [r, g, b, a]. */
function pixels(file) {
  const buf = readFileSync(file);
  let w = 0, h = 0, n = 4;
  const data = [];
  for (let at = 8; at < buf.length;) {
    const size = buf.readUInt32BE(at), type = buf.toString('latin1', at + 4, at + 8), body = buf.subarray(at + 8, at + 8 + size);
    if (type === 'IHDR') { w = body.readUInt32BE(0); h = body.readUInt32BE(4); assert.equal(body[8], 8); assert.ok(body[9] === 6 || body[9] === 2); n = body[9] === 6 ? 4 : 3; }
    if (type === 'IDAT') data.push(body);
    at += 12 + size;
  }
  const raw = inflateSync(Buffer.concat(data)), line = w * n, out = Buffer.alloc(line * h);
  for (let y = 0; y < h; y++) {
    const filter = raw[y * (line + 1)];
    for (let i = 0; i < line; i++) {
      const left = i >= n ? out[y * line + i - n] : 0, up = y ? out[(y - 1) * line + i] : 0, corner = y && i >= n ? out[(y - 1) * line + i - n] : 0;
      const p = left + up - corner, pa = Math.abs(p - left), pb = Math.abs(p - up), pc = Math.abs(p - corner);
      const add = [0, left, up, (left + up) >> 1, pa <= pb && pa <= pc ? left : pb <= pc ? up : corner][filter];
      out[y * line + i] = (raw[y * (line + 1) + 1 + i] + add) & 255;
    }
  }
  return { w, h, at: (/** @type {number} */ x, /** @type {number} */ y) => [...out.subarray((y * w + x) * n, (y * w + x) * n + n), ...(n === 3 ? [255] : [])] };
}

const FILM = (/** @type {string} */ tracks, /** @type {string} */ css = '') => `<!doctype html><html><head><meta name="viewport" content="width=320, height=180"><style>${css}</style></head><body>
${tracks}</body></html>`;
const PAGE = (/** @type {string} */ body, /** @type {string} */ css = '') => `<!doctype html><html><head><meta charset="utf-8"><style>html, body { margin: 0; background: transparent; overflow: hidden; } ${css}</style></head><body>${body}</body></html>`;

/** A folder with a film in it, served, and a browser. */
async function stage(t, files) {
  const dir = mkdtempSync(join(tmpdir(), 'pc-mac-pages-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  mkdirSync(join(dir, 'out'));
  const site = await serve(dir);
  t.after(() => site.close());
  const browser = await launch();
  t.after(() => browser.close());
  /** @param {Record<string, any>} [over] */
  const draw = async (over = {}) => {
    /** @type {{ a: number, b: number, file: string | null, x: number, y: number }[]} */
    const parts = [];
    const result = await macPages({ browser, site, entry: 'film.html', root: dir, fps: 10, frames: 30, duration: 3, size: { w: 320, h: 180 }, dir: join(dir, 'out'),
      emit: async (p) => { parts.push(p); }, ...over });
    return { parts, result };
  };
  return { dir, site, browser, draw };
}

/** The stretches told cover [0, frames) one after another. */
function whole(parts, frames) {
  let at = 0;
  for (const p of parts) {
    assert.equal(p.a, at, 'no gap');
    assert.ok(Number.isInteger(p.b) && p.b > p.a, 'whole frames');
    assert.ok(p.file === null || isAbsolute(p.file));
    at = p.b;
  }
  assert.equal(at, frames);
}
const fileAt = (parts, f) => parts.find((p) => f >= p.a && f < p.b);

test('frames are cut in stretches from 0, a short one first; a small box of pages is the part drawn', () => {
  assert.deepEqual(stretches(20, 30, 120), [{ a: 0, b: 20 }]);
  assert.deepEqual(stretches(300, 30, 120), [{ a: 0, b: 30 }, { a: 30, b: 150 }, { a: 150, b: 270 }, { a: 270, b: 300 }]);
  assert.equal(cropOf('', 1, { w: 320, h: 180 }), null);
  assert.deepEqual(cropOf('10,20,110,60', 1, { w: 320, h: 180 }), { x: 9, y: 19, w: 102, h: 42 });
  assert.deepEqual(cropOf('10.5,20,110,60', 2, { w: 640, h: 360 }), { x: 20, y: 39, w: 201, h: 82 });
  /* most of the frame: the whole frame; out of the frame: nothing */
  assert.equal(cropOf('0,0,320,150', 1, { w: 320, h: 180 }), null);
  assert.deepEqual(cropOf('400,0,500,90', 1, { w: 320, h: 180 }), { x: 0, y: 0, w: 0, h: 0 });
});

test('the pages alone, in order: a still page drawn once, a moving one frame by frame, footage and captions left out', { timeout: 120_000 }, async (t) => {
  const { draw } = await stage(t, {
    'still.png': png(320, 180, [0, 200, 0]),
    'words.vtt': 'WEBVTT\n\n00:00:00.000 --> 00:00:03.000\nWORDS WORDS WORDS WORDS\n',
    /* a badge from 0.5 s on, in a small box (the page at half its size); a card over the whole stage from 1 to 2, fading in, held, fading out */
    'badge.html': PAGE('<div style="position:absolute;inset:0;background:rgb(255,0,0)"></div>'),
    'card.html': PAGE('<div id="c"></div>', '#c { position: absolute; left: 200px; top: 100px; width: 80px; height: 60px; background: rgb(0,0,255); animation: fade 1s linear both; } @keyframes fade { 0% { opacity: 0 } 30% { opacity: 1 } 70% { opacity: 1 } 100% { opacity: 0.1 } }'),
    'film.html': FILM(`<section><track kind="captions" src="words.vtt"></section>
<section><iframe id="card" src="card.html#t=0,1" at="1"></iframe></section>
<section><iframe id="badge" src="badge.html#t=0,2.5" at="0.5" style="left: 10px; top: 20px; width: 160px; height: 90px"></iframe></section>
<section><img id="still" src="still.png#t=0,3"></section>`, 'body { background: rgb(9, 9, 9); }'),
  });
  for (const workers of [1, 3]) {
    const { parts, result } = await draw({ workers });
    whole(parts, 30);
    assert.equal(result.intervals, parts.length);
    assert.equal(result.pictures, new Set(parts.filter((p) => p.file).map((p) => p.file)).size);
    /* no page on: nothing, though a still and captions are */
    assert.deepEqual(parts[0], { a: 0, b: 5, file: null, x: 0, y: 0 });
    /* the badge alone, before the card and after it: one picture, its box alone */
    const badge = fileAt(parts, 5);
    assert.equal(badge.b, 10);
    assert.deepEqual([badge.x, badge.y], [9, 19]);
    assert.equal(fileAt(parts, 20).file, badge.file);
    assert.deepEqual([fileAt(parts, 20).a, fileAt(parts, 29).b], [20, 30]);
    const small = pixels(badge.file);
    assert.deepEqual([small.w, small.h], [162, 92]);
    assert.deepEqual(small.at(50, 20), [255, 0, 0, 255]);
    assert.equal(small.at(0, 0)[3], 0, 'clear around the badge');
    /* the card: every frame of its fades a picture of its own, the frames it is held one picture */
    const fades = [10, 11, 12, 18, 19].map((f) => fileAt(parts, f));
    for (const p of fades) assert.equal(p.b - p.a, 1);
    assert.equal(new Set(fades.map((p) => p.file)).size, fades.length);
    assert.deepEqual([fileAt(parts, 13).a, fileAt(parts, 13).b], [13, 18]);
    assert.ok(!fades.some((p) => p.file === fileAt(parts, 13).file) && fileAt(parts, 13).file !== badge.file);
    const full = pixels(fileAt(parts, 15).file);
    assert.deepEqual([full.w, full.h, fileAt(parts, 15).x, fileAt(parts, 15).y], [320, 180, 0, 0]);
    assert.deepEqual(full.at(240, 130), [0, 0, 255, 255]);
    assert.deepEqual(full.at(50, 40), [255, 0, 0, 255]);
    /* neither the still, nor the film's ground, nor the captions (drawn low in the middle) */
    assert.equal(full.at(300, 40)[3], 0);
    for (let x = 20; x < 300; x += 4) for (let y = 120; y < 176; y += 4) if (!(x >= 199 && x < 281 && y >= 99 && y < 161)) assert.equal(full.at(x, y)[3], 0, `clear at ${x}, ${y}`);
    /* half faded in: half there */
    const half = pixels(fileAt(parts, 11).file).at(240, 130);
    assert.ok(half[3] > 60 && half[3] < 110 && half[2] > 250, String(half));
  }
  /* a range of the film: output frame 0 is the film's frame 12, and the whole frame when parts are not wanted */
  const { parts } = await draw({ first: 12, frames: 10, crop: false });
  whole(parts, 10);
  assert.deepEqual(parts.map((p) => [p.a, p.b]), [[0, 1], [1, 6], [6, 7], [7, 8], [8, 10]]);
  assert.deepEqual([pixels(parts.at(-1).file).w, parts.at(-1).x], [320, 0]);
});

test('twice the stage: drawn at that scale, a part in the output\'s pixels', { timeout: 120_000 }, async (t) => {
  const { draw } = await stage(t, {
    'badge.html': PAGE('<div style="position:absolute;inset:0;background:rgb(255,0,0)"></div>'),
    'film.html': FILM('<section><iframe id="badge" src="badge.html#t=0,3" style="left: 10px; top: 20px; width: 160px; height: 90px"></iframe></section>'),
  });
  const { parts } = await draw({ size: { w: 640, h: 360 } });
  whole(parts, 30);
  assert.equal(new Set(parts.map((p) => p.file)).size, 1);
  assert.deepEqual([parts[0].x, parts[0].y], [19, 39]);
  const shot = pixels(parts[0].file);
  assert.deepEqual([shot.w, shot.h], [322, 182]);
  assert.deepEqual(shot.at(100, 40), [255, 0, 0, 255]);
  await assert.rejects(draw({ size: { w: 640, h: 400 } }), MacPagesUnsupported);
});

test('a scene a script draws on a canvas is taken a picture of at every frame, the same picture kept once', { timeout: 180_000 }, async (t) => {
  /* a bar that grows for the scene's first half second (frames 10 to 14 of the film), then stands */
  const scene = `<!doctype html><html><head><style>html, body { margin: 0; background: transparent; } canvas { display: block; }</style></head><body>
<canvas id="c" width="320" height="180"></canvas><script>
const g = document.getElementById('c').getContext('2d');
const frame = (t) => { g.clearRect(0, 0, 320, 180); g.fillStyle = '#f00'; g.fillRect(0, 0, 20 + 40 * Math.round(Math.min(t, 0.4) * 10), 90); };
window.film = { width: 320, height: 180, duration: 2, frame, ready: Promise.resolve().then(() => frame(0)) };
</script></body></html>`;
  const { draw } = await stage(t, { 'page.html': scene, 'film.html': FILM('<section><iframe id="page" src="page.html#t=0,2" at="1"></iframe></section>') });
  for (const workers of [1, 2]) {
    const { parts } = await draw({ workers });
    whole(parts, 30);
    const on = parts.filter((p) => p.file);
    /* nothing before the scene; a picture a frame while the bar grows; then one picture for all it stands */
    assert.equal(parts[0].file, null);
    assert.equal(on[0].a, 10);
    const widths = on.map((p) => { const shot = pixels(p.file); let w = 0; while (w < shot.w && shot.at(w, 40 - p.y)[3] === 255 && shot.at(w, 40 - p.y)[0] === 255) w++; return w + p.x; });
    assert.deepEqual(widths.slice(0, 5), [20, 60, 100, 140, 180], `workers ${workers}`);
    assert.ok(widths.slice(5).every((w) => w === 180));
    /* the bar standing is one picture within each stretch a page drew, not one a frame */
    assert.ok(on.length <= 5 + 3, `${on.length} pictures`);
    assert.equal(new Set(on.slice(0, 5).map((p) => p.file)).size, 5);
  }
});

test('a page with the library\'s still script is read as markup and CSS: one picture while it stands; any other script is a program', { timeout: 120_000 }, async (t) => {
  const LIBRARY = '/* a library effect */\nwindow.film = { frame() {} };\nif (!window.filmHost) {\n  const t0 = performance.now();\n  const loop = () => { const t = (performance.now() - t0) / 1000; window.film.frame(window.film.duration ? t % window.film.duration : t); requestAnimationFrame(loop); };\n  loop();\n}';
  const shade = '<div style="position:absolute;inset:0;background:rgba(0,0,0,.5)"></div>';
  const effect = PAGE(`${shade}<script>${LIBRARY}</script>`);
  /* the same empty frame, and a script of its own beside it: nothing says what that one draws */
  {
    const { draw } = await stage(t, { 'page.html': PAGE(`${shade}<script>${LIBRARY}</script><script>window.more = 1;</script>`), 'film.html': FILM('<section><iframe id="page" src="page.html#t=0,3" at="0"></iframe></section>') });
    const { parts } = await draw({ crop: false });
    assert.ok(parts.some((p) => p.once), 'a page with another script is drawn a frame at a time');
  }
  const { draw } = await stage(t, { 'page.html': effect, 'film.html': FILM('<section><iframe id="page" src="page.html#t=0,3" at="0"></iframe></section>') });
  const { parts, result } = await draw({ crop: false });
  whole(parts, 30);
  assert.equal(new Set(parts.map((p) => p.file)).size, 1, 'one picture for the whole film');
  assert.ok(result.pictures <= 2, `${result.pictures} pictures taken`);
  assert.ok(parts.every((p) => !p.once), 'a picture told by its reading');
});

test('the pages asked for are drawn alone, and a photo left to the browser is drawn with them, once', { timeout: 120_000 }, async (t) => {
  const box = (/** @type {number} */ left, /** @type {string} */ color) => PAGE(`<div style="position:absolute;left:${left}px;top:0;width:40px;height:40px;background:${color}"></div>`);
  const { draw } = await stage(t, {
    'still.png': png(320, 180, [0, 200, 0]), 'a.html': box(0, 'rgb(255,0,0)'), 'b.html': box(100, 'rgb(0,0,255)'),
    'film.html': FILM('<section><iframe id="a" src="a.html#t=0,3" at="0"></iframe></section><section><iframe id="b" src="b.html#t=0,3" at="0"></iframe></section>'
      + '<section><img id="still" src="still.png#t=0,2" at="1" style="left: 200px; top: 100px; width: 80px; height: 45px"></section>'),
  });
  /** what a drawing shows at a frame: the pixel in page a's box, in page b's, and in the photo's */
  const seen = (/** @type {any[]} */ parts, /** @type {number} */ f) => {
    const part = parts.find((p) => p.a <= f && f < p.b);
    if (!part?.file) return [0, 0, 0];
    const px = pixels(part.file);
    return [px.at(10, 10), px.at(110, 10), px.at(240, 120)].map((c) => c[3]);
  };
  const all = await draw({ crop: false });
  whole(all.parts, 30);
  assert.deepEqual(seen(all.parts, 15), [255, 255, 0], 'both pages, the photo off as all footage is');
  const only = await draw({ crop: false, pages: { only: ['a'] } });
  assert.deepEqual(seen(only.parts, 15), [255, 0, 0], 'page a alone');
  const rest = await draw({ crop: false, pages: { skip: ['a'], clips: ['still'], placed: true } });
  whole(rest.parts, 30);
  assert.deepEqual(seen(rest.parts, 5), [0, 255, 0], 'the rest: page b, the photo not on yet');
  assert.deepEqual(seen(rest.parts, 15), [0, 255, 255], 'and the photo once it is on');
  /* the photo standing is one picture, told by its box and look: not one a frame */
  assert.equal(new Set(rest.parts.filter((p) => p.a >= 10).map((p) => p.file)).size, 1);
});

test('a page that is more than markup and CSS, or not simply over the footage, is refused', { timeout: 180_000 }, async (t) => {
  const plain = PAGE('<p>plain</p>');
  const { dir, draw } = await stage(t, { 'still.png': png(320, 180, [0, 200, 0]), 'plain.html': plain, 'film.html': '' });
  const page = '<section><iframe id="page" src="page.html#t=0,1" at="2"></iframe></section>';
  /** @type {[string, RegExp, string, string, string][]} what is refused, why, its page, the film's tracks, the film's CSS */
  const refused = [
    ['SMIL', /<animate>/, PAGE('<svg><rect width="9" height="9"><animate attributeName="x" from="0" to="9" dur="1s"/></rect></svg>'), page, ''],
    ['a blend with the footage', /page "page" blends/, plain, page, '#page { mix-blend-mode: screen; }'],
    ['a page under a still', /page "page" is under clip "still"/, plain, `<section><img id="still" src="still.png#t=0,3"></section>${page}`, ''],
    ['a camera in 3D', /3D/, plain, page, 'body { perspective: 800px; }'],
  ];
  for (const [what, why, html, tracks, css] of refused) {
    writeFileSync(join(dir, 'page.html'), html);
    writeFileSync(join(dir, 'film.html'), FILM(tracks, css));
    for (const workers of [1, 2]) {
      /** @type {number[]} */
      const told = [];
      await assert.rejects(draw({ workers, emit: (/** @type {any} */ p) => { told.push(p.a); } }), (e) => {
        assert.ok(e instanceof MacPagesUnsupported, `${what}: ${e}`);
        assert.equal(e.code, 'MAC_PAGES_UNSUPPORTED');
        assert.match(e.message, why, what);
        return true;
      }, what);
      /* with one page drawing, the film is looked over before any frame is told */
      if (workers === 1) assert.deepEqual(told, [], what);
    }
  }
  /* a page over a still is the usual film */
  writeFileSync(join(dir, 'page.html'), plain);
  writeFileSync(join(dir, 'film.html'), FILM(`${page}<section><img id="still" src="still.png#t=0,3"></section>`));
  whole((await draw()).parts, 30);
});

test('cancelled, or failed by the one it tells: it stops and says so', { timeout: 120_000 }, async (t) => {
  const { draw, browser } = await stage(t, {
    'card.html': PAGE('<div id="c"></div>', '#c { position: absolute; inset: 0; background: blue; animation: fade 3s linear both; } @keyframes fade { from { opacity: 0 } to { opacity: 1 } }'),
    'film.html': FILM('<section><iframe id="card" src="card.html#t=0,3"></iframe></section>'),
  });
  const before = new AbortController();
  before.abort();
  await assert.rejects(draw({ signal: before.signal }), /^Error: cancelled$/);
  const during = new AbortController();
  let told = 0;
  await assert.rejects(draw({ signal: during.signal, frames: 300, duration: 30, emit: () => { if (++told === 3) during.abort(); } }), /^Error: cancelled$/);
  assert.ok(told >= 3 && told < 300);
  await assert.rejects(draw({ emit: () => { throw new Error('the engine stopped'); } }), /the engine stopped/);
  /* its pages are closed whichever way it ends */
  assert.equal(browser.contexts().length, 0);
  await assert.rejects(draw({ frames: 0 }), TypeError);
});

test('a picture no later stretch shows is let go of, and never told again after it', { timeout: 180_000 }, async (t) => {
  /* a box that moves all through a long film (a picture a frame), then the same pictures again in a second showing */
  const mover = PAGE('<div class="b"></div>', '.b { position: absolute; top: 20px; width: 30px; height: 30px; background: rgb(255,0,0); animation: go 30s linear both; } @keyframes go { from { left: 0 } to { left: 280px } }');
  const { draw } = await stage(t, { 'page.html': mover, 'film.html': FILM('<section><iframe id="one" src="page.html#t=0,30" at="0"></iframe><iframe id="two" src="page.html#t=0,30" at="30"></iframe></section>') });
  /** @type {(string | { a: number, b: number, file: string | null })[]} what was said, in order: a stretch told, or a file let go of */
  const said = [];
  const { parts, result } = await draw({ crop: false, frames: 600, duration: 60, workers: 3,
    emit: async (/** @type {any} */ p) => { said.push(p); }, retire: (/** @type {string} */ file) => { said.push(file); } });
  assert.equal(parts.length, 0);
  const rows = said.filter((s) => typeof s !== 'string');
  whole(rows, 600);
  const gone = said.filter((s) => typeof s === 'string');
  assert.ok(gone.length > 200, `${gone.length} pictures let go of before the end, of ${result.pictures}`);
  assert.equal(new Set(gone).size, gone.length, 'each once');
  for (const file of gone) {
    const at = said.indexOf(file);
    assert.ok(said.slice(0, at).some((s) => typeof s !== 'string' && s.file === file), 'told before it went');
    assert.ok(!said.slice(at + 1).some((s) => typeof s !== 'string' && s.file === file), 'not told after it went');
  }
  /* the second showing reads as the first did: what had gone is drawn again, the same picture */
  const first = rows.find((r) => r.a <= 100 && 100 < r.b), second = rows.find((r) => r.a <= 400 && 400 < r.b);
  assert.ok(first?.file && second?.file && first.file !== second.file);
  assert.deepEqual(pixels(second.file).at(10 + Math.round(280 * 100 / 300), 30), pixels(first.file).at(10 + Math.round(280 * 100 / 300), 30));
});

test('a picture let go of and shown again by the same reading is drawn again, never told from the file that went', { timeout: 180_000 }, async (t) => {
  /* one box that walks across in steps and back again: the way back reads as the way out did, frame for frame */
  const walker = PAGE('<div class="b"></div>', '.b { position: absolute; top: 20px; width: 30px; height: 30px; background: rgb(255,0,0); animation: go 60s steps(300) 2 alternate both; } @keyframes go { from { left: 0 } to { left: 280px } }');
  const { draw } = await stage(t, { 'page.html': walker, 'film.html': FILM('<section><iframe id="one" src="page.html#t=0,120" at="0"></iframe></section>') });
  /** @type {(string | { a: number, b: number, file: string | null })[]} */
  const said = [];
  const { result } = await draw({ crop: false, frames: 1200, duration: 120, workers: 3,
    emit: async (/** @type {any} */ p) => { said.push(p); }, retire: (/** @type {string} */ file) => { said.push(file); } });
  const rows = /** @type {{ a: number, b: number, file: string | null }[]} */ (said.filter((s) => typeof s !== 'string'));
  whole(rows, 1200);
  const of = (/** @type {number} */ f) => rows.find((r) => r.a <= f && f < r.b)?.file;
  /* either side of the turn the same reading is one picture: these are told from one file */
  assert.ok(of(595) && of(595) === of(605), 'the same reading, the same picture');
  assert.notEqual(of(595), of(585));
  /* far from it (eight stretches on) the first picture had gone before the reading came back: drawn again to a file
     of its own */
  const out = of(101), back = of(1099);
  assert.ok(out && back && out !== back, 'drawn again');
  assert.ok(said.indexOf(out) >= 0 && said.indexOf(out) < said.findIndex((s) => typeof s !== 'string' && s.file === back), 'the first had gone before');
  assert.deepEqual(pixels(back).at(10 + Math.round(280 * 50 / 300), 30), pixels(out).at(10 + Math.round(280 * 50 / 300), 30));
  const gone = said.filter((s) => typeof s === 'string');
  assert.ok(gone.length > 50, `${gone.length} pictures let go of before the end, of ${result.pictures}`);
  for (const file of gone) {
    const at = said.indexOf(file);
    assert.ok(!said.slice(at + 1).some((s) => typeof s !== 'string' && s.file === file), 'not told after it went');
  }
});
