import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { cellContent, collectPictures, edgeBands, filmBars, frameStats, keyframePass, pictureEvidence, safeSpans, soundEvidence } from '../reference-evidence.mjs';
import { referenceShots } from '../reference-shots.mjs';
import { ffmpegRun, mediaFacts } from '../reel/media.mjs';

const tools = ['ffmpeg', 'ffprobe'].every(tool => spawnSync(tool, ['-version'], { stdio: 'ignore' }).status === 0);
const local = { skip: !tools && 'Requires ffmpeg and ffprobe' };
const luma = (r, g, b) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
const near = (got, want, tol, what) => assert.ok(Math.abs(got - want) <= tol, `${what}: ${got} not within ${tol} of ${want}`);

function solid(w, h, [r, g, b]) {
  const data = Buffer.alloc(w * h * 3);
  for (let i = 0; i < w * h; i++) { data[3 * i] = r; data[3 * i + 1] = g; data[3 * i + 2] = b; }
  return { w, h, data };
}
const full = f => ({ x0: 0, y0: 0, x1: f.w, y1: f.h });

async function project(t) {
  const root = await mkdtemp(join(tmpdir(), 'promptcut-evidence-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'assets'));
  return root;
}

/** The per-shot lines of evidence.md: { n, exposure, contrast, warmth, cast, sound, sampled }. */
async function perShot(root, result) {
  const text = await readFile(join(root, result.evidence), 'utf8');
  const block = text.split('```videomd-evidence\n')[1].split('\n```')[0].split('\n');
  return { text, shots: block.map(line => ({
    line,
    n: Number(line.match(/\| n (\d+)/)?.[1] ?? 0),
    exposure: Number(line.match(/exposure ([\d.]+)/)?.[1]),
    contrast: Number(line.match(/contrast ([\d.]+)/)?.[1]),
    warmth: Number(line.match(/warmth ([+-]?[\d.]+)/)?.[1]),
    sound: line.match(/sound (silent|-?[\d.]+ dBFS|n\/a)/)?.[1] ?? null,
  })) };
}

test('picture numbers of known pixels, padding and bars left out', () => {
  const grey = frameStats(solid(8, 8, [128, 128, 128]), full({ w: 8, h: 8 }));
  near(grey.exposure, 128 / 255, 0.002, 'grey exposure');
  assert.equal(grey.contrast, 0);
  assert.equal(grey.cast, 0);
  assert.equal(grey.colour, 0);
  const warm = frameStats(solid(8, 8, [200, 120, 60]), full({ w: 8, h: 8 }));
  near(warm.warmth, 140 / 255, 0.002, 'warmth');
  assert.equal(warm.cast, null, 'a saturated frame has no neutral pixels to read a cast from');
  // Half black, half white: contrast is the full range.
  const split = solid(10, 10, [0, 0, 0]);
  split.data.fill(255, 150);
  const s = frameStats(split, full(split));
  assert.equal(s.contrast, 1);
  near(s.clipped, 0.5, 0.01, 'clipped');
  // Letterbox: 2 black rows top and bottom around a mid-grey picture.
  const box = solid(20, 12, [0, 0, 0]);
  box.data.fill(140, 2 * 20 * 3, 10 * 20 * 3);
  assert.deepEqual(edgeBands(box, full(box)), { top: 2 / 12, bottom: 2 / 12, left: 0, right: 0 });
  assert.equal(edgeBands(solid(20, 12, [3, 3, 3]), full(box)), null, 'an all-dark frame tells nothing about bars');
  // Bars must be dark in every picture with content; a frame dark only at the top narrows them.
  const sky = solid(20, 12, [140, 140, 140]);
  sky.data.fill(0, 0, 20 * 3);
  const bars = filmBars([{ frame: box, rect: full(box) }, { frame: sky, rect: full(sky) }, { frame: solid(20, 12, [2, 2, 2]), rect: full(sky) }]);
  assert.equal(bars.top, Math.round(1000 / 12 + 15) / 1000);
  assert.equal(bars.bottom, 0);
  // A storyboard cell: 320x180 holding a portrait 9:16 picture pads left and right.
  const c = cellContent(320, 180, 1080, 1920);
  assert.ok(c.x0 > 100 && c.x1 < 220 && c.y0 === 0 && c.y1 === 180);
});

test('safe spans keep away from soft transitions and the next cut', () => {
  const spans = safeSpans([[0, 'start', []], [2, 'dissolve', []], [4, 'cut', []]], 6, 25);
  assert.equal(spans[0].from, 0);
  near(spans[0].to, 1.5, 1e-9, 'tail before a dissolve');
  near(spans[1].from, 2.5, 1e-9, 'lead after a dissolve');
  near(spans[1].to, 4 - 1.5 / 25, 1e-9, 'tail before a hard cut');
});

test('sound: a click track has its tempo, noise bursts and silence have none', () => {
  const sr = 11025, seconds = 20;
  const clicks = new Float32Array(sr * seconds);
  for (let i = 0; i < clicks.length; i++) {
    const t = i / sr, since = t % 0.5;
    clicks[i] = 0.8 * Math.sin(2 * Math.PI * 1800 * t) * Math.exp(-60 * since);
  }
  const rows = Array.from({ length: 8 }, (_, k) => [k * 2.5, k ? 'cut' : 'start', []]);
  const music = soundEvidence(clicks, sr, rows, seconds);
  assert.equal(music.kind, 'music');
  assert.ok(music.tempo, `clarity ${music.clarity}`);
  near(music.tempo.bpm, 120, 1.5, 'bpm');
  assert.ok(music.cutsOnBeat.share >= 0.85, JSON.stringify(music.cutsOnBeat));
  // Irregular noise bursts, like speech: no tempo is stated.
  let seed = 7;
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  const talk = new Float32Array(sr * seconds);
  let on = true, left = 0;
  for (let i = 0; i < talk.length; i++) {
    if (left-- <= 0) { on = !on; left = Math.floor(sr * (on ? 0.15 + 0.6 * rand() : 0.08 + 0.5 * rand())); }
    talk[i] = on ? 0.3 * (2 * rand() - 1) : 0;
  }
  const speech = soundEvidence(talk, sr, rows, seconds);
  assert.equal(speech.tempo, undefined, `kind ${speech.kind} clarity ${speech.clarity}`);
  const quiet = soundEvidence(new Float32Array(sr * 4), sr, rows.slice(0, 2), 4);
  assert.equal(quiet.silent, true);
  assert.ok(quiet.shots.every(s => s.silent));
});

test('per-shot light, contrast, warmth, bars and silence from a variable-rate film', local, async t => {
  const root = await project(t);
  const file = 'assets/known.mp4';
  // Four shots of different lengths and frame rates, letterboxed 22 px top and bottom, sound only in shots 1 and 4.
  const colours = ['0x402010', '0xd0e0f0', '0x808080'];
  const parts = [[colours[0], 24, 1.5], [colours[1], 60, 0.5], [colours[2], 30, 2]];
  const inputs = parts.flatMap(([c, r, d]) => ['-f', 'lavfi', '-i', `color=${c}:s=320x136:r=${r}:d=${d}`]);
  inputs.push('-f', 'lavfi', '-i', 'testsrc2=s=320x136:r=30:d=2');
  inputs.push('-f', 'lavfi', '-i', 'aevalsrc=0.5*sin(2*PI*440*t)*(lt(t\\,1.5)+gte(t\\,4)):s=44100:d=6');
  const chain = [0, 1, 2, 3].map(i => `[${i}:v]settb=1/90000,pad=320:180:0:22:black[v${i}]`).join(';') +
    ';[v0][v1][v2][v3]concat=n=4:v=1:a=0[v]';
  await ffmpegRun([...inputs, '-filter_complex', chain, '-map', '[v]', '-map', '4:a', '-fps_mode', 'vfr', '-c:v', 'libx264', '-c:a', 'aac', '-shortest', join(root, file)]);
  const result = await referenceShots(root, file, { python: '' });
  const timeline = await readFile(join(root, result.timeline), 'utf8');
  assert.match(timeline, /#01 0-1\.5 .*\n#02 1\.5-2 .*\n#03 2-4 .*\n#04 4-/);
  const { text, shots } = await perShot(root, result);
  assert.equal(shots.length, 4);
  assert.ok(shots.every(s => s.n >= 1), text);
  const rgb = colours.map(c => [1, 3, 5].map(k => parseInt(c.slice(2 + k - 1, 2 + k + 1), 16)));
  rgb.forEach(([r, g, b], i) => {
    near(shots[i].exposure, luma(r, g, b), 0.02, `shot ${i + 1} exposure`);
    near(shots[i].warmth, (r - b) / 255, 0.02, `shot ${i + 1} warmth`);
    assert.ok(shots[i].contrast < 0.03, `shot ${i + 1} is flat, bars excluded`);
  });
  assert.ok(shots[3].contrast > 0.6, 'the test pattern has contrast');
  assert.match(text, /Bars removed: top 0\.1[23]\d*, bottom 0\.1[23]\d*, left 0, right 0/);
  assert.equal(shots[1].sound, 'silent');
  assert.equal(shots[2].sound, 'silent');
  assert.match(shots[0].sound, /dBFS/);
  assert.match(text, /No tempo/);
  // VIDEO.md lists the evidence; the old files keep their form.
  assert.match(await readFile(join(root, result.card), 'utf8'), /video\/evidence\.md \| \d+ \| Measured/);
});

test('evidence off keeps the earlier card and the same storyboard bytes', local, async t => {
  const root = await project(t);
  const file = 'assets/pattern.mp4';
  await ffmpegRun(['-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=30:d=4', '-c:v', 'libx264', join(root, file)]);
  const plain = await referenceShots(root, file, { python: '', evidence: false });
  const rich = await referenceShots(root, file, { python: '' });
  assert.equal(plain.evidence, undefined);
  assert.notEqual(plain.card, rich.card, 'separate cache entries');
  assert.deepEqual(await readFile(join(root, plain.storyboard)), await readFile(join(root, rich.storyboard)));
  assert.equal(await readFile(join(root, plain.timeline), 'utf8'), await readFile(join(root, rich.timeline), 'utf8'));
  const card = await readFile(join(root, plain.card), 'utf8');
  assert.doesNotMatch(card, /evidence/);
  assert.equal((await readFile(join(root, rich.card), 'utf8')).replace(/video\/evidence\.md[^\n]*\n/, ''), card);
});

test('a click track at 120 BPM with cuts on the beat', local, async t => {
  const root = await project(t);
  const file = 'assets/beat.mp4';
  const shades = ['0x202020', '0xe0e0e0'];
  const inputs = Array.from({ length: 8 }, (_, k) => ['-f', 'lavfi', '-i', `color=${shades[k % 2]}:s=160x90:r=24:d=2.5`]).flat();
  inputs.push('-f', 'lavfi', '-i', 'aevalsrc=0.8*sin(2*PI*1800*t)*exp(-60*mod(t\\,0.5)):s=22050:d=20');
  await ffmpegRun([...inputs, '-filter_complex', `${Array.from({ length: 8 }, (_, k) => `[${k}:v]`).join('')}concat=n=8:v=1:a=0[v]`,
    '-map', '[v]', '-map', '8:a', '-c:v', 'libx264', '-c:a', 'aac', '-shortest', join(root, file)]);
  const result = await referenceShots(root, file, { python: '' });
  const { text, shots } = await perShot(root, result);
  assert.equal(shots.length, 8, text);
  const bpm = Number(text.match(/Tempo about ([\d.]+) BPM/)?.[1]);
  near(bpm, 120, 1.5, 'tempo');
  const share = Number(text.match(/Cuts within 60 ms of a beat: (\d+) %/)?.[1]);
  assert.ok(share >= 85, text);
  assert.match(text, /8 shots, 21 cuts a minute\. Shot length median 2\.5 s/);
});

test('short shots with no keyframe get a verified frame of their own; silent stream; no frame list', local, async t => {
  const root = await project(t);
  const file = 'assets/quick.mp4';
  const shades = ['0x101010', '0x606060', '0xb0b0b0', '0x303030', '0x909090'];
  const inputs = Array.from({ length: 20 }, (_, k) => ['-f', 'lavfi', '-i', `color=${shades[k % 5]}:s=160x90:r=30:d=0.4`]).flat();
  inputs.push('-f', 'lavfi', '-i', 'anullsrc=r=22050:cl=mono');
  await ffmpegRun([...inputs, '-filter_complex', `${Array.from({ length: 20 }, (_, k) => `[${k}:v]`).join('')}concat=n=20:v=1:a=0[v]`,
    '-map', '[v]', '-map', '20:a', '-t', '8', '-c:v', 'libx264', '-g', '15', '-sc_threshold', '0', '-c:a', 'aac', join(root, file)]);
  const result = await referenceShots(root, file, { python: '' });
  const { text, shots } = await perShot(root, result);
  assert.equal(shots.length, 20, text);
  shots.forEach((s, i) => {
    const v = parseInt(shades[i % 5].slice(2, 4), 16);
    assert.ok(s.n >= 1, s.line);
    near(s.exposure, v / 255, 0.02, `shot ${i + 1}`);
  });
  assert.ok(shots.some(s => /segment/.test(s.line)), 'some shots needed their own frame');
  assert.match(text, /Silent: peak digital silence/);
  // Without the scene pass's frame list (another detector): keyframes on their own clock still land in their shots.
  const facts = await mediaFacts(join(root, file));
  const rows = Array.from({ length: 20 }, (_, k) => [Math.round(k * 0.4 * 1000) / 1000, k ? 'cut' : 'start', []]);
  const keys = await keyframePass(join(root, file), facts);
  const pictures = await collectPictures({ file: join(root, file), facts, rows, index: null, story: null, keys });
  const evidence = pictureEvidence(pictures);
  evidence.shots.forEach((s, i) => {
    if (s.n) near(s.exposure, parseInt(shades[i % 5].slice(2, 4), 16) / 255, 0.02, `keyframe-only shot ${i + 1}`);
  });
  assert.ok(evidence.sampledShots >= 10);
});
