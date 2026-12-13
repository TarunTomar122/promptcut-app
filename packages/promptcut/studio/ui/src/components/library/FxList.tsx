/**
 * The Transitions and Effects tabs: folders by what they do, one open at a time.
 *
 * Effects open to tiles of the frame the person is on (the film drawn at the playhead), with motion on hover or
 * keyboard focus. Transitions are a list, one line a transition, its name and length, and a small mark
 * that does the transition (one shot going into the next) when the line is pointed at.
 * With no project open (or its frame not drawn yet) an effect tile shows the library's own poster and plays its preview
 * when pointed at. A click picks a thing, its "+" (or a double click) puts it in, it drags onto the timeline.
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

/** A fade transition's length when put on (plugins/film lib/transitions TRANSITION_MS): the library gives it none. */
const FADE_MS = 500;
const lengthOf = (ms: number | undefined) => (ms ? `${(ms / 1000).toFixed(ms < 1000 ? 2 : 1)}s` : '');

export function FxList({ cat, items, lang, picked, searching, here, hover, previewing, addTip, drag, frame, onPick, onAdd }: {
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
  /** the frame the person is on (a picture's address), for the effects' tiles; null: the library's own pictures */
  frame: string | null;
  onPick: (item: LibraryItem) => void;
  onAdd?: ((item: LibraryItem) => void) | undefined;
}) {
  const t = useT();
  const sections = SECTIONS[cat];
  const known = new Set(sections.map((s) => s.id));
  const folders = sections.map((s) => ({ ...s, items: items.filter((it) => (known.has(it.section ?? '') ? it.section : 'variety') === s.id) }))
    .filter((f) => f.items.length);
  /* one folder open at a time; the first to start with, so the tab opens on its things */
  const [open, setOpen] = React.useState<string | null>(() => folders[0]?.id ?? null);
  return (
    <div className="flex flex-col pb-2" data-fx-list={cat}>
      <style>{FX_CSS}</style>
      {folders.map((f) => {
        const shown = searching || open === f.id;
        const Icon = f.icon;
        return (
          <div key={f.id} data-fx-folder={f.id}>
            <button type="button" aria-expanded={shown} onClick={() => setOpen((was) => (was === f.id ? null : f.id))}
              className="flex h-8 w-full select-none items-center gap-2 rounded-md px-1.5 text-left text-[12.5px] font-semibold text-[var(--text)] hover:bg-[var(--bg-field)]">
              <ChevronRight size={13} aria-hidden className={`shrink-0 text-[var(--text-muted)] transition-transform ${shown ? 'rotate-90' : ''}`} />
              <Icon size={14} aria-hidden className="shrink-0 text-[var(--text-muted)]" />
              <span className="min-w-0 flex-1 truncate">{t(`assetDrawer.fx_${cat}_${f.id}`)}</span>
              <span className="shrink-0 text-[12px] font-normal tabular-nums text-[var(--text-faint)]">{f.items.length}</span>
            </button>
            {shown ? (
              cat === 'effect' ? (
                <div className="mb-2 mt-0.5 grid grid-cols-[repeat(auto-fill,minmax(118px,1fr))] gap-1.5 px-0.5">
                  {f.items.map((it) => (
                    <FxTile key={it.id} item={it} name={nameOf(it.name, lang)} on={picked === it.id} here={here(it)} hover={hover(it)}
                      previewing={previewing === it.id} addTip={addTip(it)} drag={drag(it)} frame={frame} onPick={() => onPick(it)}
                      onAdd={onAdd ? () => onAdd(it) : undefined} />
                  ))}
                </div>
              ) : (
                <div className="mb-1 flex flex-col">
                  {f.items.map((it) => (
                    <FxRow key={it.id} item={it} name={nameOf(it.name, lang)} on={picked === it.id} here={here(it)}
                      addTip={addTip(it)} drag={drag(it)} onPick={() => onPick(it)} onAdd={onAdd ? () => onAdd(it) : undefined} />
                  ))}
                </div>
              )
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

function FxTile({ item, name, on, here, hover, previewing, addTip, drag, frame, onPick, onAdd }: {
  item: LibraryItem; name: string; on: boolean; here: HereState; hover: LibraryHover; previewing: boolean;
  addTip: string; drag: React.HTMLAttributes<HTMLDivElement>; frame: string | null; onPick: () => void; onAdd?: (() => void) | undefined;
}) {
  const tile = React.useRef<HTMLDivElement>(null);
  const near = useInView(tile);
  const [focused, setFocused] = React.useState(false);
  const live = (previewing || focused) && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const page = item.kind === 'page' && item.src ? pageUrl(item) + (live ? '' : '?tile=still') : null;
  /* the film's own shape (a tall one too), whole in the tile, the effect over that shape and not the tile's */
  const [ratio, setRatio] = React.useState<number | null>(null);
  const fitted: React.CSSProperties = ratio
    ? { aspectRatio: String(ratio), ...(ratio < 16 / 9 ? { height: '100%' } : { width: '100%' }) }
    : { width: '100%', height: '100%' };
  return (
    <div ref={tile} {...drag} {...hover} onFocus={e => setFocused(e.target.matches(':focus-visible'))}
      onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false); }}
      draggable data-library-card={item.id} data-fx-tile="" aria-label={name} tabIndex={0} role="button" onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onPick(); } }} aria-busy={here === 'fetching'} title={name}
      className={`fx-tile group relative aspect-video outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] cursor-default select-none overflow-hidden rounded-lg bg-black ${on ? 'ring-2 ring-[var(--accent)]' : 'ring-1 ring-[var(--border)] hover:ring-[var(--border-strong)]'}`}
      onClick={(e) => { if (e.detail < 2) onPick(); }}
      onDoubleClick={onAdd ? (e) => { e.preventDefault(); e.stopPropagation(); onAdd(); } : undefined}>
      {frame ? (
        <span className="absolute inset-0 grid place-items-center">
          <span className="relative block max-h-full max-w-full overflow-hidden" style={fitted}>
            <img src={frame} alt="" draggable={false} decoding="async" className="absolute inset-0 h-full w-full object-cover"
              onLoad={(e) => { const i = e.currentTarget; if (i.naturalWidth && i.naturalHeight) setRatio(i.naturalWidth / i.naturalHeight); }} />
            {near && page ? <iframe src={page} title="" tabIndex={-1} aria-hidden sandbox="allow-scripts" loading="lazy" className="fx-page" /> : null}
          </span>
        </span>
      ) : (
        <>
          <img src={posterUrl(item)} alt="" draggable={false} decoding="async" loading="lazy" className="absolute inset-0 h-full w-full object-cover" />
          {live ? <video src={previewUrl(item)} autoPlay muted loop playsInline className="absolute inset-0 h-full w-full object-cover" /> : null}
        </>
      )}
      <span className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/75 to-transparent px-1.5 pb-1 pt-4">
        <span className={`block truncate text-[11.5px] font-semibold leading-tight text-white ${on ? 'text-[var(--accent)]' : ''}`}>{name}</span>
      </span>
      {onAdd ? <HereButton here={here} addTip={addTip} onAdd={onAdd} onRetry={onPick} className={`${ROUND} absolute right-1 top-1 h-6 w-6 bg-black/60 text-white backdrop-blur`} show={on ? 'grid' : 'hidden group-hover:grid group-focus-within:grid'} /> : null}
    </div>
  );
}

function FxRow({ item, name, on, here, addTip, drag, onPick, onAdd }: {
  item: LibraryItem; name: string; on: boolean; here: HereState; addTip: string;
  drag: React.HTMLAttributes<HTMLDivElement>; onPick: () => void; onAdd?: (() => void) | undefined;
}) {
  const [pointed, setPointed] = React.useState(false);
  return (
    <div {...drag} draggable data-library-card={item.id} data-fx-row="" aria-label={name} aria-busy={here === 'fetching'} tabIndex={0} role="button" onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onPick(); } }}
      onPointerEnter={() => setPointed(true)} onPointerLeave={() => setPointed(false)}
      onFocus={() => setPointed(true)} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setPointed(false); }}
      className={`group relative flex h-8 outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] cursor-default select-none items-center gap-2.5 rounded-md pl-[26px] pr-1 ${on ? 'bg-[var(--bg-field)]' : 'hover:bg-[var(--bg-field)]'}`}
      onClick={(e) => { if (e.detail < 2) onPick(); }}
      onDoubleClick={onAdd ? (e) => { e.preventDefault(); e.stopPropagation(); onAdd(); } : undefined}>
      <TransitionMark item={item} playing={pointed} />
      <span className={`min-w-0 flex-1 truncate text-[12.5px] ${on ? 'font-medium text-[var(--accent)]' : 'text-[var(--text)]'}`}>{name}</span>
      <span className="shrink-0 text-[12px] tabular-nums text-[var(--text-faint)] group-hover:hidden group-focus-within:hidden">{lengthOf(item.durationMs || (item.kind === 'fade' ? FADE_MS : 0))}</span>
      {onAdd ? <HereButton here={here} addTip={addTip} onAdd={onAdd} onRetry={onPick} className={`${ROUND} h-6 w-6 bg-[var(--bg-pressed)] text-[var(--text)]`} show={on ? 'grid' : 'hidden group-hover:grid group-focus-within:grid'} /> : null}
    </div>
  );
}

/* a motion's keyframes sized to the mark: a page's 100vw is the mark's width here */
const markBody = (body: string) => body.replace(/(-?\d+(?:\.\d+)?)v[wh]\b/g, '$1%');

/**
 * A transition's mark: two shots, the first (light) going into the next (the accent), over and over while `playing`:
 * a motion moves them as it moves the clips, a fade fades or dips, a page plays over them, small. At rest, the cut
 * between them.
 */
function TransitionMark({ item, playing }: { item: LibraryItem; playing: boolean }) {
  const uid = React.useId().replace(/[^a-z0-9]/gi, '');
  const ms = item.durationMs || (item.kind === 'fade' ? FADE_MS : 0);
  const play = Math.max(0.45, ms / 1000);
  const motion = item.kind === 'motion' ? item.motion : undefined;
  const page = item.kind === 'page' && item.src ? pageUrl(item) : null;
  /* round 2: the transition into the next shot; round 1: the first shot for a beat; each round mounted afresh */
  const [round, setRound] = React.useState(0);
  React.useEffect(() => {
    if (!playing) { setRound(0); return undefined; }
    let timer = 0, r = 2;
    const next = () => {
      setRound(r);
      timer = window.setTimeout(() => { r = r === 1 ? 2 : 1; next(); }, r === 1 ? 450 : play * 1000 + 700);
    };
    next();
    return () => window.clearTimeout(timer);
  }, [playing, play]);
  const kf = motion ? [motion.in && `@keyframes i${uid} { ${markBody(motion.in.body)} }`, motion.out && `@keyframes o${uid} { ${markBody(motion.out.body)} }`].filter(Boolean).join('\n') : '';
  return (
    <span aria-hidden className="fx-mark" style={{ ['--fx-ms' as string]: `${Math.round(play * 1000)}ms` }}>
      {round === 0 ? (
        <>
          <span className="fx-a" />
          <span className="fx-b fx-rest" />
        </>
      ) : (
        <span key={round} className="absolute inset-0">
          {kf ? <style>{kf}</style> : null}
          <span className="fx-a" style={round === 2 && motion?.out ? { animation: `o${uid} ${motion.out.secs}s ${motion.out.ease} both` } : undefined} />
          {round === 2 ? (
            <>
              <span className={`fx-b ${motion?.in ? '' : page || (item.fade && item.fade !== 'dissolve') ? 'fx-late' : 'fx-fade'}`}
                style={motion?.in ? { animation: `i${uid} ${motion.in.secs}s ${motion.in.ease} both` } : undefined} />
              {item.fade && item.fade !== 'dissolve' ? <span className={`fx-dip ${item.fade === 'dip-white' ? 'bg-white' : 'bg-black'}`} /> : null}
              {page ? <iframe src={page} title="" tabIndex={-1} sandbox="allow-scripts" className="fx-page" /> : null}
            </>
          ) : null}
        </span>
      )}
    </span>
  );
}

const FX_CSS = `
.fx-tile .fx-page, .fx-mark .fx-page { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; pointer-events: none; background: transparent; color-scheme: light; }
.fx-mark { position: relative; flex: none; width: 34px; height: 21px; border-radius: 4px; overflow: hidden; box-shadow: 0 0 0 1px var(--border-strong); background: var(--bg-pressed); }
.fx-mark .fx-a, .fx-mark .fx-b { position: absolute; inset: 0; }
.fx-mark .fx-a { background: radial-gradient(circle at 50% 42%, color-mix(in srgb, var(--text) 55%, transparent) 0 3px, transparent 3.5px),
  linear-gradient(160deg, color-mix(in srgb, var(--text) 30%, var(--bg-raised)), color-mix(in srgb, var(--text) 12%, var(--bg-raised))); }
.fx-mark .fx-b { background: radial-gradient(circle at 50% 42%, rgba(255, 255, 255, 0.75) 0 3px, transparent 3.5px),
  linear-gradient(160deg, var(--accent), color-mix(in srgb, var(--accent) 55%, #000)); }
.fx-mark .fx-rest { clip-path: polygon(60% 0, 100% 0, 100% 100%, 40% 100%); }
.fx-mark .fx-fade { animation: fx-fade var(--fx-ms) ease-in-out both; }
@keyframes fx-fade { from { opacity: 0 } }
.fx-mark .fx-late { animation: fx-late var(--fx-ms) linear both; }
@keyframes fx-late { 0%, 49% { opacity: 0 } 51%, 100% { opacity: 1 } }
.fx-mark .fx-dip { position: absolute; inset: 0; animation: fx-dip var(--fx-ms) ease-in-out both; }
@keyframes fx-dip { 0% { opacity: 0 } 50% { opacity: 1 } 100% { opacity: 0 } }
@media (prefers-reduced-motion: reduce) { .fx-mark *, .fx-tile * { animation: none !important; } }
`;
