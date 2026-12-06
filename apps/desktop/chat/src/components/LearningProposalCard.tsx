/**
 * Under an agent's reply: the rules it proposed in that turn (`promptcut learn`), each a small card with its words,
 * which the person can change in place, Save and Dismiss. Saved, a line says so, with the way to the whole list.
 * Nothing at all where the app has no Learnings, or the turn proposed none.
 */
import React from 'react';
import { Check } from 'lucide-react';
import { useT } from '@/i18n';
import { escTaken } from '@/lib/esc-stop';
import { CardButton } from '@/components/ComposerCard';
import { LEARNING_CHARS, learningErrorKey, learnings, useLearnings } from '@/lib/learnings';
import type { LearningProposal } from '@/app-bridge';

export const LearningsOpenContext = React.createContext<(() => void) | null>(null);

export function TurnLearnings({ turnId }: { turnId: string }) {
  const t = useT();
  const state = useLearnings();
  const openList = React.useContext(LearningsOpenContext);
  if (!state) return null;
  const proposals = state.proposals.filter((p) => p.turnId === turnId);
  const saved = [...state.saved].filter(([, s]) => s.turnId === turnId);
  if (!proposals.length && !saved.length) return null;
  return (
    <div className="flex min-w-0 flex-col gap-2" data-learnings-turn={turnId}>
      {proposals.map((p) => <ProposalCard key={p.id} proposal={p} />)}
      {saved.map(([id, s]) => (
        <div key={id} role="status" data-learning-saved className="flex min-w-0 items-center gap-2 text-[12.5px] text-[var(--text-faint)]">
          <Check size={13} className="shrink-0" aria-hidden />
          <span className="min-w-0 truncate">{t('learnings.saved')}: <span className="text-[var(--text-muted)]">{s.text}</span></span>
          {openList ? <button type="button" onClick={openList} className="shrink-0 underline underline-offset-2 hover:text-[var(--text)]">{t('learnings.open')}</button> : null}
        </div>
      ))}
    </div>
  );
}

function ProposalCard({ proposal }: { proposal: LearningProposal }) {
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
  const save = () => run(() => learnings.save(proposal.id, text));
  return (
    <div data-learning-proposal={proposal.id} className="min-w-0 rounded-[10px] border border-[var(--border)] px-3 pb-2.5 pt-2">
      <label htmlFor={`learning-${proposal.id}`} className="block text-[12px] text-[var(--text-faint)]">{t('learnings.proposal')}</label>
      <textarea
        id={`learning-${proposal.id}`}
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
        <CardButton weight="quiet" disabled={busy} onClick={() => void run(() => learnings.dismiss(proposal.id))}>{t('learnings.dismiss')}</CardButton>
        <CardButton weight="primary" disabled={busy || !text.trim()} onClick={() => void save()}>{t('learnings.save')}</CardButton>
      </div>
    </div>
  );
}
