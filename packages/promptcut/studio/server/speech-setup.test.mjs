import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { localSpeech } from './providers/local.mjs';
import { downloadWhisperModel, speechSetupRoute } from './speech-setup.mjs';

function setEnv(t, key, value) {
  const before = process.env[key];
  t.after(() => {
    if (before === undefined) delete process.env[key];
    else process.env[key] = before;
  });
  process.env[key] = value;
}

test('macOS setup can skip speech when there is no working CLI or local model', { skip: process.platform !== 'darwin' }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'promptcut-missing-speech-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  setEnv(t, 'PROMPTCUT_BUILT_IN_LIBRARY', dir);
  setEnv(t, 'PROMPTCUT_LIBRARY_CACHE', join(dir, 'cache'));
  await writeFile(join(dir, 'local-models.json'), JSON.stringify({ models: [{
    id: 'whisper-small', files: [{ path: 'models/model.bin', bytes: 100, sha256: 'example' }],
  }] }));

  for (const method of ['GET', 'POST']) {
    let status;
    let body;
    await speechSetupRoute({ method }, {
      writeHead: (code) => { status = code; },
      end: (text) => { body = JSON.parse(text); },
    }, [], async () => null);
    assert.equal(status, 200);
    assert.deepEqual(body, { missingTool: true });
  }
  assert.throws(() => localSpeech(join(dir, 'samples.f32')), /Speech isn’t set up/);
  assert.deepEqual(await readdir(dir), ['local-models.json']);
});

test('macOS setup offers an installed local speech model even when the CLI is missing', { skip: process.platform !== 'darwin' }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'promptcut-installed-speech-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  setEnv(t, 'PROMPTCUT_BUILT_IN_LIBRARY', dir);
  setEnv(t, 'PROMPTCUT_LIBRARY_CACHE', join(dir, 'cache'));
  const bytes = Buffer.alloc(100, 1);
  await writeFile(join(dir, 'local-models.json'), JSON.stringify({ models: [{
    id: 'whisper-small', files: [{ path: 'models/model.bin', bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }],
  }] }));
  const { mkdir } = await import('node:fs/promises');
  await mkdir(join(dir, 'models'), { recursive: true });
  await writeFile(join(dir, 'models', 'model.bin'), bytes);
  /* installed, but turned off: the case an upgrading person has */
  const { modelEntries, setModelOn } = await import('../../src/local-models.mjs');
  setModelOn(false, modelEntries().find((m) => m.id === 'whisper-small'));
  let body;
  await speechSetupRoute({ method: 'GET' }, { writeHead: () => {}, end: (text) => { body = JSON.parse(text); } }, [], async () => null);
  assert.notEqual(body.missingTool, true, 'an installed model is offered, not the Homebrew line');
  assert.equal(body.installed, true);
});

test('speech download reports bytes, checks integrity, and publishes only a complete model', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'promptcut-speech-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const target = join(dir, 'ggml-large-v3-turbo.bin');
  const body = Buffer.from('fake model data');
  const server = createServer((_req, res) => res.end(body));
  t.after(() => server.close());
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const model = {
    url: `http://127.0.0.1:${server.address().port}/model`,
    bytes: body.length,
    sha256: createHash('sha256').update(body).digest('hex'),
  };

  await writeFile(target, 'existing file');
  await assert.rejects(downloadWhisperModel(target, { ...model, sha256: 'wrong' }, () => {}), /checksum/);
  await assert.rejects(downloadWhisperModel(target, { ...model, bytes: body.length + 1 }, () => {}), /Incomplete/);
  assert.equal(await readFile(target, 'utf8'), 'existing file');
  assert.deepEqual(await readdir(dir), ['ggml-large-v3-turbo.bin']);

  const bytes = [];
  await downloadWhisperModel(target, model, (received) => bytes.push(received));
  assert.equal(bytes.at(-1), body.length);
  assert.deepEqual(await readFile(target), body);
});

test('a speech transfer that stops sending bytes leaves the old model intact and can be retried', { timeout: 5000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'promptcut-speech-stalled-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const target = join(dir, 'model.bin');
  await writeFile(target, 'old');
  const data = Buffer.from('complete');
  let attempts = 0;
  const server = createServer((_req, res) => {
    if (++attempts === 1) res.write(data.subarray(0, 3));
    else res.end(data);
  });
  t.after(() => { server.close(); server.closeAllConnections(); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const model = { url: 'http://127.0.0.1:' + server.address().port + '/model', bytes: data.length, sha256: createHash('sha256').update(data).digest('hex') };
  let got = 0;
  await assert.rejects(downloadWhisperModel(target, model, n => { got = n; }, { stallMs: 300 }), /timed out/);
  assert.equal(got, 3);
  assert.equal(attempts, 1);
  assert.equal(await readFile(target, 'utf8'), 'old');
  assert.deepEqual(await readdir(dir), ['model.bin']);
  await downloadWhisperModel(target, model, () => {});
  assert.deepEqual(await readFile(target), data);
});

test('Auto Cut and Setup look in the shared model folder before the build’s own home', async (t) => {
  const { mkdir } = await import('node:fs/promises');
  const { sharedWhisperModel, whisperModel } = await import('../../src/whisper-cli.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'promptcut-model-homes-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  setEnv(t, 'PROMPTCUT_HOME', join(dir, 'dev'));
  setEnv(t, 'PROMPTCUT_SHARED_HOME', join(dir, 'shared'));
  setEnv(t, 'PROMPTCUT_WHISPER_MODEL', join(dir, 'missing'));
  const devModels = join(process.env.PROMPTCUT_HOME, 'models');
  const sharedModels = join(process.env.PROMPTCUT_SHARED_HOME, 'models');
  await mkdir(devModels, { recursive: true });
  await mkdir(sharedModels, { recursive: true });
  const devModel = join(devModels, 'ggml-large-v3-turbo.bin');
  await writeFile(devModel, 'dev');
  assert.equal(whisperModel(), devModel);
  const sharedModel = sharedWhisperModel();
  assert.equal(sharedModel, join(sharedModels, 'ggml-large-v3-turbo-q8_0.bin'));
  await writeFile(sharedModel, 'shared');
  assert.equal(whisperModel(), sharedModel);
});

test('Captions can use the native model installed after an initial failure, without a restart', { skip: process.platform === 'win32' }, async (t) => {
  const { mkdir } = await import('node:fs/promises');
  const { spawnSync } = await import('node:child_process');
  const { subtitleTranscriber } = await import('./get.mjs');
  const { readTranscript } = await import('./transcripts.mjs');
  const { chooseProvider } = await import('./providers/index.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'promptcut-caption-setup-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const key of ['HOME', 'PROMPTCUT_HOME', 'PROMPTCUT_SHARED_HOME', 'PROMPTCUT_LIBRARY_CACHE']) {
    setEnv(t, key, join(dir, key));
  }
  const cli = join(dir, 'stub whisper-cli');
  const model = join(dir, 'ggml-large-v3-turbo.bin');
  setEnv(t, 'PROMPTCUT_WHISPER_CLI', cli);
  setEnv(t, 'PROMPTCUT_WHISPER_MODEL', model);
  await writeFile(cli, `#!/bin/sh
[ "$1" = "--help" ] && exit 0
[ "$1" = "-m" ] && [ "$2" = "$PROMPTCUT_WHISPER_MODEL" ] || exit 1
[ "$3" = "-f" ] && [ -s "$4" ] || exit 2
while [ "$#" -gt 1 ]; do
  if [ "$1" = "-of" ]; then
    echo '{"transcription":[{"tokens":[{"text":" One","offsets":{"from":100,"to":320}},{"text":" two","offsets":{"from":400,"to":650}}]}]}' > "$2.json"
    exit 0
  fi
  shift
done
exit 3
`, { mode: 0o755 });
  const src = 'assets/take.wav';
  await mkdir(join(dir, 'assets'));
  const audio = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono', '-t', '1', join(dir, src)]);
  if (audio.error?.code === 'ENOENT') return t.skip('Requires FFmpeg');
  assert.equal(audio.status, 0, String(audio.stderr));

  const transcribe = await subtitleTranscriber();
  const signal = new AbortController().signal;
  await assert.rejects(transcribe(dir, src, signal), { code: 'not-connected' });
  await writeFile(model, 'installed');
  let setup;
  await speechSetupRoute({ method: 'GET' }, { writeHead() {}, end(body) { setup = JSON.parse(body); } }, []);
  assert.equal(setup.ready, true);
  assert.equal(await chooseProvider('asr', { settings: { use: { asr: '' }, models: {} } }), null, 'respect an explicit off choice');
  await transcribe(dir, src, signal);
  const transcript = await readTranscript(dir, src);
  assert.equal(transcript.lines[0].text, 'One two');
  assert.equal(transcript.lines[0].startMs, 100);
  assert.equal(transcript.lines[0].endMs, 1000); // final cue holds until the source ends
  assert.ok(transcript.lines[0].marks?.some(mark => mark.startMs === 400));
  await rm(model);
  await assert.rejects(transcribe(dir, src, signal), { code: 'not-connected' });
});
