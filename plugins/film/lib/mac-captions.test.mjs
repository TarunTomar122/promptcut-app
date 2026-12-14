import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { captionsAlone } from './direct.mjs';
import { filmHtml } from './film-doc.mjs';
import { FilmPage } from './host.mjs';
import { frameAt, joinedPictures, macCaptions } from './mac-captions.mjs';
import { open } from './shared.mjs';

/** A PNG's pixels, RGBA (8 bits a channel, not interlaced: what the browser writes). @param {Buffer} png */
function pixels(png) {
  const w = png.readUInt32BE(16), h = png.readUInt32BE(20), n = { 2: 3, 6: 4 }[png[25]];
  assert.ok(png[24] === 8 && n && png[28] === 0, 'an 8-bit RGB or RGBA picture');
  const parts = [];
  for (let i = 8; i < png.length;) {
    const size = png.readUInt32BE(i);
    if (png.toString('latin1', i + 4, i + 8) === 'IDAT') parts.push(png.subarray(i + 8, i + 8 + size));
    i += size + 12;
  }
  const raw = inflateSync(Buffer.concat(parts)), row = w * n, out = Buffer.alloc(w * h * 4, 255);
  let before = Buffer.alloc(row);
  for (let y = 0; y < h; y++) {
    const kind = raw[y * (row + 1)], line = Buffer.from(raw.subarray(y * (row + 1) + 1, (y + 1) * (row + 1)));
    for (let x = 0; x < row; x++) {
      const a = x >= n ? line[x - n] : 0, b = before[x], c = x >= n ? before[x - n] : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      line[x] = (line[x] + [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][kind]) & 255;
    }
    if (n === 4) line.copy(out, y * row); else for (let x = 0; x < w; x++) line.copy(out, (y * w + x) * 4, x * 3, x * 3 + 3);
    before = line;
  }
  return { w, h, data: out };
}

/**
 * How a caption picture differs from the frame the page draws: pixels inside it that are not the frame's, and pixels
 * of the frame outside it that are not clear.
 * @param {{ file: string, x: number, y: number }} piece @param {Buffer} frame the whole frame, captions alone
 */
function differs(piece, frame) {
  const cut = pixels(readFileSync(piece.file)), whole = pixels(frame);
  let inside = 0, outside = 0, ink = 0;
  const clear = Buffer.alloc(whole.w * 4);
  for (let y = 0; y < whole.h; y++) {
    const at = y * whole.w * 4, cy = y - piece.y;
    /* a row that is all clear, or all the picture's, is told at once */
    if ((cy < 0 || cy >= cut.h) && !whole.data.compare(clear, 0, clear.length, at, at + clear.length)) continue;
    for (let x = 0; x < whole.w; x++) {
      const i = at + x * 4, cx = x - piece.x;
      if (cx < 0 || cy < 0 || cx >= cut.w || cy >= cut.h) { if (whole.data[i + 3]) outside++; continue; }
      const j = (cy * cut.w + cx) * 4;
      if (whole.data[i + 3]) ink++;
      if (whole.data.compare(cut.data, j, j + 4, i, i + 4)) inside++;
    }
  }
  return { inside, outside, ink, w: cut.w, h: cut.h };
}

/** The frame as an export draws it with its captions alone (render.mjs captionPage): its picture. */
async function reference(probe, scale) {
  const page = await FilmPage.open(probe.browser, probe.site.url, probe.entry, { scale, transparent: true });
  await captionsAlone(page);
  return { page, at: async (/** @type {number} */ t) => { await page.seek(t); return page.capture({ format: 'png' }); } };
}

const STYLE = '::cue { font: 600 40px sans-serif; color: white; background: transparent; text-shadow: 0 2px 5px #000b; }\n::cue(.dark) { color: #1b1b1b; text-shadow: none; }';
const PLACE = 'line:90% position:50% align:center size:86%';

/** A film three seconds long: a page under a caption track of `vtt`. */
function filmOf(dir, vtt, tracks = (captions, page) => [captions, page]) {
  mkdirSync(join(dir, 'captions'), { recursive: true });
  writeFileSync(join(dir, 'bg.html'), '<!doctype html><body style="margin:0;background:#246"><script>window.film = { duration: 3, width: 640, height: 360, frame() {} };</script>');
  writeFileSync(join(dir, 'captions', 'en.vtt'), vtt);
  writeFileSync(join(dir, 'film.html'), filmHtml({ stage: { w: 640, h: 360 }, tracks: tracks({ captions: { src: 'captions/en.vtt', kind: 'captions' }, clips: [] }, { clips: [{ id: 'bg', src: 'bg.html' }] }) }));
}

test('a frame is the first at or after a time, counted as the page is given it', () => {
  assert.equal(frameAt(0.5, 30, 90, 3), 15, 'a time on a frame is that frame');
  assert.equal(frameAt(0.5, 30, 90, 3, true), 16, 'after it: the next');
  assert.equal(frameAt(0.501, 30, 90, 3), 16);
  assert.equal(frameAt(0, 30, 90, 3), 0);
  assert.equal(frameAt(5, 30, 90, 3), 90, 'past the end: no frame');
  assert.equal(frameAt(0.1, 29.97, 90, 3), 3);
  /* the last frame is held a moment before the film's end: a cue that starts on the end is never on */
  assert.equal(frameAt(3, 30, 91, 3), 91);
  assert.equal(frameAt(2.9999, 30, 91, 3), 90);
  for (const fps of [24, 25, 29.97, 30, 60]) {
    for (const x of [0.104, 1.924, 2 / 3, 1.001, 2.5]) {
      const f = frameAt(x, fps, 1000, null);
      assert.ok(f / fps >= x && (f - 1) / fps < x, `${x} at ${fps}`);
    }
  }
});

test('captions that stand still are pictures cut to their words, each for the frames it is on, the same pixels as the page draws', { timeout: 120_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-mac-captions-'));
  filmOf(dir, `WEBVTT\n\nSTYLE\n${STYLE}\n\n`
    + `c1\n00:00:00.104 --> 00:00:00.500 ${PLACE}\n<00:00:00.104>welcome <00:00:00.300>everyone\n\n`
    + `c2\n00:00:00.500 --> 00:00:01.234 ${PLACE}\n<c.dark><00:00:00.500>What <00:00:00.900>they did</c>\n\n`
    + `00:00:01.500 --> 00:00:02.000 ${PLACE}\nsaid twice\n\n`
    + `00:00:02.200 --> 00:00:02.700 ${PLACE}\nsaid twice\n\n`
    + `00:00:02.900 --> 00:00:09.000\nto the end, and gypsy j\n`);
  const probe = await open(dir);
  try {
    for (const scale of [1, 2]) {
      const size = { w: 640 * scale, h: 360 * scale };
      const out = join(dir, `out-${scale}`);
      const got = await macCaptions({ film: probe.film, fps: 30, frames: 90, size, dir: out });
      assert.ok(got);
      /* 0.104 s is first on at frame 4 (4/30 = 0.133), 0.5 s at frame 15 exactly, 1.234 s is off from frame 38 */
      assert.deepEqual(got.map((g) => [g.a, g.b]), [[4, 15], [15, 38], [45, 60], [66, 81], [87, 90]]);
      assert.equal(got[2].file, got[3].file, 'the same line again is the same picture');
      assert.equal(new Set(got.map((g) => g.file)).size, 4);
      const ref = await reference(probe, scale);
      try {
        for (const g of got) {
          assert.ok(existsSync(g.file) && g.file.startsWith(out) && Number.isInteger(g.x) && Number.isInteger(g.y));
          for (const f of new Set([g.a, g.b - 1])) {
            const d = differs(g, await ref.at(Math.min(f / 30, 3 - 1e-4)));
            assert.ok(d.ink > 100, 'words are in it');
            assert.deepEqual([d.inside, d.outside], [0, 0], `frames ${g.a}-${g.b} at ${f}, ×${scale}`);
            assert.ok(d.w < size.w * 0.8 && d.h < size.h / 5, 'cut to the words');
          }
        }
        /* and nothing is on between them */
        for (const f of [0, 3, 38, 44, 60, 86]) assert.equal(differs({ ...got[0], x: 0, y: 0 }, await ref.at(f / 30)).outside + differs({ ...got[0], x: 0, y: 0 }, await ref.at(f / 30)).ink, 0, `frame ${f} is clear`);
      } finally { await ref.page.close(); }
    }
    const dark = pixels(readFileSync((await macCaptions({ film: probe.film, fps: 30, frames: 90, size: { w: 640, h: 360 }, dir: join(dir, 'dark') }))[1].file));
    let lightest = 0;
    for (let i = 0; i < dark.data.length; i += 4) if (dark.data[i + 3] === 255) lightest = Math.max(lightest, dark.data[i]);
    assert.equal(lightest, 0x1b, 'a dark line is drawn dark, without its shadow');
    assert.equal(await macCaptions({ film: probe.film, fps: 30, frames: 90, size: { w: 640, h: 400 }, dir: join(dir, 'odd') }), null, 'not the stage’s shape');
    assert.deepEqual(await macCaptions({ film: probe.film, fps: 30, frames: 4, size: { w: 640, h: 360 }, dir: join(dir, 'early') }), [], 'frames before any cue');
    const stopped = new AbortController();
    stopped.abort(new Error('stopped'));
    await assert.rejects(macCaptions({ film: probe.film, fps: 30, frames: 90, size: { w: 640, h: 360 }, dir: join(dir, 'stopped'), signal: stopped.signal }), /stopped/);
  } finally {
    await probe.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('words styled as said or not yet said are a picture for each stretch between them; captions that move, or under a clip, are none', { timeout: 120_000 }, async () => {
  const dirs = [];
  const made = async (vtt, tracks) => {
    const dir = mkdtempSync(join(tmpdir(), 'pc-mac-captions-'));
    dirs.push(dir);
    filmOf(dir, vtt, tracks);
    const probe = await open(dir);
    try { return { got: await macCaptions({ film: probe.film, fps: 30, frames: 90, size: { w: 640, h: 360 }, dir: join(dir, 'out') }), probe }; }
    catch (e) { await probe.close(); throw e; }
  };
  try {
    const cue = `00:00:00.500 --> 00:00:02.000 ${PLACE}\n<00:00:00.500>one <00:00:01.000>two <00:00:01.500>three\n`;
    /* a word is said after its time and not yet said before it: on the frame of its time it is neither */
    const said = await made(`WEBVTT\n\nSTYLE\n${STYLE}\n::cue(:past) { color: #f80; }\n::cue(:future) { color: #08f; }\n\n${cue}`);
    try {
      assert.deepEqual(said.got?.map((g) => [g.a, g.b]), [[15, 16], [16, 30], [30, 31], [31, 45], [45, 46], [46, 60]]);
      const ref = await reference(said.probe, 1);
      try {
        for (const g of said.got) assert.deepEqual((({ inside, outside }) => [inside, outside])(differs(g, await ref.at(g.a / 30))), [0, 0], `frames ${g.a}-${g.b}`);
      } finally { await ref.page.close(); }
    } finally { await said.probe.close(); }
    for (const [why, vtt, tracks] of [
      ['an animation', `WEBVTT\n\nSTYLE\n@keyframes rise { from { opacity: 0; } to { opacity: 1; } }\n::cue { animation: rise 1s both; }\n\n${cue}`],
      ['a transition', `WEBVTT\n\nSTYLE\n::cue { transition: color .3s; }\n::cue(:past) { color: #f80; }\n\n${cue}`],
      ['under a clip', `WEBVTT\n\n${cue}`, (captions, page) => [page, captions]],
    ]) {
      const none = await made(vtt, tracks);
      await none.probe.close();
      assert.equal(none.got, null, why);
    }
    const empty = await made('WEBVTT\n');
    await empty.probe.close();
    assert.deepEqual(empty.got, [], 'a track with no cue');
  } finally {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  }
});

test('told as drawn, in order: what is told, cut before where it is told to, is the whole list cut the same; moving captions late still make none', { timeout: 120_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-mac-captions-'));
  const t = (/** @type {number} */ s) => `00:00:0${Math.floor(s)}.${String(Math.round((s % 1) * 1000)).padStart(3, '0')}`;
  /* some forty stretches (pages draw side by side), the same line again back to back (joined across stretches) */
  const cues = Array.from({ length: 40 }, (_, i) => `${t(0.1 + i * 0.07)} --> ${t(0.1 + (i + 1) * 0.07)} ${PLACE}\nline ${Math.floor(i / 3)}\n`);
  const still = `WEBVTT\n\nSTYLE\n${STYLE}\n@keyframes rise { from { opacity: 0; } to { opacity: 1; } }\n::cue(.m) { animation: rise 1s both; }\n\n${cues.join('\n')}`;
  filmOf(dir, still);
  const probe = await open(dir);
  try {
    /** @type {[number, import('./mac-captions.mjs').CaptionPicture[]][]} */
    const told = [];
    const got = await macCaptions({ film: probe.film, fps: 30, frames: 90, size: { w: 640, h: 360 }, dir: join(dir, 'out'),
      progress: (upto, rows) => told.push([upto, structuredClone(rows())]) });
    assert.ok(got && got.length > 5);
    assert.ok(got.some((g) => g.b - g.a > 3), 'a line on across stretches is one picture');
    assert.ok(told.length > 1 && told.at(-1)[0] === 90, 'told as it goes, and last of the end');
    const cut = (/** @type {any[]} */ rows, /** @type {number} */ end) => rows.filter((r) => r.a < end).map((r) => ({ ...r, b: Math.min(r.b, end) }));
    for (let i = 0; i < told.length; i++) {
      const [upto, rows] = told[i];
      if (i) assert.ok(upto > told[i - 1][0], 'further each time');
      assert.deepEqual(cut(rows, upto), cut(got, upto), `told to ${upto}`);
    }
    /* joining leaves the stretches as they were */
    const stretches = [[{ a: 0, b: 2, file: 'f', x: 1, y: 1 }], [{ a: 2, b: 5, file: 'f', x: 1, y: 1 }]];
    assert.deepEqual(joinedPictures(stretches), [{ a: 0, b: 5, file: 'f', x: 1, y: 1 }]);
    assert.equal(stretches[0][0].b, 2);
  } finally { await probe.close(); }
  /* the same film with its last cue moving: told of what came before, and still none */
  const late = mkdtempSync(join(tmpdir(), 'pc-mac-captions-'));
  filmOf(late, `${still}\n${t(2.9)} --> ${t(2.95)} ${PLACE}\n<c.m>moving</c>\n`);
  const lateProbe = await open(late);
  try {
    let toldLate = 0;
    const got = await macCaptions({ film: lateProbe.film, fps: 30, frames: 90, size: { w: 640, h: 360 }, dir: join(late, 'out'), progress: () => { toldLate++; } });
    assert.equal(got, null);
    assert.ok(toldLate > 0, 'told before the moving cue was found');
  } finally {
    await lateProbe.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(late, { recursive: true, force: true });
  }
});

/* A film of your own (PROMPTCUT_MAC_CAPTIONS_FILM: its folder; not written to but for the tool's own folder): every
   picture against the frame the page draws at its first and last frame, and how long they took. */
const FILM = process.env.PROMPTCUT_MAC_CAPTIONS_FILM;
test('a film of your own: its captions’ pictures are the page’s, to the pixel', { skip: !FILM && 'PROMPTCUT_MAC_CAPTIONS_FILM names no film', timeout: 600_000 }, async () => {
  const out = mkdtempSync(join(tmpdir(), 'pc-mac-captions-film-'));
  const probe = await open(/** @type {string} */ (FILM));
  try {
    const fps = Number(process.env.PROMPTCUT_MAC_CAPTIONS_FPS ?? 30), scale = Number(process.env.PROMPTCUT_MAC_CAPTIONS_SCALE ?? 1);
    const { width, height, duration } = probe.film.meta;
    const frames = Math.round(duration * fps);
    const began = performance.now();
    const got = await macCaptions({ film: probe.film, fps, frames, size: { w: Math.round(width * scale), h: Math.round(height * scale) }, dir: out });
    const took = performance.now() - began;
    assert.ok(got?.length, 'it has captions that stand still');
    console.log(`mac-captions: ${got.length} pictures (${new Set(got.map((g) => g.file)).size} files) of ${frames} frames in ${Math.round(took)} ms`);
    for (let i = 0; i < got.length; i++) {
      assert.ok(got[i].a < got[i].b && got[i].b <= frames && (!i || got[i - 1].b <= got[i].a), 'in order, none over another');
    }
    const every = Math.max(1, Number(process.env.PROMPTCUT_MAC_CAPTIONS_EVERY ?? 1));
    const ref = await reference(probe, scale);
    try {
      let worst = 0;
      for (let i = 0; i < got.length; i += every) {
        const g = got[i];
        for (const f of new Set([g.a, g.b - 1])) {
          const d = differs(g, await ref.at(Math.min(f / fps, duration - 1e-4)));
          assert.deepEqual([d.inside, d.outside], [0, 0], `picture ${i}, frames ${g.a}-${g.b}, at ${f}`);
          worst = Math.max(worst, d.w * d.h);
        }
        /* the frame before it and the frame after are another picture's or clear */
        for (const f of [g.a - 1, g.b]) {
          if (f < 0 || f >= frames || got.some((o) => o.a <= f && f < o.b)) continue;
          const d = differs(g, await ref.at(Math.min(f / fps, duration - 1e-4)));
          assert.equal(d.ink + d.outside, 0, `frame ${f} beside picture ${i} is clear`);
        }
      }
      console.log(`mac-captions: the largest picture is ${worst} px of ${Math.round(width * scale) * Math.round(height * scale)}`);
    } finally { await ref.page.close(); }
    if (process.env.PROMPTCUT_MAC_CAPTIONS_UNDER) assert.ok(took < Number(process.env.PROMPTCUT_MAC_CAPTIONS_UNDER), `in ${Math.round(took)} ms`);
  } finally {
    await probe.close();
    rmSync(out, { recursive: true, force: true });
  }
});
