import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LEGACY_BRAND, currentConversation, exposeLegacyHost, legacyHeader, readAppHeader, readEnv, readKeptValue } from './brand-compat.mjs';
import { chainOf } from './color/chain.mjs';

test('old environment settings and headers work and current values take precedence', () => {
  const env = { [`${LEGACY_BRAND.toUpperCase()}_PORT`]: '4710' };
  assert.equal(readEnv('PROMPTCUT_PORT', env), '4710');
  assert.equal(readEnv('PROMPTCUT_PORT', { ...env, PROMPTCUT_PORT: '4720' }), '4720');
  const headers = { [legacyHeader('x-promptcut-project')]: 'first' };
  assert.equal(readAppHeader(headers, 'project'), 'first');
  assert.equal(readAppHeader({ ...headers, 'x-promptcut-project': 'second' }, 'project'), 'second');
});

test('layouts, recipes and library storage migrate on read', () => {
  const keys = ['workspaces.v3', 'recipes.v1', 'library.view'];
  const items = new Map(keys.map((key) => [`${LEGACY_BRAND}.${key}`, JSON.stringify({ key })]));
  const storage = {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => items.set(key, value),
    removeItem: (key) => items.delete(key),
  };
  for (const key of keys) {
    const current = `promptcut.${key}`;
    assert.deepEqual(JSON.parse(readKeptValue(storage, current)), { key });
    assert.equal(items.get(current), JSON.stringify({ key }));
    assert.equal(items.has(`${LEGACY_BRAND}.${key}`), false);
  }
  const oldKey = `${LEGACY_BRAND}.recipes.v1`;
  items.set(oldKey, 'older');
  assert.equal(readKeptValue(storage, 'promptcut.recipes.v1'), items.get('promptcut.recipes.v1'));
  assert.equal(items.has(oldKey), false);
  items.set(oldKey, 'legacy only');
  items.delete('promptcut.recipes.v1');
  assert.equal(readKeptValue({ ...storage, setItem: () => { throw new Error('quota'); } }, 'promptcut.recipes.v1'), 'legacy only');
  assert.equal(items.get(oldKey), 'legacy only');
});

test('old agent conversation options and resume identifiers remain readable', () => {
  const legacy = { agent: LEGACY_BRAND, agentSessions: { [LEGACY_BRAND]: 'session' }, agentPrefs: { [LEGACY_BRAND]: { effort: 'high' } } };
  assert.deepEqual(currentConversation(legacy), { agent: 'promptcut', agentSessions: { promptcut: 'session' }, agentPrefs: { promptcut: { effort: 'high' } } });
});

test('the old host property points to the current host and is read only', () => {
  const page = {};
  const host = { version: 1 };
  exposeLegacyHost(page, host);
  const alias = `${LEGACY_BRAND}Host`;
  assert.strictEqual(page[alias], host);
  assert.throws(() => { page[alias] = {}; }, TypeError);
});

test('a saved LUT still resolves through the legacy style property', () => {
  assert.deepEqual(chainOf('--of-lut: url(looks/warm.cube)'), ['looks/warm.cube']);
});
