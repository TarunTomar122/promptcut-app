/**
 * Plan first, a project's setting (the chat's … menu): whether its agents show a plan before they change the film.
 * `big` (the default): for bigger changes only, as the system prompt says (packages/promptcut/SYSTEM_PROMPT.md);
 * `always`: before any change; `never`: no plan, the changes made at once. Kept with the project's chat record
 * (lib/chat-store: its .promptcut/chat/sessions.json). The app gives it to each agent with its system instructions as a
 * session starts (apps/desktop/src/plan-first.mjs), never in a message: a change applies to new chats. What the plan
 * card's two buttons do (components/PlanCard) is here too: planActions.
 * Reads nothing, so `node --test` can use it.
 */

export type PlanFirst = 'big' | 'always' | 'never';
export const PLAN_FIRST_MODES: readonly PlanFirst[] = ['big', 'always', 'never'];

/** A kept value as a setting: anything but `always` or `never` is the default. */
export const planFirstOf = (value: unknown): PlanFirst => (value === 'always' || value === 'never' ? value : 'big');

/**
 * What a plan card offers: Go ahead and Change it (`answer`) only for a plan written whole (`closed`), on the
 * conversation's `last` turn, which ended well (`completed`: not stopped, not failed) and `changed` none of the project's
 * files; one whose turn changed files anyway says it is `applied`; any other is only `shown`.
 */
export function planCardState({ closed, last, completed, changed }: { closed: boolean; last: boolean; completed: boolean; changed: boolean }): 'answer' | 'applied' | 'shown' {
  if (changed) return 'applied';
  return closed && last && completed ? 'answer' : 'shown';
}

/** What Go ahead on a plan card sends, as a message of the person's. */
export const GO_AHEAD_MESSAGE = 'Go ahead with the plan.';

/**
 * The composer's text for Change it: the plan quoted, a line each, then a blank line for the change, then what was
 * already written there.
 */
export function quotedPlan(steps: readonly string[], draft = ''): string {
  const quote = steps.map((step, i) => `> ${i + 1}. ${step}`).join('\n');
  const written = draft.trim();
  return written ? `${quote}\n\n${written}` : `${quote}\n\n`;
}

export interface PlanActions {
  /** Go ahead: the message sent; false when it could not be (offline, the chat not read yet) */
  goAhead(): boolean;
  /** Change it: the composer has the plan, quoted */
  change(steps: readonly string[]): void;
}

/** The composer, as the plan's buttons use it (the chat's PromptEditor). */
export interface PlanComposer { setText(text: string): void; focus(): void }

/**
 * What a plan card's buttons do, given the chat's ways: `send` a message of the person's, the `composer`, and what is
 * written there now (`draft`, kept after the quoted plan).
 */
export function planActions({ send, composer, draft, onChange }: {
  send: (text: string) => boolean; composer: () => PlanComposer | null; draft: () => string; onChange?: () => void;
}): PlanActions {
  return {
    goAhead: () => send(GO_AHEAD_MESSAGE),
    change: (steps) => {
      const editor = composer();
      if (!editor) return;
      onChange?.();
      editor.setText(quotedPlan(steps, draft()));
      editor.focus();
    },
  };
}
