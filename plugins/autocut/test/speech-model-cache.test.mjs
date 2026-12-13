import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readVtt, cuePlain } from 'promptcut/kernel/webvtt';
import * as film from '../../film/index.mjs';
import { makeCaptions } from '../track-speech.mjs';
import { recordingSpeech } from '../recordings.mjs';
import { SAMPLE_RATE, speechModelKey } from '../speech.mjs';

/* A pretend speech model: `true` answers `--help`, so the CLI is found; the model is a small file of our own. Nothing
   is ever run with it here. */
async function fakeModel(t) {
  const dir = await mkdtemp(join(tmpdir(), 'pc-model-key-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const saved = [process.env.PROMPTCUT_WHISPER_CLI, process.env.PROMPTCUT_WHISPER_MODEL];
  t.after(() => {
    for (const [k, v] of [['PROMPTCUT_WHISPER_CLI', saved[0]], ['PROMPTCUT_WHISPER_MODEL', saved[1]]]) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  });
  const a = join(dir, 'a.bin'), b = join(dir, 'b.bin');
  await writeFile(a, 'model a');
  await writeFile(b, 'model b');
  process.env.PROMPTCUT_WHISPER_CLI = '/usr/bin/true';
  process.env.PROMPTCUT_WHISPER_MODEL = a;
  return { dir, a, b, use: (file) => { process.env.PROMPTCUT_WHISPER_MODEL = file; } };
}

/* every clip says one word, at 0.2–0.5 s of whatever audio it is given; `keys` are the names the audio was heard under */
function stub() {
  const keys = [];
  return {
    keys,
    read: async (src, from, length) => ({ pcm: new Int16Array(Math.round(length * SAMPLE_RATE)), quiet: [] }),
    listen: async (pcm, { key } = {}) => { keys.push(key); return [{ text: 'hello', start: 0.2, end: 0.5 }]; },
  };
}

async function project(t, html) {
  const root = await mkdtemp(join(tmpdir(), 'pc-silent-speed-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  if (html) await writeFile(join(root, 'film.html'), html);
  return root;
}
const page = (sections) => `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=1920, height=1080"></head><body>
${sections}
</body></html>`;
const words = async (root, src) => readVtt(await readFile(join(root, src), 'utf8')).cues.map((c) => cuePlain(c.text)).join(' ').split(/\s+/);

test('a sped-up or reversed clip no one hears does not stop captions', async (t) => {
  const root = await project(t);
  const w = stub();
  const clips = [
    { id: 'talk', src: 'a.mp4', time: [0, 2] },
    { id: 'fast-muted', src: 'a.mp4', at: 2, time: [0, 4], speed: 2, volume: 0 },
    { id: 'fast-off', src: 'a.mp4', at: 4, time: [0, 4], speed: 2, disabled: true },
    { id: 'back-muted', src: 'a.mp4', at: 6, time: [0, 2], reverse: true, volume: 0 },
  ];
  const src = await makeCaptions(root, film, clips, 'quiet', new AbortController().signal, w);
  assert.deepEqual(await words(root, src), ['hello']);
  /* a sped-up clip that is heard is still refused, as before */
  await assert.rejects(makeCaptions(root, film, [{ id: 'fast', src: 'a.mp4', time: [0, 4], speed: 2 }], 'quiet', new AbortController().signal, stub()),
    { message: 'Use normal-speed video for speech edits.' });
});

test('clips on a muted or hidden track are not heard, sped up or not', async (t) => {
  for (const flag of ['muted', 'hidden']) {
    const root = await project(t, page(`<section title="Main" ${flag}>
<video id="fast" src="a.mp4#t=0,4" speed="2"></video>
<video id="plain" src="a.mp4#t=0,2" at="2"></video>
</section>`));
    const { value } = await film.readProjectFilm(root);
    assert.equal(value.tracks[0][flag], true, `the fixture's track is ${flag}`);
    const clips = value.tracks[0].clips;
    const w = stub();
    await assert.rejects(makeCaptions(root, film, clips, 'quiet', new AbortController().signal, w), { message: 'No speech was found on the main track.' });
    assert.equal(w.keys.length, 0);
  }
  /* the same clips on a track that sounds: heard, and the sped-up one refused as before */
  const root = await project(t, page(`<section title="Main">
<video id="plain" src="a.mp4#t=0,2"></video>
</section>
<section muted><video id="other" src="a.mp4#t=0,4" speed="2" at="2"></video></section>`));
  const { value } = await film.readProjectFilm(root);
  const main = value.tracks.find((tr) => !tr.muted).clips;
  const src = await makeCaptions(root, film, main, 'quiet', new AbortController().signal, stub());
  assert.deepEqual(await words(root, src), ['hello']);
});

test('the speech model key follows the chosen model and its file, cheaply', async (t) => {
  const m = await fakeModel(t);
  const first = await speechModelKey();
  assert.match(first, /^native:/);
  m.use(m.dir + '/./a.bin');
  assert.equal(await speechModelKey(), first, 'an equivalent path must reuse the same transcript');
  assert.equal(await speechModelKey(), first);
  m.use(m.b);
  const other = await speechModelKey();
  assert.notEqual(other, first);
  m.use(m.a);
  await writeFile(m.a, 'model a, updated');
  await utimes(m.a, new Date(), new Date(Date.now() + 5000));
  assert.notEqual(await speechModelKey(), first);
});

test('caption hearing names its audio by the speech model too', async (t) => {
  const m = await fakeModel(t);
  const root = await project(t);
  await writeFile(join(root, 'a.mp4'), 'not really a video');
  const clips = [{ id: 'talk', src: 'a.mp4', time: [0, 2] }];
  const w = stub();
  await makeCaptions(root, film, clips, 'quiet', new AbortController().signal, w);
  await makeCaptions(root, film, clips, 'quiet', new AbortController().signal, w);
  m.use(m.b);
  await makeCaptions(root, film, clips, 'quiet', new AbortController().signal, w);
  assert.equal(w.keys.length, 3);
  assert.ok(w.keys.every(Boolean));
  assert.equal(w.keys[0], w.keys[1]);
  assert.notEqual(w.keys[1], w.keys[2]);
});

test('speech.json is reused for the same model and heard again for another (or for none named)', async (t) => {
  const m = await fakeModel(t);
  const dir = await mkdtemp(join(tmpdir(), 'pc-recording-speech-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'speech.json');
  let facts = 0;
  /* a recording with no sound: when the cache is not used, its facts are read and nothing is heard */
  const media = { root: dir, path: 'a.mp4', file: join(dir, 'a.mp4'), dir, facts: async () => (facts++, { audio: false, duration: 1 }) };
  const cached = { words: [{ text: 'old', start: 0, end: 0.3 }], voice: [] };

  await writeFile(file, JSON.stringify({ ...cached, model: await speechModelKey() }));
  assert.deepEqual((await recordingSpeech(media)).words, cached.words);
  assert.equal(facts, 0);

  m.use(m.b);
  assert.deepEqual(await recordingSpeech(media), { words: [], voice: [] });
  assert.equal(facts, 1);

  /* written before models were named: heard again once */
  await writeFile(file, JSON.stringify(cached));
  assert.deepEqual(await recordingSpeech(media), { words: [], voice: [] });
  assert.equal(facts, 2);
});
