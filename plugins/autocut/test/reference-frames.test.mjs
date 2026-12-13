import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseShowinfo, pickFrames, sceneStudy, segmentFrames, segmentsOf } from '../reference-frames.mjs';
import { ffmpegBytes, ffmpegRun, mediaFacts } from '../reel/media.mjs';
import { sceneCuts } from '../reel/reference.mjs';

const tools = ['ffmpeg', 'ffprobe'].every(tool => spawnSync(tool, ['-version'], { stdio: 'ignore' }).status === 0);
const local = { skip: !tools && 'Requires ffmpeg and ffprobe' };

const index = (pts, keys, tb = [1, 30]) => ({ tb, frames: pts.map((p, i) => ({ pts: p, key: keys.includes(i) })) });

test('showinfo lines become one ordered frame list, anything odd is unreadable', () => {
  const log = [
    '[Parsed_showinfo_1 @ 0x1] config in time_base: 1/15360, frame_rate: 30/1',
    '[Parsed_showinfo_1 @ 0x1] config out time_base: 0/0, frame_rate: 0/0',
    '[Parsed_showinfo_1 @ 0x1] n:   0 pts:   7680 pts_time:0.5 duration: 512 fmt:yuv420p i:P iskey:1 type:I',
    '[Parsed_showinfo_1 @ 0x1] n:   1 pts:   8192 pts_time:0.533 duration: 512 fmt:yuv420p i:P iskey:0 type:P',
  ].join('\n');
  assert.deepEqual(parseShowinfo(log), { tb: [1, 15360], frames: [{ pts: 7680, key: true }, { pts: 8192, key: false }] });
  assert.equal(parseShowinfo(log.replace('n:   1', 'n:   2')), null);
  assert.equal(parseShowinfo(log + '\n' + log.split('\n')[0]), null);
  assert.equal(parseShowinfo(log.replace('8192', 'NOPTS')), null);
  assert.equal(parseShowinfo(''), null);
});

test('first frame at or after each target, relative to the first frame, merged when shared', () => {
  // Nonzero start and variable spacing: times are 0, 0.1, 0.5, 0.533…, 2.
  const idx = index([30, 33, 45, 46, 90], [0, 3], [1, 30]);
  assert.deepEqual(pickFrames(idx, [0, 0.1, 0.2, 0.4]), [0, 1, 2]);
  assert.deepEqual(pickFrames(idx, [0, 0.52, 1, 5]), [0, 3, 4]); // 5 s is after the end: nothing
  assert.equal(pickFrames(index([0, 2, 1], [0]), [0]), null); // out of order
  assert.deepEqual(segmentsOf(idx, [0, 2, 3, 4]), [{ key: 0, wanted: [0, 2] }, { key: 3, wanted: [3, 4] }]);
  assert.equal(segmentsOf(index([0, 1], []), [1]), null);
});

async function film(t, extra) {
  const dir = await mkdtemp(join(tmpdir(), 'promptcut-frames-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'clip.mp4');
  await ffmpegRun(['-f', 'lavfi', '-i', 'testsrc2=s=160x96:r=30:d=4', '-vf', extra.vf ?? 'null', ...(extra.fpsMode ?? []),
    '-c:v', 'libx264', '-g', '15', '-bf', '0', '-pix_fmt', 'yuv420p', file]);
  if (!extra.turn) return file;
  // A display matrix and a shifted start: the picture is rotated on decode.
  const turned = join(dir, 'turned.mp4');
  await ffmpegRun(['-display_rotation', '90', '-i', file, '-c', 'copy', '-output_ts_offset', '1.25', turned]);
  return turned;
}

async function wholeFilm(file, targets, chain, w, h) {
  const pick = targets.map(t => `gte(t,${t.toFixed(6)})*lt(if(isnan(prev_selected_t),-1,prev_selected_t),${t.toFixed(6)})`).join('+');
  const bytes = await ffmpegBytes(['-i', file, '-an', '-vf', `setpts=PTS-STARTPTS,select='${pick}',${chain}`,
    '-fps_mode', 'passthrough', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1']);
  const size = w * h * 3;
  return Array.from({ length: bytes.length / size }, (_, i) => bytes.subarray(i * size, (i + 1) * size));
}

for (const [name, extra] of [
  ['constant rate', {}],
  ['variable rate', { vf: "setpts='if(lt(N,40),N,40+(N-40)*2.5)/30/TB'", fpsMode: ['-fps_mode', 'passthrough'] }],
  ['rotated, nonzero start', { turn: true }],
]) {
  test(`segment frames equal one whole pass: ${name}`, local, async t => {
    const file = await film(t, extra);
    if (extra.turn) {
      const facts = await mediaFacts(file);
      assert.deepEqual([facts.w, facts.h, Math.abs(facts.rotation)], [96, 160, 90]);
    }
    const { cuts, index: idx } = await sceneStudy(file, { threshold: 0.12 });
    assert.deepEqual(cuts, await sceneCuts(file, { threshold: 0.12 }));
    assert.ok(idx && idx.frames.filter(f => f.key).length > 2);
    const end = (idx.frames.at(-1).pts - idx.frames[0].pts) * idx.tb[0] / idx.tb[1];
    // Merged pair (0.01 and 0.02 share a frame), exact frame times and a target past the end.
    const targets = [0, 0.01, 0.02, 0.5, 1, 1 + 1 / 30, 1.7, 2.35, 3.2, end, end + 0.5];
    const w = 64, h = 96, chain = `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2`;
    const picked = pickFrames(idx, targets);
    const got = await segmentFrames(file, idx, picked, { chain, w, h });
    assert.ok(got, 'segments verified');
    const whole = await wholeFilm(file, targets, chain, w, h);
    assert.equal(got.length, whole.length);
    got.forEach((f, i) => assert.ok(Buffer.compare(f.data, whole[i]) === 0, `frame ${i}`));
  });
}

test('a keyframe the seek cannot land on is caught and the caller falls back', local, async t => {
  const file = await film(t, {});
  const { index: idx } = await sceneStudy(file, { threshold: 0.12 });
  // Claim frame 20 is a keyframe: its segment would start on frame 15 instead.
  const wrong = { ...idx, frames: idx.frames.map((f, i) => ({ ...f, key: f.key || i === 20 })) };
  const w = 64, h = 96;
  assert.equal(await segmentFrames(file, wrong, [0, 25], { chain: `scale=${w}:${h}`, w, h }), null);
  assert.ok(await segmentFrames(file, idx, [0, 25], { chain: `scale=${w}:${h}`, w, h }));
  await assert.rejects(segmentFrames(file, idx, [0, 25], { chain: `scale=${w}:${h}`, w, h, signal: AbortSignal.abort() }), { name: 'AbortError' });
});
