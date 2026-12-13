import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { findWhisperCli } from './whisper-cli.mjs';

test('prefers the bundled CLI and falls back to PATH when it cannot run', { skip: process.platform === 'win32' }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'promptcut-whisper-cli-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bundle = join(dir, 'bundled whisper-cli');
  await writeFile(bundle, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  await writeFile(join(dir, 'whisper-cli'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const { PATH, PROMPTCUT_WHISPER_CLI } = process.env;
  t.after(() => {
    process.env.PATH = PATH;
    if (PROMPTCUT_WHISPER_CLI === undefined) delete process.env.PROMPTCUT_WHISPER_CLI;
    else process.env.PROMPTCUT_WHISPER_CLI = PROMPTCUT_WHISPER_CLI;
  });
  process.env.PATH = dir;
  process.env.PROMPTCUT_WHISPER_CLI = bundle;

  assert.equal(await findWhisperCli(), bundle);
  await writeFile(bundle, '#!/bin/sh\nexit 1\n');
  assert.equal(await findWhisperCli(), 'whisper-cli');
  await writeFile(bundle, '#!/bin/sh\nexit 0\n');
  assert.equal(await findWhisperCli(), bundle);
  await rm(bundle);
  assert.equal(await findWhisperCli(), 'whisper-cli');
});
