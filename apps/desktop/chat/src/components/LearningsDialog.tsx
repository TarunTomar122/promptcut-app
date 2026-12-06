/**
 * Learnings: the person's saved rules, which every agent is given in every project (apps/desktop/src/learnings-ipc.mjs).
 * Opened from the conversation's … menu. A row per rule in the order saved: its words, changed in place (Edit, or a
 * click on them), or deleted; and one more added at the foot. Up to 50, each up to 300 characters.
 */
import React from 'react';
import { createPortal } from 'react-dom';
import { Pencil, Trash2, X } from 'lucide-react';
import { keepFocus } from './Popover';
import { useT } from '@/i18n';
import { chatLayer } from '@/lib/chat-layer';
import { escTaken } from '@/lib/esc-stop';
import { LEARNINGS_MAX, LEARNING_CHARS, learningErrorKey, learnings, useLearnings } from '@/lib/learnings';
import { CardButton } from '@/components/ComposerCard';
import type { LearningRule } from '@/app-bridge';

const FIELD = 'block w-full resize-none rounded-md bg-[var(--bg-field)] px-2 py-1.5 text-[13.5px] leading-[1.5] text-[var(--text)] outline-none ring-1 ring-inset ring-[var(--border)] placeholder:text-[var(--text-faint)] focus:ring-[var(--accent)]';
const ICON = 'grid h-7 w-7 shrink-0 place-items-center rounded-[7px] text-[var(--text-faint)] outline-none transition hover:bg-[var(--bg-hover)] hover:text-[var(--text)] focus-visible:shadow-[inset_0_0_0_1px_var(--accent)]';

export function LearningsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useT();
  const state = useLearnings();
  const [adding, setAdding] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const [editing, setEditing] = React.useState<string | null>(null);
  const addRef = React.useRef<HTMLTextAreaElement>(null);
  React.useEffect(() => {
    if (!open) { setEditing(null); setError(null); return undefined; }
    const before = document.activeElement as HTMLElement | null;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      escTaken(event);
      onClose();
    };
    window.addEventListener('keydown', onKey);
    requestAnimationFrame(() => addRef.current?.focus({ preventScroll: true }));
    return () => { window.removeEventListener('keydown', onKey); before?.focus?.({ preventScroll: true }); };
  }, [open, onClose]);
  if (!open || !state) return null;
  const rules = state.rules;
  const full = rules.length >= LEARNINGS_MAX;
  /* the saved rules could not be read: shown as such, nothing to change until they can */
  const unreadable = state.error === 'unreadable';
  const add = async () => {
    if (!adding.trim()) return;
    const why = await learnings.add(adding);
    if (why) { setError(t(learningErrorKey(why))); return; }
    setAdding('');
    setError(null);
  };

  return createPortal(
    <div className="fixed inset-0 z-[10060] grid place-items-center bg-black/45 p-6" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-labelledby="learnings-title" data-learnings-dialog
        className="relative flex max-h-[min(640px,calc(100vh-48px))] w-[min(460px,calc(100vw-24px))] flex-col rounded-[14px] border border-[var(--border-strong)] bg-[var(--bg-raised)] p-5 shadow-[0_24px_64px_rgba(0,0,0,0.4)]">
        <div className="mb-1 flex items-center gap-2">
          <h2 id="learnings-title" className="min-w-0 flex-1 text-[15px] font-semibold text-[var(--text)]">{t('learnings.title')}</h2>
          {unreadable ? null : <span className="text-[12px] tabular-nums text-[var(--text-faint)]">{t('learnings.count').replace('{n}', String(rules.length)).replace('{max}', String(LEARNINGS_MAX))}</span>}
          <button type="button" onMouseDown={keepFocus} onClick={onClose} aria-label={t('learnings.done')} className={ICON}><X size={15} /></button>
        </div>
        <p className="text-[12.5px] leading-relaxed text-[var(--text-muted)]">{t('learnings.description')}</p>
        {/* the rules are read as an agent's session starts: an open chat keeps the ones it began with */}
        <p data-learnings-when className="mb-3 text-[12px] leading-relaxed text-[var(--text-faint)]">{t('learnings.appliesTo')}</p>
        {unreadable ? (
          <div role="alert" data-learnings-unreadable className="mb-3 rounded-[10px] border border-[var(--err)] px-3 py-2 text-[12.5px] leading-relaxed">
            <p className="text-[var(--err)]">{t('learnings.errors.unreadable')}</p>
            {/* the way out: the file moved aside (kept, never deleted), and an empty list from then on */}
            <div className="mt-2 flex justify-end">
              <CardButton weight="secondary" data-learnings-reset onClick={() => void learnings.reset()}>{t('learnings.startFresh')}</CardButton>
            </div>
          </div>
        ) : null}

        <div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1">
          {rules.length ? (
            <ul className="overflow-hidden rounded-[10px] border border-[var(--border)]">
              {rules.map((rule, i) => (
                <RuleRow key={rule.id} rule={rule} first={i === 0} editing={editing === rule.id}
                  onEdit={() => setEditing(rule.id)} onDone={() => setEditing(null)} />
              ))}
            </ul>
          ) : unreadable ? null : (
            <p data-learnings-empty className="rounded-[10px] border border-dashed border-[var(--border)] px-3 py-4 text-center text-[12.5px] text-[var(--text-faint)]">{t('learnings.empty')}</p>
          )}
        </div>

        <div className="mt-3">
          <label htmlFor="learnings-add" className="mb-1 block text-[12px] text-[var(--text-faint)]">{t('learnings.add')}</label>
          <div className="flex items-start gap-2">
            <textarea id="learnings-add" ref={addRef} rows={1} value={adding} maxLength={LEARNING_CHARS} disabled={full || unreadable}
              placeholder={t('learnings.addPlaceholder')} spellCheck={false}
              style={{ fieldSizing: 'content' } as React.CSSProperties}
              onChange={(e) => { setAdding(e.target.value.replace(/\n/g, ' ')); setError(null); }}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void add(); } }}
              className={`${FIELD} min-w-0 flex-1`} />
            <CardButton weight="primary" disabled={!adding.trim() || full || unreadable} onClick={() => void add()} className="mt-[3px]">{t('learnings.save')}</CardButton>
          </div>
          {!unreadable && (error || full) ? <p role="alert" className="mt-1 text-[12px] text-[var(--err)]">{error ?? t('learnings.errors.full')}</p> : null}
        </div>
      </div>
    </div>,
    chatLayer(),
  );
}

function RuleRow({ rule, first, editing, onEdit, onDone }: { rule: LearningRule; first: boolean; editing: boolean; onEdit: () => void; onDone: () => void }) {
  const t = useT();
  const [text, setText] = React.useState(rule.text);
  const [error, setError] = React.useState<string | null>(null);
  const field = React.useRef<HTMLTextAreaElement>(null);
  React.useEffect(() => {
    if (!editing) return;
    setText(rule.text);
    setError(null);
    requestAnimationFrame(() => { field.current?.focus(); field.current?.select(); });
  }, [editing, rule.text]);
  const save = async () => {
    if (text.trim() === rule.text) { onDone(); return; }
    const why = await learnings.edit(rule.id, text);
    if (why) { setError(t(learningErrorKey(why))); return; }
    onDone();
  };
  return (
    <li data-learning-rule={rule.id} className={`group/rule flex min-w-0 items-start gap-1 px-3 py-2 ${first ? '' : 'border-t border-[var(--border)]'}`}>
      {editing ? (
        <div className="min-w-0 flex-1">
          <textarea ref={field} rows={1} value={text} maxLength={LEARNING_CHARS} spellCheck={false} aria-label={t('learnings.edit')}
            style={{ fieldSizing: 'content' } as React.CSSProperties}
            onChange={(e) => { setText(e.target.value.replace(/\n/g, ' ')); setError(null); }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void save(); }
              if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); escTaken(e.nativeEvent); onDone(); }
            }}
            className={FIELD} />
          {error ? <p role="alert" className="mt-1 text-[12px] text-[var(--err)]">{error}</p> : null}
          <div className="mt-2 flex justify-end gap-2">
            <CardButton weight="quiet" onClick={onDone}>{t('learnings.cancel')}</CardButton>
            <CardButton weight="primary" disabled={!text.trim()} onClick={() => void save()}>{t('learnings.save')}</CardButton>
          </div>
        </div>
      ) : (
        <>
          <button type="button" onClick={onEdit} title={t('learnings.edit')}
            className="min-w-0 flex-1 cursor-text break-words py-[3px] text-left text-[13.5px] leading-[1.5] text-[var(--text)] outline-none">{rule.text}</button>
          <button type="button" onClick={onEdit} aria-label={t('learnings.edit')} title={t('learnings.edit')} className={`${ICON} opacity-0 focus-visible:opacity-100 group-hover/rule:opacity-100`}><Pencil size={13} /></button>
          <button type="button" onClick={() => void learnings.remove(rule.id)} aria-label={t('learnings.delete')} title={t('learnings.delete')} className={`${ICON} opacity-0 hover:!text-[var(--err)] focus-visible:opacity-100 group-hover/rule:opacity-100`}><Trash2 size={13} /></button>
        </>
      )}
    </li>
  );
}
