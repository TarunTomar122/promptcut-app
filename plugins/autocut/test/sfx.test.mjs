// Auto Cut's Sound effects setting: off unless the person turns it on; on, it places the edit's effects after the cut,
// again when the cut changes, and off takes them away.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DEFAULT_MODULES, effectsStage } from '../edit.mjs';
import { RECIPES } from '../recipes.mjs';
import routes from '../server.mjs';

/* the film: a cut ('cut', and a piece it owns) from 10 s to 17 s, and another clip elsewhere */
const FILM = { tracks: [{ clips: [{ id: 'other', src: 'b.mp4', at: 0, time: [0, 5] }, { id: 'cut', src: 'a.mp4', at: 10, time: [0, 4] },
  { id: 'cut-2', src: 'a.mp4', at: 14, time: [5, 8], attrs: { 'data-promptcut-owner': 'cut' } }] }] };
/* the film plugin's autoSfx as Auto Cut calls it: on the film value, which it gives back changed */
const filmSpy = () => {
  const calls = [];
  return { calls, film: { autoSfx: async (_root, { value, ...input }) => { calls.push(input); return { value: { ...value, effects: true } }; } } };
};
const SCOPE = { owner: 'cut', start: 10, end: 17 };

test('sound effects are off by default and in every recipe', () => {
  assert.deepEqual(DEFAULT_MODULES.sfx, { on: false });
  for (const recipe of Object.values(RECIPES)) assert.notEqual(recipe.modules.sfx?.on, true);
});

test('the effects stage runs only when asked, on the film before it is written: on places, a recut places again, off removes', async () => {
  const off = { sfx: { on: false } }, on = { sfx: { on: true } };
  const steps = [];
  const progress = (p) => steps.push(`${p.step}:${p.status}`);
  const at = { progress, clipId: 'cut' };
  let spy = filmSpy();
  assert.equal(await effectsStage('/x', spy.film, off, off, FILM, { ...at, recut: true }), FILM);
  assert.deepEqual(spy.calls, []);
  assert.deepEqual(steps, []);
  spy = filmSpy();
  assert.equal((await effectsStage('/x', spy.film, off, on, FILM, at)).effects, true, 'the film comes back with them, to be balanced and written');
  assert.deepEqual(spy.calls, [SCOPE]);
  spy = filmSpy();
  assert.equal(await effectsStage('/x', spy.film, on, on, FILM, at), FILM);
  assert.deepEqual(spy.calls, [], 'a look change leaves them be');
  await effectsStage('/x', spy.film, on, on, FILM, { ...at, recut: true });
  assert.deepEqual(spy.calls, [SCOPE], 'a new cut places them again');
  spy = filmSpy();
  await effectsStage('/x', spy.film, on, off, FILM, at);
  assert.deepEqual(spy.calls, [{ ...SCOPE, remove: true }], 'off takes away only this cut\'s own, over its own stretch');
  const failing = { autoSfx: async () => { throw new Error('no sounds'); } };
  assert.equal(await effectsStage('/x', failing, off, on, FILM, at), FILM, 'a failure leaves the film as it is');
  assert.equal(steps.at(-1), 'sfx:error');
});

test('Studio may turn Sound effects on: the apply and modules routes take it, and refuse a wrong value', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'promptcut-autocut-sfx-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'film.html'), '<!doctype html><html><head></head><body></body></html>\n');
  const endpoints = routes({ project: async () => ({ path: root }), emit: () => {} });
  const res = { once() {}, writableEnded: false };
  const call = (route, body) => endpoints[route]({ params: { id: 'scratch' }, req: [Buffer.from(JSON.stringify(body))], res });
  for (const route of ['POST /projects/:id/apply', 'PUT /projects/:id/modules']) {
    /* valid: it goes past the check (and stops later, on a film with no clip to cut) */
    const passed = await call(route, { modules: { sfx: { on: true } } }).then(() => null, (error) => error);
    assert.doesNotMatch(String(passed?.message), /modules\.sfx|may have/, `${route}: ${passed?.message}`);
    await assert.rejects(call(route, { modules: { sfx: { on: 'yes' } } }), /sfx/);
    await assert.rejects(call(route, { modules: { sfx: { on: true, loud: 1 } } }), /may have/);
  }
});
