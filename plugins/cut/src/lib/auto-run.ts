/**
 * Whether Auto is making or remaking this project's film now, and whether the step it is on writes the edit (then the
 * timeline waits for it; a step that only looks, searches or plans leaves the person editing, and the step that writes
 * builds on the edit as it is by then) (Auto Cut's `apply` and `modules`, a reel, a launch film, a
 * video made like another), what it is on, and about how long is left: read from Auto Cut's events (its `progress` and
 * `run`) and, when the page opens mid-run, from its modules route (`running`). The time left is each step's usual
 * length, the step now less what it has run already, scaled by how the finished steps went against theirs.
 */
import React from 'react';
import { pluginApi } from 'promptcut/studio';

const PLUGIN = 'autocut';

/** Each run's steps, in order, with what the person is told and about how many seconds each usually takes. */
const STEPS: Record<string, [id: string, label: string, seconds: number][]> = {
  apply: [['transcribe', 'Listening to your take', 40], ['retakes', 'Finding repeated takes', 15], ['plan', 'Planning cuts', 6], ['verify', 'Checking for clipped words', 20],
    ['look', 'Applying your look', 4], ['captions', 'Writing captions', 4], ['sound', 'Balancing the sound', 10], ['voice', 'Cleaning up your voice', 25],
    ['spots', 'Finding spots for B-roll', 20], ['arrange', 'Placing your B-roll', 20]],
  reel: [['reference', 'Studying the reference reel', 25], ['clips', 'Looking at your clips', 25], ['plan', 'Planning the edit', 30], ['faces', 'Finding your face', 15], ['build', 'Building your reel', 5]],
  launch: [['cut', 'Cutting your talk', 60], ['voice', 'Cleaning your voice', 25], ['plan', 'Planning the film', 30], ['archive', 'Finding archive footage', 150],
    ['screens', 'Cutting your screen recordings', 10], ['build', 'Building the film', 10], ['music', 'Laying the music', 6]],
  'like-video': [['reference', 'Studying the video', 60], ['clips', 'Sorting your clips', 20], ['transcribe', 'Listening to your take', 40], ['plan', 'Planning cuts', 8],
    ['voice', 'Cleaning your voice', 25], ['spots', 'Marking spots for B-roll', 15], ['arrange', 'Placing your B-roll', 20], ['music', 'Laying your music', 5]],
};
STEPS.modules = STEPS.apply!;
/** What the run is making, for the person. */
const MAKING: Record<string, string> = { apply: 'Editing your video', modules: 'Updating your edit', reel: 'Making your reel', launch: 'Making your launch film', 'like-video': 'Making your video' };

export type AutoRun = { operation: string; title: string; step: string | null; left: string | null; blocking: boolean };
/** The steps that only look, search or plan, by run: the person keeps editing through them. */
const BACKGROUND: Record<string, Set<string>> = {
  reel: new Set(['reference', 'clips', 'plan']),
  launch: new Set(['plan', 'archive', 'screens']),
  'like-video': new Set(['reference', 'clips']),
};

type Seen = { operation: string; requestId: string; startedAt: number; steps: Map<string, { status: string; at: number; done?: number }> };

/** The time left as said: about N minutes, under a minute, almost done; null until there is anything to go on. */
export function timeLeft(seen: Seen, now: number): string | null {
  const plan = STEPS[seen.operation];
  if (!plan) return null;
  /* only the steps this run has (a step it never starts once a later one has, is passed) */
  const started = plan.map(([id]) => seen.steps.get(id));
  const lastStarted = started.reduce((last, s, i) => (s ? i : last), -1);
  if (lastStarted < 0) return null;
  let expectedDone = 0, actualDone = 0, left = 0;
  plan.forEach(([id, , seconds], i) => {
    const s = seen.steps.get(id);
    if (s?.done != null) { expectedDone += seconds; actualDone += (s.done - s.at) / 1000; return; }
    if (s) { left += Math.max(4, seconds - (now - s.at) / 1000); return; }
    if (i > lastStarted) left += seconds;
  });
  const pace = expectedDone > 0 ? Math.min(3, Math.max(0.5, actualDone / expectedDone)) : 1;
  const secs = left * pace;
  if (secs < 12) return 'Almost done';
  if (secs < 55) return 'Less than a minute left';
  const min = Math.round(secs / 60);
  return `About ${min} min left`;
}

/** The run going on in `projectId` now, or null. */
export function useAutoRun(projectId: string | null): AutoRun | null {
  const [seen, setSeen] = React.useState<Seen | null>(null);
  const [, tick] = React.useState(0);
  React.useEffect(() => {
    if (!projectId) return undefined;
    let alive = true;
    const api = pluginApi(PLUGIN, { project: projectId });
    const begin = (operation: string, requestId: string, startedAt = Date.now()) =>
      setSeen((now) => (now?.requestId === requestId ? now : { operation, requestId, startedAt, steps: new Map() }));
    void api.get<{ running?: { requestId?: string; operation?: string; startedAt?: number } | null }>(`projects/${encodeURIComponent(projectId)}/modules`)
      .then((got) => {
        const r = got?.running;
        if (alive && r?.operation && STEPS[r.operation] && r.requestId) begin(r.operation, r.requestId, r.startedAt ?? Date.now());
      }, () => {});
    const stop = api.events(projectId, (data) => {
      const e = data as { type?: string; operation?: string; requestId?: string; step?: string; status?: string };
      if (!e || typeof e !== 'object' || !e.operation || !STEPS[e.operation] || !e.requestId) return;
      if (e.type === 'run') { setSeen((now) => (now?.requestId === e.requestId ? null : now)); return; }
      if (e.type !== 'progress' || !e.step) return;
      setSeen((now) => {
        const s: Seen = now && now.requestId === e.requestId ? now : { operation: e.operation!, requestId: e.requestId!, startedAt: Date.now(), steps: new Map() };
        const steps = new Map(s.steps);
        const was = steps.get(e.step!);
        const at = was?.at ?? Date.now();
        const finished = ['done', 'completed', 'skipped', 'error'].includes(String(e.status));
        steps.set(e.step!, { status: String(e.status), at, ...(finished ? { done: was?.done ?? Date.now() } : {}) });
        return { ...s, steps };
      });
    });
    return () => { alive = false; stop(); setSeen(null); };
  }, [projectId]);
  /* the time left counts down between events */
  React.useEffect(() => {
    if (!seen) return undefined;
    const timer = setInterval(() => tick((n) => n + 1), 5000);
    return () => clearInterval(timer);
  }, [seen]);
  if (!seen) return null;
  const plan = STEPS[seen.operation] ?? [];
  const running = [...plan].reverse().find(([id]) => { const s = seen.steps.get(id); return s && s.done == null; });
  const last = [...plan].reverse().find(([id]) => seen.steps.has(id));
  const now = (running ?? last)?.[0] ?? plan[0]?.[0] ?? '';
  /* between steps (one done, the next not begun) the last one's word holds */
  const blocking = !BACKGROUND[seen.operation]?.has(now);
  return { operation: seen.operation, title: MAKING[seen.operation] ?? 'Working on your video', step: (running ?? last)?.[1] ?? 'Getting started', left: timeLeft(seen, Date.now()), blocking };
}
