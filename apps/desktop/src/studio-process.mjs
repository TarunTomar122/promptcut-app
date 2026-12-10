/**
 * Studio, inside the app: an Electron utility process running the open-source Studio (the `promptcut` package's
 * `startStudio`), serving the window's page (shell/) as its editor. It is the machine's Studio (`advertise`): an
 * agent's `promptcut open` finds it and shows its project in the app's window, not in a browser.
 *
 * Talks to the main process over `process.parentPort`:
 *   → { type: 'ready', origin, pagesOrigin, key }   listening
 *   → { type: 'failed', code, message }              could not start (code 'EADDRINUSE': the port is taken)
 *   → { type: 'browser', state: 'downloading' | 'ready' | 'failed', message? }   the headless browser pages draw in
 *   → { type: 'ffmpeg', found }                      whether ffmpeg and ffprobe are on the PATH (video pictures, sound, export)
 *   → { type: 'open', url }                          Studio wants something shown in the person's browser
 *   → { type: 'ask', id, text }                      a question for the person's agent's own model (askAgent)
 *   → { type: 'ask-cancel', id }                     that question no longer wanted
 *   ← { type: 'answer-part', id, delta }             a piece of it as it comes (asked with `stream`)
 *   ← { type: 'answer', id, text | error, code? }    its answer
 *   ← { type: 'quit' }                               stop (history is written first)
 *   ← { type: 'working', folders }                   the folders the chat's agents are working in now (not deletable)
 *   → { type: 'release', id, folder }                a project folder about to be renamed: the chat's idle agents in it stop
 *   ← { type: 'released', id }                       they have
 *   → { type: 'secrets:read' }                       as it starts: Studio's own key and its keys' vault
 *   ← { type: 'secrets', key?, vault? }              (studio-secrets.mjs), on this channel only; none: keys plain
 *
 * With them, Studio's key lives in memory only (run.json names the agents' key: `keepKey`) and the person's service
 * keys are sealed in providers.json with the vault (the `promptcut` package's keys.mjs).
 */
import { appEnv } from 'promptcut/kernel/brand-compat';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createRequire, enableCompileCache } from 'node:module';
import { dirname, join } from 'node:path';
import { launch } from 'promptcut/browser';
import { recordProblem } from 'promptcut/problems';
import { nodeProgram } from 'promptcut/node-program';

process.on('uncaughtExceptionMonitor', (error, origin) => {
  recordProblem({ area: 'studio', step: origin, what: `${error?.name ?? 'Error'}: ${error?.message ?? String(error)}`, code: error?.code });
});

const parent = process.parentPort;
const send = (message) => parent.postMessage(message);

/** Studio's own key and its keys' vault, from the main process (none: the keychain is not there, or did not open) */
const secrets = new Promise((resolve) => {
  const take = ({ data }) => { if (data?.type === 'secrets') { parent.off('message', take); resolve(data); } };
  parent.on('message', take);
  send({ type: 'secrets:read' });
});

let studio = null;
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  await studio?.close().catch(() => {});
  process.exit(0);
}
/** the folders the chat's agents are working in, as the main process last told */
let working = [];
/** the questions asked of the person's agent, waiting for their answers, by id; and those asked to hear each piece */
const asking = new Map();
const hearing = new Map();
/** the folders being let go of before a rename, by id */
const releasing = new Map();
parent.on('message', ({ data }) => {
  if (data?.type === 'quit') void stop();
  if (data?.type === 'working' && Array.isArray(data.folders)) working = data.folders.filter((f) => typeof f === 'string');
  if (data?.type === 'answer-part' && typeof data.delta === 'string') hearing.get(data.id)?.(data.delta);
  if (data?.type === 'answer') asking.get(data.id)?.(data);
  if (data?.type === 'released') releasing.get(data.id)?.();
  /* the login shell read anew (Studio started with last launch's): its PATH and proxies for the programs it starts from now on */
  if (data?.type === 'env' && data.env && typeof data.env === 'object') {
    for (const [key, value] of Object.entries(data.env)) {
      if (typeof value === 'string') process.env[key] = value; else if (value === null) delete process.env[key];
    }
  }
});

/**
 * One question answered by the person's agent's own model (the main process picks the agent and asks it, with no
 * chat): Studio's own work that needs a model, such as translating subtitles.
 * @param {string} text @param {AbortSignal} [signal] @param {import('./studio.mjs').WritingModel} [model]
 * @param {import('./studio.mjs').WritingImage[]} [images] @param {(piece: string) => void} [onText] each piece as it comes
 * @returns {Promise<string>}
 */
function askAgent(text, signal, model, images, onText) {
  const id = randomUUID();
  return new Promise((resolve, reject) => {
    const cancel = () => { asking.delete(id); hearing.delete(id); send({ type: 'ask-cancel', id }); reject(signal?.reason ?? new Error('stopped')); };
    if (onText) hearing.set(id, onText);
    asking.set(id, (answer) => {
      asking.delete(id);
      hearing.delete(id);
      signal?.removeEventListener('abort', cancel);
      if (typeof answer.text === 'string') resolve(answer.text);
      else reject(Object.assign(new Error(String(answer.error ?? 'The agent did not answer.')), answer.code ? { code: answer.code } : {}));
    });
    signal?.addEventListener('abort', cancel, { once: true });
    send({ type: 'ask', id, text, model, images, ...(onText ? { stream: true } : {}) });
  });
}

/**
 * A project folder about to be renamed: the main process closes the chat's sessions in it that are between turns (each
 * agent's process works in the folder, and Windows will not rename a folder under that). At most RELEASE_WAIT_MS.
 * @param {string} folder @returns {Promise<void>}
 */
function release(folder) {
  const id = randomUUID();
  return new Promise((done) => {
    const finish = () => { clearTimeout(timer); releasing.delete(id); done(); };
    const timer = setTimeout(finish, RELEASE_WAIT_MS);
    releasing.set(id, finish);
    send({ type: 'release', id, folder });
  });
}
const RELEASE_WAIT_MS = 5000;

const port = Number(appEnv.PROMPTCUT_STUDIO_PORT);
try {
  /* Studio's modules compiled once and kept (Node's compile cache): later starts skip their parsing */
  if (appEnv.PROMPTCUT_HOME) enableCompileCache?.(join(appEnv.PROMPTCUT_HOME, 'cache', 'compile'));
  const [{ key, vault }, { startStudio, vaultSealer }] = await Promise.all([secrets, import('promptcut/server')]);
  studio = await startStudio({
    ...(key && vault ? { key, keepKey: true, sealer: vaultSealer(Buffer.from(vault, 'hex')) } : {}),
    port: Number.isInteger(port) ? port : 0,
    advertise: true,
    openBrowser: (url) => send({ type: 'open', url }),
    /* another app (or `promptcut open`) asked this Studio to stop: the window still needs it, so it stays and says so */
    stays: true,
    working: () => working,
    askAgent,
    /* the person's own Studio: it keeps the record of their media up to date (media-index.mjs) */
    indexMedia: true,
    release,
    /* the window's page, Studio's editor with the chat beside it (shell/), in place of the editor alone */
    ...(appEnv.PROMPTCUT_EDITOR_DIR ? { editorDir: appEnv.PROMPTCUT_EDITOR_DIR } : {}),
  });
  send({ type: 'ready', origin: studio.origin, pagesOrigin: studio.pagesOrigin, key: studio.key });
} catch (e) {
  send({ type: 'failed', code: e?.code ?? null, message: e?.message ?? String(e) });
  process.exit(1);
}

/* Check ffmpeg/ffprobe asynchronously so Studio's event loop isn't blocked during initial renderer requests. */
const hasBin = (bin) => new Promise((resolve) => {
  execFile(bin, ['-version'], { windowsHide: true }, (err) => resolve(!err));
});
void Promise.all([hasBin('ffmpeg'), hasBin('ffprobe')]).then(([a, b]) => send({ type: 'ffmpeg', found: a && b }));

/* Defer headless Chromium check slightly so it doesn't compete for CPU/disk during initial project open. */
setTimeout(async () => {
  try {
    await (await launch()).close();
    send({ type: 'browser', state: 'ready' });
  } catch (e) {
    if (!/Executable doesn't exist/.test(e?.message ?? '')) send({ type: 'browser', state: 'failed', message: e?.message ?? String(e) });
    else {
      send({ type: 'browser', state: 'downloading' });
      const promptcut = dirname(createRequire(import.meta.url).resolve('promptcut/package.json'));
      const cli = join(dirname(createRequire(join(promptcut, 'package.json')).resolve('playwright-core/package.json')), 'cli.js');
      const node = nodeProgram();
      const child = spawn(node.command, [node.file(cli), 'install', 'chromium-headless-shell'], { env: node.env, stdio: 'ignore', windowsHide: true });
      child.once('exit', (code) => send(code === 0 ? { type: 'browser', state: 'ready' } : { type: 'browser', state: 'failed', message: `the download stopped (${code})` }));
      child.once('error', (error) => send({ type: 'browser', state: 'failed', message: error.message }));
    }
  }
}, 1500).unref();
