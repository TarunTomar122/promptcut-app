import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { footageIndex } from '../footage-index.mjs';
import { chooseMoments, makeMoments, momentCandidates } from '../moments.mjs';
import { ffmpeg } from '../launch/sheet.mjs';
import { recording, saveCache } from '../recordings.mjs';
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
  await rm(join(root, road.keyframe));
  const repaired = await footageIndex(root, { query: 'wide road', agent: false }, options);
  assert.equal(repaired.files[0].cached, false);
  assert.equal(repaired.files[0].described, 2);
  assert.notEqual(repaired.matches[0].keyframe, road.keyframe);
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

test('simultaneous processes share the transcript cache and preserve agent descriptions after a stale lock', { skip: !hasFfmpeg }, async (t) => {
  const root = await fixture(t);
  const media = await recording(root, source);
  const lock = join(media.dir, 'index.lock');
  await mkdir(lock);
  await writeFile(join(lock, '.lock-owner-hijklm.json'), JSON.stringify({ pid: process.pid, start: 'old process with the same PID' }));
  const script = `
    import { appendFile } from 'node:fs/promises';
    import { join } from 'node:path';
    import { setTimeout } from 'node:timers/promises';
    import { footageIndex } from ${JSON.stringify(new URL('../footage-index.mjs', import.meta.url).href)};
    const [root, file, mode] = process.argv.slice(1);
    const result = await footageIndex(root, { source: file, agent: mode === 'describe' }, {
      listen: async () => {
        await appendFile(join(root, 'transcribed'), 'x');
        await setTimeout(700);
        return [{text: 'Pricing.', start: 1, end: 2}];
      },
      openVision: async () => ({ detect: async () => ({ faces: [], person: false }), close: async () => {} }),
      ask: async (_, accept) => ({ value: accept('[{"id":1,"description":"Black slate."}]') }),
    });
    console.log(JSON.stringify(result));
  `;
  const run = (mode) => promisify(execFile)(process.execPath, ['--input-type=module', '-e', script, root, source, mode], { timeout: 45_000 });
  const pending = Promise.all([run('describe'), run('search')]);
  const [first, second] = (await pending).map(({ stdout }) => JSON.parse(stdout));
  assert.equal(await readFile(join(root, 'transcribed'), 'utf8'), 'x');
  assert.equal([first.files[0].cached, second.files[0].cached].filter(Boolean).length, 1);
  const cached = await footageIndex(root, { source, agent: false, query: 'slate' });
  assert.equal(cached.matches[0].description, 'Black slate.');
  assert.equal(cached.files[0].undescribed, 2);
});

test('description budget starts after media preparation and later runs fill the remaining batches', { skip: !hasFfmpeg }, async (t) => {
  const root = await fixture(t, false);
  const media = await recording(root, source);
  const dir = join(media.dir, 'frames-fixture');
  await mkdir(dir);
  const frame = join(dir, 'frame.jpg');
  await writeFile(frame, '');
  const sheets = Array.from({ length: 4 }, (_, i) => join(dir, `sheet-${i}.jpg`));
  for (const sheet of sheets) await writeFile(sheet, '');
  const shots = Array.from({ length: 48 }, (_, i) => ({
    in: i, out: i + 1, keyframe: relative(root, frame),
    contactSheet: relative(root, sheets[Math.floor(i / 12)]), ...(i ? { faces: [] } : {}),
  }));
  await saveCache(join(media.dir, 'shots.json'), shots);
  let calls = 0;
  const progress = [];
  const options = {
    agentBudgetMs: 30, maxAgentBatches: 1,
    progress: (event) => progress.push(event),
    openVision: async () => {
      await delay(100);
      return { detect: async () => ({ faces: [] }), close: async () => {} };
    },
    ask: async (prompt, accept, { signal }) => {
      calls++;
      assert.equal(signal.aborted, false);
      const ids = prompt.split('printed numbers: ').at(-1).slice(0, -1).split(', ').map(Number);
      return { value: accept(JSON.stringify(ids.map((id) => ({ id, description: `Shot ${id}` })))) };
    },
  };
  const first = await footageIndex(root, { source }, options);
  assert.equal(calls, 1);
  assert.equal(first.files[0].described, 36);
  assert.equal(first.undescribed, 12);
  assert.match(first.files[0].warnings[0], /batch limit/);
  assert.ok(progress.some(({ message }) => message === '36 described, 12 undescribed'));
  const second = await footageIndex(root, { source }, options);
  assert.equal(calls, 2);
  assert.equal(second.undescribed, 0);
  assert.equal(second.files[0].described, 48);
});

test('ffmpeg rejects stalled work with an idle timeout', { skip: !hasFfmpeg }, async () => {
  await assert.rejects(ffmpeg(['-re', '-f', 'lavfi', '-i', 'color=size=32x32:duration=10', '-f', 'null', '-'],
    { idleMs: 120 }), /stopped reporting progress/);
});

test('moment candidates never end at a hesitation or cut across neighbouring speech', () => {
  const transcript = [
    ...sentence(0.2, 1.2, 'We could maybe'),
    ...sentence(2.2, 3.2, 'Figure out the cost.'),
    ...sentence(3.1, 4.2, 'Here is the result.'),
    ...sentence(5.0, 6.3, 'It went up ten percent.'),
  ];
  const candidates = momentCandidates(transcript, [], { min: 1, max: 7 });
  assert.ok(candidates.some((candidate) => candidate.in === 2.2 && candidate.out === 4.2 && candidate.startsAtPause));
  assert.ok(candidates.every((candidate) => ![1.2, 3.2].includes(candidate.out) && candidate.in !== 3.1));
});

test('two hours of dense sentences keep at most four compact candidates per opening', (t) => {
  const length = 7200;
  const transcript = Array.from({ length }, (_, i) => sentence(i, i + 0.8, 'Here is the real cost.')).flat();
  const voice = Array.from({ length }, (_, i) => ({ loudness: -18 - i % 7, pitch: [75, 79, 85, 89, 92] }));
  const start = performance.now();
  const candidates = momentCandidates(transcript, voice, { min: 20, max: 180, query: 'pricing' });
  const elapsed = performance.now() - start;
  assert.ok(candidates.length > length && candidates.length <= length * 4);
  assert.ok(candidates.every(({ first, last, text }) => Number.isInteger(first) && Number.isInteger(last) && text === undefined));
  assert.ok(elapsed < 6000, `candidate generation took ${elapsed.toFixed(0)} ms`);
  t.diagnostic(`${candidates.length} candidates in ${elapsed.toFixed(0)} ms`);
});

test('moments keep the earliest ending of each opening, so as many as asked fit when they can', () => {
  /* thirty-three one-second sentences: three disjoint moments of at least 10 s just fit, and must be found */
  const words = Array.from({ length: 33 }, (_, i) => ({ text: `Line ${i + 1}.`, start: i + 0.05, end: i + 0.9 }));
  const candidates = momentCandidates(words, [], { min: 10, max: 30, query: '' });
  const chosen = chooseMoments(candidates, 3).sort((a, b) => a.in - b.in);
  assert.equal(chosen.length, 3);
  for (const clip of chosen) assert.ok(clip.out - clip.in >= 10 - 1e-6);
  for (let i = 1; i < chosen.length; i++) assert.ok(chosen[i].in >= chosen[i - 1].out - 1e-6);
});
