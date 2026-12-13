import { execFile } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { promisify } from 'node:util';
import { appEnv } from './brand-compat.mjs';
import { sharedHome, studioHomeDir } from './locations.mjs';

const exec = promisify(execFile);
/* turbo at 8 bits: half the download, the same words, fillers and timing as the full model on the person's own
   recordings; the full one (what older installs downloaded) is still used where it is */
const MODEL = 'ggml-large-v3-turbo-q8_0.bin';
const FULL = 'ggml-large-v3-turbo.bin';
export const sharedWhisperModel = () => join(sharedHome(), 'models', MODEL);

export function whisperModel() {
  return [
    appEnv.PROMPTCUT_WHISPER_MODEL,
    sharedWhisperModel(),
    join(studioHomeDir(), 'models', MODEL),
    join(homedir(), '.cache', 'whisper-cpp', MODEL),
    join(sharedHome(), 'models', FULL),
    join(studioHomeDir(), 'models', FULL),
    join(homedir(), '.cache', 'whisper-cpp', FULL),
  ].find((file) => {
    if (!file) return false;
    try {
      accessSync(file, constants.R_OK);
      return statSync(file).isFile();
    } catch { return false; }
  });
}

// A bundled executable can be replaced during an update. Reuse a successful
// probe only while the same file is still executable at the selected location.
function executableVersion(command) {
  const paths = command.includes('/') || process.platform === 'win32' ? [command]
    : (process.env.PATH ?? '').split(delimiter).map(dir => join(dir, command));
  for (const path of paths) {
    try {
      accessSync(path, constants.X_OK);
      const file = statSync(path);
      if (file.isFile()) return [path, file.ino, file.ctimeMs, file.size].join(':');
    } catch { /* try the next PATH entry */ }
  }
  return null;
}

let cachedCli;

export async function findWhisperCli() {
  const env = appEnv.PROMPTCUT_WHISPER_CLI;
  if (cachedCli?.version && cachedCli.env === env && executableVersion(cachedCli.command) === cachedCli.version
      && (!env || env === cachedCli.command || executableVersion(env) === cachedCli.preferred)) return cachedCli.command;
  for (const command of [env, 'whisper-cli', '/opt/homebrew/bin/whisper-cli', '/usr/local/bin/whisper-cli']) {
    if (!command) continue;
    try {
      await exec(command, ['--help'], { timeout: 3000, windowsHide: true });
      const version = executableVersion(command);
      cachedCli = { env, command, version, preferred: env && env !== command ? executableVersion(env) : version };
      return command;
    } catch { /* another installation or Studio's Local services can still work */ }
  }
  return null;
}

export async function nativeWhisper() {
  const model = whisperModel();
  const command = model && await findWhisperCli();
  return command ? { command, model } : null;
}

const SAMPLE_RATE = 16_000;
const hasWord = (text) => /[\p{L}\p{N}'’]/u.test(text);

/** Group Whisper's token fragments and use attention timing when the native model supplies it. */
export function whisperWords(result) {
  const words = [];
  for (const segment of result.transcription ?? []) {
    let word = null;
    for (const { text, offsets, t_dtw: dtw, t_dtw_start: dtwStart } of segment.tokens ?? []) {
      if (/^\s*(\[_|<\|)/.test(text)) continue;
      const anchor = dtw >= 0 ? dtw / 100 : null;
      const begin = dtwStart >= 0 ? dtwStart / 100 : null;
      const start = Number.isFinite(offsets?.from) ? offsets.from / 1000 : anchor;
      const end = Number.isFinite(offsets?.to) ? offsets.to / 1000 : anchor;
      if (start == null || end == null) continue;
      if ((/^\s/.test(text) && hasWord(text)) || !word) {
        word = { text: text.trim(), start, end, first: anchor, last: anchor, begin };
        words.push(word);
      } else {
        word.text += text.trim();
        word.end = Math.max(word.end, end);
        if (anchor !== null && hasWord(text)) word.last = anchor;
      }
    }
  }
  return words.map(({ text, start, end, first, last, begin }, i) => {
    if (first == null || last == null || last < first) return { text, start, end };
    if (begin != null && begin <= last) return { text, start: begin, end: last };
    // Older whisper-cli reports one attention anchor per token. Bound its looser token offsets by neighboring anchors.
    const previous = words[i - 1]?.last;
    const next = words[i + 1]?.first;
    const left = previous != null && previous < first ? (first + previous) / 2 : first - 0.3;
    const right = next != null && next > last ? (next + last) / 2 : last + 0.22;
    return { text, start: Math.max(left, first - 0.3, Math.min(start, first - 0.03)),
      end: Math.min(right, last + 0.22, Math.max(end, last + 0.035)) };
  });
}

function wav(pcm) {
  const data = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const header = Buffer.alloc(44);
  header.write('RIFF');
  header.writeUInt32LE(data.length + 36, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(SAMPLE_RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

/**
 * Both the timeline and Auto Cut use the model installed by speech setup.
 * Pass 16 kHz mono samples and a unique prefix inside a temporary directory.
 */
export async function whisperPcm(cli, pcm, path, signal, options) {
  await writeFile(path + '.wav', wav(pcm));
  return whisperWav(cli, path, signal, async () => {
    const padded = new Int16Array(pcm.length + SAMPLE_RATE);
    padded.set(pcm);
    await writeFile(path + '.wav', wav(padded));
  }, options);
}

/** Run on a prepared mono WAV. The caller can add one second of silence for the short-window DTW retry. */
export async function whisperWav({ command, model }, path, signal, pad, { prompt = '', quick = false, detectLanguage = false } = {}) {
  await rm(path + '.json', { force: true });
  const args = ['-m', model, '-f', path + '.wav', '-ojf', '-of', path, '-np'];
  // Flash attention hides the attention weights needed for token alignment.
  if (/large-v3-turbo/i.test(model)) args.push('-dtw', 'large.v3.turbo', '-nfa');
  if (detectLanguage) args.push('-l', 'auto');
  if (prompt) args.push('--prompt', prompt, '--carry-initial-prompt');
  if (quick) args.push('-bs', '1');
  const run = () => exec(command, args, { signal, timeout: 600_000, killSignal: 'SIGKILL', maxBuffer: 16 << 20 });
  try {
    await run();
  } catch (error) {
    if (signal?.aborted || error.signal !== 'SIGABRT' || !args.includes('-dtw')) throw error;
    // A very short final attention window can abort DTW's median filter.
    await pad();
    await run();
  }
  return whisperWords(JSON.parse(await readFile(path + '.json', 'utf8')));
}
