import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DESKTOP_RELEASE, highlights } from './desktop-release.ts';

test('the installed highlights belong to the desktop build and round-trip as plain feed notes', () => {
  const pkg = JSON.parse(readFileSync(new URL('../../../../../../apps/desktop/package.json', import.meta.url), 'utf8'));
  const { title, features, version } = DESKTOP_RELEASE;
  assert.equal(version, pkg.version);
  assert.deepEqual(highlights([title, ...features.map(f => '• ' + f.name + ' — ' + f.detail)].join('\n'), 'Fallback'), { title, features });
});

test('unstructured and missing notes never inherit a different release’s claims', () => {
  assert.deepEqual(highlights(undefined, 'Ready'), { title: 'Ready', features: [] });
  assert.deepEqual(highlights('One fix', 'Ready'), { title: 'Ready', features: [{ name: '', detail: 'One fix' }] });
  assert.equal(highlights('- First\r\n- Second', 'Ready').features.length, 2);
  assert.equal(highlights('x'.repeat(5000), 'Ready').features[0].detail.length, 2000);
});
