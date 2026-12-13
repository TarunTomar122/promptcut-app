/**
 * Whether Auto is making or remaking this project's film now, and whether the step it is on writes the edit (then the
 * timeline waits for it; a step that only looks, searches or plans leaves the person editing, and the step that writes
 * builds on the edit as it is by then) (Auto Cut's `apply` and `modules`, a reel, a launch film, a
 * video made like another), what it is on and why it takes the time it does (the step's own words: "6:20 of 19:40
 * heard", the last words it heard), how far through it is, about how long is left, and its stop. Read from Auto Cut's
 * events (its `progress` and `run`) and, when the page opens mid-run, from its activity route (`running`, with each
 * step as last told).
 *
 * The time left: each step's usual length for a take this long (listening and checking take longer the longer the
 * take), the step now less what it has done (by its own `fraction` when it tells one, else by the time it has run),
 * scaled by how the steps so far went against theirs.
 */
import React from 'react';
import { pluginApi, projectEvents } from 'promptcut/studio';

const PLUGIN = 'autocut';
const isCopy = (operation: string) => operation === 'reel' || operation === 'like-video';

/** About how many seconds a step takes, for a take of `length` seconds (null: not known yet). */
type Cost = number | ((length: number) => number);
/** Each run's steps, in order, with what the person is told and about how long each takes. */
const STEPS: Record<string, [id: string, label: string, cost: Cost][]> = {
  apply: [
    ['transcribe', 'Listening to your take', (l) => 15 + l * 0.11], ['retakes', 'Finding takes you said twice', (l) => 4 + l * 0.1],
    ['plan', 'Planning cuts', (l) => 3 + l * 0.01], ['verify', 'Checking for clipped words', (l) => 5 + l * 0.06],
    ['look', 'Applying your look', 4], ['matte', 'Fixing face color', (l) => 3 + l * 0.2], ['captions', 'Writing captions', 4], ['sound', 'Balancing the sound', (l) => 4 + l * 0.01],
    ['write', 'Putting it on your timeline', 2],
    ['voice', 'Cleaning up your voice', (l) => 8 + l * 0.06], ['spots', 'Finding spots for B-roll', 25], ['arrange', 'Placing your B-roll', 20]],
  reel: [['reference', 'Studying the reference reel', 25], ['clips', 'Looking at your clips', 25], ['plan', 'Planning the edit', 30], ['faces', 'Finding your face', 15], ['build', 'Building your reel', 5]],
  launch: [['cut', 'Cutting your talk', (l) => 20 + l * 0.2], ['voice', 'Cleaning your voice', (l) => 8 + l * 0.05], ['plan', 'Planning the film', 30], ['archive', 'Finding archive footage', 150],
    ['screens', 'Cutting your screen recordings', 10], ['build', 'Building the film', 10], ['music', 'Laying the music', 6]],

};
STEPS.modules = STEPS.apply!;
STEPS.framing = [['prepare', 'Checking clips', 0]];
STEPS.broll = [['prepare', 'Preparing clips', 0]];
// The speech route emits the same nested steps as Auto Cut.
STEPS['like-video'] = [
  ['reference', 'Studying the video', 60], ['clips', 'Sorting your clips', 20],
  ['edit', 'Editing your footage', 0], ...STEPS.apply!, ['music', 'Adding music', 5],
];
/* the sound balanced by itself after an edit (a track dropped on the timeline: what it is heard, the levels set) */
STEPS.sound = [['mix', 'Balancing the sound', 6]];
/* your own clips in Media placed as B-roll (Auto's Arrange, by itself when new clips land) */
STEPS.arrange = [['arrange', 'Placing your B-roll', 30]];
/** What the run is making, for the person. */
const MAKING: Record<string, string> = { framing: 'Timeline edit', broll: 'B-roll', apply: 'Editing your video', modules: 'Updating your edit', reel: 'Making your reel', launch: 'Making your launch film', 'like-video': 'Making your video', sound: 'Balancing the sound', arrange: 'Placing your B-roll' };
/** What a run that says what it did is called once done. */
const DONE: Record<string, string> = { sound: 'Sound balanced', arrange: 'B-roll placed' };
/** The step such a run leaves in the edit history (Auto Cut's `record`): what its Undo takes back. */
const UNDOES: Record<string, string> = { sound: 'Balance sound', arrange: 'Arrange B-roll' };
/** A take this long when its length is not told yet: a few minutes. */
const USUAL_LENGTH = 180;

export type AutoRun = {
  operation: string; title: string;
  /** What it is on, in the step's own words when it says them ("6:20 of 19:40 heard"), else the step's name. */
  step: string | null;
  /** The step's name when `step` is its own words. */
  stage: string | null;
  /** The last words it heard, while listening. */
  said: string | null;
  left: string | null;
  /** How far through the whole run, 0 to 1 (null until there is anything to go on). */
  progress: number | null;
  /** Why it takes the time it does, for a long take: said once, near the start. */
  why: string | null;
  blocking: boolean;
  /** Stop the run: what it finished is kept; it is picked up again from Auto. */
  stop: () => Promise<void>;
  stopping: boolean;
  stopFailed?: boolean;
  /** Just stopped by the person: said for a few seconds, with where to pick it up. */
  stopped?: boolean;
  /** Just finished by itself with something to say (what the sound balance set): said for a few seconds. */
  note?: boolean;
  /** Whether it can be stopped (a run that goes on by itself is undone instead). */
  canStop?: boolean;
  /** A note that says it did not work (the sound not balanced); `detail` has why, for the tooltip. */
  failed?: boolean;
  detail?: string | null;
  /** A note of something set: the edit history's step that takes it back (offered as Undo while it is the last one). */
  undoLabel?: string | null;
  /** Take a note away before its time (it was undone). */
  dismiss?: () => void;
  /** Under a second in: nothing shown yet (a caption or mirror change is done by then), the timeline held all the same. */
  quiet?: boolean;
};
/** Steps a run takes only sometimes (a voice cleaned before, B-roll asked for): counted once they begin. */
const SOMETIMES: Record<string, Set<string>> = { apply: new Set(['matte', 'voice', 'spots', 'arrange']), modules: new Set(['matte', 'voice', 'spots', 'arrange']) };
/** How long a run goes before it is shown. */
const SHOW_AFTER_MS = 900;
/** The steps that only look, search or plan, by run: the person keeps editing through them. */
const BACKGROUND: Record<string, Set<string>> = {
  reel: new Set(['reference', 'clips', 'plan']),
  launch: new Set(['plan', 'archive', 'screens']),
  'like-video': new Set(['reference', 'clips']),
  sound: new Set(['mix']),
  arrange: new Set(['arrange']),
  framing: new Set(['prepare']),
  broll: new Set(['prepare']),
};
/** Runs that go on by themselves (no Stop: undo puts back what they set). */
const AUTOMATIC = new Set(['sound']);

type Step = { status: string; at: number; done?: number; message?: string; said?: string; fraction?: number; fromAt?: number };
type Seen = { operation: string; requestId: string; startedAt: number; length: number | null; steps: Map<string, Step> };

const secondsOf = (cost: Cost, length: number | null) => (typeof cost === 'function' ? cost(length ?? USUAL_LENGTH) : cost);
const FINISHED = ['done', 'completed', 'skipped', 'error'];

/** The time left in seconds and how far through (0–1); null until there is anything to go on. */
export function runLeft(seen: Seen, now: number): { seconds: number; progress: number } | null {
  const plan = STEPS[seen.operation];
  if (!plan) return null;
  /* only the steps this run has (a step it never starts once a later one has, is passed) */
  const lastStarted = plan.reduce((last, [id], i) => (seen.steps.has(id) ? i : last), -1);
  if (lastStarted < 0) return null;
  let expectedDone = 0, actualDone = 0, left = 0, ownLeft = 0, total = 0, through = 0;
  plan.forEach(([id, , cost], i) => {
    const s = seen.steps.get(id);
    const seconds = secondsOf(cost, seen.length);
    if (s?.done != null) {
      if (s.status === 'skipped') return;
      expectedDone += seconds; actualDone += (s.done - s.at) / 1000; total += seconds; through += seconds;
      return;
    }
    if (s) {
      const ran = (now - s.at) / 1000;
      const f = s.fraction;
      total += seconds;
      /* its own pace once a quarter is done (the first piece also loads the model, and says little) */
      if (f != null && f >= 0.25 && s.fromAt != null) {
        /* a step that says how far it is: what is left of it at the pace it has gone since it began counting */
        const counted = Math.max(1, (now - s.fromAt) / 1000);
        ownLeft += Math.max(3, (counted / f) * (1 - f));
        through += seconds * f;
      } else {
        left += Math.max(4, seconds - ran);
        through += Math.min(seconds * 0.9, ran);
      }
      return;
    }
    if (i > lastStarted && !SOMETIMES[seen.operation]?.has(id)) { left += seconds; total += seconds; }
  });
  const pace = expectedDone > 3 ? Math.min(3, Math.max(0.4, actualDone / expectedDone)) : 1;
  /* what is left of a step that says its own pace is not scaled again */
  return { seconds: left * pace + ownLeft, progress: total > 0 ? Math.min(0.99, through / total) : 0 };
}

/** The time left as said: about N minutes, under a minute, almost done. */
export function saidLeft(seconds: number): string {
  if (seconds < 12) return 'Almost done';
  if (seconds < 55) return 'Less than a minute left';
  return `About ${Math.round(seconds / 60)} min left`;
}

/** The time left as said (see `runLeft`); null until there is anything to go on. */
export function timeLeft(seen: Seen, now: number): string | null {
  const got = runLeft(seen, now);
  return got ? saidLeft(got.seconds) : null;
}

/**
 * Work the editor itself waits on (a file dropped from the computer copied in and read, an Auto step undone): said in
 * the timeline toolbar's status place like a run that goes by itself, the timeline free. `startWork` gives its `update` and `end`.
 */
type Work = { id: number; title: string; step: string; progress: number | null; at: number; over?: boolean };
const works = new Map<string, Work[]>();
const workers = new Set<() => void>();
let workIds = 0;
export function startWork(projectId: string, title: string, step: string, { now = false, over = false }: { now?: boolean; over?: boolean } = {}) {
  /* `now`: said at once, not after its first moment (a change the person just made, waited on); `over`: said over a
     run that does it (a look being applied, its run quick: one line from the click to the timeline having it) */
  const work: Work = { id: ++workIds, title, step, progress: null, at: now ? Date.now() - SHOW_AFTER_MS - 1 : Date.now(), ...(over ? { over: true } : {}) };
  const told = () => { for (const listener of workers) listener(); };
  works.set(projectId, [...(works.get(projectId) ?? []), work]);
  told();
  return {
    update(step: string, progress: number | null = null) { work.step = step; work.progress = progress; told(); },
    end() { works.set(projectId, (works.get(projectId) ?? []).filter((w) => w !== work)); told(); },
  };
}
function useWork(projectId: string | null): Work | null {
  const [, tick] = React.useState(0);
  React.useEffect(() => {
    const listener = () => tick((n) => n + 1);
    workers.add(listener);
    return () => { workers.delete(listener); };
  }, []);
  const list = projectId ? works.get(projectId) ?? [] : [];
  /* a look being applied is said to its end (over the timeline's own work of showing it) */
  const work = list.findLast((w) => w.over) ?? list.at(-1) ?? null;
  /* shown once past its first moment (most are done by then) */
  React.useEffect(() => {
    if (!work) return undefined;
    const timer = setTimeout(() => tick((n) => n + 1), Math.max(0, work.at + SHOW_AFTER_MS + 50 - Date.now()));
    return () => clearTimeout(timer);
  }, [work]);
  return work ? { ...work } : null;
}

const mmss = (t: number) => `${Math.floor(t / 60)}:${String(Math.round(t % 60)).padStart(2, '0')}`;

/** The run going on in `projectId` now, or null. */
export function useAutoRun(projectId: string | null): AutoRun | null {
  const [seen, setSeen] = React.useState<Seen | null>(null);
  const [cancel, setCancel] = React.useState<{ id: string; status: 'asking' | 'stopping' | 'failed' | 'finishing' } | null>(null);
  const refreshActivity = React.useRef<(() => void) | null>(null);
  /* what a run that just ended says for a few seconds: stopped by the person, or what the sound balance set */
  const [note, setNote] = React.useState<{ title: string; text: string; stopped: boolean; failed?: boolean; detail?: string; undo?: string } | null>(null);
  const work = useWork(projectId);
  /* when this page first saw the run going on */
  const seenAt = React.useRef(0);
  const seenId = React.useRef<string | null>(null);
  const [, tick] = React.useState(0);
  /* runs that ended here: a snapshot read before one ended, answered after, never brings it back */
  const endedRuns = React.useRef(new Set<string>());
  React.useEffect(() => {
    if (!projectId) return undefined;
    let alive = true;
    let refreshId = 0, runVersion = 0, reviewVersion = 0;
    const reviews = new Map<string, ReturnType<typeof startWork>>();
    const showReview = (id: string, active: boolean) => {
      if (active && !reviews.has(id)) reviews.set(id, startWork(projectId, 'B-roll', 'Checking frames', { now: true }));
      if (!active) { reviews.get(id)?.end(); reviews.delete(id); }
    };
    const api = pluginApi(PLUGIN, { project: projectId });
    type Told = { status?: string; at?: number; doneAt?: number; fromAt?: number; message?: string; said?: string; fraction?: number };
    const refresh = () => {
      const id = ++refreshId, atRun = runVersion, atReview = reviewVersion;
      void api.get<{ reviews?: string[]; running?: { requestId?: string; operation?: string; stopping?: boolean; finishing?: boolean; startedAt?: number; length?: number | null; steps?: Record<string, Told> } | null }>(`projects/${encodeURIComponent(projectId)}/activity`)
      .then((got) => {
        if (!alive || id !== refreshId) return;
        if (reviewVersion === atReview) {
          const active = new Set(got.reviews ?? []);
          for (const key of reviews.keys()) if (!active.has(key)) showReview(key, false);
          for (const key of active) showReview(key, true);
        }
        if (runVersion !== atRun) return;
        const r = got?.running;
        if (!r) { setSeen(null); setCancel(null); return; }
        if (!r.operation || !STEPS[r.operation] || !r.requestId || endedRuns.current.has(r.requestId)) return;
        if (r.stopping || r.finishing) setCancel({ id: r.requestId, status: r.stopping ? 'stopping' : 'finishing' });
        /* opened mid-run: each step as last told */
        const steps = new Map<string, Step>();
        for (const [id, e] of Object.entries(r.steps ?? {})) {
          steps.set(id, { status: String(e.status ?? ''), at: e.at ?? Date.now(), ...(e.doneAt ? { done: e.doneAt } : {}), ...(e.fromAt ? { fromAt: e.fromAt } : {}),
            ...(e.message ? { message: e.message } : {}), ...(e.said ? { said: e.said } : {}), ...(typeof e.fraction === 'number' ? { fraction: e.fraction } : {}) });
        }
        setSeen({ operation: r.operation, requestId: r.requestId, startedAt: r.startedAt ?? Date.now(), length: r.length ?? null, steps });
      }, () => {});
    };
    const stop = projectEvents(projectId, event => {
      if (event.type === 'project') { refresh(); return; }
      if (event.type !== 'plugin' || event.plugin !== PLUGIN) return;
      const data = event.data;
      const review = data as { type?: string; id?: string; active?: boolean } | null;
      if (review?.type === 'broll-review' && review.id) {
        reviewVersion++;
        showReview(review.id, Boolean(review.active));
        return;
      }
      const e = data as { type?: string; operation?: string; requestId?: string; step?: string; status?: string; message?: string; said?: string; fraction?: number; length?: number };
      if (!e || typeof e !== 'object' || !e.operation || !STEPS[e.operation] || !e.requestId) return;
      runVersion++;
      if (e.type === 'stopping') {
        if (!endedRuns.current.has(e.requestId)) setCancel({ id: e.requestId, status: 'stopping' });
        return;
      }
      if (e.type === 'run') {
        endedRuns.current.add(e.requestId);
        setSeen((now) => (now?.requestId === e.requestId ? null : now));
        setCancel((current) => current?.id === e.requestId ? null : current);
        const ended = e as { said?: string; error?: string; title?: string; undo?: string };
        /* what a run says it did, by its own `title` (face color fixed, and its Undo) or its operation's */
        const title = ended.title ?? DONE[e.operation], undo = ended.undo ?? UNDOES[e.operation];
        if (e.status === 'stopped') {
          const reviewingCopy = isCopy(e.operation) && document.querySelector('[data-library-kind="autocut"][aria-pressed="true"]');
          setNote(reviewingCopy ? null : { title: 'Stopped', text: e.operation === 'framing' ? 'Stopped before changing your edit.' : e.operation === 'broll' ? 'B-roll stopped. Your edit is unchanged.' : 'Stopped. Open Auto to continue.', stopped: true });
        }
        else if (e.status === 'done' && ended.said && title) setNote({ title, text: ended.said, stopped: false, ...(undo ? { undo } : {}) });
        else if (e.operation === 'sound' && e.status === 'failed') setNote({ title: 'Sound not balanced', text: 'Couldn’t balance the sound', stopped: false, failed: true, ...(ended.error ? { detail: ended.error } : {}) });
        return;
      }
      if (e.type !== 'progress' || !e.step) return;
      if (isCopy(e.operation)) setNote((prior) => prior?.stopped ? null : prior);
      setSeen((now) => {
        /* a run that goes by itself (the sound) never takes the place of an Auto run being shown */
        if (now && now.requestId !== e.requestId && AUTOMATIC.has(e.operation!) && !AUTOMATIC.has(now.operation)) return now;
        if (endedRuns.current.has(e.requestId!)) return now;
        const s: Seen = now && now.requestId === e.requestId ? now : { operation: e.operation!, requestId: e.requestId!, startedAt: Date.now(), length: null, steps: new Map() };
        // The same request can switch from a reel to speech analysis. Its old
        // steps no longer describe the edit or when the timeline is locked.
        const steps = s.operation === e.operation ? new Map(s.steps) : new Map<string, Step>();
        const was = steps.get(e.step!);
        const finished = FINISHED.includes(String(e.status));
        /* when the step began counting (told 0): its pace is measured from there */
        const fromAt = e.fraction === 0 ? Date.now() : was?.fromAt;
        steps.set(e.step!, { status: String(e.status), at: was?.at ?? Date.now(), ...(finished ? { done: was?.done ?? Date.now() } : {}), ...(fromAt != null ? { fromAt } : {}),
          ...(e.message ?? was?.message ? { message: e.message ?? was?.message } : {}), ...(e.said ?? was?.said ? { said: e.said ?? was?.said } : {}),
          ...(typeof e.fraction === 'number' ? { fraction: e.fraction } : was?.fraction != null ? { fraction: was.fraction } : {}) });
        return { ...s, operation: e.operation!, length: typeof e.length === 'number' ? e.length : s.length, steps };
      });
    });
    refreshActivity.current = refresh;
    window.addEventListener('focus', refresh);
    refresh();
    return () => {
      alive = false;
      refreshActivity.current = null;
      window.removeEventListener('focus', refresh);
      stop();
      for (const review of reviews.values()) review.end();
      setSeen(null); setNote(null); setCancel(null); endedRuns.current.clear();
    };
  }, [projectId]);
  /* the time left counts down between events; the card shows once the run is past its first moment */
  React.useEffect(() => {
    if (!seen) return undefined;
    const timer = setInterval(() => tick((n) => n + 1), 2000);
    const shown = setTimeout(() => tick((n) => n + 1), SHOW_AFTER_MS + 50);
    return () => { clearInterval(timer); clearTimeout(shown); };
  }, [seen]);
  const stopStatus = cancel && cancel.id === seen?.requestId ? cancel.status : null;
  // A dropped completion event should not strand the editor behind a Stop button.
  React.useEffect(() => {
    if (!stopStatus) return;
    const timer = setInterval(() => refreshActivity.current?.(), 4000);
    return () => clearInterval(timer);
  }, [stopStatus]);
  const stopRun = React.useCallback(async () => {
    if (!projectId || !seen || (stopStatus && stopStatus !== 'failed')) return;
    const id = seen.requestId;
    setCancel({ id, status: 'asking' });
    // A completion event (or another project's run) takes precedence over a late reply.
    const answer = (status: 'stopping' | 'finishing' | 'failed') => {
      setCancel(current => current?.id === id && current.status === 'asking' ? { id, status } : current);
    };
    try {
      const reply = await pluginApi(PLUGIN, { project: projectId }).post<{ stopped: boolean; finishing?: boolean }>(
        `projects/${encodeURIComponent(projectId)}/stop`, { requestId: id }, AbortSignal.timeout(5000));
      answer(reply.stopped ? 'stopping' : reply.finishing ? 'finishing' : 'failed');
      if (!reply.stopped) refreshActivity.current?.();
    } catch {
      answer('failed');
      refreshActivity.current?.();
    }
  }, [projectId, seen, stopStatus]);
  /* stopped, or what the sound balance set: said a few seconds, then gone */
  React.useEffect(() => {
    if (!note) return undefined;
    const timer = setTimeout(() => setNote(null), note.stopped ? 7000 : 9000);
    return () => clearTimeout(timer);
  }, [note]);
  if (seen && seenId.current !== seen.requestId) { seenId.current = seen.requestId; seenAt.current = Date.now(); }
  /* work going on now is said over a note of what just ended (an undo over "Sound balanced"), and over a run in its
     first moment (a look being applied stays said while its run starts, never blinking off) */
  const seenQuiet = seen && !isCopy(seen.operation) && Date.now() - seenAt.current < SHOW_AFTER_MS && Date.now() - (seen?.startedAt ?? 0) < SHOW_AFTER_MS + 2000;
  if (work && (!seen || seenQuiet || work.over)) {
    return { operation: 'work', title: work.title, step: work.step, stage: null, said: null, left: null, progress: work.progress, why: null, blocking: false,
      stop: async () => {}, stopping: false, canStop: false, quiet: Date.now() - work.at < SHOW_AFTER_MS };
  }
  if (!seen) {
    return !note ? null : { operation: note.stopped ? 'stopped' : 'note', title: note.title, step: note.text, stage: null,
      said: null, left: null, progress: null, why: null, blocking: false, stop: async () => {}, stopping: false, stopped: note.stopped, note: !note.stopped,
      failed: Boolean(note.failed), detail: note.detail ?? null, undoLabel: note.undo ?? null, dismiss: () => setNote(null) };
  }
  const plan = STEPS[seen.operation] ?? [];
  const running = [...plan].reverse().find(([id]) => { const s = seen.steps.get(id); return s && s.done == null; });
  /* between steps, the last one it did (never one it passed over: a skipped sound step is not "Balancing the sound") */
  const last = [...plan].reverse().find(([id]) => seen.steps.has(id) && seen.steps.get(id)!.status !== 'skipped');
  const on = running ?? last;
  const now = on?.[0] ?? plan[0]?.[0] ?? '';
  const state = on ? seen.steps.get(on[0]) : undefined;
  /* between steps (one done, the next not begun) the last one's word holds */
  const blocking = !BACKGROUND[seen.operation]?.has(now);
  // Reference analysis and editor calls have no reliable duration. Only show
  // measured progress for the active step when copying a style.
  const measuredOnly = isCopy(seen.operation) || ['broll', 'framing'].includes(seen.operation);
  const left = measuredOnly ? null : runLeft(seen, Date.now());
  const own = running && state?.message ? state.message : null;
  /* why it takes the time it does: only while it is hearing the take (not a change that reuses what it heard) */
  const long = seen.length != null && seen.length >= 300 && Boolean(seen.steps.get('transcribe')) && seen.steps.get('transcribe')?.status !== 'skipped';
  /* seen from its start (not a page opened mid-run) and under a second in */
  const quiet = !measuredOnly && Date.now() - seenAt.current < SHOW_AFTER_MS && Date.now() - seen.startedAt < SHOW_AFTER_MS + 2000;
  return {
    quiet,
    operation: seen.operation, title: MAKING[seen.operation] ?? 'Working on your video',
    step: stopStatus === 'finishing' ? 'Finishing the edit' : own ?? on?.[1] ?? 'Getting started',
    stage: own && !stopStatus ? on?.[1] ?? null : null,
    said: running && state?.said ? state.said : null,
    left: left && !AUTOMATIC.has(seen.operation) ? saidLeft(left.seconds) : null, progress: measuredOnly ? (running ? state?.fraction ?? null : null) : left?.progress ?? null,
    why: long ? `Your video is ${mmss(seen.length!)} long: listening to all of it takes the most time, then the cuts are checked and the captions written.` : null,
    blocking, stop: stopRun, stopping: stopStatus === 'asking' || stopStatus === 'stopping',
    stopFailed: stopStatus === 'failed', canStop: stopStatus !== 'finishing' && !AUTOMATIC.has(seen.operation),
  };
}
