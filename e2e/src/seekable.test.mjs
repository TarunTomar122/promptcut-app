import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, sep } from 'node:path';
import { filmHtml } from '../../plugins/film/lib/film-doc.mjs';
import { launch, serve } from '../../plugins/film/lib/host.mjs';
import { render } from '../../plugins/film/lib/render.mjs';
import { signature } from '../../plugins/film/lib/render-resume.mjs';
import { copyNeed, firstFrame, gradedCopies, gradedCopy, gradeKey, gradeRange, gradeSoon, hasAlpha, madeCopy, partsOf, seekableCopies, shownRuns, slowSeeking, sweepSeek } from '../../packages/promptcut/src/seekable.mjs';
import { hash } from '../../plugins/film/lib/shared.mjs';
import { look } from '../../plugins/film/lib/look.mjs';

const hasFfmpeg = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const ffmpeg = { skip: !hasFfmpeg && 'no ffmpeg', timeout: 120_000 };

/* On CI's virtual Macs the media engine (VideoToolbox) at times hangs for good, and every ffmpeg and browser test after
   it hangs with it until the job's limit. There these copies are made on the processor: an ffmpeg that refuses the
   engine stands in front of the real one. The engine's own path is still tested where it can hang (the test below). */
if (process.platform === 'darwin' && process.env.CI && hasFfmpeg) {
  const bin = mkdtempSync(join(tmpdir(), 'pc-no-engine-'));
  const real = execFileSync('sh', ['-c', 'command -v ffmpeg']).toString().trim();
  writeFileSync(join(bin, 'ffmpeg'), `#!/bin/sh\ncase " $* " in *videotoolbox*) exit 1;; esac\nexec '${real}' "$@"\n`);
  chmodSync(join(bin, 'ffmpeg'), 0o755);
  process.env.PATH = `${bin}:${process.env.PATH}`;
}

/** 4 s at 30 fps with a key frame every `gop` frames. */
const clip = (file, gop) => execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30', '-t', '4',
  '-c:v', 'libx264', '-preset', 'ultrafast', '-g', String(gop), '-keyint_min', String(gop), '-sc_threshold', '0', '-pix_fmt', 'yuv420p', file]);
/** The codecs of a file's sound streams, as ffprobe names them: '' when it has none. */
const soundStreams = (file) => execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', file]).toString().trim();
/** What a seek folder holds but the notes of its copies' use and of its last sweep (cache-sweep.mjs). */
const kept = (seek) => readdirSync(seek).filter((f) => !f.endsWith('.used') && f !== '.swept');
/** A video's frame times, as its packets give them. */
const times = (file) => execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'packet=pts_time', '-of', 'csv=p=0', file]).toString().trim().split('\n').map(Number).sort((a, b) => a - b);

test('delivery shares identical ordered shot operations while keeping revisions, different settings and sources separate', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-shot-keys-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'a.mp4'), other = join(dir, 'b.mp4');
  writeFileSync(file, 'video'); writeFileSync(other, 'video');
  const shot = (id, slope) => {
    const path = join(dir, `${id}.ctf`);
    writeFileSync(path, `<ProcessList version="2.5" id="${id}">
      <ASC_CDL inBitDepth="32f" outBitDepth="32f" style="Fwd"><SOPNode><Slope>${slope} 1 0.5</Slope><Offset>0 0 0</Offset><Power>1 1 1</Power></SOPNode></ASC_CDL>
    </ProcessList>`);
    return path;
  };
  const a = shot('one', 1.25), b = shot('two', 1.25), c = shot('three', 1.15);
  const key = (luts, src = file, fine = false, from = 1) => gradeKey(dir, src, luts, fine, { from, to: 4 }, undefined, !fine);
  assert.ok(key([a]));
  assert.equal(key([a]), key([b]));
  assert.equal(key([a], file, true), key([b], file, true));
  assert.notEqual(key([a]), key([a], file, true));
  assert.notEqual(gradeKey(dir, file, [a]), gradeKey(dir, file, [b]), 'preview still tracks each file');
  assert.notEqual(key([a]), key([c]));
  assert.notEqual(key([a, c]), key([c, b]));
  assert.notEqual(key([a]), key([b], other));
  assert.notEqual(key([a]), key([a], file, false, 2));
  shot('two', 1.25001);
  assert.notEqual(key([a]), key([b]));
});

test('a video with key frames far apart gets a copy with the same frames at the same times; one that seeks fast does not', ffmpeg, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-seekable-'));
  try {
    clip(join(dir, 'slow.mp4'), 120);
    clip(join(dir, 'fast.mp4'), 5);
    assert.ok(await slowSeeking(join(dir, 'slow.mp4')), 'a key frame every 4 s');
    assert.equal(await slowSeeking(join(dir, 'fast.mp4')), null, 'six a second');
    const copies = await seekableCopies([join(dir, 'slow.mp4'), join(dir, 'fast.mp4')], dir);
    assert.deepEqual([...copies.keys()], [join(dir, 'slow.mp4')]);
    const copy = /** @type {string} */ (copies.get(join(dir, 'slow.mp4')));
    assert.deepEqual(times(copy), times(join(dir, 'slow.mp4')));
    assert.equal(await slowSeeking(copy), null, 'the copy seeks fast');
    /* kept: the next render finds it */
    const again = await seekableCopies([join(dir, 'slow.mp4')], dir);
    assert.equal(again.get(join(dir, 'slow.mp4')), copy);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a master export\'s copy is kept apart from the preview\'s, with the same frames at the same times', ffmpeg, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-seekable-'));
  try {
    clip(join(dir, 'slow.mp4'), 120);
    const file = join(dir, 'slow.mp4');
    const fine = /** @type {string} */ ((await seekableCopies([file], dir, { fine: true })).get(file));
    assert.match(fine, /-fine\.mp4$/);
    assert.deepEqual(times(fine), times(file));
    assert.equal(await slowSeeking(fine), null, 'the copy seeks fast');
    /* the preview neither finds nor uses it: its own copy is another file */
    assert.equal(madeCopy(file, dir), null);
    const preview = /** @type {string} */ ((await seekableCopies([file], dir)).get(file));
    assert.notEqual(preview, fine);
    assert.equal((await seekableCopies([file], dir, { fine: true })).get(file), fine, 'kept for the next master export');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an alpha is seen in a pixel format, beside a VP9\'s picture, and as an HEVC\'s second layer', () => {
  /* as ffprobe 8.1 tells them */
  assert.equal(hasAlpha({ pix_fmt: 'yuva444p12le' }), true, 'ProRes 4444');
  assert.equal(hasAlpha({ pix_fmt: 'argb' }), true, 'QuickTime Animation');
  assert.equal(hasAlpha({ pix_fmt: 'yuv420p', tags: { alpha_mode: '1' } }), true, 'VP9 with its alpha');
  assert.equal(hasAlpha({ pix_fmt: 'yuv420p', view_ids_available: '0,0', tags: {} }), true, "Apple's HEVC with alpha");
  assert.equal(hasAlpha({ pix_fmt: 'yuv420p', view_ids_available: '', tags: {} }), false, 'HEVC without');
  assert.equal(hasAlpha({ pix_fmt: 'yuv420p' }), false, 'an older ffprobe, H.264');
});

test('a VP9 with an alpha and key frames far apart keeps its alpha: it gets no copy, which would be H.264, without it', ffmpeg, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-seekable-alpha-'));
  try {
    /* 4 s, one key frame: as an animation exported with its alpha (WebM, libvpx-vp9) usually is */
    const webm = (name, format) => execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=red@0.5:size=320x180:rate=30,format=${format}`, '-t', '4',
      '-c:v', 'libvpx-vp9', '-pix_fmt', format === 'rgba' ? 'yuva420p' : 'yuv420p', '-g', '120', '-deadline', 'realtime', '-cpu-used', '8', join(dir, name)]);
    webm('alpha.webm', 'rgba');
    webm('opaque.webm', 'yuv420p');
    assert.equal(await slowSeeking(join(dir, 'alpha.webm')), null);
    assert.ok(await slowSeeking(join(dir, 'opaque.webm')), 'the same without an alpha seeks slowly');
    assert.equal(await copyNeed(join(dir, 'alpha.webm'), { plays: async () => true }), null);
    const copies = await seekableCopies([join(dir, 'alpha.webm'), join(dir, 'opaque.webm')], dir, { plays: async () => true });
    assert.deepEqual([...copies.keys()], [join(dir, 'opaque.webm')]);
    assert.equal(madeCopy(join(dir, 'alpha.webm'), dir), null, 'a page asking for it is served it as it is');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a render serves the film\'s slow-seeking videos as their copies', ffmpeg, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-seekable-render-'));
  try {
    clip(join(dir, 'a.mp4'), 120);
    writeFileSync(join(dir, 'film.html'), filmHtml({ stage: { w: 320, h: 180 }, tracks: [{ clips: [{ id: 'v', src: 'a.mp4', at: 0, time: [0, 3] }] }] }));
    /* drawn in the browser: footage that is the film's whole picture is read straight from its file where it can be,
       and needs no copy (direct.mjs) */
    const done = await render([dir], { out: join(dir, 'out.mp4'), workers: 2, silent: true, straight: false, onProgress() {} });
    assert.ok(existsSync(done.out));
    assert.equal(readdirSync(join(dir, '.promptcut/cache/seek')).filter((f) => f.endsWith('.mp4') && !f.includes('.part')).length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a video whose frames are not on its frame rate\'s grid (30.3 a second, as screen and meeting recordings are) keeps every frame at its time in its copies', ffmpeg, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-seekable-vfr-'));
  try {
    const file = join(dir, 'vfr.mp4');
    /* frames 32 and 34 ms apart in turn, said to be 30 a second: on the encoder's grid of 1/30 s nearly every one moved */
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=1000/33', '-t', '6', '-vf', 'settb=1/30000,setpts=PTS+if(mod(N\\,2)\\,30\\,0)',
      '-fps_mode', 'passthrough', '-enc_time_base', '1/30000', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '120', '-keyint_min', '120', '-sc_threshold', '0',
      '-pix_fmt', 'yuv420p', '-video_track_timescale', '30000', file]);
    assert.equal(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=r_frame_rate', '-of', 'csv=p=0', file]).toString().trim(), '30/1');
    for (const fine of [false, true]) {
      const copy = /** @type {string} */ ((await seekableCopies([file], dir, { fine })).get(file));
      assert.deepEqual(times(copy), times(file), fine ? 'the master export\'s copy' : 'the preview\'s copy');
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a short VFR insert keeps its source timestamps without making a player proxy for the rest of the take', { ...ffmpeg, timeout: 60_000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-seekable-insert-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'stock.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=96x54:rate=30000/1001:duration=30',
    '-vf', "select='not(eq(mod(n,7),3))'", '-fps_mode', 'vfr', '-c:v', 'libx264', '-preset', 'ultrafast',
    '-g', '100', '-keyint_min', '100', '-sc_threshold', '0', file]);
  const used = /** @type {[number, number][]} */ ([[5.271, 6.338], [17.12, 18.29]]);
  assert.equal((await copyNeed(file, { played: [[0, 21]] }))?.parts, undefined, 'keep a full copy for most of a take');
  assert.ok((await copyNeed(file, { played: used }))?.parts);
  const copy = (await seekableCopies([file], dir, { fine: true, played: new Map([[file, used]]) })).get(file);
  assert.ok(copy);
  assert.match(copy, /-p[0-9a-f]{8}-fine\.mp4$/);
  assert.equal(madeCopy(file, dir), null);
  const all = times(file), kept = times(copy);
  assert.ok(kept.length < all.length / 2);
  for (const [from, to] of used) {
    const inside = (/** @type {number} */ v) => v >= from && v < to;
    const a = all.filter(inside), b = kept.filter(inside);
    assert.equal(a.length, b.length);
    assert.ok(a.length > 10 && a.every((v, i) => Math.abs(v - b[i]) < 0.00005));
  }
});

test('a long video that seeks slowly gets a copy of the parts the film plays, its frames at their times, which the preview never plays', { ...ffmpeg, timeout: 240_000 }, async () => {
  assert.deepEqual(partsOf([[100, 101], [102.5, 103], [400, 401]], 600), [[99, 104], [399, 402]], 'a second either side, those near joined');
  assert.deepEqual(partsOf([[0.4, 2]], 2.5), [[0, 2.5]], 'within the video');
  assert.equal(partsOf([]), null);
  const dir = mkdtempSync(join(tmpdir(), 'pc-seekable-long-'));
  try {
    const file = join(dir, 'long.mp4');
    /* eleven minutes, a key frame every 5 s: too long to copy whole */
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=64x36:rate=10', '-t', '660', '-c:v', 'libx264', '-preset', 'ultrafast',
      '-g', '50', '-keyint_min', '50', '-sc_threshold', '0', '-pix_fmt', 'yuv420p', file]);
    assert.equal(await slowSeeking(file), null, 'no copy of all of it');
    assert.equal((await seekableCopies([file], dir)).size, 0, 'nor without the parts played');
    for (const fine of [false, true]) {
      const played = new Map([[file, /** @type {[number, number][]} */ ([[100, 102], [400.05, 401.5]])]]);
      const copy = /** @type {string} */ ((await seekableCopies([file], dir, { fine, played })).get(file));
      assert.match(copy, fine ? /-p[0-9a-f]{8}-fine\.mp4$/ : /-p[0-9a-f]{8}\.mp4$/);
      const inParts = (/** @type {number[]} */ all) => all.filter((t) => (t >= 99 && t < 103) || (t >= 399.05 && t < 402.5));
      assert.deepEqual(inParts(times(copy)), inParts(times(file)), 'the parts\' frames where they are in the file');
      assert.equal(times(copy).at(-1), times(file).at(-1), 'its last frame the file\'s: as long as the file');
      assert.ok(times(copy).length < 120, 'its parts alone, and the file\'s first and last moments');
      assert.equal(await slowSeeking(copy), null, 'the copy seeks fast');
      /* B-frames, their order put back across the parts' joins, kept the browser waiting seconds a frame */
      assert.equal(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=has_b_frames', '-of', 'csv=p=0', copy]).toString().trim(), '0');
      assert.equal((await seekableCopies([file], dir, { fine, played })).get(file), copy, 'found by the next render of those parts');
    }
    assert.equal(madeCopy(file, dir), null, 'the preview finds none');
    /* other parts: another copy */
    const other = (await seekableCopies([file], dir, { played: new Map([[file, /** @type {[number, number][]} */ ([[200, 201]])]]) })).get(file);
    assert.ok(other && !other.endsWith('-fine.mp4') && kept(join(dir, '.promptcut/cache/seek')).filter((f) => /-p[0-9a-f]{8}/.test(f)).length === 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a render of a film that plays parts of a long video draws from a copy of those parts the frames the video itself gives', { ...ffmpeg, timeout: 240_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-seekable-long-render-'));
  try {
    /* in High, as footage is: Chromium on a Mac shows a Baseline stream's colors otherwise (by several levels), so a
       copy (High) would not be compared with its own picture */
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=1000/33', '-t', '620', '-c:v', 'libx264', '-preset', 'veryfast', '-profile:v', 'high',
      '-g', '150', '-keyint_min', '150', '-sc_threshold', '0', '-pix_fmt', 'yuv420p', '-video_track_timescale', '30000', join(dir, 'long.mp4')]);
    /* and a page in the film that plays the same file at its own times, none of them in the film's parts */
    writeFileSync(join(dir, 'page.html'), '<!doctype html><body style="margin:0;background:#000"><video id="v" src="long.mp4" muted preload="auto" style="display:block;width:160px;height:90px"></video><script>'
      + 'const v = document.getElementById("v"); window.film = { duration: 4, width: 160, height: 90, ready: new Promise((r) => (v.readyState >= 2 ? r() : v.addEventListener("loadeddata", r, { once: true }))),'
      + ' frame(t) { v.currentTime = 200 + t; } };</script>');
    writeFileSync(join(dir, 'film.html'), filmHtml({ stage: { w: 320, h: 180 }, tracks: [
      { clips: [{ id: 'p', src: 'page.html', at: 0, time: [0, 3.4], box: { x: 160, y: 90, w: 160, h: 90 } }] },
      { clips: [{ id: 'a', src: 'long.mp4', at: 0, time: [300.2, 302.2] }, { id: 'b', src: 'long.mp4', at: 2, time: [500.5, 502.5], speed: 1.4 }] },
    ] }));
    const frames = (/** @type {string} */ out) => execFileSync('ffmpeg', ['-v', 'error', '-i', out, '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { maxBuffer: 1 << 28 });
    /* lossless, so a part of the picture is not changed by what its encoder makes of the rest */
    const quiet = { workers: 1, silent: true, straight: false, compose: false, fps: 30, onProgress() {},
      format: { video: ['-c:v', 'libx264', '-preset', 'ultrafast', '-qp', '0'], pix: 'format=yuv420p' } };
    const plain = await render([dir], { ...quiet, out: join(dir, 'plain.mp4'), seekable: false });
    const b = frames(plain.out), size = 320 * 180;
    /* the preview's kind of copy (on the chip where there is one) and a master export's (on the processor) */
    for (const fine of [false, true]) {
      const copied = await render([dir], { ...quiet, fine, out: join(dir, `copied${fine ? '-fine' : ''}.mp4`) });
      assert.equal(kept(join(dir, '.promptcut/cache/seek')).filter((f) => (fine ? /-p[0-9a-f]{8}-fine\.mp4$/ : /-p[0-9a-f]{8}\.mp4$/).test(f)).length, 1, 'a copy of the parts');
      const a = frames(copied.out);
      assert.equal(a.length, b.length);
      /* each frame the one the video gives there: a frame off (the test picture moves every frame) is far further.
         A master's copy (x264, near lossless) of this test picture is shown a few levels off by Chromium on a Mac, as
         its copy of a whole video is (not of footage): its frames are told by the nearest */
      const apart = (/** @type {number} */ f, /** @type {number} */ g) => {
        let sum = 0;
        for (let i = 0; i < size; i++) sum += Math.abs(a[f * size + i] - b[g * size + i]);
        return sum / size;
      };
      const frameCount = a.length / size;
      for (let f = 0; f < frameCount; f++) {
        const own = apart(f, f);
        assert.ok(own < (fine ? 15 : 2), `${fine ? 'master: ' : ''}frame ${f}: ${own.toFixed(2)} levels apart`);
        for (const g of [f - 1, f + 1]) if (g >= 0 && g < frameCount && apart(f, g) > 0) assert.ok(apart(f, g) > own, `${fine ? 'master: ' : ''}frame ${f} is nearer frame ${g}`);
      }
    }
    /* the film is served the copy: one made negative (its frames at the same times) is what the next render shows */
    const seek = join(dir, '.promptcut/cache/seek');
    const copy = join(seek, /** @type {string} */ (kept(seek).find((f) => /-p[0-9a-f]{8}\.mp4$/.test(f))));
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', copy, '-vf', 'negate', '-fps_mode', 'passthrough', '-enc_time_base', 'demux', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '8', join(dir, 'negative.mp4')]);
    execFileSync('mv', [join(dir, 'negative.mp4'), copy]);
    const negative = frames((await render([dir], { ...quiet, out: join(dir, 'negative.mp4') })).out);
    /* the film's own clips from it; the page's video from the file, which has the page's times */
    let film = 0, page = 0, filmPixels = 0, pagePixels = 0;
    for (let i = 0; i < negative.length; i++) {
      const x = i % 320, y = Math.floor(i / 320) % 180;
      /* the page's box, inside its edges (where the film's clip under it shows through a little) */
      if (x >= 162 && y >= 92 && x < 318 && y < 178) { page += Math.abs(negative[i] - b[i]); pagePixels++; } else if (x < 158 || y < 88) { film += Math.abs(negative[i] - b[i]); filmPixels++; }
    }
    assert.ok(film / filmPixels > 40, `the film's clips drawn from the copy: ${(film / filmPixels).toFixed(1)} levels from the file's frames`);
    assert.ok(page / pagePixels < 2, `the page's video from the file: ${(page / pagePixels).toFixed(1)} levels apart`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('footage the browser plays the sound of but shows no picture of, ProRes with sound, gets a copy it plays', ffmpeg, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-seekable-nopic-'));
  const site = await serve(dir);
  const browser = await launch();
  try {
    /* ProRes with AAC sound, as cameras record it: the browser plays the sound, shows no picture and reports no error */
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
      '-t', '1', '-c:v', 'prores_ks', '-profile:v', '3', '-c:a', 'aac', '-shortest', join(dir, 'prores-sound.mov')]);
    clip(join(dir, 'fast.mp4'), 5);
    const page = await browser.newPage();
    const plays = (file) => page.evaluate(firstFrame, `${site.url}/${relative(dir, file).split(sep).map(encodeURIComponent).join('/')}`);
    assert.equal(await plays(join(dir, 'prores-sound.mov')), false, 'a file it shows no picture of is not playable');
    assert.equal(await plays(join(dir, 'fast.mp4')), true, 'a video with a picture plays');
    /* asked as a render asks it: only the footage without a picture needs a copy */
    const copies = await seekableCopies([join(dir, 'prores-sound.mov'), join(dir, 'fast.mp4')], dir, { plays, slow: false });
    assert.deepEqual([...copies.keys()], [join(dir, 'prores-sound.mov')]);
    const copy = /** @type {string} */ (copies.get(join(dir, 'prores-sound.mov')));
    assert.equal(await plays(copy), true, 'the copy plays');
    assert.deepEqual(times(copy), times(join(dir, 'prores-sound.mov')), 'the same frames at the same times');
    assert.equal(soundStreams(copy), '', 'the copy is the picture only: the sound is still mixed from the original');
  } finally {
    await browser.close();
    await site.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('footage the browser does not decode gets a copy it plays, with its alpha when it has one; footage it decodes is not asked about', ffmpeg, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-seekable-unplayable-'));
  try {
    const make = (name, args) => execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', ...args, '-t', '1', join(dir, name)]);
    make('prores.mov', ['-i', 'testsrc2=size=320x180:rate=30', '-c:v', 'prores_ks', '-profile:v', '3']);
    make('alpha.mov', ['-i', 'color=c=red@0.5:size=320x180:rate=30,format=rgba', '-c:v', 'prores_ks', '-profile:v', '4444', '-pix_fmt', 'yuva444p10le']);
    clip(join(dir, 'fast.mp4'), 5);
    const asked = [];
    const plays = async (file) => { asked.push(file.split(/[\\/]/).pop()); return false; };
    assert.deepEqual(await copyNeed(join(dir, 'prores.mov'), { plays }), { why: 'unplayable', fps: 30, w: 320, h: 180, alpha: false });
    assert.equal((await copyNeed(join(dir, 'alpha.mov'), { plays }))?.alpha, true);
    assert.equal(await copyNeed(join(dir, 'fast.mp4'), { plays }), null, '8-bit H.264 plays anywhere');
    assert.deepEqual(asked, ['prores.mov', 'alpha.mov']);
    assert.equal(await copyNeed(join(dir, 'prores.mov'), { plays: async () => true }), null, 'a browser that decodes it needs no copy');
    const copies = await seekableCopies(['prores.mov', 'alpha.mov', 'fast.mp4'].map((n) => join(dir, n)), dir, { plays, slow: false });
    const prores = /** @type {string} */ (copies.get(join(dir, 'prores.mov')));
    const alpha = /** @type {string} */ (copies.get(join(dir, 'alpha.mov')));
    assert.ok(prores.endsWith('.mp4') && alpha.endsWith('.webm') && !copies.has(join(dir, 'fast.mp4')));
    assert.deepEqual(times(prores), times(join(dir, 'prores.mov')), 'the same frames at the same times');
    const probe = (file, entries) => execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', entries, '-of', 'csv=p=0', file]).toString().trim();
    assert.match(probe(prores, 'stream=codec_name,pix_fmt'), /^h264,(yuv420p|nv12)/);
    const kept = execFileSync('ffmpeg', ['-v', 'error', '-c:v', 'libvpx-vp9', '-i', alpha, '-frames:v', '1', '-vf', 'format=rgba', '-f', 'rawvideo', '-']).filter((_, i) => i % 4 === 3);
    assert.ok(kept.every((a) => Math.abs(a - 128) <= 3), `the alpha kept: ${kept[0]}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a render shows ProRes footage, which no browser decodes, through its copy', ffmpeg, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-seekable-prores-render-'));
  try {
    /* ProRes with the sound a camera records with it: a browser plays the sound, shows no picture and reports no error */
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x2060c0:size=320x180:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
      '-t', '1', '-c:v', 'prores_ks', '-profile:v', '3', '-c:a', 'aac', '-shortest', join(dir, 'a.mov')]);
    writeFileSync(join(dir, 'film.html'), filmHtml({ stage: { w: 180, h: 320 }, tracks: [{ clips: [{ id: 'v', src: 'a.mov', box: { x: 10, y: 20, w: 160 }, at: 0, time: [0, 1] }] }] }));
    /* A width of 160 on this portrait stage gives the 16:9 footage a height of 90. */
    const started = Date.now();
    const done = await render([dir, '0-0.5'], { out: join(dir, 'out.mp4'), workers: 1, silent: true, onProgress() {} });
    assert.ok(Date.now() - started < 60_000, 'no frame waits on a video that never shows');
    const [made] = readdirSync(join(dir, '.promptcut/cache/seek')).filter((f) => f.endsWith('.mp4') && !f.includes('.part'));
    assert.ok(made, 'the footage is drawn through its copy');
    assert.equal(soundStreams(join(dir, '.promptcut/cache/seek', made)), '', 'the copy is the picture only');
    const [r, g, b] = execFileSync('ffmpeg', ['-v', 'error', '-ss', '0.2', '-i', done.out, '-frames:v', '1', '-vf', 'crop=4:4:90:40,format=rgb24', '-f', 'rawvideo', '-']);
    assert.ok(Math.abs(r - 0x20) < 16 && Math.abs(g - 0x60) < 16 && Math.abs(b - 0xc0) < 16, `the footage's colour: ${r},${g},${b}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('footage too big for H.264 that the browser does not decode gets a copy scaled down to fit, and a render shows it', ffmpeg, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-seekable-big-'));
  try {
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x2060c0:size=4400x2400:rate=10', '-t', '1', '-c:v', 'prores_ks', '-profile:v', '0', join(dir, 'a.mov')]);
    assert.deepEqual(await copyNeed(join(dir, 'a.mov'), { plays: async () => false }), { why: 'unplayable', fps: 10, w: 4096, h: 2234, alpha: false, scaled: true });
    writeFileSync(join(dir, 'film.html'), filmHtml({ stage: { w: 320, h: 180 }, tracks: [{ clips: [{ id: 'v', src: 'a.mov', at: 0, time: [0, 1] }] }] }));
    const done = await render([dir, '0-0.5'], { out: join(dir, 'out.mp4'), workers: 1, silent: true, onProgress() {} });
    const copy = readdirSync(join(dir, '.promptcut/cache/seek')).filter((f) => f.endsWith('.mp4'));
    assert.equal(copy.length, 1);
    const size = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', join(dir, '.promptcut/cache/seek', copy[0])]).toString().trim();
    assert.equal(size, '4096,2234');
    const [r, g, b] = execFileSync('ffmpeg', ['-v', 'error', '-ss', '0.2', '-i', done.out, '-frames:v', '1', '-vf', 'crop=4:4:160:90,format=rgb24', '-f', 'rawvideo', '-']);
    assert.ok(Math.abs(r - 0x20) < 16 && Math.abs(g - 0x60) < 16 && Math.abs(b - 0xc0) < 16, `the footage's colour: ${r},${g},${b}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a copy that could not be made is said, and footage the browser does not decode then fails the render by its clip', {
  ...ffmpeg, skip: ffmpeg.skip || ((process.platform === 'win32' || process.getuid?.() === 0) && 'a folder it can\'t write to'),
}, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-seekable-uncopied-'));
  const seek = join(dir, '.promptcut', 'cache', 'seek');
  const error = console.error;
  try {
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x2060c0:size=320x180:rate=30', '-t', '1', '-c:v', 'prores_ks', '-profile:v', '3', join(dir, 'a.mov')]);
    writeFileSync(join(dir, 'film.html'), filmHtml({ stage: { w: 320, h: 180 }, tracks: [{ clips: [{ id: 'v', src: 'a.mov', at: 0, time: [0, 1] }] }] }));
    /* the copy can't be written */
    mkdirSync(seek, { recursive: true });
    chmodSync(seek, 0o555);
    const said = [];
    console.error = (...args) => { said.push(args.join(' ')); };
    await assert.rejects(render([dir, '0-0.5'], { out: join(dir, 'out.mp4'), workers: 1, silent: true, onProgress() {} }),
      /clip "v" \(a\.mov\): this browser can't play its video/);
    assert.ok(said.some((line) => line.includes('a.mov') && line.includes('could not be made')), said.join('\n'));
  } finally {
    console.error = error;
    chmodSync(seek, 0o755);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a copy once made is found for each request after it, and none before', ffmpeg, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-seekable-made-'));
  try {
    const file = join(dir, 'prores.mov');
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30', '-t', '1', '-c:v', 'prores_ks', '-profile:v', '3', file]);
    assert.equal(madeCopy(file, dir), null);
    const copies = await seekableCopies([file], dir, { plays: async () => false, slow: false });
    assert.ok(copies.get(file));
    assert.equal(madeCopy(file, dir), copies.get(file), 'at once, though a miss was just remembered');
    assert.equal(madeCopy(join(dir, 'gone.mov'), dir), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('renders asking for the same copy at once share one, whole; one cancelled leaves it to the other', ffmpeg, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-seekable-shared-'));
  try {
    const file = join(dir, 'prores.mov');
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=30', '-t', '8', '-c:v', 'prores_ks', '-profile:v', '3', file]);
    const ask = { plays: async () => false, slow: false };
    const seek = join(dir, '.promptcut', 'cache', 'seek');
    /* the first starts the copy; the second asks a moment later and waits on it; the first is cancelled partway: the
       second makes the copy itself */
    const quit = new AbortController();
    const first = seekableCopies([file], dir, { ...ask, signal: quit.signal });
    const later = { plays: () => new Promise((r) => setTimeout(() => r(false), 100)), slow: false };
    const second = seekableCopies([file], dir, later);
    setTimeout(() => quit.abort(), 400);
    const [a, b] = await Promise.all([first, second]);
    assert.equal(a.size, 0, 'the cancelled one has none');
    const copy = /** @type {string} */ (b.get(file));
    assert.ok(copy);
    assert.equal(times(copy).length, 240, 'every frame');
    assert.deepEqual(kept(seek), [copy.split(/[\\/]/).pop()], 'the copy alone: no part left');
    rmSync(seek, { recursive: true, force: true });
    const both = await Promise.all([seekableCopies([file], dir, ask), seekableCopies([file], dir, ask)]);
    assert.equal(both[0].get(file), both[1].get(file));
    assert.equal(times(/** @type {string} */ (both[0].get(file))).length, 240);
    assert.equal(kept(seek).length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a copy cancelled before its encoder has started is not made, and leaves nothing; asked for again, it is made', ffmpeg, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-seekable-cancelled-early-'));
  try {
    const file = join(dir, 'prores.mov');
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30', '-t', '3', '-c:v', 'prores_ks', '-profile:v', '3', file]);
    const quit = new AbortController();
    /* cancelled just as the copy is begun: once the browser was asked whether it plays the file, while the chip is
       still asked what it can do and no encoder runs yet */
    const cancelled = await seekableCopies([file], dir, { signal: quit.signal, slow: false, plays: async () => { setImmediate(() => quit.abort()); return false; } });
    assert.equal(cancelled.size, 0, 'the cancelled one has none');
    assert.deepEqual(kept(join(dir, '.promptcut', 'cache', 'seek')), [], 'no copy, and no part of one');
    const again = await seekableCopies([file], dir, { plays: async () => false, slow: false });
    assert.equal(times(/** @type {string} */ (again.get(file))).length, 90, 'whole');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('two processes making the same copy at once never write the same file', ffmpeg, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-seekable-two-'));
  try {
    const file = join(dir, 'prores.mov');
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30', '-t', '3', '-c:v', 'prores_ks', '-profile:v', '3', file]);
    const code = `const { seekableCopies } = await import(${JSON.stringify(new URL('../../packages/promptcut/src/seekable.mjs', import.meta.url).href)});
const copies = await seekableCopies([${JSON.stringify(file)}], ${JSON.stringify(dir)}, { plays: async () => false, slow: false });
console.log(copies.get(${JSON.stringify(file)}) ?? '');`;
    const run = () => new Promise((done, fail) => execFile(process.execPath, ['--input-type=module', '-e', code], (e, out) => (e ? fail(e) : done(String(out).trim()))));
    const [a, b] = await Promise.all([run(), run()]);
    assert.ok(a);
    assert.equal(a, b);
    assert.equal(times(a).length, 90, 'whole');
    assert.equal(kept(join(dir, '.promptcut', 'cache', 'seek')).length, 1, 'no part left');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a copy whose graphics chip hangs is stopped and made on the processor, and leaves no ffmpeg running', {
  ...ffmpeg, skip: ffmpeg.skip || (process.platform === 'win32' && 'a shell script stands in for ffmpeg'),
}, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-seekable-hung-'));
  try {
    const file = join(dir, 'prores.mov');
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30', '-t', '1', '-c:v', 'prores_ks', '-profile:v', '3', file]);
    /* ffmpeg, with a chip encoder that passes its test and then hangs on the copy: it writes its pid and never ends */
    const bin = join(dir, 'bin');
    mkdirSync(bin);
    const encoder = process.platform === 'darwin' ? 'h264_videotoolbox' : 'h264_nvenc';
    const pidFile = join(dir, 'hung.pid');
    writeFileSync(join(bin, 'ffmpeg'), `#!/bin/sh
case " $* " in
  *" -encoders "*) "$REAL_FFMPEG" "$@"; echo " V....D ${encoder} the chip's"; exit 0;;
  *" ${encoder} "*" -f null - "*) exit 0;;
  *" ${encoder} "*) echo $$ > '${pidFile}'; exec sleep 600;;
esac
exec "$REAL_FFMPEG" "$@"
`);
    chmodSync(join(bin, 'ffmpeg'), 0o755);
    const real = execFileSync('sh', ['-c', 'command -v ffmpeg']).toString().trim();
    const code = `const { seekableCopies } = await import(${JSON.stringify(new URL('../../packages/promptcut/src/seekable.mjs', import.meta.url).href)});
const copies = await seekableCopies([${JSON.stringify(file)}], ${JSON.stringify(dir)}, { plays: async () => false, slow: false });
console.log(copies.get(${JSON.stringify(file)}) ?? '');`;
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, REAL_FFMPEG: real };
    const copy = await new Promise((done, fail) => execFile(process.execPath, ['--input-type=module', '-e', code], { env }, (e, out) => (e ? fail(e) : done(String(out).trim()))));
    assert.ok(existsSync(pidFile), 'the chip was tried');
    assert.ok(copy, 'made all the same');
    assert.equal(times(copy).length, 30, 'whole');
    assert.equal(kept(join(dir, '.promptcut', 'cache', 'seek')).length, 1, 'no part left');
    const pid = Number(readFileSync(pidFile, 'utf8'));
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' }, 'the hung ffmpeg was stopped');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('look shows ProRes footage, which no browser decodes, through its copy', ffmpeg, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-seekable-prores-look-'));
  try {
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x2060c0:size=320x180:rate=30', '-t', '1', '-c:v', 'prores_ks', '-profile:v', '3', join(dir, 'a.mov')]);
    writeFileSync(join(dir, 'film.html'), filmHtml({ stage: { w: 320, h: 180 }, tracks: [{ clips: [{ id: 'v', src: 'a.mov', at: 0, time: [0, 1] }] }] }));
    const seen = await look([dir, '0.5']);
    const [r, g, b] = execFileSync('ffmpeg', ['-v', 'error', '-i', seen.files[0], '-frames:v', '1', '-vf', 'crop=4:4:160:90,format=rgb24', '-f', 'rawvideo', '-']);
    assert.ok(Math.abs(r - 0x20) < 16 && Math.abs(g - 0x60) < 16 && Math.abs(b - 0xc0) < 16, `the footage's colour: ${r},${g},${b}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/* ── graded copies (SPEC.md --pc-lut) ── */

/** A 10-bit ProRes 422 HQ of `w`×`h` at 24 fps, 12 frames, tagged BT.709: each frame's Y row from `y(x)` (10-bit codes),
    its colour neutral, or a flat colour (`color`, as ffmpeg names one). */
const tenBit = (dir, name, w, h, { y, color }) => {
  const file = join(dir, name);
  const tags = 'setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv';
  if (color) {
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=${color}:size=${w}x${h}:rate=24`, '-frames:v', '12', '-vf', `format=yuv422p10le,${tags}`, '-c:v', 'prores_ks', '-profile:v', '3', file]);
    return file;
  }
  const luma = Buffer.alloc(w * h * 2), chroma = Buffer.alloc((w / 2) * h * 2);
  for (let x = 0; x < w; x++) for (let r = 0; r < h; r++) luma.writeUInt16LE(y(x), (r * w + x) * 2);
  for (let i = 0; i < chroma.length; i += 2) chroma.writeUInt16LE(512, i);
  const raw = join(dir, `${name}.yuv`);
  writeFileSync(raw, Buffer.concat(Array(12).fill(Buffer.concat([luma, chroma, chroma]))));
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'yuv422p10le', '-s', `${w}x${h}`, '-r', '24', '-i', raw, '-vf', tags, '-c:v', 'prores_ks', '-profile:v', '3', file]);
  rmSync(raw);
  return file;
};
/** A 3D LUT (.cube, `n` points) whose output is `f(r, g, b)`. */
const cube = (file, n, f) => {
  let text = `LUT_3D_SIZE ${n}\n`;
  for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) text += `${f(r / (n - 1), g / (n - 1), b / (n - 1)).map((v) => v.toFixed(6)).join(' ')}\n`;
  writeFileSync(file, text);
  return file;
};
/** A frame of a video at `t` s (`vf` before, its files read from the video's folder), as full-range RGB: [r, g, b] at (x, y). */
const rgbAt = (file, t, w, h, vf = '') => {
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-ss', String(t), '-i', file, '-frames:v', '1', '-vf', `${vf}scale=w=${w}:h=${h}:in_range=tv:out_range=pc,format=rgb24`, '-f', 'rawvideo', '-'], { cwd: dirname(file) });
  return (/** @type {number} */ x, /** @type {number} */ y) => [...raw.subarray((y * w + x) * 3, (y * w + x) * 3 + 3)];
};
/**
 * How finely a gradient across the frame is graded: its green averaged down each column (the noise of compression
 * cancels, the steps stay), over the columns away from black and white: its biggest step from a column to the next,
 * and how much of its rise is in steps of 4 codes or more (bands), in 8-bit codes.
 */
const gradientOf = (/** @type {(x: number, y: number) => number[]} */ at, w, h) => {
  const columns = Array.from({ length: w }, (_, x) => { let sum = 0; for (let y = 0; y < h; y++) sum += at(x, y)[1]; return sum / h; });
  let step = 0, rise = 0, banded = 0;
  for (let x = 1; x < w; x++) {
    if (!(columns[x - 1] > 12 && columns[x - 1] < 243 && columns[x] > 12 && columns[x] < 243)) continue;
    const d = Math.abs(columns[x] - columns[x - 1]);
    step = Math.max(step, d);
    rise += d;
    if (d >= 4) banded += d;
  }
  return { step: Math.round(step * 100) / 100, bands: Math.round((banded / rise) * 100) / 100 };
};

test('an untagged SD clip keeps the live LUT colours in its graded copy while HD and explicit tags win', ffmpeg, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-seekable-matrix-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const luts = [cube(join(dir, 'identity.cube'), 17, (r, g, b) => [r, g, b])];
  // Same YUV values in all four sources. Decoding the green as BT.709 gives
  // about 216 rather than 255. A wrong matrix remains visible through a LUT.
  for (const [size, tag, expected] of [
    ['640x360', null, 255], ['1280x720', null, 216],
    ['640x360', 'bt709', 216], ['1280x720', 'smpte170m', 255],
  ]) {
    const file = join(dir, size + '-' + tag + '.mp4');
    execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=lime:s=' + size + ':r=24:d=0.5',
      '-pix_fmt', 'yuv420p', '-c:v', 'libx264',
      // Tag after encoding so ffmpeg doesn't convert the test pixels.
      ...(tag ? ['-bsf:v', 'h264_metadata=matrix_coefficients=' + (tag === 'bt709' ? 1 : 6)] : []), file]);
    const key = gradeKey(dir, file, luts);
    const copy = (await gradedCopies([{ file, luts }], dir)).get(key);
    assert.ok(copy);
    const green = rgbAt(copy, 0.125, 64, 36)(32, 18)[1];
    assert.ok(Math.abs(green - expected) < 6, [size, tag, green, expected].join(' '));
    if (!tag && size === '640x360') {
      // Copies made before the SD fix didn't carry a grade version.
      const note = JSON.parse(readFileSync(copy + '.used', 'utf8'));
      delete note.grade;
      writeFileSync(copy + '.used', JSON.stringify(note));
    }
  }
  assert.equal((await sweepSeek(dir, { force: true })).files, 0);
  assert.equal((await sweepSeek(dir, { force: true, now: Date.now() + 2 * DAY })).files, 1,
    'only the previous generation ages out after a day');
});

test('a video clip graded by a LUT is drawn through a copy graded at its own bit depth: its colour as the LUT says, a gradient without the bands of grading after 8 bits', { ...ffmpeg, timeout: 240_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-seekable-graded-'));
  try {
    const w = 640, h = 64;
    /* a flat colour, and a narrow gradient (10-bit Y 256 to 384, 32 codes in 8 bits) */
    const flat = tenBit(dir, 'flat.mov', w, h, { color: '0x2060c0' });
    const ramp = tenBit(dir, 'ramp.mov', w, h, { y: (x) => Math.round(256 + (128 * x) / (w - 1)) });
    mkdirSync(join(dir, 'looks'));
    /* one LUT swaps red and blue; one stretches the gradient's span over the whole range, about 8 times */
    cube(join(dir, 'looks', 'swap.cube'), 17, (r, g, b) => [b, g, r]);
    const lo = (256 - 64) / 876, hi = (384 - 64) / 876;
    const push = (/** @type {number} */ v) => Math.min(1, Math.max(0, (v - lo) / (hi - lo)));
    cube(join(dir, 'looks', 'push.cube'), 33, (r, g, b) => [push(r), push(g), push(b)]);
    writeFileSync(join(dir, 'film.html'), filmHtml({ stage: { w, h }, tracks: [{ clips: [
      { id: 'flat', src: 'flat.mov', at: 0, time: [0, 0.5], style: '--pc-lut: url(looks/swap.cube)' },
      { id: 'ramp', src: 'ramp.mov', at: 0.5, time: [0, 0.5], style: '--pc-lut: url(looks/push.cube)' },
    ] }] }));
    const done = await render([dir], { out: join(dir, 'out.mp4'), workers: 1, silent: true, onProgress() {} });
    const seek = join(dir, '.promptcut/cache/seek');
    /* each clip plays its file's first half second: its copy is of that part (and a second after it) */
    const copyOf = (/** @type {string} */ file, /** @type {string} */ lut) => join(seek, `${gradeKey(dir, file, [join(dir, 'looks', lut)], false, gradeRange([0, 0.5]))}.mp4`);
    assert.ok(existsSync(copyOf(flat, 'swap.cube')) && existsSync(copyOf(ramp, 'push.cube')), 'each graded clip has its graded copy');
    assert.deepEqual(readdirSync(seek).filter((f) => f.endsWith('.mp4')).length, 2, `and no other: ProRes graded needs no copy as it is: ${readdirSync(seek).join(', ')}`);
    const tags = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=pix_fmt,color_space,color_transfer,color_primaries', '-of', 'csv=p=0', copyOf(ramp, 'push.cube')]).toString().trim();
    assert.equal(tags, 'yuv420p,bt709,iec61966-2-1,bt709', '8-bit, BT.709, with sRGB\'s transfer');
    /* the colour, as the LUT says: red and blue swapped */
    const [r, g, b] = rgbAt(done.out, 0.25, w, h)(w / 2, h / 2);
    assert.ok(Math.abs(r - 0xc0) < 12 && Math.abs(g - 0x60) < 12 && Math.abs(b - 0x20) < 12, `the graded colour: ${r},${g},${b}`);
    /* and as look shows it */
    const seen = rgbAt((await look([dir, '0.25'])).files[0], 0, w, h)(w / 2, h / 2);
    assert.ok(Math.abs(seen[0] - 0xc0) < 12 && Math.abs(seen[1] - 0x60) < 12 && Math.abs(seen[2] - 0x20) < 12, `look's colour: ${seen}`);
    /* the gradient: as fine as graded at 10 bits (ffmpeg, in 16-bit RGB, cut to 8 once), far finer than graded after
       the 8-bit copy a browser plays today */
    const lut = (/** @type {string} */ f) => `scale=in_color_matrix=bt709,format=gbrp16le,lut3d=file=${relative(dirname(f), join(dir, 'looks', 'push.cube')).split(sep).join('/')}:interp=tetrahedral,`;
    const ideal = gradientOf(rgbAt(ramp, 0, w, h, lut(ramp)), w, h);
    const plain = /** @type {string} */ ((await seekableCopies([ramp], dir, { plays: async () => false, slow: false })).get(ramp));
    const eightBitFirst = gradientOf(rgbAt(plain, 0, w, h, lut(plain)), w, h);
    const copy = gradientOf(rgbAt(copyOf(ramp, 'push.cube'), 0, w, h), w, h);
    const drawn = gradientOf(rgbAt(done.out, 0.75, w, h), w, h);
    const said = JSON.stringify({ ideal, eightBitFirst, copy, drawn });
    assert.ok(eightBitFirst.step >= 6 && eightBitFirst.bands >= 0.3, `graded after 8 bits, the gradient breaks into bands: ${said}`);
    assert.ok(ideal.step <= 2.5 && ideal.bands <= 0.05, `graded at 10 bits, it does not: ${said}`);
    for (const got of [copy, drawn]) assert.ok(got.step <= ideal.step + 3 && got.bands <= 0.1, `nor through the graded copy: ${said}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a clip playing a part of a long file gets a graded copy of that part only, and plays it at the right seconds, drawn or read straight', { ...ffmpeg, timeout: 240_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-seekable-range-'));
  try {
    const w = 320, h = 180;
    /* red for its first six seconds, blue for the four after */
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=red:size=${w}x${h}:rate=30:d=6`, '-f', 'lavfi', '-i', `color=c=blue:size=${w}x${h}:rate=30:d=4`,
      '-filter_complex', '[0][1]concat=n=2:v=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '30', join(dir, 'long.mp4')]);
    cube(join(dir, 'swap.cube'), 17, (r, g, b) => [b, g, r]);
    /* 5.5 to 6.5 s of it: red then blue, swapped by the grade to blue then red */
    writeFileSync(join(dir, 'film.html'), filmHtml({ stage: { w, h }, tracks: [{ clips: [{ id: 'part', src: 'long.mp4', at: 0, time: [5.5, 6.5], style: '--pc-lut: url(swap.cube)' }] }] }));
    for (const straight of [true, false]) {
      const done = await render([dir], { out: join(dir, `out-${straight}.mp4`), workers: 1, silent: true, straight, onProgress() {} });
      const at = (/** @type {number} */ t) => rgbAt(done.out, t, w, h)(w / 2, h / 2);
      const [early, late] = [at(0.2), at(0.8)];
      assert.ok(early[2] > 200 && early[0] < 60, `${straight ? 'read straight' : 'drawn'}: at 5.7 s of the file, red graded blue: ${early}`);
      assert.ok(late[0] > 200 && late[2] < 60, `${straight ? 'read straight' : 'drawn'}: at 6.3 s of the file, blue graded red: ${late}`);
    }
    const key = /** @type {string} */ (gradeKey(dir, join(dir, 'long.mp4'), [join(dir, 'swap.cube')], false, gradeRange([5.5, 6.5])));
    const copy = join(dir, '.promptcut/cache/seek', `${key}.mp4`);
    const length = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', copy]).toString());
    assert.ok(Math.abs(length - 4) < 0.1, `a copy of 4.5 to 7.5 s rounded out to whole seconds (4 to 8), not of all ten: ${length}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the frames a render shows of a file: the one a seek to each moment lands in, one a seek a moment on lands in, and the file\'s first and last', () => {
  const times = Array.from({ length: 40 }, (_, i) => Math.round(i * 1e6 / 30) / 1e6);
  /* 0.1 s is frame 3's very start: frame 3 alone (a page seeks a millisecond into it). 0.1315 is a hair before frame 4
     (0.133333): a seek a few ms on lands in 4, so both */
  const { runs, count } = shownRuns(times, [0.1, 0.1315, 1.0]);
  assert.deepEqual(runs, [[0, 0], [times[3], times[4]], [times[30], times[30]], [times[39], times[39]]]);
  assert.equal(count, 5);
  assert.deepEqual(shownRuns([], [1]), { runs: [], count: 0 });
});

test('a clip sped up gets a graded copy of only the frames the film shows, at their times: the render is the one a whole copy gives, frame for frame', { ...ffmpeg, timeout: 240_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-seekable-shown-'));
  try {
    const w = 320, h = 180;
    /* 12 s of a picture that changes every frame, key frames 2 s apart */
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=size=${w}x${h}:rate=30`, '-t', '12', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '60', '-pix_fmt', 'yuv420p', join(dir, 'fast.mp4')]);
    cube(join(dir, 'swap.cube'), 17, (r, g, b) => [b, g, r]);
    writeFileSync(join(dir, 'film.html'), filmHtml({ stage: { w, h }, tracks: [{ clips: [{ id: 'fast', src: 'fast.mp4', at: 0, speed: 4, style: '--pc-lut: url(swap.cube)' }] }] }));
    const file = join(dir, 'fast.mp4'), luts = [join(dir, 'swap.cube')];
    const seek = join(dir, '.promptcut/cache/seek');
    const shown = await render([dir], { out: join(dir, 'shown.mp4'), workers: 1, silent: true, onProgress() {} });
    const copies = readdirSync(seek).filter((f) => f.endsWith('.mp4'));
    assert.equal(copies.length, 1, `one graded copy: ${copies.join(', ')}`);
    assert.match(copies[0], new RegExp(`^${gradeKey(dir, file, luts, false, null)}-p[0-9a-f]{8}\\.mp4$`), 'named as a copy of some frames of the whole grade');
    const held = times(join(seek, copies[0]));
    assert.ok(held.length > 90 && held.length < 130, `the 91 frames shown, a few on either side of a moment, and the file's first and last: ${held.length} of 360`);
    const all = times(file);
    for (const t of held) assert.ok(all.some((s) => Math.abs(s - t) < 1e-3), `each at its time in the file: ${t}`);
    /* the same film from a whole graded copy (made first, it is the one a render takes) */
    rmSync(seek, { recursive: true, force: true });
    await gradedCopies([{ file, luts, range: null }], dir);
    const whole = await render([dir], { out: join(dir, 'whole.mp4'), workers: 1, silent: true, onProgress() {} });
    assert.deepEqual(readdirSync(seek).filter((f) => f.endsWith('.mp4')), [`${gradeKey(dir, file, luts, false, null)}.mp4`], 'the whole copy, and no other');
    const psnr = execFileSync('ffmpeg', ['-hide_banner', '-i', shown.out, '-i', whole.out, '-lavfi', '[0:v][1:v]psnr=stats_file=-', '-f', 'null', '-'], { encoding: 'utf8', maxBuffer: 1 << 24 })
      .split('\n').filter((l) => l.startsWith('n:')).map((l) => Number(/psnr_avg:([\d.]+|inf)/.exec(l)?.[1].replace('inf', '99')));
    assert.equal(psnr.length, 90);
    /* a frame a moment off is another picture of testsrc2: far under 30 dB */
    assert.ok(Math.min(...psnr) > 35, `every frame the same picture: worst ${Math.min(...psnr)} dB`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a copy of some frames is one for all the grades of one key (the same LUT under two names), and whole when one of them does not say its moments or the file does not start at 0', { ...ffmpeg, timeout: 240_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-seekable-shown-key-'));
  try {
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=30', '-t', '12', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '60', '-pix_fmt', 'yuv420p', join(dir, 'a.mp4')]);
    mkdirSync(join(dir, '.promptcut'));
    const file = join(dir, 'a.mp4');
    const one = cube(join(dir, 'one.cube'), 9, (r, g, b) => [b, g, r]), two = cube(join(dir, 'two.cube'), 9, (r, g, b) => [b, g, r]);
    const key = /** @type {string} */ (gradeKey(dir, file, [one], false, null));
    assert.equal(gradeKey(dir, file, [two], false, null), key, 'one key: the same contents');
    const seek = join(dir, '.promptcut/cache/seek');
    const made = () => readdirSync(seek).filter((f) => f.endsWith('.mp4'));
    /* each grade's moments in the one copy */
    const copies = await gradedCopies([{ file, luts: [one], range: null, times: [1] }, { file, luts: [two], range: null, times: [8] }], dir);
    assert.equal(copies.size, 1);
    assert.match(basename(/** @type {string} */ (copies.get(key))), new RegExp(`^${key}-p[0-9a-f]{8}\\.mp4$`));
    const held = times(/** @type {string} */ (copies.get(key)));
    assert.ok(held.some((t) => Math.abs(t - 1) < 0.02) && held.some((t) => Math.abs(t - 8) < 0.02), `the frames of both: ${held.join(', ')}`);
    rmSync(seek, { recursive: true, force: true });
    /* one of them does not say its moments: the whole copy */
    await gradedCopies([{ file, luts: [one], range: null, times: [1] }, { file, luts: [two], range: null }], dir);
    assert.deepEqual(made(), [`${key}.mp4`]);
    rmSync(seek, { recursive: true, force: true });
    /* a file whose picture starts 2 s in: the whole copy */
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', file, '-c', 'copy', '-output_ts_offset', '2', join(dir, 'late.mp4')]);
    const late = join(dir, 'late.mp4');
    assert.ok(times(late)[0] > 1.9, `starts late: ${times(late)[0]}`);
    await gradedCopies([{ file: late, luts: [one], range: null, times: [3] }], dir);
    assert.deepEqual(made(), [`${gradeKey(dir, late, [one], false, null)}.mp4`]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('look draws a grade the preview draws itself (one small .cube on 8-bit video) in the page: no graded copy to wait for, its colour as the LUT says', { ...ffmpeg, timeout: 120_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-seekable-look-live-'));
  try {
    const w = 320, h = 180;
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=0x2060c0:size=${w}x${h}:rate=30:d=2`, '-c:v', 'libx264', '-g', '60', '-pix_fmt', 'yuv420p', join(dir, 'flat.mp4')]);
    cube(join(dir, 'swap.cube'), 17, (r, g, b) => [b, g, r]);
    writeFileSync(join(dir, 'film.html'), filmHtml({ stage: { w, h }, tracks: [{ clips: [{ id: 'flat', src: 'flat.mp4', at: 0, time: [0, 2], style: '--pc-lut: url(swap.cube)' }] }] }));
    const seen = rgbAt((await look([dir, '1'])).files[0], 0, w, h)(w / 2, h / 2);
    assert.ok(Math.abs(seen[0] - 0xc0) < 12 && Math.abs(seen[1] - 0x60) < 12 && Math.abs(seen[2] - 0x20) < 12, `look's colour: ${seen}`);
    const seek = join(dir, '.promptcut/cache/seek');
    assert.deepEqual(existsSync(seek) ? readdirSync(seek).filter((f) => f.endsWith('.mp4')) : [], [], 'no copy made');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('two processes asking for the same graded copy at once: one makes it, the other waits for it, and both play it', { ...ffmpeg, timeout: 120_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-seekable-graded-two-'));
  try {
    const file = join(dir, 'clip.mp4');
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30', '-t', '6', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', file]);
    const lut = cube(join(dir, 'swap.cube'), 17, (r, g, b) => [b, g, r]);
    const code = `const { gradedCopies } = await import(${JSON.stringify(new URL('../../packages/promptcut/src/seekable.mjs', import.meta.url).href)});
const copies = await gradedCopies([{ file: ${JSON.stringify(file)}, luts: [${JSON.stringify(lut)}], range: null }], ${JSON.stringify(dir)});
console.log([...copies.values()][0] ?? '');`;
    const run = () => new Promise((done, fail) => execFile(process.execPath, ['--input-type=module', '-e', code], (e, out) => (e ? fail(e) : done(String(out).trim()))));
    const [a, b] = await Promise.all([run(), run()]);
    assert.ok(a);
    assert.equal(a, b);
    assert.equal(times(a).length, 180, 'whole');
    const seek = join(dir, '.promptcut', 'cache', 'seek');
    assert.deepEqual(kept(seek).filter((f) => !f.startsWith('lut-')), [basename(a)], 'no part, and no note of its making, left');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('clean and bright preserve portrait VFR timing, keep separate looks and reject HDR', ffmpeg, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-seekable-camera-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'vertical.mp4');
  // Deliberately not whole Metal workgroups on either axis.
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x808080:size=98x174:rate=30:duration=2',
    '-vf', "select='not(eq(mod(n,8),2))'", '-fps_mode', 'vfr', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file]);
  const grades = /** @type {const} */ (['clean', 'bright']);
  const progress = /** @type {number[][]} */ ([]);
  const processed = /** @type {number[]} */ ([]);
  const copies = await gradedCopies(grades.map(camera => ({ file, luts: [], camera })), dir,
    { progress: (done, total) => progress.push([done, total]), cameraProgress: n => processed.push(n) });
  assert.equal(processed.at(-1), times(file).length * 2);
  assert.ok(processed.every((n, i) => n > (processed[i - 1] ?? 0)));
  assert.deepEqual(progress, [[0, 2], [1, 2], [2, 2]]);
  const levels = grades.map(camera => {
    const key = gradeKey(dir, file, [], false, null, camera);
    assert.ok(key);
    const copy = copies.get(key);
    assert.ok(copy);
    assert.deepEqual(times(copy), times(file));
    return rgbAt(copy, 0.5, 98, 174)(49, 87)[0];
  });
  assert.ok(Math.abs(levels[0] - 128) < 4);
  assert.ok(levels[1] - levels[0] >= 12 && levels[1] - levels[0] < 19);
  const hdr = join(dir, 'hdr.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-c', 'copy', '-bsf:v', 'h264_metadata=transfer_characteristics=16:colour_primaries=9:matrix_coefficients=9', hdr]);
  let rejected = false;
  const skipped = await gradedCopies([{ file: hdr, luts: [], camera: 'clean' }], dir, { failed: () => { rejected = true; } });
  assert.ok(rejected && skipped.size === 0);
});

test('a list naming a color transform file is evaluated whole into one LUT: the copy is graded by it, and changing a file makes another', { ...ffmpeg, timeout: 120_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-seekable-ctf-'));
  try {
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x808080:size=320x180:rate=30', '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', join(dir, 'grey.mp4')]);
    const ctf = (/** @type {number} */ slope) => `<?xml version="1.0" encoding="UTF-8"?>
<ProcessList version="2.5" id="t">
  <ASC_CDL inBitDepth="32f" outBitDepth="32f" style="Fwd"><SOPNode><Slope>${slope} 1 0.5</Slope><Offset>0 0 0</Offset><Power>1 1 1</Power></SOPNode></ASC_CDL>
</ProcessList>
`;
    writeFileSync(join(dir, 'warm.ctf'), ctf(1.25));
    const file = join(dir, 'grey.mp4'), luts = [join(dir, 'warm.ctf')];
    const key = /** @type {string} */ (gradeKey(dir, file, luts));
    const copy = (await gradedCopies([{ file, luts }], dir)).get(key);
    assert.ok(copy, 'made');
    const [r, g, b] = rgbAt(/** @type {string} */ (copy), 0.5, 320, 180)(160, 90);
    /* 128 (mid grey) by the CDL's slopes: red up a quarter, blue halved */
    assert.ok(Math.abs(r - 160) < 6 && Math.abs(g - 128) < 6 && Math.abs(b - 64) < 6, `graded by the file: ${r},${g},${b}`);
    assert.ok(readdirSync(join(dir, '.promptcut/cache/seek')).some((f) => /^grade-[0-9a-f]{16}\.cube$/.test(f)), 'the list baked into one LUT');
    const other = join(dir, 'other.ctf');
    const tables = () => readdirSync(join(dir, '.promptcut/cache/seek')).filter(f => /^grade-.*\.cube$/.test(f));
    writeFileSync(other, ctf(1.25).replace('id="t"', 'id="another-take"'));
    const next = await gradedCopies([{ file, luts: [other] }], dir, { delivery: true });
    assert.equal(tables().length, 1, 'identical operations share a table, even with different CTF ids');
    assert.equal(next.size, 1);
    assert.ok(!next.has(key), 'the High intermediate is separate from preview');
    writeFileSync(join(dir, 'warm.ctf'), ctf(1));
    await gradedCopies([{ file, luts }], dir);
    assert.equal(tables().length, 2, 'a changed slope needs its own table');
    assert.notEqual(gradeKey(dir, file, luts), key, 'a file changed in place makes another copy');
    writeFileSync(join(dir, 'bad.ctf'), '<ProcessList><Nonsense/></ProcessList>');
    const failed = [];
    await gradedCopies([{ file, luts: [join(dir, 'bad.ctf')] }], dir, { failed: (grade) => failed.push(grade.file) });
    assert.deepEqual(failed, [file], 'one that can\'t be evaluated is said');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a graded copy is named by its LUTs\' contents: a LUT changed in place makes another; one ffmpeg can\'t read is said, and its clip drawn as it is', { ...ffmpeg, timeout: 120_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-seekable-graded-key-'));
  try {
    const file = join(dir, 'a.mp4');
    clip(file, 5);
    const lut = cube(join(dir, 'a.cube'), 2, (r, g, b) => [b, g, r]);
    const before = gradeKey(dir, file, [lut]);
    assert.match(String(before), /^[0-9a-f]{12}$/);
    assert.notEqual(gradeKey(dir, file, [lut], true), before, 'a master export\'s is another');
    assert.notEqual(gradeKey(dir, file, [lut, lut]), before, 'twice is another grade');
    const copies = await gradedCopies([{ file, luts: [lut] }], dir);
    assert.equal(copies.get(/** @type {string} */ (before)), join(dir, '.promptcut/cache/seek', `${before}.mp4`));
    assert.deepEqual(times(/** @type {string} */ (copies.get(/** @type {string} */ (before)))), times(file), 'the same frames at the same times');
    /* a master export's, on the processor near lossless (as a copy on a computer without the chip's encoder) */
    const fine = await gradedCopies([{ file, luts: [lut] }], dir, { fine: true });
    assert.deepEqual(times(/** @type {string} */ (fine.get(/** @type {string} */ (gradeKey(dir, file, [lut], true))))), times(file));
    cube(lut, 2, (r, g, b) => [g, b, r]);
    assert.notEqual(gradeKey(dir, file, [lut]), before);
    assert.equal(gradeKey(dir, file, [join(dir, 'gone.cube')]), null);
    writeFileSync(join(dir, 'bad.cube'), 'not a LUT\n');
    const failed = [];
    const none = await gradedCopies([{ file, luts: [join(dir, 'bad.cube')] }], dir, { failed: (grade) => failed.push(grade.file) });
    assert.equal(none.size, 0);
    assert.deepEqual(failed, [file]);
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x2060c0:size=320x180:rate=30', '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', join(dir, 'flat.mp4')]);
    writeFileSync(join(dir, 'film.html'), filmHtml({ stage: { w: 320, h: 180 }, tracks: [{ clips: [{ id: 'v', src: 'flat.mp4', at: 0, time: [0, 1], style: '--pc-lut: url(bad.cube)' }] }] }));
    const done = await render([dir, '0-0.5'], { out: join(dir, 'out.mp4'), workers: 1, silent: true, onProgress() {} });
    assert.ok(done.lines.some((line) => line.startsWith('✗ copy: ') && line.includes('flat.mp4')), done.lines.join('\n'));
    const [r, g, b] = rgbAt(done.out, 0.2, 320, 180)(160, 90);
    assert.ok(Math.abs(r - 0x20) < 16 && Math.abs(g - 0x60) < 16 && Math.abs(b - 0xc0) < 16, `drawn as it is: ${r},${g},${b}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * A project in `dir` for a look that grades a person and the background apart: `src` (grey, at 30.3 frames a second,
 * `size` as stored; `turn`: shown turned a quarter, as a phone's), the person's matte (`w`×`h`, two pictures a second:
 * on the left for two seconds, then on the right) where Auto Cut keeps it, and the look naming it: no change for the
 * person, the background turned blue before the LUT. Its LUT's path; `line(matte)`: the look naming another matte.
 */
function mixProject(dir, { src = 'grey.mp4', size = '320x180', turn = false, w = 64, h = 36 } = {}) {
  const file = join(dir, src), coded = join(dir, `coded-${src}`);
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=0x808080:size=${size}:rate=30.3:d=5`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '30', turn ? coded : file]);
  if (turn) execFileSync('ffmpeg', ['-v', 'error', '-y', '-display_rotation', '90', '-i', coded, '-c', 'copy', file]);
  const mattes = join(dir, '.promptcut/cache/matte'), name = `${'ab'.repeat(12)}.mp4`;
  mkdirSync(mattes, { recursive: true });
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=black:size=${w}x${h}:rate=2:d=5`,
    '-vf', `geq=lum='if(lt(T,2),if(lt(X,${w / 2}),255,0),if(lt(X,${w / 2}),0,255))'`, '-c:v', 'libx264', '-g', '1', '-pix_fmt', 'yuvj420p', join(mattes, name)]);
  mkdirSync(join(dir, 'looks/luts'), { recursive: true });
  const person = readFileSync(cube(join(dir, 'person.cube'), 2, (r, g, b) => [r, g, b]), 'utf8'), lut = join(dir, 'looks/luts', `look-${src}.cube`);
  const line = (matte = `../../.promptcut/cache/matte/${name}`) => {
    const { size: bytes, mtimeMs } = statSync(file);
    writeFileSync(lut, `# promptcut-mix matte="${matte}" source="${bytes}:${mtimeMs}" mixer="0 0 0 0 0 0 0 0 1"\n${person}`);
    return lut;
  };
  return { file, lut: line(), line, matte: join(mattes, name) };
}
const grey = (/** @type {number[]} */ c) => c[0] > 90 && c[2] > 90, blue = (/** @type {number[]} */ c) => c[2] > 90 && c[0] < 40;
/** The copy of `file` graded by `lut` (all of it, or `range`), made in `dir`. */
const mixCopy = async (dir, file, lut, range = null) => /** @type {string} */ ((await gradedCopies([{ file, luts: [lut], range }], dir)).get(/** @type {string} */ (gradeKey(dir, file, [lut], false, range))));

test('a look that grades a person and the background apart: the background changed before the one LUT where the matte says, at each second, in a copy of all of it or of a part, of a phone\'s turned video too', { ...ffmpeg, timeout: 240_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-seekable-mix-'));
  try {
    const { file, lut } = mixProject(dir);
    const copy = await mixCopy(dir, file, lut);
    assert.deepEqual(times(copy), times(file), 'the same frames at the same times');
    for (const [t, left, right] of /** @type {const} */ ([[1, grey, blue], [3, blue, grey]])) {
      const at = rgbAt(copy, t, 320, 180);
      assert.ok(left(at(40, 90)) && right(at(280, 90)), `at ${t} s: ${at(40, 90)} | ${at(280, 90)}`);
    }
    /* a part: the matte from that part's first second */
    const range = /** @type {{ from: number, to: number }} */ (gradeRange([2.6, 3.4]));
    const at = rgbAt(await mixCopy(dir, file, lut, range), 3 - range.from, 320, 180);
    assert.ok(blue(at(40, 90)) && grey(at(280, 90)), `at 3 s, in a copy from ${range.from} s: ${at(40, 90)} | ${at(280, 90)}`);
    /* stored 320×180, shown 180×320: the matte (made from what is shown) laid on it as it is shown */
    const turned = mixProject(dir, { src: 'turned.mp4', turn: true, w: 36, h: 64 });
    const up = rgbAt(await mixCopy(dir, turned.file, turned.lut), 1, 180, 320);
    assert.ok(grey(up(40, 160)) && blue(up(140, 160)), `turned: ${up(40, 160)} | ${up(140, 160)}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a preview draws a grade itself only for one plain .cube of 2 to 129 points on an 8-bit video; a mixed look, a bigger cube, a list or a transform plays its copy', { ...ffmpeg, timeout: 120_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-seekable-live-'));
  try {
    const { file, lut: mixed } = mixProject(dir);
    const plain = cube(join(dir, 'plain.cube'), 2, (r, g, b) => [b, g, r]);
    const big = join(dir, 'big.cube'), one = join(dir, 'one.cube'), ctf = join(dir, 'look.ctf');
    writeFileSync(big, 'LUT_3D_SIZE 130\n0 0 0\n');
    writeFileSync(one, 'LUT_3D_SIZE 1\n0 0 0\n');
    writeFileSync(ctf, '<?xml version="1.0" encoding="UTF-8"?><ProcessList id="x" compCLFversion="3"><Matrix inBitDepth="32f" outBitDepth="32f"><Array dim="3 3">1 0 0 0 1 0 0 0 1</Array></Matrix></ProcessList>');
    assert.equal(await gradeSoon(file, [plain], dir), null, 'drawn live: no copy');
    assert.deepEqual(await gradeSoon(file, [mixed], dir), { making: true, live: false }, 'a mixed look: its copy, never its LUT alone in the page');
    for (const [name, luts] of /** @type {const} */ ([['130 points', [big]], ['1 point', [one]], ['a list', [plain, plain]], ['a transform', [ctf]]])) {
      assert.deepEqual(await gradeSoon(file, [...luts], dir), { making: true, live: true }, name);
    }
    /* what was begun, let finish (made or failed) before the folder goes */
    const end = Date.now() + 60_000;
    for (const luts of [[mixed], [big], [one], [plain, plain], [ctf]]) {
      while (Date.now() < end && (await gradeSoon(file, luts, dir))?.making) await new Promise((r) => setTimeout(r, 250));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a preview\'s graded copy is made while it is asked for, and stopped once no one has asked for it for a few seconds, leaving nothing', { ...ffmpeg, timeout: 240_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-seekable-asked-'));
  try {
    const file = join(dir, 'long.mp4');
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:d=40', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', file]);
    const lut = cube(join(dir, 'a.cube'), 2, (r, g, b) => [b, g, r]), other = cube(join(dir, 'b.cube'), 2, (r, g, b) => [g, r, b]);
    const made = (luts) => existsSync(join(dir, '.promptcut/cache/seek', `${gradeKey(dir, file, luts, false, null)}.mp4`));
    const seek = join(dir, '.promptcut/cache/seek');
    /* `fx`: a copy wanted (as for a clip with effects); without it, one .cube on an 8-bit video is drawn live: none */
    assert.equal(await gradeSoon(file, [lut], dir), null, 'drawn live: no copy');
    /* asked for once, then never again (another look picked, the page closed): stopped, nothing half made left */
    assert.deepEqual(await gradeSoon(file, [other], dir, null, true), { making: true, live: true });
    await new Promise((r) => setTimeout(r, 6000));
    assert.ok(!made([other]), 'not made');
    assert.deepEqual(existsSync(seek) ? readdirSync(seek).filter((n) => n.includes('.part')) : [], [], 'nothing half made left');
    /* asked for every second as a page does while its clip waits: made */
    const end = Date.now() + 180_000;
    let said = await gradeSoon(file, [lut], dir, null, true);
    assert.deepEqual(said, { making: true, live: true });
    while (said && 'making' in said && Date.now() < end) { await new Promise((r) => setTimeout(r, 1000)); said = await gradeSoon(file, [lut], dir, null, true); }
    assert.ok(made([lut]) && said && 'key' in said, 'made for the page that kept asking');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a look\'s matte is only one of its project\'s, of the footage as it is: elsewhere, not an MP4, gone, or of footage replaced since, the copy is graded by the LUT alone, and made again when it changes', { ...ffmpeg, timeout: 240_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-seekable-mix-only-'));
  try {
    mkdirSync(join(dir, 'project'));
    const { file, lut, line, matte } = mixProject(join(dir, 'project'));
    const seek = join(dir, 'project/.promptcut/cache/seek');
    /** whether the copy of `file` by the look's LUT, as it is now, is graded by the LUT alone */
    const single = async () => { const at = rgbAt(await mixCopy(join(dir, 'project'), file, lut), 1, 320, 180); return grey(at(40, 90)) && grey(at(280, 90)); };
    const mixed = gradeKey(join(dir, 'project'), file, [lut]);
    /* outside the project, inside it but not where its mattes are, or not an MP4: never read into the cache */
    writeFileSync(join(dir, 'outside.mp4'), readFileSync(matte));
    writeFileSync(join(dir, 'project/inside.mp4'), readFileSync(matte));
    writeFileSync(join(dir, 'project/.promptcut/cache/matte', `${'cd'.repeat(12)}.mp4`), 'not a video\n');
    for (const path of ['../../../outside.mp4', '../../inside.mp4', `../../.promptcut/cache/matte/${'cd'.repeat(12)}.mp4`, join(dir, 'outside.mp4')]) {
      line(path);
      assert.ok(await single(), path);
    }
    assert.deepEqual(readdirSync(seek).filter((f) => f.startsWith('matte-')), []);
    /* the matte gone, then back (the LUT untouched): a copy of each */
    line();
    /* a project inside this one: the outer project's matte is never the inner one's */
    mkdirSync(join(dir, 'project/inner/.promptcut'), { recursive: true });
    const inner = join(dir, 'project/inner/look.cube');
    writeFileSync(inner, readFileSync(lut, 'utf8').replace('../../.promptcut', '../.promptcut'));
    const at = rgbAt(await mixCopy(join(dir, 'project/inner'), file, inner), 1, 320, 180);
    assert.ok(grey(at(40, 90)) && grey(at(280, 90)), 'an outer project\'s matte');
    assert.equal(gradeKey(join(dir, 'project'), file, [lut]), mixed);
    assert.equal(await single(), false);
    const body = readFileSync(matte);
    rmSync(matte);
    assert.notEqual(gradeKey(join(dir, 'project'), file, [lut]), mixed);
    assert.ok(await single(), 'the matte gone');
    writeFileSync(matte, body);
    assert.equal(await single(), false, 'the matte back');
    /* the footage replaced at the same path: the matte is of the old */
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x808080:size=320x180:rate=30:d=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file]);
    assert.ok(await single(), 'other footage');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a video clip without --pc-lut gets the same copy as ever, named as ever, and no graded one', ffmpeg, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-seekable-ungraded-'));
  try {
    const file = join(dir, 'slow.mp4');
    clip(file, 120);
    writeFileSync(join(dir, 'film.html'), filmHtml({ stage: { w: 320, h: 180 }, tracks: [{ clips: [{ id: 'v', src: 'slow.mp4', at: 0, time: [0, 3], style: 'opacity: 0.9' }] }] }));
    await render([dir], { out: join(dir, 'out.mp4'), workers: 1, silent: true, onProgress() {} });
    const stat = statSync(file);
    const named = `${hash(Buffer.from(`4\0${file}\0${stat.size}\0${stat.mtimeMs}`))}.mp4`;
    assert.deepEqual(kept(join(dir, '.promptcut/cache/seek')).filter((f) => !f.includes('.part')), [named]);
    assert.equal(madeCopy(file, dir), join(dir, '.promptcut/cache/seek', named));
    /* the render said the copy it played is used, and of what; then it swept the folder, where nothing was old */
    assert.deepEqual(JSON.parse(readFileSync(join(dir, '.promptcut/cache/seek', `${named}.used`), 'utf8')), { v: 4, file, size: stat.size, mtimeMs: stat.mtimeMs });
    assert.equal(existsSync(join(dir, '.promptcut/cache/seek/.swept')), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const DAY = 864e5;

test('a copy says what it is a copy of; the one of a file changed since is swept a day on, the one in use a month after its last use', ffmpeg, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-seekable-swept-'));
  try {
    const file = join(dir, 'slow.mp4');
    clip(file, 120);
    const was = statSync(file);
    const first = /** @type {string} */ ((await seekableCopies([file], dir)).get(file));
    assert.deepEqual(JSON.parse(readFileSync(`${first}.used`, 'utf8')), { v: 4, file, size: was.size, mtimeMs: was.mtimeMs });
    const known = signature(first);
    assert.equal(madeCopy(file, dir), first);
    assert.equal(signature(first), known, 'said to be used, the copy is as a resumed render knows it');

    /* the file is made again: its copy is another, and the one before can't be used again */
    clip(file, 90);
    assert.notEqual(statSync(file).mtimeMs, was.mtimeMs);
    const second = /** @type {string} */ ((await seekableCopies([file], dir)).get(file));
    assert.notEqual(second, first);
    const bytes = statSync(first).size;
    /* that day both stay: a render that began with the first may still play it */
    assert.deepEqual(await sweepSeek(dir, { force: true }), { files: 0, bytes: 0 });
    assert.deepEqual(await sweepSeek(dir, { force: true, now: Date.now() + 2 * DAY }), { files: 1, bytes });
    assert.deepEqual(kept(join(dir, '.promptcut/cache/seek')), [second.split(/[\\/]/).pop()]);
    assert.equal(existsSync(`${first}.used`), false);
    assert.equal(madeCopy(file, dir), second);

    /* its file gone (a disk not plugged in, for all a sweep knows), it is kept for its month, no longer */
    rmSync(file);
    assert.deepEqual(await sweepSeek(dir, { force: true, now: Date.now() + 20 * DAY }), { files: 0, bytes: 0 });
    assert.equal((await sweepSeek(dir, { force: true, now: Date.now() + 32 * DAY })).files, 1);
    assert.deepEqual(kept(join(dir, '.promptcut/cache/seek')), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a graded copy says its file and its LUTs: the one of a LUT changed in place is swept a day on, and the LUTs a grade read once no grade read them for a month', { ...ffmpeg, timeout: 120_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-seekable-graded-swept-'));
  try {
    const file = join(dir, 'a.mp4');
    clip(file, 5);
    const lut = cube(join(dir, 'a.cube'), 2, (r, g, b) => [b, g, r]);
    const seek = join(dir, '.promptcut/cache/seek');
    const before = /** @type {string} */ (gradeKey(dir, file, [lut]));
    const first = /** @type {string} */ ((await gradedCopies([{ file, luts: [lut] }], dir)).get(before));
    const source = statSync(file), look = statSync(lut);
    assert.deepEqual(JSON.parse(readFileSync(`${first}.used`, 'utf8')),
      { v: 4, file, size: source.size, mtimeMs: source.mtimeMs, grade: 3, luts: [{ file: lut, size: look.size, mtimeMs: look.mtimeMs }] });
    /* the preview asks for it by its key alone: used, and what it is a copy of stays written */
    assert.equal(gradedCopy(dir, before), first);
    assert.equal(JSON.parse(readFileSync(`${first}.used`, 'utf8')).file, file);

    /* the LUT changed in place: another copy, and the one before can't be used again */
    cube(lut, 3, (r, g, b) => [g, b, r]);
    const after = /** @type {string} */ (gradeKey(dir, file, [lut]));
    const second = /** @type {string} */ ((await gradedCopies([{ file, luts: [lut] }], dir)).get(after));
    assert.notEqual(second, first);
    assert.equal(kept(seek).filter((f) => /^lut-[0-9a-f]{16}\.cube$/.test(f)).length, 2, 'each LUT as the grade read it');
    assert.equal((await sweepSeek(dir, { force: true })).files, 0);
    assert.equal((await sweepSeek(dir, { force: true, now: Date.now() + 2 * DAY })).files, 1);
    assert.equal(existsSync(first), false);
    assert.equal(gradedCopy(dir, after), second);
    assert.equal(kept(seek).length, 3, 'the copy in use, and the LUTs');
    /* a month after anything here was last used, all of it goes */
    assert.equal((await sweepSeek(dir, { force: true, now: Date.now() + 32 * DAY })).files, 3);
    assert.deepEqual(kept(seek), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a project copied elsewhere (its cache with it, its files\' times kept) plays the copies it made: nothing graded again', { ...ffmpeg, timeout: 120_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-seekable-moved-'));
  try {
    mkdirSync(join(dir, 'here'));
    const { file, lut } = mixProject(join(dir, 'here'));
    const plain = cube(join(dir, 'here', 'plain.cube'), 2, (r, g, b) => [b, g, r]);
    /* two grades the page does not draw itself: a list, and a mixed look */
    const made = await gradedCopies([{ file, luts: [plain, plain] }, { file, luts: [lut] }], join(dir, 'here'));
    assert.equal(made.size, 2, 'a list and a mixed look');
    /* copied as Finder copies (times to the sub-millisecond) */
    execFileSync('cp', ['-pR', join(dir, 'here'), join(dir, 'there')]);
    const there = (/** @type {string} */ path) => join(dir, 'there', relative(join(dir, 'here'), path));
    for (const luts of [[plain, plain], [lut]]) {
      const key = gradeKey(join(dir, 'here'), file, luts);
      assert.equal(gradeKey(join(dir, 'there'), there(file), luts.map(there)), key, 'the same name there');
      assert.deepEqual(await gradeSoon(there(file), luts.map(there), join(dir, 'there')), { key, from: 0 }, 'its copy there, at once');
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

for (const scale of [90000, 1000000]) test(`a graded trim preserves sub-millisecond frame boundaries on a ${scale} Hz clock`, ffmpeg, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-grade-clock-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'take.mp4');
  // Offset the first frame of the trim by a fraction of a millisecond.
  // Rounding this edit to a millisecond can advance a frame at a cut.
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=30:d=4',
    '-vf', `settb=1/${scale},setpts=PTS+mod(N\\,7)*11`, '-fps_mode', 'passthrough', '-enc_time_base', `1:${scale}`,
    '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-video_track_timescale', String(scale), file]);
  const luts = [cube(join(dir, 'look.cube'), 2, (r, g, b) => [r, g, b])];
  const range = { from: 1, to: 3 };
  const wanted = times(file).filter(n => n >= range.from && n < range.to).map(n => n - range.from);
  assert.ok(wanted[0] > 0 && wanted[0] < 0.0005);
  for (const options of [{ fine: true }, { delivery: true }]) {
    const copies = await gradedCopies([{ file, luts, range }], dir, options);
    assert.equal(copies.size, 1);
    const got = times([...copies.values()][0]);
    assert.equal(got.length, wanted.length);
    const error = Math.max(...wanted.map((n, i) => Math.abs(n - got[i])));
    assert.ok(error < 0.000002, JSON.stringify({ options, error }));
  }
});
