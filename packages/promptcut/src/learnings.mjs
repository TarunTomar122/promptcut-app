// @ts-check
/**
 * Learnings: the person's standing preferences ("keep the laughs", "captions always lowercase"), kept by the desktop
 * app in its own data folder (never in a project), and given to the chat's agent with every message, in every
 * project (learningsNote).
 *
 * Two places, apart:
 *
 *   <rules dir>/learnings.json   { rules: [{ id, text, at }], proposals: [{ id, text, turnId, project, conversation, at }] }
 *                                the app's alone: no agent is ever told where it is. Read strictly: a file that is not
 *                                exactly what the app writes is not taken for "none", and nothing is written over it
 *                                (LearningsUnreadable) until it is fixed. Each write keeps the one before as .bak.
 *   <inbox>/                     one agent session's, the only folder an agent is told (PROMPTCUT_LEARNINGS):
 *     turn                       the id of the turn running now, written by the app as it starts (beginTurn)
 *     <id>.json                  { id, text, turnId, at }: one rule the agent proposed in that turn (`promptcut learn`)
 *
 * An agent never saves a rule: it proposes one, bound at once to the turn it was made in, and the app takes the
 * proposals of that turn as it ends (claimProposals), checked strictly, and shows each under that turn's reply, in its
 * project and conversation only, for the person to save or dismiss. Every file is written whole (a sibling, synced,
 * renamed over it). Reads no Electron module, so `node --test` can use it.
 */
import { randomUUID } from 'node:crypto';
import { closeSync, copyFileSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, writeSync } from 'node:fs';
import { join, resolve } from 'node:path';

/** at most this many rules */
export const LEARNINGS_MAX = 50;
/** each at most this many characters */
export const LEARNING_CHARS = 300;
/** proposals waiting for the person, the oldest let go past this */
const PROPOSALS_MAX = 50;
/** proposals one turn may make */
const PER_TURN = 3;
/** a proposal's file is never larger than this */
const PROPOSAL_BYTES = 4096;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TURN_ID = /^[\w:.-]{1,200}$/;

/** @typedef {{ id: string, text: string, at: number }} Rule */
/** @typedef {{ id: string, text: string, turnId: string, project: string, conversation: string | null, at: number }} Proposal */
/** @typedef {{ rules: Rule[], proposals: Proposal[] }} Learnings */
/** @typedef {{ project: string, conversation?: string | null }} Scope where a proposal shows: its project's folder, and its conversation */
/** @typedef {'empty' | 'long' | 'full' | 'duplicate' | 'missing' | 'unreadable'} LearningError */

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

/** A file written whole: a sibling of its own, synced, renamed over it. */
function writeWhole(/** @type {string} */ path, /** @type {string} */ text) {
  const tmp = `${path}.${randomUUID().slice(0, 8)}.tmp`;
  const fd = openSync(tmp, 'wx', 0o600);
  try { writeSync(fd, text); fsyncSync(fd); } finally { closeSync(fd); }
  try { renameSync(tmp, path); } catch (e) { rmSync(tmp, { force: true }); throw e; }
}

const isRecord = (/** @type {unknown} */ v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const hasOnly = (/** @type {Record<string, unknown>} */ v, /** @type {string[]} */ keys) => Object.keys(v).every((k) => keys.includes(k));

/** One rule as kept, or null for one that is not exactly one. */
function ruleOf(/** @type {any} */ raw) {
  if (!isRecord(raw) || !hasOnly(raw, ['id', 'text', 'at']) || typeof raw.id !== 'string' || !raw.id || !Number.isFinite(raw.at)) return null;
  const checked = checkText(raw.text);
  return checked.ok && checked.text === raw.text ? { id: raw.id, text: raw.text, at: raw.at } : null;
}

/** One proposal as kept, or null. */
function proposalOf(/** @type {any} */ raw) {
  if (!isRecord(raw) || !hasOnly(raw, ['id', 'text', 'turnId', 'project', 'conversation', 'at'])) return null;
  if (typeof raw.id !== 'string' || !raw.id || typeof raw.turnId !== 'string' || !raw.turnId || typeof raw.project !== 'string' || !raw.project) return null;
  if (!(raw.conversation === null || typeof raw.conversation === 'string') || !Number.isFinite(raw.at)) return null;
  const checked = checkText(raw.text);
  return checked.ok && checked.text === raw.text ? { id: raw.id, text: raw.text, turnId: raw.turnId, project: raw.project, conversation: raw.conversation, at: raw.at } : null;
}

/**
 * What is kept: the rules in the order they were saved, and the proposals waiting. No file yet: none. A file that cannot
 * be read, or is not exactly what the app writes (one entry wrong, more than LEARNINGS_MAX rules): LearningsUnreadable,
 * so nothing of it is lost by writing over it.
 * @param {string} dir @returns {Learnings}
 */
export function readLearnings(dir) {
  let text;
  try { text = readFileSync(file(dir), 'utf8'); } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === 'ENOENT') return { rules: [], proposals: [] };
    throw new LearningsUnreadable(`The saved rules could not be read: ${/** @type {Error} */ (e).message}`, e);
  }
  let raw;
  try { raw = JSON.parse(text); } catch (e) { throw new LearningsUnreadable('The saved rules file is not valid JSON.', e); }
  if (!isRecord(raw) || !hasOnly(raw, ['rules', 'proposals']) || !Array.isArray(raw.rules) || !(raw.proposals === undefined || Array.isArray(raw.proposals))) {
    throw new LearningsUnreadable('The saved rules file is not one the app wrote.');
  }
  const rules = raw.rules.map(ruleOf);
  const proposals = (raw.proposals ?? []).map(proposalOf);
  if (rules.some((r) => !r) || proposals.some((p) => !p) || rules.length > LEARNINGS_MAX) throw new LearningsUnreadable('The saved rules file has an entry the app cannot read.');
  return { rules: /** @type {Rule[]} */ (rules), proposals: /** @type {Proposal[]} */ (proposals) };
}

/** Written whole, the file before it kept as learnings.json.bak. */
function writeLearnings(/** @type {string} */ dir, /** @type {Learnings} */ data) {
  mkdirSync(dir, { recursive: true });
  try { copyFileSync(file(dir), `${file(dir)}.bak`); } catch (e) { if (/** @type {NodeJS.ErrnoException} */ (e).code !== 'ENOENT') throw e; }
  const next = { rules: data.rules.slice(0, LEARNINGS_MAX), proposals: data.proposals.slice(-PROPOSALS_MAX) };
  writeWhole(file(dir), `${JSON.stringify(next, null, 2)}\n`);
  return next;
}

/**
 * @typedef {{ ok: true, learnings: Learnings, id?: string } | { ok: false, error: LearningError, learnings: Learnings }} Outcome
 */

const NONE = Object.freeze({ rules: [], proposals: [] });

/** @returns {Outcome} */
const failed = (/** @type {LearningError} */ error, /** @type {Learnings} */ learnings) => ({ ok: false, error, learnings });

/** A change made on what is kept now; refused, with nothing written, when the file cannot be read. */
function changing(/** @type {string} */ dir, /** @type {(data: Learnings) => Outcome} */ change) {
  let data;
  try { data = readLearnings(dir); } catch (e) {
    if (e instanceof LearningsUnreadable) return failed('unreadable', NONE);
    throw e;
  }
  return change(data);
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

/** Whether a proposal shows in `scope`: its project's folder, and its conversation when one is named. */
export function inScope(/** @type {Proposal} */ p, /** @type {Scope} */ scope) {
  if (!scope?.project || resolve(p.project) !== resolve(scope.project)) return false;
  return scope.conversation == null || p.conversation === scope.conversation;
}

/** What one project's page is shown: every rule, and the proposals of its own (and its conversation's). */
export function learningsFor(/** @type {Learnings} */ data, /** @type {Scope} */ scope) {
  return { rules: data.rules, proposals: data.proposals.filter((p) => inScope(p, scope)) };
}

/**
 * A proposal of `scope`'s saved as a rule, in the words the person left it with (`text`; its own when none), and gone
 * from the proposals. One the same as a rule kept already is only gone. One of another project or conversation: missing.
 * @param {string} dir @param {string} id @param {unknown} text @param {Scope} scope @param {{ now?: number }} [opts] @returns {Outcome}
 */
export function saveProposal(dir, id, text, scope, { now = Date.now() } = {}) {
  return changing(dir, (data) => {
    const proposal = data.proposals.find((p) => p.id === id && inScope(p, scope));
    if (!proposal) return failed('missing', data);
    const checked = checkText(text ?? proposal.text);
    if (!checked.ok) return failed(checked.error, data);
    const proposals = data.proposals.filter((p) => p.id !== id);
    if (data.rules.some((r) => sameText(r.text, checked.text))) return { ok: true, learnings: writeLearnings(dir, { ...data, proposals }) };
    if (data.rules.length >= LEARNINGS_MAX) return failed('full', data);
    const ruleId = randomUUID();
    return { ok: true, id: ruleId, learnings: writeLearnings(dir, { rules: [...data.rules, { id: ruleId, text: checked.text, at: now }], proposals }) };
  });
}

/** A proposal of `scope`'s dismissed. @param {string} dir @param {string} id @param {Scope} scope @returns {Outcome} */
export function dismissProposal(dir, id, scope) {
  return changing(dir, (data) => {
    if (!data.proposals.some((p) => p.id === id && inScope(p, scope))) return failed('missing', data);
    return { ok: true, learnings: writeLearnings(dir, { ...data, proposals: data.proposals.filter((p) => p.id !== id) }) };
  });
}

/* ── a session's inbox: the agent's side ── */

const turnFile = (/** @type {string} */ inbox) => join(inbox, 'turn');

/** A turn starts in a session: proposals made from now on are bound to it. */
export function beginTurn(/** @type {string} */ inbox, /** @type {string} */ turnId) {
  if (!TURN_ID.test(turnId)) throw new Error(`not a turn id: ${turnId}`);
  mkdirSync(inbox, { recursive: true, mode: 0o700 });
  writeWhole(turnFile(inbox), turnId);
}

/** The turn running in a session now, or null between turns. */
export function turnNow(/** @type {string} */ inbox) {
  try {
    const id = readFileSync(turnFile(inbox), 'utf8').trim();
    return TURN_ID.test(id) ? id : null;
  } catch { return null; }
}

/**
 * An agent's proposal (`promptcut learn`): a file of its own in its session's inbox, bound to the turn running now.
 * Refused: no words, too long, or no turn running (`idle`).
 * @param {string} inbox @param {{ text: unknown, now?: number }} opts
 * @returns {{ ok: true, id: string, turnId: string } | { ok: false, error: LearningError | 'idle' }}
 */
export function propose(inbox, { text, now = Date.now() }) {
  const checked = checkText(text);
  if (!checked.ok) return checked;
  const turnId = turnNow(inbox);
  if (!turnId) return { ok: false, error: 'idle' };
  const id = randomUUID();
  writeWhole(join(inbox, `${id}.json`), JSON.stringify({ id, text: checked.text, turnId, at: now }));
  return { ok: true, id, turnId };
}

/**
 * One proposal file as an agent may write it, checked strictly: a plain file (no link), small, named by its id, holding
 * exactly { id, text, turnId, at } with words a rule can have. Null for anything else.
 * @param {string} inbox @param {string} name
 */
function proposalFile(inbox, name) {
  const m = /^(.+)\.json$/.exec(name);
  if (!m || !ID.test(m[1])) return null;
  try {
    const path = join(inbox, name);
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size > PROPOSAL_BYTES) return null;
    const raw = JSON.parse(readFileSync(path, 'utf8'));
    if (!isRecord(raw) || !hasOnly(raw, ['id', 'text', 'turnId', 'at']) || raw.id !== m[1] || typeof raw.turnId !== 'string' || !TURN_ID.test(raw.turnId) || !Number.isFinite(raw.at)) return null;
    const checked = checkText(raw.text);
    return checked.ok ? { id: raw.id, text: checked.text, turnId: raw.turnId, at: raw.at } : null;
  } catch { return null; }
}

/**
 * A turn ended: the proposals its agent made in it (bound to `turnId` as they were made), kept to show under its reply
 * in `scope` (its project and conversation): at most PER_TURN, none the same as a rule kept or a proposal waiting. They
 * are written first; only then do the inbox's files go: these, any of another turn (an orphan, its turn long over), any
 * not a proposal, and the turn's mark. Returns the proposals taken. The rules file unreadable: nothing is taken, the
 * files stay, and LearningsUnreadable is thrown.
 * @param {string} dir @param {string} inbox @param {{ turnId: string, project: string, conversation?: string | null }} turn
 * @returns {Proposal[]}
 */
export function claimProposals(dir, inbox, { turnId, project, conversation = null }) {
  let names;
  try { names = readdirSync(inbox); } catch { return []; }
  const files = names.filter((n) => n !== 'turn');
  const mine = files.map((n) => proposalFile(inbox, n)).filter((p) => p && p.turnId === turnId);
  /** @type {Proposal[]} */
  const taken = [];
  if (mine.length) {
    const data = readLearnings(dir);
    for (const p of /** @type {NonNullable<ReturnType<typeof proposalFile>>[]} */ (mine).sort((a, b) => a.at - b.at)) {
      if (taken.length >= PER_TURN) break;
      if ([...data.rules, ...data.proposals, ...taken].some((r) => sameText(r.text, p.text))) continue;
      taken.push({ id: randomUUID(), text: p.text, turnId, project: resolve(project), conversation: conversation ?? null, at: p.at });
    }
    if (taken.length) writeLearnings(dir, { ...data, proposals: [...data.proposals, ...taken] });
  }
  for (const n of files) rmSync(join(inbox, n), { force: true, recursive: true });
  if (turnNow(inbox) === turnId) rmSync(turnFile(inbox), { force: true });
  return taken;
}

/** XML's own characters in a rule, so no rule can end the block it is in or open another. */
const escaped = (/** @type {string} */ text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * What the agent is told of the rules with each message, after the person's words: the person's standing preferences,
 * in the order they were saved, which the message itself overrides. Empty when there are none.
 * @param {ReadonlyArray<{ text: string }>} rules
 */
export function learningsNote(rules) {
  const lines = rules.slice(0, LEARNINGS_MAX).map((r) => checkText(r.text)).flatMap((c) => (c.ok ? [`- ${escaped(c.text)}`] : []));
  if (!lines.length) return '';
  return `\n\n<standing_preferences>
The person's saved preferences, for every project. Follow them in this turn without being asked. Where the person's message above says otherwise, the message wins.
${lines.join('\n')}
</standing_preferences>`;
}
