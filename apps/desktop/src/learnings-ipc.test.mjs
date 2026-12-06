import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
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

/* an ACP agent of the kind told its instructions in its first message, that repeats the person's message back in
   small pieces (user_message_chunk), as some do */
const echoingAgent = (root) => {
  const program = join(root, 'dsh.mjs');
  writeFileSync(program, `
import { createInterface } from 'node:readline';
import { appendFileSync } from 'node:fs';
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
const update = (sessionId, u) => send({ method: 'session/update', params: { sessionId, update: u } });
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') send({ id, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} } }, authMethods: [] } });
  if (method === 'session/new') send({ id, result: { sessionId: 's1' } });
  if (method === 'session/resume') send({ id, result: {} });
  if (method === 'session/prompt') {
    const blocks = params.prompt.map(({ text }) => text);
    appendFileSync(process.env.RECEIVED_FILE, JSON.stringify({ blocks, env: process.env }) + '\\n');
    const all = blocks.join('\\n');
    for (let i = 0; i < all.length; i += 7) update(params.sessionId, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: all.slice(i, i + 7) } });
    update(params.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done.\\n[[learn: captions always lowercase]]' } });
    send({ id, result: { stopReason: 'end_turn' } });
  }
}
`);
  return program;
};

/** the app's pieces for an agent conversation in `project`, its rules in `rulesDir`: as the app has them after (re)starting */
const appFor = ({ project, rulesDir, received }) => {
  const learnIpc = fakeIpc();
  const learnings = registerLearningsIpc(learnIpc.ipc, { trusted: () => true, dir: rulesDir, projectOf: () => project, tell: () => {} });
  const agentIpc = fakeIpc();
  const api = registerLocalAgentIpc(agentIpc.ipc, { trusted: () => true, learnings, env: { RECEIVED_FILE: received } });
  const paged = [];
  const event = { sender: { once() {}, isDestroyed: () => false, send: (_channel, data) => paged.push(JSON.stringify(data)) } };
  return {
    api, paged,
    agent: (method, opts) => agentIpc.handlers.get(`desktop:local-agents:${method}`)(event, opts),
    page: (method, opts) => learnIpc.handlers.get(`desktop:learnings:${method}`)({ sender: {} }, opts),
  };
};

test('the rules go with an agent\'s instructions, never its messages; its echo in pieces leaves none in the project or the page', { timeout: 60_000 }, async (t) => {
  const { setChosenPaths } = await import('./agents.mjs');
  const root = tmp(t, 'pc-learnings-turn-');
  const project = projectWith(root, 'project', ['conv-1']);
  const rulesDir = join(root, 'userData', 'learnings');
  const received = join(root, 'received.jsonl');
  setChosenPaths({ deepseek: echoingAgent(root) });
  const app = appFor({ project, rulesDir, received });
  t.after(() => { app.api.closeAll(); setChosenPaths({}); });
  const all = () => readFileSync(received, 'utf8').trim().split('\n').map((l) => JSON.parse(l));

  await app.page('add', { text: "don't cut my breaths" });
  await app.page('add', { text: 'zebra captions, no music under the intro' });
  const { key } = await app.agent('start', { agent: 'deepseek', cwd: project, meta: { sessionId: 'conv-1' } });
  await app.agent('prompt', { key, meta: { turnId: 'local:t1' }, text: 'Captions in lowercase please' });
  await app.agent('prompt', { key, meta: { turnId: 'local:t2' }, text: 'Now the outro' });
  const [first, second] = all();
  assert.equal(first.blocks.length, 2, 'its instructions, then the person\'s message');
  assert.ok(first.blocks[0].includes('zebra captions'));
  assert.equal(first.blocks[1], 'Captions in lowercase please', 'the person\'s message carries no rule');
  assert.deepEqual(second.blocks, ['Now the outro'], 'nor any later one');
  assert.ok(!('PROMPTCUT_LEARNINGS' in first.env) && Object.values(first.env).every((v) => !`${v}/`.includes(`${rulesDir}/`)), 'nor where they are kept');
  /* repeated back in pieces of seven characters: put together, then passed on without the rules */
  for (const name of readdirSync(join(project, '.promptcut'), { recursive: true })) {
    const path = join(project, '.promptcut', String(name));
    try { assert.ok(!readFileSync(path, 'utf8').includes('zebra'), path); } catch (e) { if (e.code !== 'EISDIR') throw e; }
  }
  assert.ok(app.paged.every((p) => !p.includes('zebra') && !p.includes('breaths')), 'nothing of them reaches the page');
  const echoed = app.paged.map((p) => JSON.parse(p)).filter((p) => p.update?.sessionUpdate === 'user_message_chunk').map((p) => p.update.content.text);
  assert.ok(echoed.some((text) => text.includes('Captions in lowercase please')), 'the person\'s words, put together, are passed on');
  assert.ok(readFileSync(logFile(project, 'local:t1'), 'utf8').includes('Captions in lowercase please'));
});

test('a rule changed while a session is open reaches its very next turn; one changed while a conversation was closed reaches it as it is taken up, also after the app starts again', { timeout: 60_000 }, async (t) => {
  const { setChosenPaths } = await import('./agents.mjs');
  const root = tmp(t, 'pc-learnings-version-');
  const project = projectWith(root, 'project', ['conv-1']);
  const rulesDir = join(root, 'userData', 'learnings');
  const received = join(root, 'received.jsonl');
  setChosenPaths({ deepseek: echoingAgent(root) });
  let app = appFor({ project, rulesDir, received });
  t.after(() => { app.api.closeAll(); setChosenPaths({}); });
  const last = () => JSON.parse(readFileSync(received, 'utf8').trim().split('\n').at(-1)).blocks;

  await app.page('add', { text: 'zebra captions' });
  const { key } = await app.agent('start', { agent: 'deepseek', cwd: project, meta: { sessionId: 'conv-1' } });
  await app.agent('prompt', { key, meta: { turnId: 'local:t1' }, text: 'One' });
  /* changed between turns, the session still open: the next message (a follow-up sent at once) has them */
  const [rule] = (await app.page('list')).rules;
  await app.page('edit', { id: rule.id, text: 'yak-wool captions' });
  await app.agent('prompt', { key, meta: { turnId: 'local:t2' }, text: 'Two' });
  assert.equal(last().length, 2, 'the rules now, then the message');
  assert.ok(last()[0].includes('yak-wool captions') && !last()[0].includes('zebra'));
  assert.equal(last()[1], 'Two');
  await app.agent('prompt', { key, meta: { turnId: 'local:t3' }, text: 'Three' });
  assert.deepEqual(last(), ['Three'], 'told once');

  /* the conversation closed, then a rule changed: told as it is taken up */
  app.api.closeAll();
  await app.page('add', { text: 'okapi titles' });
  let again = await app.agent('start', { agent: 'deepseek', cwd: project, resume: 's1', meta: { sessionId: 'conv-1' } });
  assert.ok(again.info?.resumed);
  await app.agent('prompt', { key: again.key, meta: { turnId: 'local:t4' }, text: 'Four' });
  assert.ok(last()[0].includes('okapi titles') && last()[0].includes('yak-wool captions'));
  /* closed and taken up with nothing changed: nothing told */
  app.api.closeAll();
  again = await app.agent('start', { agent: 'deepseek', cwd: project, resume: 's1', meta: { sessionId: 'conv-1' } });
  await app.agent('prompt', { key: again.key, meta: { turnId: 'local:t5' }, text: 'Five' });
  assert.deepEqual(last(), ['Five']);

  /* the app quits; the person deletes every rule after it starts again; the conversation is taken up: told none now */
  app.api.closeAll();
  app = appFor({ project, rulesDir, received });
  for (const r of (await app.page('list')).rules) await app.page('remove', { id: r.id });
  again = await app.agent('start', { agent: 'deepseek', cwd: project, resume: 's1', meta: { sessionId: 'conv-1' } });
  await app.agent('prompt', { key: again.key, meta: { turnId: 'local:t6' }, text: 'Six' });
  assert.match(last()[0], /None now: any given before no longer apply/);
  assert.equal(last()[1], 'Six');
  /* and the app remembers which it told, after starting again too */
  app.api.closeAll();
  app = appFor({ project, rulesDir, received });
  again = await app.agent('start', { agent: 'deepseek', cwd: project, resume: 's1', meta: { sessionId: 'conv-1' } });
  await app.agent('prompt', { key: again.key, meta: { turnId: 'local:t7' }, text: 'Seven' });
  assert.deepEqual(last(), ['Seven']);
  assert.ok(existsSync(join(rulesDir, 'told.json')), 'kept in the app\'s data');
});

/* an agent whose instructions are fixed as it starts (the app's own, as Claude Code and Codex): started again in place */
test('an agent with fixed system instructions is started again on its conversation before the next turn, its picked model kept', { timeout: 60_000 }, async (t) => {
  const root = tmp(t, 'pc-learnings-restart-');
  const project = projectWith(root, 'project', ['conv-1']);
  const rulesDir = join(root, 'userData', 'learnings');
  const bodies = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      const parsed = JSON.parse(body || '{}');
      bodies.push(parsed);
      const chunk = (choice) => `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 0, model: parsed.model, choices: [choice] })}\n\n`;
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(chunk({ index: 0, delta: { role: 'assistant', content: 'ok' }, finish_reason: null }) + chunk({ index: 0, delta: {}, finish_reason: 'stop' }) + 'data: [DONE]\n\n');
    });
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}/v1`;
  const own = (id) => ({ id, name: id, api: 'openai-completions', baseUrl: url, keyEnv: `PROMPTCUT_BYOK_KEY_${id}`, model: id, levels: ['auto'], effort: 'auto' });
  const learnIpc = fakeIpc();
  const learnings = registerLearningsIpc(learnIpc.ipc, { trusted: () => true, dir: rulesDir, projectOf: () => project, tell: () => {} });
  const agentIpc = fakeIpc();
  const api = registerLocalAgentIpc(agentIpc.ipc, { trusted: () => true, learnings,
    harness: async () => ({ home: join(root, 'pi-home'), models: [own('first'), own('second')], model: 'first', env: { PROMPTCUT_BYOK_KEY_first: 'sk', PROMPTCUT_BYOK_KEY_second: 'sk' } }) });
  t.after(() => api.closeAll());
  const event = { sender: { once() {}, isDestroyed: () => false, send() {} } };
  const agent = (method, opts) => agentIpc.handlers.get(`desktop:local-agents:${method}`)(event, opts);
  const page = (method, opts) => learnIpc.handlers.get(`desktop:learnings:${method}`)({ sender: {} }, opts);
  const system = (body) => JSON.stringify(body.messages.find((m) => m.role === 'system' || m.role === 'developer'));

  await page('add', { text: 'zebra captions' });
  const { key, info } = await agent('start', { agent: 'byok', cwd: project, meta: { sessionId: 'conv-1' } });
  const model = info.configOptions.find((o) => o.category === 'model');
  assert.ok((await agent('set-option', { key, configId: model.id, value: 'second' })).ok);
  await agent('prompt', { key, meta: { turnId: 'local:r1' }, text: 'One' });
  assert.ok(system(bodies.at(-1)).includes('zebra captions'));
  assert.equal(bodies.at(-1).model, 'second');
  const [rule] = (await page('list')).rules;
  await page('edit', { id: rule.id, text: 'yak-wool captions' });
  const r = await agent('prompt', { key, meta: { turnId: 'local:r2' }, text: 'Two' });
  assert.ok(r.ok, r.error);
  assert.ok(system(bodies.at(-1)).includes('yak-wool captions') && !system(bodies.at(-1)).includes('zebra'), 'started again with the rules now');
  assert.equal(bodies.at(-1).model, 'second', 'the model picked is kept');
  assert.ok(JSON.stringify(bodies.at(-1).messages).includes('One'), 'on the same conversation');
  for (const m of bodies.at(-1).messages.filter((x) => x.role === 'user')) assert.ok(!JSON.stringify(m).includes('yak-wool'), 'never in a message of the person\'s');
});

test('Claude Code and Codex are told the rules in their system instructions; a conversation of another kind taken up again after a change, again', async () => {
  const { sessionInstructions, retoldPreferences, agentInstructions } = await import('./agents.mjs');
  const note = learningsNote([{ text: 'zebra captions' }]);
  assert.equal(sessionInstructions(null, note), `${agentInstructions(null)}${note}`);
  assert.equal(sessionInstructions(null, ''), agentInstructions(null));
  assert.ok(retoldPreferences(note).endsWith(note));
  assert.match(retoldPreferences(''), /None now/);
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
