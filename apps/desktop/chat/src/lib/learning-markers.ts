/**
 * How an agent proposes one of the person's lasting preferences as a rule: a line of its own in its reply,
 *
 *   [[learn: captions always lowercase]]
 *
 * (the system prompt says so: packages/promptcut/SYSTEM_PROMPT.md). The chat reads them only from the reply that ends a
 * turn (the words after its last action), so each belongs to that turn and conversation by construction; only plain
 * paragraph lines at the reply's top level count (not inside a fenced code block, a quotation, or a list item, nor a line
 * that carries one of those on with no blank line between), at most PROPOSALS_PER_REPLY, each a rule
 * the app can keep (one line, at most 300 characters), the same one once. Each is shown as a card under the reply, and
 * those lines are left out of what the reply shows and copies; one in a code block or a quotation is shown as written.
 * Nothing is saved from here: the person saves one from its card, through the app (apps/desktop/src/learnings-ipc.mjs).
 * Reads nothing, so `node --test` can use it.
 */

export const PROPOSALS_PER_REPLY = 3;
const LEARNING_CHARS = 300;
const OPENER = '[[learn:';

/** a whole marker line, at most three spaces in (four make it code) */
const MARKER = /^ {0,3}\[\[learn:[ \t]*(.*?)[ \t]*\]\][ \t]*$/i;
/** a fence opening or closing a code block: its character and length */
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
/** a line of a quotation */
const QUOTE = /^ {0,3}>/;
/** a list item's line, at any indent: `-`, `*`, `+`, or a number and `.` or `)` */
const LIST_ITEM = /^\s*(?:[-*+]|\d{1,9}[.)])(?:\s|$)/;

/** A rule's words as the app keeps them: one line, single spaces, no quotes around it. */
const clean = (text: string): string => text.replace(/\s+/g, ' ').trim().replace(/^["“'‘](.*)["”'’]$/u, '$1').trim();

/** how far a line is indented, a tab as four spaces */
const indentOf = (line: string): number => {
  let n = 0;
  for (const ch of line) { if (ch === ' ') n += 1; else if (ch === '\t') n += 4 - (n % 4); else break; }
  return n;
};

/**
 * For each line, whether it is a plain paragraph line at the reply's top level: not in a fenced code block (nor its
 * fences), not a quotation's or a list item's line, nor one that carries a quotation or a list item on (Markdown's lazy
 * continuation: the lines after it up to a blank line), nor one still inside a list item after a blank line (indented
 * two spaces or more: the item's next paragraph). A plan's block is found the same way (lib/plan-markers).
 */
export function topLevel(lines: readonly string[]): boolean[] {
  let fence: string | null = null;
  let carried = false;
  let list = false;
  return lines.map((line) => {
    const f = FENCE.exec(line);
    if (fence) {
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length && !line.slice(f[0].length).trim()) fence = null;
      return false;
    }
    if (!line.trim()) { carried = false; return true; }
    /* a list item's own paragraphs, after a blank line: indented under it */
    if (list && !carried && indentOf(line) >= 2) { if (f) fence = f[1]; return false; }
    if (f) { fence = f[1]; carried = false; list = false; return false; }
    if (LIST_ITEM.test(line)) { carried = true; list = true; return false; }
    if (QUOTE.test(line)) { carried = true; list = false; return false; }
    if (carried) return false;
    list = false;
    return true;
  });
}

export interface MarkedProposal { index: number; text: string }

/** The rules a turn's reply proposes, in its order, numbered as the app answers them (`index`). */
export function learningProposals(reply: string): MarkedProposal[] {
  const lines = (reply ?? '').split('\n');
  const top = topLevel(lines);
  const found: MarkedProposal[] = [];
  lines.forEach((line, i) => {
    if (!top[i] || found.length >= PROPOSALS_PER_REPLY) return;
    const m = MARKER.exec(line);
    if (!m) return;
    const text = clean(m[1] ?? '');
    if (!text || [...text].length > LEARNING_CHARS) return;
    if (found.some((p) => p.text.toLowerCase() === text.toLowerCase())) return;
    found.push({ index: found.length, text });
  });
  return found;
}

/** Whether a reply's last line, still being written, may yet become a marker: `[[`, `[[lea`, `[[learn: capt…`. */
function mayBecomeMarker(line: string): boolean {
  const s = line.replace(/^ {0,3}/, '').toLowerCase();
  if (!s || /^ /.test(s)) return false;
  return s.length < OPENER.length ? OPENER.startsWith(s) : s.startsWith(OPENER) && !s.includes(']]');
}

/**
 * A reply's words as shown and copied: its top-level marker lines left out, and, while it is still being written
 * (`streaming`), a last line that may yet become one, until it does or proves not to be one.
 */
export function withoutLearnMarkers(text: string, { streaming = false }: { streaming?: boolean } = {}): string {
  if (!text || !text.includes('[')) return text;
  const lines = text.split('\n');
  const top = topLevel(lines);
  const last = lines.length - 1;
  const kept = lines.filter((line, i) => !(top[i] && (MARKER.test(line) || (streaming && i === last && mayBecomeMarker(line)))));
  if (kept.length === lines.length) return text;
  return kept.join('\n').replace(/\n{3,}/g, '\n\n').replace(/\s+$/, '');
}
