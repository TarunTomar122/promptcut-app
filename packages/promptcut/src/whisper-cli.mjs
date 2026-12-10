import { execFile } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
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

let cachedCli = { env: undefined, command: null };

export async function findWhisperCli() {
  const env = appEnv.PROMPTCUT_WHISPER_CLI;
  if (cachedCli.command && cachedCli.env === env) return cachedCli.command;
  for (const command of [env, 'whisper-cli', '/opt/homebrew/bin/whisper-cli', '/usr/local/bin/whisper-cli']) {
    if (!command) continue;
    try {
      await exec(command, ['--help'], { timeout: 3000, windowsHide: true });
      cachedCli = { env, command };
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
