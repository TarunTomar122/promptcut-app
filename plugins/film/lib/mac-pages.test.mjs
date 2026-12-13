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

test('a page that is more than markup and CSS, or not simply over the footage, is refused', { timeout: 180_000 }, async (t) => {
  const plain = PAGE('<p>plain</p>');
  const { dir, draw } = await stage(t, { 'still.png': png(320, 180, [0, 200, 0]), 'plain.html': plain, 'film.html': '' });
  const page = '<section><iframe id="page" src="page.html#t=0,1" at="2"></iframe></section>';
  /** @type {[string, RegExp, string, string, string][]} what is refused, why, its page, the film's tracks, the film's CSS */
  const refused = [
    ['a script', /script/, '<!doctype html><script>window.film = { duration: 1, frame() {} }</script>', page, ''],
    ['an event handler', /script \(onclick\)/, PAGE('<p onclick="1">x</p>'), page, ''],
    ['a canvas', /<canvas>/, PAGE('<canvas></canvas>'), page, ''],
    ['SMIL', /<animate>/, PAGE('<svg><rect width="9" height="9"><animate attributeName="x" from="0" to="9" dur="1s"/></rect></svg>'), page, ''],
    ['a blend inside', /mix-blend-mode/, PAGE('<p style="mix-blend-mode: multiply">x</p>'), page, ''],
    ['a backdrop-filter inside', /backdrop-filter/, PAGE('<p style="backdrop-filter: blur(2px)">x</p>'), page, ''],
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
