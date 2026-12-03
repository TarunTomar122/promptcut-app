import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { addPluginWords, lookup } from 'promptcut/studio';

/* Cut's own words (i18n/), as its page module brings them */
const words = (language: string) => JSON.parse(readFileSync(new URL(`../../i18n/${language}.json`, import.meta.url), 'utf8'));
const placeholders = (text: string) => [...text.matchAll(/\{\w+\}/g)].map((m) => m[0]).sort();

test('the Spanish editing-export hint names the app as often as the English one', () => {
  addPluginWords('cut', { '../../i18n/en.json': words('en') });
  const key = 'plugin.cut.exportCenter.nleHintDraft';
  assert.equal(lookup(key, 'es'), lookup(key, 'en'));
  assert.deepEqual(placeholders(lookup(key, 'en')), ['{app}', '{app}', '{app}']);
});
