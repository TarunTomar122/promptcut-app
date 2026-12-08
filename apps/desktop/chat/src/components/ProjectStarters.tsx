'use client';

/**
 * A new chat, before anything has been said: just over the message box, the beaver and one line, and under them six
 * things a creator asks once the footage is cut, two across. Nothing is left in the middle of the column: what is
 * there to press is where the hand already is. A click puts an idea's words in the message box, to send or change.
 */
import React from 'react';
import { Captions, Images, Music, Scissors, Smartphone, Type, type LucideIcon } from 'lucide-react';
import { useT } from '@/i18n';
import beaver from './beaver-wave.webp';
import { desktopBridge } from '@/lib/desktop-bridge';
import { shownAgents, useLocalAgents } from '@/state/local-agent-store';

/** What a creator asks once the footage is cut. */
const IDEAS: { id: string; Icon: LucideIcon }[] = [
  { id: 'broll', Icon: Images },
  { id: 'music', Icon: Music },
  { id: 'title', Icon: Type },
  { id: 'short', Icon: Smartphone },
  { id: 'captions', Icon: Captions },
  { id: 'tighten', Icon: Scissors },
];

export function ProjectStarters({ onPrompt }: { onPrompt?: (text: string) => void }) {
  const t = useT();
  const la = useLocalAgents();
  const { hydrate } = la;
  React.useEffect(() => { hydrate(); }, [hydrate]);
  /* no AI ready: the ideas wait for one (cuts, captions and looks work without it) */
  const noAi = !!la.roster && !shownAgents(la.roster).some((a) => a.status === 'ready');
  return (
    <div className="flex min-h-0 flex-1 flex-col justify-end" data-project-starters="">
      <div className="flex shrink-0 flex-col items-center gap-3 px-2 pb-6 pt-4 text-center">
        <img src={beaver} alt="" width={58} height={59} draggable={false} className="h-[58px] w-auto select-none" />
        <h2 className="promptcut-display text-[26px] leading-[28px] text-[var(--text)]">{t('starter.title')}</h2>
        {noAi ? (
          <p className="max-w-[300px] text-[13px] leading-5 text-[var(--text-muted)]" data-starter-no-ai="">
            {t('starter.noAi')}{' '}
            <button type="button" onClick={() => desktopBridge()?.openSettings?.('agents')} className="text-[var(--text)] underline underline-offset-2">{t('starter.noAiConnect')}</button>
          </p>
        ) : null}
      </div>
      {onPrompt ? (
        <div className={`shrink-0 pb-1 ${noAi ? "opacity-50" : ""}`} data-starter-prompts="">
          <div className="grid grid-cols-2 gap-1.5">
            {IDEAS.map(({ id, Icon }) => (
              <button key={id} type="button" data-idea={id} onClick={() => onPrompt(t(`starter.ideas.${id}.prompt`))}
                className="flex h-9 min-w-0 items-center gap-2 rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--bg-raised)] px-2.5 text-left text-[13px] leading-5 text-[var(--text)] outline-none transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] focus-visible:shadow-[var(--focus-ring),0_0_0_1px_var(--accent)]">
                <Icon size={14} strokeWidth={1.8} aria-hidden className="shrink-0 text-[var(--text-muted)]" />
                <span className="min-w-0 truncate">{t(`starter.ideas.${id}.label`)}</span>
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
