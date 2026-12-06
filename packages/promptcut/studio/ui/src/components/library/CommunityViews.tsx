import * as React from 'react';
import { ChevronDown, ChevronRight, type LucideIcon } from 'lucide-react';
import { useT } from '@/i18n';
import type { Plugin } from '@/lib/plugins';
import { AppIcon } from '../AppIcon';
import { WorkbenchMark } from '../WorkbenchMark';


/** A small word beside a title: Beta, Coming soon. */
export const Badge = ({ children }: { children: React.ReactNode }) => (
  <span className="shrink-0 rounded bg-[var(--bg-hover)] px-1.5 py-0.5 text-[10.5px] font-medium leading-none text-[var(--text-muted)]">{children}</span>
);

/** What opens a page on a click and on Enter, its own controls left to themselves. */
export const opener = (onOpen?: () => void) => (onOpen ? {
  role: 'button' as const, tabIndex: 0, onClick: onOpen,
  onKeyDown: (e: React.KeyboardEvent) => { if (e.key === 'Enter' && e.target === e.currentTarget) onOpen(); },
} : {});
/** A control inside a card: a press there is its own. */
export function AddButton({ label, text, onClick, busy = false, disabled = false }: { label: string; text?: string; onClick: () => void; busy?: boolean; disabled?: boolean }) {
  const t = useT();
  return (
    <button type="button" aria-label={label} title={label} disabled={disabled || busy} onClick={onClick} data-get-button=""
      className="inline-flex h-7 min-w-[64px] items-center justify-center rounded-full bg-[var(--bg-pressed)] px-3.5 text-[13px] font-semibold text-[var(--accent)] transition hover:brightness-125 active:scale-[0.97] disabled:opacity-50">
      {busy ? <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-t-transparent" /> : text ?? t('assetDrawer.get')}
    </button>
  );
}

/** In already, as a list's row says it: the word, quiet (Added, On). */
export interface BenchTileItem {
  plugin: Plugin; title: string; summary: string; badges?: React.ReactNode;
  /** its key in the top right's menu (⌥1…), when it is there */
  keyHint?: string | undefined;
  control: React.ReactNode; onOpen: () => void;
}

/**
 * The person's workbenches as tiles, in their order: dragged to another place (or moved with ⌥ and an arrow), the
 * order is kept (`onOrder`), and the top right's menu and its keys follow it. One turned off is shown faint.
 */
export function BenchGrid({ items, onOrder }: { items: readonly BenchTileItem[]; onOrder: (ids: string[]) => void }) {
  const t = useT();
  const ids = items.map((it) => it.plugin.id);
  const [dragging, setDragging] = React.useState<string | null>(null);
  const [preview, setPreview] = React.useState<string[] | null>(null);
  const shown = preview ?? ids;
  const byId = new Map(items.map((it) => [it.plugin.id, it]));
  const move = (from: string, to: number) => {
    const next = shown.filter((id) => id !== from);
    next.splice(Math.max(0, Math.min(next.length, to)), 0, from);
    return next;
  };
  const done = () => {
    if (preview && preview.join('\n') !== ids.join('\n')) onOrder(preview);
    setDragging(null);
    setPreview(null);
  };
  return (
    <div className={GROUP} data-bench-grid="">
      {shown.map((id, i) => {
        const it = byId.get(id);
        if (!it) return null;
        const on = it.plugin.on;
        return (
          <div key={id} {...opener(it.onOpen)} draggable data-bench-tile={id} aria-roledescription={t('assetDrawer.benchSortable')}
            onDragStart={(e) => { setDragging(id); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', id); }}
            onDragOver={(e) => {
              if (!dragging) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
              if (dragging !== id) setPreview(move(dragging, shown.indexOf(id)));
            }}
            onDrop={(e) => { e.preventDefault(); done(); }}
            onDragEnd={done}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && e.target === e.currentTarget) { it.onOpen(); return; }
              if (!e.altKey || e.target !== e.currentTarget) return;
              const step = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : 0;
              if (!step) return;
              e.preventDefault();
              const at = shown.indexOf(id);
              if (at + step < 0 || at + step >= shown.length) return;
              onOrder(move(id, at + step));
              requestAnimationFrame(() => (document.querySelector(`[data-bench-tile="${CSS.escape(id)}"]`) as HTMLElement | null)?.focus());
            }}
            className={`${GROUP_ROW} ${dragging === id ? 'bg-[var(--bg-hover)] opacity-70' : ''}`}>
            <span className={`shrink-0 ${on ? '' : 'opacity-45 grayscale-[.6]'}`}><WorkbenchMark plugin={it.plugin} size={36} /></span>
            <RowText first={i === 0} title={it.title} badges={it.badges} summary={it.summary} dim={!on}
              end={it.keyHint && on ? <kbd className="shrink-0 rounded-[5px] bg-[var(--bg-pressed)] px-1.5 py-0.5 font-sans text-[11px] tabular-nums text-[var(--text-muted)]">{it.keyHint}</kbd> : null}
              control={it.control} />
          </div>
        );
      })}
    </div>
  );
}

/** A group of rows, as Settings has them: rounded, on the field's grey, rows apart by hairlines. */
export const GROUP = 'overflow-hidden rounded-[14px] border border-[var(--border)] bg-[var(--bg-field)]';
const GROUP_ROW = 'group flex min-h-[64px] min-w-0 cursor-pointer items-center gap-3.5 pl-4 outline-none transition-colors hover:bg-[var(--bg-hover)] focus-visible:shadow-[inset_0_0_0_1.5px_var(--accent)]';

/** A row's words and its control: its hairline over it (not the first's), from where the words start, as Settings draws it. */
function RowText({ first, title, badges, summary, dim, end, control }: {
  first: boolean; title: string; badges?: React.ReactNode; summary?: string; dim?: boolean; end?: React.ReactNode; control?: React.ReactNode;
}) {
  return (
    <div data-row-text="" className={`flex min-w-0 flex-1 items-center gap-3 self-stretch py-3 pr-4 ${first ? '' : 'border-t border-[var(--border)]'}`}>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <span className={`truncate text-[14px] font-semibold tracking-[-0.01em] ${dim ? 'text-[var(--text-muted)]' : 'text-[var(--text)]'}`}>{title}</span>
          {badges}
        </div>
        {summary ? <p className="mt-0.5 truncate text-[12.5px] text-[var(--text-muted)]">{summary}</p> : null}
      </div>
      {end}
      {control ? <span className="flex shrink-0 items-center" onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>{control}</span> : null}
    </div>
  );
}

/** One row of a group: its icon, its name, a line about it, its control; a click opens its page. */
export interface GroupItem { key: string; icon: React.ReactNode; title: string; badges?: React.ReactNode; summary?: string; control?: React.ReactNode; onOpen?: () => void; dim?: boolean }

/** Rows in a group, as Settings lists things (Mine's skills, what can be updated). */
export function GroupList({ items }: { items: readonly GroupItem[] }) {
  return (
    <div className={GROUP} data-group-list="">
      {items.map((it, i) => (
        <div key={it.key} {...opener(it.onOpen)} data-store-card={it.title} className={GROUP_ROW}>
          <span className={`shrink-0 ${it.dim ? 'opacity-45 grayscale-[.6]' : ''}`}>{it.icon}</span>
          <RowText first={i === 0} title={it.title} badges={it.badges} summary={it.summary} dim={it.dim} control={it.control} />
        </div>
      ))}
    </div>
  );
}

/**
 * What an agent brings of its own (its skills, its connectors), folded into one line until opened: its name, how many
 * there are and how many are let in.
 */
export function FoldedGroup({ icon: Icon, title, count, footnote, children }: {
  icon: LucideIcon; title: React.ReactNode; count: string; footnote?: string; children: React.ReactNode;
}) {
  const [open, setOpen] = React.useState(false);
  return (
    <section className={`mt-3 ${GROUP}`} data-folded-group="">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-3 px-4 py-3 text-left outline-none transition hover:bg-[var(--bg-hover)] focus-visible:shadow-[inset_0_0_0_1.5px_var(--accent)]">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[9px] bg-[var(--bg-pressed)] text-[var(--text-muted)]"><Icon size={17} aria-hidden /></span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14.5px] text-[var(--text)]">{title}</span>
          <span className="block truncate text-[12.5px] text-[var(--text-faint)]">{count}</span>
        </span>
        {open ? <ChevronDown size={16} className="shrink-0 text-[var(--text-faint)]" /> : <ChevronRight size={16} className="shrink-0 text-[var(--text-faint)]" />}
      </button>
      {open ? (
        <div className="border-t border-[var(--border)] px-4 pb-3 pt-1">
          {children}
          {footnote ? <p className="mt-2 text-[12.5px] leading-relaxed text-[var(--text-faint)]">{footnote}</p> : null}
        </div>
      ) : null}
    </section>
  );
}

/** How the library's things of a kind are laid out: moving pictures, a sheet of stickers, words, or a list to hear. */
export function GradientCover({ Icon }: { hue?: number; Icon: LucideIcon }) {
  return (
    <div aria-hidden className="absolute inset-0 flex items-center justify-center bg-[var(--bg-field)]">
      <AppIcon kind="skill" mark={Icon} size={56} />
    </div>
  );
}

/**
 * A part of a page, as a store page's (library/Store StoreSection): its name, a word under it, and what it holds; `all`:
 * the place showing all of it, a See all at its right.
 */
export function Shelf({ title, note, all, children }: { title: string; note?: string | undefined; all?: () => void; children: React.ReactNode }) {
  const t = useT();
  return (
    <section className="mb-12" data-community-shelf={title}>
      <header className="mb-4 flex items-end gap-4">
        <div className="min-w-0 flex-1">
          <h3 className="text-[17px] font-semibold tracking-[-0.015em] text-[var(--text)]">{title}</h3>
          {note ? <p className="mt-1 text-[13px] leading-[18px] text-[var(--text-faint)]">{note}</p> : null}
        </div>
        {all ? (
          <button type="button" onClick={all} className="group flex shrink-0 items-center gap-0.5 pb-0.5 text-[13px] font-medium text-[var(--text-muted)] transition hover:text-[var(--text)]">
            {t('assetDrawer.seeAll')}<ChevronRight size={14} className="transition group-hover:translate-x-0.5" aria-hidden />
          </button>
        ) : null}
      </header>
      {children}
    </section>
  );
}
