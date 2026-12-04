/**
 * Messages written while the agent is still at work in a conversation: each waits here, in the order it was written,
 * and goes once the turn ends, one at a time (App's ChatPane sends the first when no turn of the project runs). One
 * queue per conversation, by project folder and conversation id.
 *
 * Held for this launch only, outside any component: switching conversations or projects keeps them, a reload does
 * not (a queued message keeps the files brought in with it, which do not outlive the window).
 *
 * No React but the hook at the end: the rest is plain, a test can import it.
 */
import React from 'react';

export interface MessageQueue<T extends { id: string }> {
  /** the conversation's queued messages, first to go first; the same array until it changes */
  list(project: string, session: string): readonly T[];
  add(project: string, session: string, item: T): void;
  /** out of the queue (sent now, edited, removed): the message, if it was still there */
  take(project: string, session: string, id: string): T | undefined;
  /** the message to send next in the project: `first`'s (the conversation shown), else the conversation queued in first */
  next(project: string, first?: string): { session: string; item: T } | null;
  /** a conversation deleted: what waited in it goes with it */
  clear(project: string, session: string): void;
  /**
   * A turn failed in the conversation: what waits there stays until the person says (Send now), `next` passing it by.
   * Only one with messages waiting is paused; its queue emptied, it is no longer.
   */
  pause(project: string, session: string): void;
  resume(project: string, session: string): void;
  paused(project: string, session: string): boolean;
  /** changes with every change to any queue: a render that sends from them reads it */
  version(): number;
  subscribe(listener: () => void): () => void;
}

const NONE: readonly never[] = [];

export function createMessageQueue<T extends { id: string }>(): MessageQueue<T> {
  /* project → conversation → its messages (a conversation with none is not kept) */
  const queues = new Map<string, Map<string, readonly T[]>>();
  const listeners = new Set<() => void>();
  const held = new Set<string>();
  const heldKey = (project: string, session: string) => `${project}\0${session}`;
  let version = 0;
  const changed = () => { version += 1; for (const listener of [...listeners]) listener(); };
  const set = (project: string, session: string, items: readonly T[]) => {
    let mine = queues.get(project);
    if (!mine) { mine = new Map(); queues.set(project, mine); }
    if (items.length) mine.set(session, items);
    else { mine.delete(session); held.delete(heldKey(project, session)); }
    if (!mine.size) queues.delete(project);
    changed();
  };
  const list = (project: string, session: string): readonly T[] => queues.get(project)?.get(session) ?? NONE;
  return {
    list,
    add: (project, session, item) => set(project, session, [...list(project, session), item]),
    take(project, session, id) {
      const items = list(project, session);
      const item = items.find((one) => one.id === id);
      if (item) set(project, session, items.filter((one) => one !== item));
      return item;
    },
    next(project, first) {
      const mine = queues.get(project);
      if (!mine) return null;
      const going = [...mine.keys()].filter((session) => !held.has(heldKey(project, session)));
      const session = first !== undefined && going.includes(first) ? first : going[0];
      const item = session !== undefined ? mine.get(session)?.[0] : undefined;
      return session !== undefined && item ? { session, item } : null;
    },
    clear(project, session) {
      if (list(project, session).length) set(project, session, NONE);
    },
    pause(project, session) {
      if (!list(project, session).length || held.has(heldKey(project, session))) return;
      held.add(heldKey(project, session));
      changed();
    },
    resume(project, session) {
      if (held.delete(heldKey(project, session))) changed();
    },
    paused: (project, session) => held.has(heldKey(project, session)),
    version: () => version,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

/** The conversation's queued messages, drawn again as they change. */
export function useQueuedMessages<T extends { id: string }>(queue: MessageQueue<T>, project: string, session: string): readonly T[] {
  const read = React.useCallback(() => queue.list(project, session), [queue, project, session]);
  return React.useSyncExternalStore(queue.subscribe, read, read);
}

/** Whether the conversation's queue waits for the person (a turn failed). */
export function useQueuePaused<T extends { id: string }>(queue: MessageQueue<T>, project: string, session: string): boolean {
  const read = React.useCallback(() => queue.paused(project, session), [queue, project, session]);
  return React.useSyncExternalStore(queue.subscribe, read, read);
}

/** Any change to any queue: a number that moves with each. */
export function useQueueVersion<T extends { id: string }>(queue: MessageQueue<T>): number {
  return React.useSyncExternalStore(queue.subscribe, queue.version, queue.version);
}
