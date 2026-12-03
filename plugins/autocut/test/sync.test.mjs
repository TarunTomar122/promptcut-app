import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { ffmpeg, mix } from 'promptcut/kernel/media-tools';
import { cutPlan } from '../planner.mjs';
import { frameTimes, joinFades, readSpeech, spliceSpeech, withScratch } from '../speech.mjs';

test('verification and the export mixer preserve a delayed stream on the same media clock', async () => withScratch(async (tmp) => {
  const file = join(tmp, 'delayed.mov');
  await ffmpeg(['-f', 'lavfi', '-i', 'color=size=80x60:rate=30:d=1.3',
    '-itsoffset', '0.250', '-f', 'lavfi', '-i', 'sine=frequency=1000:sample_rate=48000:d=1',
    '-vf', 'select=not(mod(n\\,3))+not(mod(n\\,5))', '-fps_mode', 'vfr',
    '-c:v', 'libx264', '-c:a', 'pcm_s16le', file]).done;
  const frames = await frameTimes(file, 0, 1.25, 0);
  assert.ok(new Set(frames.slice(1).map((frame, i) => Math.round((frame - frames[i]) * 1000))).size > 2);
  const { pcm } = await readSpeech(file, 0.1, 1.2, tmp);
  const plan = cutPlan(1.2, [{ start: 0.3, end: 0.5 }]);
  const fades = [1, 0];
  const clips = plan.kept.map((span, index) => {
    const [rise, fall] = joinFades(span, 1.2, fades);
    assert.ok(rise + fall <= span.end - span.start + 0.000001);
    return { file, channels: 1, from: 0.1 + span.start, to: 0.1 + span.end,
      at: index ? 0.3 : 0, volume: 1, fade: { in: rise, out: fall, skip: 0, length: span.end - span.start } };
  });
  const output = join(tmp, 'mix.wav');
  await mix(clips, 1, output, ['-c:a', 'pcm_s16le']);
  const rendered = (await readSpeech(output, 0, 1, tmp)).pcm;
  const verified = spliceSpeech(pcm, plan, fades);
  const firstSound = (samples) => samples.findIndex((sample) => Math.abs(sample) > 100);
  assert.ok(firstSound(verified) > 2200 && firstSound(verified) < 2600);
  assert.ok(Math.abs(firstSound(rendered) - firstSound(verified)) < 35, `${firstSound(rendered)} vs ${firstSound(verified)}`);
}));
