'use client';

/**
 * The messages waiting for the agent to finish its turn, above the composer: each on the right as a sent one is, but
 * drawn in a dashed line and fainter (not said yet), with what can be done with it under it: send it now (the turn
 * stopped for it), put it back in the composer to change it, or take it out.
 */
import React from 'react';
import type { PromptDisplay, Turn } from '@promptcut/shared';
import { ArrowUp, Pencil, TriangleAlert, X } from 'lucide-react';
import { useT } from '@/i18n';
import { PromptWithPills } from './prompt-editor';
import { Tooltip } from './Tooltip';

export interface QueuedBubble {
  id: string;
  display: PromptDisplay | null;
  /** what the agent will read, when there are no pills to show */
  text: string;
  broll?: Turn['broll'];
  /** the pictures of its files' pills, by pill id */
  pictures?: ReadonlyMap<string, string>;
}

export function QueuedMessages({ items, paused, canSendNow, onSendNow, onEdit, onRemove }: {
  items: readonly QueuedBubble[];
  /** a turn stopped or failed: they wait for Send now, said in a line above them */
  paused: boolean;
  canSendNow: boolean;
  onSendNow: (id: string) => void;
  onEdit: (id: string) => void;
  onRemove: (id: string) => void;
}) {
  const t = useT();
  /* a message just queued is the last one: brought into view when the queue is long enough to scroll */
  const list = React.useRef<HTMLUListElement | null>(null);
  const count = items.length;
  React.useEffect(() => { const el = list.current; if (el) el.scrollTop = el.scrollHeight; }, [count]);
  if (!items.length) return null;
  const quiet = 'transition hover:bg-[var(--bg-hover)] hover:text-[var(--text)]';
  const icon = `flex h-6 w-6 shrink-0 items-center justify-center rounded-md ${quiet}`;
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
    {/* what these are, in a line over them (a dashed outline alone says little); a failed turn says why they wait */}
    {paused ? (
      <p role="status" className="flex items-start justify-end gap-1.5 text-right text-[11.5px] leading-[1.45] text-[var(--warn)]">
        <TriangleAlert size={12} aria-hidden className="mt-[2px] shrink-0" />
        <span className="min-w-0">{t('composer.queuePaused')}</span>
      </p>
    ) : (
      <p aria-hidden className="text-right text-[11.5px] leading-[1.45] text-[var(--text-muted)]">{t('composer.queued')}</p>
    )}
    {/* a long queue scrolls in its own box: the composer stays where it is */}
    <ul ref={list} aria-label={t('composer.queued')} className="flex max-h-[min(36vh,260px)] flex-col gap-1 overflow-y-auto overscroll-contain">
      {items.map((item) => (
        <li key={item.id} className="flex min-w-0 flex-col items-end gap-0.5">
          {/* a sent message's shape and measure (ProjectConversation), its outline dashed and its ground half there */}
          <div className="max-w-[86%] rounded-[var(--r-xl)] rounded-br-[var(--r-xs)] border border-dashed border-[var(--accent-line)] bg-[color-mix(in_srgb,var(--chat-message-bg)_45%,transparent)] px-3.5 py-2">
            <p className="line-clamp-4 whitespace-pre-wrap break-words text-[13.5px] leading-[1.6] text-[var(--text-muted)]">
              {item.display ? <PromptWithPills display={item.display} {...(item.pictures ? { pictures: item.pictures } : {})} /> : item.text}
            </p>
            {item.broll && <p className="mt-1 break-words text-[11px] text-[var(--text-muted)]" title={item.broll.style?.notes}>
              B-roll · {item.broll.style?.name ?? 'Auto'}{item.broll.once ? ' · This message' : ''}
            </p>}
          </div>
          {/* pulled right by the buttons' own inset, so the last glyph ends where the bubble does */}
          <div className="-mr-1 flex h-6 items-center gap-0.5 text-[11.5px] text-[var(--text-faint)]">
            <button type="button" disabled={!canSendNow} onClick={() => onSendNow(item.id)}
              className={`flex h-6 items-center gap-1 rounded-md px-1.5 font-medium disabled:pointer-events-none disabled:opacity-50 ${quiet} ${paused ? 'text-[var(--text)]' : 'text-[var(--text-muted)]'}`}>
              <ArrowUp size={12} aria-hidden />{t('composer.queueSendNow')}
            </button>
            <Tooltip label={t('composer.queueEdit')}>
              <button type="button" onClick={() => onEdit(item.id)} aria-label={t('composer.queueEdit')} className={icon}>
                <Pencil size={12} />
              </button>
            </Tooltip>
            <Tooltip label={t('composer.queueRemove')}>
              <button type="button" onClick={() => onRemove(item.id)} aria-label={t('composer.queueRemove')} className={icon}>
                <X size={13} />
              </button>
            </Tooltip>
          </div>
        </li>
      ))}
    </ul>
    </div>
  );
}
