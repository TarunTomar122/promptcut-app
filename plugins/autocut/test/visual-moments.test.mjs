import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { visualMoments } from '../visual-moments.mjs';

const tools = ['ffmpeg', 'ffprobe'].every(tool => spawnSync(tool, ['-version'], { stdio: 'ignore' }).status === 0);
const local = { skip: !tools && 'Requires ffmpeg and ffprobe' };

function ffmpeg(args) {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
}

/**
 * 59.5 s of mixed shots at 320×180:
 *   0–12 near-static "talking head" (noisy flat colour, a box)   12–15 a 3 s moving insert
 *   15–25 the first shot again                                    25–32.5 a pan right at 1/4 frame width a second
 *   32.5–33.5 a fade                                              33.5–40.5 a dark title card
 *   40.5–54.5 a screen demo: fixed sidebar and top bar, content changes at 44.5 and 49.5
 *   54.5–55 a 0.5 s red flash insert                              55–59.5 the first shot again
 */
function mixed(out, x264 = []) {
  const [W, H] = [320, 180];
  ffmpeg([
    '-f', 'lavfi', '-i', `color=c=0x5a4a3c:s=${W}x${H}:r=30:d=60`,
    '-f', 'lavfi', '-i', `mandelbrot=s=${W}x${H}:rate=30,trim=duration=3`,
    '-f', 'lavfi', '-i', `mandelbrot=s=${W * 3}x${H}:rate=30,trim=end_frame=1,loop=loop=-1:size=1,setpts=N/30/TB,crop=${W}:${H}:x='t*${W / 4}':y=0,trim=duration=8`,
    '-f', 'lavfi', '-i', `color=black:s=${W}x${H}:r=30:d=8`,
    '-f', 'lavfi', '-i', `color=white:s=${W}x${H}:r=30:d=14`,
    '-f', 'lavfi', '-i', `color=red:s=${W}x${H}:r=30:d=0.5`,
    '-filter_complex', [
      '[0]drawbox=x=iw*0.38:y=ih*0.2:w=iw*0.24:h=ih*0.6:color=0xc89a7a:t=fill,noise=alls=5:allf=t,split=3[a1][a2][a3]',
      '[a1]trim=0:12,setpts=PTS-STARTPTS[A1]', '[a2]trim=0:10,setpts=PTS-STARTPTS[A2]', '[a3]trim=0:4.5,setpts=PTS-STARTPTS[A3]',
      '[1]setpts=PTS-STARTPTS,format=yuv420p[B]', '[2]format=yuv420p,setpts=PTS-STARTPTS[P]',
      '[3]drawbox=x=iw*0.19:y=ih*0.42:w=iw*0.62:h=ih*0.13:color=white:t=fill,drawbox=x=iw*0.3:y=ih*0.6:w=iw*0.4:h=ih*0.04:color=0x999999:t=fill,format=yuv420p[T]',
      '[P][T]xfade=transition=fade:duration=1:offset=7.5[PT]',
      "[4]drawbox=x=0:y=0:w=iw*0.2:h=ih:color=0xdddddd:t=fill,drawbox=x=0:y=0:w=iw:h=ih*0.08:color=0x3366cc:t=fill," +
        "drawbox=x=iw*0.3:y=ih*0.2:w=iw*0.5:h=ih*0.05:color=0x222222:t=fill:enable='lt(t,4)'," +
        "drawbox=x=iw*0.3:y=ih*0.35:w=iw*0.6:h=ih*0.4:color=0x88aa44:t=fill:enable='between(t,4,9)'," +
        "drawbox=x=iw*0.25:y=ih*0.15:w=iw*0.3:h=ih*0.3:color=0xcc4444:t=fill:enable='gte(t,9)'," +
        "drawbox=x=iw*0.6:y=ih*0.55:w=iw*0.3:h=ih*0.3:color=0x4444cc:t=fill:enable='gte(t,9)',format=yuv420p[SC]",
      '[5]format=yuv420p[R]',
      '[A1][B][A2][PT][SC][R][A3]concat=n=7:v=1:a=0,format=yuv420p[v]',
    ].join(';'),
    '-map', '[v]', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28', ...x264, out]);
  return out;
}

async function folder(t) {
  const dir = await mkdtemp(join(tmpdir(), 'promptcut-visual-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const near = (value, target, within) => Math.abs(value - target) <= within;
const covering = (r, t) => r.samples.find(s => s.start <= t && t < s.end);

/** Every second belongs to exactly one sample: its own stretch or one listed as similar. */
function assertCovers(r, duration) {
  const total = r.samples.reduce((a, s) => a + s.end - s.start + (s.similar?.seconds ?? 0), 0);
  assert.ok(near(total, duration, 0.1 + 0.05 * r.stretches), `covered ${total} of ${duration}`);
  for (const s of r.samples) assert.ok(s.start < s.end);
  for (const s of r.samples) assert.ok(s.start <= s.at && s.at < s.end + 1e-6, JSON.stringify(s));
  for (let i = 1; i < r.samples.length; i++) assert.ok(r.samples[i - 1].at < r.samples[i].at);
}

test('mixed shots: brief inserts, slide changes, pan, title and the repeated main shot', local, async t => {
  const dir = await folder(t);
  const file = mixed(join(dir, 'mixed.mp4'));
  const r = await visualMoments(file, 59.5);
  assert.equal(r.mode, 'dense');
  assert.equal(r.rate, 8);
  assert.ok(r.samples.length <= 12 && r.samples.length >= 9, String(r.samples.length));
  assertCovers(r, 59.5);

  // The 3 s insert inside the main shot.
  assert.ok(r.samples.some(s => s.at >= 12 && s.at < 15), 'insert 12–15');
  // The 0.5 s flash: found, placed to the analysis frame, and not merged with its neighbours.
  const flash = covering(r, 54.7);
  assert.ok(near(flash.start, 54.5, 0.13) && near(flash.end, 55, 0.13), JSON.stringify(flash));
  assert.ok(flash.tone.colour > 0.8);
  // Screen demo: both content changes start a still stretch, and only part of the picture changed.
  for (const at of [44.5, 49.5]) {
    const s = r.samples.find(x => near(x.start, at, 0.13));
    assert.ok(s, 'slide change at ' + at);
    assert.equal(s.entry, 'cut');
    assert.equal(s.movement.pattern, 'still');
    assert.ok(s.changedArea > 0.1 && s.changedArea < 0.5, String(s.changedArea));
    assert.ok(s.tone.brightness > 0.6 && s.tone.flatArea > 0.7);
  }
  const screen = r.samples.find(x => near(x.start, 40.5, 0.13));
  assert.ok(screen && screen.changedArea > 0.8);
  // Title card: dark, flat, still.
  const title = r.samples.find(s => s.at > 33.5 && s.at < 40.5);
  assert.ok(title && title.tone.brightness < 0.25 && title.movement.pattern === 'still');
  // Pan: measured as a shift of a quarter frame width a second towards the right, none vertically.
  const pans = r.samples.filter(s => s.movement?.pattern === 'shift');
  assert.ok(pans.length >= 1);
  for (const p of pans) {
    assert.ok(p.at >= 25 && p.at < 33.5);
    assert.ok(near(p.movement.shift.x, 0.25, 0.05) && Math.abs(p.movement.shift.y) < 0.05, JSON.stringify(p.movement));
  }
  // The main shot recurs at 15–25 and 55–59.5: one picture for it, the returns listed as similar or a later sample.
  const main = r.samples[0];
  assert.equal(main.start, 0);
  assert.equal(main.movement.pattern, 'still');
  const mainSeconds = r.samples.filter(s => s.tone.brightness > 0.25 && s.tone.brightness < 0.4 && s.movement?.pattern === 'still')
    .reduce((a, s) => a + s.end - s.start + (s.similar?.seconds ?? 0), 0);
  assert.ok(mainSeconds > 25, String(mainSeconds));
  // The middle of the fade is not offered as a shot.
  assert.ok(!r.samples.some(s => s.at > 32.6 && s.at < 33.4));
  assert.ok(r.analysedFrames <= 480 && r.analysedFrames >= 470);
});

test('long keyframe gaps: keyframes, then the changed gaps decoded, within the budget', local, async t => {
  const dir = await folder(t);
  const file = mixed(join(dir, 'gop.mp4'), ['-g', '300', '-sc_threshold', '0']);
  const r = await visualMoments(file, 59.5, { mode: 'keyframes', budgetMs: 5000 });
  assert.equal(r.mode, 'keyframes');
  assert.ok(near(r.keySpacing, 10, 0.1), String(r.keySpacing));
  assert.ok(r.refinedGaps >= 4);
  assertCovers(r, 59.5);
  for (const at of [12, 44.5, 49.5, 54.5]) assert.ok(r.samples.some(s => near(s.start, at, 0.3) || (s.at >= at && s.at < at + 0.5)), 'found ' + at);

  // No budget: keyframes only, honest about what may be missed.
  const bare = await visualMoments(file, 59.5, { mode: 'keyframes', budgetMs: 0 });
  assert.equal(bare.refinedGaps, 0);
  assert.match(bare.notes.join(' '), /keyframes are about 10 s apart/);
  assert.ok(bare.samples.length >= 3 && bare.analysedFrames <= 8);
});

test('a slow decode switches to keyframes part way and keeps the dense start', local, async t => {
  const dir = await folder(t);
  const one = mixed(join(dir, 'one.mp4'));
  const file = join(dir, 'long.mp4');
  ffmpeg(['-stream_loop', '29', '-i', one, '-c', 'copy', file]); // 29:45 of footage, 4 MB
  const started = Date.now();
  const r = await visualMoments(file, NaN, { budgetMs: 1500 });
  const wall = Date.now() - started;
  assert.ok(near(r.duration, 1785, 1), String(r.duration));
  assert.ok(['dense-then-keyframes', 'dense'].includes(r.mode));
  if (r.mode !== 'dense') {
    assert.ok(r.denseUntil > 0 && r.denseUntil < r.duration);
    assert.ok(wall < 1500 + 4000, String(wall)); // the keyframe pass is the only part outside the budget
  }
  assert.ok(r.analysedFrames < 12_000 && r.samples.length <= 12);
  assertCovers(r, r.duration);
  // Repeats are grouped: the main shot's returns are listed as similar instead of filling the slots.
  assert.ok(r.samples.some(s => s.similar?.stretches >= 10));
});

test('limit, still footage and portrait rotation', local, async t => {
  const dir = await folder(t);
  const still = join(dir, 'still.mp4');
  ffmpeg(['-f', 'lavfi', '-i', 'color=gray:s=320x180:r=30:d=20', '-vf', 'noise=alls=4:allf=t', '-c:v', 'libx264', still]);
  const r = await visualMoments(still, 20);
  assert.equal(r.samples.length, 1, 'a still video needs one picture');
  assert.deepEqual([r.samples[0].start, r.samples[0].end], [0, 20]);

  // A screen that fills in a line every 2 s (each line 0.4% of the picture): the build-up is sampled, not one frame.
  const lines = join(dir, 'lines.mp4');
  const boxes = Array.from({ length: 18 }, (_, i) => `drawbox=x=${100 + (i % 3) * 300}:y=${110 + i * 30}:w=280:h=12:color=black:t=fill:enable='gte(t,${2 * i + 2})'`);
  ffmpeg(['-f', 'lavfi', '-i', 'color=white:s=1280x720:r=30:d=40', '-vf', ['drawbox=x=0:y=0:w=iw:h=40:color=0x333333:t=fill', ...boxes, 'format=yuv420p'].join(','), '-c:v', 'libx264', lines]);
  const built = await visualMoments(lines, 40);
  assert.ok(built.samples.length >= 4, String(built.samples.length));
  assert.ok(built.samples.every(s => s.movement.pattern === 'still'));
  assert.ok(built.samples.at(-1).at > 30 && built.samples[0].at < 8);
  assertCovers(built, 40);

  const file = mixed(join(dir, 'mixed.mp4'));
  const three = await visualMoments(file, 59.5, { limit: 3 });
  assert.equal(three.samples.length, 3);
  assertCovers(three, 59.5);
  const rotated = join(dir, 'rotated.mp4');
  ffmpeg(['-display_rotation', '90', '-i', file, '-c', 'copy', rotated]);
  const portrait = await visualMoments(rotated, 59.5, { limit: 4 });
  assert.deepEqual([portrait.source.w, portrait.source.h], [180, 320]);
  assert.ok(portrait.analysis.h > portrait.analysis.w);
});

test('invalid media, tiny clips and cancellation', local, async t => {
  const dir = await folder(t);
  const text = join(dir, 'text.mp4'), audio = join(dir, 'audio.m4a'), tiny = join(dir, 'tiny.mp4'), frame = join(dir, 'frame.mp4');
  await writeFile(text, 'not a video');
  ffmpeg(['-f', 'lavfi', '-i', 'sine=d=1', audio]);
  ffmpeg(['-f', 'lavfi', '-i', 'color=blue:s=160x90:r=30:d=0.3', '-c:v', 'libx264', tiny]);
  ffmpeg(['-f', 'lavfi', '-i', 'color=blue:s=160x90:r=30', '-frames:v', '1', '-c:v', 'libx264', frame]);
  for (const f of [text, audio, join(dir, 'missing.mp4')]) assert.equal((await visualMoments(f, 5)).skipped, 'no-video');

  const a = await visualMoments(tiny, 0.3);
  assert.equal(a.mode, 'every-frame');
  assert.equal(a.samples.length, 1);
  assert.ok(a.samples[0].at >= 0 && a.samples[0].at < 0.3);
  const b = await visualMoments(frame, NaN);
  assert.equal(b.samples.length, 1);
  assert.equal(b.samples[0].at, 0);

  await assert.rejects(visualMoments(tiny, 0.3, { signal: AbortSignal.abort() }), { name: 'AbortError' });
  const file = mixed(join(dir, 'mixed.mp4'));
  const started = Date.now();
  await assert.rejects(visualMoments(file, 59.5, { signal: AbortSignal.timeout(60) }), { name: 'TimeoutError' });
  assert.ok(Date.now() - started < 1000);
});
