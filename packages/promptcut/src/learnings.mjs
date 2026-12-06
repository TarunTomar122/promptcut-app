// @ts-check
/**
 * Learnings: the person's standing preferences ("keep the laughs", "captions always lowercase"), kept by the desktop
 * app in its own data folder (never in a project), and given to the chat's agent with every message, in every
 * project (learningsNote).
 *
 *   <userData>/learnings/learnings.json
 *     { rules: [{ id, text, at }],
 *       handled: [{ conversation, turnId, index, action: 'saved' | 'dismissed', text, at }] }
 *
 * An agent proposes a rule by ending its reply with a line `[[learn: <rule>]]` (the chat reads it from that turn's
 * reply, hides it and shows a card in its place: chat/src/lib/learning-markers.ts); only the person saves one, from that
 * card, through the app. `handled` says which of a conversation's proposals were saved or dismissed, so each card is
 * answered once.
 *
 * Not a sandbox: an agent runs commands as the same user as the app, so it could reach this file. It is simply never
 * told where it is, and nothing an agent writes is read as a rule.
 *
 * Read strictly: only a missing file is "none". A file that cannot be read, or is not exactly what the app writes, is
 * LearningsUnreadable: nothing is taken from it and nothing written over it, until the person starts fresh (startFresh
 * moves it aside, never deletes it). Each write goes to a sibling (written whole, synced, read back and checked), then is
 * renamed over the file; the file before is kept as learnings.json.bak, copied the same way. A write that fails leaves
 * the file as it was and no sibling behind. Reads no Electron module, so `node --test` can use it.
 */
import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import { join } from 'node:path';

/** at most this many rules */
export const LEARNINGS_MAX = 50;
/** each at most this many characters */
export const LEARNING_CHARS = 300;
/** the proposals answered that are remembered, the oldest let go past this */
const HANDLED_MAX = 500;
/** proposals a reply may make (the chat reads no more) */
export const PROPOSALS_PER_REPLY = 3;

/** @typedef {{ id: string, text: string, at: number }} Rule */
/** @typedef {{ conversation: string, turnId: string, index: number, action: 'saved' | 'dismissed', text: string, at: number }} Handled */
/** @typedef {{ rules: Rule[], handled: Handled[] }} Learnings */
/** @typedef {{ conversation: string, turnId: string, index: number }} ProposalRef which proposal: its conversation, its turn, its place in the reply */
/** @typedef {'empty' | 'long' | 'full' | 'duplicate' | 'missing' | 'unreadable' | 'write'} LearningError */

/**
 * The file operations used, all of them, so a test can make one fail (a short write, a full disk): useIo replaces some
 * and returns how to put them back.
 */
const io = { openSync: fs.openSync, writeSync: fs.writeSync, fsyncSync: fs.fsyncSync, closeSync: fs.closeSync, renameSync: fs.renameSync,
  copyFileSync: fs.copyFileSync, readFileSync: fs.readFileSync, rmSync: fs.rmSync, mkdirSync: fs.mkdirSync };
/** @param {Partial<typeof io>} over */
export function useIo(over) {
  const before = { ...io };
  Object.assign(io, over);
  return () => { Object.assign(io, before); };
}

/** The rules file is there but is not what the app writes: nothing is taken from it, nor written over it. */
export class LearningsUnreadable extends Error {
  /** @param {string} message @param {unknown} [cause] */
  constructor(message, cause) { super(message, { cause }); this.code = 'unreadable'; }
}

/** A learning's words as kept: on one line, its spaces single, without quotes around it. */
export function cleanText(/** @type {unknown} */ text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim().replace(/^["“'‘](.*)["”'’]$/u, '$1').trim();
}

/** The same rule, whatever its case, spaces or full stop. */
const sameText = (/** @type {string} */ a, /** @type {string} */ b) => cleanText(a).toLowerCase().replace(/[.!]+$/, '') === cleanText(b).toLowerCase().replace(/[.!]+$/, '');

/**
 * Whether `text` can be a rule: its words as kept, or why not.
 * @returns {{ ok: true, text: string } | { ok: false, error: LearningError }}
 */
export function checkText(/** @type {unknown} */ text) {
  if (text != null && typeof text !== 'string') return { ok: false, error: 'empty' };
  const clean = cleanText(text);
  if (!clean) return { ok: false, error: 'empty' };
  if ([...clean].length > LEARNING_CHARS) return { ok: false, error: 'long' };
  return { ok: true, text: clean };
}

const file = (/** @type {string} */ dir) => join(dir, 'learnings.json');
const tmpOf = (/** @type {string} */ path) => `${path}.${randomUUID().slice(0, 8)}.tmp`;

const isRecord = (/** @type {unknown} */ v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const hasOnly = (/** @type {Record<string, unknown>} */ v, /** @type {string[]} */ keys) => Object.keys(v).every((k) => keys.includes(k));
const exactText = (/** @type {unknown} */ text) => { const c = checkText(text); return c.ok && c.text === text; };

/** One rule as kept, or null for one that is not exactly one. */
function ruleOf(/** @type {any} */ raw) {
  if (!isRecord(raw) || !hasOnly(raw, ['id', 'text', 'at']) || typeof raw.id !== 'string' || !raw.id || !Number.isFinite(raw.at) || !exactText(raw.text)) return null;
  return { id: raw.id, text: raw.text, at: raw.at };
}

/** One proposal answered, or null. */
function handledOf(/** @type {any} */ raw) {
  if (!isRecord(raw) || !hasOnly(raw, ['conversation', 'turnId', 'index', 'action', 'text', 'at'])) return null;
  if (typeof raw.conversation !== 'string' || !raw.conversation || typeof raw.turnId !== 'string' || !raw.turnId) return null;
  if (!Number.isInteger(raw.index) || raw.index < 0 || raw.index >= PROPOSALS_PER_REPLY || !['saved', 'dismissed'].includes(raw.action)) return null;
  if (!Number.isFinite(raw.at) || !exactText(raw.text)) return null;
  return { conversation: raw.conversation, turnId: raw.turnId, index: raw.index, action: raw.action, text: raw.text, at: raw.at };
}

/** What a file's text holds, exactly as the app writes it, or LearningsUnreadable. @returns {Learnings} */
function parseLearnings(/** @type {string} */ text) {
  let raw;
  try { raw = JSON.parse(text); } catch (e) { throw new LearningsUnreadable('The saved rules file is not valid JSON.', e); }
  /* an earlier shape of this file (before proposals were lines of a reply) also kept `proposals`: read as this one,
     its proposals let go (they were never rules), so it is never taken for unreadable */
  if (isRecord(raw) && Array.isArray(raw.proposals) && raw.handled === undefined) {
    const { proposals: _proposals, ...rest } = raw;
    raw = rest;
  }
  if (!isRecord(raw) || !hasOnly(raw, ['rules', 'handled']) || !Array.isArray(raw.rules) || !(raw.handled === undefined || Array.isArray(raw.handled))) {
    throw new LearningsUnreadable('The saved rules file is not one the app wrote.');
  }
  const rules = raw.rules.map(ruleOf);
  const handled = (raw.handled ?? []).map(handledOf);
  if (rules.some((r) => !r) || handled.some((h) => !h) || rules.length > LEARNINGS_MAX) throw new LearningsUnreadable('The saved rules file has an entry the app cannot read.');
  return { rules: /** @type {Rule[]} */ (rules), handled: /** @type {Handled[]} */ (handled) };
}

/**
 * What is kept: the rules in the order they were saved, and the proposals answered. No file yet: none. Anything else
 * that is not exactly what the app writes: LearningsUnreadable.
 * @param {string} dir @returns {Learnings}
 */
export function readLearnings(dir) {
  let text;
  try { text = /** @type {string} */ (io.readFileSync(file(dir), 'utf8')); } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === 'ENOENT') return { rules: [], handled: [] };
    throw new LearningsUnreadable(`The saved rules could not be read: ${/** @type {Error} */ (e).message}`, e);
  }
  return parseLearnings(text);
}

/** A write that did not happen: the file is as it was. */
class WriteFailed extends Error {}

/** `text` written whole to a new sibling of `path`, synced, read back and checked by `check`, then renamed over it. */
function writeWhole(/** @type {string} */ path, /** @type {string} */ text, /** @type {(written: string) => void} */ check) {
  const tmp = tmpOf(path);
  try {
    const bytes = Buffer.from(text, 'utf8');
    const fd = io.openSync(tmp, 'wx', 0o600);
    try {
      for (let at = 0; at < bytes.length;) {
        const n = io.writeSync(fd, bytes, at, bytes.length - at);
        if (!(n > 0)) throw new Error('the disk took nothing more');
        at += n;
      }
      io.fsyncSync(fd);
    } finally { io.closeSync(fd); }
    check(/** @type {string} */ (io.readFileSync(tmp, 'utf8')));
    io.renameSync(tmp, path);
  } catch (e) {
    try { io.rmSync(tmp, { force: true }); } catch { /* gone already */ }
    throw new WriteFailed(`could not write ${path}: ${/** @type {Error} */ (e).message}`, { cause: e });
  }
}

/** The file as it is now kept beside it as learnings.json.bak: copied to a sibling, then renamed into place. */
function keepBackup(/** @type {string} */ dir) {
  const bak = `${file(dir)}.bak`;
  const tmp = tmpOf(bak);
  try {
    io.copyFileSync(file(dir), tmp);
    io.renameSync(tmp, bak);
  } catch (e) {
    try { io.rmSync(tmp, { force: true }); } catch { /* gone already */ }
    if (/** @type {NodeJS.ErrnoException} */ (e).code === 'ENOENT') return;
    throw new WriteFailed(`could not keep a copy of ${file(dir)}: ${/** @type {Error} */ (e).message}`, { cause: e });
  }
}

/** Written whole, the file before it kept as learnings.json.bak. */
function writeLearnings(/** @type {string} */ dir, /** @type {Learnings} */ data) {
  try { io.mkdirSync(dir, { recursive: true }); } catch (e) { throw new WriteFailed(String(/** @type {Error} */ (e).message), { cause: e }); }
  keepBackup(dir);
  const next = { rules: data.rules.slice(0, LEARNINGS_MAX), handled: data.handled.slice(-HANDLED_MAX) };
  const text = `${JSON.stringify(next, null, 2)}\n`;
  writeWhole(file(dir), text, (written) => {
    if (written !== text) throw new Error('what was written is not what was meant');
    parseLearnings(written);
  });
  return next;
}

/**
 * @typedef {{ ok: true, learnings: Learnings, id?: string } | { ok: false, error: LearningError, learnings: Learnings }} Outcome
 */

const NONE = Object.freeze({ rules: [], handled: [] });

/** @returns {Outcome} */
const failed = (/** @type {LearningError} */ error, /** @type {Learnings} */ learnings) => ({ ok: false, error, learnings });

/** A change made on what is kept now: refused, nothing written, when the file cannot be read; 'write' when writing failed. */
function changing(/** @type {string} */ dir, /** @type {(data: Learnings) => Outcome} */ change) {
  let data;
  try { data = readLearnings(dir); } catch (e) {
    if (e instanceof LearningsUnreadable) return failed('unreadable', NONE);
    throw e;
  }
  try { return change(data); } catch (e) {
    if (e instanceof WriteFailed) return failed('write', data);
    throw e;
  }
}

/**
 * A rule added at the end. Refused: no words, too long, LEARNINGS_MAX kept already, or the same rule kept already.
 * @param {string} dir @param {unknown} text @param {{ now?: number }} [opts] @returns {Outcome}
 */
export function addRule(dir, text, { now = Date.now() } = {}) {
  return changing(dir, (data) => {
    const checked = checkText(text);
    if (!checked.ok) return failed(checked.error, data);
    if (data.rules.some((r) => sameText(r.text, checked.text))) return failed('duplicate', data);
    if (data.rules.length >= LEARNINGS_MAX) return failed('full', data);
    const id = randomUUID();
    return { ok: true, id, learnings: writeLearnings(dir, { ...data, rules: [...data.rules, { id, text: checked.text, at: now }] }) };
  });
}

/** A rule's words changed, in its place. @param {string} dir @param {string} id @param {unknown} text @returns {Outcome} */
export function editRule(dir, id, text) {
  return changing(dir, (data) => {
    const checked = checkText(text);
    if (!checked.ok) return failed(checked.error, data);
    if (!data.rules.some((r) => r.id === id)) return failed('missing', data);
    if (data.rules.some((r) => r.id !== id && sameText(r.text, checked.text))) return failed('duplicate', data);
    return { ok: true, id, learnings: writeLearnings(dir, { ...data, rules: data.rules.map((r) => (r.id === id ? { ...r, text: checked.text } : r)) }) };
  });
}

/** A rule deleted. @param {string} dir @param {string} id @returns {Outcome} */
export function removeRule(dir, id) {
  return changing(dir, (data) => {
    if (!data.rules.some((r) => r.id === id)) return failed('missing', data);
    return { ok: true, learnings: writeLearnings(dir, { ...data, rules: data.rules.filter((r) => r.id !== id) }) };
  });
}

/** Whether `ref` names a proposal: a conversation, a turn, its place among a reply's PROPOSALS_PER_REPLY. */
const isRef = (/** @type {any} */ ref) => isRecord(ref) && typeof ref.conversation === 'string' && Boolean(ref.conversation)
  && typeof ref.turnId === 'string' && Boolean(ref.turnId) && ref.turnId.length <= 200 && Number.isInteger(ref.index) && ref.index >= 0 && ref.index < PROPOSALS_PER_REPLY;
const sameRef = (/** @type {ProposalRef} */ a, /** @type {ProposalRef} */ b) => a.conversation === b.conversation && a.turnId === b.turnId && a.index === b.index;

/**
 * A proposal answered: saved as a rule in the words the person left it with (one the same as a rule kept is only marked
 * saved), or dismissed. One answered already: missing.
 * @param {string} dir @param {ProposalRef} ref @param {'saved' | 'dismissed'} action @param {unknown} text
 * @param {{ now?: number }} [opts] @returns {Outcome}
 */
function answer(dir, ref, action, text, { now = Date.now() } = {}) {
  return changing(dir, (data) => {
    if (!isRef(ref)) return failed('missing', data);
    const checked = checkText(text);
    if (!checked.ok) return failed(checked.error, data);
    if (data.handled.some((h) => sameRef(h, ref))) return failed('missing', data);
    const handled = [...data.handled, { conversation: ref.conversation, turnId: ref.turnId, index: ref.index, action, text: checked.text, at: now }];
    if (action === 'dismissed' || data.rules.some((r) => sameText(r.text, checked.text))) return { ok: true, learnings: writeLearnings(dir, { ...data, handled }) };
    if (data.rules.length >= LEARNINGS_MAX) return failed('full', data);
    const id = randomUUID();
    return { ok: true, id, learnings: writeLearnings(dir, { rules: [...data.rules, { id, text: checked.text, at: now }], handled }) };
  });
}

/** A proposal saved as a rule. @param {string} dir @param {ProposalRef} ref @param {unknown} text @param {{ now?: number }} [opts] */
export const saveProposal = (dir, ref, text, opts) => answer(dir, ref, 'saved', text, opts);
/** A proposal dismissed. @param {string} dir @param {ProposalRef} ref @param {unknown} text @param {{ now?: number }} [opts] */
export const dismissProposal = (dir, ref, text, opts) => answer(dir, ref, 'dismissed', text, opts);

/** What a conversation's page is shown: every rule, and that conversation's answered proposals only. */
export function learningsFor(/** @type {Learnings} */ data, /** @type {string | null} */ conversation) {
  return { rules: data.rules, handled: conversation ? data.handled.filter((h) => h.conversation === conversation) : [] };
}

/**
 * The person starts fresh after the file could not be read: it is moved aside as learnings.json.broken-<time> (never
 * deleted), and nothing is kept from then on. A file that reads is left as it is.
 * @param {string} dir @param {{ now?: number }} [opts]
 * @returns {{ ok: true, learnings: Learnings, movedTo?: string } | { ok: false, error: LearningError, learnings: Learnings }}
 */
export function startFresh(dir, { now = Date.now() } = {}) {
  try { return { ok: true, learnings: readLearnings(dir) }; } catch (e) { if (!(e instanceof LearningsUnreadable)) throw e; }
  const movedTo = `${file(dir)}.broken-${new Date(now).toISOString().replace(/[:.]/g, '-')}`;
  try { io.renameSync(file(dir), movedTo); } catch { return failed('write', NONE); }
  return { ok: true, learnings: { rules: [], handled: [] }, movedTo };
}

/* ── what the agent is told: with its system instructions, at the start of each session (apps/desktop agents.mjs) ── */

const NOTE_TAG = 'standing_preferences';
const NOTE_HEAD = "The person's saved preferences, for every project.";

/** XML's own characters in a rule, so no rule can end the block it is in or open another. */
const escaped = (/** @type {string} */ text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The id a block's words give it: the app writes it in the block's opening tag, and only a block whose id is its
    words' is ever taken out (stripPreferences): one a person writes or quotes themselves is theirs, and stays. */
const blockId = (/** @type {string} */ body) => `pc-${createHash('sha256').update(body).digest('hex').slice(0, 16)}`;

/**
 * What the agent is told of the rules with its system instructions, as a session starts (never with the person's
 * message): the person's standing preferences, in the order they were saved, which a message of theirs overrides. Empty
 * when there are none, unless `none` (a session taken up again after the rules changed: it is told they are gone). At
 * most LEARNINGS_MAX rules of LEARNING_CHARS each: never more than about 20 KB, so it is always given whole. Its opening
 * tag carries the id its words give it (`<standing_preferences id="pc-…">`).
 * @param {ReadonlyArray<{ text: string }>} rules @param {{ none?: boolean }} [opts]
 */
export function learningsNote(rules, { none = false } = {}) {
  const lines = rules.slice(0, LEARNINGS_MAX).map((r) => checkText(r.text)).flatMap((c) => (c.ok ? [`- ${escaped(c.text)}`] : []));
  if (!lines.length && !none) return '';
  const body = `${NOTE_HEAD} Follow them in every turn without being asked. Where a message of the person's says otherwise, the message wins.
${lines.length ? lines.join('\n') : '- None now: any given before no longer apply.'}`;
  return `\n\n<${NOTE_TAG} id="${blockId(body)}">\n${body}\n</${NOTE_TAG}>`;
}

/** Which rules a note tells (a short hash; '' for none): a session told another version is told the ones now. */
export const preferencesVersion = (/** @type {string} */ note) => (note ? createHash('sha256').update(note).digest('hex').slice(0, 16) : '');

/* a block as learningsNote writes it: as text, and inside a JSON string (its newlines \n, its quotes \"); taken out only
   when its id is its words' */
const NOTE_BLOCK = new RegExp(`(?:\\n\\n)?<${NOTE_TAG} id="(pc-[0-9a-f]{16})">\\n([^]*?)\\n</${NOTE_TAG}>`, 'g');
const NOTE_BLOCK_JSON = new RegExp(`(?:\\\\n\\\\n)?<${NOTE_TAG} id=\\\\"(pc-[0-9a-f]{16})\\\\">\\\\n([^]*?)\\\\n<\\\\?/${NOTE_TAG}>`, 'g');
const fromJson = (/** @type {string} */ inner) => { try { return JSON.parse(`"${inner}"`); } catch { return null; } };

/**
 * `value` with every standing-preferences block the app wrote taken out of each of its strings (any depth), also inside
 * JSON text: only one whose words are exactly as the app wrote them (its id, in its opening tag, is its words'), so a
 * block a person writes or quotes themselves stays. The one redaction used wherever something an agent saw may reach a
 * project's files or the chat (a turn's log and its agent's updates, the app's own agent's transcript and model log, an
 * agent's own record or its developer log read into the project): the rules are the person's, never the project's.
 * They are never put in a person's message, so this is a second guard, for an agent that echoes its instructions.
 * @template T @param {T} value @returns {T}
 */
export function stripPreferences(value) {
  if (typeof value === 'string') {
    if (!value.includes(`<${NOTE_TAG} id=`)) return value;
    return /** @type {T} */ (/** @type {unknown} */ (value
      .replace(NOTE_BLOCK, (whole, id, body) => (blockId(body) === id ? '' : whole))
      .replace(NOTE_BLOCK_JSON, (whole, id, inner) => { const body = fromJson(inner); return body !== null && blockId(body) === id ? '' : whole; })));
  }
  /* what holds nothing to take out is given back as it is, not copied (a request of many pictures is large) */
  if (Array.isArray(value)) {
    let changed = false;
    const out = value.map((v) => { const w = stripPreferences(v); if (w !== v) changed = true; return w; });
    return changed ? /** @type {T} */ (/** @type {unknown} */ (out)) : value;
  }
  if (isRecord(value)) {
    let changed = false;
    const out = Object.fromEntries(Object.entries(/** @type {object} */ (value)).map(([k, v]) => { const w = stripPreferences(v); if (w !== v) changed = true; return [k, w]; }));
    return changed ? /** @type {T} */ (out) : value;
  }
  return value;
}
