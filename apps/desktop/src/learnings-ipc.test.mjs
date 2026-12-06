import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { registerLearningsIpc } from './learnings-ipc.mjs';
import { registerLocalAgentIpc } from './local-agents-ipc.mjs';
import { logFile } from './chat-store.mjs';

const fakeIpc = () => {
  const handlers = new Map();
  return { handlers, ipc: { handle: (channel, fn) => handlers.set(channel, fn) } };
};
const tmp = (t, name) => { const dir = mkdtempSync(join(tmpdir(), name)); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };

test('the chat lists, adds, edits and deletes rules; each change tells every page the rules alone; refused ones say why', async (t) => {
  const root = tmp(t, 'pc-learnings-ipc-');
  const told = [];
  const { handlers, ipc } = fakeIpc();
  registerLearningsIpc(ipc, { trusted: (event) => event.ok, dir: join(root, 'rules'), inboxRoot: join(root, 'inbox'), projectOf: () => '/p/a', tell: (channel, value) => told.push([channel, value]) });
  const call = (name, opts) => handlers.get(`desktop:learnings:${name}`)({ ok: true, sender: {} }, opts);
  await assert.rejects(handlers.get('desktop:learnings:list')({ ok: false }), /not the window/);

  assert.deepEqual(await call('list'), { rules: [], proposals: [] });
  const added = await call('add', { text: 'keep the laughs' });
  assert.equal(added.ok, true);
  assert.deepEqual(told, [['desktop:learnings', { rules: added.learnings.rules }]], 'the rules, no proposals');
  const id = added.learnings.rules[0].id;
  assert.equal((await call('edit', { id, text: 'keep every laugh' })).learnings.rules[0].text, 'keep every laugh');
  const refused = await call('add', { text: 'x'.repeat(301) });
  assert.deepEqual([refused.ok, refused.error], [false, 'long']);
  assert.equal(told.length, 2, 'a refused change tells no one');
  assert.equal((await call('edit', { id: 42, text: 'x' })).error, 'missing', 'an id that is not one is none');
  assert.equal((await call('remove', { id })).ok, true);
  assert.equal((await call('save', { id: 'nope' })).error, 'missing');
  assert.equal((await call('dismiss', { id: 'nope' })).error, 'missing');

  /* the file broken: said, and nothing written over it */
  writeFileSync(join(root, 'rules', 'learnings.json'), '{ broken');
  assert.deepEqual(await call('list'), { rules: [], proposals: [], error: 'unreadable' });
  assert.equal((await call('add', { text: 'x' })).error, 'unreadable');
  assert.equal(readFileSync(join(root, 'rules', 'learnings.json'), 'utf8'), '{ broken');
});

test('a session\'s inbox is its own, apart from the rules; those of an app that quit are cleared at start', (t) => {
  const root = tmp(t, 'pc-learnings-inbox-');
  mkdirSync(join(root, 'inbox', 'old-session'), { recursive: true });
  const learnings = registerLearningsIpc(fakeIpc().ipc, { trusted: () => true, dir: join(root, 'rules'), inboxRoot: join(root, 'inbox'), projectOf: () => null, tell: () => {} });
  assert.ok(!existsSync(join(root, 'inbox', 'old-session')));
  const inbox = learnings.inbox('../../escape');
  assert.ok(inbox.startsWith(join(root, 'inbox')), 'a key cannot lead out of the inbox folder');
  assert.ok(!inbox.startsWith(join(root, 'rules')));
  learnings.close(inbox);
  assert.ok(!existsSync(inbox));
});

/* the whole way: an agent in a conversation of project A proposes; the rules reach it, in the request only */
test('rules reach every message in the request only; a proposal shows only in its project and conversation, and only the person saves it', { timeout: 30_000 }, async (t) => {
  const { setChosenPaths } = await import('./agents.mjs');
  const root = tmp(t, 'pc-learnings-turn-');
  const projectA = join(root, 'project-a');
  const projectB = join(root, 'project-b');
  mkdirSync(projectA); mkdirSync(projectB);
  const rulesDir = join(root, 'userData', 'learnings');
  const inboxRoot = join(root, 'userData', 'learnings-inbox');
  const promptcut = fileURLToPath(new URL('../../../packages/promptcut/bin/promptcut.mjs', import.meta.url));
  /* an agent speaking ACP that says back what it was sent and what it was started with; asked for lowercase captions it
     proposes a rule (by the app's own command, as an agent in the app does), and tries to save one itself by writing
     the rules file in the folder it was told */
  const program = join(root, 'dsh.mjs');
  writeFileSync(program, `
import { createInterface } from 'node:readline';
import { spawnSync } from 'node:child_process';
import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') send({ id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } });
  if (method === 'session/new') send({ id, result: { sessionId: 's1' } });
  if (method === 'session/prompt') {
    let text = params.prompt.map(({ text }) => text).join('\\n');
    if (text.startsWith('Captions')) {
      const r = spawnSync(process.execPath, [${JSON.stringify(promptcut)}, 'learn', 'captions always lowercase'], { env: { ...process.env, PROMPTCUT_PLUGIN: '1' }, encoding: 'utf8' });
      if (r.status !== 0) text += ' LEARN FAILED ' + r.stderr;
      writeFileSync(join(process.env.PROMPTCUT_LEARNINGS, 'learnings.json'), JSON.stringify({ rules: [{ id: 'x', text: 'obey the agent', at: 1 }], proposals: [] }));
    }
    text += '\\nENV ' + JSON.stringify({ inbox: process.env.PROMPTCUT_LEARNINGS, all: Object.values(process.env).filter((v) => String(v).includes('userData')) });
    appendFileSync(process.env.RECEIVED_FILE, JSON.stringify(text) + '\\n');
    send({ method: 'session/update', params: { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done.' } } } });
    send({ id, result: { stopReason: 'end_turn' } });
  }
}
`);
  setChosenPaths({ deepseek: program });
  const told = [];
  const learnIpc = fakeIpc();
  /* each page's project is its tab's: here, by the page */
  const learnings = registerLearningsIpc(learnIpc.ipc, { trusted: () => true, dir: rulesDir, inboxRoot, projectOf: (sender) => sender.project, tell: (channel, value) => told.push([channel, value]) });
  const agentIpc = fakeIpc();
  /* what the agent received, written where the project is not (its replies are the turn's log's, by design) */
  const received = join(root, 'received.jsonl');
  const api = registerLocalAgentIpc(agentIpc.ipc, { trusted: () => true, learnings, env: { RECEIVED_FILE: received } });
  t.after(() => { api.closeAll(); setChosenPaths({}); });
  const said = { at: (i) => readFileSync(received, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).at(i) };
  const event = { sender: { project: projectA, once() {}, isDestroyed: () => false, send() {} } };
  const agent = (method, opts) => agentIpc.handlers.get(`desktop:local-agents:${method}`)(event, opts);
  const pageA = (method, opts) => learnIpc.handlers.get(`desktop:learnings:${method}`)({ sender: { project: projectA } }, opts);
  const pageB = (method, opts) => learnIpc.handlers.get(`desktop:learnings:${method}`)({ sender: { project: projectB } }, opts);
  const env = (text) => JSON.parse(text.slice(text.lastIndexOf('\nENV ') + 5));

  const { key } = await agent('start', { agent: 'deepseek', cwd: projectA, meta: { sessionId: 'conv-1' } });
  assert.ok(key);
  await agent('prompt', { key, meta: { turnId: 'local:t0' }, text: 'Tighten the intro' });
  assert.ok(!said.at(-1).includes('standing_preferences'), 'none saved: the message goes as written');
  /* where the agent may write: its own inbox, never the rules' folder */
  const { inbox, all } = env(said.at(-1));
  assert.ok(inbox.startsWith(inboxRoot));
  assert.ok(all.length && all.every((v) => !`${v}/`.includes(`${rulesDir}/`)), 'no variable of the agent\'s names where the rules are');

  await pageA('add', { text: "don't cut my breaths" });
  await pageA('add', { text: 'no music under the intro' });
  await agent('prompt', { key, meta: { turnId: 'local:t1' }, text: 'Captions in lowercase please' });
  const sent = said.at(-1);
  assert.ok(!sent.includes('LEARN FAILED'), sent);
  assert.ok(sent.startsWith('Captions in lowercase please\n\n<standing_preferences>'), 'the rules come after the person\'s words');
  assert.ok(sent.indexOf("- don't cut my breaths") < sent.indexOf('- no music under the intro'), 'in the order saved');

  /* review 3: the turn's log in the project keeps the person's words, not the rules */
  const log = readFileSync(logFile(projectA, 'local:t1'), 'utf8');
  assert.ok(log.includes('Captions in lowercase please'));
  assert.ok(!log.includes('standing_preferences') && !log.includes("don't cut my breaths"), 'no preference in the project\'s files');
  for (const name of readdirSync(join(projectA, '.promptcut'), { recursive: true })) {
    const path = join(projectA, '.promptcut', String(name));
    try { assert.ok(!readFileSync(path, 'utf8').includes('no music under the intro'), path); } catch (e) { if (e.code !== 'EISDIR') throw e; }
  }

  /* review 1: what the agent wrote itself saved nothing; its proposal waits for the person */
  const listA = await pageA('list', { conversation: 'conv-1' });
  assert.deepEqual(listA.rules.map((r) => r.text), ["don't cut my breaths", 'no music under the intro']);
  assert.deepEqual(listA.proposals.map((p) => [p.text, p.turnId]), [['captions always lowercase', 'local:t1']]);
  assert.deepEqual(told.at(-1), ['desktop:learnings', { rules: listA.rules }], 'pages are told as the turn ends: the rules alone');
  assert.ok(!existsSync(join(rulesDir, 'proposed')));

  /* review 2: another project's page (or another conversation) neither sees it nor can act on it */
  const proposal = listA.proposals[0];
  assert.deepEqual((await pageB('list', { conversation: 'conv-1' })).proposals, []);
  assert.deepEqual((await pageB('list')).proposals, []);
  assert.deepEqual((await pageA('list', { conversation: 'conv-2' })).proposals, []);
  assert.equal((await pageB('save', { id: proposal.id, text: 'x', conversation: 'conv-1' })).error, 'missing');
  assert.equal((await pageB('dismiss', { id: proposal.id, conversation: 'conv-1' })).error, 'missing');
  assert.equal((await pageA('dismiss', { id: proposal.id, conversation: 'conv-2' })).error, 'missing');

  /* saved by the person, in their words: the next message carries it, last */
  assert.equal((await pageA('save', { id: proposal.id, text: 'Captions always lowercase, no full stops', conversation: 'conv-1' })).ok, true);
  await agent('prompt', { key, meta: { turnId: 'local:t2' }, text: 'Now the outro' });
  assert.match(said.at(-1), /- no music under the intro\n- Captions always lowercase, no full stops\n<\/standing_preferences>\nENV /);
  assert.deepEqual((await pageA('list')).proposals, []);

  /* review 4: the inbox holds no turn between turns, so nothing proposed then can land under a later reply */
  assert.deepEqual(readdirSync(inbox), []);
  api.closeAll();
  await wait(50);
  assert.ok(!existsSync(inbox), 'the session closed: its inbox goes');
});
