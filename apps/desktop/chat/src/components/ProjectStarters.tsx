'use client';

/**
 * The conversation column of an empty project, before anything has been said, in its middle: what to do next, then
 * the requests a creator makes first, each a click that puts its words in the message box.
 */
import React from 'react';
import { useT } from '@/i18n';

/** Things a creator asks first, once the footage is cut: a click puts the words in the message box, to send or change. */
const PROMPTS = [
  'Make the B-roll for the marked spots',
  'Add background music under my voice',
  'Write a YouTube title, description and chapters',
  'Make a 60-second vertical short from the best part',
];

export function ProjectStarters({ onPrompt }: { onPrompt?: (text: string) => void }) {
  const t = useT();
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
    </div>
  );
}
