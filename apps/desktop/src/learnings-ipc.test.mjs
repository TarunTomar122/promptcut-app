import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerLearningsIpc } from './learnings-ipc.mjs';
import { registerLocalAgentIpc } from './local-agents-ipc.mjs';

const fakeIpc = () => {
  const handlers = new Map();
  return { handlers, ipc: { handle: (channel, fn) => handlers.set(channel, fn) } };
};

test('the chat lists, adds, edits and deletes rules; each change is told to every page; refused ones say why', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-learnings-ipc-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const told = [];
  const { handlers, ipc } = fakeIpc();
  registerLearningsIpc(ipc, { trusted: (event) => event.ok, dir, tell: (channel, value) => told.push([channel, value]) });
  const call = (name, opts) => handlers.get(`desktop:learnings:${name}`)({ ok: true }, opts);
  assert.throws(() => handlers.get('desktop:learnings:list')({ ok: false }), /not the window/);

  assert.deepEqual(call('list'), { rules: [], proposals: [] });
  const added = call('add', { text: 'keep the laughs' });
  assert.equal(added.ok, true);
  assert.equal(told.length, 1);
  assert.deepEqual(told[0][0], 'desktop:learnings');
  const id = added.learnings.rules[0].id;
  assert.equal(call('edit', { id, text: 'keep every laugh' }).learnings.rules[0].text, 'keep every laugh');
  const refused = call('add', { text: 'x'.repeat(301) });
  assert.deepEqual([refused.ok, refused.error], [false, 'long']);
  assert.equal(told.length, 2, 'a refused change tells no one');
  assert.equal(call('edit', { id: 42, text: 'x' }).error, 'missing', 'an id that is not one is none');
  assert.equal(call('remove', { id }).ok, true);
  assert.deepEqual(call('list').rules, []);
  assert.equal(call('save', { id: 'nope' }).error, 'missing');
  assert.equal(call('dismiss', { id: 'nope' }).error, 'missing');
});

test('every message of a conversation carries the saved rules after its words; what the agent proposes shows under its turn, saved only by the person', { timeout: 30_000 }, async (t) => {
  const { setChosenPaths } = await import('./agents.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'pc-learnings-turn-'));
  const cwd = join(dir, 'project');
  const learningsDir = join(dir, 'learnings');
  const { mkdirSync } = await import('node:fs');
  mkdirSync(cwd);
  const promptcut = fileURLToPath(new URL('../../../packages/promptcut/bin/promptcut.mjs', import.meta.url));
  /* an agent speaking ACP that says back what it was sent, and proposes a rule (by the app's own command, as an
     agent in the app does) when the person asks for lowercase captions */
  const program = join(dir, 'dsh.mjs');
  writeFileSync(program, `
import { createInterface } from 'node:readline';
import { spawnSync } from 'node:child_process';
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') send({ id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } });
  if (method === 'session/new') send({ id, result: { sessionId: 's1' } });
  if (method === 'session/prompt') {
    const text = params.prompt.map(({ text }) => text).join('\\n');
    if (text.startsWith('Captions')) {
      const r = spawnSync(process.execPath, [${JSON.stringify(promptcut)}, 'learn', 'captions always lowercase'], { env: { ...process.env, PROMPTCUT_PLUGIN: '1' }, encoding: 'utf8' });
      if (r.status !== 0) text += ' LEARN FAILED ' + r.stderr;
    }
    send({ method: 'session/update', params: { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } });
    send({ id, result: { stopReason: 'end_turn' } });
  }
}
`);
  setChosenPaths({ deepseek: program });
  const told = [];
  const learnIpc = fakeIpc();
  const learnings = registerLearningsIpc(learnIpc.ipc, { trusted: () => true, dir: learningsDir, tell: (channel, value) => told.push([channel, value]) });
  const agentIpc = fakeIpc();
  const api = registerLocalAgentIpc(agentIpc.ipc, { trusted: () => true, env: { PROMPTCUT_LEARNINGS: learningsDir }, learnings });
  t.after(() => { api.closeAll(); setChosenPaths({}); rmSync(dir, { recursive: true, force: true }); });
  const said = [];
  const event = { sender: { once() {}, isDestroyed: () => false, send(_channel, data) {
    if (data.update?.sessionUpdate === 'agent_message_chunk') said.push(data.update.content.text);
  } } };
  const agent = (method, opts) => agentIpc.handlers.get(`desktop:local-agents:${method}`)(event, opts);
  const rules = (method, opts) => learnIpc.handlers.get(`desktop:learnings:${method}`)({}, opts);

  const { key } = await agent('start', { agent: 'deepseek', cwd, meta: { sessionId: 'conv-1' } });
  assert.ok(key);
  /* none saved: the message goes as written */
  await agent('prompt', { key, meta: { turnId: 'local:t0' }, text: 'Tighten the intro' });
  assert.ok(said.at(-1).endsWith('\nTighten the intro'), said.at(-1));
  assert.ok(!said.at(-1).includes('standing_preferences'));

  rules('add', { text: "don't cut my breaths" });
  rules('add', { text: 'no music under the intro' });
  await agent('prompt', { key, meta: { turnId: 'local:t1' }, text: 'Captions in lowercase please' });
  const sent = said.at(-1);
  assert.ok(!sent.includes('LEARN FAILED'), sent);
  assert.ok(sent.startsWith('Captions in lowercase please\n\n<standing_preferences>'), 'the rules come after the person\'s words');
  assert.ok(sent.indexOf("- don't cut my breaths") < sent.indexOf('- no music under the intro'), 'in the order saved');
  assert.match(sent, /the message wins/);

  /* proposed, not saved: shown under the turn it was made in */
  const now = rules('list');
  assert.deepEqual(now.rules.map((r) => r.text), ["don't cut my breaths", 'no music under the intro']);
  assert.deepEqual(now.proposals.map((p) => [p.text, p.turnId]), [['captions always lowercase', 'local:t1']]);
  assert.deepEqual(told.at(-1), ['desktop:learnings', now], 'the pages are told as the turn ends');
  assert.ok(!existsSync(join(learningsDir, 'proposed')) || readdirSync(join(learningsDir, 'proposed')).length === 0);

  /* saved by the person, in their words: the next message carries it, last */
  assert.equal(rules('save', { id: now.proposals[0].id, text: 'Captions always lowercase, no full stops' }).ok, true);
  await agent('prompt', { key, meta: { turnId: 'local:t2' }, text: 'Now the outro' });
  assert.match(said.at(-1), /- no music under the intro\n- Captions always lowercase, no full stops\n<\/standing_preferences>$/);
  assert.deepEqual(rules('list').proposals, []);
});
