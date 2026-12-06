/**
 * Plan first, a project's setting (the chat's … menu): whether its agents show a plan before they change the film.
 * `big` (the default): for bigger changes only, as the system prompt says (packages/promptcut/SYSTEM_PROMPT.md);
 * `always`: before any change; `never`: no plan, the changes made at once. Kept with the project's chat record
 * (lib/chat-store: its .promptcut/chat/sessions.json). The agent is told the setting with each message while it is not
 * the default, and once when it goes back to it (planFirstNote), so it works the same for every kind of agent and for
 * a conversation already open. What the plan card's two buttons do (components/PlanCard) is here too: planActions.
 * Reads nothing, so `node --test` can use it.
 */

export type PlanFirst = 'big' | 'always' | 'never';
export const PLAN_FIRST_MODES: readonly PlanFirst[] = ['big', 'always', 'never'];

/** A kept value as a setting: anything but `always` or `never` is the default. */
export const planFirstOf = (value: unknown): PlanFirst => (value === 'always' || value === 'never' ? value : 'big');

/** What Go ahead on a plan card sends, as a message of the person's. */
export const GO_AHEAD_MESSAGE = 'Go ahead with the plan.';

const NOTES: Record<PlanFirst, string> = {
  always: 'The person set Plan first to Always in this project: before you change the film for a request, reply with only a plan (between `[[plan]]` and `[[/plan]]`) and wait. A message saying to go ahead with the plan is their go-ahead.',
  never: 'The person set Plan first to Never in this project: don\'t stop to show a plan, make the changes they ask for.',
  big: 'The person set Plan first back to Big changes in this project: show a plan first only for a bigger change, as your instructions say.',
};

/**
 * What the agent is told with a message in a conversation whose last message told it `told` (none yet: the default):
 * the setting while it is not the default, and the default once when it is back to it; '' when nothing is to be said.
 */
export function planFirstNote(mode: PlanFirst, told: PlanFirst | undefined): string {
  if (mode === 'big' && (told ?? 'big') === 'big') return '';
  return `\n\n<studio_note>${NOTES[mode]}</studio_note>`;
}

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
export function planActions({ send, composer, draft }: {
  send: (text: string) => boolean; composer: () => PlanComposer | null; draft: () => string;
}): PlanActions {
  return {
    goAhead: () => send(GO_AHEAD_MESSAGE),
    change: (steps) => {
      const editor = composer();
      if (!editor) return;
      editor.setText(quotedPlan(steps, draft()));
      editor.focus();
    },
  };
}
