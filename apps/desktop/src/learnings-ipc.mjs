/**
 * Learnings, the person's standing preferences (promptcut/learnings: kept in `<userData>/learnings`, never in a
 * project): the chat's way to them, and what the agents are told of them.
 *
 *   desktop:learnings:list     → { rules, proposals }
 *   desktop:learnings:add      { text } → { ok, learnings, error? }
 *   desktop:learnings:edit     { id, text } → { ok, learnings, error? }
 *   desktop:learnings:remove   { id } → { ok, learnings, error? }
 *   desktop:learnings:save     { id, text? } → { ok, learnings, error? }   a proposal saved as a rule, in the words given
 *   desktop:learnings:dismiss  { id } → { ok, learnings, error? }
 *   told on `desktop:learnings` ({ rules, proposals }) after each change, to every page
 *
 * `error`: 'empty', 'long' (over LEARNING_CHARS), 'full' (LEARNINGS_MAX kept), 'duplicate', 'missing'.
 * For the agents (local-agents-ipc.mjs): `note()`, the rules as each message tells them (learningsNote), and
 * `claim(agent, turnId)` as a turn ends, taking what its agent proposed (`promptcut learn`) to show under its reply.
 * Reads no Electron module, so `node --test` can use it.
 */
import { addRule, claimProposals, dismissProposal, editRule, learningsNote, readLearnings, removeRule, saveProposal } from 'promptcut/learnings';

/**
 * @param {import('electron').IpcMain} ipcMain
 * @param {{ trusted: (event: any) => boolean, dir: string, tell: (channel: string, value: unknown) => void, log?: (line: string) => void }} opts
 */
export function registerLearningsIpc(ipcMain, { trusted, dir, tell, log = () => {} }) {
  const handle = (channel, fn) => ipcMain.handle(channel, (event, opts) => {
    if (!trusted(event)) throw new Error('not the window\'s page');
    try { return fn(opts ?? {}); } catch (e) { log(`${channel}: ${e.message}\n`); throw e; }
  });
  /** a change done: every page told what is kept now */
  const changed = (/** @type {import('promptcut/learnings').Outcome} */ outcome) => {
    if (outcome.ok) tell('desktop:learnings', outcome.learnings);
    return outcome;
  };
  const id = (/** @type {any} */ opts) => (typeof opts.id === 'string' ? opts.id : '');
  handle('desktop:learnings:list', () => readLearnings(dir));
  handle('desktop:learnings:add', (opts) => changed(addRule(dir, opts.text)));
  handle('desktop:learnings:edit', (opts) => changed(editRule(dir, id(opts), opts.text)));
  handle('desktop:learnings:remove', (opts) => changed(removeRule(dir, id(opts))));
  handle('desktop:learnings:save', (opts) => changed(saveProposal(dir, id(opts), typeof opts.text === 'string' ? opts.text : undefined)));
  handle('desktop:learnings:dismiss', (opts) => changed(dismissProposal(dir, id(opts))));
  return {
    /** what each message tells its agent of the rules, after the person's words; empty when there are none */
    note: () => { try { return learningsNote(readLearnings(dir).rules); } catch { return ''; } },
    /** a turn ended: what its agent proposed, kept to show under its reply, and the pages told */
    claim: (/** @type {string} */ agent, /** @type {string} */ turnId) => {
      try {
        const taken = claimProposals(dir, { agent, turnId });
        if (taken.length) tell('desktop:learnings', readLearnings(dir));
        return taken;
      } catch (e) { log(`learnings: ${e.message}\n`); return []; }
    },
  };
}
