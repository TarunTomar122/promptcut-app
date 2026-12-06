/**
 * The chat where no project is open (the window's home, the Library shown over it): a conversation is begun here as
 * anywhere, and needs no project first. Its first message makes it one: a folder in the projects library, named from
 * what was said (projectNameFrom), which Studio has as a project from then on; the project opens in its tab with a new
 * conversation, whose chat sends the message (App.tsx `firstMessage`), and the agent works in that folder as in any.
 */
import React from 'react';
import { ArrowUp, ImagePlus, Loader2 } from 'lucide-react';
import { useT } from '@/i18n';
import { HOME_CHAT, type HostFirstFile } from 'promptcut/studio-ui/lib/host.ts';
import { app } from '../app-bridge';
import { projectNameFrom } from '../lib/home-chat';
import { attachmentPill, isAttachmentPill, newAttachmentPillId } from '../lib/attachment-pills';
import { filesFromTransfer, isImageAttachment, isVideoAttachment, makeAttachmentThumb, readFileDataUrl, transferHasFiles, videoFrameDataUrl } from '../lib/composer-attachments';
import { PromptEditor, stripPromptReferenceTokens, type PromptEditorHandle } from './prompt-editor';
import { Tooltip } from './Tooltip';
import beaver from './beaver-wave.webp';

/** A project made in the projects library for a conversation (Studio's createProject: a taken name gets a number). */
async function newProjectFor(name: string): Promise<{ id: string }> {
  const res = await fetch('/api/projects', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) });
  const body = await res.json().catch(() => ({})) as { project?: { id: string }; error?: string };
  if (!res.ok || !body.project) throw new Error(body.error ?? `Studio answered ${res.status}`);
  return body.project;
}

/**
 * A file brought into the message here: a pill in it (a picture shown from the file itself), until the message goes
 * with it to the project's chat (HostFirstFile), which takes it in as its own.
 */
interface HomeFile { id: string; file: File; name: string; kind: 'image' | 'document'; size: number; previewUrl?: string; thumb?: string }

/* what the app lets a first message bring (src/main.mjs FIRST_FILES_MAX, FIRST_FILE_BYTES) */
const FILES_MAX = 40;
const FILE_BYTES = 64 * 1024 * 1024;

const pathOf = (file: File) =>
  (window as unknown as { promptcutDesktop?: { pathForFile?: (f: File) => string } }).promptcutDesktop?.pathForFile?.(file) || undefined;

/**
 * How each goes, decided before anything is read or made: a picture with its bytes (its agent sees it) unless too big,
 * then by its path; any other file by its path. One with no path of its own (pasted) goes with its bytes, if it is not
 * a video and not too big; otherwise the message cannot take it, and says which (`refused`).
 */
function planHandOver(files: readonly HomeFile[]): { plan: { f: HomeFile; path?: string; bytes: boolean }[] } | { refused: HomeFile } {
  const plan = [];
  for (const f of files) {
    const path = pathOf(f.file);
    const small = f.size <= FILE_BYTES;
    if (!path && (!small || isVideoAttachment(f.file))) return { refused: f };
    plan.push({ f, ...(path ? { path } : {}), bytes: small && (f.kind === 'image' || !path) });
  }
  return { plan };
}

export function HomeChat({ banners }: { banners: React.ReactNode }) {
  const t = useT();
  const editor = React.useRef<PromptEditorHandle>(null);
  const [text, setText] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  /* files dropped or pasted in, and those whose pill is still in the words */
  const [files, setFiles] = React.useState<HomeFile[]>([]);
  const [inText, setInText] = React.useState<ReadonlySet<string>>(() => new Set());
  const [dropping, setDropping] = React.useState(false);
  /* each one's small picture as it is being made: the message waits for it as it goes (a video's frame is all it has) */
  const thumbs = React.useRef(new Map<string, Promise<string | undefined>>());
  /* the pictures' blob: addresses, let go when this chat goes */
  const urls = React.useRef(files);
  urls.current = files;
  React.useEffect(() => () => { for (const f of urls.current) if (f.previewUrl) URL.revokeObjectURL(f.previewUrl); }, []);
  const pills = React.useMemo(() => files.map(attachmentPill), [files]);
  const attach = (incoming: File[], point?: { x: number; y: number }) => {
    if (!incoming.length) return;
    const added = incoming.map((file): HomeFile => {
      const image = isImageAttachment(file);
      return { id: newAttachmentPillId(), file, name: file.name || (image ? 'image.png' : 'file'), kind: image ? 'image' : 'document', size: file.size, ...(image ? { previewUrl: URL.createObjectURL(file) } : {}) };
    });
    setFiles((list) => [...list, ...added]);
    editor.current?.insertReferences(added.map(attachmentPill), point);
    /* a small picture of each, kept with the message: a picture's own, a video's frame */
    for (const f of added) {
      const made = f.kind === 'image' ? readFileDataUrl(f.file) : isVideoAttachment(f.file) ? videoFrameDataUrl(f.file) : null;
      if (!made) continue;
      const thumb = made.then(makeAttachmentThumb).catch(() => undefined);
      thumbs.current.set(f.id, thumb);
      void thumb.then((done) => { if (done) setFiles((list) => list.map((one) => (one.id === f.id ? { ...one, thumb: done } : one))); });
    }
  };
  const start = async () => {
    const said = text.trim();
    const sent = files.filter((f) => inText.has(f.id));
    if ((!said && !sent.length) || busy || !app.openConversation) return;
    setError(null);
    /* what cannot go is said before any project is made, and the message stays as it is */
    if (sent.length > FILES_MAX) { setError(t('home.tooManyFiles').replace('{max}', String(FILES_MAX))); return; }
    const planned = planHandOver(sent);
    if ('refused' in planned) { setError(t('home.fileNotOnDisk').replace('{name}', planned.refused.name)); return; }
    setBusy(true);
    try {
      const handed: HostFirstFile[] = [];
      /* one after another: a few pictures' bytes at a time in memory, never all of them at once */
      for (const { f, path, bytes } of planned.plan) {
        const thumb = f.thumb ?? await Promise.race([thumbs.current.get(f.id) ?? Promise.resolve(undefined), new Promise<undefined>((done) => setTimeout(done, 4000))]);
        handed.push({
          id: f.id, name: f.name, type: f.file.type, size: f.size, ...(path ? { path } : {}),
          ...(bytes ? { bytes: await f.file.arrayBuffer() } : {}), ...(thumb ? { thumb } : {}),
        });
      }
      const words = stripPromptReferenceTokens(said).replace(/\s+/g, ' ').trim();
      const project = await newProjectFor(projectNameFrom(words || sent[0]!.name.replace(/\.[^.]+$/, ''), t('home.untitled')));
      await app.openConversation(project.id, null, said, handed);
      editor.current?.clear();
      setText('');
      for (const f of files) if (f.previewUrl) URL.revokeObjectURL(f.previewUrl);
      thumbs.current.clear();
      setFiles([]);
    } catch (e) {
      setError(t('home.failed').replace('{error}', e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(false);
    }
  };
  /* a new chat asked for where no project is open (the sidebar's, the search's): the words go here */
  React.useEffect(() => {
    const take = () => requestAnimationFrame(() => editor.current?.focus());
    window.addEventListener(HOME_CHAT, take);
    return () => window.removeEventListener(HOME_CHAT, take);
  }, []);
  const canStart = Boolean(text.trim()) && !busy && Boolean(app.openConversation);
  return (
    <aside data-home-chat="" data-chat-drop=""
      /* a picture or a video from the disk dropped anywhere here goes into the message, a pill where it was let go */
      onDragOver={(event) => {
        if (!transferHasFiles(event.dataTransfer)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
        setDropping(true);
      }}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropping(false); }}
      onDrop={(event) => {
        setDropping(false);
        if (!transferHasFiles(event.dataTransfer)) return;
        event.preventDefault();
        event.stopPropagation();
        attach(filesFromTransfer(event.dataTransfer), { x: event.clientX, y: event.clientY });
      }}
      className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-panel)]">
      {dropping ? (
        <div aria-hidden className="pointer-events-none absolute inset-2 z-30 grid place-items-center rounded-[var(--r-xl)] border-2 border-dashed border-[var(--accent)] bg-[color-mix(in_srgb,var(--bg-panel)_95%,transparent)] backdrop-blur-[2px]">
          <div className="flex flex-col items-center gap-2 text-[var(--text)]">
            <ImagePlus size={26} className="text-[var(--accent)]" />
            <span className="text-[13px] font-medium">{t('composer.dropHere')}</span>
          </div>
        </div>
      ) : null}
      <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
        <img src={beaver} alt="" width={58} height={59} draggable={false} className="h-[58px] w-auto select-none" />
        <h2 className="promptcut-display text-[26px] leading-[28px] text-[var(--text)]">{t('home.title')}</h2>
        <p className="max-w-[300px] text-[13px] leading-[18px] text-[var(--text-muted)]">{t('home.note')}</p>
      </div>
      {/* the chat fills the place right of the sidebar at the home (shell/desktop-home): the composer keeps a width one reads */}
      <div className="mx-auto flex w-full shrink-0 flex-col gap-2 px-3 pb-3" style={{ maxWidth: 760 }}>
        {banners}
        {error ? <p role="alert" className="px-1 text-[12px] leading-snug text-[var(--err)]">{error}</p> : null}
        <div data-prompt-shell="" className="promptcut-composer rounded-[var(--r-xl)] border border-[var(--border-strong)] bg-[var(--chat-composer-bg)] transition-[border-color,box-shadow] duration-150">
          <div className="flex items-end gap-2 py-2 pl-3.5 pr-2">
            <div className="min-w-0 flex-1">
              <PromptEditor
                ref={editor}
                defaultValue=""
                references={pills}
                onChange={(state) => { setText(state.text); setInText(new Set(state.references.filter((r) => isAttachmentPill(r.id)).map((r) => r.id))); }}
                onPasteFiles={(pasted) => attach(pasted)}
                showsDropCaret={transferHasFiles}
                onSubmit={() => void start()}
                removeLabel={t('library.removeReference')}
                placeholder={t('home.placeholder')}
                minHeight={22}
                maxHeight={158}
                contentClassName="py-[3px] text-[14px] leading-[22px] text-[var(--text)]"
              />
            </div>
            <Tooltip label={t('home.send')} shortcut="Enter">
              <button type="button" data-home-send="" onClick={() => void start()} disabled={!canStart} aria-label={t('home.send')}
                className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-100 ${canStart ? 'bg-[var(--accent)] text-[var(--on-accent)] hover:bg-[var(--primary-hover)]' : 'bg-[var(--bg-pressed)] text-[var(--text-faint)]'}`}>
                {busy ? <Loader2 size={14} className="animate-spin" /> : <ArrowUp size={16} strokeWidth={2.2} />}
              </button>
            </Tooltip>
          </div>
        </div>
      </div>
    </aside>
  );
}
