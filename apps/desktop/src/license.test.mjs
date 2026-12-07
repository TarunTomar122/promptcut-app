import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CHECK_EVERY_MS, GRACE_MS, LICENSE_WORDS, createDodo, createLicense, licenseFile, maskKey } from './license.mjs';

const DAY = 24 * 60 * 60_000;
const KEY = 'PC-1234-5678-ABCD';

/** Dodo's license endpoints as a fetch: `answers[path]` is `[status, body]`, or 'offline' to throw like no network. */
function fakeDodo(answers) {
  const calls = [];
  const fetch = async (url, init) => {
    const path = new URL(url).pathname;
    calls.push({ url, path, body: JSON.parse(init.body) });
    const answer = answers[path];
    if (answer === 'offline' || !answer) throw new TypeError('fetch failed');
    const [status, body] = answer;
    return new Response(body == null ? null : JSON.stringify(body), { status });
  };
  return { fetch, calls };
}

function fixture(answers, { at = 1_000_000 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'license-'));
  const store = licenseFile({ file: join(dir, 'license.bin'), seal: (t) => Buffer.from(`sealed:${t}`), unseal: (b) => b.toString().replace(/^sealed:/, '') });
  const dodo = fakeDodo(answers);
  const clock = { now: at };
  const make = () => createLicense({ store, dodo: createDodo({ mode: 'test', fetch: dodo.fetch }), now: () => clock.now });
  return { dir, store, dodo, clock, make };
}

test('activate: Dodo’s test host, the Mac’s name, the key and instance kept sealed', async () => {
  const f = fixture({ '/licenses/activate': [201, { id: 'lki_abc', name: 'Mac' }] });
  const license = f.make();
  assert.deepEqual(license.state(), { locked: 'none', key: null });
  assert.deepEqual(await license.activate(`  ${KEY} `, 'Studio MacBook'), { ok: true });
  assert.equal(f.dodo.calls[0].url, 'https://test.dodopayments.com/licenses/activate');
  assert.deepEqual(f.dodo.calls[0].body, { license_key: KEY, name: 'Studio MacBook' });
  assert.deepEqual(license.state(), { locked: null, key: maskKey(KEY) });
  assert.deepEqual(license.credentials(), { key: KEY, instance: 'lki_abc' });
  assert.match(readFileSync(join(f.dir, 'license.bin'), 'utf8'), /^sealed:/);
  /* the next launch reads it back */
  assert.deepEqual(f.make().credentials(), { key: KEY, instance: 'lki_abc' });
});

test('activate refused: unknown, inactive, at its limit, offline; nothing kept', async () => {
  for (const [answer, reason] of [[[404, null], 'unknown'], [[403, null], 'inactive'], [[422, null], 'limit'], ['offline', 'offline'], [[500, null], 'offline']]) {
    const f = fixture({ '/licenses/activate': answer });
    const license = f.make();
    assert.deepEqual(await license.activate(KEY, 'Mac'), { ok: false, reason });
    assert.equal(license.state().locked, 'none');
    assert.equal(f.store.read(), null);
  }
});

test('validate ok: the instance is sent, and the next check is due 3 days later', async () => {
  const f = fixture({ '/licenses/activate': [201, { id: 'lki_abc' }], '/licenses/validate': [200, { valid: true }] });
  const license = f.make();
  await license.activate(KEY, 'Mac');
  assert.equal(license.due(), false);
  f.clock.now += CHECK_EVERY_MS;
  assert.equal(license.due(), true);
  assert.deepEqual(await license.check(), { ok: true });
  assert.deepEqual(f.dodo.calls.at(-1).body, { license_key: KEY, license_key_instance_id: 'lki_abc' });
  assert.equal(license.due(), false);
  assert.equal(license.state().locked, null);
});

test('offline within the grace period stays open; past it, locked; back online, open again', async () => {
  const answers = { '/licenses/activate': [201, { id: 'lki_abc' }], '/licenses/validate': 'offline' };
  const f = fixture(answers);
  await f.make().activate(KEY, 'Mac');
  f.clock.now += GRACE_MS - DAY;
  let license = f.make();
  assert.deepEqual(await license.check(), { ok: true, offline: true });
  assert.equal(license.state().locked, null);
  f.clock.now += 2 * DAY;
  license = f.make();
  assert.deepEqual(await license.check(), { ok: false, reason: 'grace' });
  assert.equal(license.credentials(), null);
  assert.equal(f.make().state().locked, 'grace', 'the next launch starts locked, before any check');
  /* nothing deleted: the key is still here and works once Dodo answers */
  assert.equal(f.store.read().key, KEY);
  answers['/licenses/validate'] = [200, { valid: true }];
  assert.deepEqual(await license.check(), { ok: true });
  assert.equal(license.state().locked, null);
});

test('revoked (valid: false, or the key gone) locks with a reason; the key is kept', async () => {
  for (const answer of [[200, { valid: false }], [404, null]]) {
    const f = fixture({ '/licenses/activate': [201, { id: 'lki_abc' }], '/licenses/validate': answer });
    const license = f.make();
    await license.activate(KEY, 'Mac');
    assert.deepEqual(await license.check(), { ok: false, reason: 'revoked' });
    assert.equal(license.state().locked, 'revoked');
    assert.equal(f.make().state().locked, 'revoked', 'the next launch starts locked');
    assert.equal(f.store.read().key, KEY);
  }
});

test('deactivate frees the instance on Dodo and forgets the key; offline, it keeps it', async () => {
  const answers = { '/licenses/activate': [201, { id: 'lki_abc' }], '/licenses/deactivate': 'offline' };
  const f = fixture(answers);
  const license = f.make();
  await license.activate(KEY, 'Mac');
  assert.deepEqual(await license.deactivate(), { ok: false, reason: 'offline' });
  assert.equal(f.store.read().key, KEY);
  answers['/licenses/deactivate'] = [200, null];
  assert.deepEqual(await license.deactivate(), { ok: true });
  assert.deepEqual(f.dodo.calls.at(-1).body, { license_key: KEY, license_key_instance_id: 'lki_abc' });
  assert.equal(f.store.read(), null);
  assert.equal(license.state().locked, 'none');
});

test('a key used on another Mac (one Mac a key) says where to free it', async () => {
  const license = fixture({ '/licenses/activate': [422, null] }).make();
  assert.deepEqual(await license.activate(KEY, 'Mac'), { ok: false, reason: 'limit' });
  assert.match(LICENSE_WORDS.limit.replaceAll('{name}', 'Promptcut'), /^This key is already used on another Mac\. Deactivate it there \(Promptcut → License… → Deactivate this Mac\), or contact support\.$/);
});

test('a key for another product of the business is refused, and its activation given back', async () => {
  const answers = { '/licenses/activate': [201, { id: 'lki_x', business_id: 'bus_1', product: { product_id: 'pdt_other' } }], '/licenses/deactivate': [200, null] };
  const f = fixture(answers);
  const make = (ids) => createLicense({ store: f.store, dodo: createDodo({ mode: 'live', ...ids, fetch: f.dodo.fetch }) });
  assert.deepEqual(await make({ productId: 'pdt_promptcut', businessId: 'bus_1' }).activate(KEY, 'Mac'), { ok: false, reason: 'product' });
  assert.deepEqual(f.dodo.calls.at(-1), { url: 'https://live.dodopayments.com/licenses/deactivate', path: '/licenses/deactivate', body: { license_key: KEY, license_key_instance_id: 'lki_x' } });
  assert.equal(f.store.read(), null);
  answers['/licenses/activate'] = [201, { id: 'lki_y', business_id: 'bus_2', product: { product_id: 'pdt_promptcut' } }];
  assert.deepEqual(await make({ productId: 'pdt_promptcut', businessId: 'bus_1' }).activate(KEY, 'Mac'), { ok: false, reason: 'product' }, 'another business');
  answers['/licenses/activate'] = [201, { id: 'lki_z', business_id: 'bus_1', product: { product_id: 'pdt_promptcut' } }];
  assert.deepEqual(await make({ productId: 'pdt_promptcut', businessId: 'bus_1' }).activate(KEY, 'Mac'), { ok: true });
  assert.equal(f.store.read().instance, 'lki_z');
});

test('a key is never shown whole', () => {
  assert.equal(maskKey(KEY), 'PC-1••••ABCD');
  assert.equal(maskKey('short'), '••••');
});
