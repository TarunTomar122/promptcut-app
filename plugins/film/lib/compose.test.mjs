import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exactRate } from './rate.mjs';
import { composeGraph, composable, composePlan, composeRuns, pagesAlone, pageStates, placed, positionOf } from './compose.mjs';
import { lookFilter, lookKind } from './browser-color.mjs';
import { filmHtml } from './film-doc.mjs';
import { render } from './render.mjs';
import { FilmPage, launch, serve } from './host.mjs';

const hasFfmpeg = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const ffmpeg = { skip: !hasFfmpeg && 'no ffmpeg', timeout: 300_000 };

/** A layer as composeLayers makes one: composed (a look) unless `why`. */
const layer = (/** @type {Record<string, any>} */ over) => ({ id: 'v', kind: 'video', track: 1, order: 0, at: 0, end: 10, file: '/v.mp4', from: 0, speed: 1,
  box: { x: 0, y: 0, w: 640, h: 360 }, own: { w: 1280, h: 720 }, fit: 'cover', position: positionOf('50% 50%'), filter: '', why: [],
  look: { kind: lookKind({ codec_name: 'h264', pix_fmt: 'yuv420p', height: 720 }), cube: 'x.cube' }, flip: false, zoom: 1, busy: [], ...over });

test('a clip\'s colors are learned through the CSS filters that change each pixel alone; a blur or a shadow is not a look', () => {
  assert.equal(lookFilter('none'), '');
  assert.equal(lookFilter('brightness(1.02) contrast(1.04) saturate(1.07)'), 'brightness(1.02) contrast(1.04) saturate(1.07)');
  assert.equal(lookFilter('grayscale(0.5) hue-rotate(30deg)'), 'grayscale(0.5) hue-rotate(30deg)');
  assert.equal(lookFilter('blur(2px)'), null);
  assert.equal(lookFilter('brightness(1.1) drop-shadow(rgb(0, 0, 0) 0px 4px 6px)'), null);
  assert.equal(lookFilter('url("#grade")'), null);
  /* a kind is the file's colors: an iPhone's HLG, and SD footage told by its size; 4:2:2 and 10-bit H.264 are not learned */
  assert.deepEqual(lookKind({ codec_name: 'hevc', pix_fmt: 'yuv420p10le', height: 3840, color_space: 'bt2020nc', color_primaries: 'bt2020', color_transfer: 'arib-std-b67', color_range: 'tv' }),
    { source: 'video', codec: 'hevc', depth: 10, matrix: 'bt2020nc', primaries: 'bt2020', transfer: 'arib-std-b67', range: 'tv' });
  assert.equal(lookKind({ codec_name: 'h264', pix_fmt: 'yuv420p', height: 480 })?.matrix, 'smpte170m');
  assert.equal(lookKind({ codec_name: 'h264', pix_fmt: 'yuv422p', height: 1080 }), null);
  assert.equal(lookKind({ codec_name: 'h264', pix_fmt: 'yuv420p10le', height: 1080 }), null);
  /* a still as its file says it: a frame taken from HLG footage, 16 bits and its cICP saying BT.2020 and HLG, is
     learned as such (the browser tone-maps it); a plain JPEG has no colors said */
  assert.deepEqual(lookKind({ pix_fmt: 'rgb48be', color_space: 'gbr', color_transfer: 'arib-std-b67', color_primaries: 'bt2020' }, 'image'),
    { source: 'image', codec: 'png', depth: 16, matrix: 'rgb', primaries: 'bt2020', transfer: 'arib-std-b67', range: 'pc' });
  assert.deepEqual(lookKind({ pix_fmt: 'yuvj420p', color_space: 'bt470bg' }, 'image'),
    { source: 'image', codec: 'png', depth: 8, matrix: 'rgb', primaries: null, transfer: null, range: 'pc' });
});

test('a picture lands where CSS fits it in its box: cover crops at its position, contain and fill fit inside', () => {
  assert.deepEqual(positionOf('50% 10%'), [{ kind: 'pct', v: 0.5 }, { kind: 'pct', v: 0.1 }]);
  assert.deepEqual(positionOf('12px -4px'), [{ kind: 'px', v: 12 }, { kind: 'px', v: -4 }]);
  assert.equal(positionOf('calc(50% + 2px) 0%'), null);
  /* a 2160 × 3840 phone clip covering a 1080 × 960 box, 15% down, at twice the stage's size (the user's film) */
  const phone = layer({ own: { w: 2160, h: 3840 }, box: { x: 0, y: 960, w: 1080, h: 960 }, position: positionOf('50% 15%') });
  assert.deepEqual(placed(phone, 2), { w: 2160, h: 3840, cx: 0, cy: 288, cw: 2160, ch: 1920, x: 0, y: 1920 });
  /* contained: smaller than the box, laid at its position in the room left */
  const wide = layer({ own: { w: 1920, h: 1080 }, box: { x: 100, y: 0, w: 400, h: 400 }, fit: 'contain', position: positionOf('50% 100%') });
  assert.deepEqual(placed(wide, 1), { w: 400, h: 225, cx: 0, cy: 0, cw: 400, ch: 225, x: 100, y: 175 });
  const stretched = layer({ own: { w: 100, h: 100 }, box: { x: 0, y: 0, w: 300, h: 150 }, fit: 'fill' });
  assert.deepEqual(placed(stretched, 1), { w: 300, h: 150, cx: 0, cy: 0, cw: 300, ch: 150, x: 0, y: 0 });
});

test('a mirrored clip is turned over inside its box: what sat at its left edge sits at its right', () => {
  const left = layer({ own: { w: 400, h: 225 }, box: { x: 100, y: 0, w: 800, h: 225 }, fit: 'contain', position: positionOf('0% 50%') });
  assert.equal(placed(left, 1).x, 100);
  assert.equal(placed({ ...left, flip: true }, 1).x, 500);
  /* centered, it stays where it was */
  assert.equal(placed({ ...left, position: positionOf('50% 50%'), flip: true }, 1).x, placed({ ...left, position: positionOf('50% 50%') }, 1).x);
  /* pixels of object-position grow with the clip's own CSS scale */
  const nudged = layer({ own: { w: 400, h: 225 }, box: { x: 0, y: 0, w: 800, h: 225 }, fit: 'contain', position: positionOf('10px 0px'), zoom: 2 });
  assert.equal(placed(nudged, 1).x, 20);
});

test('a clip is drawn in the browser only while its fade or animation runs, composed the rest of its time', () => {
  const film = { stage: { w: 640, h: 360 }, ground: '0x000000', layers: [layer({ at: 2, end: 6, busy: [[2, 2.25], [5.5, 6]] })] };
  assert.equal(composable(film, 2.1), false);
  assert.equal(composable(film, 2.25), true);
  assert.equal(composable(film, 4), true);
  assert.equal(composable(film, 5.7), false);
});

test('composed where every picture on is composed with pages only over them, and where that costs less than drawing', () => {
  const page = layer({ id: 'title', kind: 'page', track: 0, look: null });
  const video = layer({});
  const film = { stage: { w: 640, h: 360 }, ground: '0x000000', layers: [page, video] };
  assert.equal(composable(film, 1), true);
  /* a page under the footage, or a clip with an effect: drawn */
  assert.equal(composable({ ...film, layers: [{ ...page, track: 2 }, video] }, 1), false);
  assert.equal(composable({ ...film, layers: [page, { ...video, look: null, why: ['mask'] }] }, 1), false);
  const fps = 10, frames = 100;
  /* the pages a still title (one picture for all of it): every frame composed */
  const still = new Int32Array(frames).fill(1);
  assert.deepEqual(composeRuns(film, still, 0, frames, fps, 10, { grid: 10, least: 10, pixels: 640 * 360, workers: 1 }), [{ a: 0, b: 100, composed: true }]);
  /* pages that change on every frame of the second half: those drawn, their pictures cost what the frames do */
  const moving = Int32Array.from({ length: frames }, (_, f) => (f < 50 ? 1 : f + 2));
  assert.deepEqual(composeRuns(film, moving, 0, frames, fps, 10, { grid: 10, least: 10, pixels: 640 * 360, workers: 3 }), [{ a: 0, b: 50, composed: true }, { a: 50, b: 100, composed: false }]);
  /* a short last stretch whose pictures are drawn for the stretches before costs only its frames: composed */
  const tail = Int32Array.from({ length: 95 }, (_, f) => (f < 60 ? 1 : 2));
  assert.deepEqual(composeRuns(film, tail, 0, 95, fps, 9.5, { grid: 30, least: 30, pixels: 2160 * 3840, workers: 3 }), [{ a: 0, b: 95, composed: true }]);
});

test('a plan: each clip on its frames from the second it shows, the pages\' pictures over the frames each is on', () => {
  const a = layer({ id: 'a', at: 0, end: 1.5, from: 2, speed: 2 });
  const b = layer({ id: 'b', at: 1.5, end: 10, from: 0, order: 1 });
  const film = { stage: { w: 640, h: 360 }, ground: '0x000000', layers: [layer({ id: 'title', kind: 'page', track: 0, look: null, at: 0, end: 10 }), a, b] };
  const states = Int32Array.from({ length: 30 }, (_, f) => (f < 12 ? 1 : f < 20 ? 0 : 1));
  const plan = composePlan(film, states, 0, 10, 30, 10, 3);
  assert.equal(plan.frames, 20);
  assert.deepEqual(plan.pieces.map((p) => [p.layer.id, p.first, p.frames, Number(p.want.toFixed(3))]), [['a', 0, 5, 4], ['b', 5, 15, 0]]);
  assert.deepEqual(plan.pictures, [{ state: 1, runs: [[0, 2], [10, 20]], at: 10 }]);
});

test('a film of footage in boxes, a still and a title composed by ffmpeg is the film its page draws, frame by frame', ffmpeg, async () => {
  const dir = process.env.KEEP_DIR || mkdtempSync(join(tmpdir(), 'pc-compose-film-'));
  try {
    mkdirSync(join(dir, 'assets'));
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30', '-t', '3', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '12',
      '-pix_fmt', 'yuv420p', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', join(dir, 'assets', 'a.mp4')]);
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'gradients=size=400x300:seed=3', '-frames:v', '1', '-pix_fmt', 'rgb24', join(dir, 'assets', 'b.png')]);
    /* an iPhone's kind of footage, HDR (HLG, 10 bits, BT.2020): where this browser plays HEVC */
    const hdr = process.platform === 'darwin';
    if (hdr) {
      execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=960x540:rate=30', '-t', '3', '-vf', 'format=yuv420p10le,setparams=color_primaries=bt2020:color_trc=arib-std-b67:colorspace=bt2020nc:range=tv',
        '-c:v', 'libx265', '-crf', '12', '-x265-params', 'log-level=error:colorprim=bt2020:transfer=arib-std-b67:colormatrix=bt2020nc:range=limited', '-tag:v', 'hvc1', join(dir, 'assets', 'c.mp4')]);
    }
    /* a title whose words change once, at a second */
    writeFileSync(join(dir, 'title.html'), '<!doctype html><body style="margin:0;background:transparent"><div id="t" style="position:absolute;left:40px;top:40px;font:bold 40px sans-serif;color:#fd2;-webkit-text-stroke:4px #000;paint-order:stroke fill">One</div>'
      + '<script>window.film = { duration: 3, width: 640, height: 360, frame(t) { document.getElementById("t").textContent = t < 1 ? "One" : "Two"; } };</script>');
    writeFileSync(join(dir, 'film.html'), filmHtml({ stage: { w: 640, h: 360 }, tracks: [
      { clips: [{ id: 'title', src: 'title.html', time: [0, 2] }] },
      { clips: [
        { id: 'a', src: 'assets/a.mp4', time: [0.4, 2.4], volume: 0, style: 'left: 0px; top: 0px; width: 320px; height: 180px; object-fit: cover; object-position: 30% 50%; filter: brightness(0.9) saturate(1.3)' },
        { id: 'b', src: 'assets/b.png', time: [0, 2], style: 'left: 320px; top: 0px; width: 320px; height: 180px; object-fit: cover; filter: contrast(1.2)' },
      ] },
      { clips: hdr ? [{ id: 'c', src: 'assets/c.mp4', time: [0.2, 2.2], volume: 0, style: 'left: 0px; top: 180px; width: 640px; height: 180px; object-fit: cover; object-position: 50% 20%' }] : [] },
    ] }));
    const LOSSLESS = { video: ['-c:v', 'libx264', '-preset', 'ultrafast', '-qp', '0'], pix: 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p', tag: [] };
    const quiet = { silent: true, onProgress() {}, workers: 1, fps: 30, format: LOSSLESS };
    /** @type {number[]} */
    const told = [];
    const made = await render([dir], { ...quiet, out: join(dir, 'composed.mp4'), onProgress: (/** @type {number} */ done) => told.push(done) });
    /* its frames told as ffmpeg writes them, not a part at a time, and never going back */
    assert.ok(told.some((n) => n > 0 && n < 60), `progress on the way: ${told.join(',')}`);
    assert.deepEqual(told, [...told].sort((a, b) => a - b));
    assert.equal(told.at(-1), 60);
    const drawn = await render([dir], { ...quiet, out: join(dir, 'drawn.mp4'), compose: false });
    assert.equal(drawn.composed, undefined);
    assert.equal(made.composed, 60, made.lines.join('\n'));
    /* the title's two pictures, each drawn once */
    assert.ok(made.lines.some((l) => /60 of them composed by ffmpeg, the pages over them drawn 2 times/.test(l)), made.lines.join('\n'));
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', made.out, '-i', drawn.out, '-lavfi', 'psnr=stats_file=psnr.log', '-f', 'null', '-'], { cwd: dir });
    const frames = readFileSync(join(dir, 'psnr.log'), 'utf8').trim().split('\n').map((l) => (/psnr_avg:inf/.test(l) ? 99 : Number(/psnr_avg:([\d.]+)/.exec(l)?.[1])));
    assert.equal(frames.length, 60);
    /* a picture missing, a frame a cut off or the wrong title is under 25 dB */
    assert.ok(Math.min(...frames) > 35, `the frame furthest apart: ${Math.min(...frames)} dB at ${frames.indexOf(Math.min(...frames))}`);
  } finally {
    if (!process.env.KEEP_DIR) rmSync(dir, { recursive: true, force: true });
  }
});

test('mirrored footage and a B-roll that fades in are composed by ffmpeg, the fade itself drawn: the film its page draws', ffmpeg, async () => {
  const dir = process.env.KEEP_DIR || mkdtempSync(join(tmpdir(), 'pc-compose-mirror-'));
  try {
    mkdirSync(join(dir, 'assets'));
    for (const [name, src] of [['a', 'testsrc2=size=1280x720:rate=30'], ['b', 'smptehdbars=size=640x360:rate=30']]) {
      execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', src, '-t', '4', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '12',
        '-pix_fmt', 'yuv420p', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', join(dir, 'assets', `${name}.mp4`)]);
    }
    /* as Auto Cut writes a talk (mirrored) and a B-roll over it (its way in an animation of its opacity) */
    writeFileSync(join(dir, 'film.html'), '<!doctype html>\n<html>\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=640, height=360">\n'
      + '<style>@keyframes brin { from { opacity: 0 } to { opacity: 1 } }</style>\n</head>\n<body>\n'
      + '<section>\n  <video id="b" src="assets/b.mp4#t=0,1.5" at="1" muted style="left: 320px; top: 0px; width: 320px; height: 180px; animation: brin .25s ease-out both"></video>\n</section>\n'
      + '<section>\n  <video id="a" src="assets/a.mp4#t=0.4,3.4" muted style="--pc-flip-x: -1; object-fit: cover; object-position: 30% 50%"></video>\n</section>\n</body>\n</html>\n');
    const LOSSLESS = { video: ['-c:v', 'libx264', '-preset', 'ultrafast', '-qp', '0'], pix: 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p', tag: [] };
    const quiet = { silent: true, onProgress() {}, workers: 1, fps: 30, format: LOSSLESS };
    const made = await render([dir], { ...quiet, out: join(dir, 'composed.mp4') });
    const drawn = await render([dir], { ...quiet, out: join(dir, 'drawn.mp4'), compose: false });
    /* the second the B-roll fades in is drawn; the rest, mirrored talk and B-roll alike, composed */
    assert.equal(made.composed, 60, made.lines.join('\n'));
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', made.out, '-i', drawn.out, '-lavfi', 'psnr=stats_file=psnr.log', '-f', 'null', '-'], { cwd: dir });
    const frames = readFileSync(join(dir, 'psnr.log'), 'utf8').trim().split('\n').map((l) => (/psnr_avg:inf/.test(l) ? 99 : Number(/psnr_avg:([\d.]+)/.exec(l)?.[1])));
    assert.equal(frames.length, 90);
    /* a picture not mirrored, or the B-roll whole before its fade, is far under 35 dB */
    assert.ok(Math.min(...frames) > 35, `the frame furthest apart: ${Math.min(...frames)} dB at ${frames.indexOf(Math.min(...frames))}`);
  } finally {
    if (!process.env.KEEP_DIR) rmSync(dir, { recursive: true, force: true });
  }
});

test('what an animation leaves behind stays: a jump at a delay, a filter held at its end, a background a picture leaves room for', ffmpeg, async () => {
  const dir = process.env.KEEP_DIR || mkdtempSync(join(tmpdir(), 'pc-compose-after-'));
  try {
    mkdirSync(join(dir, 'assets'));
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30', '-t', '5', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '12',
      '-pix_fmt', 'yuv420p', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', join(dir, 'assets', 'a.mp4')]);
    /* each on its own second pair: what it shows before its change is composed, what it shows after is drawn. Composed,
       each would be wrong: in color after it went gray, shown after it was hidden at once, its red strip missing */
    writeFileSync(join(dir, 'film.html'), '<!doctype html>\n<html>\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=640, height=360">\n'
      + '<style>@keyframes gone { to { opacity: 0 } } @keyframes gray { to { filter: grayscale(1) } }</style>\n</head>\n<body>\n'
      + '<section>\n  <video id="gray" src="assets/a.mp4#t=0,2" muted style="left: 0px; top: 0px; width: 320px; height: 180px; animation: gray .2s 1s forwards"></video>\n'
      + '  <video id="hide" src="assets/a.mp4#t=1,3" at="2" muted style="left: 320px; top: 0px; width: 320px; height: 180px; animation: gone 0s 1s forwards"></video>\n'
      + '  <video id="room" src="assets/a.mp4#t=2,3" at="4" muted style="left: 0px; top: 180px; width: 640px; height: 180px; object-fit: fill; object-position: 40px 0px; background-color: red"></video>\n</section>\n'
      + '</body>\n</html>\n');
    const LOSSLESS = { video: ['-c:v', 'libx264', '-preset', 'ultrafast', '-qp', '0'], pix: 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p', tag: [] };
    const quiet = { silent: true, onProgress() {}, workers: 1, fps: 30, format: LOSSLESS };
    const made = await render([dir], { ...quiet, out: join(dir, 'composed.mp4') });
    const drawn = await render([dir], { ...quiet, out: join(dir, 'drawn.mp4'), compose: false });
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', made.out, '-i', drawn.out, '-lavfi', 'psnr=stats_file=psnr.log', '-f', 'null', '-'], { cwd: dir });
    const frames = readFileSync(join(dir, 'psnr.log'), 'utf8').trim().split('\n').map((l) => (/psnr_avg:inf/.test(l) ? 99 : Number(/psnr_avg:([\d.]+)/.exec(l)?.[1])));
    assert.equal(frames.length, 150);
    /* a clip shown after it was hidden, in color after it went gray, or its red strip missing: far under 35 dB */
    assert.ok(Math.min(...frames) > 35, `the frame furthest apart: ${Math.min(...frames)} dB at ${frames.indexOf(Math.min(...frames))}; ${made.composed ?? 0} composed`);
    assert.equal(made.composed, 60, made.lines.join('\n'));
  } finally {
    if (!process.env.KEEP_DIR) rmSync(dir, { recursive: true, force: true });
  }
});

test('composed from the film a host serves (its edit), not the film.html on disk', ffmpeg, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-compose-timeline-'));
  try {
    mkdirSync(join(dir, 'assets'));
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30', '-t', '2', '-c:v', 'libx264', '-crf', '12', '-pix_fmt', 'yuv420p', join(dir, 'assets', 'a.mp4')]);
    const film = (/** @type {number[]} */ time, /** @type {string} */ style) => filmHtml({ stage: { w: 640, h: 360 }, tracks: [{ clips: [{ id: 'a', src: 'assets/a.mp4', time, volume: 0, style }] }] });
    /* on disk the clip plays its first second in the left half; the edit being exported plays from half a second on,
       in the right half, darker */
    writeFileSync(join(dir, 'film.html'), film([0, 1], 'left: 0px; top: 0px; width: 320px; height: 360px; object-fit: cover'));
    const timeline = film([0.5, 1.5], 'left: 320px; top: 0px; width: 320px; height: 360px; object-fit: cover; filter: brightness(0.6)');
    const LOSSLESS = { video: ['-c:v', 'libx264', '-preset', 'ultrafast', '-qp', '0'], pix: 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p', tag: [] };
    const quiet = { silent: true, onProgress() {}, workers: 1, fps: 30, format: LOSSLESS, timeline };
    const made = await render([dir], { ...quiet, out: join(dir, 'composed.mp4') });
    const drawn = await render([dir], { ...quiet, out: join(dir, 'drawn.mp4'), compose: false });
    /* ffmpeg composes where the browser's probe lets it: on the CI's Linux and Windows (software WebGL) it declines and the
       browser draws, which the comparison below still holds. Counted on a Mac (to look into: why the probe declines there) */
    if (process.platform === 'darwin') assert.equal(made.composed, 30, made.lines.join('\n'));
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', made.out, '-i', drawn.out, '-lavfi', 'psnr=stats_file=psnr.log', '-f', 'null', '-'], { cwd: dir });
    const frames = readFileSync(join(dir, 'psnr.log'), 'utf8').trim().split('\n').map((l) => (/psnr_avg:inf/.test(l) ? 99 : Number(/psnr_avg:([\d.]+)/.exec(l)?.[1])));
    assert.ok(Math.min(...frames) > 35, `the frame furthest apart: ${Math.min(...frames)} dB`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a held scale composes as a mirror, a zoom with the same endpoints still moves', ffmpeg, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-held-scale-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=24:duration=4', '-pix_fmt', 'yuv420p',
    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', join(dir, 'a.mp4')]);
  writeFileSync(join(dir, 'film.html'), `<!doctype html>
<html><head><meta name="viewport" content="width=640, height=360">
<style>
@keyframes hold { from, to { scale: -1 1 } }
@keyframes punch { from, to { scale: -1 1 } 50% { scale: -1.3 1.3 } }
@keyframes fade { from { scale: -1 1; opacity: 0 } to { scale: -1 1; opacity: 1 } }
</style></head><body>
<section>
  <video id="a" src="a.mp4#t=0,1" muted style="animation: hold 1s linear both"></video>
  <video id="b" src="a.mp4#t=1,2" at="1" muted style="animation: punch 1s linear both"></video>
  <video id="c" src="a.mp4#t=2,3" at="2" muted style="animation: fade 1s linear both"></video>
  <video id="d" src="a.mp4#t=3,4" at="3" muted style="animation: hold .5s linear"></video>
</section>
</body></html>`);
  const format = { video: ['-c:v', 'libx264', '-preset', 'ultrafast', '-qp', '0'], pix: 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p', tag: [] };
  const opts = { silent: true, onProgress() {}, workers: 1, fps: 24, format, fine: true };
  const fast = await render([dir], { ...opts, out: join(dir, 'fast.mp4') });
  const ref = await render([dir], { ...opts, compose: false, straight: false, out: join(dir, 'reference.mp4') });
  assert.equal(fast.composed, 24, fast.lines.join('\n'));
  execFileSync('ffmpeg', ['-v', 'error', '-i', fast.out, '-i', ref.out, '-lavfi', 'psnr=stats_file=psnr.log', '-f', 'null', '-'], { cwd: dir });
  const frames = readFileSync(join(dir, 'psnr.log'), 'utf8').trim().split('\n');
  assert.equal(frames.length, 96);
  for (const frame of frames) assert.ok(/psnr_avg:inf/.test(frame) || Number(/psnr_avg:([\d.]+)/.exec(frame)?.[1]) > 35, frame);
});

test('only share pictures across timed words when the subtitle is visually static', { timeout: 60_000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-word-states-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'film.html'), `<!doctype html><html><head><meta name="viewport" content="width=320, height=180"></head><body>
<section><track kind="captions" src="words.vtt" label="Captions"></section>
<section><iframe id="base" src="base.html#t=0,2"></iframe></section></body></html>`);
  writeFileSync(join(dir, 'base.html'), '<!doctype html><script>window.film={duration:2,width:320,height:180,frame(){}}</script>');
  const site = await serve(dir);
  t.after(() => site.close());
  const browser = await launch();
  t.after(() => browser.close());
  for (const style of ['', '::cue(:future) { opacity: .3 }', '::cue(:past) { color: lime }']) {
    writeFileSync(join(dir, 'words.vtt'), `WEBVTT

STYLE
::cue { color: white }
${style}

00:00:00.000 --> 00:00:01.000
<00:00:00.000>One <00:00:00.500>two

00:00:01.000 --> 00:00:02.000
Three
`);
    const film = await FilmPage.open(browser, site.url, 'film.html');
    try {
      const states = await pageStates(film, 0, 20, 10, 2);
      assert.notEqual(states[2], states[12]);
      assert.equal(states[2] === states[7], !style, style);
    } finally { await film.close(); }
  }
});

test('caption-only analysis matches every frame across gaps, overlaps, timed words and delayed motion', ffmpeg, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-cue-edges-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=size=320x180:rate=10:duration=3', '-c:v', 'libx264', join(dir, 'base.mp4')]);
  writeFileSync(join(dir, 'words.vtt'), `WEBVTT

00:00:00.100 --> 00:00:01.200
One <00:00:00.500>two

00:00:00.900 --> 00:00:01.650
Overlap

00:00:02.100 --> 00:00:02.800
Three
`);
  const site = await serve(dir);
  t.after(() => site.close());
  const browser = await launch();
  t.after(() => browser.close());
  for (const css of ['', '.future { opacity: .4 }', '@keyframes enter { from { opacity: 0 } to { opacity: 1 } } .cue { animation: enter .4s .2s both }']) {
    writeFileSync(join(dir, 'film.html'), `<!doctype html><html><head><meta name="viewport" content="width=320, height=180"><style>`+css+`</style></head><body>
<section><track kind="captions" src="words.vtt"></section>
<section><video id="base" src="base.mp4#t=0,3" muted></video></section></body></html>`);
    const film = await FilmPage.open(browser, site.url, 'film.html', { transparent: true });
    try {
      await pagesAlone(film);
      await film.page.evaluate(() => {
        const w = /** @type {any} */ (window), frame = w.film.frame;
        w.calls = 0;
        w.film.frame = (.../** @type {any[]} */ args) => { w.calls++; return frame.apply(w.film, args); };
      });
      const fast = await pageStates(film, 0, 90, 30, 3);
      const calls = await film.page.evaluate(() => {
        const w = /** @type {any} */ (window);
        delete w.__filmEditor.stage.captionBoundaries;
        return w.calls;
      });
      assert.deepEqual(fast, await pageStates(film, 0, 90, 30, 3), css);
      assert.notEqual(fast[4], fast[30]);
      assert.equal(fast[0], fast[60]);
      if (!css) assert.equal(calls, 7);
      if (css.includes('future')) assert.notEqual(fast[5], fast[20]);
      if (css.includes('enter')) assert.notEqual(fast[11], fast[12]);
    } finally { await film.close(); }
  }
});

test('composed pieces keep document order at a partial start, skipping sub-frame clips and resolving busy times', () => {
  const film = { stage: { w: 640, h: 360 }, ground: '0x000000', layers: [
    layer({ id: 'short', at: 0.31, end: 0.39 }),
    layer({ id: 'later', at: 0.21, end: 0.5, busy: [[0.4, 0.45]] }),
    layer({ id: 'first', at: 0, end: 0.6 }),
  ] };
  const states = new Int32Array(4);
  const plan = composePlan(film, states, 3, 3, 7, 10, 1);
  assert.deepEqual(plan.pieces.map(p => [p.layer.id, p.frames]), [['later', 2], ['first', 3]]);
  assert.deepEqual(composeRuns(film, states, 3, 7, 10, 1, { grid: 1, least: 1, pixels: 640 * 360, workers: 1 }), [
    { a: 3, b: 4, composed: true }, { a: 4, b: 5, composed: false }, { a: 5, b: 7, composed: true },
  ]);
});

test('full screen cuts share a single base while gaps, overlaps and smaller boxes keep the ground', () => {
  const piece = (first, frames, over = {}) => ({ first, frames, want: 0, layer: layer({ order: first, ...over }) });
  const graph = (...pieces) => composeGraph({ pieces, frames: 59, pictures: [] }, { ground: '0x000000' },
    { size: { w: 640, h: 360 }, scale: 1, rate: exactRate(29.97) }).graph;
  const full = graph(piece(0, 20), piece(20, 1, { flip: true }), piece(21, 38), piece(12, 10, { track: 0 }));
  assert.match(full, /concat=n=3:v=1:a=0,settb=1001\/30000,setpts=N/);
  assert.doesNotMatch(full, /color=c=/);
  assert.equal(full.match(/overlay=/g)?.length, 1);
  for (const fallback of [graph(), graph(piece(1, 58)), graph(piece(0, 20), piece(19, 40)),
    graph(piece(0, 20), piece(21, 38)), graph(piece(0, 58)), graph(piece(0, 59, { kind: 'image' })),
    graph(piece(0, 59, { box: { x: 0, y: 0, w: 320, h: 360 } }))]) {
    assert.match(fallback, /color=c=/);
    assert.doesNotMatch(fallback, /concat=/);
  }
});
