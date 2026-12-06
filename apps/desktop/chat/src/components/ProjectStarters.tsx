'use client';

/**
 * A new chat, before anything has been said: the beaver and one line in the middle of the column, and just over the
 * message box two things a creator asks first, the rest behind "More ideas". A click puts an idea's words in the
 * message box, to send or change.
 */
import React from 'react';
import { ChevronDown, Captions, Images, Music, Scissors, Smartphone, Type, type LucideIcon } from 'lucide-react';
import { useT } from '@/i18n';
import beaver from './beaver-wave.webp';

/** What a creator asks once the footage is cut: the first two always in view. */
const IDEAS: { id: string; Icon: LucideIcon }[] = [
  { id: 'broll', Icon: Images },
  { id: 'music', Icon: Music },
  { id: 'title', Icon: Type },
  { id: 'short', Icon: Smartphone },
  { id: 'captions', Icon: Captions },
  { id: 'tighten', Icon: Scissors },
];
const SHOWN = 2;

export function ProjectStarters({ onPrompt }: { onPrompt?: (text: string) => void }) {
  const t = useT();
  const [more, setMore] = React.useState(false);
  const ideas = more ? IDEAS : IDEAS.slice(0, SHOWN);
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-project-starters="">
      <div className="flex min-h-[120px] flex-1 flex-col items-center justify-center gap-3 px-2 text-center">
        <img src={beaver} alt="" width={58} height={59} draggable={false} className="h-[58px] w-auto select-none" />
        <h2 className="promptcut-display text-[26px] leading-[28px] text-[var(--text)]">{t('starter.title')}</h2>
      </div>
      {onPrompt ? (
        <div className="shrink-0 pt-2" data-starter-prompts="">
          <div className="grid grid-cols-2 gap-1.5">
            {ideas.map(({ id, Icon }) => (
              <button key={id} type="button" data-idea={id} onClick={() => onPrompt(t(`starter.ideas.${id}.prompt`))}
                className="flex h-9 min-w-0 items-center gap-2 rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--bg-raised)] px-2.5 text-left text-[13px] leading-5 text-[var(--text)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]">
                <Icon size={14} strokeWidth={1.8} aria-hidden className="shrink-0 text-[var(--text-muted)]" />
                <span className="min-w-0 truncate">{t(`starter.ideas.${id}.label`)}</span>
              </button>
            ))}
          </div>
          <div className="flex justify-end pt-1">
            <button type="button" aria-expanded={more} onClick={() => setMore((value) => !value)} data-more-ideas=""
              className="flex h-7 items-center gap-1 rounded-[var(--r-md)] px-1.5 text-[12.5px] text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text)]">
              {t(more ? 'starter.fewer' : 'starter.more')}
              <ChevronDown size={13} aria-hidden className={`transition-transform ${more ? 'rotate-180' : ''}`} />
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
