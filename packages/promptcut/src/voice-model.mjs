// @ts-check
/**
 * The voice model: Kokoro (82M, hexgrad, Apache-2.0), which speaks a voice-over on this computer, free and offline
 * (src/local-tts.mjs, Local services' `tts`). It is not part of the app: the person downloads it (Settings → General →
 * Voice-over, about 120 MB), each file checked against its sha256, into the shared home's models/kokoro-82m. Its files:
 * the model in its timestamped build (it says how long each sound lasts, so every word is timed), its symbols, the
 * English voices, and the dictionaries its words are read by (misaki's, American and British).
 */
import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { sharedHome } from './locations.mjs';

/** Each file: where it goes in the model's folder, where it is fetched from (pinned), its size and sha256. */
const FILES = /** @type {[string, string, number, string][]} */ ([
  ['model.onnx', 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX-timestamped/resolve/dd4401a9add81ac692d20e240d22ec9dda82cc29/onnx/model_quantized.onnx', 92361055, 'c0c02b3299fd97c34ea92a98e6d41eaa1a739c8f77bf685aac34bd7b34c1132c'],
  ['tokenizer.json', 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX-timestamped/resolve/dd4401a9add81ac692d20e240d22ec9dda82cc29/tokenizer.json', 3497, '77a02c8e164413299b4b4c403b14f8e0e1c1b727db4d46a09d6327b861060a34'],
  ['us_gold.json', 'https://raw.githubusercontent.com/hexgrad/misaki/fba1236595f2d2bf21d414ba6e57d25256afada3/misaki/data/us_gold.json', 3000469, 'dc414872a49a28ae6c141463d502fd945f3b2fde040484fdc47d00cc4612686f'],
  ['us_silver.json', 'https://raw.githubusercontent.com/hexgrad/misaki/fba1236595f2d2bf21d414ba6e57d25256afada3/misaki/data/us_silver.json', 3099517, 'de8f67be911bb6c659187b4a65fd966b6a30e56350e0f790d763210b053ac475'],
  ['gb_gold.json', 'https://raw.githubusercontent.com/hexgrad/misaki/fba1236595f2d2bf21d414ba6e57d25256afada3/misaki/data/gb_gold.json', 2838552, '29e62f4b60261c88f7f3c2c7811ca3825978948090b72d2b27d565b729282f71'],
  ['gb_silver.json', 'https://raw.githubusercontent.com/hexgrad/misaki/fba1236595f2d2bf21d414ba6e57d25256afada3/misaki/data/gb_silver.json', 3663898, '48131e2d92ccc41655f4543e87e0f938e71463eb5a54be7f0693bb712ebb6bce'],
  ['voices/af_alloy.bin', 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/1939ad2a8e416c0acfeecc08a694d14ef25f2231/voices/af_alloy.bin', 522240, 'c4a6b876047fd7fb472edf4ebd63cfac7c3b958a7cae7c106e8f038ca6308c45'],
  ['voices/af_aoede.bin', 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/1939ad2a8e416c0acfeecc08a694d14ef25f2231/voices/af_aoede.bin', 522240, '4a004c33430762e2461eedb2013fad808ef4ab3121f5300f554476caf58d8361'],
  ['voices/af_bella.bin', 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/1939ad2a8e416c0acfeecc08a694d14ef25f2231/voices/af_bella.bin', 522240, 'f69d836209b78eb8c66e75e3cda491e26ea838a3674257e9d4e5703cbaf55c8b'],
  ['voices/af_heart.bin', 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/1939ad2a8e416c0acfeecc08a694d14ef25f2231/voices/af_heart.bin', 522240, 'd583ccff3cdca2f7fae535cb998ac07e9fcb90f09737b9a41fa2734ec44a8f0b'],
  ['voices/af_jessica.bin', 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/1939ad2a8e416c0acfeecc08a694d14ef25f2231/voices/af_jessica.bin', 522240, 'a240a5e3c15b43563d6e923bdca8ef5613a23471d9b77653694012435df23bd8'],
  ['voices/af_kore.bin', 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/1939ad2a8e416c0acfeecc08a694d14ef25f2231/voices/af_kore.bin', 522240, '9be5221b6a941c04b561959b8ff0b06e809444dcc4ab7e75a7b23606f691819e'],
  ['voices/af_nicole.bin', 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/1939ad2a8e416c0acfeecc08a694d14ef25f2231/voices/af_nicole.bin', 522240, 'cd2191ab31b914ed7b318416b0e4440fdf392ddad9106a060819aa600a64f59a'],
  ['voices/af_nova.bin', 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/1939ad2a8e416c0acfeecc08a694d14ef25f2231/voices/af_nova.bin', 522240, '18778272caa0d0eebaea251c35fd635f038434f9eee5e691d02a174bd328414f'],
  ['voices/af_river.bin', 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/1939ad2a8e416c0acfeecc08a694d14ef25f2231/voices/af_river.bin', 522240, '00a2bcf82b1d86e8f19902ede58c65ccf6c0e43b44b7d74fad54e5d8933c9c30'],
  ['voices/af_sarah.bin', 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/1939ad2a8e416c0acfeecc08a694d14ef25f2231/voices/af_sarah.bin', 522240, '4409fbc125afabacc615d94db5398d847006a737b0247d6892b7a9a0007a2f0a'],
  ['voices/af_sky.bin', 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/1939ad2a8e416c0acfeecc08a694d14ef25f2231/voices/af_sky.bin', 522240, '4435255c9744f3f31659e0d714ab7689bf65d9e77ec1cce060f083912614f0b9'],
  ['voices/am_adam.bin', 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/1939ad2a8e416c0acfeecc08a694d14ef25f2231/voices/am_adam.bin', 522240, '162b035ed91cfc48b6046982184c645f72edcdd1b82843347f605d7bf7b15716'],
  ['voices/am_echo.bin', 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/1939ad2a8e416c0acfeecc08a694d14ef25f2231/voices/am_echo.bin', 522240, '3968b92c3c4cd1c4416dbded36c13eaa388a90d5788d02a13e4d781f5f8cf3c3'],
  ['voices/am_eric.bin', 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/1939ad2a8e416c0acfeecc08a694d14ef25f2231/voices/am_eric.bin', 522240, 'e8b5be17edd1e3636901ce7598baafe2dc8dd8ff707a0c23bf9e461add7e2832'],
  ['voices/am_fenrir.bin', 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/1939ad2a8e416c0acfeecc08a694d14ef25f2231/voices/am_fenrir.bin', 522240, 'c27989f741f7ee34d273a39d8a595cc0837d35f5ced9a29b7cc162614616df43'],
  ['voices/am_liam.bin', 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/1939ad2a8e416c0acfeecc08a694d14ef25f2231/voices/am_liam.bin', 522240, '52403be32fd047c6a44517cb0bcd6b134f2a18baa73e70ef41651e0eab921ade'],
  ['voices/am_michael.bin', 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/1939ad2a8e416c0acfeecc08a694d14ef25f2231/voices/am_michael.bin', 522240, '1d1f21dd8da39c30705cd4c75d039d265e9bc4a2a93ed09bc9e1b1225eb95ba1'],
  ['voices/am_onyx.bin', 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/1939ad2a8e416c0acfeecc08a694d14ef25f2231/voices/am_onyx.bin', 522240, 'da5d135b424164916d75a68ffb4c2abce3d7d5ccc82dd1ee6cf447ce286145e6'],
  ['voices/am_puck.bin', 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/1939ad2a8e416c0acfeecc08a694d14ef25f2231/voices/am_puck.bin', 522240, 'fcf73c989033e9233e0b98713eca600c8c74dcc1614b37009d5450ff4a2274a0'],
  ['voices/am_santa.bin', 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/1939ad2a8e416c0acfeecc08a694d14ef25f2231/voices/am_santa.bin', 522240, '61150cf726ab6c5ed7a99f90a304f91f5a72c00c592e89ec94e5df11c319227a'],
  ['voices/bf_alice.bin', 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/1939ad2a8e416c0acfeecc08a694d14ef25f2231/voices/bf_alice.bin', 522240, '08afa6ba24da61ea5e8efa139e5aadc938d83f0a6da5a900adaf763ac1da5573'],
  ['voices/bf_emma.bin', 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/1939ad2a8e416c0acfeecc08a694d14ef25f2231/voices/bf_emma.bin', 522240, '669fe0647f9dd04fcab92f1439a40eeb4c8b4ab1f82e4996fe3d918ce4a63b73'],
  ['voices/bf_isabella.bin', 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/1939ad2a8e416c0acfeecc08a694d14ef25f2231/voices/bf_isabella.bin', 522240, '3754352c4aaa46d17f27654ab7518d65b62ad6163a0f55a5f4330c2da2c4e94f'],
  ['voices/bf_lily.bin', 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/1939ad2a8e416c0acfeecc08a694d14ef25f2231/voices/bf_lily.bin', 522240, '5e0ee32ebe64a467124976b14e69590746f1c4ce41a12b587a50c862edfea335'],
  ['voices/bm_daniel.bin', 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/1939ad2a8e416c0acfeecc08a694d14ef25f2231/voices/bm_daniel.bin', 522240, '6b3194bbceffb746733cbc22c8f593dd44e401a71d53895a2dca891bc595a1e8'],
  ['voices/bm_fable.bin', 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/1939ad2a8e416c0acfeecc08a694d14ef25f2231/voices/bm_fable.bin', 522240, 'f889083196807b4adb15e9204252165f503b8d33d3982e681c52443c49d798f1'],
  ['voices/bm_george.bin', 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/1939ad2a8e416c0acfeecc08a694d14ef25f2231/voices/bm_george.bin', 522240, 'c4b235a4c1f2cd3b939fed08b899ce9385638b763f7b73a59616c4fc9bd6c9bc'],
  ['voices/bm_lewis.bin', 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/1939ad2a8e416c0acfeecc08a694d14ef25f2231/voices/bm_lewis.bin', 522240, 'b8f671cef828c30e66fdf0b0756a76bba58f6bb3398cbbf27058642acbcedb97'],
]);
export const VOICE_MODEL_BYTES = FILES.reduce((n, f) => n + f[2], 0);
export const VOICE_MODEL_NAME = 'Kokoro';

/** Where the model is (or goes). */
export const voiceModelDir = () => join(sharedHome(), 'models', 'kokoro-82m');
/** Its mark: every file of it fetched and checked, named for what is listed of them. */
const okFile = () => join(voiceModelDir(), `.ok-${createHash('sha256').update(FILES.map((f) => f[3]).join()).digest('hex').slice(0, 12)}`);

/** Whether the model can speak now. */
export const voiceModelReady = () => existsSync(okFile());

/**
 * The voices, best first (as Kokoro's makers grade them). `language`: en-US or en-GB, which also says which
 * dictionary its words are read by.
 * @typedef {{ voiceId: string, name: string, language: 'en-US' | 'en-GB', gender: 'f' | 'm', description: string }} Voice
 */
/** @type {Voice[]} */
export const VOICES = [
  ['af_heart', 'Heart', 'warm and natural; the best voice'],
  ['af_bella', 'Bella', 'bright and lively'],
  ['bf_emma', 'Emma', 'clear, calm'],
  ['af_nicole', 'Nicole', 'soft and close, almost a whisper'],
  ['am_michael', 'Michael', 'steady, friendly'],
  ['am_fenrir', 'Fenrir', 'deep'],
  ['am_puck', 'Puck', 'playful'],
  ['af_aoede', 'Aoede', 'smooth'],
  ['af_kore', 'Kore', 'even, plain'],
  ['af_sarah', 'Sarah', 'light'],
  ['bf_isabella', 'Isabella', 'gentle'],
  ['bm_george', 'George', 'older, measured'],
  ['bm_fable', 'Fable', 'storyteller'],
  ['af_nova', 'Nova', 'crisp'],
  ['af_alloy', 'Alloy', 'neutral'],
  ['af_sky', 'Sky', 'airy'],
  ['bm_lewis', 'Lewis', 'low'],
  ['am_echo', 'Echo', 'flat'],
  ['am_eric', 'Eric', 'casual'],
  ['am_liam', 'Liam', 'young'],
  ['am_onyx', 'Onyx', 'low, slow'],
  ['bf_alice', 'Alice', 'plain'],
  ['bf_lily', 'Lily', 'young'],
  ['bm_daniel', 'Daniel', 'plain'],
  ['af_jessica', 'Jessica', 'chatty'],
  ['af_river', 'River', 'relaxed'],
  ['am_santa', 'Santa', 'jolly, for fun'],
  ['am_adam', 'Adam', 'rough'],
].map(([voiceId, name, description]) => ({
  voiceId, name, description,
  language: /** @type {'en-US' | 'en-GB'} */ (voiceId[0] === 'b' ? 'en-GB' : 'en-US'),
  gender: /** @type {'f' | 'm'} */ (voiceId[1]),
}));

/** @type {{ received: number, done: Promise<void> } | null} */
let fetching = null;
/** @type {string | undefined} */
let lastError;
/** @type {AbortController | null} */
let stopping = null;

/** Where the model stands: ready, coming (how much is here), or what went wrong last. */
export function voiceModelState() {
  return {
    name: VOICE_MODEL_NAME, bytes: VOICE_MODEL_BYTES, ready: voiceModelReady(),
    ...(fetching ? { received: fetching.received } : {}),
    ...(lastError && !fetching && !voiceModelReady() ? { error: lastError } : {}),
  };
}

/**
 * The model fetched now, one file after another, each checked as it comes and kept only when whole and right; one
 * already here and right is kept. `onDone`: told once it is ready. One fetch at a time: a second call waits for it.
 * @param {() => void | Promise<void>} [onDone]
 */
export function fetchVoiceModel(onDone) {
  if (fetching) return fetching.done;
  lastError = undefined;
  stopping = new AbortController();
  const signal = stopping.signal;
  const job = { received: 0, done: Promise.resolve() };
  job.done = (async () => {
    const dir = voiceModelDir();
    for (const [path, url, bytes, sha256] of FILES) {
      const target = join(dir, path);
      if (existsSync(target) && sum(readFileSync(target)) === sha256) { job.received += bytes; continue; }
      await fetchFile(target, url, bytes, sha256, signal, (n) => { job.received += n; });
    }
    writeFileSync(okFile(), '');
    await onDone?.();
  })().catch((e) => { lastError = signal.aborted ? undefined : e instanceof Error ? e.message : String(e); })
    .finally(() => { fetching = null; stopping = null; });
  fetching = job;
  return job.done;
}

/** The model's files thrown away (a fetch running stopped first). */
export async function removeVoiceModel() {
  stopping?.abort();
  await fetching?.done;
  rmSync(voiceModelDir(), { recursive: true, force: true });
}

const sum = (/** @type {Buffer} */ bytes) => createHash('sha256').update(bytes).digest('hex');

/**
 * One file fetched to `target` under a name of its own until it is whole and checked.
 * @param {string} target @param {string} url @param {number} bytes @param {string} sha256 @param {AbortSignal} signal
 * @param {(n: number) => void} progress
 */
async function fetchFile(target, url, bytes, sha256, signal, progress) {
  const part = `${target}.part-${randomUUID()}`;
  const hash = createHash('sha256');
  let received = 0;
  await mkdir(dirname(target), { recursive: true });
  try {
    const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(60 * 60_000)]) });
    if (!response.ok || !response.body) throw new Error(`The voice model download returned HTTP ${response.status}.`);
    await pipeline(Readable.fromWeb(/** @type {any} */ (response.body)), async function* (chunks) {
      for await (const chunk of chunks) {
        received += chunk.length;
        if (received > bytes) throw new Error('A voice model file is bigger than it should be.');
        hash.update(chunk);
        progress(chunk.length);
        yield chunk;
      }
    }, createWriteStream(part, { flags: 'wx' }), { signal });
    if (received !== bytes) throw new Error('The voice model download is incomplete.');
    if (hash.digest('hex') !== sha256) throw new Error('A voice model file does not match its checksum.');
    await rename(part, target);
  } finally {
    await rm(part, { force: true });
  }
}
