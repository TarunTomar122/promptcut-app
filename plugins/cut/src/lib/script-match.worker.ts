import { matchScript, type RecordingLines } from './script-match';

self.onmessage = (e: MessageEvent<{script: string; files: RecordingLines[]}>) => {
  self.postMessage(matchScript(e.data.script, e.data.files));
};
