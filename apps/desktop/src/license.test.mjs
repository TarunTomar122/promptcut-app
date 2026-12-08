import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CHECK_EVERY_MS, GRACE_MS, LICENSE_WORDS, createDodo, createLicense, licenseFile, maskKey } from './license.mjs';

const DAY = 24 * 60 * 60_000;
const KEY = 'PC-1234-5678-ABCD';

/**
 * Dodo's license endpoints as a fetch: `answers[path]` is `[status, body, date?]` (`date`: the answer's Date header,
 * ms), or 'offline' to throw like no network.
 */
function fakeDodo(answers) {
  const calls = [];
  const fetch = async (url, init) => {
    const path = new URL(url).pathname;
    calls.push({ url, path, body: JSON.parse(init.body) });
    const answer = answers[path];
    if (answer === 'offline' || !answer) throw new TypeError('fetch failed');
    const [status, given, date] = answer;
    /* an activation is for Promptcut unless the test says otherwise */
    const body = path.endsWith('/activate') && given && status < 300 ? { business_id: 'bus_p', product: { product_id: 'pdt_p' }, ...given } : given;
    return new Response(body == null ? null : JSON.stringify(body), { status, headers: date ? { date: new Date(date).toUTCString() } : {} });
  };
  return { fetch, calls };
}

const seal = (t) => Buffer.from(`sealed:${t}`);
const unseal = (b) => b.toString().replace(/^sealed:/, '');

function fixture(answers, { at = 1_000_000 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'license-'));
  const file = join(dir, 'license.bin');
  const store = licenseFile({ file, seal, unseal, machineId: 'MAC-UUID-1' });
  const dodo = fakeDodo(answers);
  const clock = { now: at };
  const make = (options = {}) => createLicense({ store, dodo: createDodo({ mode: 'test', productId: 'pdt_p', businessId: 'bus_p', fetch: dodo.fetch, ...options }), now: () => clock.now });
  return { dir, file, store, dodo, clock, make };
}

test('activate: Dodo’s test host, the Mac’s name, the key and instance kept sealed', async () => {
  const f = fixture({ '/licenses/activate': [201, { id: 'lki_abc', name: 'Mac' }] });
  const license = f.make();
  assert.deepEqual(license.state(), { locked: 'none', key: null });
  assert.deepEqual(await license.activate(`  ${KEY} `, 'Studio MacBook'), { ok: true });
  assert.equal(f.dodo.calls[0].url, 'https://test.dodopayments.com/licenses/activate');
  assert.deepEqual(f.dodo.calls[0].body, { license_key: KEY, name: 'Studio MacBook' });
  assert.deepEqual(license.state(), { locked: null, key: maskKey(KEY) });
  assert.deepEqual(license.credentials(), { key: KEY, instance: 'lki_abc', token: null });
  assert.match(readFileSync(f.file, 'utf8'), /^sealed:/);
  /* the next launch reads it back */
  assert.deepEqual(f.make().credentials(), { key: KEY, instance: 'lki_abc', token: null });
});

test('activate refused: unknown, inactive, at its limit, offline; nothing kept', async () => {
  for (const [answer, reason] of [[[404, null], 'unknown'], [[403, null], 'inactive'], [[422, null], 'limit'], ['offline', 'offline'], [[500, null], 'offline'], [[429, null], 'offline']]) {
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

test('a kept license edited, or copied from another Mac, is no license', async () => {
  const f = fixture({ '/licenses/activate': [201, { id: 'lki_abc' }] });
  await f.make().activate(KEY, 'Mac');
  const kept = JSON.parse(unseal(readFileSync(f.file)));
  assert.equal(kept.value.key, KEY);
  /* another Mac reads the same file */
  assert.equal(licenseFile({ file: f.file, seal, unseal, machineId: 'MAC-UUID-2' }).read(), null);
  assert.equal(createLicense({ store: licenseFile({ file: f.file, seal, unseal, machineId: 'MAC-UUID-2' }), dodo: createDodo({ fetch: f.dodo.fetch }) }).state().locked, 'none');
  /* another key's instance, or the last good check moved on */
  for (const patch of [{ instance: 'lki_other' }, { okAt: 9e15 }]) {
    writeFileSync(f.file, seal(JSON.stringify({ ...kept, value: { ...kept.value, ...patch } })));
    assert.equal(f.store.read(), null, JSON.stringify(patch));
  }
  writeFileSync(f.file, seal(JSON.stringify({ value: kept.value })));
  assert.equal(f.store.read(), null, 'no signature');
});

test('the clock set back: a check is due, and it stays locked until Dodo answers', async () => {
  const answers = { '/licenses/activate': [201, { id: 'lki_abc' }], '/licenses/validate': 'offline' };
  const f = fixture(answers);
  const license = f.make();
  await license.activate(KEY, 'Mac');
  f.clock.now += 2 * DAY;
  license.tick();
  assert.equal(license.due(), false);
  /* a minute back is a correction, not a rollback */
  f.clock.now -= 60_000;
  assert.deepEqual(await license.check(), { ok: true, offline: true });
  /* a day back, well within the 14 days: a check is due, and offline it locks */
  f.clock.now -= DAY;
  assert.equal(license.due(), true);
  assert.deepEqual(await license.check(), { ok: false, reason: 'clock' });
  assert.equal(license.credentials(), null);
  assert.equal(f.make().state().locked, 'clock', 'the next launch starts locked');
  /* the clock set right again: still locked, until Dodo answers */
  f.clock.now += DAY + 60_000;
  assert.equal(f.make().state().locked, 'clock');
  assert.deepEqual(await f.make().check(), { ok: false, reason: 'clock' });
  answers['/licenses/validate'] = [500, null];
  assert.deepEqual(await f.make().check(), { ok: false, reason: 'clock' }, 'Dodo down is no answer either');
  /* Dodo says it is good: open, and the clock as it is now is the clock */
  answers['/licenses/validate'] = [200, { valid: true }];
  const next = f.make();
  assert.deepEqual(await next.check(), { ok: true });
  assert.equal(next.state().locked, null);
  answers['/licenses/validate'] = 'offline';
  assert.deepEqual(await f.make().check(), { ok: true, offline: true });
});

test('one clock: a Mac whose clock is behind Dodo’s still checks every 3 days and locks 14 days on; set ahead for a check, it locks once set back', async () => {
  const at = 1_000_000;
  /* Dodo's clock 5 days ahead of this Mac's: its Date header changes nothing */
  const answers = { '/licenses/activate': [201, { id: 'lki_abc' }, at + 5 * DAY], '/licenses/validate': [200, { valid: true }, at + 5 * DAY] };
  const f = fixture(answers, { at });
  await f.make().activate(KEY, 'Mac');
  f.clock.now = at + CHECK_EVERY_MS;
  assert.equal(f.make().due(), true);
  answers['/licenses/validate'] = 'offline';
  f.clock.now = at + GRACE_MS + DAY;
  assert.deepEqual(await f.make().check(), { ok: false, reason: 'grace' });
  /* set a year ahead for a good check, then back: locked until Dodo answers */
  answers['/licenses/validate'] = [200, { valid: true }];
  f.clock.now = at + 365 * DAY;
  assert.deepEqual(await f.make().check(), { ok: true });
  f.clock.now = at + GRACE_MS + 2 * DAY;
  answers['/licenses/validate'] = 'offline';
  assert.equal(f.make().state().locked, 'clock');
});

test('a build without its product ids opens for no kept license either', async () => {
  const f = fixture({ '/licenses/activate': [201, { id: 'lki_abc' }], '/licenses/validate': [200, { valid: true }] });
  await f.make().activate(KEY, 'Mac');
  const license = f.make({ productId: '', businessId: '' });
  assert.equal(license.state().locked, 'broken');
  assert.equal(license.credentials(), null);
  assert.deepEqual(await license.check(), { ok: false, reason: 'broken' });
  assert.equal(f.dodo.calls.filter((c) => c.path === '/licenses/validate').length, 0);
});

test('a key Dodo turned down stays locked while Dodo cannot be reached', async () => {
  const answers = { '/licenses/activate': [201, { id: 'lki_abc' }], '/licenses/validate': [200, { valid: false }] };
  const f = fixture(answers);
  const license = f.make();
  await license.activate(KEY, 'Mac');
  assert.deepEqual(await license.check(), { ok: false, reason: 'revoked' });
  answers['/licenses/validate'] = 'offline';
  assert.deepEqual(await f.make().check(), { ok: false, reason: 'revoked' });
  answers['/licenses/validate'] = [429, null];
  assert.deepEqual(await license.check(), { ok: false, reason: 'revoked' });
});

test('Dodo busy (429) is offline, not a lock', async () => {
  const f = fixture({ '/licenses/activate': [201, { id: 'lki_abc' }], '/licenses/validate': [429, null] });
  const license = f.make();
  await license.activate(KEY, 'Mac');
  assert.deepEqual(await license.check(), { ok: true, offline: true });
});

test('through the release server: its activation, its token kept and sent; its product refusal is said as such', async () => {
  const answers = { '/activate': [201, { id: 'lki_abc', business_id: 'bus_1', product: { product_id: 'pdt_promptcut' }, token: 'signed' }] };
  const f = fixture(answers);
  const license = f.make({ activateUrl: 'https://releases.example/activate', productId: 'pdt_promptcut', businessId: 'bus_1' });
  assert.deepEqual(await license.activate(KEY, 'Mac'), { ok: true });
  assert.deepEqual(f.dodo.calls[0], { url: 'https://releases.example/activate', path: '/activate', body: { license_key: KEY, name: 'Mac' } });
  assert.deepEqual(license.credentials(), { key: KEY, instance: 'lki_abc', token: 'signed' });
  answers['/activate'] = [403, { error: 'product' }];
  assert.deepEqual(await fixture(answers).make({ activateUrl: 'https://releases.example/activate' }).activate(KEY, 'Mac'), { ok: false, reason: 'product' });
});

test('activated but not kept (the disk refused it): the activation is given back, and nothing is open', async () => {
  const f = fixture({ '/licenses/activate': [201, { id: 'lki_abc' }], '/licenses/deactivate': [200, null] });
  const store = { read: () => null, write: () => { throw new Error('disk full'); }, clear: () => {} };
  const license = createLicense({ store, dodo: createDodo({ mode: 'test', productId: 'pdt_p', businessId: 'bus_p', fetch: f.dodo.fetch }) });
  assert.deepEqual(await license.activate(KEY, 'Mac'), { ok: false, reason: 'failed' });
  assert.deepEqual(f.dodo.calls.at(-1).body, { license_key: KEY, license_key_instance_id: 'lki_abc' });
  assert.equal(license.state().locked, 'none');
});

test('a build without its product ids opens for no key (fails closed)', async () => {
  const f = fixture({ '/licenses/activate': [201, { id: 'lki_abc' }], '/licenses/deactivate': [200, null] });
  assert.deepEqual(await f.make({ productId: '', businessId: '' }).activate(KEY, 'Mac'), { ok: false, reason: 'product' });
  assert.equal(f.store.read(), null);
});
