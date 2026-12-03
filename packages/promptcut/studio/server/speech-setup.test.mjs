import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { downloadWhisperModel } from './speech-setup.mjs';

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
  const saved = new Map(['PROMPTCUT_HOME', 'PROMPTCUT_SHARED_HOME', 'PROMPTCUT_WHISPER_MODEL'].map((name) => [name, process.env[name]]));
  t.after(async () => {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await rm(dir, { recursive: true, force: true });
  });
  process.env.PROMPTCUT_HOME = join(dir, 'dev');
  process.env.PROMPTCUT_SHARED_HOME = join(dir, 'shared');
  process.env.PROMPTCUT_WHISPER_MODEL = join(dir, 'missing');
  const devModels = join(process.env.PROMPTCUT_HOME, 'models');
  const sharedModels = join(process.env.PROMPTCUT_SHARED_HOME, 'models');
  await mkdir(devModels, { recursive: true });
  await mkdir(sharedModels, { recursive: true });
  const devModel = join(devModels, 'ggml-large-v3-turbo.bin');
  await writeFile(devModel, 'dev');
  assert.equal(whisperModel(), devModel);
  const sharedModel = sharedWhisperModel();
  assert.equal(sharedModel, join(sharedModels, 'ggml-large-v3-turbo.bin'));
  await writeFile(sharedModel, 'shared');
  assert.equal(whisperModel(), sharedModel);
});
