/**
 * How an agent proposes one of the person's lasting preferences as a rule: a line of its own in its reply,
 *
 *   [[learn: captions always lowercase]]
 *
 * (the system prompt says so: packages/promptcut/SYSTEM_PROMPT.md). The chat reads them only from the reply that ends a
 * turn (the words after its last action), so each belongs to that turn and conversation by construction; at most
 * PROPOSALS_PER_REPLY, each a rule the app can keep (one line, at most 300 characters), the same one once. Each is
 * shown as a card under the reply, and every such line is left out of what the reply shows and copies. Nothing is saved
 * from here: the person saves one from its card, through the app (apps/desktop/src/learnings-ipc.mjs).
 * Reads nothing, so `node --test` can use it.
 */

export const PROPOSALS_PER_REPLY = 3;
const LEARNING_CHARS = 300;

/** a whole marker line */
const MARKER = /^[ \t]*\[\[learn:[ \t]*(.*?)[ \t]*\]\][ \t]*$/gim;
/** a marker line, whole or still being written (the reply streaming in) */
const MARKER_LINE = /^[ \t]*\[\[learn:.*$/i;

/** A rule's words as the app keeps them: one line, single spaces, no quotes around it. */
const clean = (text: string): string => text.replace(/\s+/g, ' ').trim().replace(/^["“'‘](.*)["”'’]$/u, '$1').trim();

export interface MarkedProposal { index: number; text: string }

/** The rules a turn's reply proposes, in its order, numbered as the app answers them (`index`). */
export function learningProposals(reply: string): MarkedProposal[] {
  const found: MarkedProposal[] = [];
  for (const m of (reply ?? '').matchAll(MARKER)) {
    if (found.length >= PROPOSALS_PER_REPLY) break;
    const text = clean(m[1] ?? '');
    if (!text || [...text].length > LEARNING_CHARS) continue;
    if (found.some((p) => p.text.toLowerCase() === text.toLowerCase())) continue;
    found.push({ index: found.length, text });
  }
  return found;
}

/** A reply's words without its marker lines (whole, or one still being written), as it is shown and copied. */
export function withoutLearnMarkers(text: string): string {
  if (!text || !/\[\[learn:/i.test(text)) return text;
  return text.split('\n').filter((line) => !MARKER_LINE.test(line)).join('\n').replace(/\n{3,}/g, '\n\n').replace(/\s+$/, '');
}
