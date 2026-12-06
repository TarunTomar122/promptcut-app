/**
 * What floats by a node while it is the one selected: over it, what can be done with what it shows (onto the
 * timeline, into the Assets, saved, seen whole); under it, a node that makes something has its panel (what goes into
 * it, numbered in its wires' order; its words; with which model; its shape, length and how pictures are used; Make),
 * and a cut its own (onto the timeline). Floating, they keep their size however far the board is zoomed.
 */
import { readKeptValue } from 'promptcut/kernel/brand-compat';
import { GENERATION_PANEL, GENERATION_PROMPT, GENERATION_SEND as SEND, Popover, Tooltip } from 'promptcut/studio/ui';
import { useT } from 'promptcut/studio/react';
import { WRITING_ATTACHMENT_ACCEPT, WRITING_ATTACHMENT_LIMIT, writingAttachmentKind, writingModel, type ProjectFile as WorkspaceResource } from 'promptcut/studio';
import React from 'react';
import { createPortal } from 'react-dom';
import { NodeToolbar, Position, useStore } from '@xyflow/react';
import { ArrowUp, ArrowUpRight, Camera, ChevronLeft, ChevronRight, FileText, AudioLines, Palette, Grid2x2, ChevronDown, Clapperboard, CopyPlus, Download, FolderSearch, Group, LayoutGrid, Maximize2, Minimize2, Plus, Sparkles, Trash2, Ungroup, X, Type as TypeIcon, MessageSquareQuote, Scissors, Upload, Crop, SlidersHorizontal, MessageSquareText, Lightbulb, Settings2, SkipBack, SkipForward, ScissorsLineDashed, RectangleHorizontal, GripVertical, RotateCcw, Replace } from 'lucide-react';

import { frameOf } from './pixels';
import { MENU } from './menu-style';
import { useBoard } from './board';
import { DocSheet } from './doc';

const MOD = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform) ? '⌘' : 'Ctrl+';
const CARD = 'cv-pop rounded-[16px] border-[0.5px] !border-[var(--cv-float-line)] bg-[var(--cv-float)] shadow-[var(--cv-float-shadow)]';
const PICK = 'flex h-9 min-w-0 items-center gap-1.5 rounded-[10px] px-2.5 text-[14px] text-[var(--cv-ink)] transition hover:bg-[var(--cv-float-hover)]';
/** the panel under a selected node: wider and rounder than the menus, a hairline round it */
const PANEL = `cv-bar-bottom relative ${GENERATION_PANEL}`;
const PROMPT = `mt-3 ${GENERATION_PROMPT}`;
const COMPOSER_FOOTER = 'mt-2 flex min-w-0 items-center gap-1';

/** A corner button of a composer: its tools, its words larger. */
const CORNER = 'flex h-8 w-8 items-center justify-center rounded-[9px] text-[var(--cv-ink-2)] transition hover:bg-[var(--cv-float-hover)] hover:text-[var(--cv-ink)]';

/**
 * A node's composer, under it: what goes in, its words, how it is made. `above` is a row over it (the tools), opened
 * and closed with a slide (`aboveOpen`), the rest then set in a box of its own; `corner` sits by the expand button.
 */
function Composer({ id, shown, expanded, setExpanded, corner, above, aboveOpen = false, children }: {
  id: string; shown: boolean; expanded: boolean; setExpanded: (expanded: boolean) => void; corner?: React.ReactNode; above?: React.ReactNode; aboveOpen?: boolean; children: React.ReactNode;
}) {
  const t = useT();
  const board = useBoard();
  const label = t(expanded ? 'plugin.canvas.canvas.panel.collapse' : 'plugin.canvas.canvas.panel.expand');
  return (
    <NodeToolbar nodeId={id} isVisible={shown} position={Position.Bottom} offset={14}>
      {/* its words keep the panel's color whether the tools are open or not; open, a deeper band above holds the tools */}
      <div data-canvas-composer="" className={`nodrag nopan nowheel w-[min(680px,88vw)] transition-[background-color] duration-200 ease-out ${PANEL} ${aboveOpen ? '!bg-[var(--cv-float-deep)]' : ''}`} onKeyDown={(event) => event.stopPropagation()}>
        {above ? (
          <div aria-hidden={!aboveOpen} className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none ${aboveOpen ? 'grid-rows-[1fr] opacity-100' : 'pointer-events-none grid-rows-[0fr] opacity-0'}`}>
            <div className="min-h-0 overflow-hidden"><div className="p-2">{above}</div></div>
          </div>
        ) : null}
        <div className={`relative rounded-[20px] bg-[var(--cv-float)] px-4 pb-3 pt-4 transition-shadow duration-200 ease-out ${aboveOpen ? 'shadow-[0_0_0_0.5px_var(--cv-float-line)]' : ''}`}>
          <div className="absolute right-3 top-3 flex items-center gap-0.5">
            {corner}
            <Tooltip label={label}>
              <button type="button" aria-label={label} aria-expanded={expanded} onClick={() => {
                setExpanded(!expanded);
                if (!expanded) board.showComposer?.(id);
              }} className={CORNER}>
                {expanded ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
              </button>
            </Tooltip>
          </div>
          {children}
        </div>
      </div>
    </NodeToolbar>
  );
}

export function SelectionToolbar({ ids, onGroup, onUngroup, onDuplicate, onRemove }: {
  ids: string[];
  onGroup?: () => void;
  onUngroup?: () => void;
  onDuplicate: () => void;
  onRemove: () => void;
}) {
  const t = useT();
  const top = useStore((state) => {
    if (state.userSelectionActive) return null;
    const y = Math.min(...ids.map((id) => state.nodeLookup.get(id)?.internals.positionAbsolute.y ?? Infinity));
    return y * state.transform[2] + state.transform[1];
  });
  if (top === null) return null;
  const action = 'flex h-8 shrink-0 items-center gap-1.5 rounded-[8px] px-2 text-[13px] text-[var(--cv-ink)] hover:bg-[var(--cv-float-hover)]';
  return (
    <NodeToolbar nodeId={ids} isVisible position={Position.Top} offset={Math.min(32, top - 48)} style={{ zIndex: 4 }}>
      <div data-canvas-selection-toolbar="" role="group" className={`nodrag nopan flex w-max items-center gap-0.5 p-1 ${CARD} cv-bar-top`}>
        {onGroup ? <Tooltip label={t('plugin.canvas.canvas.groupThem')} shortcut={`${MOD}G`}><button type="button" className={action} onClick={onGroup}><Group size={15} />{t('plugin.canvas.canvas.groupThem')}</button></Tooltip> : null}
        {onUngroup ? <Tooltip label={t('plugin.canvas.canvas.ungroup')} shortcut={`${MOD}⇧G`}><button type="button" className={action} onClick={onUngroup}><Ungroup size={15} />{t('plugin.canvas.canvas.ungroup')}</button></Tooltip> : null}
        <Tooltip label={t('plugin.canvas.canvas.duplicate')} shortcut={`${MOD}D`}>
          <button type="button" aria-label={t('plugin.canvas.canvas.duplicate')} className={action} onClick={onDuplicate}><CopyPlus size={15} /></button>
        </Tooltip>
        <Tooltip label={t('plugin.canvas.canvas.remove')} shortcut="⌫">
          <button type="button" aria-label={t('plugin.canvas.canvas.remove')} className={action} onClick={onRemove}><Trash2 size={15} /></button>
        </Tooltip>
      </div>
    </NodeToolbar>
  );
}

/** What can be done with what a node shows: onto the timeline, shown in the Assets, saved, seen whole. */
export function ActionBar({ id, file, empty }: { id: string; file: WorkspaceResource | null; empty?: 'image' | 'video' }) {
  const t = useT();
  const board = useBoard();
  const [open, setOpen] = React.useState<string | null>(null);
  const [customizing, setCustomizing] = React.useState(false);
  useBars();
  if (board.readOnly || board.single !== id || (!file && !empty)) return null;
  const btn = 'cv-tool nodrag flex h-9 items-center gap-2 rounded-[8px] px-2.5 text-[14px] text-[var(--cv-ink)] transition hover:bg-[var(--cv-float-hover)]';
  const icon = 'cv-tool nodrag flex h-9 w-9 items-center justify-center rounded-[8px] text-[var(--cv-ink)] transition hover:bg-[var(--cv-float-hover)]';
  const line = <span className="mx-1 h-4 w-px bg-[var(--cv-float-line)]" />;
  const bar = 'cv-bar-top nopan flex w-max items-center gap-0.5 rounded-[14px] border-[0.5px] !border-[var(--cv-float-line)] bg-[var(--cv-float)] p-1.5 shadow-[var(--cv-float-shadow)]';
  /* first, the agent: what it shows (or is to make) made a reference in the chat, to change or make from */
  const refer = board.refer ? (
    <>
      <Tooltip label={`${t('plugin.canvas.canvas.noteBar.toChat')} · ${MOD}L`}>
        <button type="button" aria-label={t('plugin.canvas.canvas.noteBar.toChat')} className={icon} onClick={() => board.refer?.(id)}><MessageSquareQuote size={17} /></button>
      </Tooltip>
      {line}
    </>
  ) : null;
  if (!file) {
    /* nothing made yet: the agent, or one of the person's own brought in as it */
    return (
      <NodeToolbar nodeId={id} isVisible position={Position.Top} offset={32}>
        <div className={`${bar} nodrag`}>
          {refer}
          <button type="button" className={btn} onClick={() => board.upload(id, 'version')}><Upload size={16} />{t('plugin.canvas.canvas.panel.upload')}</button>
        </div>
      </NodeToolbar>
    );
  }
  const video = file.kind === 'video';
  /* a frame of the clip as a picture beside it: where it is playing, its first, its last */
  const grabFrame = async (mode: 'current' | 'first' | 'last') => {
    setOpen(null);
    const player = document.querySelector<HTMLVideoElement>(`.react-flow__node[data-id="${CSS.escape(id)}"] video`);
    const length = player && Number.isFinite(player.duration) ? player.duration : (file.durationMs ?? 0) / 1000;
    const at = mode === 'first' ? 0 : mode === 'last' ? Math.max(0, length - 0.04) : player?.currentTime ?? 0;
    const address = player?.currentSrc || board.sources.file(file);
    try { board.bring(id, [await frameOf(address, at, `${file.name.replace(/\.[^.]+$/, '')}-${mode}-frame.png`, board.sources.videoCopy?.(file))]); }
    catch { board.reportError?.(t('plugin.canvas.canvas.video.captureFailed')); }
  };
  /* ── the tools, each a key: those kept on the bar in the person's order (BarSettings), the rest under More ── */
  const tool = (key: string, label: string, icon: BarTool['icon'], run: () => void): BarTool => ({ key, label, icon, run });
  const menu = (key: string, label: string, icon: BarTool['icon'], caption: string, tone: Tone, items: MenuItem[]): BarTool => ({ key, label, icon, menu: { caption, tone, items } });
  const all: BarTool[] = file.kind === 'image' ? [
    tool('cutout', t('plugin.canvas.canvas.actions.cutout'), Scissors, () => board.cutout(id, file.path)),
    menu('edit', t('plugin.canvas.canvas.create.edit'), SlidersHorizontal, t('plugin.canvas.canvas.create.captions.edit'), 'blue', [
      { key: 'crop', icon: Crop, label: t('plugin.canvas.canvas.tools.crop'), about: t('plugin.canvas.canvas.create.about.crop'), run: () => board.openTool(id, file.path, 'crop') },
      { key: 'adjust', icon: Palette, label: t('plugin.canvas.canvas.tools.adjust'), about: t('plugin.canvas.canvas.create.about.adjust'), run: () => board.openTool(id, file.path, 'adjust') },
      { key: 'split', icon: Grid2x2, label: t('plugin.canvas.canvas.actions.split'), about: t('plugin.canvas.canvas.create.about.split'), more: <GridPicker onPick={(rows, cols) => { setOpen(null); board.split(id, file.path, rows, cols); }} /> },
    ]),
    ...(board.write ? [menu('agent', t('plugin.canvas.canvas.assist.title'), MessageSquareText, t('plugin.canvas.canvas.create.captions.agent'), 'amber', [
      { key: 'shots', icon: Clapperboard, label: t('plugin.canvas.canvas.assist.shots'), about: t('plugin.canvas.canvas.assist.shotsAbout'), run: () => board.assist(id, file.path, 'shots') },
      { key: 'prompt', icon: FileText, label: t('plugin.canvas.canvas.assist.prompt'), about: t('plugin.canvas.canvas.assist.promptAbout'), run: () => board.assist(id, file.path, 'prompt') },
      { key: 'ideas', icon: Lightbulb, label: t('plugin.canvas.canvas.assist.ideas'), about: t('plugin.canvas.canvas.assist.ideasAbout'), run: () => board.assist(id, file.path, 'ideas') },
    ])] : []),
    tool('addToFilm', t('plugin.canvas.canvas.addToFilm'), Clapperboard, () => board.addToFilm(file)),
  ] : video ? [
    /* made from the clip by a model that does it: its own (Kling, Gemini, Luma, MiniMax, sync), else one that takes a clip as a reference */
    menu('frames', t('plugin.canvas.canvas.clipTools.frames'), Camera, t('plugin.canvas.canvas.clipTools.framesAbout'), 'green', (['current', 'first', 'last'] as const).map((mode) => (
      { key: mode, icon: mode === 'current' ? Camera : mode === 'first' ? SkipBack : SkipForward, label: t(`plugin.canvas.canvas.video.${mode}`), about: t(`plugin.canvas.canvas.clipTools.frameAbout.${mode}`), run: () => { void grabFrame(mode); } }))),
    tool('trim', t('plugin.canvas.canvas.clipTools.trim'), ScissorsLineDashed, () => board.clipTool(id, file.path, 'trim')),
    menu('crop', t('plugin.canvas.canvas.clipTools.crop'), Crop, t('plugin.canvas.canvas.clipTools.cropAbout'), 'blue', ['9:16', '16:9', '1:1', '4:3', '3:4', '21:9'].map((r) => (
      { key: r, icon: RectangleHorizontal, label: r, about: t('plugin.canvas.canvas.clipTools.cropTo').replace('{r}', r), run: () => board.clipTool(id, file.path, 'crop', r) }))),
    tool('audio', t('plugin.canvas.canvas.clipTools.audio'), AudioLines, () => board.clipTool(id, file.path, 'audio')),
    tool('shots', t('plugin.canvas.canvas.clipTools.shots'), LayoutGrid, () => board.shots(id, file.path)),
    ...(board.write ? [menu('agent', t('plugin.canvas.canvas.assist.title'), MessageSquareText, t('plugin.canvas.canvas.create.captions.agent'), 'amber', [
      { key: 'shotList', icon: Clapperboard, label: t('plugin.canvas.canvas.clipTools.shotList'), about: t('plugin.canvas.canvas.clipTools.shotListAbout'), run: () => board.clipAssist(id, file.path, 'shots') },
      { key: 'prompt', icon: FileText, label: t('plugin.canvas.canvas.clipTools.prompt'), about: t('plugin.canvas.canvas.clipTools.promptAbout'), run: () => board.clipAssist(id, file.path, 'prompt') },
    ])] : []),
    tool('addToFilm', t('plugin.canvas.canvas.addToFilm'), Clapperboard, () => board.addToFilm(file)),
  ] : file.kind !== 'other' ? [tool('addToFilm', t('plugin.canvas.canvas.addToFilm'), Clapperboard, () => board.addToFilm(file))] : [];
  const kind: BarKind | null = file.kind === 'image' ? 'image' : video ? 'video' : null;
  const replaceLabel = file.kind === 'image' || file.kind === 'video' || file.kind === 'audio' ? t(`plugin.canvas.canvas.actions.replace.${file.kind}`) : null;
  const keys = kind ? barLayout(kind) : all.map((x) => x.key);
  const shownTools = keys.map((k) => all.find((x) => x.key === k)).filter((x): x is BarTool => Boolean(x));
  const moreTools = all.filter((x) => !keys.includes(x.key));
  const render = (x: BarTool) => x.menu ? (
    <ToolMenu key={x.key} label={x.label} caption={x.menu.caption} tone={x.menu.tone} icon={x.icon} open={open === x.key} onOpen={(v) => setOpen(v ? x.key : null)} items={x.menu.items} />
  ) : x.picker ? (
    <Popover key={x.key} open={open === x.key} onOpenChange={(v) => setOpen(v ? x.key : null)} placement="bottom" align="start"
      trigger={<button type="button" className={`${btn} ${open === x.key ? 'bg-[var(--cv-float-hover)]' : ''}`} onClick={() => setOpen(open === x.key ? null : x.key)}>{React.createElement(x.icon, { size: 16 })}{x.label}<ChevronDown size={13} className={`transition-transform duration-200 ${open === x.key ? 'rotate-180' : ''}`} /></button>}>
      {x.picker}
    </Popover>
  ) : (
    <button key={x.key} type="button" className={btn} onClick={() => { setOpen(null); x.run?.(); }}>{React.createElement(x.icon, { size: 16 })}{x.label}</button>
  );
  const actions = (
      <div className={`${bar} ${video ? 'cursor-grab active:cursor-grabbing' : 'nodrag'}`}>
        {refer}
        {shownTools.map(render)}
        {moreTools.length ? <MoreTools tools={moreTools} open={open === 'more'} onOpen={(v) => setOpen(v ? 'more' : null)} /> : null}
        {line}
        {/* another file of the computer in its place: its wires, place and words kept */}
        {replaceLabel ? (
          <Tooltip label={replaceLabel}>
            <button type="button" aria-label={replaceLabel} className={icon} onClick={() => { setOpen(null); board.upload(id, 'replace'); }}><Replace size={17} /></button>
          </Tooltip>
        ) : null}
        {board.reveal ? (
          <Tooltip label={t('plugin.canvas.canvas.actions.reveal')}>
            <button type="button" aria-label={t('plugin.canvas.canvas.actions.reveal')} className={icon} onClick={() => board.reveal!(file.path)}><FolderSearch size={17} /></button>
          </Tooltip>
        ) : null}
        <Tooltip label={t('plugin.canvas.canvas.actions.download')}>
          <a href={board.sources.file(file)} download={file.name} aria-label={t('plugin.canvas.canvas.actions.download')} className={icon}><Download size={17} /></a>
        </Tooltip>
        <Tooltip label={t('plugin.canvas.canvas.actions.view')}>
          <button type="button" aria-label={t('plugin.canvas.canvas.actions.view')} className={icon} onClick={() => board.view(file.path)}><Maximize2 size={17} /></button>
        </Tooltip>
        {kind ? (
          <Tooltip label={t('plugin.canvas.canvas.bar.customize')}>
            <button type="button" aria-label={t('plugin.canvas.canvas.bar.customize')} className={icon} onClick={() => { setOpen(null); setCustomizing(true); }}><Settings2 size={17} /></button>
          </Tooltip>
        ) : null}
        {customizing && kind ? <BarSettings kind={kind} tools={all} onClose={() => setCustomizing(false)} /> : null}
      </div>
  );
  return video ? <VideoActionBar>{actions}</VideoActionBar> : (
    <NodeToolbar nodeId={id} isVisible position={Position.Top} offset={32}>{actions}</NodeToolbar>
  );
}

/** Keep the video tools inside the draggable node while matching the other floating tools' screen size. */
function VideoActionBar({ children }: { children: React.ReactNode }) {
  const zoom = useStore((state) => state.transform[2]);
  return (
    <div data-canvas-node-header="" data-canvas-video-controls="" data-canvas-video-toolbar="" className="absolute bottom-full left-1/2 z-20 origin-bottom -translate-x-1/2"
      style={{ scale: 1 / zoom, marginBottom: Math.max(36, 30 * zoom) / zoom }}
      onKeyDown={(event) => event.stopPropagation()}
      onClick={(event) => { if ((event.target as Element).closest('button, a')) event.stopPropagation(); }}>
      {children}
    </div>
  );
}

/** A small picture of a file, for lists and the inputs row. */
function useThumb() {
  const board = useBoard();
  return (file: WorkspaceResource | null | undefined) => (!file ? undefined
    : file.kind === 'image' ? board.sources.file(file) : file.kind === 'video' ? board.sources.poster?.(file) : file.kind === 'mg' ? board.sources.pagePoster?.(file) : undefined);
}

/**
 * How long a clip is, on a ruler: a tick each second, every fifth named; the lengths its model makes lit, the rest
 * faint. Dragged, clicked, typed or stepped with the arrows, it keeps to what the model makes (only its own lengths,
 * when it makes only some).
 */
export function LengthPicker({ value, range, only, label, onChange }: { value: number; range: [number, number]; only?: number[]; label?: string; onChange: (n: number) => void }) {
  const t = useT();
  const end = Math.max(5, Math.ceil(range[1] / 5) * 5);
  const fit = (n: number) => (only?.length ? only.reduce((best, x) => (Math.abs(x - n) < Math.abs(best - n) ? x : best))
    : Math.min(range[1], Math.max(range[0], Math.round(n))));
  const step = (by: number) => {
    if (!only?.length) return onChange(fit(value + by));
    const list = [...only].sort((x, y) => x - y);
    const i = list.indexOf(fit(value));
    onChange(list[Math.max(0, Math.min(list.length - 1, i + by))]!);
  };
  const track = React.useRef<HTMLDivElement>(null);
  const at = (x: number) => { const box = track.current!.getBoundingClientRect(); return fit(((x - box.left) / box.width) * end); };
  const [typed, setTyped] = React.useState<string | null>(null);
  const commit = () => { if (typed) onChange(fit(Number(typed))); setTyped(null); };
  const pct = (n: number) => `${(n / end) * 100}%`;
  const makes = (n: number) => (only?.length ? only.includes(n) : n >= range[0] && n <= range[1]);
  return (
    <div>
      <div className="mb-1 flex items-center justify-between">
        <span className="text-[11.5px] text-[var(--cv-ink-3)]">{label ?? t('plugin.canvas.canvas.make.length')}</span>
        <label className="flex h-8 items-baseline gap-1 rounded-[9px] bg-[var(--cv-chip)] px-2.5 pt-[5px] focus-within:ring-1 focus-within:ring-[var(--cv-ring)]">
          <input value={typed ?? String(value)} inputMode="numeric" aria-label={t('plugin.canvas.canvas.make.length')}
            onChange={(event) => setTyped(event.target.value.replace(/\D/g, '').slice(0, 3))} onBlur={commit}
            onKeyDown={(event) => {
              if (event.key === 'Enter') { event.preventDefault(); commit(); }
              else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') { event.preventDefault(); setTyped(null); step(event.key === 'ArrowUp' ? 1 : -1); }
            }}
            className="w-8 bg-transparent text-right text-[15px] font-semibold tabular-nums text-[var(--cv-ink)] outline-none" />
          <span className="text-[12px] text-[var(--cv-ink-3)]">{t('plugin.canvas.canvas.make.secondsUnit')}</span>
        </label>
      </div>
      <div ref={track} role="slider" tabIndex={0} aria-label={t('plugin.canvas.canvas.make.length')} aria-valuemin={range[0]} aria-valuemax={range[1]} aria-valuenow={value}
        className="nodrag relative h-12 cursor-pointer touch-none select-none outline-none"
        onPointerDown={(event) => { event.currentTarget.setPointerCapture(event.pointerId); onChange(at(event.clientX)); }}
        onPointerMove={(event) => { if (event.currentTarget.hasPointerCapture(event.pointerId)) onChange(at(event.clientX)); }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowRight' || event.key === 'ArrowUp') { event.preventDefault(); step(1); }
          else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') { event.preventDefault(); step(-1); }
        }}>
        {/* the bar: faint, the lengths it makes a step lighter, up to the length picked lit */}
        <div className="absolute inset-x-0 top-2 h-3 rounded-full bg-[var(--cv-chip)]" />
        {only?.length ? null : <div className="absolute top-2 h-3 rounded-full bg-[color-mix(in_srgb,var(--cv-ink)_8%,transparent)]" style={{ left: pct(range[0]), width: pct(range[1] - range[0]) }} />}
        <div className="absolute left-0 top-2 h-3 rounded-full bg-[color-mix(in_srgb,var(--cv-ink)_30%,transparent)] transition-[width] duration-75" style={{ width: pct(value) }} />
        <div className="absolute top-0 h-7 w-[6px] -translate-x-1/2 rounded-full bg-[var(--cv-ink)] shadow-[0_1px_4px_rgba(0,0,0,0.4)] transition-[left] duration-75" style={{ left: pct(value) }} />
        {/* a tick each second (each length it makes, when only some), every fifth named */}
        {Array.from({ length: end + 1 }, (_, n) => n).filter((n) => !only?.length || makes(n) || n % 5 === 0).map((n) => (
          <React.Fragment key={n}>
            <span className={`absolute top-[22px] w-px -translate-x-1/2 ${n % 5 === 0 ? 'h-2' : 'h-1'} ${makes(n) ? 'bg-[var(--cv-ink-3)]' : 'bg-[color-mix(in_srgb,var(--cv-ink)_10%,transparent)]'}`} style={{ left: pct(n) }} />
            {n % 5 === 0 || (only?.length && makes(n)) ? (
              <span className={`absolute top-8 -translate-x-1/2 text-[11px] tabular-nums ${n === value ? 'text-[var(--cv-ink)]' : makes(n) ? 'text-[var(--cv-ink-3)]' : 'text-[color-mix(in_srgb,var(--cv-ink)_18%,transparent)]'}`} style={{ left: pct(n) }}>{n}</span>
            ) : null}
          </React.Fragment>
        ))}
      </div>
    </div>
  );
}

type MenuItem = { key: string; icon: React.ComponentType<{ size?: number; strokeWidth?: number }>; label: string; about: string; run?: () => void; more?: React.ReactNode };
const MENU_TONES = { blue: '#5b8cff', violet: '#a07bff', amber: '#f3a43b', green: '#34c48b' } as const;
type Tone = keyof typeof MENU_TONES;
/** a mark on a soft square of its menu's color */
function ToneMark({ icon: Icon, tone, size = 34 }: { icon: React.ComponentType<{ size?: number; strokeWidth?: number }>; tone: Tone; size?: number }) {
  const c = MENU_TONES[tone];
  return (
    <span className="flex shrink-0 items-center justify-center rounded-[10px]"
      style={{ width: size, height: size, color: `color-mix(in srgb, ${c} 75%, var(--cv-ink))`, background: `linear-gradient(140deg, color-mix(in srgb, ${c} 26%, transparent), color-mix(in srgb, ${c} 8%, transparent))`, boxShadow: `inset 0 0 0 0.5px color-mix(in srgb, ${c} 35%, transparent)` }}>
      <Icon size={Math.round(size * 0.48)} strokeWidth={1.8} />
    </span>
  );
}
/**
 * A menu of a picture's bar: its name and what its tools have in common at the top, then its tools as tiles two by
 * two, each its mark on its menu's color, its name and what it does; one that asks something first opens its choices
 * in place, under the tiles (never a menu beside the menu).
 */
function ToolMenu({ label, caption, tone, icon: Icon, open, onOpen, items }: {
  label: string; caption: string; tone: Tone; icon: React.ComponentType<{ size?: number; strokeWidth?: number }>; open: boolean; onOpen: (open: boolean) => void;
  items: MenuItem[];
}) {
  const btn = 'cv-tool nodrag flex h-9 items-center gap-2 rounded-[8px] px-2.5 text-[14px] text-[var(--cv-ink)] transition hover:bg-[var(--cv-float-hover)]';
  if (!items.length) return null;
  return (
    <Popover open={open} onOpenChange={onOpen} placement="bottom" align="start"
      trigger={<button type="button" className={`${btn} ${open ? 'bg-[var(--cv-float-hover)]' : ''}`} onClick={() => onOpen(!open)}><Icon size={16} />{label}<ChevronDown size={13} className={`transition-transform duration-200 ${open ? 'rotate-180' : ''}`} /></button>}>
      <div className={`w-[372px] p-2 ${CARD}`}><ToolTiles label={label} caption={caption} tone={tone} icon={Icon} items={items} open={open} onDone={() => onOpen(false)} /></div>
    </Popover>
  );
}

/** A tool menu's own: its mark, name and caption, its tools as tiles (one that asks first opening under them). */
function ToolTiles({ label, caption, tone, icon: Icon, items, open = true, onDone }: {
  label: string; caption: string; tone: Tone; icon: React.ComponentType<{ size?: number; strokeWidth?: number }>; items: MenuItem[]; open?: boolean; onDone: () => void;
}) {
  const [more, setMore] = React.useState<string | null>(null);
  React.useEffect(() => { if (!open) setMore(null); }, [open]);
  const opened = items.find((item) => item.key === more);
  return (
    <>
      <div className="flex items-center gap-2.5 px-2 pb-2.5 pt-1.5">
        <ToneMark icon={Icon} tone={tone} size={28} />
        <span className="min-w-0">
          <span className="block text-[13.5px] font-semibold leading-5 text-[var(--cv-ink)]">{label}</span>
          <span className="block truncate text-[11.5px] leading-4 text-[var(--cv-ink-3)]">{caption}</span>
        </span>
      </div>
      <div className="grid grid-cols-2 gap-1.5">
        {items.map((item) => {
          const on = more === item.key;
          return (
            <button key={item.key} type="button" onClick={() => { if (item.more) setMore(on ? null : item.key); else { onDone(); item.run?.(); } }}
              className={`group/tool flex min-w-0 flex-col items-start gap-2 rounded-[12px] p-2.5 text-left transition duration-150 ${on ? 'bg-[var(--cv-float-hover)] ring-1 ring-inset ring-[color-mix(in_srgb,var(--cv-ink)_22%,transparent)]' : 'bg-[color-mix(in_srgb,var(--cv-ink)_3.5%,transparent)] hover:bg-[var(--cv-float-hover)]'}`}>
              <span className="flex w-full items-center justify-between">
                <ToneMark icon={item.icon} tone={tone} size={30} />
                {item.more ? <ChevronDown size={14} className={`text-[var(--cv-ink-3)] transition-transform duration-200 ${on ? 'rotate-180' : ''}`} />
                  : <ArrowUpRight size={14} className="text-[var(--cv-ink-3)] opacity-0 transition duration-150 group-hover/tool:translate-x-0.5 group-hover/tool:-translate-y-0.5 group-hover/tool:opacity-100" />}
              </span>
              <span className="w-full min-w-0">
                <span className="block truncate text-[13px] font-medium leading-5 text-[var(--cv-ink)]">{item.label}</span>
                <span className="line-clamp-2 block text-[11.5px] leading-[15px] text-[var(--cv-ink-3)]">{item.about}</span>
              </span>
            </button>
          );
        })}
      </div>
      {/* what a tile that asks first asks, under the tiles */}
      <div className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none ${opened ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'}`}>
        <div className="min-h-0 overflow-hidden">{opened?.more ? <div className="mt-2 rounded-[12px] bg-[color-mix(in_srgb,var(--cv-ink)_3.5%,transparent)] p-3">{opened.more}</div> : null}</div>
      </div>
    </>
  );
}

/** each clip tool done by a model, as a mark */

/* ── a card's toolbar as the person lays it out ── */

/** a tool on a card's bar: run at once, a menu of tools, or a picker */
type BarTool = { key: string; label: string; icon: React.ComponentType<{ size?: number; strokeWidth?: number }>; run?: () => void;
  menu?: { caption: string; tone: Tone; items: MenuItem[] }; picker?: React.ReactNode };
type BarKind = 'image' | 'video';
/** what each bar shows out of the box, in order; the rest are under More */
const BAR_DEFAULT: Record<BarKind, string[]> = {
  image: ['cutout', 'edit', 'agent', 'addToFilm'],
  video: ['edit', 'extend', 'motion', 'frames', 'trim', 'audio', 'shots', 'agent', 'addToFilm'],
};
const BAR_KEY = 'promptcut.canvas.toolbar';
const barListeners = new Set<() => void>();
function readBars(): Partial<Record<BarKind, string[]>> {
  try { const kept = JSON.parse(readKeptValue(localStorage, BAR_KEY) ?? '{}') as Partial<Record<BarKind, unknown>>; return Object.fromEntries(Object.entries(kept).filter(([, v]) => Array.isArray(v))) as Partial<Record<BarKind, string[]>>; } catch { return {}; }
}
/** the tools on a bar, in order: the person's, else the default */
function barLayout(kind: BarKind): string[] { return readBars()[kind] ?? BAR_DEFAULT[kind]; }
function keepBar(kind: BarKind, keys: string[] | null) {
  const bars = readBars();
  if (keys) bars[kind] = keys; else delete bars[kind];
  try { localStorage.setItem(BAR_KEY, JSON.stringify(bars)); } catch { /* not kept */ }
  for (const listen of barListeners) listen();
}
function useBars() {
  const [, setTick] = React.useState(0);
  React.useEffect(() => { const listen = () => setTick((n) => n + 1); barListeners.add(listen); return () => { barListeners.delete(listen); }; }, []);
}

/** the tools not on the bar: a list, a menu's or picker's own opened in its place */
function MoreTools({ tools, open, onOpen }: { tools: BarTool[]; open: boolean; onOpen: (open: boolean) => void }) {
  const t = useT();
  const [inside, setInside] = React.useState<string | null>(null);
  React.useEffect(() => { if (!open) setInside(null); }, [open]);
  const opened = tools.find((x) => x.key === inside);
  const btn = 'cv-tool nodrag flex h-9 items-center gap-1.5 rounded-[8px] px-2.5 text-[14px] text-[var(--cv-ink)] transition hover:bg-[var(--cv-float-hover)]';
  return (
    <Popover open={open} onOpenChange={onOpen} placement="bottom" align="end"
      trigger={<button type="button" className={`${btn} ${open ? 'bg-[var(--cv-float-hover)]' : ''}`} onClick={() => onOpen(!open)}>{t('plugin.canvas.canvas.bar.more')}<ChevronDown size={13} className={`transition-transform duration-200 ${open ? 'rotate-180' : ''}`} /></button>}>
      {opened?.picker ? opened.picker : (
        /* the popup menu (globals.css .pc-menu); a tool's own tiles open in its place */
        <div className={`${MENU} ${opened?.menu ? 'w-[372px]' : 'w-[220px]'}`}>
          {opened?.menu ? (
            <>
              <button type="button" onClick={() => setInside(null)} className="mb-1 flex h-7 items-center gap-1 rounded-[var(--menu-row-radius)] px-1.5 text-[length:var(--menu-font-small)] text-[var(--menu-muted)] transition hover:bg-[var(--menu-hover)] hover:text-[var(--menu-text)]"><ChevronLeft size={13} />{t('plugin.canvas.canvas.bar.more')}</button>
              <ToolTiles label={opened.label} caption={opened.menu.caption} tone={opened.menu.tone} icon={opened.icon} items={opened.menu.items} onDone={() => onOpen(false)} />
            </>
          ) : tools.map((x) => (
            <button key={x.key} type="button" onClick={() => { if (x.menu || x.picker) setInside(x.key); else { onOpen(false); x.run?.(); } }}
              className="pc-menu-item">
              <span className="pc-menu-icon">{React.createElement(x.icon, { size: 16 })}</span><span className="min-w-0 flex-1 truncate">{x.label}</span>
              {x.menu || x.picker ? <ChevronRight aria-hidden /> : null}
            </button>
          ))}
        </div>
      )}
    </Popover>
  );
}

/**
 * The bar laid out by the person: the tools on it in their order (dragged; × takes one off), the rest below (+ puts one
 * on); kept for every card of the kind, back to the default with a press.
 */
function BarSettings({ kind, tools, onClose }: { kind: BarKind; tools: BarTool[]; onClose: () => void }) {
  const t = useT();
  const known = (keys: string[]) => keys.filter((k) => tools.some((x) => x.key === k));
  const [on, setOn] = React.useState(() => known(barLayout(kind)));
  const [dragged, setDragged] = React.useState<string | null>(null);
  const off = tools.filter((x) => !on.includes(x.key));
  const of = (key: string) => tools.find((x) => x.key === key)!;
  const chip = 'flex h-10 shrink-0 items-center gap-2 rounded-[10px] px-3 text-[13.5px] text-[var(--cv-ink)]';
  React.useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [onClose]);
  return createPortal(
    <div className="cv-fade nodrag nopan nowheel fixed inset-0 z-[2000] flex items-center justify-center bg-black/70 p-6" onPointerDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div role="dialog" aria-label={t('plugin.canvas.canvas.bar.customize')}
        className="cv-grow relative w-[min(760px,100%)] rounded-[22px] border-[0.5px] !border-[var(--cv-float-line)] bg-[var(--cv-modal)] p-6 text-[var(--cv-ink)] shadow-[var(--cv-float-shadow)]">
        <button type="button" aria-label={t('plugin.canvas.canvas.outline.close')} onClick={onClose}
          className="absolute right-4 top-4 flex h-8 w-8 items-center justify-center rounded-[8px] text-[var(--cv-ink-2)] transition hover:bg-[var(--cv-float-hover)] hover:text-[var(--cv-ink)]"><X size={16} /></button>
        <h2 className="text-[17px] font-semibold">{t('plugin.canvas.canvas.bar.customize')} · {t(`plugin.canvas.canvas.bar.kinds.${kind}`)}</h2>
        <p className="mt-1.5 text-[13px] text-[var(--cv-ink-3)]">{t('plugin.canvas.canvas.bar.customizeAbout')}</p>
        {/* the bar as it will be, on a backdrop like the board's */}
        <div className="mt-5 rounded-[16px] bg-[radial-gradient(circle,color-mix(in_srgb,var(--cv-ink)_14%,transparent)_1px,transparent_1.5px)] bg-[length:16px_16px] p-6">
          <div className="flex min-h-[56px] flex-wrap items-center gap-1 rounded-[14px] border-[0.5px] !border-[var(--cv-float-line)] bg-[var(--cv-float)] p-1.5 shadow-[var(--cv-float-shadow)]"
            onDragOver={(event) => event.preventDefault()}>
            {on.map((key) => {
              const x = of(key);
              return (
                <div key={key} draggable onDragStart={() => setDragged(key)} onDragEnd={() => setDragged(null)}
                  onDragOver={(event) => {
                    event.preventDefault();
                    if (!dragged || dragged === key) return;
                    setOn((list) => { const rest = list.filter((k) => k !== dragged); rest.splice(rest.indexOf(key), 0, dragged); return rest; });
                  }}
                  className={`group/chip ${chip} cursor-grab bg-[color-mix(in_srgb,var(--cv-ink)_5%,transparent)] transition hover:bg-[var(--cv-float-hover)] ${dragged === key ? 'opacity-40' : ''}`}>
                  <GripVertical size={13} className="-ml-1 text-[var(--cv-ink-3)]" />
                  {React.createElement(x.icon, { size: 15 })}{x.label}
                  <button type="button" aria-label={t('plugin.canvas.canvas.bar.takeOff')} onClick={() => setOn((list) => list.filter((k) => k !== key))}
                    className="-mr-1 flex h-5 w-5 items-center justify-center rounded-full text-[var(--cv-ink-3)] opacity-0 transition hover:bg-[var(--cv-float-hover)] hover:text-[var(--cv-ink)] group-hover/chip:opacity-100"><X size={12} /></button>
                </div>
              );
            })}
            {!on.length ? <span className="px-3 text-[12.5px] text-[var(--cv-ink-3)]">{t('plugin.canvas.canvas.bar.empty')}</span> : null}
          </div>
        </div>
        <div className="mt-5 text-[12px] text-[var(--cv-ink-3)]">{t('plugin.canvas.canvas.bar.inMore')}</div>
        <div className="mt-2 flex min-h-[44px] flex-wrap gap-1.5">
          {off.map((x) => (
            <button key={x.key} type="button" onClick={() => setOn((list) => [...list, x.key])}
              className={`${chip} border border-dashed !border-[var(--cv-float-line)] text-[var(--cv-ink-2)] transition hover:!border-[var(--cv-ink-3)] hover:text-[var(--cv-ink)]`}>
              <Plus size={14} />{React.createElement(x.icon, { size: 15 })}{x.label}
            </button>
          ))}
          {!off.length ? <span className="py-3 text-[12.5px] text-[var(--cv-ink-3)]">{t('plugin.canvas.canvas.bar.allOn')}</span> : null}
        </div>
        <div className="mt-6 flex items-center gap-2">
          <button type="button" onClick={() => setOn(known(BAR_DEFAULT[kind]))}
            className="flex h-9 items-center gap-1.5 rounded-full px-3 text-[13px] text-[var(--cv-ink-2)] transition hover:bg-[var(--cv-float-hover)] hover:text-[var(--cv-ink)]"><RotateCcw size={14} />{t('plugin.canvas.canvas.bar.restore')}</button>
          <span className="flex-1" />
          <button type="button" onClick={onClose} className="h-9 rounded-full bg-[var(--cv-chip)] px-4 text-[13px] text-[var(--cv-ink)] transition hover:bg-[var(--cv-float-hover)]">{t('plugin.canvas.canvas.bar.cancel')}</button>
          <button type="button" onClick={() => { keepBar(kind, on); onClose(); }}
            className="h-9 rounded-full bg-[var(--cv-invert)] px-5 text-[13px] font-medium text-[var(--cv-on-invert)] transition hover:opacity-90">{t('plugin.canvas.canvas.bar.save')}</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** a grid's look, `cols` × `rows` small squares */
function GridGlyph({ rows, cols, size = 22 }: { rows: number; cols: number; size?: number }) {
  const gap = 1.5;
  const w = (size - gap * (cols - 1)) / cols; const h = (size - gap * (rows - 1)) / rows;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden>
      {Array.from({ length: rows * cols }, (_, i) => (
        <rect key={i} x={(i % cols) * (w + gap)} y={Math.floor(i / cols) * (h + gap)} width={w} height={h} rx={1.2} fill="currentColor" opacity={0.85} />
      ))}
    </svg>
  );
}

/**
 * A grid to cut a picture into: found from its gutters, one of the usual ones, or any up to 8×8 (columns × rows)
 * marked by pointing.
 */
function GridPicker({ onPick }: { onPick: (rows: number, cols: number) => void }) {
  const t = useT();
  const [over, setOver] = React.useState<{ r: number; c: number } | null>(null);
  const tile = 'flex flex-col items-center justify-center gap-1.5 rounded-[10px] bg-[var(--cv-chip)] text-[12px] tabular-nums text-[var(--cv-ink-2)] transition hover:bg-[var(--cv-float-hover)] hover:text-[var(--cv-ink)]';
  return (
    <div>
      <button type="button" onClick={() => onPick(0, 0)}
        className="flex w-full items-center gap-2.5 rounded-[10px] bg-[linear-gradient(120deg,color-mix(in_srgb,#5b8cff_20%,transparent),color-mix(in_srgb,#5b8cff_6%,transparent))] px-3 py-2.5 text-left transition hover:brightness-110">
        <Sparkles size={15} className="shrink-0 text-[color-mix(in_srgb,#5b8cff_75%,var(--cv-ink))]" />
        <span className="min-w-0">
          <span className="block text-[13px] font-medium text-[var(--cv-ink)]">{t('plugin.canvas.canvas.actions.splitAuto')}</span>
          <span className="block truncate text-[11.5px] text-[var(--cv-ink-3)]">{t('plugin.canvas.canvas.actions.splitAutoAbout')}</span>
        </span>
      </button>
      <div className="mt-2 grid grid-cols-4 gap-1.5">
        {[2, 3, 4, 5].map((n) => (
          <button key={n} type="button" onClick={() => onPick(n, n)} className={`h-[62px] ${tile}`}><GridGlyph rows={n} cols={n} />{n} × {n}</button>
        ))}
      </div>
      <div className="mb-2 mt-3 flex items-center justify-between px-0.5 text-[11.5px] text-[var(--cv-ink-3)]">
        <span>{t('plugin.canvas.canvas.actions.splitCustom')}</span>
        <span className="tabular-nums text-[var(--cv-ink)]">{over ? `${over.c} × ${over.r} · ${t('plugin.canvas.canvas.actions.splitPieces').replace('{n}', String(over.r * over.c))}` : ''}</span>
      </div>
      <div className="flex justify-center" onMouseLeave={() => setOver(null)}>
        <div className="grid w-max grid-cols-8 gap-[3px] rounded-[10px] bg-[var(--cv-chip)] p-[6px]">
          {Array.from({ length: 64 }, (_, i) => {
            const r = Math.floor(i / 8) + 1;
            const c = (i % 8) + 1;
            const lit = over && r <= over.r && c <= over.c;
            return (
              <button key={i} type="button" aria-label={`${c}×${r}`} onMouseEnter={() => setOver({ r, c })} onFocus={() => setOver({ r, c })} onClick={() => onPick(r, c)}
                className={`h-[22px] w-[22px] rounded-[5px] transition-colors duration-75 ${lit ? 'bg-[color-mix(in_srgb,#5b8cff_70%,transparent)] shadow-[inset_0_0_0_1px_color-mix(in_srgb,#5b8cff_90%,white)]' : 'bg-[color-mix(in_srgb,var(--cv-ink)_7%,transparent)] hover:bg-[color-mix(in_srgb,var(--cv-ink)_14%,transparent)]'}`} />
            );
          })}
        </div>
      </div>
    </div>
  );
}

function Tile({ label, children, onOpen, onRemove, removeLabel, disabled }: {
  label: string; children: React.ReactNode; onOpen?: () => void; onRemove: () => void; removeLabel: string; disabled?: boolean;
}) {
  return (
    <div className="group/tile relative h-12 w-12 shrink-0">
      <button type="button" title={label} aria-label={label} onClick={onOpen} disabled={!onOpen}
        className="cv-tool block h-full w-full overflow-hidden rounded-[10px] ring-1 ring-inset ring-[var(--cv-float-line)] transition enabled:hover:ring-[var(--cv-ring)] disabled:cursor-default">
        {children}
      </button>
      <button type="button" aria-label={removeLabel} disabled={disabled} onClick={onRemove}
        className="absolute -right-1 -top-1 z-10 hidden h-[15px] w-[15px] items-center justify-center rounded-full bg-black text-white shadow-[0_0_0_1px_rgba(255,255,255,0.22)] group-hover/tile:flex disabled:!hidden"><X size={9} strokeWidth={2.75} /></button>
    </div>
  );
}

/**
 * A text node's panel (in the app with a chat): what to write, written into it by the person's own agent from that and
 * the words wired in. Its words are theirs to change after.
 */
export function NotePanel({ id }: { id: string }) {
  const t = useT();
  const board = useBoard();
  const [ask, setAsk] = React.useState('');
  const [sending, setSending] = React.useState(false);
  /* written now: sent from here, or still going after the panel was closed and opened again */
  const busy = sending || Boolean(board.writing?.(id));
  const [uploading, setUploading] = React.useState(false);
  const [expanded, setExpanded] = React.useState(false);
  const [attachments, setAttachments] = React.useState<string[]>([]);
  const [error, setError] = React.useState<string | null>(null);
  const write = board.write;
  const upload = board.uploadWritingFiles;
  const Picker = writingModel.Picker;
  const thumb = useThumb();
  /* what it says now goes with the ask, to rework: its panel says so */
  const said = useStore((s) => Boolean((s.nodeLookup.get(id)?.data as { text?: string } | undefined)?.text?.trim()));
  if (!write) return null;
  const shown = board.single === id && !board.readOnly;
  const texts = shown ? board.inputs(id).filter((i) => i.text != null) : [];
  const wired = texts.length;
  const canSend = !busy && !uploading && Boolean(ask.trim() || wired || attachments.length);
  /* a Markdown or text file added, read and shown as the note's own words are */
  const [reading, setReading] = React.useState<{ name: string; text: string } | null>(null);
  const readWords = async (path: string, name: string) => {
    try {
      const res = await fetch(board.sources.file(board.fileOf(path) ?? { path, mtimeMs: 0 } as WorkspaceResource));
      if (!res.ok) throw new Error(String(res.status));
      setReading({ name, text: await res.text() });
    } catch { setError(t('plugin.canvas.canvas.write.unreadable')); }
  };
  const attach = async (files: File[]) => {
    if (!upload || !files.length || uploading || busy) return;
    if (files.length + attachments.length > WRITING_ATTACHMENT_LIMIT || files.some((file) => !writingAttachmentKind(file.name))) {
      setError(t('plugin.canvas.canvas.write.attachTypes').replace('{n}', String(WRITING_ATTACHMENT_LIMIT)));
      return;
    }
    setUploading(true);
    setError(null);
    try {
      const kept = await upload(files, (_index, _progress, path) => {
        if (path) setAttachments((current) => [...new Set([...current, path])]);
      });
      setAttachments((current) => [...new Set([...current, ...kept])]);
    } catch (error) {
      setError(error instanceof Error ? error.message : t('plugin.canvas.assets.uploadFailed'));
    } finally {
      setUploading(false);
    }
  };
  const send = () => {
    if (!canSend) return;
    setSending(true);
    setError(null);
    /* written: the ask is done; refused: it stays, to send again */
    void write(id, ask.trim(), attachments).then((why) => {
      setSending(false);
      setError(why);
    });
  };
  return (
    <Composer id={id} shown={shown} expanded={expanded} setExpanded={setExpanded}>
        {/* what it is written from, each a tile left of the +: the words wired in, then the files added here */}
        <div className="flex min-h-12 flex-wrap items-center gap-2 pr-9">
          {/* a note wired in: its kind's mark; pressed, the note found on the board */}
          {texts.map((input) => (
            <Tile key={input.edge} label={`${t('plugin.canvas.canvas.write.locate')} · ${(input.text || t('plugin.canvas.canvas.kinds.note')).slice(0, 80)}`} onOpen={board.locate ? () => board.locate?.(input.from) : undefined}
              onRemove={() => board.unwire(input.edge)} removeLabel={t('plugin.canvas.canvas.removeWire')}>
              <span className="flex h-full w-full items-center justify-center bg-[var(--cv-chip)] text-[var(--cv-ink)]"><TypeIcon size={20} strokeWidth={1.75} /></span>
            </Tile>
          ))}
          {attachments.map((path) => {
            const name = path.split('/').pop() ?? path;
            const file = board.fileOf(path);
            const src = thumb(file);
            /* shown large when it can be: a picture, a clip, a sound, words (a Markdown or text file) */
            const viewable = file && (file.kind === 'image' || file.kind === 'video' || file.kind === 'audio');
            const words = writingAttachmentKind(name) === 'text';
            const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toUpperCase().slice(0, 4) : '';
            return (
              <Tile key={path} label={viewable || words ? `${t('plugin.canvas.canvas.write.preview')} · ${name}` : name} onOpen={viewable ? () => board.view(path) : words ? () => void readWords(path, name) : undefined}
                disabled={busy || uploading} removeLabel={`${t('plugin.canvas.canvas.remove')} ${name}`}
                onRemove={() => setAttachments((current) => current.filter((item) => item !== path))}>
                {src ? <img src={src} alt="" className="h-full w-full object-cover" /> : (
                  <span className="flex h-full w-full flex-col items-center justify-center gap-0.5 bg-[var(--cv-chip)] text-[var(--cv-ink-2)]">
                    <FileText size={17} strokeWidth={1.75} />{ext ? <span className="text-[9.5px] font-medium leading-none tracking-wide">{ext}</span> : null}
                  </span>
                )}
              </Tile>
            );
          })}
          {upload ? <label className={`cv-tool relative flex h-12 w-12 shrink-0 items-center justify-center rounded-[10px] border-[0.5px] !border-[var(--cv-float-line)] bg-[var(--cv-chip)] text-[var(--cv-ink-2)] transition hover:bg-[var(--cv-float-hover)] hover:text-[var(--cv-ink)] focus-within:outline ${busy || uploading ? 'opacity-60' : 'cursor-pointer'}`} title={t('plugin.canvas.canvas.write.add')}>
            <input type="file" multiple accept={WRITING_ATTACHMENT_ACCEPT} disabled={busy || uploading} aria-label={t('plugin.canvas.canvas.write.attach')}
              className="absolute inset-0 size-full cursor-pointer opacity-0 disabled:cursor-default" onChange={(event) => {
                const files = Array.from(event.currentTarget.files ?? []);
                event.currentTarget.value = '';
                void attach(files);
              }} />
            {uploading ? <span className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" /> : <Plus size={20} strokeWidth={1.75} />}
          </label> : null}
        </div>
        <textarea
          value={ask}
          rows={expanded ? 14 : 3}
          disabled={busy}
          onChange={(event) => { setAsk(event.target.value); setError(null); }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'Escape') event.currentTarget.blur();
            else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); send(); }
          }}
          placeholder={t(said ? 'plugin.canvas.canvas.write.rework' : 'plugin.canvas.canvas.write.placeholder')}
          className={`${PROMPT} disabled:opacity-60`}
        />
        <div className={COMPOSER_FOOTER}>
          {Picker ? <Picker triggerClassName={PICK} /> : <span className={PICK}>
            <Sparkles size={14} className="shrink-0" /><span className="truncate">{t('plugin.canvas.canvas.write.by')}</span>
          </span>}
          <span className="flex-1" />
          {wired ? <span className="mr-1 truncate text-[11.5px] text-[var(--cv-label)]">{t('plugin.canvas.canvas.write.wired').replace('{n}', String(wired))}</span> : null}
          <Tooltip label={t('plugin.canvas.canvas.write.run')} shortcut={`${MOD}↵`}>
            <button type="button" aria-label={t('plugin.canvas.canvas.write.run')} disabled={!canSend} onClick={send}
              className={SEND}>
              {busy ? <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-t-transparent" /> : <ArrowUp size={17} />}
            </button>
          </Tooltip>
        </div>
        {error ? <div className="mt-2 select-text text-[12px] leading-snug text-red-500">{error}</div> : null}
        {reading ? <DocSheet name={reading.name} text={reading.text} onClose={() => setReading(null)} /> : null}
    </Composer>
  );
}

/** A cut's panel: what it puts on the timeline, and the button that does. */
export function CutPanel({ id, count }: { id: string; count: number }) {
  const t = useT();
  const board = useBoard();
  return (
    <NodeToolbar nodeId={id} isVisible={board.single === id && !board.readOnly} position={Position.Bottom} offset={14}>
      <div className={`nodrag nopan flex w-[min(420px,80vw)] items-center gap-3 p-3 ${CARD} cv-bar-bottom`}>
        <span className="min-w-0 flex-1 text-[12.5px] leading-snug text-[var(--cv-label)]">{count ? t('plugin.canvas.canvas.cut.how') : t('plugin.canvas.canvas.cut.waiting')}</span>
        <button type="button" disabled={!count} onClick={() => board.sendToFilm(id)}
          className="flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-[var(--primary)] px-4 text-[13px] font-medium text-[var(--on-primary)] transition hover:bg-[var(--primary-hover)] disabled:opacity-30">
          <Clapperboard size={14} />{t('plugin.canvas.canvas.cut.send')}
        </button>
      </div>
    </NodeToolbar>
  );
}
