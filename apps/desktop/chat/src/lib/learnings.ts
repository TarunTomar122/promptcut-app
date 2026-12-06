/**
 * The person's saved rules (Learnings) as the chat has them: the app keeps them (apps/desktop/src/learnings-ipc.mjs)
 * and tells every page when they change; this is one store for the whole page, read with useLearnings. The proposals
 * are only this page's project's (the app goes by the tab, not by what the page says), of the conversation shown
 * (setLearningsConversation). An app from before Learnings has no bridge for them: null, and nothing of them shows.
 *
 * `saved`: the proposals saved from this page since it opened, by id, so the card under a reply says so in a line
 * instead of vanishing. `error`: the saved rules could not be read; nothing can be changed until they can.
 */
import React from 'react';
import { app, type LearningError, type LearningOutcome, type Learnings } from '../app-bridge';

export interface LearningsState extends Learnings { saved: ReadonlyMap<string, { turnId: string; text: string }> }

const bridge = () => app?.learnings ?? null;
let state: LearningsState = { rules: [], proposals: [], saved: new Map() };
const listeners = new Set<() => void>();
let listening = false;
let conversation: string | null = null;
/** the newest listing asked for wins: one asked before a conversation changed is dropped */
let asked = 0;

function set(next: Partial<LearningsState>): void {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

const take = (learnings: Learnings) => set({ rules: learnings.rules, proposals: learnings.proposals, error: learnings.error });

function refresh(): void {
  const b = bridge();
  if (!b) return;
  const mine = ++asked;
  const of = conversation;
  void b.list(of).then((learnings) => { if (mine === asked) take(learnings); }, () => {});
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const b = bridge();
  if (b && !listening) {
    listening = true;
    /* the rules at once; the proposals listed again, this page's own */
    b.onChange((changed) => { set({ rules: changed.rules }); refresh(); });
    refresh();
  }
  return () => { listeners.delete(listener); };
}

const snapshot = () => state;

/** What is kept now, and told again on each change; null where the app has no Learnings. */
export function useLearnings(): LearningsState | null {
  const value = React.useSyncExternalStore(subscribe, snapshot);
  return bridge() ? value : null;
}

/** The conversation shown: its proposals are the ones listed. */
export function setLearningsConversation(next: string | null): void {
  if (next === conversation) return;
  conversation = next;
  set({ proposals: [] });
  if (listening) refresh();
}

/** A change asked of the app; what is kept is taken from its answer at once, whatever the answer. */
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

/** Each resolves to null when done, or why not. */
export const learnings = {
  add: (text: string) => change((b) => b.add(text)),
  edit: (id: string, text: string) => change((b) => b.edit(id, text)),
  remove: (id: string) => change((b) => b.remove(id)),
  save: async (id: string, text: string) => {
    const turnId = state.proposals.find((p) => p.id === id)?.turnId;
    const error = await change((b) => b.save(id, text, conversation));
    if (!error && turnId) set({ saved: new Map([...state.saved, [id, { turnId, text: text.trim() }]]) });
    return error;
  },
  dismiss: (id: string) => change((b) => b.dismiss(id, conversation)),
};

/** The words for why a change was refused. */
export const learningErrorKey = (error: LearningError | 'failed'): string => `learnings.errors.${error}`;

/** The rules' limits, as the app keeps them (promptcut/learnings). */
export const LEARNINGS_MAX = 50;
export const LEARNING_CHARS = 300;
