/**
 * The person's saved rules (Learnings) as the chat has them: the app keeps them (apps/desktop/src/learnings-ipc.mjs)
 * and tells every page when they change; this is one store for the whole page, read with useLearnings. With them, the
 * proposals answered in the conversation shown (setLearningsConversation): a proposal itself is a line of a turn's
 * reply (lib/learning-markers), so nothing of it is kept until the person answers it. An app from before Learnings has
 * no bridge for them: null, and nothing of them shows. `error`: the saved rules could not be read; nothing can be
 * changed until the person starts fresh.
 */
import React from 'react';
import { app, type LearningError, type LearningOutcome, type Learnings } from '../app-bridge';

const bridge = () => app?.learnings ?? null;
let state: Learnings = { rules: [], handled: [] };
const listeners = new Set<() => void>();
let listening = false;
let conversation: string | null = null;
/** the newest listing asked for wins: one asked before the conversation changed is dropped */
let asked = 0;

function set(next: Partial<Learnings>): void {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

const take = (learnings: Learnings) => set({ rules: learnings.rules, handled: learnings.handled ?? [], error: learnings.error });

function refresh(): void {
  const b = bridge();
  if (!b) return;
  const mine = ++asked;
  void b.list(conversation).then((learnings) => { if (mine === asked) take(learnings); }, () => {});
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const b = bridge();
  if (b && !listening) {
    listening = true;
    b.onChange((changed) => { set({ rules: changed.rules }); refresh(); });
    refresh();
  }
  return () => { listeners.delete(listener); };
}

const snapshot = () => state;

/** What is kept now, and told again on each change; null where the app has no Learnings. */
export function useLearnings(): Learnings | null {
  const value = React.useSyncExternalStore(subscribe, snapshot);
  return bridge() ? value : null;
}

/** The conversation shown: its answered proposals are the ones listed, and the ones answered from here. */
export function setLearningsConversation(next: string | null): void {
  if (next === conversation) return;
  conversation = next;
  set({ handled: [] });
  if (listening) refresh();
}
export const learningsConversation = (): string | null => conversation;

/** A change asked of the app; what is kept is taken from its answer at once. */
async function change(run: (b: NonNullable<ReturnType<typeof bridge>>) => Promise<LearningOutcome>): Promise<LearningError | 'failed' | null> {
  const b = bridge();
  if (!b) return 'failed';
  try {
    const outcome = await run(b);
    if (outcome?.ok && outcome.learnings) take(outcome.learnings);
    else if (outcome && !outcome.ok && outcome.error === 'unreadable') set({ error: 'unreadable' });
    return outcome?.ok ? null : outcome?.error ?? 'failed';
  } catch {
    return 'failed';
  }
}

/** Each resolves to null when done, or why not. A proposal is answered in the conversation shown. */
export const learnings = {
  add: (text: string) => change((b) => b.add(text)),
  edit: (id: string, text: string) => change((b) => b.edit(id, text)),
  remove: (id: string) => change((b) => b.remove(id)),
  save: (turnId: string, index: number, text: string) => (conversation ? change((b) => b.save({ conversation: conversation!, turnId, index }, text)) : Promise.resolve('missing' as const)),
  dismiss: (turnId: string, index: number, text: string) => (conversation ? change((b) => b.dismiss({ conversation: conversation!, turnId, index }, text)) : Promise.resolve('missing' as const)),
  /** Start fresh after the saved rules could not be read: the app moves the file aside, never deletes it */
  reset: async (): Promise<boolean> => {
    const b = bridge();
    if (!b) return false;
    const done = await b.reset().catch(() => null);
    refresh();
    return Boolean(done?.ok);
  },
};

/** The words for why a change was refused. */
export const learningErrorKey = (error: LearningError | 'failed'): string => `learnings.errors.${error}`;

/** The rules' limits, as the app keeps them (promptcut/learnings). */
export const LEARNINGS_MAX = 50;
export const LEARNING_CHARS = 300;
