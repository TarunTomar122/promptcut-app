/**
 * The first run's speech model download, apart from React so it can be tested: what the setup route says (GET to
 * read, POST to start), each answer applied only when it is newer than the one shown, nothing read while a start is on
 * its way (a read sent first could say "not started" after it has), one start at a time, and every failure said as
 * what to do next.
 */
import { sizeText } from '../../lib/local-models.ts';

export type SpeechState = {
  name?: string; bytes?: number; ready?: boolean; received?: number; installed?: boolean; error?: string; missingTool?: boolean;
};

export type SpeechView = {
  /** the setup route's last answer, null before the first */
  state: SpeechState | null;
  /** the last read or start failed: what to tell the person */
  problem: string | null;
  /** a click on its way: 'start' (Download, Turn on, Retry after a failed download) or 'check' (Retry a check) */
  pending: 'start' | 'check' | null;
  /** the model is coming down */
  downloading: boolean;
};

type Request = (method: 'GET' | 'POST') => Promise<SpeechState>;

/** What went wrong asking the app, said as what to do. */
export function checkProblem(error: unknown): string {
  if (error instanceof Error && error.name === 'TimeoutError') return 'No reply from Promptcut. Retry to check the download status.';
  const status = (error as { status?: number } | null)?.status;
  if (status === 401) return 'Promptcut is locked. Unlock it, then Retry.';
  if (typeof status === 'number' && status >= 500) return 'Promptcut couldn’t check the speech model. Retry, or restart Promptcut if it keeps happening.';
  if (typeof status === 'number') return `Promptcut answered ${status}. Retry.`;
  return 'Couldn’t reach Promptcut. Retry, or restart Promptcut if it keeps happening.';
}

/** A failed download, said as what happened and what to do. */
export function downloadProblem(error: string): string {
  const http = /HTTP (\d{3})/.exec(error)?.[1];
  if (http) return `The download server answered ${http}. Retry in a minute.`;
  if (/checksum|size|incomplete/i.test(error)) return 'The download arrived damaged. Retry to fetch it again.';
  if (/timeout|timed out|network|fetch failed|socket|ECONN|ENOTFOUND|EAI_AGAIN|aborted/i.test(error)) return 'The download lost its connection. Check your internet, then Retry.';
  if (/space|ENOSPC/i.test(error)) return 'Your Mac ran out of space. Free some up, then Retry.';
  const said = error.trim().replace(/\.$/, '');
  return said ? `The download failed (${said}). Retry.` : 'The download failed. Retry.';
}

/** Is it coming down: the route says how much has arrived and it has not failed or finished. */
export const isDownloading = (state: SpeechState | null) => state?.received !== undefined && !state.error && !state.ready;

/**
 * The download's state, kept and told on every change. `request` asks the setup route. Reads (`check`, the poll, the
 * window's focus) are dropped while a start is on its way, and an answer is shown only when no later one has been.
 */
export function speechDownload(request: Request, onChange: (view: SpeechView) => void, { every = 1000 } = {}) {
  let view: SpeechView = { state: null, problem: null, pending: null, downloading: false };
  let sent = 0, reading = false, disposed = false;
  let timer: ReturnType<typeof setInterval> | undefined;

  const set = (patch: Partial<SpeechView>) => {
    view = { ...view, ...patch };
    view.downloading = isDownloading(view.state);
    if (view.downloading && !timer) timer = setInterval(() => void read(), every);
    if (!view.downloading && timer) { clearInterval(timer); timer = undefined; }
    if (!disposed) onChange(view);
  };

  async function ask(method: 'GET' | 'POST', pending: SpeechView['pending']) {
    if (disposed || view.pending || (!pending && reading)) return;
    const n = ++sent;
    reading = !pending;
    if (pending) set({ pending });
    try {
      const state = await request(method);
      if (disposed || n !== sent) return;
      reading = false;
      set({ state, problem: null, pending: null });
    } catch (error) {
      if (disposed || n !== sent) return;
      reading = false;
      set({ state: null, problem: checkProblem(error), pending: null });
    }
  }

  /** A foreground click supersedes an outstanding poll, even if that poll never returns. */
  const read = () => ask('GET', null);

  return {
    get view() { return view; },
    read,
    /** Download, Turn on, or Retry a failed download: once, however often it is clicked */
    start: () => ask('POST', 'start'),
    /** Retry a check that failed (or after installing a missing tool) */
    check: () => ask('GET', 'check'),
    dispose() { disposed = true; if (timer) clearInterval(timer); timer = undefined; },
  };
}

/** What the speech row says: where it is, and when something failed, what to do. */
export function speechLine({ state, problem, pending, downloading }: SpeechView) {
  /* a click on its way first: an older failure is not what is happening now */
  if (pending === 'check') return 'Checking…';
  if (pending === 'start') return state?.installed ? 'Turning on the speech model…' : 'Starting the download…';
  if (problem) return problem;
  if (!state) return 'Checking…';
  if (state.ready) return 'On this Mac';
  if (state.missingTool) return 'Needs whisper-cpp. Run “brew install whisper-cpp” in Terminal, then Retry.';
  if (state.error) return downloadProblem(state.error);
  if (downloading) {
    const got = state.received ?? 0;
    const amount = got === 0 ? '0 MB' : got < 1e6 ? '<1 MB' : sizeText(got);
    if (!state.bytes) return got ? `Downloading · ${amount} so far` : 'Downloading…';
    if (got >= state.bytes) return 'Finishing the download…';
    const percent = Math.floor(got / state.bytes * 100);
    return amount === sizeText(state.bytes) ? `Downloading · ${percent}%` : `Downloading · ${amount} of ${sizeText(state.bytes)} (${percent}%)`;
  }
  return state.bytes ? `${sizeText(state.bytes)}. Transcribes your audio on this Mac.` : 'Transcribes your audio on this Mac.';
}
