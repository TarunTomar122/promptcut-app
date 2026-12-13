// @ts-check
/**
 * A project's Plan first (the chat's … menu: chat/src/lib/plan-first.ts), as its agents are told it: one line with
 * their system instructions as a session starts, the way the person's saved rules reach them (local-agents-ipc.mjs
 * `preferences`), never in a message of theirs. In a block of the rules' kind (promptcut/learnings standingNote), so
 * whatever keeps what an agent saw (a turn's log, a model log) leaves it out as it leaves the rules out. Read as a
 * session starts, and only then: a change reaches the chats started after it (the menu says so).
 */
import { standingNote } from 'promptcut/learnings';
import { readSessions } from './chat-store.mjs';

/** @typedef {'big' | 'always' | 'never'} PlanFirst */

const SAID = {
  big: 'big changes (the default: do clear, reversible edits now. Plan only for major unresolved changes to an existing edit)',
  always: 'always (a plan first for every change to the film, however small)',
  never: 'never (no plan: make the changes they ask for)',
};

/** The project's Plan first as kept with its chat (chat-store.mjs sessions.json); none kept: the default. */
export function projectPlanFirst(/** @type {string} */ project) {
  try { return /** @type {PlanFirst} */ (readSessions(project).planFirst ?? 'big'); } catch { return 'big'; }
}

/** What an agent is told of it, after its other instructions. @param {PlanFirst} mode */
export function planFirstInstruction(mode) {
  return standingNote(`Plan first in this project: ${SAID[mode] ?? SAID.big}.`);
}
