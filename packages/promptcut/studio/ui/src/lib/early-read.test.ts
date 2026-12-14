import { test } from 'node:test';
import assert from 'node:assert/strict';
import { earlyProject } from './early-read.ts';

test('only the matching project can take the initial read, and only once', async (t) => {
  const answer = Promise.resolve(new Response('first project'));
  Object.defineProperty(globalThis, 'window', {
    configurable: true, value: { __promptcutEarly: { project: { id: 'first', answer } } },
  });
  t.after(() => { Reflect.deleteProperty(globalThis, 'window'); });
  assert.equal(earlyProject('other'), null);
  assert.equal(await earlyProject('first'), await answer);
  assert.equal(earlyProject('first'), null);
});

test('a stalled initial project request respects the caller’s timeout', async (t) => {
  const project = { id: 'first', answer: new Promise<Response>(() => {}) };
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { __promptcutEarly: { project } } });
  t.after(() => { Reflect.deleteProperty(globalThis, 'window'); });
  const controller = new AbortController();
  const result = earlyProject('first', controller.signal);
  assert.ok(result);
  controller.abort(new DOMException('Opening timed out', 'TimeoutError'));
  await assert.rejects(result, { name: 'TimeoutError' });
  assert.equal(earlyProject('first'), null);
});
