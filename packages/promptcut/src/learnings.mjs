// @ts-check
/**
 * Learnings: the person's standing preferences ("keep the laughs", "captions always lowercase"), kept by the desktop
 * app in its own data folder (never in a project), and given to the chat's agent with every message, in every
 * project (learningsNote).
 *
 * The folder (the app passes it to its agents as PROMPTCUT_LEARNINGS):
 *
 *   learnings.json          { rules: [{ id, text, at }], proposals: [{ id, text, turnId, at }] }   written by the app
 *   proposed/<id>.json      { id, text, agent, at }   one rule an agent proposed (`promptcut learn "<rule>"`), not yet
 *                           tied to a turn; the app takes those of a session's agent as its turn ends (claimProposals)
 *                           and the chat shows each under that turn's reply, to save or dismiss
 *
 * An agent never saves a rule: it proposes one, and only the person saves it. Each file is written whole (a sibling,
 * renamed over it), and the agent's command writes only files of its own, so the two never write the same file.
 * Reads no Electron module, so `node --test` can use it.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** at most this many rules */
export const LEARNINGS_MAX = 50;
/** each at most this many characters */
export const LEARNING_CHARS = 300;
/** proposals waiting for the person, the oldest let go past this */
const PROPOSALS_MAX = 20;
/** a proposal no turn took (its turn failed to end, the app quit) is let go after this */
const PROPOSED_STALE_MS = 24 * 60 * 60 * 1000;
/** proposals one turn may make */
const PER_TURN = 3;

/** @typedef {{ id: string, text: string, at: number }} Rule */
/** @typedef {{ id: string, text: string, turnId: string, at: number }} Proposal */
/** @typedef {{ rules: Rule[], proposals: Proposal[] }} Learnings */
/** @typedef {'empty' | 'long' | 'full' | 'duplicate' | 'missing'} LearningError */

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
  const clean = cleanText(text);
  if (!clean) return { ok: false, error: 'empty' };
  if ([...clean].length > LEARNING_CHARS) return { ok: false, error: 'long' };
  return { ok: true, text: clean };
}

const file = (/** @type {string} */ dir) => join(dir, 'learnings.json');
const proposedDir = (/** @type {string} */ dir) => join(dir, 'proposed');

/** A file written whole: a sibling of its own, renamed over it. */
function writeWhole(/** @type {string} */ path, /** @type {unknown} */ value) {
  const tmp = `${path}.${randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(tmp, path);
}

/** One rule or proposal as read, or null for one that is not. */
function entryOf(/** @type {any} */ raw, /** @type {boolean} */ proposal) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id) return null;
  const checked = checkText(raw.text);
  if (!checked.ok) return null;
  if (proposal && (typeof raw.turnId !== 'string' || !raw.turnId)) return null;
  const at = Number.isFinite(raw.at) ? raw.at : 0;
  return proposal ? { id: raw.id, text: checked.text, turnId: raw.turnId, at } : { id: raw.id, text: checked.text, at };
}

/**
 * What is kept: the rules in the order they were saved (at most LEARNINGS_MAX), and the proposals waiting. A file
 * missing or unreadable is none.
 * @param {string} dir @returns {Learnings}
 */
export function readLearnings(dir) {
  let raw = null;
  try { raw = JSON.parse(readFileSync(file(dir), 'utf8')); } catch { /* none yet, or unreadable: none */ }
  const rules = /** @type {Rule[]} */ ((Array.isArray(raw?.rules) ? raw.rules : []).map((r) => entryOf(r, false)).filter(Boolean)).slice(0, LEARNINGS_MAX);
  const proposals = /** @type {Proposal[]} */ ((Array.isArray(raw?.proposals) ? raw.proposals : []).map((p) => entryOf(p, true)).filter(Boolean)).slice(-PROPOSALS_MAX);
  return { rules, proposals };
}

function writeLearnings(/** @type {string} */ dir, /** @type {Learnings} */ data) {
  mkdirSync(dir, { recursive: true });
  writeWhole(file(dir), { rules: data.rules.slice(0, LEARNINGS_MAX), proposals: data.proposals.slice(-PROPOSALS_MAX) });
  return data;
}

/**
 * @typedef {{ ok: true, learnings: Learnings, id?: string } | { ok: false, error: LearningError, learnings: Learnings }} Outcome
 */

/** @returns {Outcome} */
const failed = (/** @type {LearningError} */ error, /** @type {Learnings} */ learnings) => ({ ok: false, error, learnings });

/**
 * A rule added at the end. Refused: no words, too long, LEARNINGS_MAX kept already, or the same rule kept already.
 * @param {string} dir @param {unknown} text @param {{ now?: number }} [opts] @returns {Outcome}
 */
export function addRule(dir, text, { now = Date.now() } = {}) {
  const data = readLearnings(dir);
  const checked = checkText(text);
  if (!checked.ok) return failed(checked.error, data);
  if (data.rules.some((r) => sameText(r.text, checked.text))) return failed('duplicate', data);
  if (data.rules.length >= LEARNINGS_MAX) return failed('full', data);
  const id = randomUUID();
  return { ok: true, id, learnings: writeLearnings(dir, { ...data, rules: [...data.rules, { id, text: checked.text, at: now }] }) };
}

/**
 * A rule's words changed, in its place.
 * @param {string} dir @param {string} id @param {unknown} text @returns {Outcome}
 */
export function editRule(dir, id, text) {
  const data = readLearnings(dir);
  const checked = checkText(text);
  if (!checked.ok) return failed(checked.error, data);
  if (!data.rules.some((r) => r.id === id)) return failed('missing', data);
  if (data.rules.some((r) => r.id !== id && sameText(r.text, checked.text))) return failed('duplicate', data);
  return { ok: true, id, learnings: writeLearnings(dir, { ...data, rules: data.rules.map((r) => (r.id === id ? { ...r, text: checked.text } : r)) }) };
}

/** A rule deleted. @param {string} dir @param {string} id @returns {Outcome} */
export function removeRule(dir, id) {
  const data = readLearnings(dir);
  if (!data.rules.some((r) => r.id === id)) return failed('missing', data);
  return { ok: true, learnings: writeLearnings(dir, { ...data, rules: data.rules.filter((r) => r.id !== id) }) };
}

/**
 * A proposal saved as a rule, in the words the person left it with (`text`; its own when none), and gone from the
 * proposals. One the same as a rule kept already is only gone.
 * @param {string} dir @param {string} id @param {unknown} [text] @param {{ now?: number }} [opts] @returns {Outcome}
 */
export function saveProposal(dir, id, text, { now = Date.now() } = {}) {
  const data = readLearnings(dir);
  const proposal = data.proposals.find((p) => p.id === id);
  if (!proposal) return failed('missing', data);
  const checked = checkText(text ?? proposal.text);
  if (!checked.ok) return failed(checked.error, data);
  const proposals = data.proposals.filter((p) => p.id !== id);
  if (data.rules.some((r) => sameText(r.text, checked.text))) return { ok: true, learnings: writeLearnings(dir, { ...data, proposals }) };
  if (data.rules.length >= LEARNINGS_MAX) return failed('full', data);
  const ruleId = randomUUID();
  return { ok: true, id: ruleId, learnings: writeLearnings(dir, { rules: [...data.rules, { id: ruleId, text: checked.text, at: now }], proposals }) };
}

/** A proposal dismissed. @param {string} dir @param {string} id @returns {Outcome} */
export function dismissProposal(dir, id) {
  const data = readLearnings(dir);
  if (!data.proposals.some((p) => p.id === id)) return failed('missing', data);
  return { ok: true, learnings: writeLearnings(dir, { ...data, proposals: data.proposals.filter((p) => p.id !== id) }) };
}

/**
 * An agent's proposal (`promptcut learn`): a file of its own in proposed/, for the app to take as the agent's turn
 * ends. `agent`: who proposes it, as the app named the session (PROMPTCUT_AGENT, `app:<conversation>`).
 * Refused: no words, too long, the same as a rule kept already (`duplicate`: nothing to propose), or LEARNINGS_MAX kept.
 * @param {string} dir @param {{ text: unknown, agent: string, now?: number }} opts
 * @returns {{ ok: true, id: string } | { ok: false, error: LearningError }}
 */
export function propose(dir, { text, agent, now = Date.now() }) {
  const checked = checkText(text);
  if (!checked.ok) return checked;
  const { rules } = readLearnings(dir);
  if (rules.some((r) => sameText(r.text, checked.text))) return { ok: false, error: 'duplicate' };
  if (rules.length >= LEARNINGS_MAX) return { ok: false, error: 'full' };
  const id = randomUUID();
  mkdirSync(proposedDir(dir), { recursive: true });
  writeWhole(join(proposedDir(dir), `${id}.json`), { id, text: checked.text, agent: String(agent ?? ''), at: now });
  return { ok: true, id };
}

/**
 * The proposals `agent` made, tied to the turn that just ended (`turnId`) and kept for the chat to show under its reply:
 * at most PER_TURN, none the same as a rule kept or another proposal. Their files go, and so do any no turn took for a
 * day. Returns the proposals taken (none: nothing was written).
 * @param {string} dir @param {{ agent: string, turnId: string, now?: number }} opts @returns {Proposal[]}
 */
export function claimProposals(dir, { agent, turnId, now = Date.now() }) {
  const folder = proposedDir(dir);
  if (!agent || !turnId || !existsSync(folder)) return [];
  /** @type {Array<{ id: string, text: string, at: number }>} */
  const mine = [];
  for (const name of readdirSync(folder)) {
    if (!name.endsWith('.json')) continue;
    const path = join(folder, name);
    let raw = null;
    try { raw = JSON.parse(readFileSync(path, 'utf8')); } catch { /* half written by another, or not ours */ }
    if (raw?.agent === agent) {
      const checked = checkText(raw.text);
      if (checked.ok && typeof raw.id === 'string') mine.push({ id: raw.id, text: checked.text, at: Number(raw.at) || now });
      rmSync(path, { force: true });
    } else {
      let old = false;
      try { old = now - statSync(path).mtimeMs > PROPOSED_STALE_MS; } catch { /* gone already */ }
      if (old) rmSync(path, { force: true });
    }
  }
  if (!mine.length) return [];
  const data = readLearnings(dir);
  /** @type {Proposal[]} */
  const taken = [];
  for (const p of mine.sort((a, b) => a.at - b.at)) {
    if (taken.length >= PER_TURN) break;
    if ([...data.rules, ...data.proposals, ...taken].some((r) => sameText(r.text, p.text))) continue;
    taken.push({ id: p.id, text: p.text, turnId, at: p.at });
  }
  if (taken.length) writeLearnings(dir, { ...data, proposals: [...data.proposals, ...taken] });
  return taken;
}

/**
 * What the agent is told of the rules with each message, after the person's words: the person's standing preferences,
 * in the order they were saved, which the message itself overrides. Empty when there are none.
 * @param {ReadonlyArray<{ text: string }>} rules
 */
export function learningsNote(rules) {
  const lines = rules.slice(0, LEARNINGS_MAX).map((r) => checkText(r.text)).flatMap((c) => (c.ok ? [`- ${c.text}`] : []));
  if (!lines.length) return '';
  return `\n\n<standing_preferences>
The person's saved preferences, for every project. Follow them in this turn without being asked. Where the person's message above says otherwise, the message wins.
${lines.join('\n')}
</standing_preferences>`;
}
