import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GO_AHEAD_MESSAGE, PLAN_FIRST_MODES, planActions, planCardState, planFirstOf, quotedPlan } from '../chat/src/lib/plan-first.ts';
import { learningsNote, stripPreferences } from 'promptcut/learnings';
import { planFirstInstruction, projectPlanFirst } from './plan-first.mjs';
import { INSTRUCTIONS, sessionInstructions } from './agents.mjs';
import { withSystemPreferences } from './pi-config.mjs';
import { joinKept } from '../chat/src/lib/chat-kept.ts';
import { chatDir, loadChat, readSessions, saveSessions } from './chat-store.mjs';

test('Plan first is Big changes, Always or Never; anything else kept reads as the default', () => {
  assert.deepEqual(PLAN_FIRST_MODES, ['big', 'always', 'never']);
  for (const mode of PLAN_FIRST_MODES) assert.equal(planFirstOf(mode), mode);
  for (const other of [undefined, null, '', 'ALWAYS', 1, {}]) assert.equal(planFirstOf(other), 'big');
});

test('the project\'s Plan first goes with the agent\'s system instructions as a session starts, as a block the logs leave out', () => {
  const dir = mkdtempSync(join(tmpdir(), 'promptcut-plan-first-session-'));
  try {
    assert.equal(projectPlanFirst(dir), 'big', 'nothing kept: the default');
    saveSessions(dir, { sessions: [], last: null, planFirst: 'always' });
    assert.equal(projectPlanFirst(dir), 'always');
    const line = planFirstInstruction(projectPlanFirst(dir));
    assert.match(line, /^\n\n<standing_preferences id="pc-[0-9a-f]{16}">\nPlan first in this project: always \(a plan first for every change to the film, however small\)\.\n<\/standing_preferences>$/);
    assert.match(planFirstInstruction('big'), /Plan first in this project: big changes \(the default/);
    assert.match(planFirstInstruction('never'), /Plan first in this project: never \(no plan: make the changes they ask for\)\./);
    /* with the saved rules, after the app's own lines (local-agents-ipc.mjs `preferences`): never in a message */
    const preferences = `${learningsNote([{ text: 'captions lowercase' }])}${line}`;
    const told = sessionInstructions(null, preferences);
    assert.ok(told.startsWith(INSTRUCTIONS) && told.includes('Plan first in this project: always'));
    /* the app's own agent: in its system message (pi-config withSystemPreferences) */
    const [system] = withSystemPreferences([{ role: 'system', content: 'You are…' }, { role: 'user', content: 'Cut it' }], preferences);
    assert.ok(system.content.includes('Plan first in this project: always'));
    /* whatever keeps what an agent saw leaves it out, as it leaves the rules out */
    assert.equal(stripPreferences(`Cut it${line}`), 'Cut it');
    assert.equal(stripPreferences(JSON.stringify({ text: `Cut it${line}` })), JSON.stringify({ text: 'Cut it' }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a plan card offers Go ahead and Change it only for a whole plan on the last turn that ended well and changed nothing', () => {
  const base = { closed: true, last: true, completed: true, changed: false };
  assert.equal(planCardState(base), 'answer');
  assert.equal(planCardState({ ...base, closed: false }), 'shown', 'never closed');
  assert.equal(planCardState({ ...base, last: false }), 'shown', 'an earlier turn');
  assert.equal(planCardState({ ...base, completed: false }), 'shown', 'stopped or failed');
  assert.equal(planCardState({ ...base, changed: true }), 'applied', 'it changed files anyway');
  assert.equal(planCardState({ ...base, last: false, changed: true }), 'applied');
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
