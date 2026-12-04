/**
 * Whether Auto is making or remaking this project's film now, and whether the step it is on writes the edit (then the
 * timeline waits for it; a step that only looks, searches or plans leaves the person editing, and the step that writes
 * builds on the edit as it is by then) (Auto Cut's `apply` and `modules`, a reel, a launch film, a
 * video made like another), what it is on and why it takes the time it does (the step's own words: "6:20 of 19:40
 * heard", the last words it heard), how far through it is, about how long is left, and its stop. Read from Auto Cut's
 * events (its `progress` and `run`) and, when the page opens mid-run, from its modules route (`running`, with each
 * step as last told).
 *
 * The time left: each step's usual length for a take this long (listening and checking take longer the longer the
 * take), the step now less what it has done (by its own `fraction` when it tells one, else by the time it has run),
 * scaled by how the steps so far went against theirs.
 */
import React from 'react';
import { pluginApi } from 'promptcut/studio';

const PLUGIN = 'autocut';

/** About how many seconds a step takes, for a take of `length` seconds (null: not known yet). */
type Cost = number | ((length: number) => number);
/** Each run's steps, in order, with what the person is told and about how long each takes. */
const STEPS: Record<string, [id: string, label: string, cost: Cost][]> = {
  apply: [
    ['transcribe', 'Listening to your take', (l) => 15 + l * 0.11], ['retakes', 'Finding takes you said twice', (l) => 4 + l * 0.1],
    ['plan', 'Planning cuts', (l) => 3 + l * 0.01], ['verify', 'Checking for clipped words', (l) => 5 + l * 0.06],
    ['look', 'Applying your look', 4], ['captions', 'Writing captions', 4], ['sound', 'Balancing the sound', (l) => 4 + l * 0.01],
    ['voice', 'Cleaning up your voice', (l) => 8 + l * 0.06], ['spots', 'Finding spots for B-roll', 25], ['arrange', 'Placing your B-roll', 20]],
  reel: [['reference', 'Studying the reference reel', 25], ['clips', 'Looking at your clips', 25], ['plan', 'Planning the edit', 30], ['faces', 'Finding your face', 15], ['build', 'Building your reel', 5]],
  launch: [['cut', 'Cutting your talk', (l) => 20 + l * 0.2], ['voice', 'Cleaning your voice', (l) => 8 + l * 0.05], ['plan', 'Planning the film', 30], ['archive', 'Finding archive footage', 150],
    ['screens', 'Cutting your screen recordings', 10], ['build', 'Building the film', 10], ['music', 'Laying the music', 6]],
  'like-video': [['reference', 'Studying the video', 60], ['clips', 'Sorting your clips', 20], ['transcribe', 'Listening to your take', (l) => 6 + l * 0.14], ['plan', 'Planning cuts', 8],
    ['voice', 'Cleaning your voice', (l) => 8 + l * 0.05], ['spots', 'Marking spots for B-roll', 15], ['arrange', 'Placing your B-roll', 20], ['music', 'Laying your music', 5]],
};
STEPS.modules = STEPS.apply!;
/** What the run is making, for the person. */
const MAKING: Record<string, string> = { apply: 'Editing your video', modules: 'Updating your edit', reel: 'Making your reel', launch: 'Making your launch film', 'like-video': 'Making your video' };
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
  /** Just stopped by the person: said for a few seconds, with where to pick it up. */
  stopped?: boolean;
  /** Under a second in: nothing shown yet (a caption or mirror change is done by then), the timeline held all the same. */
  quiet?: boolean;
};
/** Steps a run takes only sometimes (a voice cleaned before, B-roll asked for): counted once they begin. */
const SOMETIMES: Record<string, Set<string>> = { apply: new Set(['voice', 'spots', 'arrange']), modules: new Set(['voice', 'spots', 'arrange']) };
/** How long a run goes before it is shown. */
const SHOW_AFTER_MS = 900;
/** The steps that only look, search or plan, by run: the person keeps editing through them. */
const BACKGROUND: Record<string, Set<string>> = {
  reel: new Set(['reference', 'clips', 'plan']),
  launch: new Set(['plan', 'archive', 'screens']),
  'like-video': new Set(['reference', 'clips']),
};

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

const mmss = (t: number) => `${Math.floor(t / 60)}:${String(Math.round(t % 60)).padStart(2, '0')}`;

/** The run going on in `projectId` now, or null. */
export function useAutoRun(projectId: string | null): AutoRun | null {
  const [seen, setSeen] = React.useState<Seen | null>(null);
  const [stopping, setStopping] = React.useState<string | null>(null);
  const [stoppedAt, setStoppedAt] = React.useState<number | null>(null);
  /* when this page first saw the run going on */
  const seenAt = React.useRef(0);
  const seenId = React.useRef<string | null>(null);
  const [, tick] = React.useState(0);
  React.useEffect(() => {
    if (!projectId) return undefined;
    let alive = true;
    const api = pluginApi(PLUGIN, { project: projectId });
    type Told = { status?: string; at?: number; doneAt?: number; fromAt?: number; message?: string; said?: string; fraction?: number };
    void api.get<{ running?: { requestId?: string; operation?: string; startedAt?: number; length?: number | null; steps?: Record<string, Told> } | null }>(`projects/${encodeURIComponent(projectId)}/modules`)
      .then((got) => {
        const r = got?.running;
        if (!alive || !r?.operation || !STEPS[r.operation] || !r.requestId) return;
        /* opened mid-run: each step as last told */
        const steps = new Map<string, Step>();
        for (const [id, e] of Object.entries(r.steps ?? {})) {
          steps.set(id, { status: String(e.status ?? ''), at: e.at ?? Date.now(), ...(e.doneAt ? { done: e.doneAt } : {}), ...(e.fromAt ? { fromAt: e.fromAt } : {}),
            ...(e.message ? { message: e.message } : {}), ...(e.said ? { said: e.said } : {}), ...(typeof e.fraction === 'number' ? { fraction: e.fraction } : {}) });
        }
        setSeen((now) => (now?.requestId === r.requestId ? now : { operation: r.operation!, requestId: r.requestId!, startedAt: r.startedAt ?? Date.now(), length: r.length ?? null, steps }));
      }, () => {});
    const stop = api.events(projectId, (data) => {
      const e = data as { type?: string; operation?: string; requestId?: string; step?: string; status?: string; message?: string; said?: string; fraction?: number; length?: number };
      if (!e || typeof e !== 'object' || !e.operation || !STEPS[e.operation] || !e.requestId) return;
      if (e.type === 'run') {
        setSeen((now) => (now?.requestId === e.requestId ? null : now));
        setStopping(null);
        if (e.status === 'stopped') setStoppedAt(Date.now());
        return;
      }
      if (e.type !== 'progress' || !e.step) return;
      setSeen((now) => {
        const s: Seen = now && now.requestId === e.requestId ? now : { operation: e.operation!, requestId: e.requestId!, startedAt: Date.now(), length: null, steps: new Map() };
        const steps = new Map(s.steps);
        const was = steps.get(e.step!);
        const finished = FINISHED.includes(String(e.status));
        /* when the step began counting (told 0): its pace is measured from there */
        const fromAt = e.fraction === 0 ? Date.now() : was?.fromAt;
        steps.set(e.step!, { status: String(e.status), at: was?.at ?? Date.now(), ...(finished ? { done: was?.done ?? Date.now() } : {}), ...(fromAt != null ? { fromAt } : {}),
          ...(e.message ?? was?.message ? { message: e.message ?? was?.message } : {}), ...(e.said ?? was?.said ? { said: e.said ?? was?.said } : {}),
          ...(typeof e.fraction === 'number' ? { fraction: e.fraction } : was?.fraction != null ? { fraction: was.fraction } : {}) });
        return { ...s, length: typeof e.length === 'number' ? e.length : s.length, steps };
      });
    });
    return () => { alive = false; stop(); setSeen(null); };
  }, [projectId]);
  /* the time left counts down between events; the card shows once the run is past its first moment */
  React.useEffect(() => {
    if (!seen) return undefined;
    const timer = setInterval(() => tick((n) => n + 1), 2000);
    const shown = setTimeout(() => tick((n) => n + 1), SHOW_AFTER_MS + 50);
    return () => { clearInterval(timer); clearTimeout(shown); };
  }, [seen]);
  const stopRun = React.useCallback(async () => {
    if (!projectId || !seen) return;
    setStopping(seen.requestId);
    try { await pluginApi(PLUGIN, { project: projectId }).post(`projects/${encodeURIComponent(projectId)}/stop`, {}); } catch { setStopping(null); }
  }, [projectId, seen]);
  /* stopped: said a few seconds, then gone */
  React.useEffect(() => {
    if (stoppedAt == null) return undefined;
    const timer = setTimeout(() => setStoppedAt(null), 7000);
    return () => clearTimeout(timer);
  }, [stoppedAt]);
  if (seen && seenId.current !== seen.requestId) { seenId.current = seen.requestId; seenAt.current = Date.now(); }
  if (!seen) {
    return stoppedAt == null ? null : { operation: 'stopped', title: 'Stopped', step: 'What was done is kept. Pick it up from Auto on the left whenever you like.', stage: null,
      said: null, left: null, progress: null, why: null, blocking: false, stop: async () => {}, stopping: false, stopped: true };
  }
  const plan = STEPS[seen.operation] ?? [];
  const running = [...plan].reverse().find(([id]) => { const s = seen.steps.get(id); return s && s.done == null; });
  const last = [...plan].reverse().find(([id]) => seen.steps.has(id));
  const on = running ?? last;
  const now = on?.[0] ?? plan[0]?.[0] ?? '';
  const state = on ? seen.steps.get(on[0]) : undefined;
  /* between steps (one done, the next not begun) the last one's word holds */
  const blocking = !BACKGROUND[seen.operation]?.has(now);
  const left = runLeft(seen, Date.now());
  const own = running && state?.message ? state.message : null;
  /* why it takes the time it does: only while it is hearing the take (not a change that reuses what it heard) */
  const long = seen.length != null && seen.length >= 300 && Boolean(seen.steps.get('transcribe')) && seen.steps.get('transcribe')?.status !== 'skipped';
  /* seen from its start (not a page opened mid-run) and under a second in */
  const quiet = Date.now() - seenAt.current < SHOW_AFTER_MS && Date.now() - seen.startedAt < SHOW_AFTER_MS + 2000;
  return {
    quiet,
    operation: seen.operation, title: MAKING[seen.operation] ?? 'Working on your video',
    step: own ?? on?.[1] ?? 'Getting started', stage: own ? on?.[1] ?? null : null,
    said: running && state?.said ? state.said : null,
    left: left ? saidLeft(left.seconds) : null, progress: left?.progress ?? null,
    why: long ? `Your video is ${mmss(seen.length!)} long: listening to all of it takes the most time, then the cuts are checked and the captions written.` : null,
    blocking, stop: stopRun, stopping: stopping === seen.requestId,
  };
}
