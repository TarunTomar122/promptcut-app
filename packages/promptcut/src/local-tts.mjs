// @ts-check
/**
 * A voice-over spoken on this computer: Kokoro (src/voice-model.mjs) on the WebAssembly onnxruntime the app has, the
 * text read into its phonemes by its dictionaries (kokoro-g2p.mjs), nothing sent anywhere. Long text is spoken a
 * sentence or a few at a time (the model takes about 500 sounds at once) and the pieces put one after another. The
 * model says how long each sound lasts, so every word as written comes back timed, as captions need.
 * Run in a process of its own (local-run.mjs `tts`), so its memory is given back when it is done.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { availableParallelism } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { pieces, spoken } from './kokoro-g2p.mjs';
import { VOICES, voiceModelDir, voiceModelReady } from './voice-model.mjs';

const RATE = 24000;
/** The most sounds spoken at once: the model's 510, with room. */
const MOST = 400;
/** A pause between paragraphs (a blank line in the text), in seconds. */
const PARAGRAPH_S = 0.35;

/** @typedef {{ token: string, start: number, end: number }} Word */

/**
 * `text` spoken by `voice` (a Kokoro voice id, VOICES) at `speed` (1 is its own pace; 0.5 to 2), written to `out` as a
 * 24 kHz mono WAV. Returns its length in seconds and each word as written, timed.
 * @param {{ text: string, voice: string, speed?: number, out: string }} ask
 * @returns {Promise<{ dur: number, words: Word[] }>}
 */
export async function speak({ text, voice, speed = 1, out }) {
  if (!voiceModelReady()) throw new Error('The voice model is not downloaded: Settings → General → Voice-over.');
  const known = VOICES.find((v) => v.voiceId === voice);
  if (!known) throw new Error(`No voice "${voice}": use one of ${VOICES.map((v) => v.voiceId).join(', ')}.`);
  const dir = voiceModelDir();
  const british = known.language === 'en-GB';
  const dict = { gold: readJson(join(dir, british ? 'gb_gold.json' : 'us_gold.json')), silver: readJson(join(dir, british ? 'gb_silver.json' : 'us_silver.json')) };
  const vocab = /** @type {Record<string, number>} */ (readJson(join(dir, 'tokenizer.json')).model.vocab);
  const style = readFloats(join(dir, 'voices', `${voice}.bin`));
  const ort = await runtime();
  const session = await ort.InferenceSession.create(readFileSync(join(dir, 'model.onnx')), { logSeverityLevel: 3 });

  const written = pieces(text);
  /** @type {Float32Array[]} */
  const audio = [];
  let at = 0;
  /** each written word's time: from its first sound's start to its last's end */
  const times = written.map(() => ({ start: Infinity, end: -Infinity }));
  for (const paragraph of paragraphs(text)) {
    if (audio.length) { audio.push(new Float32Array(Math.round(PARAGRAPH_S * RATE))); at += PARAGRAPH_S; }
    for (const chunk of chunks(spoken(paragraph.text, dict))) {
      /* the sounds the model knows, each said which word it is of */
      const ids = [], of = [];
      for (const [w, word] of chunk.entries()) {
        const sounds = `${word.mark || !w ? '' : ' '}${word.ph}`;
        for (const c of sounds) {
          const id = vocab[c];
          if (id === undefined) continue;
          ids.push(id); of.push(word.mark || c === ' ' ? -1 : paragraph.first + word.piece);
        }
      }
      if (!ids.length) continue;
      const row = Math.min(ids.length, 509) * 256;
      const said = await session.run({
        input_ids: new ort.Tensor('int64', BigInt64Array.from([0, ...ids, 0], BigInt), [1, ids.length + 2]),
        style: new ort.Tensor('float32', style.slice(row, row + 256), [1, 256]),
        speed: new ort.Tensor('float32', new Float32Array([Math.min(2, Math.max(0.5, speed))]), [1]),
      });
      const wave = /** @type {Float32Array} */ (said[session.outputNames[0]].data);
      const lengths = Array.from(/** @type {ArrayLike<number>} */ (said[session.outputNames[1]].data), Number);
      /* the sounds' lengths, scaled to the audio made (they are in its frames, rounded) */
      const scale = wave.length / RATE / Math.max(1e-9, lengths.reduce((a, b) => a + b, 0));
      let t = lengths[0] * scale;
      for (let i = 0; i < ids.length; i++) {
        const length = lengths[i + 1] * scale;
        const w = of[i];
        if (w >= 0) { times[w].start = Math.min(times[w].start, at + t); times[w].end = Math.max(times[w].end, at + t + length); }
        t += length;
      }
      audio.push(wave);
      at += wave.length / RATE;
    }
  }
  if (!audio.length) throw new Error('There is nothing to say in the text.');
  writeFileSync(out, wavOf(audio));
  const round = (/** @type {number} */ s) => Math.round(s * 1000) / 1000;
  const words = written.flatMap((token, i) => (Number.isFinite(times[i].start) ? [{ token, start: round(times[i].start), end: round(times[i].end) }] : []));
  return { dur: round(at), words };
}

/** The text in paragraphs (blank lines between), each with the number of its first written word. @param {string} text */
function paragraphs(text) {
  let first = 0;
  return text.split(/\n\s*\n/).map((t) => t.trim()).filter(Boolean).map((t) => {
    const p = { text: t, first };
    first += pieces(t).length;
    return p;
  });
}

/**
 * Words in chunks the model speaks at once: whole sentences while they fit, a sentence too long cut at a comma (or,
 * failing that, between words).
 * @param {import('./kokoro-g2p.mjs').Spoken[]} words
 */
function chunks(words) {
  /** @type {(typeof words)[]} */
  const sentences = [];
  let now = /** @type {typeof words} */ ([]);
  for (const w of words) {
    now.push(w);
    if (w.mark && /[.!?…]/.test(w.ph)) { sentences.push(now); now = []; }
  }
  if (now.length) sentences.push(now);
  const size = (/** @type {typeof words} */ ws) => ws.reduce((n, w) => n + w.ph.length + 1, 0);
  /** @type {(typeof words)[]} */
  const out = [];
  for (const sentence of sentences.flatMap((s) => split(s, size))) {
    const last = out.at(-1);
    if (last && size(last) + size(sentence) <= MOST) last.push(...sentence);
    else out.push([...sentence]);
  }
  return out;
}

/** A sentence that does not fit, cut at its commas, then between words. @param {import('./kokoro-g2p.mjs').Spoken[]} s @param {(ws: typeof s) => number} size */
function split(s, size) {
  if (size(s) <= MOST) return [s];
  const cut = s.findLastIndex((w, i) => w.mark && i < s.length - 1 && size(s.slice(0, i + 1)) <= MOST);
  const at = cut > 0 ? cut + 1 : Math.max(1, s.findIndex((_, i) => size(s.slice(0, i + 1)) > MOST));
  return [s.slice(0, at), ...split(s.slice(at), size)];
}

const readJson = (/** @type {string} */ file) => JSON.parse(readFileSync(file, 'utf8'));
function readFloats(/** @type {string} */ file) {
  const b = readFileSync(file);
  return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
}

/** The WebAssembly onnxruntime the app has, on most of the computer's cores (on Windows one, as local-asr.mjs says). */
async function runtime() {
  const file = join(dirname(createRequire(import.meta.url).resolve('onnxruntime-web')), 'ort.wasm.min.mjs');
  const ort = await import(pathToFileURL(file).href);
  ort.env.wasm.wasmPaths = process.platform === 'win32' ? pathToFileURL(`${dirname(file)}${sep}`).href : `${dirname(file).split(sep).join('/')}/`;
  ort.env.wasm.numThreads = process.platform === 'win32' ? 1 : Math.max(1, Math.min(6, availableParallelism() - 2));
  ort.env.logLevel = 'error';
  return ort;
}

/** Samples (-1 to 1) as a 16-bit mono WAV. @param {Float32Array[]} parts */
function wavOf(parts) {
  const n = parts.reduce((a, p) => a + p.length, 0);
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(RATE, 24); b.writeUInt32LE(RATE * 2, 28);
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  let o = 44;
  for (const p of parts) for (const v of p) { b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(v * 32767))), o); o += 2; }
  return b;
}
