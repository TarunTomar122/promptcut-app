import assert from 'node:assert/strict';
import { exposeLegacyHost } from 'promptcut/kernel/brand-compat';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import { DESKTOP_TITLEBAR_HEIGHT, workspaceChatWidth } from '../../../packages/promptcut/studio/ui/src/lib/workspaces.ts';
import { ATTACH_MAX_BYTES, readAttach } from './attach-limits.mjs';

const bridgeSource = readFileSync(new URL('../shell/bridge.ts', import.meta.url), 'utf8');
const apiSource = readFileSync(new URL('../../../packages/promptcut/studio/ui/src/api.ts', import.meta.url), 'utf8');

// Run the real bridge and API together; only their native, DOM and network boundaries are replaced.
function loadSource(context, source) {
  const js = ts.transpileModule(source.replace(/^import .*;\n/gm, ''), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
  vm.runInContext(js.replace(/^export /gm, '').replace(/^\{\s*\};?$/gm, ''), context);
}
function harness() {
  const requests = [], sockets = [], timers = [];
  const events = new Map();
  const element = () => ({ style: {}, dataset: {}, toggleAttribute() {} });
  const column = element();
  const location = { pathname: '/projects/a', protocol: 'http:', host: 'localhost:4787' };
  const native = {
    platform: 'linux',
    hello: async () => ({ chatOpen: true, chatWidth: 420, chatMin: 340, studioMin: 640, fullScreen: false }),
    agents: {}, localAgents: {}, chat: {}, skills: {},
    conversations: { onSelect() {}, onEdit() {} },
    setTheme() {}, setLanguage() {}, onFullScreen() {}, onToggleChat() {},
  };
  const context = vm.createContext({
    Event,
    window: Object.assign(new EventTarget(), { promptcutNative: native }),
    location,
    history: Object.fromEntries(['pushState', 'replaceState'].map((method) => [method, (_state, _title, url) => { location.pathname = url; }])),
    document: { documentElement: element(), getElementById: () => column, createElement: element, head: { append() {} } },
    MutationObserver: class { observe() {} },
    WebSocket: class {
      constructor(url) { this.url = url; sockets.push(this); }
      close() { this.closed = true; }
      emit(event) { this.onmessage({ data: JSON.stringify(event) }); }
    },
    setTimeout: (fn) => { timers.push(fn); return timers.length; },
    clearTimeout: (id) => { timers[id - 1] = null; },
    innerWidth: 1280,
    DESKTOP_TITLEBAR_HEIGHT,
    workspaceChatWidth,
    exposeLegacyHost,
    readAttach,
    earlyProject: () => null, // no answer was asked for ahead of the page
    addEventListener: (name, listener) => events.set(name, listener),
    flushSync: (fn) => fn(),
    fetch: (url, init) => new Promise((resolve) => {
      requests.push({ url, init, respond: (body, status = 200) => resolve({ ok: status < 400, status, json: async () => body }) });
    }),
  });
  loadSource(context, bridgeSource);
  context.studioHost = context.window.promptcutHost;
  loadSource(context, apiSource);
  const api = vm.runInContext('api', context);
  const projectEvents = vm.runInContext('projectEvents', context);
  const bridge = context.window.promptcutDesktop;
  const changed = [];
  bridge.onProject((project) => changed.push({ ...project }));
  return {
    api, bridge, native, requests, changed, sockets, column, host: context.window.promptcutHost, panel: context.window.promptcutHost.panel, notifications: context.window.promptcutHost.notifications,
    subscribe: (id = 'a', listener = () => {}) => projectEvents(id, listener),
    reconnect: () => { sockets.at(-1).onclose(); timers.at(-1)(); sockets.at(-1).onopen(); },
    navigate: (path) => context.history.pushState(null, '', path),
  };
}
const project = (name = 'Untitled', id = 'a') => ({ id, name, path: `/projects/${name}`, openedAt: 1, missing: false });
const shown = (p) => ({ id: p.id, name: p.name, path: p.path });
const tick = () => new Promise((resolve) => setImmediate(resolve));
async function opened(h) {
  h.requests[0].respond({ projects: [project()] });
  await h.bridge.hello();
}

test('the conversation is docked at the window edge below the project titlebar', async () => {
  const h = harness();
  await opened(h);
  assert.equal(h.column.style.top, `${DESKTOP_TITLEBAR_HEIGHT}px`);
  /* Promptcut: the chat starts on the right of the work */
  assert.equal(h.column.style.left, 'auto');
  assert.equal(h.column.style.right, '0px');
  h.panel.setWidth(800);
  assert.equal(h.column.style.width, '640px', 'Studio keeps its minimum in the full 1280px window');
  h.panel.setPlacement({ side: 'left', libraryDock: 'left' });
  assert.equal(h.column.style.left, '0px');
});

test('the chat places its own column from its menu, and Studio and the chat are both told', async () => {
  const h = harness();
  await opened(h);
  const told = [], seen = [];
  h.panel.onChange((state) => told.push([state.side, state.libraryDock]));
  h.bridge.onPlacement((placement) => seen.push(placement));
  h.panel.setPlacement({ side: 'left', libraryDock: 'chat' });
  h.bridge.setPlacement({ side: 'right', libraryDock: 'top' });
  assert.equal(h.column.style.right, '0px');
  assert.equal(`${h.panel.side}/${h.panel.libraryDock}`, 'right/top');
  assert.equal(told.at(-1).join('/'), 'right/top', 'Studio keeps it for every editor');
  assert.equal(JSON.stringify(seen.at(-1)), JSON.stringify({ side: 'right', libraryDock: 'top' }));
  assert.equal(JSON.stringify(h.bridge.placement()), JSON.stringify({ side: 'right', libraryDock: 'top' }));
  h.bridge.setAssetsOpen(false);
  h.panel.setAssetsTop(300);
  assert.equal(h.column.style.top, `${DESKTOP_TITLEBAR_HEIGHT}px`, 'closed, the assets take nothing');
  h.bridge.setAssetsOpen(true);
  assert.equal(h.bridge.assetsOverlay(), false, 'above the chat, the assets leave the conversation showing');
  assert.equal(h.column.style.top, `${DESKTOP_TITLEBAR_HEIGHT + 300}px`, 'the column split: the chat below the assets');
  h.native.saveLayout = () => {};
  h.panel.setOpen(false);
  assert.equal(h.bridge.assetsOpen(), false, 'in the column, they close with it');
  h.panel.setOpen(true);
  h.bridge.setPlacement({ side: 'right', libraryDock: 'chat' });
  h.bridge.setAssetsOpen(true);
  assert.equal(h.bridge.assetsOverlay(), true, 'in the column, over the chat');
  assert.equal(h.column.style.top, `${DESKTOP_TITLEBAR_HEIGHT}px`);
});

test('the notification bridge defaults missing preferences to off and keeps explicit choices', async () => {
  const h = harness();
  let prefs = {}, changed;
  h.native.prefs = {
    get: async () => prefs,
    set: async (next) => { prefs = { ...prefs, ...next }; },
    onChange: (listener) => { changed = listener; return () => {}; },
  };
  assert.equal(await h.notifications.get(), false);
  const seen = [];
  h.notifications.onChange((on) => seen.push(on));
  changed({}); changed({ notify: true }); changed({ notify: false });
  assert.deepEqual(seen, [false, true, false]);
  await h.notifications.set(true);
  assert.equal(await h.notifications.get(), true);
  await h.notifications.set(false);
  assert.equal(await h.notifications.get(), false);
});

test('a confirmed rename updates the existing chat immediately, ahead of its pending project lookup', async () => {
  const h = harness();
  const chat = h.bridge.chat;
  const renamed = project('My film');
  const rename = h.api.rename('a', renamed.name);
  assert.equal(h.requests[1].url, '/api/projects/a');
  assert.equal(h.requests[1].init.method, 'PATCH');
  h.requests[1].respond({ project: renamed });
  assert.equal((await rename).path, renamed.path);
  assert.deepEqual(h.changed, [shown(renamed)]);
  h.requests[0].respond({ projects: [project()] });
  assert.deepEqual({ ...(await h.bridge.hello()).project }, shown(renamed));
  assert.equal(h.bridge.chat, chat, 'the same chat bridge stays attached');
});

test('project reads cannot restore an old folder after a confirmed rename', async () => {
  const h = harness();
  await opened(h);
  const oldFilm = h.api.read('a');
  const rename = h.api.rename('a', 'My film');
  h.requests[2].respond({ project: project('My film') });
  await rename;
  h.requests[1].respond({ project: project(), text: '', rev: '' });
  await oldFilm;
  assert.deepEqual({ ...(await h.bridge.hello()).project }, shown(project('My film')));
  assert.deepEqual(h.changed.map((p) => p.name), ['Untitled', 'My film']);
});

test('the shared project stream updates chat for a rename in another page', async () => {
  const h = harness();
  await opened(h);
  const received = [];
  h.subscribe('a', (event) => received.push(event.type));
  h.subscribe('a');
  assert.equal(h.sockets.length, 1);
  const renamed = project('Renamed elsewhere');
  h.sockets[0].emit({ type: 'project', project: renamed });
  h.sockets[0].emit({ type: 'followed', file: null, rev: '' });
  assert.deepEqual({ ...(await h.bridge.hello()).project }, shown(renamed));
  assert.deepEqual(h.changed.map((p) => p.name), ['Untitled', 'Renamed elsewhere']);
  assert.deepEqual(received, ['project', 'followed']);
  assert.equal(h.requests.length, 1, 'current project metadata needs no extra HTTP lookup');
});

test('the project snapshot on reconnect repairs a rename missed while disconnected', async () => {
  const h = harness();
  await opened(h);
  const received = [];
  h.subscribe('a', (event) => received.push(event.type));
  h.reconnect();
  assert.equal(h.sockets.length, 2);
  h.sockets[1].emit({ type: 'project', project: project('Renamed while offline') });
  assert.deepEqual({ ...(await h.bridge.hello()).project }, shown(project('Renamed while offline')));
  assert.deepEqual(received, ['followed', 'files', 'history', 'project']);
});

test('an initial project snapshot prevents an older list response from restoring the old folder', async () => {
  const h = harness();
  h.subscribe();
  h.sockets[0].emit({ type: 'project', project: project('Current folder') });
  h.requests[0].respond({ projects: [project()] });
  assert.deepEqual({ ...(await h.bridge.hello()).project }, shown(project('Current folder')));
});

test('an earlier project-list response cannot replace the project reached by navigation', async () => {
  const h = harness();
  h.navigate('/projects/b');
  h.requests[1].respond({ projects: [project('Project B', 'b')] });
  await h.bridge.hello();
  h.requests[0].respond({ projects: [project()] });
  await tick();
  assert.deepEqual(h.changed, [shown(project('Project B', 'b'))]);
  assert.deepEqual({ ...(await h.bridge.hello()).project }, shown(project('Project B', 'b')));
});

test('a previous project rename does not cancel the newly opened project lookup', async () => {
  const h = harness();
  await opened(h);
  const rename = h.api.rename('a', 'Renamed A');
  h.subscribe('a');
  h.navigate('/projects/b');
  h.requests[1].respond({ project: project('Renamed A') });
  await rename;
  h.sockets[0].emit({ type: 'project', project: project('Renamed A again') });
  h.requests[2].respond({ projects: [project('Project B', 'b')] });
  assert.deepEqual({ ...(await h.bridge.hello()).project }, shown(project('Project B', 'b')));
});

test('leaving keeps the chat mounted and returning invalidates reads from the earlier visit', async () => {
  const h = harness();
  await opened(h);
  const chat = h.bridge.chat;
  h.navigate('/projects/a');
  h.navigate('/');
  assert.equal(h.column.hidden, true);
  assert.deepEqual({ ...(await h.bridge.hello()).project }, shown(project()));
  assert.equal(h.bridge.chat, chat);
  assert.deepEqual(h.changed, [shown(project())], 'no null/reset project notification on leaving');
  h.navigate('/projects/a');
  assert.equal(h.column.hidden, false);
  h.requests[1].respond({ projects: [project('Earlier visit')] });
  await tick();
  assert.deepEqual(h.changed.map((p) => p.name), ['Untitled']);
  h.requests[2].respond({ projects: [project('Current visit')] });
  assert.deepEqual({ ...(await h.bridge.hello()).project }, shown(project('Current visit')));
});

test('late events from an unsubscribed project stream cannot overwrite its next visit', async () => {
  const h = harness();
  await opened(h);
  const stop = h.subscribe();
  stop();
  assert.equal(h.sockets[0].closed, true);
  h.navigate('/');
  h.navigate('/projects/a');
  h.subscribe();
  h.sockets[1].emit({ type: 'project', project: project('Current visit') });
  h.sockets[0].emit({ type: 'project', project: project('Previous visit') });
  h.requests[1].respond({ projects: [project()] });
  assert.deepEqual({ ...(await h.bridge.hello()).project }, shown(project('Current visit')));
});

test('a refused rename leaves the chat path unchanged and preserves the reason for Studio', async () => {
  const h = harness();
  await opened(h);
  const rename = h.api.rename('a', 'My film');
  h.requests[1].respond({ error: 'Stop the agent first.', code: 'agent-running' }, 409);
  await assert.rejects(rename, (error) => error.status === 409 && error.body.code === 'agent-running');
  assert.deepEqual(h.changed, [shown(project())]);
});

test('Studio hands the chat a few pictures only, refused whole before anything is copied, and each request is heard once', async () => {
  const h = harness();
  await opened(h);
  h.native.saveLayout = () => {};
  const png = (size = 64) => { const b = new Uint8Array(size); b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]); return b.buffer; };
  const file = (over = {}) => ({ name: 'frame.png', type: 'image/png', bytes: png(), ...over });
  /* nobody listening yet: nothing is kept for a listener that comes later */
  h.host.attach({ files: [file()], text: 'at 0:01 ' });
  const heard = [];
  const stop = h.bridge.onAttach((request) => heard.push(request));
  assert.equal(heard.length, 0, 'the request before is not given again');
  h.host.attach({ files: [file()], text: 'at 0:01 ' });
  assert.equal(heard.length, 1);
  assert.equal(heard[0].files[0].name, 'frame.png');
  assert.equal(heard[0].text, 'at 0:01 ');
  for (const [request, why] of [
    [{ files: [] }, /at least one/],
    [{ files: Array.from({ length: 5 }, () => file()) }, /at most 4/],
    [{ files: [file({ type: 'application/pdf' })] }, /PNG, JPEG or WebP/],
    [{ files: [file({ type: 'image/svg+xml' })] }, /PNG, JPEG or WebP/],
    [{ files: [file({ type: 'image/jpeg' })] }, /says it is image\/jpeg but is image\/png/],
    [{ files: [file({ bytes: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]).buffer })] }, /PNG, JPEG or WebP/],
    [{ files: [file({ bytes: png(ATTACH_MAX_BYTES + 1) })] }, /at most 25 MB/],
    [{ files: [file({ bytes: 'not bytes' })] }, /ArrayBuffer/],
    [null, /files, text/],
  ]) assert.throws(() => h.host.attach(request), why);
  assert.equal(heard.length, 1, 'a refused request reaches nobody');
  stop();
  h.host.attach({ files: [file()] });
  assert.equal(heard.length, 1, 'stopped listening, nothing more');
});
