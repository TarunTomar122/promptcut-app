import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DELIVERY_LOUDNESS, deliveryGainDb, keptLoudness } from './delivery-loudness.ts';

test('a film is heard and delivered as mixed until the person picks a loudness', () => {
  assert.equal(DELIVERY_LOUDNESS, null);
  assert.equal(keptLoudness(undefined, false), null);
  assert.equal(keptLoudness(null, true), null);
  /* a number kept without being picked is the -14 every export kept as its default before 0.5.0: not a choice */
  assert.equal(keptLoudness(-14, false), null);
  assert.equal(keptLoudness(-23, true), -23);
  assert.equal(keptLoudness('-16', true), null, 'only a number is a target');
  assert.equal(keptLoudness(Number.NaN, true), null);
});

test('the preview is turned by what the export would turn the mix by, within ±24 dB', () => {
  assert.equal(deliveryGainDb(-14, -22.5), 8.5);
  assert.equal(deliveryGainDb(-14, -9), -5);
  assert.equal(deliveryGainDb(-14, -70), 24);
  assert.equal(deliveryGainDb(null, -22), 0, 'as mixed');
  assert.equal(deliveryGainDb(-14, null), 0, 'silent, or not measured yet');
  assert.equal(deliveryGainDb(-14, undefined), 0);
});

test('"As mixed" picked at export is a choice: the preview keeps it over a template loudness, as the export does', async () => {
  const { deliveryChoice } = await import('./delivery-loudness.ts');
  const store = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) };
  store.set('promptcut.exportCenter.v1', JSON.stringify({ video: { loudness: null, loudnessChosen: true } }));
  assert.deepEqual(deliveryChoice(), { chosen: true, lufs: null });
  store.set('promptcut.exportCenter.v1', JSON.stringify({ video: { loudness: -14 } }));
  assert.deepEqual(deliveryChoice(), { chosen: false, lufs: null });
});
