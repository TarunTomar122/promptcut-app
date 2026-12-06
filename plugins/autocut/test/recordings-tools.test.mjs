import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { footageIndex } from '../footage-index.mjs';
import { chooseMoments, makeMoments, momentCandidates } from '../moments.mjs';
import { ffmpeg } from '../launch/sheet.mjs';
import { library } from 'promptcut/plugin-server';

const hasFfmpeg = (() => {
  try { execFileSync('ffmpeg', ['-version']); return true; }
  catch { return false; }
})();
const source = 'assets/interview.mp4';

async function fixture(t, audio = true) {
  const root = await mkdtemp(join(tmpdir(), 'pc-recording-tools-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'assets'));
  const inputs = ['black', 'white', 'blue'].flatMap((c) => [
    '-f', 'lavfi', '-i', `color=${c}:size=320x180:rate=15:duration=6`,
  ]);
  if (audio) {
    const speech = join(root, 'speech.aiff');
    try {
      execFileSync('say', ['-v', 'Samantha', '-o', speech,
        'Here is our pricing. It is a flat monthly fee. Why did it change? We wanted fewer surprises. Now let us test demand.']);
      inputs.push('-stream_loop', '-1', '-i', speech);
    } catch { inputs.push('-f', 'lavfi', '-i', 'sine=frequency=210:duration=18'); }
  }
  await ffmpeg([...inputs, '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]', '-map', '[v]',
    ...(audio ? ['-map', '3:a', '-c:a', 'aac'] : []), '-t', '18', '-c:v', 'libx264', '-preset', 'ultrafast', join(root, source)]);
  return root;
}

function sentence(start, end, text) {
  const pieces = text.split(' ');
  const step = (end - start) / pieces.length;
  return pieces.map((text, i) => ({ text, start: start + step * i, end: start + step * (i + 1) }));
}

const words = [
  ...sentence(0.2, 2, 'Here is our pricing.'),
  ...sentence(2.1, 5.4, 'It is a flat monthly fee.'),
  ...sentence(6.1, 8.1, 'Why did pricing change?'),
  ...sentence(8.2, 11.4, 'We wanted fewer surprises [laughter].'),
  ...sentence(12.1, 14.1, 'How can we test demand?'),
  ...sentence(14.2, 17.4, 'We counted the first five orders.'),
];

test('local footage finds spoken and visible shots, publishes sheets, reuses cache and refreshes a changed file', { skip: !hasFfmpeg }, async (t) => {
  const root = await fixture(t);
  let listens = 0, asks = 0, detections = 0;
  const options = {
    listen: async (pcm) => { listens++; assert.ok(pcm.length >= 18 * 15_999); return words; },
    openVision: async () => ({ detect: async () => { detections++; return { faces: [], person: false }; }, close: async () => {} }),
    ask: async (prompt, accept, { images }) => {
      asks++;
      assert.match(prompt, /numbered frames/);
      assert.equal(images.length, 1);
      await access(images[0]);
      return { value: accept(JSON.stringify([
        { id: 1, description: 'A person giggling by a window.' },
        { id: 2, description: 'An establishing view of a dark road.' },
        { id: 999, description: 'Invalid ID' },
      ])), by: 'stub' };
    },
  };
  const first = await footageIndex(root, { query: 'wide shot of the street at night' }, options);
  const road = first.matches[0];
  assert.equal(first.files[0].shots, 3);
  assert.equal(first.files[0].described, 2);
  assert.equal(road.file, source);
  assert.equal(road.in, 6);
  assert.equal(road.out, 12);
  assert.match(road.why[0], /description/);
  assert.match(road.transcript, /Why did pricing change/);
  await access(join(root, road.keyframe));
  await access(join(root, road.contactSheet));
  const result = await footageIndex(root, { query: 'where I say pricing', agent: false }, options);
  assert.match(result.matches[0].why[0], /transcript/);
  assert.match(result.matches[0].matchedWords[0].text, /pricing/);
  assert.ok(result.files[0].cached);
  assert.deepEqual([listens, asks, detections], [1, 1, 3]);
  const time = new Date(Date.now() + 2000);
  await utimes(join(root, source), time, time);
  const fresh = await footageIndex(root, { query: 'where I say pricing' }, { ...options, ask: async () => ({ why: 'No local agent' }) });
  assert.equal(fresh.files[0].cached, false);
  assert.equal(fresh.files[0].described, 0);
  assert.equal(fresh.files[0].warnings[0], 'No local agent');
  assert.equal(listens, 2);
  assert.notEqual(fresh.matches[0].keyframe, result.matches[0].keyframe);
});

test('moments preserve sentence boundaries and favor disjoint, substantive excerpts', () => {
  const voice = Array.from({ length: 18 }, (_, i) => ({ loudness: i < 6 ? -14 : -28, pitch: i < 6 ? [75, 82, 90] : [75] }));
  const candidates = momentCandidates(words, voice, { min: 4, max: 6, query: 'price' });
  assert.deepEqual(candidates.map((c) => c.in), [0.2, 2.1, 6.1, 8.2, 12.1]);
  assert.equal(candidates[0].audio.pitchSpanSemitones, 15);
  assert.equal(candidates.at(-1).matched, 0);
  assert.equal(candidates.find(({ in: at }) => at === 6.1).audio.laughter, true);
  const strongerOverlap = { id: 99, in: 2, out: 10, score: 60 };
  assert.deepEqual(chooseMoments([...candidates, strongerOverlap], 3).map((c) => c.in).sort((a, b) => a - b), [0.2, 6.1, 12.1]);
});

test('moments writes agent-ranked editable vertical projects without changing the current film', { skip: !hasFfmpeg }, async (t) => {
  const root = await fixture(t);
  const original = '<!doctype html><title>Original</title>';
  await writeFile(join(root, 'film.html'), original);
  let frames = 0;
  const result = await makeMoments(root, { source, count: 3, length: '4-6', for: 'shorts', query: 'pricing' }, {
    listen: async () => words,
    ask: async (prompt, accept) => {
      assert.match(prompt, /pricing/);
      const { id } = JSON.parse(prompt.split('\n').at(-1)).find((item) => item.from === 6.1);
      return { value: accept(JSON.stringify([{ id, title: 'Pricing surprises', why: 'A question with a clear payoff' },
        { id: 999, why: 'Invalid' }])), by: 'stub' };
    },
    openVision: async () => ({
      detect: async () => { frames++; return { faces: [{ left: 0.68, right: 0.82, top: 0.2, bottom: 0.5 }] }; },
      close: async () => {},
    }),
  });
  assert.equal(result.rankedBy, 'stub');
  assert.equal(result.requested, 3);
  assert.equal(result.moments.length, 2);
  assert.equal(frames, 6);
  assert.equal(result.moments[0].in, 6.1);
  assert.equal(result.moments[0].why[0], 'A question with a clear payoff');
  assert.equal(result.moments[0].framing, 'face-centered crop');
  const film = await library('film');
  for (const item of result.moments) {
    const parsed = await film.readProjectFilm(item.project);
    assert.ok(parsed.doc, parsed.problems.join(', '));
    assert.deepEqual(parsed.value.stage, { w: 1080, h: 1920 });
    const clip = parsed.value.tracks[0].clips[0];
    assert.deepEqual(clip.time, [item.in, item.out]);
    assert.match(clip.style, /object-position: 87% 50%/);
    await access(join(item.project, clip.src));
  }
  assert.equal(await readFile(join(root, 'film.html'), 'utf8'), original);
});
