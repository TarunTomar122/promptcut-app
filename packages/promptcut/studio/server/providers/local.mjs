// @ts-check
/**
 * Local services as a provider: transcripts (asr) by Whisper and backgrounds taken out of pictures (cutout) by BiRefNet,
 * run on this computer, free and offline. It takes no key: it is connected while one of its models is installed and on
 * (Settings → Services → Local services; src/local-models.mjs), and makes only the kinds it has such a model of, with
 * those models. Each run is a process of its own (src/local-run.mjs).
 */
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { modelEntry, modelOn, modelReady } from '../../../src/local-models.mjs';
import { nodeProgram } from '../../../src/node-program.mjs';
import { ffmpeg } from '../../../src/media-tools.mjs';
import { landing, madePicture, needed, round } from './common.mjs';

/** @typedef {import('./contract.mjs').Provider} Provider @typedef {import('./contract.mjs').Verb} Verb */

const NAME = 'Local services';
/** Every model it could run, by kind, the default first. */
const ALL = /** @type {Partial<Record<Verb, { id: string, name: string }[]>>} */ ({
  asr: [{ id: 'whisper-small', name: 'Whisper Small' }, { id: 'whisper-large-v3-turbo', name: 'Whisper Large v3 Turbo' }],
  cutout: [{ id: 'birefnet-lite', name: 'BiRefNet Lite' }],
});

/** The models installed and on, by kind. */
function usable() {
  return Object.fromEntries(Object.entries(ALL).map(([verb, models]) => [verb, (models ?? []).filter((m) => {
    const entry = modelEntry(m.id);
    return entry && modelReady(entry) && modelOn(entry);
  })]));
}

/** The kinds with a model. @param {Partial<Record<Verb, unknown[]>>} models */
const kinds = (models) => /** @type {Verb[]} */ (Object.keys(models).filter((verb) => (models[/** @type {Verb} */ (verb)] ?? []).length > 0));

const RUN = fileURLToPath(new URL('../../../src/local-run.mjs', import.meta.url));

/**
 * What it has now: read when first asked and again on `refresh`, not as this module loads (src/local-models.mjs, which
 * says what is installed, may be loading still when this is read: they reach each other through the library).
 * @type {ReturnType<typeof usable> | null}
 */
let have = null;
const now = () => (have ??= usable());

/** Persistent worker for local ONNX models (reuses loaded Whisper/BiRefNet pipelines across calls, frees RAM after 60s idle). */
/** @type {{ proc: ReturnType<typeof spawn>, busy: boolean, idle: ReturnType<typeof setTimeout> | null, current: { reqId: number, done: (v: any) => void, fail: (e: Error) => void } | null } | null} */
let localWorker = null;
let localReqSeq = 0;
/** @type {Array<() => void>} */
const localQueue = [];

function killLocalWorker() {
  const w = localWorker;
  if (!w) return;
  localWorker = null;
  if (w.idle) { clearTimeout(w.idle); w.idle = null; }
  try { w.proc.kill('SIGKILL'); } catch { /* gone */ }
}

function getLocalWorker() {
  if (localWorker && localWorker.proc.exitCode == null && localWorker.proc.signalCode == null) {
    if (localWorker.idle) { clearTimeout(localWorker.idle); localWorker.idle = null; }
    return localWorker;
  }
  const node = nodeProgram();
  const proc = spawn(node.command, [node.file(RUN), '--worker'], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, env: node.env });
  proc.unref();
  /** @type {{ proc: ReturnType<typeof spawn>, busy: boolean, idle: ReturnType<typeof setTimeout> | null, current: { reqId: number, done: (v: any) => void, fail: (e: Error) => void } | null }} */
  const w = { proc, busy: false, idle: null, current: null };
  const rl = createInterface({ input: /** @type {NodeJS.ReadableStream} */ (proc.stdout), crlfDelay: Infinity });
  rl.on('line', (line) => {
    let msg = null;
    try { msg = JSON.parse(line); } catch { return; }
    const cur = w.current;
    if (!cur || msg?.reqId !== cur.reqId) return;
    w.current = null;
    if (msg.error) cur.fail(new Error(msg.error));
    else cur.done(msg.result);
  });
  const died = (/** @type {string} */ reason) => {
    if (localWorker === w) localWorker = null;
    if (w.idle) { clearTimeout(w.idle); w.idle = null; }
    const cur = w.current;
    w.current = null;
    if (cur) cur.fail(new Error(reason));
  };
  proc.on('error', (e) => died(`the model stopped: ${e.message}`));
  proc.on('exit', () => died('the model stopped: no answer'));
  localWorker = w;
  return w;
}

/** A model run (local-run.mjs --worker, on Promptcut's Node), stopped with `signal`; what it printed, or a sentence saying why it failed. */
function runLocal(/** @type {string[]} */ args, /** @type {AbortSignal | undefined} */ signal) {
  return new Promise((done, fail) => {
    if (signal?.aborted) { fail(new Error('stopped')); return; }
    const start = () => {
      if (signal?.aborted) { fail(new Error('stopped')); localQueue.shift()?.(); return; }
      const w = getLocalWorker();
      w.busy = true;
      const reqId = ++localReqSeq;
      let settled = false;
      const finish = (/** @type {() => void} */ cb) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        w.busy = false;
        const next = localQueue.shift();
        if (next) next();
        else if (localWorker === w) {
          w.idle = setTimeout(() => killLocalWorker(), 60_000);
          w.idle.unref();
        }
        cb();
      };
      const onAbort = () => {
        /* Abort kills the in-flight worker immediately so the user's Stop is instant. */
        if (w.current?.reqId === reqId) {
          w.current = null;
          killLocalWorker();
        }
        finish(() => fail(new Error('stopped')));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      w.current = {
        reqId,
        done: (v) => finish(() => done(v)),
        fail: (e) => finish(() => fail(e)),
      };
      const [verb, id, ...rest] = args;
      w.proc.stdin?.write(`${JSON.stringify({ reqId, verb, id, rest })}\n`);
    };
    if (localWorker?.busy) localQueue.push(start);
    else start();
  });
}

/** Run an installed local Whisper model over 16 kHz mono f32le PCM without writing a project transcript.
 * @param {string} samples @param {AbortSignal} [signal] @param {string} [model] @param {string} [prompt]
 */
export function localSpeech(samples, signal, model = usable().asr?.at(-1)?.id, prompt) {
  if (!model) throw new Error('Speech isn’t set up. Open Settings → Setup, or install a Whisper model in Settings → Services → Local services.');
  return runLocal(['asr', model, samples, ...(prompt ? [prompt] : [])], signal);
}

/** @type {Provider} */
export default {
  id: 'local',
  name: NAME,
  env: '',
  keysUrl: '',
  billingUrl: '',
  /* the kinds it has a model of now (refresh), and those models */
  get verbs() { return kinds(now()); },
  get models() { return now(); },
  ready: () => kinds(usable()).length > 0,
  refresh: async function () { have = usable(); },
  async run(verb, args, ctx) {
    const models = usable()[verb] ?? [];
    const model = models.find((m) => m.id === ctx.model) ?? models[0];
    if (!model) throw new Error(`No local model for ${verb} is installed and on: install one in Studio (Settings → Services → Local services).`);
    const tmp = await mkdtemp(join(tmpdir(), 'promptcut-local-'));
    try {
      if (verb === 'asr') {
        const src = needed(args, 'src');
        const samples = join(tmp, 'speech.f32');
        ctx.say(`Transcribing on this computer with ${model.name}…`);
        await ffmpeg(['-i', join(ctx.root, src), '-vn', '-ac', '1', '-ar', '16000', '-f', 'f32le', samples], { what: 'reading the speech' }).done;
        const seconds = (await readFile(samples)).length / 4 / 16000;
        const { text, words } = /** @type {{ text: string, words: { token: string, start: number, end: number }[] }} */ (await localSpeech(samples, ctx.signal, model.id));
        return {
          files: [],
          index: [{ src, dur: round(seconds), text, words, transcribed: true }],
          receipt: { provider: 'local', model: model.id, src, text, words: words.length },
        };
      }
      if (verb === 'cutout') {
        const src = needed(args, 'src');
        const path = landing('image', args.out, 'png');
        const out = join(tmp, 'cutout.png');
        ctx.say(`Taking the background out on this computer with ${model.name}…`);
        const { kept } = /** @type {{ kept: number }} */ (await runLocal(['cutout', model.id, join(ctx.root, src), out], ctx.signal));
        const made = madePicture({ path, bytes: new Uint8Array(await readFile(out)), prompt: '', provider: 'local', model: model.id,
          notes: kept < 0.01 ? ['Almost nothing was kept: the model found no one thing the picture is of.'] : [] });
        return { ...made, index: made.index.map((row) => ({ ...row, from: { mode: 'cutout', src, provider: 'local', model: model.id } })) };
      }
      throw new Error(`${NAME} does not do ${verb}.`);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  },
};

