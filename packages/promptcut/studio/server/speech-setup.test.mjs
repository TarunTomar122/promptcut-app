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
