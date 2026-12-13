import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkProblem, downloadProblem, speechDownload, speechLine, type SpeechState, type SpeechView } from './onboarding/speech-download.ts';

/** The setup route, mocked: each request waits until the test answers it (or fails it), in any order. */
function route() {
  const asked: { method: 'GET' | 'POST'; answer: (s: SpeechState) => Promise<void>; fail: (e: unknown) => Promise<void> }[] = [];
  const request = (method: 'GET' | 'POST') => new Promise<SpeechState>((resolve, reject) => {
    const settle = async () => { await new Promise((r) => setTimeout(r, 0)); };
    asked.push({ method, answer: async (s) => { resolve(s); await settle(); }, fail: async (e) => { reject(e); await settle(); } });
  });
  return { asked, request };
}

const MODEL: SpeechState = { name: 'Whisper', bytes: 874_000_000, ready: false };
const apiError = (status: number) => Object.assign(new Error(`Studio answered ${status}`), { status });

function watch() {
  const views: SpeechView[] = [];
  return { views, onChange: (v: SpeechView) => { views.push(v); } };
}

test('Download says it is starting at once and is sent once, however often it is clicked', async () => {
  const { asked, request } = route();
  const { views, onChange } = watch();
  const d = speechDownload(request, onChange, { every: 60_000 });
  void d.read();
  await asked[0].answer(MODEL);
  void d.start(); void d.start(); void d.start();
  assert.equal(asked.filter((a) => a.method === 'POST').length, 1, 'one start');
  assert.equal(d.view.pending, 'start');
  assert.equal(speechLine(d.view), 'Starting the download…');
  /* the window's focus and the poll ask nothing while the start is on its way */
  void d.read();
  assert.equal(asked.length, 2);
  await asked[1].answer({ ...MODEL, received: 0 });
  assert.equal(d.view.pending, null);
  assert.equal(d.view.downloading, true);
  assert.match(speechLine(d.view), /^Downloading · 0 MB of 874 MB \(0%\)$/);
  assert.ok(views.some((v) => v.pending === 'start'), 'told before the answer came');
  d.dispose();
});

test('an older read answering late never covers a newer answer', async () => {
  const { asked, request } = route();
  const d = speechDownload(request, () => {}, { every: 60_000 });
  void d.read();
  await asked[0].answer(MODEL);
  /* a focus read goes out, then the person clicks Retry-check: the check answers first, then the focus read */
  void d.read();
  void d.check();
  await asked[2].answer({ ...MODEL, received: 400_000_000 });
  await asked[1].answer({ ...MODEL });
  assert.equal(d.view.state?.received, 400_000_000, 'the stale read was dropped');
  assert.equal(d.view.downloading, true);
  d.dispose();
});

test('a read sent before Download and answered after it does not undo it', async () => {
  const { asked, request } = route();
  const d = speechDownload(request, () => {}, { every: 60_000 });
  void d.read();
  await asked[0].answer(MODEL);
  void d.read();
  void d.start();
  await asked[2].answer({ ...MODEL, received: 1_000 });
  await asked[1].answer(MODEL);
  assert.equal(d.view.downloading, true);
  d.dispose();
});

test('a failed check is said with what to do; Retry checks again and clears it', async () => {
  const { asked, request } = route();
  const d = speechDownload(request, () => {}, { every: 60_000 });
  void d.read();
  await asked[0].fail(new TypeError('fetch failed'));
  assert.equal(speechLine(d.view), 'Couldn’t reach Promptcut. Retry, or restart Promptcut if it keeps happening.');
  void d.check(); void d.check();
  assert.equal(asked.length, 2, 'one retry');
  assert.equal(speechLine(d.view), 'Checking…');
  await asked[1].fail(apiError(503));
  assert.match(speechLine(d.view), /couldn’t check the speech model\. Retry/);
  assert.equal(d.view.pending, null);
  void d.check();
  await asked[2].answer(MODEL);
  assert.equal(d.view.problem, null);
  assert.equal(speechLine(d.view), '874 MB. Transcribes your audio on this Mac.');
  d.dispose();
});

test('a failed start lets Download be clicked again; a failed download says why and Retry starts it again', async () => {
  const { asked, request } = route();
  const d = speechDownload(request, () => {}, { every: 60_000 });
  void d.read();
  await asked[0].answer(MODEL);
  void d.start();
  await asked[1].fail(apiError(500));
  assert.equal(d.view.pending, null);
  assert.match(d.view.problem ?? '', /Retry/);
  void d.start();
  assert.equal(asked[2].method, 'POST', 'clickable again');
  await asked[2].answer({ ...MODEL, received: 10, error: 'Download returned HTTP 503.' });
  assert.equal(d.view.downloading, false, 'a failed download is not coming down');
  assert.equal(speechLine(d.view), 'The download server answered 503. Retry in a minute.');
  void d.start();
  await asked[3].answer({ ...MODEL, received: 0 });
  assert.equal(d.view.downloading, true);
  d.dispose();
});

test('the download is polled while it comes down, one read at a time, and stops when it is ready', async () => {
  const { asked, request } = route();
  const d = speechDownload(request, () => {}, { every: 5 });
  void d.read();
  await asked[0].answer({ ...MODEL, received: 0 });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(asked.length, 2, 'no second read while one is out');
  await asked[1].answer({ ...MODEL, ready: true, received: MODEL.bytes });
  assert.equal(d.view.downloading, false);
  const after = asked.length;
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(asked.length, after, 'no polling once ready');
  assert.equal(speechLine(d.view), 'On this Mac');
  d.dispose();
});

test('progress is honest: an unknown total says only what has come', () => {
  const v = (state: SpeechState): SpeechView => ({ state, problem: null, pending: null, downloading: true });
  assert.equal(speechLine(v({ received: 0 })), 'Downloading…');
  assert.equal(speechLine(v({ received: 120_000_000 })), 'Downloading · 120 MB so far');
  assert.equal(speechLine(v({ received: 437_000_000, bytes: 874_000_000 })), 'Downloading · 437 MB of 874 MB (50%)');
  assert.equal(speechLine(v({ received: 900_000_000, bytes: 874_000_000 })), 'Finishing the download…');
});

test('failures in plain words', () => {
  assert.equal(downloadProblem('Speech model checksum mismatch.'), 'The download arrived damaged. Retry to fetch it again.');
  assert.equal(downloadProblem('Incomplete speech model download.'), 'The download arrived damaged. Retry to fetch it again.');
  assert.equal(downloadProblem('The operation was aborted due to timeout'), 'The download lost its connection. Check your internet, then Retry.');
  assert.equal(downloadProblem('ENOSPC: no space left on device'), 'Your Mac ran out of space. Free some up, then Retry.');
  assert.equal(downloadProblem('Something odd.'), 'The download failed (Something odd). Retry.');
  assert.match(checkProblem(new DOMException('Timed out', 'TimeoutError')), /Retry to check the download status/);
  assert.equal(checkProblem(apiError(401)), 'Promptcut is locked. Unlock it, then Retry.');
  assert.equal(speechLine({ state: { missingTool: true }, problem: null, pending: null, downloading: false }),
    'Needs whisper-cpp. Run “brew install whisper-cpp” in Terminal, then Retry.');
});

test('nothing is told after the first run is closed', async () => {
  const { asked, request } = route();
  const { views, onChange } = watch();
  const d = speechDownload(request, onChange, { every: 60_000 });
  void d.read();
  d.dispose();
  await asked[0].answer(MODEL);
  assert.equal(views.length, 0);
});

test('a stalled focus check before Download cannot block polling after the start', async (t) => {
  const { asked, request } = route();
  const d = speechDownload(request, () => {}, { every: 60_000 });
  t.after(() => d.dispose());
  void d.read();
  void d.start();
  await asked[1].answer({ received: 0, bytes: 874_000_000 });
  void d.read();
  assert.equal(asked.length, 3);
  await asked[2].answer({ ready: true });
  await asked[0].answer(MODEL);
  assert.equal(d.view.state?.ready, true);
});

test('a failed status refresh cannot leave a stale Ready badge and hide Retry', async (t) => {
  const { asked, request } = route();
  const d = speechDownload(request, () => {});
  t.after(() => d.dispose());
  void d.read();
  await asked[0].answer({ ready: true });
  void d.read();
  await asked[1].fail(apiError(500));
  assert.ok(d.view.problem);
  assert.ok(!d.view.state?.ready);
});
