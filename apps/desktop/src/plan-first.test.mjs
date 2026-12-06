import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GO_AHEAD_MESSAGE, PLAN_FIRST_MODES, planActions, planFirstNote, planFirstOf, quotedPlan } from '../chat/src/lib/plan-first.ts';
import { joinKept } from '../chat/src/lib/chat-kept.ts';
import { chatDir, loadChat, readSessions, saveSessions } from './chat-store.mjs';

test('Plan first is Big changes, Always or Never; anything else kept reads as the default', () => {
  assert.deepEqual(PLAN_FIRST_MODES, ['big', 'always', 'never']);
  for (const mode of PLAN_FIRST_MODES) assert.equal(planFirstOf(mode), mode);
  for (const other of [undefined, null, '', 'ALWAYS', 1, {}]) assert.equal(planFirstOf(other), 'big');
});

test('the agent is told the setting with each message while it is not the default, and once when it goes back to it', () => {
  assert.equal(planFirstNote('big', undefined), '', 'the default: the system prompt says it');
  assert.equal(planFirstNote('big', 'big'), '');
  const always = planFirstNote('always', undefined);
  assert.match(always, /^\n\n<studio_note>The person set Plan first to Always in this project: .*`\[\[plan\]\]`.*wait\. A message saying to go ahead with the plan is their go-ahead\.<\/studio_note>$/);
  assert.equal(planFirstNote('always', 'always'), always, 'every message: a conversation\'s agent may not remember it');
  assert.match(planFirstNote('never', 'big'), /Plan first to Never in this project: don't stop to show a plan, make the changes they ask for\./);
  assert.match(planFirstNote('big', 'never'), /Plan first back to Big changes/);
  assert.match(planFirstNote('big', 'always'), /Plan first back to Big changes/);
});

test('Go ahead sends a message of the person\'s; Change it puts the plan in the composer, quoted, before what was written', () => {
  const sent = [];
  const composer = { text: null, focused: 0, setText(text) { this.text = text; }, focus() { this.focused += 1; } };
  let draft = '';
  let online = true;
  const actions = planActions({ send: (text) => { if (!online) return false; sent.push(text); return true; }, composer: () => composer, draft: () => draft });
  assert.equal(actions.goAhead(), true);
  assert.deepEqual(sent, ['Go ahead with the plan.']);
  assert.equal(GO_AHEAD_MESSAGE, 'Go ahead with the plan.');
  online = false;
  assert.equal(actions.goAhead(), false, 'not sent: the card keeps its buttons');
  actions.change(['Cut the pause at 0:42', 'Music under the intro']);
  assert.equal(composer.text, '> 1. Cut the pause at 0:42\n> 2. Music under the intro\n\n');
  assert.equal(composer.focused, 1);
  draft = '  make it shorter ';
  actions.change(['One']);
  assert.equal(composer.text, '> 1. One\n\nmake it shorter');
  assert.equal(quotedPlan([]), '\n\n');
  /* no composer (the chat not shown): nothing */
  assert.doesNotThrow(() => planActions({ send: () => true, composer: () => null, draft: () => '' }).change(['x']));
});

test('kept with the project\'s conversations: written when not the default, kept when the list is written without it, gone with Big changes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'promptcut-plan-first-'));
  try {
    const file = join(chatDir(dir), 'sessions.json');
    const sessions = [{ id: 's1', title: 'One', createdAt: '2026-12-01T00:00:00Z' }];
    saveSessions(dir, { sessions, last: 's1' });
    assert.equal(readSessions(dir).planFirst, undefined);
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).planFirst, undefined, 'the default is not written');
    saveSessions(dir, { sessions, last: 's1', planFirst: 'always' });
    assert.equal(readSessions(dir).planFirst, 'always');
    assert.equal(loadChat(dir).planFirst, 'always', 'the chat reads it with its conversations');
    /* the app changing the list (a fork, a rename from Studio) does not know it: it stays */
    saveSessions(dir, { sessions: [...sessions, { id: 's2', createdAt: 'x' }], last: 's2' });
    assert.equal(readSessions(dir).planFirst, 'always');
    saveSessions(dir, { ...readSessions(dir), last: 's1' });
    assert.equal(readSessions(dir).planFirst, 'always');
    saveSessions(dir, { sessions, last: 's1', planFirst: 'never' });
    assert.equal(readSessions(dir).planFirst, 'never');
    saveSessions(dir, { sessions, last: 's1', planFirst: 'big' });
    assert.equal(readSessions(dir).planFirst, undefined);
    assert.ok(!readFileSync(file, 'utf8').includes('planFirst'));
    /* a value it does not know is not kept */
    writeFileSync(file, JSON.stringify({ version: 1, last: null, planFirst: 'sometimes', sessions }));
    assert.equal(readSessions(dir).planFirst, undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a record read late gives its Plan first unless this launch set one', () => {
  const chat = { sessions: [], last: null, turns: [], planFirst: 'big' };
  joinKept(chat, { sessions: [], planFirst: 'never' });
  assert.equal(chat.planFirst, 'never');
  const set = { sessions: [], last: null, turns: [], planFirst: 'always' };
  joinKept(set, { planFirst: 'never' });
  assert.equal(set.planFirst, 'always');
  const none = { sessions: [], last: null, turns: [], planFirst: 'big' };
  joinKept(none, null);
  assert.equal(none.planFirst, 'big');
});
