/**
 * The preload's `promptcutNative` (src/preload.cjs), as little as the window needs to show a project and its chat:
 * nothing of the app runs (no agents, no IPC); a pasted file is "kept" (told to the test, window.__kept). Run in the
 * page (its source is put there as it is).
 */
export function fakeNative() {
  const stop = () => () => {};
  const conversations = { current: null, sessions: [] };
  window.sent = [];
  let roster = [];
  const listeners = new Set();
  window.connectTestAgent = () => {
    roster = [{ id: 'codex', name: 'Codex', shown: true, status: 'ready', models: [] }];
    for (const listener of listeners) listener(roster);
  };
  /* any part not written out: `on…` listens (and never hears), anything else answers nothing */
  const rest = (path) => new Proxy({}, {
    get(target, key) {
      if (typeof key !== 'string' || key === 'then') return undefined;
      if (key in target) return target[key];
      return () => (key.startsWith('on') ? () => {} : Promise.resolve(undefined));
    },
  });
  const part = (path, own) => Object.assign(rest(path), own);
  const native = {
    platform: 'darwin',
    hello: async () => ({ flavor: 'test', version: '0.0.0', ffmpeg: true, update: null, chatOpen: true, chatWidth: 420, chatMin: 340, studioMin: 640, fullScreen: false }),
    pathForFile: () => '',
    revealPath: async () => {},
    pickFolder: async () => null,
    capture: async () => null,
    conversations: part('conversations', {
      list: async () => conversations, listMany: async (ids) => Object.fromEntries(ids.map((id) => [id, conversations])),
      open: async () => {}, onSelect: stop, edit: async () => true, onEdit: stop, publish: () => {}, onChanged: stop,
    }),
    tabs: part('tabs', { list: async () => [], onChange: stop, onPick: stop, onCovered: stop }),
    agents: part('agents', {
      list: async () => roster, refreshModels: async () => [],
      onChange: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    }),
    connectors: part('connectors', { list: async () => [], onChange: stop }),
    localAgents: part('localAgents', {
      list: async () => roster, running: async () => [], onEvent: stop,
      probe: async () => ({ ok: true, info: { configOptions: [] } }),
      start: async () => ({ ok: true, key: 'local-only', info: { resumed: false, sessionId: 'test', configOptions: [] } }),
      prompt: async (_key, text, _meta, images) => {
        window.sent.push({ text, pictures: images?.length ?? 0 });
        return { ok: true, stopReason: 'end_turn' };
      },
    }),
    chat: part('chat', {
      load: async () => null,
      unsaved: async () => [],
      describePaths: async (paths) => paths.map(() => ({ error: 'not here' })),
      /* the composer keeps a pasted file in the project (desktop-attachments `add`) */
      saveAttachment: async (project, name, bytes, options) => {
        await window.__kept({ project, name, size: bytes.byteLength, picture: options?.picture === true });
        return { path: `${project}/.promptcut/attachments/${name}` };
      },
    }),
    skills: part('skills', { list: async () => null, texts: async () => [], changed: async () => {} }),
    learnings: part('learnings', { list: async () => ({ rules: [], proposals: [] }), onChange: stop }),
    prefs: { get: async () => ({}), set: async () => {}, onChange: stop },
    browser: part('browser', { onState: stop, onFocusAddress: stop }),
    saveLayout: () => {}, setTheme: () => {}, setLanguage: () => {},
    onFullScreen: stop, onToggleChat: stop, onOpenSettings: stop, onStudioBrowser: stop, onFfmpeg: stop, onUpdate: stop,
    retryFfmpeg: async () => {}, restartToUpdate: async () => ({ ok: false }), updateState: async () => null, checkForUpdate: async () => null,
  };
  return part('native', native);
}
