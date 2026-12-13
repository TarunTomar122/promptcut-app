import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFile, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkShots, regularShots, reviewShots } from '../review-shots.mjs';
import { recordingIdentity } from '../recordings.mjs';

const tools = ['ffmpeg', 'ffprobe'].every(tool => spawnSync(tool, ['-version'], { stdio: 'ignore' }).status === 0);
const local = { skip: !tools && 'Requires ffmpeg and ffprobe' };

function ffmpeg(args, opts = {}) {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], opts);
  assert.equal(r.status, 0, String(r.stderr));
  return r.stdout;
}

// 6 s at 160×90: red 0–2 s, green 2–4 s, blue 4–6 s, a keyframe each second.
function colours(out) {
  ffmpeg(['-f', 'lavfi', '-i', 'color=c=red:s=160x90:r=25:d=2', '-f', 'lavfi', '-i', 'color=c=lime:s=160x90:r=25:d=2',
    '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:r=25:d=2', '-filter_complex', '[0][1][2]concat=n=3:v=1:a=0,format=yuv420p[v]',
    '-map', '[v]', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '25', out]);
}

// The mean colour of a data URL JPEG, and its size.
function look(url) {
  assert.match(url, /^data:image\/jpeg;base64,/);
  const jpg = Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
  assert.ok(jpg.length < 64 * 1024);
  const size = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', '-i', 'pipe:0'], { input: jpg });
  const [w, h] = String(size.stdout).trim().split(',').map(Number);
  const px = ffmpeg(['-f', 'mjpeg', '-i', 'pipe:0', '-vf', 'scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { input: jpg });
  return { w, h, rgb: [...px.subarray(0, 3)] };
}
const colourOf = ([r, g, b]) => r > 150 && g < 90 && b < 90 ? 'red' : g > 150 && r < 90 && b < 90 ? 'green' : b > 150 && r < 90 && g < 90 ? 'blue' : '?';

async function project(t) {
  const root = await mkdtemp(join(tmpdir(), 'pc-shots-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'assets'));
  return root;
}

test('regular samples cover the whole video in integer ms', () => {
  assert.deepEqual(regularShots(400), [{ at: 200, start: 0, end: 400 }]);
  const long = regularShots(600_001);
  assert.equal(long.length, 12);
  assert.equal(long[0].start, 0);
  assert.equal(long.at(-1).end, 600_001);
  for (const [i, s] of long.entries()) {
    assert.ok([s.at, s.start, s.end].every(Number.isInteger));
    assert.ok(s.start <= s.at && s.at < s.end);
    if (i) assert.equal(s.start, long[i - 1].end);
  }
});

test('shots of one video: accurate pictures, cached by identity and time, links in the cache ignored', local, async t => {
  const root = await project(t);
  const file = 'assets/colours.mp4';
  colours(join(root, file));
  const first = await reviewShots(root, file);
  assert.equal(first.file, file);
  assert.equal(first.identity, (await recordingIdentity(root, file)).key);
  assert.equal(first.cached, false);
  assert.ok(Math.abs(first.duration - 6000) <= 50, String(first.duration));
  assert.deepEqual([first.w, first.h], [160, 90]);
  assert.ok(first.samples.length >= 3 && first.samples.length <= 12);
  for (const s of first.samples) {
    assert.ok([s.at, s.start, s.end].every(Number.isInteger));
    assert.ok(0 <= s.start && s.start <= s.at && s.at < s.end && s.end <= first.duration);
    const { w, h, rgb } = look(s.thumbnail);
    assert.ok(w <= 192 && h <= 108 && w > 0 && h > 0);
    // The picture is the frame at `at`, not a nearby keyframe.
    const want = s.at < 1960 ? 'red' : s.at < 3960 ? 'green' : s.at >= 4040 ? 'blue' : null;
    if (want) assert.equal(colourOf(rgb), want, `${s.at} ms gave ${rgb}`);
  }
  assert.deepEqual(new Set(first.samples.map(s => colourOf(look(s.thumbnail).rgb))), new Set(['red', 'green', 'blue']));

  const again = await reviewShots(root, file);
  assert.equal(again.cached, true);
  assert.deepEqual(again, { ...first, cached: true });

  // A cached thumbnail that is a link is never read; it is decoded again and replaced by a plain file.
  const dir = join(root, '.promptcut/cache/recordings', first.identity, 'shots-v1');
  const outside = join(root, 'outside.jpg');
  await writeFile(outside, Buffer.from(first.samples[1].thumbnail.split(',')[1], 'base64'));
  const name = `${first.samples[0].at}.jpg`;
  await rm(join(dir, name));
  await symlink(outside, join(dir, name));
  const relinked = await reviewShots(root, file);
  assert.equal(relinked.cached, false);
  assert.equal(colourOf(look(relinked.samples[0].thumbnail).rgb), colourOf(look(first.samples[0].thumbnail).rgb));
  assert.deepEqual(await readFile(outside), Buffer.from(first.samples[1].thumbnail.split(',')[1], 'base64'));

  // A changed source has a new identity and new pictures; the old identity fails the insert check.
  await appendFile(join(root, file), Buffer.alloc(16));
  const changed = await reviewShots(root, file);
  assert.notEqual(changed.identity, first.identity);
  await assert.rejects(checkShots(root, [{ file, identity: first.identity, start: 0, end: 1000 }]), { status: 409 });
});

test('invalid, missing and picture-less sources are refused; requests cancel', local, async t => {
  const root = await project(t);
  await assert.rejects(reviewShots(root, '../outside.mp4'), { status: 400 });
  await assert.rejects(reviewShots(root, '/etc/hosts.mp4'), { status: 400 });
  await assert.rejects(reviewShots(root, 'assets/talk.wav'), { status: 400 });
  await assert.rejects(reviewShots(root, ['assets/a.mp4']), { status: 400 });
  await assert.rejects(reviewShots(root, 'assets/missing.mp4'), { status: 404 });
  ffmpeg(['-f', 'lavfi', '-i', 'sine=d=1', '-c:a', 'aac', join(root, 'assets/voice.mp4')]);
  await assert.rejects(reviewShots(root, 'assets/voice.mp4'), { status: 422 });
  await writeFile(join(root, 'assets/broken.mp4'), 'not a video');
  await assert.rejects(reviewShots(root, 'assets/broken.mp4'), { status: 422 });
  colours(join(root, 'assets/c.mp4'));
  await assert.rejects(reviewShots(root, 'assets/c.mp4', { signal: AbortSignal.abort() }), { name: 'AbortError' });
  const stop = new AbortController();
  const running = reviewShots(root, 'assets/c.mp4', { signal: stop.signal });
  setTimeout(() => stop.abort(), 30);
  await assert.rejects(running, { name: 'AbortError' });
  // No pictures of a broken or cancelled read are left behind as if complete.
  const after = await reviewShots(root, 'assets/c.mp4');
  for (const s of after.samples) look(s.thumbnail);
});

test('checkShots validates shapes and media bounds, reads each video once', local, async t => {
  const root = await project(t);
  const a = 'assets/a.mp4', b = 'assets/b.mp4';
  colours(join(root, a));
  colours(join(root, b));
  const ia = (await recordingIdentity(root, a)).key, ib = (await recordingIdentity(root, b)).key;
  const shots = [{ file: a, identity: ia, start: 0, end: 1500 }, { file: b, identity: ib, start: 2000, end: 5900 },
    { file: a, identity: ia, start: 4000, end: 5000, extra: 'dropped' }];
  const ok = await checkShots(root, shots);
  assert.equal(ok.checked, true);
  assert.deepEqual(ok.shots[2], { file: a, identity: ia, start: 4000, end: 5000 });
  assert.equal(ok.files.length, 2);
  // 500 repeats of one video are fine and cheap.
  const many = Array.from({ length: 500 }, (_, i) => ({ file: a, identity: ia, start: i, end: i + 1 }));
  assert.equal((await checkShots(root, many)).shots.length, 500);

  const bad = [[], null, [...many, many[0]], [{ ...shots[0], start: 1.5 }], [{ ...shots[0], start: -1 }],
    [{ ...shots[0], end: 0 }], [{ ...shots[0], identity: 'x' }], [{ ...shots[0], file: 'assets/a.wav' }],
    [{ ...shots[0], file: '../a.mp4' }], [{ ...shots[0], end: 60_000 }]];
  for (const list of bad) await assert.rejects(checkShots(root, list), { status: 400 }, JSON.stringify(list)?.slice(0, 80));
  await assert.rejects(checkShots(root, [shots[0], { ...shots[0], identity: ib }]), { status: 409 });
  await assert.rejects(checkShots(root, [{ ...shots[0], file: 'assets/gone.mp4' }]), { status: 409 });
  await assert.rejects(checkShots(root, shots, { signal: AbortSignal.abort() }), { name: 'AbortError' });
  await appendFile(join(root, b), Buffer.alloc(8));
  await assert.rejects(checkShots(root, shots), { status: 409 });
  // Checks write nothing into the project.
  assert.deepEqual(await readdir(root), ['assets']);
});

test('still photos keep their own identity without a fake media duration', local, async t => {
  const root = await project(t);
  const file = 'assets/screen.png';
  ffmpeg(['-f','lavfi','-i','color=blue:s=320x180','-frames:v','1',join(root,file)]);
  const shot = await reviewShots(root, file);
  assert.equal(shot.still,true);
  assert.deepEqual([shot.w,shot.h,shot.duration], [320,180,0]);
  const picked = {file,identity:shot.identity,start:0,end:32000};
  assert.equal((await checkShots(root,[picked])).checked,true);
  await assert.rejects(checkShots(root,[{ ...picked, start: 1 }]), {status:400});
  await appendFile(join(root,file),'new version');
  await assert.rejects(checkShots(root,[picked]),{status:409});
});
