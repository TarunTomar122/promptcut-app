/**
 * A work's page in the Community, one layout for every kind, as Figma's resource pages are: what it is at the left
 * (its mark, its name, how many like and use it, whose it is, what to do with it) and it shown large at the right (a
 * film, its pictures, its things, its instructions); its tabs across under them; what the tab says beside its details
 * (whose, what it may do on this computer, its version, licence, how to share it, reporting it). Once its head is
 * scrolled away, a bar comes down at the top with its name and what to do, so the main button is never far.
 * Used by SkillPage (skills, others' plugins), PluginsPane (Promptcut's plugins, packs) and ExamplesGallery (films).
 */
import * as React from 'react';
import { ArrowLeft, ChevronDown, ChevronLeft, ChevronRight, Ellipsis, Play, ScrollText, type LucideIcon } from 'lucide-react';
import { useT } from '@/i18n';
import { ContextMenu, type ContextMenuEntry } from '../ContextMenu';
import styles from './WorkPage.module.css';

export { styles as workStyles };

/** A fact of its head: a mark and a few words (its kind, how many like it, how many use it, its length). */
export interface WorkFact { key: string; icon?: LucideIcon | undefined; text: React.ReactNode }

/**
 * The page. `head`: what is said at its left; `media`: it shown large at its right (none: the head alone, across);
 * `tabs`: its parts across (none: a rule); `children`: the part shown; `side`: its details; `bar`: what to do, kept in
 * the bar at the top once the head is scrolled away (none: the head's main button is the page's only way).
 */
export function WorkPage({ data, head, media, tabs, side, bar, onBack, children, scrollKey }: {
  data?: Record<string, string>;
  head: {
    mark?: React.ReactNode; title: React.ReactNode; badges?: React.ReactNode; facts: ReadonlyArray<WorkFact | null | false>;
    maker?: React.ReactNode; actions: React.ReactNode; status?: React.ReactNode; notice?: React.ReactNode;
    /** its name as plain words, for the bar */
    name: string;
  };
  media?: React.ReactNode; tabs?: React.ReactNode; side?: React.ReactNode; bar?: React.ReactNode;
  /** a way back, outside the desktop's Community page (whose bar has its own) */
  onBack?: (() => void) | undefined;
  /** another work shown in the same page starts at its top */
  scrollKey?: string;
  children: React.ReactNode;
}) {
  const t = useT();
  const scroller = React.useRef<HTMLDivElement>(null);
  const actions = React.useRef<HTMLDivElement>(null);
  const [barShown, setBarShown] = React.useState(false);
  React.useLayoutEffect(() => { scroller.current?.scrollTo({ top: 0 }); }, [scrollKey]);
  /* the bar comes down once the head's buttons have gone up out of sight, and goes once they are back */
  React.useEffect(() => {
    const root = scroller.current, watched = actions.current;
    if (!root || !watched || !bar) return undefined;
    const seen = new IntersectionObserver(([e]) => { if (e) setBarShown(!e.isIntersecting && e.boundingClientRect.top < (e.rootBounds?.top ?? 0) + 8); }, { root, threshold: 0 });
    seen.observe(watched);
    return () => seen.disconnect();
  }, [bar]);
  const facts = head.facts.filter((f): f is WorkFact => Boolean(f));
  return (
    <div ref={scroller} className={styles.scroll} {...data}>
      {bar ? (
        <div className={styles.bar} data-shown={barShown || undefined} aria-hidden={!barShown}>
          <div className={styles.barInner} data-work-bar="">
            {head.mark ? <span className={styles.barMark}>{head.mark}</span> : null}
            <span className={styles.barTitle}>{head.name}</span>
            <div className={styles.barActions}>{bar}</div>
          </div>
        </div>
      ) : null}
      <div className={styles.page}>
        {onBack ? <button type="button" className={styles.back} onClick={onBack}><ArrowLeft size={15} aria-hidden />{t('gallery.back')}</button> : null}
        <header className={styles.head} data-media={media ? '' : undefined} data-work-head="">
          <div className={styles.info}>
            {head.mark ? <span className={styles.mark}>{head.mark}</span> : null}
            <h1 className={styles.title}>{head.title}{head.badges}</h1>
            {facts.length ? (
              <div className={styles.facts} data-work-facts="">
                {facts.map((f) => { const Icon = f.icon; return <span key={f.key} data-work-fact={f.key}>{Icon ? <Icon size={15} strokeWidth={1.9} aria-hidden /> : null}{f.text}</span>; })}
              </div>
            ) : null}
            {head.maker ? <div className={styles.maker}>{head.maker}</div> : null}
            <div ref={actions} className={styles.actions} data-detail-actions="">{head.actions}</div>
            {head.status ? <p className={styles.status} data-work-status="">{head.status}</p> : null}
          </div>
          {media ? <div className={styles.media} data-work-media="">{media}</div> : null}
        </header>
        {head.notice ? <div className={styles.notice}>{head.notice}</div> : null}
        {tabs ? <div className={styles.tabs}>{tabs}</div> : <hr className={styles.rule} />}
        <div className={styles.body} data-side={side ? '' : undefined}>
          <div className={styles.main}>{children}</div>
          {side ? <aside className={styles.side} data-detail-aside="">{side}</aside> : null}
        </div>
      </div>
    </div>
  );
}

/** A main button: filled; `busy`, a turning ring before its words. */
export function WorkButton({ kind = 'primary', busy = false, children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { kind?: 'primary' | 'secondary' | 'danger'; busy?: boolean }) {
  return (
    <button type="button" {...props} disabled={props.disabled || busy} data-danger={kind === 'danger' || undefined}
      className={kind === 'primary' ? styles.primary : styles.secondary}>
      {busy ? <span aria-hidden className={styles.spin} /> : null}
      {children}
    </button>
  );
}

/** More to do with it, under ⋯ at the end of its buttons: its menu. */
export function WorkMore({ items, label }: { items: readonly ContextMenuEntry[]; label?: string }) {
  const t = useT();
  const [at, setAt] = React.useState<{ x: number; y: number; top: number } | null>(null);
  const button = React.useRef<HTMLButtonElement>(null);
  if (!items.length) return null;
  return (
    <>
      <button ref={button} type="button" className={styles.square} aria-label={label ?? t('work.more')} title={label ?? t('work.more')} aria-haspopup="menu" aria-expanded={Boolean(at)} data-work-more=""
        onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setAt(at ? null : { x: r.left, y: r.bottom + 6, top: r.top - 6 }); }}>
        <Ellipsis size={17} strokeWidth={2} aria-hidden />
      </button>
      {at ? <ContextMenu x={at.x} y={at.y} flipTo={at.top} trigger={button} items={items} onClose={() => setAt(null)} /> : null}
    </>
  );
}

export function SideBlock({ title, children, data }: { title?: string; children: React.ReactNode; data?: string }) {
  return (
    <section className={styles.block} data-side-block={data}>
      {title ? <h3>{title}</h3> : null}
      {children}
    </section>
  );
}

/** A details row: an icon (or a picture), its words, a quieter line under them; `more`, a list folded under it. */
export interface SideRow { key: string; icon: LucideIcon | React.ReactNode; text: React.ReactNode; note?: React.ReactNode; more?: React.ReactNode; /** its mark green (nothing to worry about) or amber (something to know first) */ tone?: 'ok' | 'warn' | undefined }

/** Rows of what it is, each an icon and its words, as Figma's details list "For Figma", "Restricted network access". */
export function SideRows({ rows }: { rows: ReadonlyArray<SideRow | null | false> }) {
  const shown = rows.filter((r): r is SideRow => Boolean(r));
  if (!shown.length) return null;
  return (
    <ul className={styles.rows}>
      {shown.map((r) => {
        const Icon = typeof r.icon === 'function' || (typeof r.icon === 'object' && r.icon !== null && 'render' in (r.icon as object)) ? r.icon as LucideIcon : null;
        return (
          <li key={r.key} data-fact={r.key} data-tone={r.tone}>
            <span>{Icon ? <Icon size={16} strokeWidth={1.8} aria-hidden /> : r.icon as React.ReactNode}</span>
            <div>{r.more ? <Folded text={r.text} more={r.more} /> : r.text}{r.note ? <small>{r.note}</small> : null}</div>
          </li>
        );
      })}
    </ul>
  );
}

function Folded({ text, more }: { text: React.ReactNode; more: React.ReactNode }) {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <button type="button" className={styles.more} aria-expanded={open} onClick={() => setOpen(!open)}>{text}<ChevronDown size={14} aria-hidden /></button>
      {open ? more : null}
    </>
  );
}

/** The hosts a plugin's page may reach, as the details' folded list shows them. */
export function HostList({ hosts }: { hosts: readonly string[] }) {
  return <ul className={styles.hosts}>{hosts.map((h) => <li key={h}>{h}</li>)}</ul>;
}

export interface MediaItem { key: string; kind: 'image' | 'video'; src: string; poster?: string | undefined; fit?: 'cover' | 'contain' }

/**
 * It shown large, as a store's page shows its pictures: one at a time on a stage, the way to the one before and after
 * at its sides while pointed at (and the arrow keys), the others under it as small pictures to pick. With none,
 * `fallback` stands on the stage.
 */
export function MediaGallery({ items, fallback, ratio = '16 / 10' }: { items: readonly MediaItem[]; fallback?: React.ReactNode; ratio?: string }) {
  const t = useT();
  const [at, setAt] = React.useState(0);
  React.useEffect(() => { setAt(0); }, [items.map((i) => i.key).join('|')]);
  const shown = items[Math.min(at, items.length - 1)];
  const step = (by: number) => setAt((n) => (n + by + items.length) % items.length);
  return (
    <div style={{ '--ratio': ratio } as React.CSSProperties} data-media-gallery="">
      <div className={styles.stage} tabIndex={items.length > 1 ? 0 : -1}
        onKeyDown={(e) => { if (items.length < 2) return; if (e.key === 'ArrowLeft') { e.preventDefault(); step(-1); } if (e.key === 'ArrowRight') { e.preventDefault(); step(1); } }}>
        {shown ? (shown.kind === 'video'
          ? <video key={shown.key} src={shown.src} poster={shown.poster} autoPlay muted loop playsInline data-fit={shown.fit} />
          : <img key={shown.key} src={shown.src} alt="" draggable={false} data-fit={shown.fit} />) : fallback}
        {items.length > 1 ? (
          <>
            <button type="button" className={styles.step} data-side="prev" aria-label={t('work.previous')} onClick={() => step(-1)}><ChevronLeft size={20} aria-hidden /></button>
            <button type="button" className={styles.step} data-side="next" aria-label={t('work.next')} onClick={() => step(1)}><ChevronRight size={20} aria-hidden /></button>
            <span className={styles.count}>{at + 1} / {items.length}</span>
          </>
        ) : null}
      </div>
      {items.length > 1 ? (
        <div className={styles.thumbs} role="tablist">
          {items.map((item, i) => (
            <button key={item.key} type="button" role="tab" className={styles.thumb} aria-current={i === at} aria-selected={i === at} onClick={() => setAt(i)}>
              {item.kind === 'video' ? (item.poster ? <img src={item.poster} alt="" /> : <video src={item.src} muted preload="metadata" />) : <img src={item.src} alt="" loading="lazy" />}
              {item.kind === 'video' ? <Play size={12} fill="currentColor" aria-hidden /> : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** A stage of its own size for what is not a gallery (a film's player, a pack's things): its frame alone. */
export function MediaStage({ children, ratio = '16 / 10' }: { children: React.ReactNode; ratio?: string }) {
  return <div className={styles.stage} style={{ '--ratio': ratio } as React.CSSProperties}>{children}</div>;
}

/** Every skill's mark, one for all (Figma's skills share one): a rounded tile with a scroll of instructions in it. */
export function SkillTile({ size = 48 }: { size?: number }) {
  return (
    <span aria-hidden data-skill-tile="" className="relative inline-grid shrink-0 place-items-center text-[var(--text)]"
      style={{ width: size, height: size, borderRadius: Math.round(size * 0.27), border: `${size >= 64 ? 1.5 : 1}px solid color-mix(in srgb, var(--text) 20%, transparent)`, background: 'color-mix(in srgb, var(--text) 3%, var(--bg-panel, var(--bg-raised)))' }}>
      <ScrollText size={Math.round(size * 0.42)} strokeWidth={size >= 64 ? 1.6 : 1.8} />
    </span>
  );
}

/** A skill's instructions as its picture, when it has none: a page of them under its name, fading at the foot. */
export function InstructionsPaper({ title, text }: { title: string; text: string | null }) {
  const body = (text ?? '').replace(/^﻿?---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim().split('\n').slice(0, 40).join('\n');
  return (
    <div className={styles.paper} data-instructions-paper="">
      <span className={styles.paperHead}><ScrollText size={13} aria-hidden />SKILL.md</span>
      <h4>{title}</h4>
      <pre>{body || ' '}</pre>
    </div>
  );
}

/** A pack's things as its picture: the first large, four more beside it; its way to all of them in a corner. */
export function PluginPoster({ mark, glow, points }: { mark: React.ReactNode; glow: React.ReactNode; points: readonly string[] }) {
  return (
    <div className={styles.poster} data-plugin-poster="">
      <span className={styles.posterGlow} aria-hidden>{glow}</span>
      <span className={styles.posterMark}>{mark}</span>
      {points.length ? <div className={styles.posterChips}>{points.slice(0, 4).map((p) => <span key={p}>{p}</span>)}</div> : null}
    </div>
  );
}
