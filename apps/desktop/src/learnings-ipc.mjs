/**
 * Learnings, the person's standing preferences (promptcut/learnings, kept in `<userData>/learnings`): the chat's way to
 * them, and what the agents are told of them. An agent proposes a rule as a `[[learn: …]]` line of its reply, which the
 * chat reads and shows as a card (chat/src/lib/learning-markers.ts); saving one is only ever done here, from the page.
 *
 * Agents run as the same user as the app, so this is no sandbox: they could reach the rules file. They are simply never
 * told where it is, and nothing they write is taken as a rule.
 *
 *   desktop:learnings:list     { conversation? } → { rules, handled, error? }   every rule; the conversation's answered
 *                              proposals (when it is one of the sender's project's)
 *   desktop:learnings:add      { text } → { ok, learnings, error? }
 *   desktop:learnings:edit     { id, text } → { ok, learnings, error? }
 *   desktop:learnings:remove   { id } → { ok, learnings, error? }
 *   desktop:learnings:save     { conversation, turnId, index, text } → { ok, learnings, error? }   a proposal saved
 *   desktop:learnings:dismiss  { conversation, turnId, index, text } → { ok, learnings, error? }
 *   desktop:learnings:reset    → { ok, learnings, movedTo? }   Start fresh: an unreadable file moved aside, never deleted
 *   told on `desktop:learnings` ({ rules }) after each change, to every page
 *
 * The rules reach the agents with their system instructions as each session starts (agents.mjs sessionInstructions):
 * when they change (a rule saved, changed or deleted, or the person starts fresh), `onRulesChanged` is told, and the
 * app closes the open sessions so the next message starts again with them (local-agents-ipc.mjs refreshPreferences).
 *
 * Save and dismiss need a conversation, and one of the project the sender's tab shows (`projectOf`, then that project's
 * chat record: `hasConversation`), never one the page merely names. `error`: 'empty', 'long', 'full', 'duplicate',
 * 'missing', 'unreadable' (nothing is written until the person starts fresh), 'write' (the disk refused; nothing changed).
 * Reads no Electron module, so `node --test` can use it.
 */
import { readSessions } from './chat-store.mjs';
import { LearningsUnreadable, addRule, dismissProposal, editRule, learningsFor, learningsNote, readLearnings, removeRule, saveProposal, startFresh } from 'promptcut/learnings';

/** Whether `conversation` is one of the project's, as its chat record has it. */
const inChatRecord = (/** @type {string} */ project, /** @type {string} */ conversation) => readSessions(project).sessions.some((s) => s.id === conversation);

/**
 * @param {import('electron').IpcMain} ipcMain
 * @param {{ trusted: (event: any) => boolean, dir: string, tell: (channel: string, value: unknown) => void,
 *           projectOf: (sender: any) => Promise<string | null> | string | null,
 *           hasConversation?: (project: string, conversation: string) => boolean, onRulesChanged?: () => void, log?: (line: string) => void }} opts
 */
export function registerLearningsIpc(ipcMain, { trusted, dir, tell, projectOf, hasConversation = inChatRecord, onRulesChanged = () => {}, log = () => {} }) {
  /** the conversation named, when it is one of the sender's project's; else null */
  const conversationOf = async (event, opts) => {
    const conversation = typeof opts?.conversation === 'string' && opts.conversation ? opts.conversation : null;
    if (!conversation) return null;
    const project = await projectOf(event.sender);
    try { return project && hasConversation(project, conversation) ? conversation : null; } catch { return null; }
  };
  const handle = (channel, fn) => ipcMain.handle(channel, async (event, opts) => {
    if (!trusted(event)) throw new Error('not the window\'s page');
    try { return await fn(opts ?? {}, event); } catch (e) { log(`${channel}: ${e.message}\n`); throw e; }
  });
  /** a change done: every page told the rules, and the agents' sessions when the rules are not what they were; the
      answer is the sender's view */
  const changed = (/** @type {import('promptcut/learnings').Outcome} */ outcome, /** @type {string | null} */ conversation, rulesBefore = before()) => {
    if (outcome.ok) {
      tell('desktop:learnings', { rules: outcome.learnings.rules });
      if (JSON.stringify(outcome.learnings.rules.map((r) => r.text)) !== rulesBefore) onRulesChanged();
    }
    return { ...outcome, learnings: learningsFor(outcome.learnings, conversation) };
  };
  /** the rules' words as they are now (null: none to read), to know whether a change changed them */
  const before = () => { try { return JSON.stringify(readLearnings(dir).rules.map((r) => r.text)); } catch { return null; } };
  const id = (/** @type {any} */ opts) => (typeof opts.id === 'string' ? opts.id : '');
  const ref = (/** @type {any} */ opts, /** @type {string} */ conversation) => ({ conversation, turnId: typeof opts.turnId === 'string' ? opts.turnId : '', index: opts.index });
  /** a proposal answered, in a conversation of the sender's project: none named, or not one of it, is refused */
  const answering = (/** @type {typeof saveProposal} */ act) => async (opts, event) => {
    const conversation = await conversationOf(event, opts);
    if (!conversation) return { ok: false, error: 'missing', learnings: { rules: [], handled: [] } };
    const was = before();
    return changed(act(dir, ref(opts, conversation), opts.text), conversation, was);
  };

  handle('desktop:learnings:list', async (opts, event) => {
    const conversation = await conversationOf(event, opts);
    try { return learningsFor(readLearnings(dir), conversation); } catch (e) {
      if (e instanceof LearningsUnreadable) return { rules: [], handled: [], error: 'unreadable' };
      throw e;
    }
  });
  handle('desktop:learnings:add', (opts) => { const was = before(); return changed(addRule(dir, opts.text), null, was); });
  handle('desktop:learnings:edit', (opts) => { const was = before(); return changed(editRule(dir, id(opts), opts.text), null, was); });
  handle('desktop:learnings:remove', (opts) => { const was = before(); return changed(removeRule(dir, id(opts)), null, was); });
  handle('desktop:learnings:save', answering(saveProposal));
  handle('desktop:learnings:dismiss', answering(dismissProposal));
  handle('desktop:learnings:reset', () => {
    const done = startFresh(dir);
    if (done.ok && done.movedTo) { log(`learnings: the unreadable file was moved to ${done.movedTo}\n`); tell('desktop:learnings', { rules: [] }); onRulesChanged(); }
    return done;
  });
  return {
    /** what each message tells its agent of the rules, after the person's words; empty when there are none (or unreadable) */
    note: () => { try { return learningsNote(readLearnings(dir).rules); } catch { return ''; } },
  };
}
