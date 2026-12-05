/**
 * The Transitions and Effects tabs as an editor lists them (Premiere's Effects panel): folders by what they do, each
 * folding open to one line a thing, its name and length. No pictures on the list; a thing pointed at plays its preview
 * beside the line. A click picks it, its "+" (or a double click) puts it in, a line drags onto the timeline.
 */
import React from 'react';
import {
  Blend, Brush, ChevronRight, Cloud, CloudRain, Eye, Film, Frame, MoveRight, PartyPopper, Shapes, Sparkles, Sun, Tv, Video,
  Columns2, Zap, type LucideIcon,
} from 'lucide-react';
import { useT } from '@/i18n';
import { nameOf, previewUrl, type HereState, type LibraryItem } from '@/lib/library';
import type { useLanguage } from '@/i18n';
import { HereButton, ROUND, type LibraryHover } from './AudioList';

/** The folders, in the order an editor reaches for them, each with its mark; `variety` (More) always last. */
const SECTIONS: Record<'transition' | 'effect', readonly { id: string; icon: LucideIcon }[]> = {
  transition: [
    { id: 'dissolve', icon: Blend }, { id: 'push', icon: MoveRight }, { id: 'wipe', icon: Columns2 }, { id: 'camera', icon: Video },
    { id: 'light', icon: Sun }, { id: 'film', icon: Film }, { id: 'glitch', icon: Zap }, { id: 'reveal', icon: Eye },
    { id: 'shapes', icon: Shapes }, { id: 'ink', icon: Brush }, { id: 'variety', icon: Sparkles },
  ],
  effect: [
    { id: 'light', icon: Sun }, { id: 'dreamy', icon: Cloud }, { id: 'retro', icon: Tv }, { id: 'frames', icon: Frame },
    { id: 'weather', icon: CloudRain }, { id: 'party', icon: PartyPopper }, { id: 'dynamic', icon: Zap }, { id: 'variety', icon: Sparkles },
  ],
};

/** A fade transition's length when put on (plugins/film lib/transitions TRANSITION_MS): the library gives it none. */
const FADE_MS = 500;
const lengthOf = (ms: number | undefined) => (ms ? `${(ms / 1000).toFixed(ms < 1000 ? 2 : 1)}s` : '');

export function FxList({ cat, items, lang, picked, searching, here, hover, previewing, addTip, drag, onPick, onAdd }: {
  cat: 'transition' | 'effect';
  items: readonly LibraryItem[];
  lang: ReturnType<typeof useLanguage>;
  picked: string | null;
  /** a search on: every folder open, the empty ones left out */
  searching: boolean;
  here: (item: LibraryItem) => HereState;
  hover: (item: LibraryItem) => LibraryHover;
  previewing: string | null;
  addTip: (item: LibraryItem) => string;
  drag: (item: LibraryItem) => React.HTMLAttributes<HTMLDivElement>;
  onPick: (item: LibraryItem) => void;
  onAdd?: ((item: LibraryItem) => void) | undefined;
}) {
  const t = useT();
  const [open, setOpen] = React.useState<ReadonlySet<string>>(() => new Set());
  const sections = SECTIONS[cat];
  const known = new Set(sections.map((s) => s.id));
  const folders = sections.map((s) => ({ ...s, items: items.filter((it) => (known.has(it.section ?? '') ? it.section : 'variety') === s.id) }))
    .filter((f) => f.items.length);
  const toggle = (id: string) => setOpen((was) => { const next = new Set(was); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  return (
    <div className="flex flex-col pb-2" data-fx-list={cat}>
      {folders.map((f) => {
        const shown = searching || open.has(f.id);
        const Icon = f.icon;
        return (
          <div key={f.id} data-fx-folder={f.id}>
            <button type="button" aria-expanded={shown} onClick={() => toggle(f.id)}
              className="flex h-8 w-full select-none items-center gap-2 rounded-md px-1.5 text-left text-[12.5px] font-semibold text-[var(--text)] hover:bg-[var(--bg-field)]">
              <ChevronRight size={13} aria-hidden className={`shrink-0 text-[var(--text-muted)] transition-transform ${shown ? 'rotate-90' : ''}`} />
              <Icon size={14} aria-hidden className="shrink-0 text-[var(--text-muted)]" />
              <span className="min-w-0 flex-1 truncate">{t(`assetDrawer.fx_${cat}_${f.id}`)}</span>
              <span className="shrink-0 text-[12px] font-normal tabular-nums text-[var(--text-faint)]">{f.items.length}</span>
            </button>
            {shown ? (
              <div className="mb-1 flex flex-col">
                {f.items.map((it) => (
                  <FxRow key={it.id} item={it} name={nameOf(it.name, lang)} on={picked === it.id} here={here(it)} hover={hover(it)}
                    previewing={previewing === it.id} addTip={addTip(it)} drag={drag(it)} onPick={() => onPick(it)}
                    onAdd={onAdd ? () => onAdd(it) : undefined} />
                ))}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

function FxRow({ item, name, on, here, hover, previewing, addTip, drag, onPick, onAdd }: {
  item: LibraryItem; name: string; on: boolean; here: HereState; hover: LibraryHover; previewing: boolean; addTip: string;
  drag: React.HTMLAttributes<HTMLDivElement>; onPick: () => void; onAdd?: (() => void) | undefined;
}) {
  const row = React.useRef<HTMLDivElement>(null);
  /* where its preview shows: just right of the line, kept inside the window */
  const at = previewing && row.current ? row.current.getBoundingClientRect() : null;
  return (
    <div ref={row} {...drag} {...hover} draggable data-library-card={item.id} data-fx-row="" aria-label={name} aria-busy={here === 'fetching'}
      className={`group relative flex h-7 cursor-default select-none items-center gap-2 rounded-md pl-[30px] pr-1 ${on ? 'bg-[var(--bg-field)]' : 'hover:bg-[var(--bg-field)]'}`}
      onClick={(e) => { if (e.detail < 2) onPick(); }}
      onDoubleClick={onAdd ? (e) => { e.preventDefault(); e.stopPropagation(); onAdd(); } : undefined}>
      <span className={`min-w-0 flex-1 truncate text-[12.5px] ${on ? 'font-medium text-[var(--accent)]' : 'text-[var(--text)]'}`}>{name}</span>
      <span className="shrink-0 text-[12px] tabular-nums text-[var(--text-faint)] group-hover:hidden">{lengthOf(item.durationMs || (item.kind === 'fade' ? FADE_MS : 0))}</span>
      {onAdd ? <HereButton here={here} addTip={addTip} onAdd={onAdd} onRetry={onPick} className={`${ROUND} h-6 w-6 bg-[var(--bg-pressed)] text-[var(--text)]`} show={on ? 'grid' : 'hidden group-hover:grid'} /> : null}
      {at ? (
        <span aria-hidden data-fx-preview="" className="pointer-events-none fixed z-[600] overflow-hidden rounded-lg bg-black shadow-[0_12px_32px_rgba(0,0,0,.45)] ring-1 ring-white/10"
          style={{ left: at.right + 10, top: Math.max(8, Math.min(window.innerHeight - 8 - 124, at.top + at.height / 2 - 62)), width: 220, height: 124 }}>
          <video src={previewUrl(item)} autoPlay muted loop playsInline className="h-full w-full object-cover" />
        </span>
      ) : null}
    </div>
  );
}
