import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LEGACY_BRAND } from 'promptcut/kernel/brand-compat';
import { createLinks, linkFromArgv, parseLink } from './deep-links.mjs';

test('only promptcut://community/<owner>/<name> is taken, strictly', () => {
  assert.deepEqual(parseLink('promptcut://community/promptcut/replicate'), { kind: 'community', uid: 'promptcut/replicate' });
  assert.deepEqual(parseLink('promptcut://community/some-one/my.skill_2'), { kind: 'community', uid: 'some-one/my.skill_2' });
  for (const bad of ['https://community/a/b', `${LEGACY_BRAND}://community/a/b`, 'promptcut://community/a', 'promptcut://community/a/b/c', 'promptcut://settings/a/b',
    'promptcut://community/../etc', 'promptcut://community/a/%2e%2e', 'promptcut://community/-a/b', `promptcut://community/a/${'x'.repeat(80)}`, 42, null]) {
    assert.equal(parseLink(bad), null, String(bad));
  }
});

test('a link is found among a process\'s arguments, kept until the page takes it once, or sent when it is up', () => {
  assert.equal(linkFromArgv(['/app', '--flag', 'promptcut://community/a/b']), 'promptcut://community/a/b');
  assert.equal(linkFromArgv(['/app']), null);
  const sent = [];
  let up = false;
  const links = createLinks({ send: (link) => (up ? (sent.push(link), true) : false) });
  links.came('promptcut://community/a/b');
  links.came('promptcut://evil');
  assert.deepEqual(links.take(), { kind: 'community', uid: 'a/b' });
  assert.equal(links.take(), null);
  up = true;
  links.came('promptcut://community/c/d');
  assert.deepEqual(sent, [{ kind: 'community', uid: 'c/d' }]);
  assert.equal(links.take(), null);
});
