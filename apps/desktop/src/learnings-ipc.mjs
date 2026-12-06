/**
 * Learnings, the person's standing preferences (promptcut/learnings): the chat's way to them, and what the agents are
 * told of them. The rules are kept in `dir` (`<userData>/learnings`), which no agent is told; each agent session has an
 * inbox of its own under `inboxRoot` (`<userData>/learnings-inbox/<session>`), the only folder its `promptcut learn`
 * writes to (PROMPTCUT_LEARNINGS).
 *
 *   desktop:learnings:list     { conversation? } → { rules, proposals, error? }   every rule; the proposals of the
 *                              sender's project (and conversation) only
 *   desktop:learnings:add      { text } → { ok, learnings, error? }
 *   desktop:learnings:edit     { id, text } → { ok, learnings, error? }
 *   desktop:learnings:remove   { id } → { ok, learnings, error? }
 *   desktop:learnings:save     { id, text, conversation? } → { ok, learnings, error? }   one of the sender's proposals
 *   desktop:learnings:dismiss  { id, conversation? } → { ok, learnings, error? }
 *   told on `desktop:learnings` ({ rules }) after each change, to every page: each lists its own proposals again
 *
 * The sender's project is the one its tab shows (`projectOf`), never one the page names. `learnings` in an answer is
 * that page's view (learningsFor). `error`: 'empty', 'long' (over LEARNING_CHARS), 'full' (LEARNINGS_MAX kept),
 * 'duplicate', 'missing' (none such here), 'unreadable' (the file is there but cannot be read: nothing is written).
 *
 * For the agents (local-agents-ipc.mjs): `note()`, the rules as each message tells them (learningsNote); `inbox(key)`
 * a session's inbox, `close(inbox)` it gone; `begin(inbox, turnId)` as a turn starts, so what is proposed is bound to it;
 * `claim(inbox, turn)` as it ends, its proposals kept for its reply in its project and conversation.
 * Reads no Electron module, so `node --test` can use it.
 */
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { LearningsUnreadable, addRule, beginTurn, claimProposals, dismissProposal, editRule, learningsFor, learningsNote, readLearnings, removeRule, saveProposal } from 'promptcut/learnings';

/**
 * @param {import('electron').IpcMain} ipcMain
 * @param {{ trusted: (event: any) => boolean, dir: string, inboxRoot: string, tell: (channel: string, value: unknown) => void,
 *           projectOf: (sender: any) => Promise<string | null> | string | null, log?: (line: string) => void }} opts
 */
export function registerLearningsIpc(ipcMain, { trusted, dir, inboxRoot, tell, projectOf, log = () => {} }) {
  /* the inboxes of sessions of an app that quit: none of their turns will end */
  rmSync(inboxRoot, { recursive: true, force: true });
  const handle = (channel, fn) => ipcMain.handle(channel, async (event, opts) => {
    if (!trusted(event)) throw new Error('not the window\'s page');
    const project = await projectOf(event.sender);
    const conversation = typeof opts?.conversation === 'string' && opts.conversation ? opts.conversation : null;
    try { return fn(opts ?? {}, { project: project ?? '', conversation }); } catch (e) { log(`${channel}: ${e.message}\n`); throw e; }
  });
  /** everything kept, or why not */
  const read = () => { try { return readLearnings(dir); } catch (e) { if (e instanceof LearningsUnreadable) return null; throw e; } };
  /** a change done: every page told the rules; the answer is the sender's view */
  const changed = (/** @type {import('promptcut/learnings').Outcome} */ outcome, scope) => {
    if (outcome.ok) tell('desktop:learnings', { rules: outcome.learnings.rules });
    return { ...outcome, learnings: learningsFor(outcome.learnings, scope) };
  };
  const id = (/** @type {any} */ opts) => (typeof opts.id === 'string' ? opts.id : '');
  handle('desktop:learnings:list', (_opts, scope) => {
    const data = read();
    return data ? learningsFor(data, scope) : { rules: [], proposals: [], error: 'unreadable' };
  });
  handle('desktop:learnings:add', (opts, scope) => changed(addRule(dir, opts.text), scope));
  handle('desktop:learnings:edit', (opts, scope) => changed(editRule(dir, id(opts), opts.text), scope));
  handle('desktop:learnings:remove', (opts, scope) => changed(removeRule(dir, id(opts)), scope));
  handle('desktop:learnings:save', (opts, scope) => changed(saveProposal(dir, id(opts), typeof opts.text === 'string' ? opts.text : undefined, scope), scope));
  handle('desktop:learnings:dismiss', (opts, scope) => changed(dismissProposal(dir, id(opts), scope), scope));
  return {
    /** what each message tells its agent of the rules, after the person's words; empty when there are none (or unreadable) */
    note: () => learningsNote(read()?.rules ?? []),
    /** a session's own inbox, made now: the only folder its agent is told */
    inbox: (/** @type {string} */ key) => {
      const inbox = join(inboxRoot, key.replace(/[^\w-]/g, '_'));
      mkdirSync(inbox, { recursive: true, mode: 0o700 });
      return inbox;
    },
    close: (/** @type {string | null | undefined} */ inbox) => { if (inbox) rmSync(inbox, { recursive: true, force: true }); },
    /** a turn starts: proposals from now on are bound to it */
    begin: (/** @type {string} */ inbox, /** @type {string} */ turnId) => {
      try { beginTurn(inbox, turnId); } catch (e) { log(`learnings: ${e.message}\n`); }
    },
    /** a turn ended: what its agent proposed in it, kept to show under its reply in its project and conversation */
    claim: (/** @type {string} */ inbox, /** @type {{ turnId: string, project: string, conversation?: string | null }} */ turn) => {
      try {
        const taken = claimProposals(dir, inbox, turn);
        if (taken.length) tell('desktop:learnings', { rules: readLearnings(dir).rules });
        return taken;
      } catch (e) { log(`learnings: ${e.message}\n`); return []; }
    },
  };
}
