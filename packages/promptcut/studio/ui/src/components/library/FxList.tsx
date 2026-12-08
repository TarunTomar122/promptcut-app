/**
 * The Transitions and Effects tabs: folders by what they do, each folding open to tiles of the person's own frame
 * with the thing on it. An effect plays over their frame (its page, live, while the tile is in view); a transition
 * shows their shot going into the next one (the same frame through a look) when pointed at. With no project open (or
 * its frame not made yet) a tile shows the library's own poster and plays its preview when pointed at.
 * A click picks it, its "+" (or a double click) puts it in, a tile drags onto the timeline.
 */
import React from 'react';
import {
  Blend, Brush, ChevronRight, Cloud, CloudRain, Eye, Film, Frame, MoveRight, PartyPopper, Shapes, Sparkles, Sun, Tv, Video,
  Columns2, Zap, type LucideIcon,
} from 'lucide-react';
import { useT } from '@/i18n';
import { nameOf, pageUrl, posterUrl, previewUrl, type HereState, type LibraryItem } from '@/lib/library';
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

/** The person's frame (`a`), and the same frame through a look (`b`): the shot a transition goes into. */
export interface FxFrames { a: string; b: string }

/** A fade transition's length when put on (plugins/film lib/transitions TRANSITION_MS): the library gives it none. */
const FADE_MS = 500;
const lengthOf = (ms: number | undefined) => (ms ? `${(ms / 1000).toFixed(ms < 1000 ? 2 : 1)}s` : '');

export function FxList({ cat, items, lang, picked, searching, here, hover, previewing, addTip, drag, frames, onPick, onAdd }: {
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
  frames: FxFrames | null;
  onPick: (item: LibraryItem) => void;
  onAdd?: ((item: LibraryItem) => void) | undefined;
}) {
  const t = useT();
  const sections = SECTIONS[cat];
  const known = new Set(sections.map((s) => s.id));
  const folders = sections.map((s) => ({ ...s, items: items.filter((it) => (known.has(it.section ?? '') ? it.section : 'variety') === s.id) }))
    .filter((f) => f.items.length);
  /* the first folder starts open, so the tab opens on pictures */
  const [open, setOpen] = React.useState<ReadonlySet<string>>(() => new Set(folders[0] ? [folders[0].id] : []));
  const toggle = (id: string) => setOpen((was) => { const next = new Set(was); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  return (
    <div className="flex flex-col pb-2" data-fx-list={cat}>
      <style>{FX_CSS}</style>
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
              <div className="mb-2 mt-0.5 grid grid-cols-[repeat(auto-fill,minmax(118px,1fr))] gap-1.5 px-0.5">
                {f.items.map((it) => (
                  <FxTile key={it.id} cat={cat} item={it} name={nameOf(it.name, lang)} on={picked === it.id} here={here(it)} hover={hover(it)}
                    previewing={previewing === it.id} addTip={addTip(it)} drag={drag(it)} frames={frames} onPick={() => onPick(it)}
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

/** True while the element is in (or near) the drawer's view: a tile's live page runs only then. */
function useInView<T extends Element>(ref: React.RefObject<T | null>): boolean {
  const [seen, setSeen] = React.useState(false);
  React.useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const io = new IntersectionObserver(([e]) => setSeen(Boolean(e?.isIntersecting)), { rootMargin: '120px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [ref]);
  return seen;
}

/* a motion's keyframes sized to the tile: a page's 100vw is the tile's width here */
const tileBody = (body: string) => body.replace(/(-?\d+(?:\.\d+)?)v[wh]\b/g, '$1%');

function FxTile({ cat, item, name, on, here, hover, previewing, addTip, drag, frames, onPick, onAdd }: {
  cat: 'transition' | 'effect'; item: LibraryItem; name: string; on: boolean; here: HereState; hover: LibraryHover; previewing: boolean;
  addTip: string; drag: React.HTMLAttributes<HTMLDivElement>; frames: FxFrames | null; onPick: () => void; onAdd?: (() => void) | undefined;
}) {
  const tile = React.useRef<HTMLDivElement>(null);
  const near = useInView(tile);
  const [pointed, setPointed] = React.useState(false);
  const page = item.kind === 'page' && item.src ? pageUrl(item) : null;
  const ms = item.durationMs || (item.kind === 'fade' ? FADE_MS : 0);
  const uid = React.useId().replace(/[^a-z0-9]/gi, '');
  /* an effect runs over the frame while in view; a transition plays when pointed at */
  const live = frames && (cat === 'effect' ? near : pointed);
  const motion = cat === 'transition' && item.kind === 'motion' ? item.motion : undefined;
  /* a transition pointed at: their shot for a beat, then into the next one, over and over (each round mounted afresh) */
  const play = Math.max(0.5, ms / 1000);
  const [round, setRound] = React.useState(0);
  React.useEffect(() => {
    if (!live || cat !== 'transition') { setRound(0); return undefined; }
    let timer = 0, r = 1;
    const next = () => {
      setRound(r);
      timer = window.setTimeout(() => { r = r === 1 ? 2 : 1; next(); }, r === 1 ? 600 : play * 1000 + 1000);
    };
    next();
    return () => window.clearTimeout(timer);
  }, [live, cat, play]);
  const kf = motion ? [motion.in && `@keyframes i${uid} { ${tileBody(motion.in.body)} }`, motion.out && `@keyframes o${uid} { ${tileBody(motion.out.body)} }`].filter(Boolean).join('\n') : '';
  return (
    <div ref={tile} {...drag} {...hover} draggable data-library-card={item.id} data-fx-tile="" aria-label={name} aria-busy={here === 'fetching'} title={name}
      onPointerEnter={(e) => { setPointed(true); hover.onPointerEnter?.(e); }}
      onPointerLeave={(e) => { setPointed(false); hover.onPointerLeave?.(e); }}
      className={`fx-tile group relative aspect-video cursor-default select-none overflow-hidden rounded-lg bg-black ${on ? 'ring-2 ring-[var(--accent)]' : 'ring-1 ring-[var(--border)] hover:ring-[var(--border-strong)]'}`}
      onClick={(e) => { if (e.detail < 2) onPick(); }}
      onDoubleClick={onAdd ? (e) => { e.preventDefault(); e.stopPropagation(); onAdd(); } : undefined}>
      {frames ? (
        cat === 'effect' ? (
          <>
            <img src={frames.a} alt="" draggable={false} decoding="async" className="absolute inset-0 h-full w-full object-cover" />
            {live && page ? <iframe src={page} title="" tabIndex={-1} aria-hidden sandbox="allow-scripts" loading="lazy" className="fx-page" /> : null}
          </>
        ) : live ? (
          /* round 1: their shot; round 2: the transition into the next one */
          <div key={round} className="absolute inset-0" style={{ ['--fx-ms' as string]: `${Math.round(play * 1000)}ms` }}>
            {kf ? <style>{kf}</style> : null}
            <img src={frames.a} alt="" draggable={false} className="absolute inset-0 h-full w-full object-cover"
              style={round === 2 && motion?.out ? { animation: `o${uid} ${motion.out.secs}s ${motion.out.ease} both` } : undefined} />
            {round === 2 ? (
              <>
                <img src={frames.b} alt="" draggable={false}
                  className={`absolute inset-0 h-full w-full object-cover ${motion?.in ? '' : item.kind === 'page' ? 'fx-late' : item.fade === 'dissolve' || !item.fade ? 'fx-fade' : 'fx-late'}`}
                  style={motion?.in ? { animation: `i${uid} ${motion.in.secs}s ${motion.in.ease} both` } : undefined} />
                {item.kind === 'fade' && item.fade && item.fade !== 'dissolve' ? <div className={`fx-dip ${item.fade === 'dip-white' ? 'bg-white' : 'bg-black'}`} /> : null}
                {page ? <iframe src={page} title="" tabIndex={-1} aria-hidden sandbox="allow-scripts" className="fx-page" /> : null}
              </>
            ) : null}
          </div>
        ) : (
          /* at rest: the two shots side by side, the seam between them */
          <>
            <img src={frames.a} alt="" draggable={false} decoding="async" className="absolute inset-0 h-full w-full object-cover" />
            <img src={frames.b} alt="" draggable={false} decoding="async" className="fx-half absolute inset-0 h-full w-full object-cover" />
            <svg aria-hidden viewBox="0 0 100 100" preserveAspectRatio="none" className="pointer-events-none absolute inset-0 h-full w-full">
              <line x1="58" y1="0" x2="42" y2="100" stroke="white" strokeOpacity="0.9" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
            </svg>
          </>
        )
      ) : (
        <>
          <img src={posterUrl(item)} alt="" draggable={false} decoding="async" loading="lazy" className="absolute inset-0 h-full w-full object-cover" />
          {previewing ? <video src={previewUrl(item)} autoPlay muted loop playsInline className="absolute inset-0 h-full w-full object-cover" /> : null}
        </>
      )}
      <span className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/75 to-transparent px-1.5 pb-1 pt-4">
        <span className={`block truncate text-[11.5px] font-semibold leading-tight text-white ${on ? 'text-[var(--accent)]' : ''}`}>{name}</span>
      </span>
      {ms ? <span className="pointer-events-none absolute right-1 top-1 rounded bg-black/55 px-1 text-[10px] tabular-nums leading-4 text-white/85 group-hover:hidden">{lengthOf(ms)}</span> : null}
      {onAdd ? <HereButton here={here} addTip={addTip} onAdd={onAdd} onRetry={onPick} className={`${ROUND} absolute right-1 top-1 h-6 w-6 bg-black/60 text-white backdrop-blur`} show={on ? 'grid' : 'hidden group-hover:grid'} /> : null}
    </div>
  );
}

const FX_CSS = `
.fx-tile .fx-page { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; pointer-events: none; background: transparent; color-scheme: light; }
.fx-tile .fx-half { clip-path: polygon(58% 0, 100% 0, 100% 100%, 42% 100%); }
.fx-tile .fx-fade { animation: fx-fade var(--fx-ms) ease-in-out both; }
@keyframes fx-fade { from { opacity: 0 } }
.fx-tile .fx-late { animation: fx-late var(--fx-ms) linear both; }
@keyframes fx-late { 0%, 49% { opacity: 0 } 51%, 100% { opacity: 1 } }
.fx-tile .fx-dip { position: absolute; inset: 0; animation: fx-dip var(--fx-ms) ease-in-out both; }
@keyframes fx-dip { 0% { opacity: 0 } 50% { opacity: 1 } 100% { opacity: 0 } }
@media (prefers-reduced-motion: reduce) { .fx-tile * { animation: none !important; } }
`;
