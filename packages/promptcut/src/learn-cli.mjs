// @ts-check
/**
 * `promptcut learn "<rule>"`: an agent in the desktop app proposes one of the person's lasting preferences as a rule
 * (src/learnings.mjs). Nothing is saved: the chat shows the rule under the agent's reply, and the person saves it (its
 * words theirs to change) or dismisses it. Only in the app, which says where its learnings are (PROMPTCUT_LEARNINGS)
 * and who the agent is (PROMPTCUT_AGENT). Resolves to `{ ok, lines, usage? }`.
 */
import { readEnv } from './brand-compat.mjs';
import { LEARNINGS_MAX, LEARNING_CHARS, propose } from './learnings.mjs';

export const LEARN_HELP = `promptcut learn "<rule>"

  Propose saving one of the person's lasting preferences as a rule, in a short line in their words
  ("keep the laughs", "captions always lowercase"). It is not saved: the person sees it under your reply and saves
  or dismisses it. Saved rules come with every message, in every project. At most ${LEARNING_CHARS} characters; up to
  ${LEARNINGS_MAX} rules. Only in the Promptcut app.`;

/** @param {string[]} args @param {string} [run] @param {Record<string, string | undefined>} [env] */
export function learnCommand(args, run = 'promptcut', env = process.env) {
  const dir = readEnv('PROMPTCUT_LEARNINGS', env);
  const agent = readEnv('PROMPTCUT_AGENT', env) ?? '';
  if (!dir || !agent.startsWith('app:')) return { ok: false, usage: true, lines: [`${run} learn: only in the Promptcut app, where the person can save it`] };
  const result = propose(dir, { text: args.join(' '), agent });
  if (result.ok) return { ok: true, lines: ['Proposed. The person sees it under your reply and can save it; it is not saved yet.'] };
  const why = {
    empty: [`${run} learn: give the rule in quotes: ${run} learn "captions always lowercase"`],
    long: [`${run} learn: a rule is at most ${LEARNING_CHARS} characters; make it shorter`],
    duplicate: ['Already saved: the person has this rule.'],
    full: [`The person has ${LEARNINGS_MAX} rules saved, the most there can be: tell them, instead of proposing one.`],
    missing: [`${run} learn: could not propose it`],
  }[result.error];
  return { ok: result.error === 'duplicate', usage: result.error === 'empty' || result.error === 'long', lines: why };
}
