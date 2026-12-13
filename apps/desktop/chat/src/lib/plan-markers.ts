/**
 * How an agent shows what it will change before a bigger edit: a block of lines of their own in its reply,
 *
 *   [[plan]]
 *   1. Cut the long pause at 0:42
 *   2. Music under the intro, 0:00 to 0:18
 *   [[/plan]]
 *
 * (the system prompt says when and how: packages/promptcut/SYSTEM_PROMPT.md). Read as the Learnings' lines are
 * (lib/learning-markers): the opening line counts only as a plain paragraph line at the reply's top level (not inside a
 * fenced code block or a quotation, nor a list item's line); the block runs to its closing line, or to the reply's end.
 * The chat shows the first one in the words that end a turn as a card under the reply (components/PlanCard), and leaves
 * every block out of the words shown, also one still being written. Reads nothing, so `node --test` can use it.
 */
import { topLevel, withoutLearnMarkers } from './learning-markers.ts';

/** at most this many steps on the card (the agent is asked for six) */
export const PLAN_STEPS_SHOWN = 12;
const STEP_CHARS = 400;
const OPENER = '[[plan]]';

const OPEN = /^ {0,3}\[\[plan\]\][ \t]*$/i;
const CLOSE = /^ {0,3}\[\[\/plan\]\][ \t]*$/i;
/** a step's own mark, left out: `-`, `*`, `+`, or a number and `.` or `)` */
const STEP_MARK = /^\s*(?:[-*+]|\d{1,3}[.)])\s+/;

/** `closed`: written whole, its closing line there (one never closed is read to the reply's end, and only shown) */
export interface MarkedPlan { steps: string[]; closed: boolean }

/** each block: its opening line, and its closing line (or the line count, when it has none) */
interface Block { start: number; end: number }

function blocks(lines: readonly string[]): Block[] {
  const top = topLevel(lines);
  const found: Block[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (!top[i] || !OPEN.test(lines[i]!)) continue;
    let end = i + 1;
    while (end < lines.length && !CLOSE.test(lines[end]!)) end += 1;
    found.push({ start: i, end });
    i = end;
  }
  return found;
}

function stepsOf(lines: readonly string[], { start, end }: Block): string[] {
  return lines.slice(start + 1, end)
    .map((line) => line.replace(STEP_MARK, '').replace(/\s+/g, ' ').trim())
    .filter((step) => step && !OPEN.test(step) && !CLOSE.test(step))
    .map((step) => ([...step].length > STEP_CHARS ? `${[...step].slice(0, STEP_CHARS - 1).join('')}…` : step))
    .slice(0, PLAN_STEPS_SHOWN);
}

/** The plan a reply shows (its first block with a step in it), or null. */
export function timelinePlan(reply: string): MarkedPlan | null {
  if (!reply || !reply.includes('[[')) return null;
  const lines = reply.split('\n');
  for (const block of blocks(lines)) {
    const steps = stepsOf(lines, block);
    if (steps.length) return { steps, closed: block.end < lines.length };
  }
  return null;
}

/** Whether a reply still being written is in the middle of its plan: a block opened at its top level, not closed yet. */
export function writingPlan(text: string): boolean {
  if (!text || !text.includes('[[')) return false;
  const lines = text.split('\n');
  return blocks(lines).some((block) => block.end >= lines.length);
}

/** Whether a reply's last line, still being written, may yet become an opening line: `[[`, `[[pl`, `[[PLAN`. */
function mayBecomeOpener(line: string): boolean {
  const s = line.replace(/^ {0,3}/, '').toLowerCase();
  if (!s || /^ /.test(s)) return false;
  return s.length < OPENER.length && OPENER.startsWith(s);
}

/**
 * A reply's words without its plan blocks (shown as a card instead); with `steps`, each block's steps kept as a plain
 * numbered list (what copying the reply gives). While it is still being written (`streaming`), a block not closed yet
 * is left out whole, and so is a last line that may yet open one, until it does or proves not to.
 */
export function withoutPlanMarkers(text: string, { streaming = false, steps = false }: { streaming?: boolean; steps?: boolean } = {}): string {
  if (!text || !text.includes('[')) return text;
  const lines = text.split('\n');
  const found = blocks(lines);
  const top = topLevel(lines);
  const last = lines.length - 1;
  const holdLast = streaming && top[last] === true && mayBecomeOpener(lines[last]!) && !found.some((b) => b.start <= last && last <= b.end);
  if (!found.length && !holdLast) return text;
  const out: string[] = [];
  let at = 0;
  for (const block of found) {
    out.push(...lines.slice(at, block.start));
    const open = block.end >= lines.length;
    if (steps && !(streaming && open)) {
      const list = stepsOf(lines, block);
      if (list.length) out.push('', ...list.map((step, i) => `${i + 1}. ${step}`), '');
    }
    at = block.end + 1;
  }
  out.push(...lines.slice(at, holdLast ? last : lines.length));
  return out.join('\n').replace(/\n{3,}/g, '\n\n').replace(/^\n+/, '').replace(/\s+$/, '');
}

// Browser integration messages are not part of the agent's reply. Filter at
// display time so older conversations benefit and their transcripts stay intact.
function withoutBrowserStatus(text: string, streaming = false): string {
  if (!text.includes('::')) return text;
  const lines = text.split('\n');
  const top = topLevel(lines);
  const marker = '::browser-complete{';
  return lines.filter((line, i) => {
    if (!top[i]) return true;
    const s = line.trim();
    if (streaming && i === lines.length - 1 && s.startsWith('::') && (marker.startsWith(s) || s.startsWith(marker))) return false;
    return !/^::browser-complete\{.*\}$/.test(s);
  }).join('\n').trim();
}

/** A reply's words as the chat shows them: its rules (`[[learn: …]]`) and its plan (`[[plan]]`) are cards instead. */
export function shownReply(text: string, { streaming = false }: { streaming?: boolean } = {}): string {
  return withoutPlanMarkers(withoutLearnMarkers(withoutBrowserStatus(text, streaming), { streaming }), { streaming });
}

/** A reply's words as copying it gives them: no rules' lines, the plan's steps as a numbered list. */
export function copiedReply(text: string): string {
  return withoutPlanMarkers(withoutLearnMarkers(withoutBrowserStatus(text)), { steps: true });
}
