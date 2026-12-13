/**
 * The composer's unsent words, kept on this computer so an accidental reload does not lose them.
 *
 * Only plain text is kept: a draft with any pill (a Studio reference, a file, a skill, an attachment) is not, since its
 * pills could not come back with it and the words alone would point at nothing. Nor is one that looks like it holds a
 * key, token or password, nor a very long one. Each draft belongs to one project folder and one conversation and is only
 * given back to exactly that pair. Sent or emptied, it is removed. Old ones expire and only a few are kept.
 *
 * Kept in the page's localStorage: Studio's address (its port) is this computer's and usually the same each launch, but
 * when that port is taken Studio serves on another, and drafts kept under the old address are not seen (they expire).
 * Nothing kept here is ever sent by itself: a recovered draft is put back in the composer, for the person to send.
 */

export interface DraftStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface DraftScope { project: string; session: string }

interface Entry { project: string; session: string; text: string; at: number }

export const DRAFT_KEY = 'promptcut.chat-drafts.v1';
export const DRAFT_LIMITS = {
  /** drafts kept in all, the oldest dropped first */
  entries: 12,
  /** characters of one draft; a longer one is not kept */
  chars: 4000,
  /** how long one is kept */
  ageMs: 3 * 24 * 60 * 60 * 1000,
} as const;

/* what keys, tokens and passwords look like: a draft with one is not written to disk */
const SECRET_PATTERNS: RegExp[] = [
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{30,}/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
  /\bbearer\s+[A-Za-z0-9._~+/-]{16,}/i,
  /\b(?:password|passwd|passcode|secret|api[ _-]?key|access[ _-]?token|auth[ _-]?token|license[ _-]?key|token)\s*[:=]\s*\S{6,}/i,
  /* a long run of letters and digits mixed (a key, a license, a hash) */
  /(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{32,}(?![A-Za-z0-9_-])/,
];

/** Why a draft is not kept, or null when it may be: `plain` is false when it has any pill. */
export function draftNotKept(text: string, plain: boolean): 'pills' | 'long' | 'secret' | null {
  if (!plain) return 'pills';
  if (text.length > DRAFT_LIMITS.chars) return 'long';
  if (SECRET_PATTERNS.some((pattern) => pattern.test(text))) return 'secret';
  return null;
}

function isEntry(value: unknown): value is Entry {
  const e = value as Entry;
  return Boolean(e) && typeof e.project === 'string' && typeof e.session === 'string' && typeof e.text === 'string'
    && typeof e.at === 'number' && Number.isFinite(e.at);
}

/* the drafts still good: unreadable ones are dropped, as are expired, too long or secret-looking ones */
function readAll(storage: DraftStorage, now: number): Entry[] {
  let raw: string | null;
  try { raw = storage.getItem(DRAFT_KEY); } catch { return []; }
  if (!raw) return [];
  try {
    const list = JSON.parse(raw) as unknown;
    if (!Array.isArray(list)) throw new Error('not a list');
    return list.filter(isEntry).filter((e) => e.text.trim() && now - e.at < DRAFT_LIMITS.ageMs && e.at <= now + 60_000
      && !draftNotKept(e.text, true));
  } catch {
    try { storage.removeItem(DRAFT_KEY); } catch { /* storage refused */ }
    return [];
  }
}

function writeAll(storage: DraftStorage, list: Entry[]): void {
  try {
    if (!list.length) storage.removeItem(DRAFT_KEY);
    else storage.setItem(DRAFT_KEY, JSON.stringify(list.sort((a, b) => b.at - a.at).slice(0, DRAFT_LIMITS.entries)));
  } catch { /* full or refused: the draft stays in memory only */ }
}

const same = (e: DraftScope, scope: DraftScope) => e.project === scope.project && e.session === scope.session;

/**
 * Keep (or remove) the draft of one conversation. Returns what happened: 'kept', 'cleared' (empty: any kept one removed)
 * or the reason it is not kept (any kept one is removed too, so an older plain version cannot come back in its place).
 */
export function keepDraft(storage: DraftStorage, scope: DraftScope, text: string, plain: boolean, now = Date.now()): 'kept' | 'cleared' | 'pills' | 'long' | 'secret' {
  if (!scope.project || !scope.session) return 'cleared';
  const others = readAll(storage, now).filter((e) => !same(e, scope));
  const why = text.trim() ? draftNotKept(text, plain) : null;
  if (!text.trim() || why) {
    writeAll(storage, others);
    return why ?? 'cleared';
  }
  writeAll(storage, [{ project: scope.project, session: scope.session, text, at: now }, ...others]);
  return 'kept';
}

/** The draft kept for exactly this project folder and conversation, if any. */
export function readDraft(storage: DraftStorage, scope: DraftScope, now = Date.now()): string | null {
  return readAll(storage, now).find((e) => same(e, scope))?.text ?? null;
}

export function dropDraft(storage: DraftStorage, scope: DraftScope, now = Date.now()): void {
  const list = readAll(storage, now);
  const rest = list.filter((e) => !same(e, scope));
  if (rest.length !== list.length) writeAll(storage, rest);
}

/**
 * Writes as the person types, at most every `delay` ms; a change of conversation, `flush` (the page hiding) and `clear`
 * (sent) write at once, so a reload right after sending never brings the sent words back.
 */
export function draftKeeper(storage: () => DraftStorage | null, delay = 400, timers: { set: typeof setTimeout; clear: typeof clearTimeout } = { set: setTimeout.bind(globalThis), clear: clearTimeout.bind(globalThis) }) {
  let pending: { scope: DraftScope; text: string; plain: boolean } | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    if (timer) { timers.clear(timer); timer = null; }
    const next = pending;
    pending = null;
    const store = next && storage();
    if (next && store) keepDraft(store, next.scope, next.text, next.plain);
  };
  return {
    update(scope: DraftScope, text: string, plain: boolean) {
      if (pending && !same(pending.scope, scope)) flush();
      pending = { scope, text, plain };
      if (!timer) timer = timers.set(flush, delay);
    },
    flush,
    clear(scope: DraftScope) {
      if (pending && same(pending.scope, scope)) { pending = null; if (timer) { timers.clear(timer); timer = null; } }
      const store = storage();
      if (store) dropDraft(store, scope);
    },
  };
}

/** The page's localStorage, or null where it cannot be used (blocked, private). */
export function pageDraftStorage(): DraftStorage | null {
  try { return typeof window !== 'undefined' ? window.localStorage : null; } catch { return null; }
}
