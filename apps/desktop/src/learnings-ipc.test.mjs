import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { learningsNote } from 'promptcut/learnings';
import { registerLearningsIpc } from './learnings-ipc.mjs';
import { keepAgentRecord, registerLocalAgentIpc } from './local-agents-ipc.mjs';
import { logFile, saveSessions } from './chat-store.mjs';
import { claudeProjectName } from './agent-records.mjs';

const fakeIpc = () => {
  const handlers = new Map();
  return { handlers, ipc: { handle: (channel, fn) => handlers.set(channel, fn) } };
};
const tmp = (t, name) => { const dir = mkdtempSync(join(tmpdir(), name)); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };
/** a project folder with these conversations in its chat record, as the chat keeps it */
const projectWith = (root, name, conversations) => {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  saveSessions(dir, { sessions: conversations.map((id) => ({ id, title: id, createdAt: '', updatedAt: '', turns: 1 })), last: conversations[0] ?? null });
  return dir;
};

test('the chat lists, adds, edits and deletes rules; each change tells every page the rules alone; refused ones say why', async (t) => {
  const root = tmp(t, 'pc-learnings-ipc-');
  const told = [];
  const { handlers, ipc } = fakeIpc();
  registerLearningsIpc(ipc, { trusted: (event) => event.ok, dir: join(root, 'rules'), projectOf: () => null, tell: (channel, value) => told.push([channel, value]) });
  const call = (name, opts) => handlers.get(`desktop:learnings:${name}`)({ ok: true, sender: {} }, opts);
  await assert.rejects(handlers.get('desktop:learnings:list')({ ok: false }), /not the window/);
  assert.deepEqual(await call('list'), { rules: [], handled: [] });
  const added = await call('add', { text: 'keep the laughs' });
  assert.equal(added.ok, true);
  assert.deepEqual(told, [['desktop:learnings', { rules: added.learnings.rules }]], 'the rules, nothing else');
  const id = added.learnings.rules[0].id;
  assert.equal((await call('edit', { id, text: 'keep every laugh' })).learnings.rules[0].text, 'keep every laugh');
  assert.deepEqual([(await call('add', { text: 'x'.repeat(301) })).error, told.length], ['long', 2], 'a refused change tells no one');
  assert.equal((await call('edit', { id: 42, text: 'x' })).error, 'missing');
  assert.equal((await call('remove', { id })).ok, true);
});

test('unreadable rules: said, never written over, until Start fresh moves the file aside and starts empty', async (t) => {
  const root = tmp(t, 'pc-learnings-reset-');
  const dir = join(root, 'rules');
  const told = [];
  const { handlers, ipc } = fakeIpc();
  registerLearningsIpc(ipc, { trusted: () => true, dir, projectOf: () => null, tell: (channel, value) => told.push([channel, value]) });
  const call = (name, opts) => handlers.get(`desktop:learnings:${name}`)({ sender: {} }, opts);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'learnings.json'), '{ broken');
  assert.deepEqual(await call('list'), { rules: [], handled: [], error: 'unreadable' });
  assert.equal((await call('add', { text: 'x' })).error, 'unreadable');
  assert.equal(readFileSync(join(dir, 'learnings.json'), 'utf8'), '{ broken');
  const reset = await call('reset');
  assert.ok(reset.ok && reset.movedTo.startsWith(join(dir, 'learnings.json.broken-')));
  assert.equal(readFileSync(reset.movedTo, 'utf8'), '{ broken', 'the old file kept, as it was');
  assert.deepEqual(told.at(-1), ['desktop:learnings', { rules: [] }]);
  assert.deepEqual(await call('list'), { rules: [], handled: [] });
  assert.equal((await call('add', { text: 'keep the laughs' })).ok, true);
  assert.ok(!(await call('reset')).movedTo, 'a file that reads is never moved');
  assert.equal((await call('list')).rules.length, 1);
});

/* a proposal is answered only in a conversation, and only one of the project the sender's tab shows */
test('saving or dismissing a proposal needs a conversation of the sender\'s project; another project\'s page can do neither', async (t) => {
  const root = tmp(t, 'pc-learnings-scope-');
  const projectA = projectWith(root, 'a', ['conv-a']);
  const projectB = projectWith(root, 'b', ['conv-b']);
  const { handlers, ipc } = fakeIpc();
  registerLearningsIpc(ipc, { trusted: () => true, dir: join(root, 'rules'), projectOf: (sender) => sender.project, tell: () => {} });
  const page = (project) => (name, opts) => handlers.get(`desktop:learnings:${name}`)({ sender: { project } }, opts);
  const a = page(projectA);
  const b = page(projectB);
  const proposal = { turnId: 'local:t1', index: 0, text: 'captions always lowercase' };
  assert.equal((await a('save', proposal)).error, 'missing', 'no conversation: refused');
  assert.equal((await a('dismiss', proposal)).error, 'missing');
  assert.equal((await b('save', { ...proposal, conversation: 'conv-a' })).error, 'missing', 'project A\'s conversation, from project B\'s page');
  assert.equal((await page(null)('save', { ...proposal, conversation: 'conv-a' })).error, 'missing', 'a page with no project');
  assert.equal((await a('save', { ...proposal, conversation: 'conv-unknown' })).error, 'missing', 'not a conversation of the project');
  assert.equal((await a('list')).rules.length, 0, 'nothing saved by any of them');

  const saved = await a('save', { ...proposal, conversation: 'conv-a', text: 'Captions always lowercase, no full stops' });
  assert.ok(saved.ok);
  assert.deepEqual(saved.learnings.rules.map((r) => r.text), ['Captions always lowercase, no full stops']);
  assert.equal((await a('dismiss', { ...proposal, conversation: 'conv-a' })).error, 'missing', 'answered once');
  assert.ok((await a('dismiss', { turnId: 'local:t1', index: 1, text: 'keep the laughs', conversation: 'conv-a' })).ok);
  assert.deepEqual((await a('list', { conversation: 'conv-a' })).handled.map((h) => [h.index, h.action]), [[0, 'saved'], [1, 'dismissed']]);
  assert.deepEqual((await b('list', { conversation: 'conv-a' })).handled, [], 'another project\'s page sees none of them');
  assert.deepEqual((await b('list', { conversation: 'conv-b' })).handled, []);
  assert.deepEqual((await a('list')).handled, [], 'no conversation: none');
  assert.equal((await b('list')).rules.length, 1, 'the rules are every project\'s');
});

/* the whole way: the rules reach every message of a conversation, in the request only */
test('rules reach every message in the request only: the turn\'s log and the project\'s files keep the person\'s words', { timeout: 30_000 }, async (t) => {
  const { setChosenPaths } = await import('./agents.mjs');
  const root = tmp(t, 'pc-learnings-turn-');
  const project = projectWith(root, 'project', ['conv-1']);
  const rulesDir = join(root, 'userData', 'learnings');
  const received = join(root, 'received.jsonl');
  /* an agent speaking ACP that writes what it was sent, and its environment, where the project is not */
  const program = join(root, 'dsh.mjs');
  writeFileSync(program, `
import { createInterface } from 'node:readline';
import { appendFileSync } from 'node:fs';
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') send({ id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } });
  if (method === 'session/new') send({ id, result: { sessionId: 's1' } });
  if (method === 'session/prompt') {
    appendFileSync(process.env.RECEIVED_FILE, JSON.stringify({ text: params.prompt.map(({ text }) => text).join('\\n'), env: process.env }) + '\\n');
    send({ method: 'session/update', params: { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done.\\n[[learn: captions always lowercase]]' } } } });
    send({ id, result: { stopReason: 'end_turn' } });
  }
}
`);
  setChosenPaths({ deepseek: program });
  const learnIpc = fakeIpc();
  const learnings = registerLearningsIpc(learnIpc.ipc, { trusted: () => true, dir: rulesDir, projectOf: () => project, tell: () => {} });
  const agentIpc = fakeIpc();
  const api = registerLocalAgentIpc(agentIpc.ipc, { trusted: () => true, learnings, env: { RECEIVED_FILE: received } });
  t.after(() => { api.closeAll(); setChosenPaths({}); });
  const event = { sender: { once() {}, isDestroyed: () => false, send() {} } };
  const agent = (method, opts) => agentIpc.handlers.get(`desktop:local-agents:${method}`)(event, opts);
  const page = (method, opts) => learnIpc.handlers.get(`desktop:learnings:${method}`)({ sender: {} }, opts);
  const last = () => JSON.parse(readFileSync(received, 'utf8').trim().split('\n').at(-1));

  const { key } = await agent('start', { agent: 'deepseek', cwd: project, meta: { sessionId: 'conv-1' } });
  await agent('prompt', { key, meta: { turnId: 'local:t0' }, text: 'Tighten the intro' });
  assert.ok(!last().text.includes('standing_preferences'), 'none saved: the message goes as written');
  /* the agent is told nothing of where the rules are kept */
  const env = last().env;
  assert.ok(!('PROMPTCUT_LEARNINGS' in env));
  assert.ok(Object.values(env).every((v) => !`${v}/`.includes(`${rulesDir}/`)));

  await page('add', { text: "don't cut my breaths" });
  await page('add', { text: 'zebra captions, no music under the intro' });
  await agent('prompt', { key, meta: { turnId: 'local:t1' }, text: 'Captions in lowercase please' });
  const sent = last().text;
  assert.ok(sent.endsWith(`Captions in lowercase please${learningsNote([{ text: "don't cut my breaths" }, { text: 'zebra captions, no music under the intro' }])}`), 'the rules after the person\'s words, in order');

  const log = readFileSync(logFile(project, 'local:t1'), 'utf8');
  assert.ok(log.includes('Captions in lowercase please'));
  assert.ok(!log.includes('zebra') && !log.includes("don't cut my breaths"), 'not in the turn\'s log');
  for (const name of readdirSync(join(project, '.promptcut'), { recursive: true })) {
    const path = join(project, '.promptcut', String(name));
    try { assert.ok(!readFileSync(path, 'utf8').includes('zebra'), path); } catch (e) { if (e.code !== 'EISDIR') throw e; }
  }
  /* what the agent proposed in its reply saved nothing */
  assert.equal((await page('list', { conversation: 'conv-1' })).rules.length, 2);
});

/* a turn's requests read from Claude Code's own record and written into the project: without the rules */
test('a Claude record kept into the project\'s model log has the standing-preferences block taken out of every string', { timeout: 30_000 }, async (t) => {
  const root = tmp(t, 'pc-learnings-record-');
  const cwd = join(root, 'project');
  mkdirSync(cwd);
  const at = (s) => new Date(Date.UTC(2026, 9, 15, 10, 0, s)).toISOString();
  const note = learningsNote([{ text: 'zebra captions always' }, { text: 'keep the <laughs> & breaths' }]);
  const claudeDir = join(root, 'claude', 'projects', claudeProjectName(cwd));
  mkdirSync(claudeDir, { recursive: true });
  const rows = [
    { type: 'user', uuid: 'u1', parentUuid: null, timestamp: at(1), message: { role: 'user', content: [{ type: 'text', text: `Make a title${note}` }] } },
    { type: 'attachment', uuid: 's1', parentUuid: 'u1', timestamp: at(1), attachment: { type: 'prompt_snapshot', systemPrompt: ['You are an agent.', `Echo: ${JSON.stringify(note)}`], tools: null } },
    { type: 'assistant', uuid: 'r1', parentUuid: 's1', timestamp: at(3), requestId: 'req1',
      message: { id: 'msg1', model: 'claude-x', role: 'assistant', content: [{ type: 'text', text: 'Done.' }], stop_reason: 'end_turn', usage: { input_tokens: 2, output_tokens: 3 } } },
  ];
  writeFileSync(join(claudeDir, 'sess-pref.jsonl'), `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`);
  const logged = [];
  await keepAgentRecord({ agent: 'claude', sessionId: 'sess-pref', cwd, turnId: 'local:pref1', from: Date.parse(at(0)), to: Date.parse(at(10)), settleMs: 0, env: { CLAUDE_CONFIG_DIR: join(root, 'claude') }, log: (line) => logged.push(line) });
  const file = join(cwd, '.promptcut', 'logs', 'local-pref1.model.jsonl');
  assert.ok(existsSync(file), logged.join(''));
  const written = readFileSync(file, 'utf8');
  assert.ok(written.includes('Make a title') && written.includes('Done.'), 'the request itself is kept');
  assert.ok(!written.includes('zebra') && !written.includes('laughs'), 'no rule, in a field or inside a JSON string');
});
