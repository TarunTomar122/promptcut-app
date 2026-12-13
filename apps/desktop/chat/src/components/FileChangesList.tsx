/**
 * Under the agent's reply: what the turn changed in the project's files (lib/file-changes), as a coding agent's app
 * lists them. One card, a row per file: its name, its lines added and removed, and on a click its changed lines. The
 * first few rows show; the rest open from the last row. Settings → Developer turns it off. An earlier turn's changes can
 * be undone from its foot (`onUndo`; the last turn's from its reply's footer), and say so once they were (`undone`).
 */
import React from 'react';
import { Play, Captions, AudioLines, ChevronDown, ChevronRight, Clapperboard, Sparkles, File, FileAudio, FileCode, FileImage, FileJson, FileText, FileVideo, Undo2 } from 'lucide-react';
import { useT } from '@/i18n';
import { app, type Reference } from '../app-bridge';
import type { FileChange, FileHunk } from '@/lib/file-changes';
import { ConversationMenuContext, conversationMenuTrigger } from './ConversationMenu';
import { StickToBottomContext } from './useStickToBottom';

/** rows shown before "N more files" */
const ROWS_SHOWN = 4;

const ICONS: Array<[RegExp, typeof File]> = [
  [/\.(html?|css|[cm]?js|jsx|tsx?|py|sh)$/i, FileCode],
  [/\.json$/i, FileJson],
  [/\.(md|txt|srt|vtt|csv|ya?ml|toml|xml)$/i, FileText],
  [/\.(png|jpe?g|gif|webp|avif|svg)$/i, FileImage],
  [/\.(mp3|m4a|wav|aac|ogg|flac|opus)$/i, FileAudio],
  [/\.(mp4|mov|webm|mkv|m4v)$/i, FileVideo],
];
const iconOf = (path: string) => ICONS.find(([test]) => test.test(path))?.[1] ?? File;

// Store only links with the turn. Resolve them against the open timeline so
// trims, moves and deletions since the turn are reflected when chat reopens.
function useEditedClips(changes: FileChange[], undone: boolean) {
  const [clips, setClips] = React.useState<Reference[] | null>(null);
  const targets = React.useMemo(() => [...new Set(changes.flatMap(c => Array.isArray(c.links)
    ? c.links.filter(link => typeof link === 'string' && link.startsWith('film.html#')) : []))].slice(0, 100), [changes]);
  React.useEffect(() => {
    if (undone || !targets.length || !app?.describeInStudio) return;
    setClips(null);
    let live = true;
    let timer: number | undefined;
    const resolve = async (retry: boolean) => {
      const refs: Array<Reference | null> = await app.describeInStudio!(targets).catch(() => []);
      if (!live) return;
      const found = refs.filter((ref): ref is Reference => ref?.kind === 'clip' && Boolean(ref.data?.loc));
      // A completed write can precede the viewer's first frame.
      const pending = retry && found.length < targets.length;
      if (!pending || found.length) setClips(found.sort((a, b) =>
        Number(a.data?.start) - Number(b.data?.start) || Number(a.data?.track) - Number(b.data?.track)));
      if (pending) timer = window.setTimeout(() => void resolve(false), 900);
    };
    void resolve(true);
    return () => { live = false; window.clearTimeout(timer); };
  }, [targets, undone]);
  return !undone && targets.length && app?.describeInStudio ? clips : [];
}

function timeOf(clip: Reference) {
  const sec = Math.max(0, Math.floor(Number(clip.data?.start) || 0));
  return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0');
}

export function TurnChanges({ showFiles, turnId, ...props }: React.ComponentProps<typeof FileChangesList> & { showFiles: boolean; turnId: string }) {
  const t = useT();
  const clips = useEditedClips(props.changes, Boolean(props.undone));
  const [expanded, setExpanded] = React.useState(false);
  const [details, setDetails] = React.useState(false);
  // Don't briefly show a different list of files while resolving the clips.
  if (!clips) return null;
  if (!clips.length) return showFiles ? <FileChangesList {...props} /> : props.onUndo && !props.undone
    ? <button className="text-xs text-[var(--text-muted)] hover:underline" onClick={props.onUndo}>Undo this edit</button> : null;
  const review = (clip: Reference) => app.showInStudio({ ...clip, data: { ...clip.data, reviewTurn: turnId,
    reviewIds: clips.map(c => c.data?.id).filter(id=>typeof id === 'string') } });
  const kinds = clips.map(c=>c.data?.clipKind);
  const counts = [...new Set(kinds)].map(kind=>{
    const n = kinds.filter(k=>k===kind).length;
    const label = kind === 'caption' ? 'caption track' : kind === 'mg' ? 'graphic' :
      ['audio','voice','sound'].includes(String(kind)) ? 'audio clip' : 'visual';
    return n + ' ' + label + (n===1?'':'s');
  }).join(' · ');
  return (
    <div className="min-w-0 rounded-[var(--r-lg)] border border-[var(--border)] bg-[var(--bg-raised)] p-1" data-turn-clips="">
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] p-2">
        <span className="text-xs leading-5 text-[var(--text-muted)]">{counts}</span>
        <button type="button" data-review-turn="" onClick={()=>review(clips[0]!)}
          className="flex shrink-0 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-2.5 py-2 text-xs font-medium text-[var(--on-accent)]">
          <Play size={12} fill="currentColor"/>Review changes</button>
      </div>
      <div className="flex items-center gap-2 px-2 py-1.5 text-[12px] font-medium text-[var(--text-muted)]">
        {t('fileChanges.timeline')}
        {clips.length > ROWS_SHOWN ? <button type="button" className="ml-auto text-[var(--accent)]"
          aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {t(expanded ? 'fileChanges.fewerClips' : 'fileChanges.moreClips')}
        </button> : null}
      </div>
      <div className="max-h-52 overflow-y-auto">
        {clips.slice(0, expanded ? clips.length : ROWS_SHOWN).map(clip => {
          const kind = clip.data?.clipKind;
          const Mark = kind === 'caption' ? Captions : kind === 'mg' ? Sparkles
            : kind === 'voice' || kind === 'sound' || kind === 'audio' ? AudioLines : Clapperboard;
          const name = kind === 'caption' ? t('fileChanges.captions') : String(clip.data?.label || clip.label).replace(/\.(mp4|mov|mkv|webm|m4a|wav|mp3|html?)$/i, '').replace(/[_-]+/g, ' ');
          const repeated = clips.some(c => c !== clip && c.data?.label === clip.data?.label);
          const detail = repeated && clip.label !== name && kind !== 'caption' ? clip.label : '';
          return (
            <div key={clip.id} className="flex items-center">
            <button type="button" title={'Play ' + name} aria-label={'Play ' + name} onClick={()=>review(clip)}
              className="rounded-md p-2 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--accent)]"><Play size={13}/></button>
            <button type="button" data-turn-clip={clip.link} onClick={() => { app.highlightInStudio(null); app.showInStudio({ ...clip, data: { ...clip.data, editOnTimeline: true } }); }}
              onPointerEnter={() => app.highlightInStudio(clip)} onPointerLeave={() => app.highlightInStudio(null)}
              className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left text-[13px] text-[var(--text)] hover:bg-[var(--bg-hover)] focus-visible:bg-[var(--bg-hover)]">
              <Mark size={14} className="shrink-0 text-[var(--text-muted)]" />
              <span className="min-w-0 flex-1 truncate first-letter:uppercase">{name}
                {detail ? <span className="ml-1.5 text-[var(--text-muted)]">· {detail}</span> : null}
              </span>
              <span className="text-[12px] tabular-nums text-[var(--text-muted)]">{timeOf(clip)}</span>
              <ChevronRight size={13} className="shrink-0 text-[var(--text-faint)]" />
            </button>
            </div>
          );
        })}
      </div>
      {!showFiles && props.onUndo && <button type="button" className="px-2 py-1 text-xs text-[var(--text-muted)] hover:underline" onClick={props.onUndo}>Undo this edit</button>}
      {showFiles ? <>
        <div className="mt-1 flex items-center border-t border-[var(--border)] text-[12px] text-[var(--text-muted)]">
          <button type="button" aria-expanded={details} className="flex flex-1 items-center gap-1 px-2 py-2 hover:text-[var(--text)]" onClick={() => setDetails(!details)}>
            {t('fileChanges.files')} · {props.changes.length} <ChevronDown size={12} className={details ? 'rotate-180' : ''} />
          </button>
          {props.onUndo ? <button type="button" className="px-2 py-2 hover:text-[var(--text)]" onClick={props.onUndo}>{t('fileChanges.undo')}</button> : null}
        </div>
        {details ? <FileChangesList changes={props.changes} /> : null}
      </> : null}
    </div>
  );
}

export function FileChangesList({ changes, onUndo, undone = false }: { changes: FileChange[]; onUndo?: () => void; undone?: boolean }) {
  const t = useT();
  const thread = React.useContext(StickToBottomContext);
  const [all, setAll] = React.useState(false);
  const shown = all ? changes : changes.slice(0, ROWS_SHOWN);
  const hidden = changes.length - shown.length;
  /* opening a row or the rest makes the reply taller: the thread stays where it is, as it does for the work summary */
  const keepPlace = () => thread?.skipNextPin();

  return (
    <div className="min-w-0 overflow-hidden rounded-[var(--r-lg)] border border-[var(--border)] bg-[var(--bg-raised)]">
      {shown.map((change, i) => (
        <FileRow key={change.path} change={change} first={i === 0} onToggle={keepPlace} />
      ))}
      {hidden > 0 || changes.length > ROWS_SHOWN ? (
        <button
          type="button"
          onClick={() => { keepPlace(); setAll((value) => !value); }}
          className="flex h-9 w-full items-center border-t border-[var(--border)] px-3 text-left text-[12.5px] text-[var(--text-faint)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text)]"
        >
          {hidden > 0 ? t('fileChanges.more').replace('{n}', String(hidden)) : t('fileChanges.fewer')}
        </button>
      ) : null}
      {undone ? (
        <div className="flex h-9 items-center gap-2 border-t border-[var(--border)] px-3 text-[12.5px] text-[var(--text-faint)]">
          <Undo2 size={13} className="shrink-0" />{t('fileChanges.undone')}
        </div>
      ) : onUndo ? (
        <button
          type="button"
          onClick={onUndo}
          className="flex h-9 w-full items-center gap-2 border-t border-[var(--border)] px-3 text-left text-[12.5px] text-[var(--text-faint)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text)]"
        >
          <Undo2 size={13} className="shrink-0" />{t('fileChanges.undo')}
        </button>
      ) : null}
    </div>
  );
}

function FileRow({ change, first, onToggle }: { change: FileChange; first: boolean; onToggle: () => void }) {
  const t = useT();
  const [open, setOpen] = React.useState(false);
  const Icon = iconOf(change.path);
  const slash = change.path.lastIndexOf('/');
  const name = change.path.slice(slash + 1);
  const folder = slash > 0 ? change.path.slice(0, slash) : '';
  const lines = change.added != null || change.removed != null;
  const canOpen = Boolean(change.hunks?.length);
  const openMenu = React.useContext(ConversationMenuContext);
  const menu = conversationMenuTrigger(openMenu, { kind: 'file', path: change.path, label: name }, !canOpen);
  const row = (
    <>
      <Icon size={14} aria-hidden className="shrink-0 text-[var(--text-faint)]" />
      <span className={`min-w-0 truncate text-[13px] text-[var(--text)] ${change.change === 'removed' ? 'line-through opacity-70' : ''}`} title={change.path}>
        {name}
        {folder ? <span className="ml-1.5 text-[12px] text-[var(--text-faint)]">{folder}</span> : null}
      </span>
      <span className="ml-auto flex shrink-0 items-center gap-1.5 pl-3 font-mono text-[12px] tabular-nums">
        {lines ? (
          <>
            {change.added ? <span className="text-[var(--ok)]">+{change.added}</span> : null}
            {change.removed ? <span className="text-[var(--err)]">−{change.removed}</span> : null}
          </>
        ) : (
          <span className="font-sans text-[var(--text-faint)]">{t(`fileChanges.${change.change}`)}</span>
        )}
      </span>
      <ChevronRight size={13} aria-hidden className={`shrink-0 text-[var(--text-faint)] transition-transform ${open ? 'rotate-90' : ''} ${canOpen ? '' : 'invisible'}`} />
    </>
  );
  const shell = `flex h-9 w-full min-w-0 items-center gap-2 px-3 text-left ${first ? '' : 'border-t border-[var(--border)]'}`;
  return (
    <div className="min-w-0">
      {canOpen ? (
        <button type="button" aria-expanded={open} onClick={() => { onToggle(); setOpen((value) => !value); }} {...menu}
          className={`${shell} transition-colors hover:bg-[var(--bg-hover)]`}>
          {row}
        </button>
      ) : <div className={shell} role={menu ? 'button' : undefined} tabIndex={menu ? 0 : undefined} {...menu}>{row}</div>}
      {open && change.hunks ? <Hunks hunks={change.hunks} cut={change.cut === true} /> : null}
    </div>
  );
}

/* the changed lines as git shows them: each hunk's place, then its lines, removed (−) and added (+) */
function Hunks({ hunks, cut }: { hunks: FileHunk[]; cut: boolean }) {
  const t = useT();
  return (
    <div className="max-h-[360px] min-w-0 overflow-auto border-t border-[var(--border)] font-mono text-[11.5px] leading-[18px]">
      {hunks.map((hunk, i) => (
        <React.Fragment key={i}>
          <div className="w-max min-w-full whitespace-pre px-3 text-[var(--text-faint)] opacity-80">
            @@ −{hunk.oldStart},{hunk.oldLines} +{hunk.newStart},{hunk.newLines} @@
          </div>
          {hunk.lines.map((line, j) => {
            const sign = line[0];
            return (
              <div key={j} className={`flex w-max min-w-full whitespace-pre pr-3 ${sign === '-' ? 'bg-[var(--err)]/15 text-[var(--err)]' : sign === '+' ? 'bg-[var(--ok)]/15 text-[var(--ok)]' : 'text-[var(--text-faint)]'}`}>
                <span aria-hidden className="w-6 shrink-0 select-none text-center opacity-80">{sign === '-' ? '−' : sign === '+' ? '+' : ''}</span>
                <span>{line.slice(1)}</span>
              </div>
            );
          })}
        </React.Fragment>
      ))}
      {cut ? <div className="px-3 py-1 font-sans text-[12px] text-[var(--text-faint)]">{t('fileChanges.cut')}</div> : null}
    </div>
  );
}
