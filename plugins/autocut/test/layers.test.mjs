import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compile, parseCube } from 'promptcut/color';
import { mixCube } from '../layers.mjs';

test('a partial-strength cube evaluates the identity on the original input even with a custom domain', () => {
  const base = parseCube('DOMAIN_MIN .25 .25 .25\nDOMAIN_MAX .75 .75 .75\nLUT_1D_SIZE 2\n0 0 0\n1 1 1\n');
  const grade = compile(parseCube(mixCube(base, 0.5)));
  const out = [0, 0, 0];
  grade(0.25, 0.5, 0.75, out);
  assert.deepEqual(out, [0.125, 0.5, 0.875]);
});
