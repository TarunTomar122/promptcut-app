/**
 * Under an agent's reply: the plan it wrote before a bigger change (a `[[plan]]` … `[[/plan]]` block of the reply,
 * lib/plan-markers), its steps as a numbered list on a card, the Learnings card's (LearningProposalCard). On the
 * conversation's last turn, once it has ended, two buttons: Go ahead sends a message of the person's ("Go ahead with the
 * plan.", the same for every kind of agent), Change it puts the plan in the composer, quoted, for them to say what to
 * change. Nothing in the film changes from here. On an earlier turn the card stays, without its buttons.
 */
import React from 'react';
import { useT } from '@/i18n';
import { CardButton } from '@/components/ComposerCard';
import { Markdown } from '@/components/Markdown';
import { timelinePlan } from '@/lib/plan-markers';
import type { PlanActions } from '@/lib/plan-first';

export { planActions, type PlanActions } from '@/lib/plan-first';

/** What the cards' buttons do (App: lib/plan-first planActions); none, no buttons. */
export const PlanActionsContext = React.createContext<PlanActions | null>(null);

/** `reply`: the words that end the turn (after its last action); `open`: the conversation's last turn, ended. */
export function TurnPlan({ turnId, reply, open }: { turnId: string; reply: string; open: boolean }) {
  const t = useT();
  const actions = React.useContext(PlanActionsContext);
  const plan = React.useMemo(() => timelinePlan(reply), [reply]);
  const list = React.useMemo(() => plan?.steps.map((step, i) => `${i + 1}. ${step}`).join('\n') ?? '', [plan]);
  /* Go ahead pressed: its message is on its way, the buttons go (the turn it opens takes this one's place as the last) */
  const [sent, setSent] = React.useState(false);
  /* no longer the last (or that turn undone, this one the last again): pressed again as new */
  React.useEffect(() => { if (!open) setSent(false); }, [open]);
  if (!plan) return null;
  const answerable = open && actions !== null && !sent;
  return (
    <section data-plan-card={turnId} aria-label={t('plan.title')} className="min-w-0 rounded-[10px] border border-[var(--border)] px-3 pb-2.5 pt-2">
      <h3 className="text-[12px] font-normal text-[var(--text-faint)]">{t('plan.title')}</h3>
      <div className="mt-1">
        <Markdown text={list} />
      </div>
      {answerable ? (
        <div className="mt-2 flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-[12px] text-[var(--text-faint)]">{t('plan.hint')}</span>
          <CardButton weight="secondary" onClick={() => actions.change(plan.steps)}>{t('plan.change')}</CardButton>
          <CardButton weight="primary" onClick={() => { if (actions.goAhead()) setSent(true); }}>{t('plan.goAhead')}</CardButton>
        </div>
      ) : null}
    </section>
  );
}
