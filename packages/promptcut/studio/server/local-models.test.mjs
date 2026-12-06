import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { modelEntries, modelState, setModelOn } from '../../src/local-models.mjs';

test('local models appear only when all their files are available, and can be disabled', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'pc-model-library-'));
  const variables = ['PROMPTCUT_BUILT_IN_LIBRARY', 'PROMPTCUT_LIBRARY_CACHE'];
  const previous = variables.map((key) => process.env[key]);
  t.after(() => {
    for (const [i, key] of variables.entries()) {
      if (previous[i] === undefined) delete process.env[key];
      else process.env[key] = previous[i];
    }
    rmSync(root, { recursive: true, force: true });
  });
  process.env.PROMPTCUT_BUILT_IN_LIBRARY = root;
  process.env.PROMPTCUT_LIBRARY_CACHE = join(root, 'cache');
  mkdirSync(join(root, 'models'));
  writeFileSync(join(root, 'local-models.json'), JSON.stringify({ models: [
    { id: 'whisper-small', files: [{ path: 'models/whisper.onnx', bytes: 3, sha256: 'example' }] },
  ] }));
  assert.deepEqual(modelEntries(), []);
  writeFileSync(join(root, 'models/whisper.onnx'), 'abc');
  const [model] = modelEntries();
  assert.equal(model.id, 'whisper-small');
  assert.equal(modelState(model), 'ready');
  setModelOn(false, model);
  assert.equal(modelState(model), 'off');
  setModelOn(true, model);
  assert.equal(modelState(model), 'ready');
});
