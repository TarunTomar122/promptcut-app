'use client';

/**
 * The conversation column of an empty project, before anything has been said, in its middle: the question and what to
 * do (say what film you want), then a chip for each of the two buttons at the message box's right, with the same mark:
 * the Community (plugins, skills and material to add), then the library (this project's media, the person's own and
 * what was added). A click opens it, as the button does.
 */
import React from 'react';
import { AssetsIcon } from './ConversationSessionBar';
import { useT } from '@/i18n';
import { app } from '../app-bridge';

/** Things a creator asks first, once the footage is cut: a click puts the words in the message box, to send or change. */
const PROMPTS = [
  'Make the B-roll for the marked spots',
  'Add background music under my voice',
  'Write a YouTube title, description and chapters',
  'Make a 60-second vertical short from the best part',
];

export function ProjectStarters({ onPrompt }: { onPrompt?: (text: string) => void }) {
  const t = useT();
  /* Promptcut: the library (Promptcut's Community chip, the upstream catalogue, is not offered) */
  const cards = [
    { id: 'library', icon: <AssetsIcon size={14} strokeWidth={1.75} aria-hidden />, name: t('starter.libraryName'), note: t('starter.libraryNote'), open: () => app.setAssetsOpen(true) },
  ];
  return (
    <div className="mx-auto flex w-full max-w-[380px] flex-col items-stretch py-2" data-project-starters="">
      <h2 className="text-center text-[17px] font-semibold tracking-[-0.01em] text-[var(--text)]">{t('starter.title')}</h2>
      <p className="mt-1.5 text-center text-[13px] leading-[19px] text-[var(--text-muted)]">{t('starter.subtitle')}</p>
      {onPrompt ? (
        <div className="mt-5 flex flex-col gap-2" data-starter-prompts="">
          {PROMPTS.map((text) => (
            <button key={text} type="button" onClick={() => onPrompt(text)}
              className="flex min-h-[40px] items-center gap-2.5 rounded-[10px] border border-[var(--border)] bg-[var(--bg-field)] px-3.5 py-2 text-left text-[13px] leading-[18px] text-[var(--text)] transition hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]">
              <span aria-hidden className="text-[var(--accent)]">→</span>{text}
            </button>
          ))}
        </div>
      ) : null}
      {/* the buttons at the message box's right, as chips: their mark and name, what they open said on hover */}
      <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
        {cards.map((card) => (
          <button key={card.id} type="button" onClick={card.open} title={card.note} data-starter-hint={card.id}
            className="inline-flex h-8 items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--bg-field)] px-3.5 text-[13px] text-[var(--text)] transition hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]">
            <span className="text-[var(--text-muted)]">{card.icon}</span>
            {card.name}
          </button>
        ))}
      </div>
    </div>
  );
}
