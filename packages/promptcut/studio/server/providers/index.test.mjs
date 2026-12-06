import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chooseProvider, listProviders, servicesReady } from './index.mjs';

await servicesReady();
const settings = { keys: {}, use: {}, model: {} };
const id = async (promise) => (await promise)?.id ?? null;

test('the bundled catalog has no third-party provider plugins', () => {
  assert.deepEqual(listProviders().map((provider) => provider.id), ['promptcut', 'local']);
});

test('public media acquisition requires no key', async () => {
  assert.equal(await id(chooseProvider('image-search', { settings })), 'openverse');
  assert.equal(await id(chooseProvider('video-search', { settings })), 'commons');
  assert.equal(await id(chooseProvider('gif-search', { settings })), 'openverse');
  assert.equal(await id(chooseProvider('gif-search', { via: 'commons', settings })), 'commons');
  await assert.rejects(chooseProvider('video-search', { via: 'openverse', settings }), /does not do video-search/);
});

test('settings saved for an absent provider do not prevent public media search', async () => {
  const previous = { keys: { retired: 'old-key' }, use: { 'image-search': 'retired' }, model: {} };
  assert.equal(await id(chooseProvider('image-search', { settings: previous })), 'openverse');
  await assert.rejects(chooseProvider('image-search', { via: 'retired', settings: previous }), /no provider "retired"/);
});
