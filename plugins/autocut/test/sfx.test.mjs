// Auto Cut's Sound effects setting: off unless the person turns it on; on, it places the edit's effects after the cut,
// again when the cut changes, and off takes them away.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_MODULES, effectsStage } from '../edit.mjs';
import { RECIPES } from '../recipes.mjs';

const filmSpy = () => {
  const calls = [];
  return { calls, film: { autoSfx: async (_root, input) => { calls.push(input); return { cues: [] }; } } };
};

test('sound effects are off by default and in every recipe', () => {
  assert.deepEqual(DEFAULT_MODULES.sfx, { on: false });
  for (const recipe of Object.values(RECIPES)) assert.notEqual(recipe.modules.sfx?.on, true);
});

test('the effects stage runs only when asked: on places, a recut places again, off removes, never otherwise', async () => {
  const off = { sfx: { on: false } }, on = { sfx: { on: true } };
  const steps = [];
  const progress = (p) => steps.push(`${p.step}:${p.status}`);
  let spy = filmSpy();
  assert.equal(await effectsStage('/x', spy.film, off, off, { progress, recut: true }), null);
  assert.deepEqual(spy.calls, []);
  assert.deepEqual(steps, []);
  spy = filmSpy();
  await effectsStage('/x', spy.film, off, on, { progress });
  assert.deepEqual(spy.calls, [{}]);
  spy = filmSpy();
  await effectsStage('/x', spy.film, on, on, { progress });
  assert.deepEqual(spy.calls, [], 'a look change leaves them be');
  await effectsStage('/x', spy.film, on, on, { progress, recut: true });
  assert.deepEqual(spy.calls, [{}], 'a new cut places them again');
  spy = filmSpy();
  await effectsStage('/x', spy.film, on, off, { progress });
  assert.deepEqual(spy.calls, [{ remove: true }]);
  const failing = { autoSfx: async () => { throw new Error('no sounds'); } };
  assert.equal(await effectsStage('/x', failing, off, on, { progress }), null, 'a failure leaves the cut as it is');
  assert.equal(steps.at(-1), 'sfx:error');
});
