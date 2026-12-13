import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DRAFT_KEY, DRAFT_LIMITS, draftKeeper, draftNotKept, dropDraft, keepDraft, readDraft } from './composer-draft-store.ts';
import { blockOpensSettings, blockWords, sendBlock } from './send-blocker.ts';
import { enUS } from '../i18n/locales/en-US.ts';
import { lookup } from '../i18n/lookup.ts';

function memoryStorage() {
  const map = new Map();
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}

const ready = { shown: true, status: 'ready' };

test('send is blocked, with a reason, until history is read, online, and the agent is ready and shown', () => {
  assert.equal(sendBlock({ restored: true, online: true, rosterLoaded: true, agent: ready }), null);
  assert.equal(sendBlock({ restored: false, online: false, rosterLoaded: false, agent: null }), 'restoring');
  assert.equal(sendBlock({ restored: true, online: false, rosterLoaded: true, agent: ready }), 'offline');
  assert.equal(sendBlock({ restored: true, online: true, rosterLoaded: false, agent: null }), 'checking');
  assert.equal(sendBlock({ restored: true, online: true, rosterLoaded: true, agent: null }), 'unavailable');
  assert.equal(sendBlock({ restored: true, online: true, rosterLoaded: true, agent: { shown: false, status: 'ready' } }), 'off');
  assert.equal(sendBlock({ restored: true, online: true, rosterLoaded: true, agent: { shown: true, status: 'checking' } }), 'checking');
  assert.equal(sendBlock({ restored: true, online: true, rosterLoaded: true, agent: { shown: true, status: 'waiting' } }), 'signing-in');
  for (const status of ['sign-in', 'missing', 'off', 'key']) {
    assert.equal(sendBlock({ restored: true, online: true, rosterLoaded: true, agent: { shown: true, status } }), status);
  }
});

test('every block has status words and a button label, and only fixable-in-Settings ones offer Settings', () => {
  for (const block of ['restoring', 'offline', 'checking', 'signing-in', 'sign-in', 'missing', 'off', 'key', 'unavailable']) {
    const { status, label } = blockWords(block);
    assert.notEqual(lookup(enUS, status), status, status);
    assert.notEqual(lookup(enUS, label), label, label);
    assert.match(lookup(enUS, label), /^Can’t send/);
  }
  assert.equal(blockOpensSettings('offline'), false);
  assert.equal(blockOpensSettings('restoring'), false);
  assert.equal(blockOpensSettings('checking'), false);
  assert.equal(blockOpensSettings('signing-in'), false);
  assert.equal(blockOpensSettings('sign-in'), true);
  assert.equal(blockOpensSettings('key'), true);
  assert.equal(blockOpensSettings(null), false);
  for (const key of ['draftRestored', 'draftDiscard', 'openSettings']) assert.notEqual(lookup(enUS, `composer.${key}`), `composer.${key}`);
});

test('a plain draft comes back only for its exact project and conversation', () => {
  const s = memoryStorage();
  const a = { project: '/films/a', session: 's1' };
  assert.equal(keepDraft(s, a, 'tighten the intro', true, 1000), 'kept');
  assert.equal(readDraft(s, a, 2000), 'tighten the intro');
  assert.equal(readDraft(s, { project: '/films/a', session: 's2' }, 2000), null);
  assert.equal(readDraft(s, { project: '/films/b', session: 's1' }, 2000), null);
  /* a prefix of the folder is not the folder */
  assert.equal(readDraft(s, { project: '/films/', session: 's1' }, 2000), null);
  assert.equal(keepDraft(s, { project: '', session: 's1' }, 'x', true), 'cleared');
});

test('sent or emptied drafts are removed; drafts with pills, secrets or too long are not kept and remove an older copy', () => {
  const s = memoryStorage();
  const a = { project: '/p', session: 's' };
  keepDraft(s, a, 'add music', true, 1);
  assert.equal(keepDraft(s, a, '   ', true, 2), 'cleared');
  assert.equal(readDraft(s, a, 3), null);
  assert.equal(s.map.has(DRAFT_KEY), false);

  keepDraft(s, a, 'add music', true, 1);
  assert.equal(keepDraft(s, a, 'add music under ⟦ref:clip1⟧', false, 2), 'pills');
  assert.equal(readDraft(s, a, 3), null, 'an older plain copy must not come back for a draft with pills');

  for (const secret of [
    'use sk-ant-api03-abcdefghijklmnopqrstuvwxyz',
    'my key is ghp_abcdefghijklmnopqrstuvwxyz123456',
    'AKIAABCDEFGHIJKLMNOP',
    'password: hunter2hunter2',
    'Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123',
    'license 9F3K2J8D7S6A5Q4W3E2R1T0Y9U8I7O6P5',
    '-----BEGIN RSA PRIVATE KEY-----',
  ]) {
    keepDraft(s, a, 'plain', true, 1);
    assert.equal(keepDraft(s, a, secret, true, 2), 'secret', secret);
    assert.equal(readDraft(s, a, 3), null, secret);
  }
  /* ordinary words about tokens, keys and paths stay kept */
  for (const fine of ['the token budget is fine', 'cut at /Users/me/Movies/final-take-2.mp4', 'make the key art brighter']) {
    assert.equal(draftNotKept(fine, true), null, fine);
  }
  assert.equal(keepDraft(s, a, 'x'.repeat(DRAFT_LIMITS.chars + 1), true, 2), 'long');
});

test('storage stays bounded, old drafts expire, and broken or refusing storage never throws', () => {
  const s = memoryStorage();
  for (let i = 0; i < DRAFT_LIMITS.entries + 5; i++) keepDraft(s, { project: '/p', session: `s${i}` }, `draft ${i}`, true, 1000 + i);
  const list = JSON.parse(s.map.get(DRAFT_KEY));
  assert.equal(list.length, DRAFT_LIMITS.entries);
  assert.equal(readDraft(s, { project: '/p', session: 's0' }, 2000), null, 'the oldest goes first');
  assert.equal(readDraft(s, { project: '/p', session: `s${DRAFT_LIMITS.entries + 4}` }, 2000), `draft ${DRAFT_LIMITS.entries + 4}`);

  const t = memoryStorage();
  keepDraft(t, { project: '/p', session: 's' }, 'old', true, 0);
  assert.equal(readDraft(t, { project: '/p', session: 's' }, DRAFT_LIMITS.ageMs + 1), null);

  const broken = memoryStorage();
  broken.map.set(DRAFT_KEY, '{not json');
  assert.equal(readDraft(broken, { project: '/p', session: 's' }), null);
  assert.equal(broken.map.has(DRAFT_KEY), false);
  broken.map.set(DRAFT_KEY, JSON.stringify([{ project: '/p', session: 's', text: 7, at: 1 }, null, 'x']));
  assert.equal(readDraft(broken, { project: '/p', session: 's' }, 2), null);
  /* a secret written by an older build is never given back */
  broken.map.set(DRAFT_KEY, JSON.stringify([{ project: '/p', session: 's', text: 'ghp_abcdefghijklmnopqrstuvwxyz123456', at: 1 }]));
  assert.equal(readDraft(broken, { project: '/p', session: 's' }, 2), null);

  const refusing = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('full'); }, removeItem: () => { throw new Error('denied'); } };
  assert.doesNotThrow(() => keepDraft(refusing, { project: '/p', session: 's' }, 'x', true));
  assert.equal(readDraft(refusing, { project: '/p', session: 's' }), null);
  assert.doesNotThrow(() => dropDraft(refusing, { project: '/p', session: 's' }));
});

test('the keeper writes after a pause, at once on a conversation change or flush, and clear beats a pending write', () => {
  const s = memoryStorage();
  const queued = [];
  const timers = { set: (fn) => { queued.push(fn); return queued.length; }, clear: (id) => { queued[id - 1] = null; } };
  const keeper = draftKeeper(() => s, 400, timers);
  const a = { project: '/p', session: 'a' };
  const b = { project: '/p', session: 'b' };

  keeper.update(a, 'hel', true);
  keeper.update(a, 'hello', true);
  assert.equal(readDraft(s, a), null, 'not yet written');
  queued.forEach((fn) => fn?.());
  assert.equal(readDraft(s, a), 'hello');

  keeper.update(a, 'hello there', true);
  keeper.update(b, 'other chat', true);
  assert.equal(readDraft(s, a), 'hello there', 'switching conversations writes the one left at once');
  keeper.flush();
  assert.equal(readDraft(s, b), 'other chat');

  keeper.update(b, 'other chat, more', true);
  keeper.clear(b);
  queued.forEach((fn) => fn?.());
  assert.equal(readDraft(s, b), null, 'a sent draft never comes back');
  assert.equal(readDraft(s, a), 'hello there');

  const none = draftKeeper(() => null, 400, timers);
  assert.doesNotThrow(() => { none.update(a, 'x', true); none.flush(); none.clear(a); });
});
