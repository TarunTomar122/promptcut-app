import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { findWhisperCli, sharedWhisperModel, whisperModel } from '../../src/whisper-cli.mjs';
import { modelEntry, setModelOn } from '../../src/local-models.mjs';
import { HttpError, json } from './http.mjs';
import { localModels } from './local-models.mjs';
import { localModelsChanged } from './providers/index.mjs';

const TURBO = {
  url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q8_0.bin',
  bytes: 874188075,
  sha256: '317eb69c11673c9de1e1f0d459b253999804ec71ac4c23c17ecf5fbe24e259a1',
};
const NATIVE_NAME = 'Whisper Large v3 Turbo';

export async function downloadWhisperModel(target, { url, bytes, sha256 }, progress, { stallMs = 60_000 } = {}) {
  const part = `${target}.part-${randomUUID()}`;
  const hash = createHash('sha256');
  let received = 0;
  await mkdir(dirname(target), { recursive: true });
  // A stalled transfer can keep returning the same byte count through a
  // healthy status endpoint. Bound inactivity separately from total time.
  const stalled = new AbortController();
  const timer = setTimeout(() => stalled.abort(), stallMs);
  try {
    const signal = AbortSignal.any([stalled.signal, AbortSignal.timeout(2 * 60 * 60_000)]);
    const response = await fetch(url, { signal });
    if (!response.ok || !response.body) throw new Error(`Download returned HTTP ${response.status}.`);
    await pipeline(Readable.fromWeb(response.body), async function* (chunks) {
      for await (const chunk of chunks) {
        if (chunk.length) timer.refresh();
        received += chunk.length;
        if (received > bytes) throw new Error('Unexpected speech model size.');
        hash.update(chunk);
        yield chunk;
        progress(received);
      }
    }, createWriteStream(part, { flags: 'wx' }), { signal });
    if (received !== bytes) throw new Error('Incomplete speech model download.');
    if (hash.digest('hex') !== sha256) throw new Error('Speech model checksum mismatch.');
    await rename(part, target);
  } catch (error) {
    if (stalled.signal.aborted) throw new Error('Speech model download timed out.', { cause: error });
    throw error;
  } finally {
    clearTimeout(timer);
    await rm(part, { force: true });
  }
}

let nativeDownload = null;
let nativeError;
let cliCheck;
let checkedAt = 0;

function checkWhisperCli() {
  if (!cliCheck || Date.now() - checkedAt > 5000) {
    checkedAt = Date.now();
    cliCheck = findWhisperCli().then((cli) => {
      if (!cli) checkedAt = 0;
      return cli;
    });
  }
  return cliCheck;
}

export async function speechSetupRoute(req, res, parts, checkCli = checkWhisperCli) {
  if (parts.length || !['GET', 'POST'].includes(req.method)) throw new HttpError(404, 'No such setup action.');

  const cli = await checkCli();
  if (cli && whisperModel()) return json(res, 200, { name: NATIVE_NAME, bytes: TURBO.bytes, ready: true });

  const speech = localModels().filter((m) => m.kind === 'asr');
  const ready = speech.findLast((m) => m.on);
  if (ready) {
    await localModelsChanged();
    return json(res, 200, { name: ready.name, bytes: ready.bytes, ready: true });
  }
  let local = speech.find((m) => m.installing)
    ?? speech.findLast((m) => m.installed)
    ?? speech.find((m) => m.id === 'whisper-small');
  /* the tool missing matters only when no local model is installed or coming: one that is can still be turned on */
  if (process.platform === 'darwin' && !cli && !nativeDownload && !local?.installed && !local?.installing) {
    return json(res, 200, { missingTool: true });
  }
  if (!nativeDownload && (local?.installed || local?.installing || !cli)) {
    if (!local) throw new HttpError(503, 'The local speech model is unavailable.');
    if (req.method === 'POST') {
      const id = local.id;
      setModelOn(true, modelEntry(id));
      local = localModels().find((m) => m.id === id);
      if (local.on) await localModelsChanged();
    }
    return json(res, 200, { name: local.name, bytes: local.bytes, ready: local.on, installed: local.installed,
      received: local.installing?.bytes, error: local.failed ? local.error ?? 'Download failed.' : undefined });
  }
  if (req.method === 'POST' && !nativeDownload) {
    nativeError = undefined;
    const job = { received: 0 };
    nativeDownload = job;
    void downloadWhisperModel(sharedWhisperModel(), TURBO, (received) => { job.received = received; })
      .catch((error) => { nativeError = error.message; })
      .finally(() => { nativeDownload = null; });
  }
  return json(res, 200, { name: NATIVE_NAME, bytes: TURBO.bytes, ready: false, received: nativeDownload?.received, error: nativeError });
}
