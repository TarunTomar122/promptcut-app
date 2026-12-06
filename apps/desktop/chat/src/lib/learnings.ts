/**
 * The person's saved rules (Learnings) as the chat has them: the app keeps them (apps/desktop/src/learnings-ipc.mjs)
 * and tells every page of each change; this is one store for the whole page, read with useLearnings. An app from
 * before Learnings has no bridge for them: null, and nothing of them shows.
 *
 * `saved`: the proposals saved from this page since it opened, by id, so the card under a reply says so in a line
 * instead of vanishing.
 */
import React from 'react';
import { app, type LearningError, type LearningOutcome, type Learnings } from '../app-bridge';

export interface LearningsState extends Learnings { saved: ReadonlyMap<string, { turnId: string; text: string }> }

const bridge = () => app?.learnings ?? null;
let state: LearningsState = { rules: [], proposals: [], saved: new Map() };
const listeners = new Set<() => void>();
let listening = false;

function set(next: Partial<LearningsState>): void {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const b = bridge();
  if (b && !listening) {
    listening = true;
    b.onChange((learnings) => set({ rules: learnings.rules, proposals: learnings.proposals }));
    void b.list().then((learnings) => set({ rules: learnings.rules, proposals: learnings.proposals }), () => {});
  }
  return () => { listeners.delete(listener); };
}

const snapshot = () => state;

/** What is kept now, and told again on each change; null where the app has no Learnings. */
export function useLearnings(): LearningsState | null {
  const value = React.useSyncExternalStore(subscribe, snapshot);
  return bridge() ? value : null;
}

/** A change asked of the app; what is kept is taken from its answer at once, whatever the answer. */
async function change(run: (b: NonNullable<ReturnType<typeof bridge>>) => Promise<LearningOutcome>): Promise<LearningError | 'failed' | null> {
  const b = bridge();
  if (!b) return 'failed';
  try {
    const outcome = await run(b);
    if (outcome?.learnings) set({ rules: outcome.learnings.rules, proposals: outcome.learnings.proposals });
    return outcome?.ok ? null : outcome?.error ?? 'failed';
  } catch {
    return 'failed';
  }
}

/** Each resolves to null when done, or why not. */
export const learnings = {
  add: (text: string) => change((b) => b.add(text)),
  edit: (id: string, text: string) => change((b) => b.edit(id, text)),
  remove: (id: string) => change((b) => b.remove(id)),
  save: async (id: string, text: string) => {
    const turnId = state.proposals.find((p) => p.id === id)?.turnId;
    const error = await change((b) => b.save(id, text));
    if (!error && turnId) set({ saved: new Map([...state.saved, [id, { turnId, text: text.trim() }]]) });
    return error;
  },
  dismiss: (id: string) => change((b) => b.dismiss(id)),
};

/** The words for why a change was refused. */
export const learningErrorKey = (error: LearningError | 'failed'): string => `learnings.errors.${error}`;

/** The rules' limits, as the app keeps them (promptcut/learnings). */
export const LEARNINGS_MAX = 50;
export const LEARNING_CHARS = 300;
