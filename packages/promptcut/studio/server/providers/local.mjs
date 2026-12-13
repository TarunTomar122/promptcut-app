// @ts-check
/**
 * Local services as a provider: transcripts (asr) by Whisper, backgrounds taken out of pictures (cutout) by BiRefNet, and
 * voice-overs (tts, and the voices it has) by Kokoro once the voice model is downloaded (src/voice-model.mjs), all run on
 * this computer, free and offline. It takes no key: it is connected while one of its models is installed and on
 * (Settings → Services → Local services; src/local-models.mjs), and makes only the kinds it has such a model of, with
 * those models. Each run is a process of its own (src/local-run.mjs).
 */
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { modelEntry, modelOn, modelReady } from '../../../src/local-models.mjs';
import { VOICES, voiceModelReady } from '../../../src/voice-model.mjs';
import { nodeProgram } from '../../../src/node-program.mjs';
import { nativeWhisper, whisperWav } from '../../../src/whisper-cli.mjs';
import { ffmpeg } from '../../../src/media-tools.mjs';
import { clamp, landing, madePicture, needed, notes, number, round, text } from './common.mjs';

/** @typedef {import('./contract.mjs').Provider} Provider @typedef {import('./contract.mjs').Verb} Verb */

const NAME = 'Local services';
const NATIVE = { id: 'whisper-cli', name: 'Whisper (on this computer)' };
/** Every model it could run, by kind, the default first. */
const ALL = /** @type {Partial<Record<Verb, { id: string, name: string }[]>>} */ ({
  asr: [{ id: 'whisper-small', name: 'Whisper Small' }, { id: 'whisper-large-v3-turbo', name: 'Whisper Large v3 Turbo' }],
  cutout: [{ id: 'birefnet-lite', name: 'BiRefNet Lite' }],
});

/** The voice model's, by kind: a voice-over, and the voices it has. */
const KOKORO = [{ id: 'kokoro-82m', name: 'Kokoro' }];

/** The models installed and on, by kind. @returns {Partial<Record<Verb, { id: string, name: string }[]>>} */
function usable() {
  return {
    ...Object.fromEntries(Object.entries(ALL).map(([verb, models]) => [verb, (models ?? []).filter((m) => {
      const entry = modelEntry(m.id);
      return entry && modelReady(entry) && modelOn(entry);
    })])),
    tts: voiceModelReady() ? KOKORO : [],
    voice: voiceModelReady() ? KOKORO : [],
  };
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

/** A model run (local-run.mjs, on Promptcut's Node), stopped with `signal`; what it printed, or a sentence saying why it failed. */
function runLocal(/** @type {string[]} */ args, /** @type {AbortSignal | undefined} */ signal) {
  const node = nodeProgram();
  return new Promise((done, fail) => {
    execFile(node.command, [node.file(RUN), ...args], { signal, maxBuffer: 64 << 20, windowsHide: true, env: node.env }, (e, stdout) => {
      const line = String(stdout).trim().split('\n').at(-1) ?? '';
      let out = null;
      try { out = JSON.parse(line); } catch { /* it died before it said */ }
      if (out && !out.error) done(out);
      else fail(new Error(out?.error ?? (signal?.aborted ? 'stopped' : `the model stopped: ${e?.message ?? 'no answer'}`)));
    });
  });
}

/** Run an installed local Whisper model over 16 kHz mono f32le PCM without writing a project transcript.
 * @param {string} samples @param {AbortSignal} [signal] @param {string} [model] @param {string} [prompt]
 */
export function localSpeech(samples, signal, model = usable().asr?.at(-1)?.id, prompt) {
  if (!model) throw new Error('Speech isn’t set up. Choose Set up speech in the editor or open Settings → Setup.');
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
  ready: () => kinds(now()).length > 0,
  refresh: async function () {
    const cli = await nativeWhisper();
    have = usable();
    // Preserve selected local models. A fresh install may have only the native download.
    if (cli) have.asr = [...(have.asr ?? []), NATIVE];
  },
  async run(verb, args, ctx) {
    const cli = verb === 'asr' ? await nativeWhisper() : null;
    const models = usable()[verb] ?? [];
    if (cli) models.push(NATIVE);
    const model = models.find((m) => m.id === ctx.model) ?? models[0];
    if (!model) throw new Error(`No local model for ${verb} is installed and on: install one in Studio (Settings → Services → Local services).`);
    if (verb === 'voice') return voices(args);
    const tmp = await mkdtemp(join(tmpdir(), 'promptcut-local-'));
    try {
      if (verb === 'tts') {
        const said = needed(args, 'text');
        const voice = text(args.voice) || VOICES[0].voiceId;
        if (text(args['voice-sample'])) throw new Error(`${NAME} speaks only its own voices: leave out --voice-sample, and pick one with \`promptcut get voice\`.`);
        const path = landing('audio/vo', args.out, 'wav');
        const out = join(tmp, 'voice.wav');
        const script = join(tmp, 'text.txt');
        await writeFile(script, said);
        ctx.say(`Speaking on this computer with Kokoro (${voice})…`);
        const speed = number(args.speed);
        const { dur, words } = /** @type {{ dur: number, words: { token: string, start: number, end: number }[] }} */ (
          await runLocal(['tts', voice, script, out, ...(speed ? [String(clamp(speed, 0.5, 2))] : [])], ctx.signal));
        return {
          files: [{ path, bytes: new Uint8Array(await readFile(out)) }],
          index: [{ src: path, kind: 'audio', dur, text: said, voice, ...(words.length ? { words } : {}), from: { mode: 'synth', text: said, voice, provider: 'local', model: KOKORO[0].id } }],
          receipt: { provider: 'local', model: KOKORO[0].id, src: path, dur, voice, words: words.length },
        };
      }
      if (verb === 'asr') {
        const src = needed(args, 'src');
        ctx.say(`Transcribing on this computer with ${model.name}…`);
        const native = model.id === NATIVE.id && cli;
        // Stream straight to the CLI's WAV. A long take otherwise lives in memory
        // twice, once as raw samples and once with the WAV header prepended.
        const path = join(tmp, 'speech');
        const samples = path + (native ? '.wav' : '.f32');
        const encode = (pad = false) => ffmpeg([
          '-i', join(ctx.root, src), '-vn', '-ac', '1', '-ar', '16000',
          ...(pad ? ['-af', 'apad=pad_dur=1'] : []),
          // A bit-exact mono PCM WAV has a 44-byte header and no metadata chunks.
          ...(native ? ['-map_metadata', '-1', '-bitexact', '-c:a', 'pcm_s16le', '-f', 'wav'] : ['-f', 'f32le']),
          samples,
        ], { what: 'reading the speech', signal: ctx.signal }).done;
        await encode();
        const size = (await stat(samples)).size;
        const seconds = (native ? (size - 44) / 2 : size / 4) / 16000;
        let text, words;
        if (native) {
          const timed = await whisperWav(native, path, ctx.signal, () => encode(true), { detectLanguage: true });
          words = timed.filter(w => w.text && w.start < seconds)
            .map(w => ({ token: w.text, start: Math.max(0, w.start), end: Math.min(seconds, w.end) }));
          text = words.map(w => w.token).join(' ');
        } else {
          ({ text, words } = /** @type {{ text: string, words: { token: string, start: number, end: number }[] }} */ (await localSpeech(samples, ctx.signal, model.id)));
        }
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

/**
 * The voice model's voices, as `promptcut get voice` gives them ({ voiceId, name, language, gender, description }), best
 * first: those of `--language` (en, en-GB…) and `--gender` (f or m), whose words have all of `--prompt`'s, then the rest.
 * @param {Record<string, unknown>} args
 */
function voices(args) {
  const limit = clamp(Math.round(number(args.limit) ?? 8), 1, 100);
  const language = text(args.language).toLowerCase();
  const gender = text(args.gender).toLowerCase().slice(0, 1);
  const prompt = text(args.prompt).toLowerCase().split(/\W+/).filter((w) => w.length > 2);
  const said = [];
  if (language && !language.startsWith('en')) said.push('the voice model speaks English only (American and British voices)');
  const fits = VOICES.filter((v) => (!language || !language.startsWith('en') || v.language.toLowerCase().startsWith(language)) && (!gender || v.gender === gender));
  const about = (/** @type {typeof VOICES[number]} */ v) => `${v.name} ${v.description} ${v.language === 'en-GB' ? 'british english uk' : 'american english us'} ${v.gender === 'f' ? 'woman female' : 'man male'}`.toLowerCase();
  const scored = prompt.length ? [...fits].sort((a, b) => prompt.filter((w) => about(b).includes(w)).length - prompt.filter((w) => about(a).includes(w)).length) : fits;
  return { files: [], index: [], receipt: { provider: 'local', voices: scored.slice(0, limit), ...notes(said) } };
}
