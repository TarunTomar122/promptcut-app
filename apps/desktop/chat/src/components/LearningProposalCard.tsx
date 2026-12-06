/**
 * Under an agent's reply: the rules it proposed in that turn (`[[learn: …]]` lines of the reply, lib/learning-markers),
 * each a small card in their place, its words changeable, Save and Dismiss. Saved, a line says so, with the way to the
 * whole list; dismissed, nothing. Answered once, in this conversation (the app keeps which: learnings-ipc.mjs). Nothing
 * at all where the app has no Learnings, or the reply proposes none.
 */
import React from 'react';
import { Check } from 'lucide-react';
import { useT } from '@/i18n';
import { escTaken } from '@/lib/esc-stop';
import { CardButton } from '@/components/ComposerCard';
import { LEARNING_CHARS, learningErrorKey, learnings, useLearnings } from '@/lib/learnings';
import { learningProposals, type MarkedProposal } from '@/lib/learning-markers';

export const LearningsOpenContext = React.createContext<(() => void) | null>(null);

/** `reply`: the words that end the turn (after its last action), as the agent wrote them. */
export function TurnLearnings({ turnId, reply }: { turnId: string; reply: string }) {
  const t = useT();
  const state = useLearnings();
  const openList = React.useContext(LearningsOpenContext);
  const proposals = React.useMemo(() => learningProposals(reply), [reply]);
  if (!state || !proposals.length) return null;
  const answered = (index: number) => state.handled.find((h) => h.turnId === turnId && h.index === index);
  return (
    <div className="flex min-w-0 flex-col gap-2" data-learnings-turn={turnId}>
      {proposals.map((p) => {
        const done = answered(p.index);
        if (!done) return <ProposalCard key={p.index} turnId={turnId} proposal={p} />;
        if (done.action !== 'saved') return null;
        return (
          <div key={p.index} role="status" data-learning-saved className="flex min-w-0 items-center gap-2 text-[12.5px] text-[var(--text-faint)]">
            <Check size={13} className="shrink-0" aria-hidden />
            <span className="min-w-0 truncate">{t('learnings.saved')}: <span className="text-[var(--text-muted)]">{done.text}</span></span>
            {openList ? <button type="button" onClick={openList} className="shrink-0 underline underline-offset-2 hover:text-[var(--text)]">{t('learnings.open')}</button> : null}
          </div>
        );
      })}
    </div>
  );
}

function ProposalCard({ turnId, proposal }: { turnId: string; proposal: MarkedProposal }) {
  const t = useT();
  const [text, setText] = React.useState(proposal.text);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const run = async (action: () => Promise<string | null>) => {
    if (busy) return;
    setBusy(true);
    const why = await action();
    setBusy(false);
    setError(why ? t(learningErrorKey(why as never)) : null);
  };
  const save = () => run(() => learnings.save(turnId, proposal.index, text));
  return (
    <div data-learning-proposal={`${turnId}#${proposal.index}`} className="min-w-0 rounded-[10px] border border-[var(--border)] px-3 pb-2.5 pt-2">
      <label htmlFor={`learning-${turnId}-${proposal.index}`} className="block text-[12px] text-[var(--text-faint)]">{t('learnings.proposal')}</label>
      <textarea
        id={`learning-${turnId}-${proposal.index}`}
        value={text}
        rows={1}
        maxLength={LEARNING_CHARS}
        spellCheck={false}
        onChange={(event) => { setText(event.target.value.replace(/\n/g, ' ')); setError(null); }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void save(); }
          if (event.key === 'Escape' && text !== proposal.text) { event.stopPropagation(); escTaken(event.nativeEvent); setText(proposal.text); setError(null); }
        }}
        style={{ fieldSizing: 'content' } as React.CSSProperties}
        className="mt-1 block w-full resize-none rounded-md bg-transparent px-1.5 py-1 text-[13.5px] leading-[1.5] text-[var(--text)] outline-none ring-1 ring-inset ring-transparent hover:ring-[var(--border)] focus:ring-[var(--accent)]"
      />
      {error ? <p role="alert" className="mt-1 text-[12px] text-[var(--err)]">{error}</p> : null}
      <div className="mt-2 flex items-center justify-end gap-2">
        <CardButton weight="quiet" disabled={busy} onClick={() => void run(() => learnings.dismiss(turnId, proposal.index, proposal.text))}>{t('learnings.dismiss')}</CardButton>
        <CardButton weight="primary" disabled={busy || !text.trim()} onClick={() => void save()}>{t('learnings.save')}</CardButton>
      </div>
    </div>
  );
}
