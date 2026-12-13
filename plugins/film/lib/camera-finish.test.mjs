import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cameraGrade, cameraTimeline } from './camera-finish.mjs';
import { clipSpan, filmHtml, lutsOf, readFilmFile, sourceAt } from './film-doc.mjs';
import { filmVideoParts, shownTimes } from './film-videos.mjs';
import { gradeFilter, gradeKey } from 'promptcut/kernel/seekable';

function project(t) {
  const root = mkdtempSync(join(tmpdir(), 'camera-finish-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('an export cleans only enabled main video clips, even when a cutaway reuses the same file and grade', t => {
  const root = project(t);
  const shot = { id: 'speaker', src: 'clip.mp4', time: [6.33, 9.32], at: 2, volume: 0.83, speed: 1.5,
    style: 'opacity: 0.98; --pc-lut: url("a grade.cube") url(b.ctf)' };
  const source = filmHtml({ tracks: [
    { clips: [{ src: 'saved/promptcut/effects-vignette/vignette.html', time: [0, 5], style: 'opacity: 0.52' }] },
    { clips: [{ ...shot, id: 'insert' }] },
    { clips: [shot, { id: 'plain', src: 'plain.mp4', at: 6, time: [0, 1] }, { id: 'mutedPicture', src: 'z.mp4', disabled: true }] },
    { clips: [{ src: 'sound.wav', volume: 0.4 }] },
  ] });
  writeFileSync(join(root, 'film.html'), source);
  const base = readFilmFile(source).doc.tracks;
  for (const mode of ['clean', 'bright']) {
    const result = cameraTimeline(root, source, { track: 2, mode });
    const { doc, problems } = readFilmFile(result.timeline);
    assert.deepEqual(problems, []);
    assert.equal(readFileSync(join(root, 'film.html'), 'utf8'), source);
    assert.deepEqual(doc.tracks[1], base[1]);
    assert.deepEqual(doc.tracks[3], base[3]);
    assert.equal(doc.tracks[0].clips[0].style, mode === 'bright' ? 'opacity: 0.3' : 'opacity: 0.52');
    const [main, plain, disabled] = doc.tracks[2].clips;
    assert.deepEqual({ ...main, style: shot.style }, shot);
    assert.deepEqual(cameraGrade(lutsOf(main).map(f => join(root, f)), result),
      { camera: mode, luts: [join(root, 'a grade.cube'), join(root, 'b.ctf')] });
    assert.deepEqual(cameraGrade(lutsOf(plain).map(f => join(root, f)), result), { camera: mode, luts: [] });
    assert.deepEqual(disabled, base[2].clips[2]);
  }
  assert.throws(() => cameraTimeline(root, source, { mode: 'bright', track: 3 }), /main video track/);
});

test('cleanup uses separate cache keys and reduces grain before the LUT, lifting luma only afterwards', t => {
  const root = project(t), file = join(root, 'source.mp4');
  writeFileSync(file, 'one');
  const key = (camera, fine = false) => gradeKey(root, file, [], fine, null, camera);
  assert.equal(new Set([key(), key(undefined, true), key('clean'), key('bright')]).size, 4);
  assert.equal(key('bright'), key('bright', true));
  assert.notEqual(gradeKey(root, file, [], false, null, undefined, true), key());
  assert.equal(gradeKey(root, file, [], false, null, 'bright', true), key('bright'));
  const old = key('bright');
  writeFileSync(file, 'different');
  assert.notEqual(key('bright'), old);
  const options = { fps: 30, w: 1280, h: 720, fullRange: true, luts: [{ name: 'a.cube', oneD: false }] };
  const filter = camera => gradeFilter({ ...options, camera }, 'yuv420p');
  assert.match(filter('bright'), /in_range=pc:out_range=tv.*atadenoise.*nlmeans.*lut3d.*lutyuv/);
  assert.doesNotMatch(filter('clean'), /lutyuv/);
  assert.doesNotMatch(filter(), /atadenoise|nlmeans|lutyuv/);
});

test('range export maps forward and reverse selections to source time, never the full B-roll take', t => {
  const root = project(t), src = 'rec.mp4';
  writeFileSync(join(root, src), '');
  const timeline = filmHtml({ tracks: [{ clips: [
    { id: 'a', src, time: [10, 130], at: 2, speed: 2 },
    { id: 'b', src, time: [30, 70], at: 62, reverse: true },
  ] }] });
  const ranges = filmVideoParts(root, 'film.html', { timeline, renderRanges: [[4, 6], [63, 64]] });
  assert.deepEqual(ranges.get(join(root, src)), [[14, 18], [67.9979, 68.9979]]);
  assert.deepEqual(filmVideoParts(root, 'film.html', { timeline }).get(join(root, src)), [[10, 130], [30, 70]]);
});

test('shownTimes matches per-frame enumeration at fractional rates, overlapping ranges and reversed speeds', async () => {
  for (const fps of [24, 30000/1001, 60]) for (const renderRanges of [[], [[8, 10], [1, 3], [2, 4], [10, 10.02]]]) {
    const duration = 10.013, near = 2 / fps;
    const clips = [{ src: 'a.mp4', time: [1, 5], at: 1.003, reverse: true, speed: 1.25 },
      { src: 'a.mp4', time: [0, 2.7], at: 7.8 }];
    const grade = { file: 'a.mp4', clips };
    await shownTimes([grade], { fps, duration, renderRanges });
    const expected = [];
    for (const c of clips) {
      const span = clipSpan(c, NaN);
      for (let f = 0; f <= Math.ceil(duration * fps); ++f) {
        const time = Math.min(f / fps, duration - 1e-4), local = time - c.at;
        if (renderRanges.length && !renderRanges.some(([a,b]) => time >= a-near && time <= b+near)) continue;
        if (local < -near || local > span.length + near) continue;
        expected.push(sourceAt(span, Math.min(Math.max(0, local), span.length), c, NaN));
      }
    }
    assert.deepEqual(grade.times, expected);
  }
});

test('cleanup refuses a color file that the normal grade scanner would silently skip', t => {
  const root = project(t);
  const source = filmHtml({ tracks: [{ clips: [
    { id: 'v', src: 'clip.mp4', style: 'color: red; --pc-lut: url(looks/missing.cube)' },
  ] }] });
  mkdirSync(join(root, 'looks'));
  symlinkSync(project(t), join(root, 'looks', 'missing.cube'), 'junction');
  assert.throws(() => cameraTimeline(root, source, { mode: 'clean', track: 0 }), /Reconnect/);
});
