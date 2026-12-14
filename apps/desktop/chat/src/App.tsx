/**
 * The chat beside Studio: a conversation with an agent (the app's own, or the person's own Claude Code or Codex) about
 * the project Studio shows; switching projects there switches the conversations here.
 *
 * Kept on this Mac: the sessions per project folder (lib/local-sessions), each turn and what the agent did in it
 * (lib/local-agent-run's saved turns).
 */
import { shortBrief } from './lib/short-brief';
import React from 'react';
import { createPortal } from 'react-dom';
import { navigationSessions } from '../../src/session-navigation.mjs';
import { ArrowDown, ArrowUp, AtSign, Blocks, ChevronDown, ChevronLeft, Palette, Coins, Folder, ImagePlus, Inbox, ListPlus, Loader2, Paperclip, Play, Plus, Square, X } from 'lucide-react';
import { buildPromptDisplay, type Turn } from '@promptcut/shared';
import { useT, useUiLocale } from '@/i18n';
import { ConversationManager, ConversationTitle } from '@/components/ConversationSessionBar';
import { ProjectConversation, TurnRevertContext, TurnUndoContext, primeStoredTranscript } from '@/components/ProjectConversation';
import { ConversationMenuProvider, type ConversationTarget } from '@/components/ConversationMenu';
import { LearningsDialog } from '@/components/LearningsDialog';
import { ActAssetUrlContext } from '@/components/AgentActivityRow';
import { LearningsOpenContext } from '@/components/LearningProposalCard';
import { PlanActionsContext, planActions } from '@/components/PlanCard';
import { setLearningsConversation } from '@/lib/learnings';
import type { ProjectVersion } from '@/components/project-version';
import { ProjectStarters } from '@/components/ProjectStarters';
import { HomeChat } from '@/components/HomeChat';
import { AttachmentPreview, type AttachmentPreviewItem } from '@/components/AttachmentPreview';
import { ModelPopover } from '@/components/ModelPopover';
import { Popover } from '@/components/Popover';
import { AddSkillDialog, type PickedSkill } from '@/components/AddSkill';
import { SKILLS_CHANGED } from 'promptcut/studio-ui/lib/project-sources.ts';
import { CardActions, CardButton, ComposerCard } from '@/components/ComposerCard';
import { AgentPermissionCard } from '@/components/AgentPermissionCard';
import { LocalAgentQuestionCard } from '@/components/TurnQuestionCard';
import { Tooltip } from '@/components/Tooltip';
import { QueuedMessages, type QueuedBubble } from '@/components/QueuedMessages';
import { createMessageQueue, useQueuedMessages, useQueuePaused, useQueueVersion } from '@/lib/message-queue';
import { StickToBottomContext, useStickToBottom, useTailSpacer } from '@/components/useStickToBottom';
import { PromptEditor, PromptPill, PromptPillHoverContext, PromptPillRevealContext, activatedSkillIds, fileReferenceId, fileReferencePath, promptReferenceToken, resolvePromptReferences, skillReferenceId, skillReferencePackage, splitPromptReferenceText, type MentionProvider, type PromptEditorHandle, type PromptEditorState, type PromptPillHover, type PromptReference } from '@/components/prompt-editor';
import { filesFromTransfer, transferHasFiles } from '@/lib/composer-attachments';
import { PROMPT_PICTURES_MAX, attachedPictures, attachmentBlocker, formatFileSize, turnAttachments, useDesktopAttachments, type DesktopAttachment } from '@/lib/desktop-attachments';
import { attachmentPill, attachmentsInText, attachmentWords, isAttachmentPill, projectFilePath, sentPill } from '@/lib/attachment-pills';
import { deriveProjectTurns } from '@/lib/project-versions';
import { makePlaceholder, mergeAssetLists } from '@/lib/asset-lists';
import { isEmptyBackgroundTurn } from '@/lib/unprompted';
import {
  answerLocalAgentPermission,
  answerLocalAgentQuestion,
  cancelLocalAgentTurn,
  createLocalAgentTurn,
  finishRunningLocalTurn,
  loadLocalAgentTurns,
  localAgentTurn,
  makeLocalAgentTurnId,
  onUnpromptedTurn,
  recoverLocalAgentTurns,
  registerRunningLocalTurn,
  runLocalAgentTurn,
  runningLocalTurns,
  recoverLoggedTurns,
  restingItems,
  saveLocalAgentTurn,
  undoLocalAgentTurn,
  useAgentContext,
  useLocalAgentTurn,
  useRunningLocalTurns,
  useWaitingLocalTurns,
  waitForRunningLocalTurn,
  type LocalAgentTurn,
  type LocalTranscriptStore,
} from '@/lib/local-agent-run';
import { desktopBridge, type LocalAgentFailure, type LocalAgentId, type LocalAgentTurnMeta, type ModelConnectionFailure, type PromptImage } from '@/lib/desktop-bridge';
import { withConversationSoFar, withInterruptedTask } from '@/lib/conversation-so-far';
import { undoNotes } from '@/lib/undo-notes';
import { forkConversation, forkTitle } from '../../src/conversation-fork.mjs';
import { referencePictures } from '@/lib/ref-pictures';
import type { TurnFileChanges } from '@/lib/file-changes';
import { readBalance, type TurnBalance } from '@/lib/balance';
import { BalanceNotice } from '@/components/BalanceNotice';
import { CopyDiagnostics } from '@/components/CopyDiagnostics';
import { Notice, type NoticeTone } from '@/components/NoticeCard';
import { ModelConnectionDetails } from '@/components/ModelConnectionDetails';
import { accountName, accountTrouble } from '@/lib/account-trouble';
import { accountModel, accountModelOf, routeWithoutKey } from '@/lib/route-without-key';
import { keptNote, ProjectFolderContext, readStudioProject } from '@/lib/studio-film';
import { studioRefsFromTransfer, transferHasStudioRefs } from '@/lib/studio-transfer';
import { agentModelSummary, agentOptions, currentAgent, effectivePrefs, offeredOption, useLocalAgents } from '@/state/local-agent-store';
import { useLiveActivityFromStore } from '@/lib/live-activity';
import { loadLastSession, loadSessions, newSession, saveLastSession, saveSessions } from '@/lib/local-sessions';
import type { ProjectSessionItem } from '@/lib/project-sessions';
import { conversationAgent, conversationAgentOverrides, conversationPrefs, conversationPrefsAfterTurn, keptPrefs } from '@/lib/conversation-agent';
import { isAgentId } from '../../src/agent-definitions.mjs';
import type { TranscriptItem } from '@/lib/agent-transcript';
import type { HostConversationEdit } from 'promptcut/studio-ui/lib/host.ts';
import type { HostFirstFile } from 'promptcut/studio-ui/lib/host.ts';
import { app, type FfmpegState, type Project, type Reference, type ReferenceSelection, type SkillListing, type StudioAsk } from './app-bridge';
import { plainReference } from 'promptcut/studio-ui/lib/references.ts';
import { Divider } from './components/Divider';
import { draftRefs, linkOfRef, pillCard, refFromPill, refPill, sameStudioThing, selectionMoment, selectionRange, selectionRefs, studioReferencesText } from './studio-refs';
import { inChat } from './lib/chat-layer';
import { escStopper } from './lib/esc-stop';
import { chatTurns, dropChatTurns, putChatTurn, setProjectPlanFirst, useProjectChat, useProjectPlanFirst } from './lib/chat-store';
import { givenAfter, pagesToSend } from './lib/skill-pages';
import { switchesNote } from './lib/plugin-switches';
import { ChatProjectContext, WaitingContext } from './lib/developer';
import { blockOpensSettings, blockWords, sendBlock, type SendBlock } from './lib/send-blocker';
import { draftKeeper, pageDraftStorage, readDraft, keepDraft } from './lib/composer-draft-store';

const NO_ITEMS: TranscriptItem[] = [];
const EMPTY_STORE: LocalTranscriptStore = { get: () => NO_ITEMS, subscribe: () => () => {} };
interface ChatMessage {
  id: string;
  sessionId: string;
  agent: LocalAgentId;
  instruction: string;
  display: Turn['promptDisplay'];
  broll?: Turn['broll'];
  refs: Reference[];
  files: Array<Omit<DesktopAttachment, 'file' | 'previewUrl'>>;
  skills: string[];
}

/** A stop during preparation leaves the original message ready to send when the task is continued. */
type ChatTurn = Turn & { unsent?: ChatMessage; modelConnection?: ModelConnectionFailure };

/**
 * A message written while the agent was at work in its conversation, waiting for the turn to end (lib/message-queue):
 * what it will send, the files it took from the composer, and the composer as it was, to put back if it is edited.
 */
interface QueuedMessage {
  id: string;
  message: ChatMessage;
  files: DesktopAttachment[];
  draft: { text: string; studio: Map<string, Reference>; files: PromptReference[]; skills: PromptReference[] };
}
/* outside the chat's components: kept as conversations and projects are switched (for this launch) */
const messageQueue = createMessageQueue<QueuedMessage>();

const isActive = (turn: Turn | undefined) => turn?.status === 'generating' || turn?.status === 'failing' || turn?.status === 'canceling';
const STOPPED = { status: 'cancelled', cancelReason: 'user' } as const;

/** how often a running turn is kept, at most (it changes with every word) */
const KEEP_RUNNING_MS = 1500;

/** how full the agent's context gets before the chat says a new conversation would work better */
const CONTEXT_NOTICE_SHARE = 0.85;

/** On a video's thumbnail: it plays, it is not a picture. */
/* between the chat's root (the add-skill dialog) and the project's chat: a skill added, a skill to make */
const MAKE_SKILL = 'promptcut:make-skill';

export function App({ initialProject, initialSelection, initialFfmpeg }: {
  initialProject: Project | null;
  initialSelection: ReferenceSelection | null;
  initialFfmpeg: FfmpegState;
}) {
  const t = useT();
  const [project, setProject] = React.useState<Project | null>(initialProject);
  const [ffmpeg, setFfmpeg] = React.useState<FfmpegState>(initialFfmpeg);
  const [browser, setBrowser] = React.useState<{ state: string; message?: string } | null>(null);
  const [studioFailed, setStudioFailed] = React.useState<string | null>(null);
  const [selection, setSelection] = React.useState<ReferenceSelection | null>(initialSelection);
  /* the project's assets open over this column (Studio draws them; the chat keeps only its composer, below them) */
  const [assetsOpen, setAssetsOpen] = React.useState<boolean>(() => app.assetsOpen?.() ?? false);
  const [assetsOverlay, setAssetsOverlay] = React.useState(() => app.assetsOverlay?.() ?? app.assetsOpen?.() ?? false);
  React.useEffect(() => {
    const stops = [
      app.onAssets(open => { setAssetsOpen(open); if (!app.onAssetsOverlay) setAssetsOverlay(open); }),
      ...(app.onAssetsOverlay ? [app.onAssetsOverlay(setAssetsOverlay)] : []),
      app.onProject(setProject),
      app.onSelection(setSelection),
      app.onFfmpeg(setFfmpeg),
      app.onStudioBrowser(setBrowser),
      app.onStudioFailed(setStudioFailed),
    ];
    return () => { for (const stop of stops) stop(); };
  }, []);

  /* "Add a skill" in the examples (on a project or a new tab's launcher): its dialog, here at the root so it opens on
     either; naming the one added and making one with the agent only where a project's chat is */
  const [addingSkill, setAddingSkill] = React.useState(false);
  React.useEffect(() => app.onAddSkill?.(() => setAddingSkill(true)), []);

  /* the project's chat record, read from its folder before its conversation shows */
  const chatReady = useProjectChat(project);
  const ffState = typeof ffmpeg === 'object' && ffmpeg ? ffmpeg : null;
  /* what Studio and its tools tell, as notices on the composer: each closed stays closed for what it said */
  const [closed, setClosed] = React.useState<ReadonlySet<string>>(() => new Set());
  const notice = (key: string, tone: NoticeTone, text: React.ReactNode, closable = true) => (closed.has(key) ? null : (
    <Notice key={key} tone={tone} {...(closable ? { onClose: () => setClosed((set) => new Set(set).add(key)) } : {})}>{text}</Notice>
  ));
  const banners = (
    <>
      {studioFailed ? notice(`studio:${studioFailed}`, 'error', t('banner.studioFailed').replace('{error}', studioFailed)) : null}
      {ffmpeg === false ? notice('ffmpeg:missing', 'warn', <>{t('banner.ffmpegMissing')} <code className="font-mono">{navigator.platform.startsWith('Win') ? 'winget install ffmpeg' : 'brew install ffmpeg'}</code></>) : null}
      {ffState?.state === 'downloading' ? notice('ffmpeg:downloading', 'info', t('banner.ffmpegDownloading').replace('{n}', String(Math.round((ffState.progress ?? 0) * 100)))) : null}
      {ffState?.state === 'failed' ? notice(`ffmpeg:${ffState.message ?? ''}`, 'error', t('banner.ffmpegFailed').replace('{error}', ffState.message ?? '')) : null}
      {browser?.state === 'downloading' ? notice('browser:downloading', 'info', t('banner.browserDownloading')) : null}
      {browser?.state === 'failed' ? notice(`browser:${browser.message ?? ''}`, 'error', t('banner.browserFailed').replace('{error}', browser.message ?? '')) : null}
    </>
  );

  const onProject = Boolean(project) && /^\/projects\//.test(location.pathname);
  return (
    <div className={`relative flex h-full flex-col ${assetsOverlay ? '' : 'bg-[var(--bg-panel)]'}`}>
      {addingSkill ? (
        <AddSkillDialog onClose={() => setAddingSkill(false)} onAdded={async () => { window.dispatchEvent(new Event(SKILLS_CHANGED)); }}
          onPick={onProject ? (skill) => app.useSkill?.(skill) : undefined}
          onMake={onProject ? () => window.dispatchEvent(new Event(MAKE_SKILL)) : undefined} />
      ) : null}
      {/* shell.css owns the single line below the window's top bar. The seam on the right is the resize handle. */}
      <Divider />
      <div className="flex min-h-0 flex-1 flex-col">
        {project && chatReady
          ? <ChatPane key={`${project.id}:${project.path}`} project={project} banners={banners} selection={selection && selection.projectId === project.id ? selection : null} assetsOpen={assetsOpen} assetsOverlay={assetsOverlay} />
          /* no project open (the window's home): a conversation begun here makes a folder of its own (HomeChat) */
          : !project && !/^\/projects\//.test(location.pathname) ? <HomeChat banners={banners} />
          : (
            <aside className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-panel)]">
              <div className="flex flex-1 items-center justify-center"><Loader2 size={16} className="animate-spin text-[var(--text-faint)]" /></div>
              <div className="flex shrink-0 flex-col gap-2 px-4 pb-3 empty:hidden">{banners}</div>
            </aside>
          )}
      </div>
    </div>
  );
}

/**
 * One project's conversation column: the session bar, the conversation and the composer, and the turns run with
 * the person's agent (start a turn, put back a turn a reload interrupted, settle and keep it).
 */
/** the app tells no placement: nothing to listen to */
const noPlacementChange = () => () => {};

function ChatPane({ project, banners, selection, assetsOpen, assetsOverlay }: { project: Project; banners: React.ReactNode; selection: ReferenceSelection | null; assetsOpen: boolean; assetsOverlay: boolean }) {
  const t = useT();
  const projectKey = project.path;

  /* ── sessions ── */
  const [sessions, setSessions] = React.useState<ProjectSessionItem[]>(() => loadSessions(projectKey));
  const [sessionId, setSessionId] = React.useState<string>(() => {
    const last = loadLastSession(projectKey);
    const list = loadSessions(projectKey);
    return last && list.some((s) => s.id === last) ? last : list[0]?.id ?? newSession().id;
  });
  const shownSession = React.useRef(sessionId);
  /* the conversation shown when the chat was last open (before a reload): a new chat's unsent draft is kept under it */
  const shownBefore = React.useRef(loadLastSession(projectKey));
  // Each conversation owns its unsent choice. Studio owns the project preference.
  type Style = NonNullable<Turn['broll']>['style'];
  const [projectStyle, setProjectStyle] = React.useState<Style>();
  const [styleProblem, setStyleProblem] = React.useState(false);
  const [styleOverrides, setStyleOverrides] = React.useState<Map<string, Style>>(() => new Map());
  const override = styleOverrides.get(sessionId);
  const setOverride = React.useCallback((style: Style | undefined) => setStyleOverrides(previous => {
    const next = new Map(previous);
    if (style === undefined) next.delete(sessionId);
    else next.set(sessionId, style);
    return next;
  }), [sessionId]);
  const selectedStyle = override === undefined ? projectStyle : override;
  const projectBrief: Turn['broll'] = projectStyle === undefined ? undefined : { style: projectStyle, once: false };
  React.useEffect(() => {
    const receive = (event: Event) => {
      const data = (event as CustomEvent).detail;
      if (data?.projectId !== project.id) return;
      setProjectStyle(data.style);
      setStyleProblem(Boolean(data.problem));
      if (!data.enabled) setStyleOverrides(new Map());
    };
    window.addEventListener('promptcut:broll-state', receive);
    window.dispatchEvent(new CustomEvent('promptcut:broll-query', { detail: { projectId: project.id } }));
    return () => window.removeEventListener('promptcut:broll-state', receive);
  }, [project.id]);
  const browseStyles = () => window.dispatchEvent(new CustomEvent('promptcut:broll-directions', {
    detail: { projectId: project.id, override, once: setOverride, applied: () => setOverride(undefined) },
  }));
  React.useEffect(() => { saveLastSession(projectKey, sessionId); }, [projectKey, sessionId]);
  const touchSession = React.useCallback((id: string, patch: (s: ProjectSessionItem) => Partial<ProjectSessionItem>) => {
    setSessions((list) => {
      const now = new Date().toISOString();
      const found = list.find((s) => s.id === id);
      const base = found ?? { ...newSession(), id };
      const next = { ...base, ...patch(base), updatedAt: now };
      const out = [next, ...list.filter((s) => s.id !== id)];
      saveSessions(projectKey, out);
      return out;
    });
  }, [projectKey]);
  /* renamed, pinned or archived: changed where it is, its day kept (touchSession's is for being talked in) */
  const editSession = React.useCallback((id: string, patch: Partial<ProjectSessionItem>) => {
    setSessions((list) => {
      const out = list.some((s) => s.id === id)
        ? list.map((s) => (s.id === id ? { ...s, ...patch } : s))
        : [{ ...newSession(), id, ...patch }, ...list];
      saveSessions(projectKey, out);
      return out;
    });
  }, [projectKey]);
  /* the conversation shown is read: its unread mark (the sidebar's dot) goes as it is opened */
  React.useEffect(() => {
    if (loadSessions(projectKey).find((s) => s.id === sessionId)?.unread) editSession(sessionId, { unread: false });
  }, [projectKey, sessionId, editSession]);
  /* the workbenches beside each conversation (its tabs, the one in front) are Studio's to keep, by the conversation
     shown (published below): Studio lib/workbench-start */

  /* ── turns: the ones kept on this Mac, and the one running now ── */
  const readTurns = (id: string): Turn[] => {
    const saved = loadLocalAgentTurns(projectKey, id);
    for (const entry of saved) primeStoredTranscript(entry.turn.id, entry.items);
    const live = runningLocalTurns(projectKey).filter((r) => r.sessionId === id).map((r) => r.turn);
    return mergeAssetLists([...saved.map((entry) => entry.turn), ...live], []);
  };
  const [turns, setTurns] = React.useState<Turn[]>(() => readTurns(sessionId));
  const resumeRequests = React.useRef(new Map<string, () => void>());
  const [, renderResume] = React.useReducer((revision: number) => revision + 1, 0);
  const [rev, bump] = React.useReducer((n: number) => n + 1, 0);
  /* read again in the render that shows another conversation (or is asked to), not after it: the one shown is never
     drawn empty for a frame (the skills of a new one flashing in between) */
  const [readFor, setReadFor] = React.useState({ session: sessionId, rev });
  if (readFor.session !== sessionId || readFor.rev !== rev) {
    setReadFor({ session: sessionId, rev });
    setTurns(readTurns(sessionId));
  }

  /** This turn is over: the Mac keeps it, the conversation shows it as it ended. */
  function settleLocalTurn(meta: LocalAgentTurnMeta, turn: LocalAgentTurn, patch: Partial<ChatTurn & TurnBalance>): ChatTurn {
    const id = meta.turnId;
    /* it failed: what waits in its conversation does not follow it on its own (Send now carries on) */
    if (patch.status === 'error') messageQueue.pause(meta.projectId, meta.sessionId);
    finishRunningLocalTurn(id);
    /* the model that answered, for an agent whose session names none (GitHub Copilot's): its footer says it */
    if (turn.model) patch = { ...patch, localAgent: { id: meta.agent, model: turn.model } };
    const done: ChatTurn = { ...(meta.turn as ChatTurn), ...patch, updatedAt: new Date().toISOString() };
    primeStoredTranscript(id, turn.items);
    saveLocalAgentTurn(meta.projectId, done, turn.items);
    /* a turn the agent started by itself that ended with nothing in it leaves no line behind */
    setTurns((list) => (isEmptyBackgroundTurn(done, turn.items)
      ? list.filter((item) => item.id !== id)
      : list.map((item) => (item.id === id ? { ...item, ...patch, updatedAt: done.updatedAt } : item))));
    return done;
  }

  /* The project's serving URL for audio links in replies (lib/studio-film). */
  const [projectFolder, setProjectFolder] = React.useState<string | null>(null);
  React.useEffect(() => {
    let current = true;
    setProjectFolder(null);
    void readStudioProject(project.id).then((folder) => { if (current) setProjectFolder(folder); });
    return () => { current = false; };
  }, [project.id]);

  const [chatRestored, setChatRestored] = React.useState(false);
  /* the page was reloaded while a turn ran (the window, its session and the agent stayed): put it back */
  React.useEffect(() => {
    let alive = true;
    void recoverLocalAgentTurns(projectKey).then((list) => {
      if (!alive) return;
      for (const r of list) {
        registerRunningLocalTurn({
          id: r.meta.turnId, projectId: projectKey, projectTitle: r.meta.projectTitle, sessionId: r.meta.sessionId,
          agent: r.meta.agent, prompt: r.meta.prompt, startedAt: r.meta.startedAt, turn: r.meta.turn as Turn,
        });
        bump();
        void r.finished.then((result) => {
          if (result.ok) settleLocalTurn(r.meta, r.turn, result.stopReason === 'cancelled' ? STOPPED : { status: 'ready' });
          else if (r.turn.interrupted) settleLocalTurn(r.meta, r.turn, STOPPED);
          else {
            const reason = result.error.replace(/^Internal error:\s*/i, '').trim() || result.error;
            const balance = readBalance(result.balance);
            r.turn.patch(balance ? { balance } : { error: reason });
            settleLocalTurn(r.meta, r.turn, { status: 'error', error: reason, modelConnection: result.modelConnection, ...(balance ? { balance } : {}) });
          }
        }).finally(() => { r.ack(); bump(); afterStop(r.meta.turnId); });
      }
      /* then the turns only the logs have (the app closed on them before they were kept): made again, and shown */
      return recoverLoggedTurns(projectKey).then((made) => { if (made && alive) bump(); });
    }).catch(() => {}).finally(() => { if (alive) setChatRestored(true); });
    return () => { alive = false; };
    // settleLocalTurn only reads stable setters
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectKey]);

  /* the shown conversation's only: for the moment after another tab is shown, `turns` are still the last one's */
  const ordered = React.useMemo(
    () => turns.filter((turn) => turn.sessionId === sessionId).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)),
    [turns, sessionId],
  );
  const asset: ChatTurn | undefined = ordered.at(-1);
  const localTurn = useLocalAgentTurn(asset?.id ?? null);
  const agentInterrupted = Boolean(localTurn?.state.error);
  const active = isActive(asset) && !agentInterrupted;
  const blank = ordered.length === 0;
  const opLog = React.useMemo(() => (blank ? [] : deriveProjectTurns(ordered, [], asset?.id ?? null)), [blank, ordered, asset?.id]);

  /* why the last turn failed: as it happened, or, the chat opened again on it (the app restarted), as it was kept */
  const turnError = localTurn ? localTurn.state.error : asset?.status === 'error' && !(asset as Turn & TurnBalance).balance ? asset.error ?? null : null;
  const modelConnection = asset?.modelConnection;
  const oldConnectionError = (asset?.localAgent?.id === 'promptcut' || asset?.localAgent?.id === 'byok')
    && (turnError === 'Connection error.' || turnError === 'terminated'
      || turnError === 'The connection to the model service was interrupted. Continue to pick up this task.');
  const errorNoticeKey = `error:${asset?.id}:${asset?.updatedAt}:${turnError}`;
  const liveStore = localTurn?.turn.store ?? EMPTY_STORE;
  const activity = useLiveActivityFromStore(liveStore, localTurn?.state.thinking ?? false, false);

  /* ── the agent ── */
  const la = useLocalAgents();
  React.useEffect(() => { la.hydrate(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  /* the agent this conversation used and its options, whatever was picked since in another one; a new conversation
     takes the one picked last (lib/conversation-agent). A conversation from before they kept it: its last turn's agent */
  const shownSessionItem = sessions.find((s) => s.id === sessionId);
  const overrides = conversationAgentOverrides(shownSessionItem);
  const lastTurnAgent = asset?.sessionId === sessionId ? asset.localAgent?.id : undefined;
  const usedAgent = [overrides?.agent, lastTurnAgent].find((id): id is LocalAgentId => Boolean(id) && isAgentId(id));
  const agent = conversationAgent(usedAgent, la.roster, currentAgent(la));
  const agentReady = Boolean(la.roster?.some((a) => a.id === agent && a.shown && a.status === 'ready'));
  const agentPrefs = conversationPrefs(la.prefs, overrides?.agentPrefs);
  /** the agent or an option changed in the menu: kept on this conversation, once it has said something (a new one
      takes the pick); not a use of it, so it keeps its place in the list */
  const keepOnSession = React.useCallback((patch: (s: ProjectSessionItem) => Partial<ProjectSessionItem>) => {
    setSessions((list) => {
      if (!list.some((s) => s.id === sessionId && s.turns > 0)) return list;
      const out = list.map((s) => (s.id === sessionId ? { ...s, ...patch(s) } : s));
      saveSessions(projectKey, out);
      return out;
    });
  }, [projectKey, sessionId]);

  /* what an agent's command asks before it spends: above the composer, as the agent's own questions are */
  const spendAsks = React.useSyncExternalStore((change) => app.asks.onChange(change), app.asks.get);
  const spendAsk = spendAsks[0] ?? null;

  /* ── the composer ── */
  const thread = useStickToBottom();
  /* scrolled away from the conversation's start: what passes under the session bar fades into it */
  const [scrolled, setScrolled] = React.useState(false);
  const tail = useTailSpacer(thread.viewport, thread.pinIfFollowing, active);
  const composerRef = React.useRef<PromptEditorHandle>(null);
  const [unsentAsks, setUnsentAsks] = React.useState<{ projectKey: string; sessionId: string; request: StudioAsk; broll?: Turn['broll'] }[]>([]);
  const heldHere = unsentAsks.filter((item) => item.projectKey === projectKey && item.sessionId === sessionId);
  // A project may close before the very first turn. Only recover visible plain
  // text here. Opening a saved conversation never arms a send.
  const pendingStart = typeof shownSessionItem?.pendingStart === 'string' ? shownSessionItem.pendingStart : '';
  const unsentAsk: { request: StudioAsk; broll?: Turn['broll'] } | undefined = pendingStart
    ? { request: { text: pendingStart, refs: [] }, broll: projectBrief }
    : heldHere[0];
  const heldCount = heldHere.length + Number(Boolean(pendingStart));
  /* the composer and what stands on it (a question, a permission): its height is all this view keeps while the assets
     are open, the drawer above meeting it */
  const composerBlockRef = React.useRef<HTMLDivElement>(null);
  /* the way back to the chat, over the middle of the drawer only: beside it the drawer runs on down to the composer */
  const backRowRef = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    const block = composerBlockRef.current;
    if (!block) return undefined;
    const tell = () => {
      const height = Math.ceil(block.getBoundingClientRect().height);
      const back = Math.floor(backRowRef.current?.getBoundingClientRect().height ?? 0);
      /* the way back stands on the drawer itself, nothing shading it: the panel's color begins under it */
      block.style.setProperty('--back-row', `${back}px`);
      app.setComposerHeight(height, height - back);
    };
    tell();
    const seen = new ResizeObserver(tell);
    seen.observe(block);
    return () => seen.disconnect();
  }, []);
  const [followUp, setFollowUp] = React.useState('');
  const [followUpRefs, setFollowUpRefs] = React.useState<PromptReference[]>([]);
  /** what the person pointed at in Studio for this message, by pill id */
  const [studioRefs, setStudioRefs] = React.useState<Map<string, Reference>>(() => new Map());
  const [online, setOnline] = React.useState(() => navigator.onLine);
  React.useEffect(() => {
    const changed = () => setOnline(navigator.onLine);
    window.addEventListener('online', changed);
    window.addEventListener('offline', changed);
    return () => { window.removeEventListener('online', changed); window.removeEventListener('offline', changed); };
  }, []);
  const [followUpError, setFollowUpError] = React.useState<string | null>(null);
  /* Send pressed (or Enter) while it could not go: the reason under the composer is made plain */
  const [blockedTries, setBlockedTries] = React.useState(0);
  /* the unsent words kept on this computer for a reload (lib/composer-draft-store: plain text only, per project and
     conversation); `restoredDraft` is the conversation whose composer holds words brought back that way */
  const draftStore = React.useMemo(() => draftKeeper(pageDraftStorage), []);
  const [restoredDraft, setRestoredDraft] = React.useState<string | null>(null);
  /* the notices on the composer closed here (NoticeCard): each stays closed for what it said */
  const [closed, setClosed] = React.useState<ReadonlySet<string>>(() => new Set());
  const close = (key: string) => setClosed((set) => new Set(set).add(key));
  const composerFiles = useDesktopAttachments(project.path);
  /* a file of the message being written, opened to look at */
  const [openedFile, setOpenedFile] = React.useState<AttachmentPreviewItem | null>(null);
  const attachInputRef = React.useRef<HTMLInputElement>(null);
  const addButtonRef = React.useRef<HTMLButtonElement>(null);
  /* the composer's Add menu, and one of its lines (its key, or the character that opens the same, on the right) */
  const [addOpen, setAddOpen] = React.useState(false);
  const addItem = (icon: React.ReactNode, text: string, run: () => void, keys?: string) => (
    <button type="button" role="menuitem" onClick={() => { setAddOpen(false); run(); }} className="pc-menu-item">
      <span className="pc-menu-icon">{icon}</span><span className="min-w-0 flex-1 truncate">{text}</span>
      {keys ? <span className="pc-menu-hint">{keys}</span> : null}
    </button>
  );
  const attachKeys = /mac/i.test(navigator.platform) ? '⌘ U' : 'Ctrl+U';
  /* a folder of this computer, as a pill (the agent is given its path; nothing is copied) */
  const attachFolder = async () => {
    const path = await app.pickFolder?.({ title: t('project.addFolder') });
    if (path) { const added = composerFiles.addPaths([path]); if (added.length) composerRef.current?.insertReferences(added.map(attachmentPill)); }
  };
  /* ⌘U (Ctrl+U): files or photos, as the Add menu's first line says */
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'u') { e.preventDefault(); attachInputRef.current?.click(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  /* Skills and references open as typing `/` and `@` does, where the caret is */
  const typeTrigger = (char: '/' | '@') => { composerRef.current?.focus(); composerRef.current?.insertText(char); };
  const [dropping, setDropping] = React.useState(false);
  /** files of the project pointed at with @ (their pills turn back into their paths when sent) */
  const [fileRefs, setFileRefs] = React.useState<PromptReference[]>([]);
  const followUpFilled = followUp.trim().length > 0;
  const linkedScope = followUpRefs.flatMap(pill => studioRefs.get(pill.id) ?? []);
  const focus = linkedScope[0];
  const scopeText = !focus ? 'Whole video' : linkedScope.length > 1 ? linkedScope.length + ' items'
    : focus.kind === 'track' ? 'Whole track' : focus.kind === 'range' ? 'Time range'
    : focus.kind === 'clip' ? 'This clip' : focus.label;
  const latestDraft = React.useRef(followUp);
  latestDraft.current = followUp;
  /* the composer's button stops the turn while it runs, until something is written to send */
  const resumeWaiting = Boolean(asset && resumeRequests.current.has(asset.id));
  const stopping = (active || resumeWaiting) && !followUpFilled;
  /** skills named with the Skills button or `/` (each pill turns into the skill's name, its SKILL.md after the message) */
  const [skillRefs, setSkillRefs] = React.useState<PromptReference[]>([]);
  const composerPills = React.useMemo(
    () => [...[...studioRefs.entries()].map(([id, ref]) => refPill(id, ref)), ...fileRefs, ...skillRefs, ...composerFiles.files.map(attachmentPill)],
    [studioRefs, fileRefs, skillRefs, composerFiles.files],
  );
  /** files brought in (dropped, pasted, picked with +): pills where they were let go, or at the caret */
  const attachFiles = (files: File[], point?: { x: number; y: number }) => {
    const added = composerFiles.add(files);
    if (added.length) composerRef.current?.insertReferences(added.map(attachmentPill), point);
  };
  /* files handed over with a first message from the chat at home: a picture (or a pasted one) made again from its
     bytes, one from the disk by its path */
  const takeFirstFiles = (given: readonly HostFirstFile[]): DesktopAttachment[] => {
    const withBytes = given.filter((f) => f.bytes);
    const byPath = given.filter((f) => !f.bytes && f.path);
    const made = composerFiles.add(
      withBytes.map((f) => new File([f.bytes as BlobPart], f.name, { type: f.type })),
      withBytes.map((f) => ({ id: f.id, path: f.path, thumb: f.thumb })),
    );
    const found = composerFiles.addPaths(byPath.map((f) => f.path!), byPath.map((f) => ({ id: f.id, thumb: f.thumb, size: f.size })));
    const order = new Map(given.map((f, i) => [f.id, i]));
    return [...made, ...found].sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  };
  const attachmentOf = React.useCallback(
    (pill: { id: string }) => (isAttachmentPill(pill.id) ? composerFiles.files.find((f) => f.id === pill.id) : undefined),
    [composerFiles.files],
  );
  const attachmentState = React.useCallback((pill: PromptReference) => {
    const state = attachmentOf(pill)?.state;
    return state === 'pending' || state === 'failed' ? state : null;
  }, [attachmentOf]);
  const opensPill = React.useCallback((pill: PromptReference) => isAttachmentPill(pill.id), []);
  /** what the card takes from a drag: files from the disk, Studio's things */
  const showsDropCaret = React.useCallback(
    (data: DataTransfer) => transferHasStudioRefs(data) || [...data.types].includes('Files'),
    [],
  );

  /* ── the @ menu: this moment in Studio, and the project's files (asked for when the menu opens) ── */
  const [mentionFiles, setMentionFiles] = React.useState<Array<{ path: string; kind: string; size: number }>>([]);
  const loadMentionFiles = React.useCallback(() => {
    void app.projectFiles().then((listing) => setMentionFiles([
      ...(listing.files ?? []).filter((f) => ['image', 'video', 'audio'].includes(f.kind)),
      ...(listing.pages ?? []).map((p) => ({ ...p, kind: 'mg' })),
    ])).catch(() => {});
  }, []);
  /** Studio's things become this message's pills (what each points at is kept by its pill's id) */
  const takeStudioRefs = React.useCallback((refs: Reference[]): PromptReference[] => {
    const pills = refs.map((ref) => refPill(undefined, ref));
    setStudioRefs((map) => {
      const next = new Map(map);
      refs.forEach((ref, i) => next.set(pills[i]!.id, ref));
      return next;
    });
    /* one pointed at here (⌘L, @) whose picture is what its workbench shows: the pill is there at once, its picture
       follows once taken */
    refs.forEach((ref, i) => {
      if (!ref.image?.viewer) return;
      const id = pills[i]!.id;
      void app.withPicture(ref).then((done) => setStudioRefs((map) => (map.has(id) ? new Map(map).set(id, done) : map)));
    });
    return pills;
  }, []);
  /* how full the agent's context is in this conversation: said only once it is nearly full */
  const agentContext = useAgentContext(projectKey, sessionId, agent);
  const [contextNoticeOff, setContextNoticeOff] = React.useState<string | null>(null);
  const contextFull = Boolean(agentContext && agentContext.size > 0 && agentContext.used / agentContext.size >= CONTEXT_NOTICE_SHARE) && contextNoticeOff !== sessionId;

  /* the skills this message can name (the Skills button, and `@`) */
  const [skillListing, setSkillListing] = React.useState<SkillListing | null>(null);
  const reloadSkills = React.useCallback(async () => {
    const next = await app.skills?.list(project.path, agent).catch(() => null);
    if (next) setSkillListing(next);
  }, [project.path, agent]);
  React.useEffect(() => { void reloadSkills(); }, [reloadSkills]);
  /* a skill as people see it, in the language shown: its title, and what its page says (none: its name and the
     agent's description) */
  const locale = useUiLocale();
  /* the skills named from a card or Try now, not installed so not in the listing: their words as they came */
  const pickedSkills = React.useRef(new Map<string, PickedSkill>());
  const skillWords = React.useCallback((name: string, description = '') => {
    const shown = skillListing?.promptcut.find((s) => s.name === name)?.shown;
    const picked = pickedSkills.current.get(name);
    const about = description || picked?.description || '';
    const pick = (words?: Record<string, string>) => (words ? words[locale] ?? words[locale.split('-')[0]!] ?? words.en ?? Object.values(words)[0] : undefined);
    const summary = pick(shown?.summary);
    return {
      title: pick(shown?.title) ?? picked?.title ?? name,
      summary: summary ?? about,
      text: shown ? [summary, ...(pick(shown.details)?.split('\n') ?? [])].filter((w): w is string => Boolean(w)) : about ? [about] : [],
    };
  }, [skillListing, locale]);
  const skillPill = React.useCallback((skill: PickedSkill): PromptReference => {
    pickedSkills.current.set(skill.name, skill);
    /* its title alone: what it does is in its hover card */
    const pill: PromptReference = { id: skillReferenceId(skill.name), kind: 'skill', label: skill.title ?? skillWords(skill.name, skill.description).title };
    setSkillRefs((list) => (list.some((p) => p.id === pill.id) ? list : [...list, pill]));
    return pill;
  }, [skillWords]);
  const pickSkill = React.useCallback((skill: PickedSkill) => {
    const pill = skillPill(skill);
    requestAnimationFrame(() => { composerRef.current?.insertReference(pill); composerRef.current?.focus(); });
  }, [skillPill]);
  /* the skills a message can name: Promptcut's, and of the agent's own those it has (let in, or all when it cannot be told) */
  const nameableSkills = React.useMemo(() => [
    ...(skillListing?.promptcut ?? []),
    ...(skillListing?.own.skills ?? []).filter((s) => !skillListing?.own.filtered || s.allowed),
  ], [skillListing]);
  /* a skill picked in Studio's skills: named in the message; Try now there: in a new conversation */
  const newConversation = React.useRef<() => void>(() => {});
  React.useEffect(() => app.onUseSkill?.((skill) => {
    if (skill.newConversation) newConversation.current();
    pickSkill(skill);
  }), [pickSkill]);
  /* a skill added from the examples (AddSkillDialog, at the chat's root), or turned on or off in them: the list read
     again, and the agents' sessions take it up; "make one with the agent" there: its message put in the composer */
  React.useEffect(() => {
    const changed = () => { void reloadSkills(); void app.skills?.changed?.().catch(() => {}); };
    const make = () => { composerRef.current?.setText(t('skills.makePrompt').replace('{folder}', skillListing?.mine ?? '')); composerRef.current?.focus(); };
    window.addEventListener(SKILLS_CHANGED, changed);
    window.addEventListener(MAKE_SKILL, make);
    return () => { window.removeEventListener(SKILLS_CHANGED, changed); window.removeEventListener(MAKE_SKILL, make); };
  }, [reloadSkills, skillListing, t]);
  const mentionProviders = React.useMemo<MentionProvider[]>(() => {
    const picked = selection?.refs ?? [];
    const range = selection ? selectionRange(selection) : null;
    const moment = selection ? selectionMoment(selection) : null;
    const pickedDetail = picked.length ? `${refPill(undefined, picked[0]!).label}${picked.length > 1 ? ` +${picked.length - 1}` : ''}` : '';
    return [
      {
        id: 'moment',
        groupLabel: t('mention.groupMoment'),
        items: [{
          id: 'moment:current',
          kind: 'time',
          label: t('mention.currentTime'),
          keywords: ['current time', 'now', 'timestamp'],
          ...(moment ? { detail: moment.label } : { disabled: true, disabledHint: t('mention.currentTimeUnavailable') }),
          select: () => (moment ? takeStudioRefs([moment]) : null),
        },
        /* the range marked on the timeline's ruler, while there is one */
        ...(range ? [{
          id: 'moment:range',
          kind: 'range' as const,
          label: t('mention.currentRange'),
          keywords: ['range', 'in out', 'marked'],
          detail: refPill(undefined, range).label,
          select: () => takeStudioRefs([range]),
        }] : []), {
          id: 'moment:selection',
          kind: 'element',
          label: t('mention.currentSelection'),
          keywords: ['selection', 'selected', 'this'],
          ...(picked.length ? { detail: pickedDetail } : { disabled: true, disabledHint: t('mention.currentSelectionNone') }),
          /* everything selected, each its own pill: the clips picked on the timeline, then the layer picked in one */
          select: () => takeStudioRefs(picked),
        }],
      },
      {
        id: 'asset',
        groupLabel: t('mention.groupAssets'),
        items: mentionFiles.map((file) => {
          const name = file.path.split('/').pop() ?? file.path;
          const pill: PromptReference = { id: fileReferenceId(file.path), kind: 'file', label: file.kind === 'mg' ? name.replace(/\.html?$/i, '') : name, detail: formatFileSize(file.size) };
          return {
            id: pill.id, kind: pill.kind, label: pill.label, detail: pill.detail, keywords: [file.path],
            select: () => { setFileRefs((list) => (list.some((p) => p.id === pill.id) ? list : [...list, pill])); return pill; },
          };
        }),
      },
      /* the skills, each the pill the Skills button makes: after the files, which people reach for most and which stop
         at 20. Every one, uncut: an agent's own can be a hundred or more, and a person may not remember the name to type */
      {
        id: 'skills',
        groupLabel: t('skills.button'),
        limit: Infinity,
        /* `/` names a skill; `@` points at things */
        trigger: '/',
        items: nameableSkills.map((skill) => {
          const words = skillWords(skill.name, skill.description);
          return {
            id: skillReferenceId(skill.name),
            kind: 'skill' as const,
            label: words.title,
            /* what it does, cut to the row */
            ...(words.summary ? { detail: words.summary, describes: true } : {}),
            keywords: [skill.name],
            select: () => skillPill(skill),
          };
        }),
      },
    ];
  }, [selection, mentionFiles, nameableSkills, skillWords, skillPill, t, takeStudioRefs]);
  const onComposerChange = React.useCallback((state: PromptEditorState) => {
    latestDraft.current = state.text;
    setFollowUp(state.text);
    setFollowUpRefs(state.references);
  }, []);

  /* A reference from Studio or the conversation becomes a pill where the cursor is. */
  const insertReference = React.useCallback((pill: PromptReference) => {
    const conversation = shownSession.current;
    requestAnimationFrame(() => {
      const editor = composerRef.current;
      if (!editor || shownSession.current !== conversation) return;
      editor.insertReference(pill);
      editor.focus();
    });
  }, []);
  const autoPills = React.useRef<string[]>([]);
  // Explicitly asking about a selection pins its automatic attachment.
  // Repeating the action must not send another copy of the same clip.
  const pinExisting = React.useCallback((ref: Reference) => {
    const here = splitPromptReferenceText(latestDraft.current).some(s=>s.kind === 'reference' && s.id === ref.id);
    if (here) autoPills.current = autoPills.current.filter(id => id !== ref.id);
    return here;
  }, []);
  const addStudioReference = React.useCallback((ref: Reference) => {
    if (pinExisting(ref)) { composerRef.current?.focus(); return; }
    const [pill] = takeStudioRefs([ref]);
    insertReference(pill!);
  }, [takeStudioRefs, insertReference, pinExisting]);
  React.useEffect(() => app.onRefer(addStudioReference), [addStudioReference]);

  const attachConversationTarget = React.useCallback((target: Exclude<ConversationTarget, { kind: 'link' }>) => {
    if (target.kind === 'reference') { addStudioReference(target.reference); return; }
    const pill = target.kind === 'file'
      ? { id: fileReferenceId(target.path), kind: 'file' as const, label: target.label }
      : { ...target.pill, kind: 'skill' as const };
    const remember = target.kind === 'file' ? setFileRefs : setSkillRefs;
    remember((list) => list.some((item) => item.id === pill.id) ? list : [...list, pill]);
    insertReference(pill);
  }, [addStudioReference, insertReference]);

  /* a reference closed in Studio (the × on what it marks): its pills taken out of the message being written */
  const unreferRef = React.useRef<(ref: Reference) => void>(() => {});
  React.useEffect(() => app.onUnrefer?.((ref) => unreferRef.current(ref)), []);

  /* Suggested wording belongs alongside an existing draft, including any attachment tokens. */
  const appendSuggestion = React.useCallback((text: string) => {
    const draft = latestDraft.current;
    composerRef.current?.setText(draft ? `${draft}\n${text}` : text);
    composerRef.current?.focus();
  }, []);

  /* files Studio hands over (a frame marked on the viewer): pills at the caret as pasted files are (kept in the
     project, lib/desktop-attachments), its words after them, the composer focused for the person to go on; nothing
     already written is taken out, nothing is sent */
  const addFilesRef = React.useRef(composerFiles.add);
  addFilesRef.current = composerFiles.add;
  React.useEffect(() => app.onAttach?.((request) => {
    /* kept in the project only as pictures of the kinds and size taken (src/attach-limits.mjs), checked there again */
    const added = addFilesRef.current(request.files.map((f) => new File([f.bytes], f.name, { type: f.type })), request.files.map(() => ({ picture: true })));
    requestAnimationFrame(() => {
      if (added.length) composerRef.current?.insertReferences(added.map(attachmentPill));
      if (request.text) composerRef.current?.insertText(request.text);
      composerRef.current?.focus();
    });
  }), []);

  /* Studio's things pasted into the composer, or dropped on its words: pills there */
  const onTransferReferences = React.useCallback((data: DataTransfer) => {
    const refs = studioRefsFromTransfer(data);
    return refs.length ? takeStudioRefs(refs) : null;
  }, [takeStudioRefs]);

  /*
   * What the person clicks in Studio comes along in the message by itself: a clip selected puts its pill in the
   * composer (without taking the keys from Studio), another selected swaps it, and deselecting takes it back out while
   * nothing else is written. A pill the person put there themselves (⌘L, @, right-click) is theirs and stays. Not on
   * opening the chat: only a click from then on.
   */
  const selectionKey = selection ? selection.refs.map((ref) => ref.id).join('|') : null;
  const lastSelectionKey = React.useRef(selectionKey);
  React.useLayoutEffect(() => {
    if (selectionKey === lastSelectionKey.current) return;
    lastSelectionKey.current = selectionKey;
    const editor = composerRef.current;
    if (!editor) return;
    const picked = selection?.refs ?? [];
    const segments = splitPromptReferenceText(latestDraft.current);
    const inDraft = new Set(segments.flatMap((segment) => (segment.kind === 'reference' ? [segment.id] : [])));
    const stillAuto = autoPills.current.filter((id) => inDraft.has(id));
    const written = segments.some((segment) => segment.kind === 'text' && segment.value.trim());
    if (!picked.length && written) { autoPills.current = stillAuto; return; }
    const keep = new Set(picked.map((ref) => ref.id));
    editor.removeReferences(stillAuto.filter((id) => !keep.has(id)));
    const fresh = picked.filter((ref) => !inDraft.has(ref.id));
    if (fresh.length) editor.insertReferences(takeStudioRefs(fresh), undefined, { focus: false });
    autoPills.current = [...stillAuto.filter((id) => keep.has(id)), ...fresh.map((ref) => ref.id)];
  }, [selectionKey]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ⌘L in the composer points at what Studio's ⌘L would (Studio leaves the keys pressed in the chat alone) */
  const onComposerKey = (event: React.KeyboardEvent) => {
    if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey || event.key.toLowerCase() !== 'l') return;
    if (!selection || !(event.target as Element).closest?.('[data-prompt-editor]')) return;
    event.preventDefault();
    event.stopPropagation();
    const fresh = selectionRefs(selection).filter(ref => !pinExisting(ref));
    if (fresh.length) composerRef.current?.insertReferences(takeStudioRefs(fresh));
  };

  /* a pill's hover card, in the composer and in what was sent; clicking one there takes the person to it in Studio */
  const describePill = React.useCallback((pill: { id: string; label: string; target?: Record<string, unknown> }) => {
    const name = skillReferencePackage(pill.id);
    if (name) {
      const skill = nameableSkills.find((s) => s.name === name);
      const words = skillWords(name, skill?.description);
      return { title: words.title, rows: [], text: words.text };
    }
    /* a file brought in: where it is, or why it could not be had */
    const file = attachmentOf(pill);
    if (file) {
      return {
        title: file.folder ? `${file.name}/` : file.name,
        rows: file.path ? [[t('refCard.path'), file.path] as [string, string]] : [],
        ...(file.state === 'failed' && file.error ? { text: [file.error] } : {}),
      };
    }
    return pillCard(pill);
  }, [t, nameableSkills, skillWords, attachmentOf]);
  const revealPill = React.useCallback((pill: { id: string; label: string; target?: Record<string, unknown> }) => {
    /* a skill: its page in the library; anything else: where it is in Studio */
    const name = skillReferencePackage(pill.id);
    if (name) { app.showSkill?.(name); return; }
    /* a file brought in opens to look at: a picture large, a video played, a text read; a folder, shown where it is */
    const file = attachmentOf(pill);
    if (file) {
      if (file.folder) { if (file.path && file.state === 'ready') void desktopBridge()?.revealPath(file.path); }
      else {
        const url = composerFiles.preview(file.id);
        if (url) setOpenedFile({ name: file.name, kind: file.kind, url, ...(file.mediaType ? { mediaType: file.mediaType } : {}) });
      }
      return;
    }
    const ref = refFromPill(pill);
    if (ref) app.showInStudio(ref);
  }, [attachmentOf, composerFiles.preview]);
  const sentPills = React.useMemo(
    () => ({ onReveal: revealPill, revealLabel: t('library.revealReference'), describe: describePill }),
    [revealPill, describePill, t],
  );

  /*
   * Pills and Studio point at each other: a pill hovered here (in the composer, the selection coming along, what was
   * sent, the agent's replies) lights what it stands for in Studio, without going there; what the pointer is over in
   * Studio lights the pills here that point at the same thing.
   */
  const pillHover = React.useMemo(() => {
    let over: Reference | null = null;
    const listeners = new Set<() => void>();
    const hover: PromptPillHover = {
      hover: (pill) => {
        /* a file of the project lights up in Studio's media; one elsewhere on the disk is in no pane there */
        const path = pill && !pill.target ? projectFilePath(fileReferencePath(pill.id)) : null;
        app.highlightInStudio(pill ? refFromPill(pill) ?? (path ? plainReference(path) : null) : null);
      },
      lit: (pill) => {
        if (!over) return false;
        const ref = refFromPill(pill);
        return Boolean(ref && sameStudioThing(over, ref));
      },
      subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    };
    const set = (ref: Reference | null) => { over = ref; for (const listener of listeners) listener(); };
    return { hover, set };
  }, []);
  React.useEffect(() => app.onStudioHover(pillHover.set), [pillHover]);

  /* the references of the message being written, numbered in Studio as the agent will read them ([] once sent) */
  const draft = React.useMemo(
    () => draftRefs(splitPromptReferenceText(followUp).flatMap((segment) => (segment.kind === 'reference' ? [segment.id] : [])), studioRefs),
    [followUp, studioRefs],
  );
  unreferRef.current = (ref) => {
    const removed: string[] = [];
    for (const segment of splitPromptReferenceText(followUp)) {
      const known = segment.kind === 'reference' ? studioRefs.get(segment.id) : undefined;
      if (segment.kind === 'reference' && known && sameStudioThing(known, ref)) removed.push(segment.id);
    }
    composerRef.current?.removeReferences(removed);
  };
  const draftKey = React.useMemo(() => draft.map((ref) => ref.id).join('|'), [draft]);
  React.useEffect(() => { app.draftRefsInStudio(draft); }, [draftKey]); // eslint-disable-line react-hooks/exhaustive-deps
  React.useEffect(() => () => { app.draftRefsInStudio([]); app.highlightInStudio(null); }, []);

  /** Each open turn's way to settle, and a stop requested while its message was still being prepared. */
  const settlers = React.useRef(new Map<string, (patch: Partial<ChatTurn & TurnBalance>) => void>());
  const fileComparisons = React.useRef(new Map<string, Promise<void>>());
  const stopRequests = React.useRef(new Set<string>());
  function afterStop(id: string) {
    stopRequests.current.delete(id);
    const restart = resumeRequests.current.get(id);
    resumeRequests.current.delete(id);
    if (restart) { renderResume(); restart(); }
  }
  const stopTurn = React.useCallback((id: string, replacing = false) => {
    // A queued instruction can depend on the edit being stopped. Only a deliberate
    // Send now should interrupt the turn and start the next message immediately.
    const live = runningLocalTurns().find((entry) => entry.id === id);
    if (!replacing && live) messageQueue.pause(live.projectId, live.sessionId);
    if (resumeRequests.current.delete(id)) { renderResume(); return; }
    if (stopRequests.current.has(id)) return;
    stopRequests.current.add(id);
    void cancelLocalAgentTurn(id).catch(() => {});
    const turn = localAgentTurn(id);
    if (turn) primeStoredTranscript(id, turn.items);
    if (live) registerRunningLocalTurn({ ...live, turn: { ...live.turn, ...STOPPED } });
    setTurns((all) => all.map((turn) => turn.id === id ? { ...turn, ...STOPPED } : turn));
  }, []);
  /* the agent working with nobody having written, in a conversation of this project: a background task of its own came
     back, and it takes it up, as in its own chat. A turn of its own, under a line saying so */
  const openTurnNow = React.useRef(openTurn);
  openTurnNow.current = openTurn;
  React.useEffect(() => onUnpromptedTurn(({ projectId, conversation, agent: by }) => {
    if (projectId !== projectKey) return null;
    const id = makeLocalAgentTurnId();
    const opened = openTurnNow.current(id, '', null, [], { conversation, by, origin: 'background' });
    return {
      turn: opened.turn,
      meta: opened.meta,
      done: (outcome) => {
        settlers.current.get(id)?.(outcome === 'cancelled' ? STOPPED : { status: 'ready' });
        afterStop(id);
      },
    };
  }), [projectKey]);

  /**
   * One turn of the conversation: shown at once, kept, and settled by `settlers` when the agent is done with it. The
   * project's files are read as it opens (`ready`), so what it changed in them is shown under its reply.
   */
  function openTurn(
    id: string, instruction: string, promptDisplay: Turn['promptDisplay'] | null, attachments: Turn['attachments'] = [],
    /* a turn the agent started by itself (a background task of its own came back): in its own conversation, maybe not
       the one shown, by the agent of that session */
    { conversation = sessionId, by = agent, origin, recovery, message, handoff = false }: {
      conversation?: string; by?: LocalAgentId; origin?: 'background'; recovery?: ChatTurn; message?: ChatMessage; handoff?: boolean;
    } = {},
  ): { turn: LocalAgentTurn; meta: LocalAgentTurnMeta; prefs: Record<string, unknown>; ready: Promise<boolean>; markSent: () => void } {
    const previous = origin ? [] : runningLocalTurns(projectKey).filter((entry) => entry.id !== id);
    const stopped = previous.map((entry) => waitForRunningLocalTurn(entry.id));
    for (const entry of previous) {
      if (resumeRequests.current.delete(entry.id)) renderResume();
      stopTurn(entry.id, true);
    }
    const agent = by;
    const sessionId = conversation;
    const shown = conversation === shownSession.current;
    const history = loadLocalAgentTurns(projectKey, sessionId);
    const prior = recovery ? history.find((entry) => entry.turn.id === id)?.items : undefined;
    const turnNo = recovery ? Math.max(0, ordered.findIndex((entry) => entry.id === id)) : shown ? ordered.length : history.length;
    const turn = createLocalAgentTurn(id, agent, turnNo, prior);
    const agentStore = useLocalAgents.getState();
    const own = conversationAgentOverrides(sessions.find((s) => s.id === sessionId))?.agentPrefs;
    const picked = conversationPrefs(agentStore.prefs, own);
    const options = agentOptions({ ...agentStore, prefs: picked }, agent);
    const prefs = effectivePrefs(picked, agent, agentStore.roster, options);
    const summary = agentModelSummary(options, prefs);
    /* how hard it thinks, as the menu offers it */
    const effortOption = options?.find((o) => o.category === 'thought_level');
    const effort = effortOption && offeredOption(agent, agentStore.roster, effortOption) ? summary.effort : null;
    const modelLabel = [summary.model, effort].filter(Boolean).join(' · ');
    const localAgent = { id: agent, model: modelLabel || null };
    const previousAgent = recovery?.localAgent;
    const agentLabel = (id: string) => id === 'byok' ? t('composer.agentOwnKey')
      : agentStore.roster?.find((item) => item.id === id)?.name ?? id;
    const resumedWith = recovery && !recovery.unsent && previousAgent
      && (previousAgent.id !== agent || previousAgent.model !== localAgent.model)
      ? [previousAgent, localAgent].map(({ id, model }) => [agentLabel(id), model].filter(Boolean).join(' · ')).join(' → ')
      : null;
    if (resumedWith) turn.notice('composer.resumedWith', resumedWith);
    const started: ChatTurn = recovery ? {
      ...recovery, status: 'generating', error: null, cancelReason: null, unsent: undefined, modelConnection: undefined, localAgent,
      updatedAt: new Date().toISOString(),
    } : {
      ...makePlaceholder(id, 'video', instruction, { projectId: projectKey, sessionId }),
      ...(promptDisplay ? { promptDisplay } : {}),
      ...(message?.broll ? { broll: message.broll } : {}),
      ...(attachments?.length ? { attachments } : {}),
      localAgent,
      ...(origin ? { origin } : {}),
    } as Turn;
    if (shown) setTurns((list) => mergeAssetLists([started], list));
    /* the conversation is named by the words: a reference reads as its name there, not as "[1: name]" */
    const title = shortBrief(instruction)?.title ?? (instruction.startsWith('Adapt this reference to my footage. Keep the timeline editable.\n') ? 'Copy style · ' + project.name
      : instruction.startsWith('Edit a launch film from my product story and keep it editable on the timeline.\n') ? 'Launch video · ' + project.name
      : instruction.replace(/\[\d+: ([^\]]*)\]/g, '$1').replace(/\s+/g, ' ').trim().slice(0, 80));
    /* the agent and the model and effort it ran on, kept on the conversation: it goes on with them when opened again.
       A turn the agent started by itself keeps no options: the person chose none there */
    /* one archived, talked in again, is back on the list */
    touchSession(sessionId, (s) => ({
      title: s.title || title, turns: s.turns + (recovery ? 0 : 1), agent, ...(s.archived ? { archived: false } : {}),
      agentPrefs: conversationPrefsAfterTurn(s, agent, origin ? undefined : keptPrefs(options, prefs)),
    }));
    const meta: LocalAgentTurnMeta = {
      turnId: id, projectId: projectKey, projectTitle: project.name, sessionId, agent, prompt: instruction,
      turnNo, startedAt: Date.now(), turn: started,
      ...(recovery && !recovery.unsent ? { recovery: true, recoveryItems: prior?.length ?? 0 } : {}),
      ...(resumedWith ? { resumedWith } : {}),
      ...(handoff ? { handoff: true } : {}),
    };
    registerRunningLocalTurn({ id, projectId: projectKey, projectTitle: project.name, sessionId, agent, prompt: instruction, startedAt: meta.startedAt, turn: started });
    /* the project's files as the turn found them (read before the agent is sent anything); once the turn settles,
       what it changed in them is kept with it and shown under its reply. The turn settles first: comparing the files
       is not worth keeping the person waiting for */
    const ready = Promise.all([...stopped, fileComparisons.current.get(id)])
      .then(() => app.chat.snapshot(project.path, id, Boolean(recovery))).then(() => true, () => false);
    /* kept as it goes, not only once it ends: the app closed (or crashed) on a turn, it is still there, read back as
       interrupted, what it did so far shown and the next message going on from there */
    let keeping: ReturnType<typeof setTimeout> | null = null;
    let unsent = message;
    const keep = () => {
      keeping = null;
      if (!settlers.current.has(id)) return;
      const patch = turn.interrupted ? STOPPED : {};
      const snapshot: ChatTurn = { ...started, ...patch, unsent, updatedAt: new Date().toISOString() };
      saveLocalAgentTurn(meta.projectId, snapshot, restingItems(turn.items));
    };
    const stopKeeping = turn.store.subscribe(() => { keeping ??= setTimeout(keep, KEEP_RUNNING_MS); });
    settlers.current.set(id, (patch) => {
      settlers.current.delete(id);
      if (keeping) clearTimeout(keeping);
      stopKeeping();
      const done = settleLocalTurn(meta, turn, patch);
      const comparison = ready.then(async (taken) => {
        const found = taken ? await app.chat.changes(project.path, id, { agent: meta.agent, session: meta.sessionId }).catch(() => null) : null;
        const fileChanges = found?.files ?? [];
        if (!fileChanges.length || runningLocalTurns(meta.projectId).some((entry) => entry.id === id)) return;
        const kept: Turn & TurnFileChanges = { ...done, fileChanges };
        saveLocalAgentTurn(meta.projectId, kept, turn.items);
        /* the files as the turn found them, kept by Studio in the project's history: its footer's Undo. Not kept with
           the turn: the chat asks Studio which turns it keeps as it loads (desktop:chat:load) */
        const undoable = found?.undoable === true;
        setTurns((list) => list.map((item) => (item.id === id ? { ...item, fileChanges, ...(undoable ? { undoable } : {}) } : item)));
      });
      fileComparisons.current.set(id, comparison);
      void comparison.finally(() => { if (fileComparisons.current.get(id) === comparison) fileComparisons.current.delete(id); });
    });
    keep();
    return { turn, meta, prefs, ready, markSent: () => {
      unsent = undefined;
      if (keeping) clearTimeout(keeping);
      keep();
    } };
  }

  /**
   * Send a turn to the agent: what it is sent (`prepared`: the text, and the pictures) may take a moment to make. It
   * Settles and saves the result before releasing any send waiting for this request to stop.
   */
  function runTurn(opened: ReturnType<typeof openTurn>, prepared: Promise<{ text: string; images: PromptImage[]; skills?: string[]; said?: () => void }>, message?: ChatMessage): Promise<void> {
    const { turn, meta, prefs, ready, markSent } = opened;
    const { agent, sessionId } = meta;
    const id = meta.turnId;
    let sent = false;
    const finish = (lastTurnId: string | undefined, patch: Partial<ChatTurn & TurnBalance>) => {
      const saved = message && !sent && (patch.status === 'cancelled' || patch.status === 'error')
        ? { ...patch, unsent: message }
        : patch;
      settlers.current.get(lastTurnId ?? id)?.(saved);
      settlers.current.get(id)?.(saved);
      /* answered while another conversation was shown: unread until it is opened (the sidebar's dot) */
      if (sessionId !== shownSession.current) editSession(sessionId, { unread: true });
    };
    /* the agent's own session of this conversation, gone on with (after a restart too); a new one is kept for next time */
    const resume = loadSessions(projectKey).find((s) => s.id === sessionId)?.agentSessions?.[agent] ?? null;
    const stopped = () => turn.interrupted || stopRequests.current.has(id);
    return Promise.all([prepared, ready]).then(([{ text, images, skills, said }]) => stopped()
      ? { stopReason: 'cancelled', lastTurnId: id }
      : runLocalAgentTurn({
          projectId: projectKey,
          conversation: sessionId,
          resume,
          agent,
          cwd: project.path,
          text,
          images,
          turn,
          options: prefs,
          meta,
          onOptions: (options) => useLocalAgents.getState().noteOptions(agent, options),
          /* Studio's note in the message reached the agent: Studio counts it told (lib/studio-film keptNote) */
          onStarted: said,
          onDispatch: () => { sent = true; markSent(); },
          isStopped: stopped,
          onSessionInfo: (info) => {
            /* a session it could not take up again has none of the skills' pages from before: those of this message only */
            const fresh = !info.resumed || info.sessionId !== resume;
            if (info.sessionId && fresh) {
              touchSession(sessionId, (s) => ({
                agentSessions: { ...s.agentSessions, [agent]: info.sessionId },
                skillsGiven: givenAfter(s.skillsGiven, agent, info.sessionId, skills ?? [], { fresh }),
              }));
            }
          },
        })).then(
      ({ stopReason, lastTurnId }) => finish(lastTurnId, stopReason === 'cancelled' ? STOPPED : { status: 'ready' }),
      (error: unknown) => {
        if (stopped()) { finish(id, STOPPED); return; }
        /* the ACP adapter wraps the agent's own message as JSON-RPC "Internal error: …": the message is the reason */
        const reason = (error instanceof Error ? error.message : String(error)).replace(/^Internal error:\s*/i, '').trim() || String(error);
        /* the service the app's own agent runs on has no balance left: said as such, with its page, not as an error */
        const balance = readBalance((error as { balance?: unknown } | null)?.balance);
        const modelConnection = (error as Partial<LocalAgentFailure> | null)?.modelConnection;
        const lastTurnId = (error as { lastTurnId?: string } | null)?.lastTurnId;
        (localAgentTurn(lastTurnId ?? id) ?? turn).patch(balance ? { balance } : { error: reason });
        finish(lastTurnId, { status: 'error', error: reason, modelConnection, ...(balance ? { balance } : {}) });
      },
    ).finally(() => { afterStop(id); });
  }

  /* what the person undid in a conversation (its last turns, an earlier turn's changes), told with the next message
     there to the agent whose turns they were, not to another the conversation goes on with (lib/undo-notes) */
  const [notesOfUndo] = React.useState(undoNotes);
  /**
   * Undo the conversation's last turn: what it changed in the files taken back as it found them (Studio keeps that in
   * the project's history; what changed since stays), the turn out of the conversation, and its message back in the
   * composer, its pills too (a file brought in is not kept: its pill goes).
   */
  const undoTurn = async (entry: ProjectVersion): Promise<void> => {
    const done = await app.chat.undo?.(project.path, entry.assetId).catch(() => null);
    if (!done?.ok) { setFollowUpError(done?.code === 'failed' ? t('undo.failed').replace('{error}', done.error ?? '') : t('undo.gone')); return; }
    undoLocalAgentTurn(projectKey, entry.assetId);
    setTurns((list) => list.filter((item) => item.id !== entry.assetId));
    touchSession(sessionId, (s) => ({ turns: Math.max(0, s.turns - 1) }));
    notesOfUndo.undone(sessionId, entry.agent ?? agent);
    const names = (list: string[]): string => list.slice(0, 3).join(', ') + (list.length > 3 ? ` (+${list.length - 3})` : '');
    const kept = done.kept ?? [];
    setFollowUpError(done.missed.length ? t('undo.missed').replace('{names}', names(done.missed)) : kept.length ? t('undo.kept').replace('{names}', names(kept)) : null);
    const display = entry.promptDisplay ?? { text: entry.prompt, references: [] };
    const studio = new Map<string, Reference>();
    const files: PromptReference[] = [];
    const named: PromptReference[] = [];
    /* kept as the composer had them */
    for (const pill of display.references as PromptReference[]) {
      const ref = refFromPill(pill);
      if (ref) studio.set(pill.id, ref);
      else if (skillReferencePackage(pill.id)) named.push(pill);
      else if (!isAttachmentPill(pill.id)) files.push(pill);
    }
    setStudioRefs(studio);
    setFileRefs(files);
    setSkillRefs(named);
    /* written once the pills are the composer's, so each token finds its pill */
    requestAnimationFrame(() => { composerRef.current?.setText(display.text); composerRef.current?.focus(); });
  };
  const undoNow = React.useRef(undoTurn);
  undoNow.current = undoTurn;
  /**
   * Undo what an earlier turn changed in the files, the turn kept in the conversation (its file list's Undo these
   * changes): Studio takes back that turn's changes, keeping what changed since, as for the last turn.
   */
  const revertTurn = async (entry: ProjectVersion): Promise<void> => {
    const done = await app.chat.undo?.(project.path, entry.assetId).catch(() => null);
    if (!done?.ok) { setFollowUpError(done?.code === 'failed' ? t('undo.failed').replace('{error}', done.error ?? '') : t('undo.gone')); return; }
    setTurns((list) => list.map((item) => (item.id === entry.assetId ? { ...item, undoable: false, changesUndone: true } : item)));
    notesOfUndo.reverted(sessionId, entry.agent ?? agent, (entry.fileChanges ?? []).map((f) => f.path));
    const names = (list: string[]): string => list.slice(0, 3).join(', ') + (list.length > 3 ? ` (+${list.length - 3})` : '');
    const kept = done.kept ?? [];
    setFollowUpError(done.missed.length ? t('undo.missed').replace('{names}', names(done.missed)) : kept.length ? t('undo.kept').replace('{names}', names(kept)) : null);
  };
  const revertNow = React.useRef(revertTurn);
  revertNow.current = revertTurn;
  const [revertAsk, setRevertAsk] = React.useState<ProjectVersion | null>(null);
  const onRevert = React.useMemo(() => (active ? null : (entry: ProjectVersion) => setRevertAsk(entry)), [active]);
  React.useEffect(() => { if (active) setRevertAsk(null); }, [active]);
  /* the last turn's Undo, for the conversation shown and none running: asked on the composer first */
  const [undoAsk, setUndoAsk] = React.useState<ProjectVersion | null>(null);
  const onUndo = React.useMemo(() => (
    active || runningLocalTurns(projectKey).some(({ id }) => id === asset?.id)
      ? null : (entry: ProjectVersion) => setUndoAsk(entry)
  ), [active, asset, projectKey]);
  React.useEffect(() => { if (active) setUndoAsk(null); }, [active]);

  function sendMessage(message: ChatMessage, files: DesktopAttachment[] = message.files, recovery?: ChatTurn): Promise<void> {
    const { id, sessionId: conversation, agent: by, instruction, display, refs } = message;
    const session = loadSessions(projectKey).find((s) => s.id === conversation);
    const agentSession = session?.agentSessions?.[by] ?? null;
    /* a fork's agent has no session of it yet: told what was said in it so far, as a session not taken up again is */
    const soFar = (text: string) => (session?.forkedFrom && !agentSession
      ? withConversationSoFar(loadLocalAgentTurns(projectKey, conversation).filter((x) => x.turn.id !== id), text) : text);
    const skillNames = pagesToSend(message.skills, session?.skillsGiven, by, agentSession);
    const skillTexts = skillNames.length ? (app.skills?.texts(project.path, by, skillNames).catch(() => []) ?? Promise.resolve([])) : Promise.resolve([]);
    if (skillNames.length) touchSession(conversation, (s) => ({ skillsGiven: givenAfter(s.skillsGiven, by, agentSession, skillNames) }));
    /* what the person turned on or off since the conversation's last message: told with this one (lib/plugin-switches) */
    const switched = (app.skills?.list(project.path, by).then((listing) => {
      const { note, keep } = switchesNote(loadSessions(projectKey).find((s) => s.id === conversation)?.promptcutSkills, listing.promptcut);
      touchSession(conversation, () => ({ promptcutSkills: keep }));
      return note;
    }) ?? Promise.resolve('')).catch(() => '');
    /* each finished by its workbench as it is sent (an example's folder fetched) */
    const completed = refs.length && app.completeInStudio ? app.completeInStudio(refs).catch(() => refs) : Promise.resolve(refs);
    const prepared = completed.then((ready) => Promise.all([referencePictures(ready, { project: project.path, turnId: id }), skillTexts, keptNote(project.id, conversation), switched])
      .then(async ([{ pictures, images }, skills, kept, switches]) => ({
        text: soFar(instruction + studioReferencesText(ready, { pictures }) + kept.text + notesOfUndo.take(conversation, by) + switches + skills.map((s) => `\n\n${s.text}`).join('')),
        images: [...images, ...await attachedPictures(files, PROMPT_PICTURES_MAX - images.length)],
        skills: skills.map((s) => s.name),
        said: kept.said,
      })));
    if (conversation === shownSession.current) thread.scrollToBottom({ smooth: true });
    return runTurn(openTurn(id, instruction, display, turnAttachments(files), { conversation, by, recovery, message }), prepared, message);
  }

  function referenceWords(ref: Reference, index: number): string {
    const link = linkOfRef(ref);
    return `[${index}: ${ref.label}]${link ? `(${link})` : ''}`;
  }

  /** Why a message cannot go now (null: it can), read live as the composer's send does. */
  function blockNow(): SendBlock | null {
    const listed = la.roster?.find((a) => a.id === agent);
    return sendBlock({ restored: chatRestored, online: navigator.onLine, rosterLoaded: Boolean(la.roster),
      agent: listed ? { shown: listed.shown, status: listed.status } : null });
  }

  function submitFollowUp(): void {
    if (!latestDraft.current.trim()) return;
    /* the message stays in the composer, the reason under it (it is never sent later by itself) */
    if (blockNow()) { setBlockedTries((n) => n + 1); return; }
    const attached = attachmentsInText(composerFiles.files, followUpRefs);
    const blocker = attachmentBlocker(attached, t);
    if (blocker) { setFollowUpError(blocker); return; }
    const attachedById = new Map(attached.map((f) => [f.id, f]));
    const used: Reference[] = [];
    const instruction = resolvePromptReferences(followUp, (pillId, index) => {
      const ref = studioRefs.get(pillId);
      if (!ref) return null;
      used[index - 1] = ref;
      return referenceWords(ref, index);
    }, (pillId) => {
      const name = skillReferencePackage(pillId);
      if (name) return `skill “${name}”`;
      const file = attachedById.get(pillId);
      return file ? attachmentWords(file) ?? '' : null;
    }).trim();
    if (!instruction) return;

    const message: ChatMessage = {
      id: makeLocalAgentTurnId(), sessionId, agent, instruction,
      display: buildPromptDisplay(followUp, followUpRefs.map(sentPill)),
      broll: selectedStyle === undefined ? undefined : { style: selectedStyle, once: override !== undefined },
      refs: used.filter(Boolean),
      skills: activatedSkillIds(followUpRefs),
      files: attached.map(({ file: _file, previewUrl: _preview, ...kept }) => kept),
    };
    if (override !== undefined) setOverride(undefined);
    setFollowUpError(null);
    if (assetsOverlay) app.setAssetsOpen(false);
    /* sent (or queued): the copy kept for a reload goes now, so a reload never brings the sent words back */
    draftStore.clear({ project: projectKey, session: sessionId });
    setRestoredDraft(null);
    latestDraft.current = '';
    composerRef.current?.clear();
    setFollowUp('');
    setFollowUpRefs([]);
    setStudioRefs(new Map());
    setFileRefs([]);
    setSkillRefs([]);
    const otherDraftFiles = new Set([...drafts.current.values()].flatMap((draft) => draft.references.map((pill) => pill.id)));
    const files = composerFiles.take(attached.map((f) => f.id), otherDraftFiles);
    /* the agent still at work in this conversation (or messages already waiting there): it waits its turn, above the
       composer, and goes once the turn ends; the files and references go with it */
    if (busyHere()) {
      messageQueue.add(projectKey, sessionId, {
        id: message.id, message, files,
        draft: { text: followUp, studio: studioRefs, files: fileRefs, skills: skillRefs },
      });
      return;
    }
    void sendMessage(message, files);
  }

  /* Direct actions (a plan's Go ahead or a B-roll spot) own their words and references. Never send the
     composer's current contents, even if someone is typing or adding attachments at the same time. */
  function sendWords(text: string, refs: Reference[] = [], context?: string, broll = projectBrief): boolean {
    if (!agentReady || !chatRestored || !navigator.onLine) return false;
    const pills = refs.map((ref) => refPill(undefined, ref));
    const draft = [text, ...pills.map((pill) => promptReferenceToken(pill.id))].join(' ');
    const targets = refs.map((ref, i) => referenceWords(ref, i + 1));
    const message: ChatMessage = {
      id: makeLocalAgentTurnId(), sessionId, agent,
      instruction: [text, ...targets, context].filter(Boolean).join(' '),
      display: buildPromptDisplay(draft, pills.map(sentPill)), refs, skills: [], files: [],
      broll,
    };
    if (busyHere()) {
      const studio = new Map(refs.map((ref) => [ref.id, ref]));
      messageQueue.add(projectKey, sessionId, { id: message.id, message, files: [], draft: { text: draft, studio, files: [], skills: [] } });
      return true;
    }
    void sendMessage(message, []);
    return true;
  }

  const askRef = React.useRef<(request: StudioAsk) => void>(() => {});
  askRef.current = (request) => {
    if (!request.send) {
      appendSuggestion(request.text);
      composerRef.current?.insertReferences(takeStudioRefs(request.refs));
      return;
    }
    const sent = sendWords(request.text, request.refs, request.context);
    /* Reconnecting never dispatches a request. If the creator explicitly repeats
       the same action in Studio after connecting, retire the matching notice. */
    setUnsentAsks((items) => {
      const previous = items.find((item) => item.projectKey === projectKey && item.sessionId === sessionId
        && item.request.text === request.text && item.request.context === request.context
        && item.request.refs.length === request.refs.length
        && item.request.refs.every((ref, i) => ref.id === request.refs[i]?.id));
      if (sent) return previous ? items.filter((item) => item !== previous) : items;
      return previous ? items : [...items, { projectKey, sessionId, request, broll: projectBrief }];
    });
  };
  React.useEffect(() => app.onAsk?.((request) => askRef.current(request)), []);

  const sendWordsRef = React.useRef(sendWords);
  sendWordsRef.current = sendWords;
  // Only the latest turn can offer these buttons. Approval continues that exact
  // request even if the composer is already set up for something different.
  const planBrief = asset?.broll;
  const planButtons = React.useMemo(() => planActions({
    send: (text) => sendWordsRef.current(text, [], undefined, planBrief),
    composer: () => composerRef.current,
    draft: () => latestDraft.current,
    onChange: () => {
      if (planBrief && override === undefined && planBrief.style?.id !== projectStyle?.id) {
        setOverride(planBrief.style);
      }
    },
  }), [planBrief, override, projectStyle, setOverride]);
  const planFirst = useProjectPlanFirst(projectKey);

  /** Whether a message written now in the conversation shown waits: a turn of it runs, is about to be taken up again,
      or messages written before already wait. Read live: Enter twice in a row sees the turn the first one opened. */
  function busyHere(): boolean {
    return runningLocalTurns(projectKey).some((entry) => entry.sessionId === sessionId)
      || Boolean(asset && resumeRequests.current.has(asset.id))
      || messageQueue.list(projectKey, sessionId).length > 0;
  }

  /* the queued messages go, one at a time, once no turn of this project runs (it ended: done, stopped or failed): the
     conversation shown first, then the one queued in first. A turn opening registers at once, so the next waits. */
  const queueVersion = useQueueVersion(messageQueue);
  const runningNow = useRunningLocalTurns();
  React.useEffect(() => {
    if (!chatRestored || !online) return;
    if (runningLocalTurns(projectKey).length || resumeRequests.current.size) return;
    const next = messageQueue.next(projectKey, shownSession.current);
    if (!next || !messageQueue.take(projectKey, next.session, next.item.id)) return;
    void sendMessage({ ...next.item.message, id: makeLocalAgentTurnId() }, next.item.files);
    // sendMessage reads this render's state, as the composer's send does
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queueVersion, runningNow, chatRestored, online, projectKey]);

  /* the conversation shown's queued messages, and what each can do */
  const queued = useQueuedMessages(messageQueue, projectKey, sessionId);
  const queuePaused = useQueuePaused(messageQueue, projectKey, sessionId);
  const queuedBubbles = React.useMemo((): QueuedBubble[] => queued.map(({ id, message, files }) => {
    const pictures = new Map(files.flatMap((f): Array<[string, string]> => (f.thumb ? [[f.id, f.thumb]] : [])));
    return { id, display: message.display ?? null, text: message.instruction, broll: message.broll, ...(pictures.size ? { pictures } : {}) };
  }), [queued]);
  /* Send now: ahead of the others, the turn running stopped for it (openTurn stops it as any send does) */
  const sendQueuedNow = (id: string) => {
    if (!chatRestored || !navigator.onLine) return;
    messageQueue.resume(projectKey, sessionId);
    const item = messageQueue.take(projectKey, sessionId, id);
    if (item) void sendMessage({ ...item.message, id: makeLocalAgentTurnId() }, item.files);
  };
  /* Edit: back in the composer, its files and pills too, after what is written there already */
  const editQueued = (id: string) => {
    const item = messageQueue.take(projectKey, sessionId, id);
    if (!item) return;
    const written = latestDraft.current.trim() ? latestDraft.current.replace(/\s+$/, '') : '';
    const text = written ? `${written}\n${item.draft.text}` : item.draft.text;
    if (!written && item.message.broll) {
      const { once, style } = item.message.broll;
      setOverride(once || style?.id !== projectStyle?.id ? style : undefined);
    }
    composerFiles.restore(item.files);
    setStudioRefs((map) => new Map([...map, ...item.draft.studio]));
    setFileRefs((list) => [...list, ...item.draft.files.filter((pill) => !list.some((p) => p.id === pill.id))]);
    setSkillRefs((list) => [...list, ...item.draft.skills.filter((pill) => !list.some((p) => p.id === pill.id))]);
    /* written once the pills are the composer's, so each token finds its pill */
    requestAnimationFrame(() => { composerRef.current?.setText(text); composerRef.current?.focus(); });
  };
  const removeQueued = (id: string) => { messageQueue.take(projectKey, sessionId, id); };


  const runningHere = React.useMemo(() => runningNow.filter((r) => r.projectId === projectKey), [runningNow, projectKey]);
  const running = React.useMemo(() => new Set(runningHere.map((r) => r.sessionId)), [runningHere]);
  /* those waiting on the person's answer (a question, a permission): the sidebar's light says so */
  const waiting = useWaitingLocalTurns(runningHere);
  const taskPaused = !active && (asset?.status === 'cancelled' || asset?.status === 'error' || agentInterrupted);
  const pausedAgent = asset?.localAgent?.id;
  const nativeRecovery = (agent === 'promptcut' || agent === 'byok') && agent === pausedAgent;
  const continuing = Boolean(taskPaused && !resumeWaiting && pausedAgent && asset && (!('origin' in asset) || asset.origin !== 'background')
    && !followUpFilled);
  const canContinue = continuing && chatRestored && online && Boolean(running.has(sessionId) || asset?.unsent
    || !nativeRecovery || shownSessionItem?.agentSessions?.[agent]);
  /* the agent at work in this conversation: what is sent waits for its turn to end (the stop stays beside the send) */
  const queueing = active || resumeWaiting || running.has(sessionId);
  const canSend = followUpFilled && agentReady && chatRestored && online;
  const rosterAgent = la.roster?.find((a) => a.id === agent);
  const block = sendBlock({ restored: chatRestored, online, rosterLoaded: Boolean(la.roster),
    agent: rosterAgent ? { shown: rosterAgent.shown, status: rosterAgent.status } : null });
  /* written, and Send would be pressed (not Stop or Continue), but it cannot go: why, under the composer */
  const blockShown = followUpFilled && !stopping && !continuing ? block : null;
  React.useEffect(() => { if (!blockShown) setBlockedTries(0); }, [blockShown]);
  const sendLabel = t(stopping ? 'composer.stopTask' : continuing ? 'composer.continueTask' : blockShown ? blockWords(blockShown).label
    : queueing ? 'composer.queueMessage' : 'project.sendFollowUp');
  const continueTask = () => {
    if (!asset || !canContinue || resumeRequests.current.has(asset.id)) return;
    const restart = () => {
      const history = loadLocalAgentTurns(projectKey, sessionId);
      const saved = history.find(({ turn }) => turn.id === asset.id);
      if (!saved || (saved.turn.status !== 'cancelled' && saved.turn.status !== 'error')) return;
      const stopped: ChatTurn = saved.turn;
      if (stopped.unsent) {
        void sendMessage({ ...stopped.unsent, agent }, stopped.unsent.files, stopped);
        return;
      }
      const partialReply = saved.items.filter((item) => item.kind === 'text').map((item) => item.text).join('\n\n').slice(-8_000);
      const handoff = agent !== stopped.localAgent?.id;
      const text = handoff ? withInterruptedTask(history.filter(({ turn }) => turn.id !== stopped.id), saved)
        : nativeRecovery ? '' : JSON.stringify({ originalRequest: stopped.prompt, partialReply });
      void runTurn(openTurn(stopped.id, stopped.prompt, stopped.promptDisplay ?? null, stopped.attachments,
        { by: agent, recovery: stopped, handoff }), Promise.resolve({ text, images: [] }));
    };
    if (runningLocalTurns(projectKey).some((r) => r.id === asset.id)) {
      resumeRequests.current.set(asset.id, restart);
      renderResume();
    } else restart();
  };

  /* Plain unsent words, kept on this computer as they are written (lib/composer-draft-store), and put back in the
     composer of the same project and conversation after a reload: never sent by themselves, and said to be unsent. */
  const draftsArmed = React.useRef(false);
  React.useEffect(() => {
    draftsArmed.current = false;
    const store = pageDraftStorage();
    const id = shownSession.current;
    const scope = { project: projectKey, session: id };
    let text = store ? readDraft(store, scope) : null;
    /* a new chat not yet in the list gets a new id each time the chat opens: its words come back under the new one,
       only from the exact conversation shown before, and only if that one is still not in the list (never sent) */
    const before = shownBefore.current;
    if (!text && store && before && before !== id && !sessions.some((s) => s.id === id) && !sessions.some((s) => s.id === before)) {
      const orphan = readDraft(store, { project: projectKey, session: before });
      if (orphan) {
        keepDraft(store, { project: projectKey, session: before }, '', true);
        keepDraft(store, scope, orphan, true);
        text = orphan;
      }
    }
    if (!text) { draftsArmed.current = true; return undefined; }
    const recovered = text;
    const frame = requestAnimationFrame(() => {
      /* only into an empty composer of the conversation still shown (a first message or an undo may have filled it) */
      if (shownSession.current === id && !latestDraft.current.trim()) {
        latestDraft.current = recovered;
        setFollowUp(recovered);
        composerRef.current?.setText(recovered);
        setRestoredDraft(id);
      }
      draftsArmed.current = true;
    });
    return () => { cancelAnimationFrame(frame); draftsArmed.current = true; };
    // once, as the chat opens: its sessions are those it opened with
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  React.useEffect(() => {
    if (!draftsArmed.current) return;
    const plain = followUpRefs.length === 0 && !splitPromptReferenceText(followUp).some((segment) => segment.kind === 'reference');
    draftStore.update({ project: projectKey, session: sessionId }, followUp, plain);
  }, [followUp, followUpRefs, sessionId, projectKey, draftStore]);
  /* written at once when the page goes (a reload, the window closing) or the chat closes (another project) */
  React.useEffect(() => {
    const flush = () => draftStore.flush();
    window.addEventListener('pagehide', flush);
    window.addEventListener('beforeunload', flush);
    return () => { window.removeEventListener('pagehide', flush); window.removeEventListener('beforeunload', flush); flush(); };
  }, [draftStore]);
  const discardRestored = () => {
    draftStore.clear({ project: projectKey, session: sessionId });
    setRestoredDraft(null);
    latestDraft.current = '';
    composerRef.current?.clear();
    setFollowUp('');
    composerRef.current?.focus();
  };

  const drafts = React.useRef(new Map<string, { text: string; references: PromptReference[]; studio: Map<string, Reference>; files: PromptReference[]; skills: PromptReference[] }>());
  const switchSession = (id: string) => {
    if (id === shownSession.current) return;
    const text = latestDraft.current;
    if (text || followUpRefs.length || studioRefs.size || fileRefs.length || skillRefs.length) {
      drafts.current.set(shownSession.current, { text, references: [...followUpRefs], studio: studioRefs, files: fileRefs, skills: skillRefs });
    }
    /* the words written there before, as they were (pills too); else, plain words kept for a reload of that one */
    const draft = drafts.current.get(id);
    drafts.current.delete(id);
    const kept = draft ? null : (() => { const store = pageDraftStorage(); return store ? readDraft(store, { project: projectKey, session: id }) : null; })();
    shownSession.current = id;
    setRestoredDraft(kept ? id : null);
    latestDraft.current = draft?.text ?? kept ?? '';
    setFollowUp(latestDraft.current);
    setFollowUpRefs(draft?.references ?? []);
    setStudioRefs(draft?.studio ?? new Map());
    setFileRefs(draft?.files ?? []);
    setSkillRefs(draft?.skills ?? []);
    setFollowUpError(null);
    setBlockedTries(0);
    setUndoAsk(null);
    composerRef.current?.setText(latestDraft.current, draft?.references);
    setSessionId(id);
  };
  /* An empty conversation joins the list once it has a project brief or a turn. */
  const createSession = () => {
    switchSession(newSession().id);
    composerRef.current?.focus();
  };
  const onNewSession = (): boolean => {
    if (shownSession.current !== sessionId || (blank && !pendingStart && !running.has(sessionId))) {
      composerRef.current?.focus();
      return false;
    }
    createSession();
    return true;
  };
  newConversation.current = onNewSession;
  const onSelectSession = (id: string) => {
    switchSession(id);
    composerRef.current?.focus();
  };
  const onRenameSession = (id: string, title: string) => editSession(id, { title });
  const onPinSession = (id: string, pinned: boolean) => editSession(id, { pinned });
  const onUnreadSession = (id: string, unread: boolean) => editSession(id, { unread });
  /* a new conversation with what was said in this one so far (src/conversation-fork.mjs), shown in its place; `title`:
     the sidebar's words for it */
  const onForkSession = (id: string, title?: string) => {
    const session = loadSessions(projectKey).find((s) => s.id === id);
    if (!session) return;
    const fresh = newSession();
    const forked = forkConversation(session, chatTurns(projectKey), { id: fresh.id, now: fresh.createdAt,
      title: title ?? forkTitle(session.title || t('project.untitledSession'), t('projectMenu.forkTitle')) });
    for (const entry of forked.turns) putChatTurn(projectKey, entry);
    setSessions((list) => { const out = [forked.session as ProjectSessionItem, ...list]; saveSessions(projectKey, out); return out; });
    switchSession(fresh.id);
    composerRef.current?.focus();
  };
  /* the conversation shown, archived: a new one in its place */
  const onArchiveSession = (id: string, archived: boolean) => {
    if (archived && running.has(id)) return;
    editSession(id, { archived });
    if (archived && shownSession.current === id) createSession();
  };
  /* the conversation deleted, once the person said so: its files to the system's trash (src/chat-store.mjs
     deleteConversation), it off the list, and the one shown, a new one in its place; one that is working is not. Asked of
     the app before it leaves the list here, so the app reads what the list on disk says of it (its agent's sessions)
     before the list without it is written over it. */
  const onDeleteSession = (id: string): boolean => {
    if (running.has(id)) return false;
    const deleting = app.chat.deleteSession(projectKey, id);
    drafts.current.delete(id);
    draftStore.clear({ project: projectKey, session: id });
    setUnsentAsks((items) => items.filter((item) => item.projectKey !== projectKey || item.sessionId !== id));
    messageQueue.clear(projectKey, id);
    dropChatTurns(projectKey, id);
    setSessions((list) => { const out = list.filter((s) => s.id !== id); saveSessions(projectKey, out); return out; });
    if (shownSession.current === id) createSession();
    void deleting.then(
      (done) => { if (!done.ok) setFollowUpError(t('projectMenu.deleteKept')); },
      () => setFollowUpError(t('projectMenu.deleteKept')),
    );
    return true;
  };
  const shownSessions = React.useMemo(
    () => (sessions.some((s) => s.id === sessionId) ? sessions : [{ ...newSession(), id: sessionId }, ...sessions]),
    [sessions, sessionId],
  );

  const titleSlot = React.useSyncExternalStore(app.onConversationTitleSlot, app.conversationTitleSlot);
  /* where this column is (its side, the assets in it or beside it): set from its … menu */
  const placement = React.useSyncExternalStore(app.onPlacement ?? noPlacementChange, () => app.placement?.());
  /* the person's saved rules (Learnings): an app from before them has none to show */
  const [learningsOpen, setLearningsOpen] = React.useState(false);
  const openLearnings = React.useMemo(() => (app.learnings ? () => setLearningsOpen(true) : null), []);
  const closeLearnings = React.useCallback(() => setLearningsOpen(false), []);
  /* the proposals listed are the conversation shown's (the app keeps each to its project and conversation) */
  React.useEffect(() => { setLearningsConversation(sessionId); }, [sessionId]);
  const workbench = React.useSyncExternalStore(app.onWorkbench, app.workbench);
  const editorHidden = Boolean(workbench?.hidden);
  const toggleEditor = workbench?.projectId === project.id && (workbench.current || editorHidden) && app.setEditorHidden
    ? () => app.setEditorHidden?.(project.id, !editorHidden) : undefined;
  const managerSlot = React.useSyncExternalStore(app.onConversationManagerSlot, app.conversationManagerSlot);
  const showManagedChat = () => {
    app.setChatOpen(true);
    if (assetsOverlay) app.setAssetsOpen(false);
  };
  React.useEffect(() => {
    const live: Record<string, 'running' | 'waiting'> = {};
    for (const id of running) live[id] = waiting.has(id) ? 'waiting' : 'running';
    if (spendAsk && running.has(sessionId)) live[sessionId] = 'waiting';
    app.publishConversations({ projectId: project.id, ...navigationSessions(shownSessions, sessionId, live) });
  }, [project.id, shownSessions, sessionId, running, waiting, spendAsk]);
  React.useEffect(() => () => app.publishConversations(null), []);
  const selectFromNavigation = React.useRef<(id: string | null, message?: string, files?: HostFirstFile[]) => void>(() => {});
  selectFromNavigation.current = (id, message, files) => {
    if (id === null) {
      onNewSession();
      if (message || files?.length) {
        firstPlaced.current = null;
        if (message && !files?.length) editSession(shownSession.current, { pendingStart: message });
        setFirstMessage({ text: message ?? '', files: files ?? [], session: shownSession.current });
      }
    }
    else if (shownSessions.some(session => session.id === id)) onSelectSession(id);
  };
  React.useEffect(() => app.onSelectConversation(project.id, (id, message, files) => selectFromNavigation.current(id, message, files)), [project.id]);
  /* a new conversation's first message, begun where no project was open (HomeChat: this project's folder was made for
     it): put in the composer once the chat is read and the new conversation shows, then sent as the person would; the
     files brought with it are this chat's own from then on, under the pills they had, and it goes once they are in */
  const [firstMessage, setFirstMessage] = React.useState<{ text: string; files: HostFirstFile[]; session: string } | null>(null);
  // Project imports are already in assets/. Dispatch their plain text like a Studio
  // action, independent of the composer. Wait only for the initial roster check.
  // Once held, a request always needs an explicit Send, even after reconnecting.
  const handledFirst = React.useRef<typeof firstMessage>(null);
  const starting = firstMessage?.session === sessionId && !firstMessage.files.length;
  const dismissAsk = () => {
    if (pendingStart) {
      if (starting) {
        handledFirst.current = firstMessage;
        setFirstMessage(null);
      }
      editSession(sessionId, { pendingStart: undefined });
    } else {
      setUnsentAsks(items => items.filter(item => item !== unsentAsk));
    }
  };
  const checkingAgent = !la.roster || la.roster.some(a => a.id === agent && a.shown && a.status === 'checking');
  React.useEffect(() => {
    if (!firstMessage || firstMessage.files.length || handledFirst.current === firstMessage) return;
    const finish = (hold: boolean) => {
      if (handledFirst.current === firstMessage) return;
      handledFirst.current = firstMessage;
      setFirstMessage(null);
      if (!hold && shownSession.current === firstMessage.session && sendWordsRef.current(firstMessage.text)) {
        editSession(firstMessage.session, { pendingStart: undefined });
      }
    };
    if (sessionId !== firstMessage.session || !online || !blank) { finish(true); return; }
    if (chatRestored && !checkingAgent) { finish(false); return; }
    const timeout = setTimeout(() => finish(true), 10000);
    return () => clearTimeout(timeout);
  }, [firstMessage, sessionId, online, blank, chatRestored, checkingAgent, editSession]);
  /* what was put in, in which conversation, and the draft as it first showed: the message goes only as it was put
     there; changed by the person, or left for another conversation, it is theirs to send (it stays, but is not sent) */
  const firstPlaced = React.useRef<{ files: DesktopAttachment[]; session: string; draft: string | null } | null>(null);
  React.useEffect(() => {
    if (!firstMessage?.files.length) return;
    const armed = firstPlaced.current;
    const disarm = () => { firstPlaced.current = null; setFirstMessage(null); };
    if (firstMessage.session !== sessionId || (armed && (armed.session !== sessionId || !blank))) { disarm(); return; }
    if (!chatRestored || !blank) return;
    if (!armed) {
      const files = takeFirstFiles(firstMessage.files);
      firstPlaced.current = { files, session: sessionId, draft: null };
      composerRef.current?.setText(firstMessage.text, files.map(attachmentPill));
      return;
    }
    const draft = latestDraft.current;
    if (armed.draft === null) { if (!draft.trim()) return; armed.draft = draft; }
    else if (draft !== armed.draft) { disarm(); return; }
    const placed = new Set(armed.files.map((f) => f.id));
    if (composerFiles.files.some((f) => placed.has(f.id) && f.state === 'pending')) return;
    if (checkingAgent && online) return;
    disarm();
    submitFollowUp();
  });
  /* the sidebar renames, pins, archives or deletes one of these conversations (it asked the person before a delete);
     one that is working is not archived or deleted */
  const editFromNavigation = React.useRef<(id: string, edit: HostConversationEdit) => boolean>(() => false);
  editFromNavigation.current = (id, edit) => {
    if ((edit.archived || edit.deleted) && running.has(id)) return false;
    if (edit.deleted) return onDeleteSession(id);
    if (edit.fork) { onForkSession(id, edit.fork); return true; }
    if (edit.title !== undefined) onRenameSession(id, edit.title);
    if (edit.unread !== undefined) onUnreadSession(id, edit.unread);
    if (edit.pinned !== undefined) onPinSession(id, edit.pinned);
    if (edit.archived !== undefined) onArchiveSession(id, edit.archived);
    return true;
  };
  React.useEffect(() => app.onEditConversation(project.id, (id, edit) => editFromNavigation.current(id, edit)), [project.id]);

  const agentName = agent === 'byok' ? t('composer.agentOwnKey') : la.roster?.find((a) => a.id === agent)?.name ?? agent;
  /* the last turn failed for the account of the person's own agent it ran on: Switch account, and whose it is */
  const failedOn = asset?.localAgent?.id ?? agent;
  const switchFor = turnError && failedOn !== 'byok' && accountTrouble(turnError) && desktopBridge()?.openSettings
    ? { who: accountName(la.roster?.find((a) => a.id === failedOn)?.account) } : null;
  /* DeepSeek Harness's model runs on an API key this computer has none of: said in the chat's words, and a model of
     the person's DeepSeek account offered in its place, picked as the model menu picks it (for this agent from now on) */
  const keyless = turnError && failedOn === 'deepseek' ? routeWithoutKey(turnError) : null;
  const onAccount = keyless ? accountModel(agentOptions(la, 'deepseek')) : null;
  /* any of the account's models counts, picked here or in the menu: the one they are on is named */
  const onAccountPicked = onAccount ? accountModelOf(agentOptions(la, 'deepseek'), agentPrefs.deepseek?.[onAccount.configId]) : null;
  const pickAccountModel = () => {
    if (!onAccount) return;
    la.setPref('deepseek', onAccount.configId, onAccount.value);
    keepOnSession((s) => ({ agentPrefs: { ...s.agentPrefs, deepseek: { ...s.agentPrefs?.deepseek, [onAccount.configId]: onAccount.value } } }));
    composerRef.current?.focus();
  };

  /* a picture, sound or video of the project as Studio serves it (its media `what=file`): the chat's previews */
  const projectFileUrl = React.useCallback((src: string) => `/api/projects/${encodeURIComponent(project.id)}/media?what=file&path=${encodeURIComponent(src)}`, [project.id]);

  /* the send button: grey with nothing to send, the accent with something, the text colour with a square while it
     works (stop); round, the one filled thing in the composer */
  const sendReady = stopping || (continuing ? canContinue : canSend);
  const sendStatusId = React.useId();
  const sendTone = stopping ? 'bg-[var(--text)] text-[var(--bg-panel)] hover:opacity-90'
    : sendReady ? 'bg-[var(--accent)] text-[var(--on-accent)] hover:bg-[var(--primary-hover)] active:bg-[var(--primary-pressed)]'
      : 'bg-[var(--bg-pressed)] text-[var(--text-faint)]';
  /* One card: the words on top; under them Add and the assets at the left, the AI's name (its model menu) and the
     round send button at the right. */
  const editComposerCard = (
    <div className="flex flex-col gap-1">
      <div
        onKeyDownCapture={onComposerKey}
        data-prompt-shell=""
        className={`promptcut-composer rounded-[var(--r-xl)] border bg-[var(--chat-composer-bg)] transition-[border-color,box-shadow] duration-150 ${
          dropping ? 'border-[var(--accent)]' : 'border-[var(--border-strong)]'
        }`}
      >
        {(selectedStyle !== undefined || styleProblem) && <div className="flex min-w-0 items-center gap-1 px-2.5 pt-2">
          <span data-edit-scope="" title={linkedScope.map(ref=>ref.label).join(', ') || 'No selection attached to this message'}
            className="max-w-[34%] shrink-0 truncate border-r border-[var(--border)] px-1.5 pr-2 text-xs font-medium text-[var(--text)]">{scopeText}</span>
          <button type="button" aria-haspopup="dialog" data-chat-style=""
            title={selectedStyle === undefined ? 'Couldn’t load the project style. Open styles to retry. New requests will use no saved style.'
              : override !== undefined ? 'Only for this message. Project default: ' + (styleProblem ? 'Unavailable' : projectStyle?.name ?? 'Auto')
              : selectedStyle?.notes ?? 'The agent chooses the look for new B-roll. Change or create a style.'}
            onClick={browseStyles}
            className="flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-xs text-[var(--text-muted)] hover:bg-[var(--bg-field)]">
            <Palette size={13} className="shrink-0"/><span className="shrink-0">B-roll</span>
            <span className="truncate font-medium text-[var(--text)]">{selectedStyle === undefined ? 'Style unavailable · Retry' : selectedStyle?.name ?? 'Auto'}</span>
            {override !== undefined ? <span className="shrink-0 text-[var(--accent)]">This message</span> : <span className="text-[var(--text-muted)]">· Project</span>}
            <ChevronDown size={12} className="shrink-0"/>
          </button>
          {override !== undefined && <button aria-label="Use project default" className="shrink-0 rounded p-1 hover:bg-[var(--bg-hover)]" onClick={() => setOverride(undefined)}><X size={12}/></button>}
        </div>}
        {openedFile ? <AttachmentPreview item={openedFile} onClose={() => setOpenedFile(null)} /> : null}
        <div className="min-w-0 px-3.5 pb-1 pt-3">
          <PromptEditor
            ref={composerRef}
            defaultValue=""
            references={composerPills}
            onChange={onComposerChange}
            onSubmit={submitFollowUp}
            onReveal={revealPill}
            describe={describePill}
            onTransferReferences={onTransferReferences}
            revealLabel={t('library.revealReference')}
            removeLabel={t('library.removeReference')}
            placeholder={t(queueing ? 'project.composerPlaceholderBusy' : blank ? 'project.composerPlaceholderBlank' : 'project.composerPlaceholder')}
            minHeight={22}
            maxHeight={158}
            contentClassName="text-[14px] leading-[22px] text-[var(--text)]"
            onPasteFiles={(files) => attachFiles(files)}
            pillState={attachmentState}
            pillOpens={opensPill}
            showsDropCaret={showsDropCaret}
            mentions={{ providers: mentionProviders, label: t('mention.menu'), onOpen: loadMentionFiles }}
          />
        </div>
        <div className="flex min-w-0 items-center gap-0.5 px-2 pb-2">
          {/* Add, at the start of the row as in other chat apps: files and pictures for this message, and what
              Promptcut can do more (the Community's plugins and skills) */}
          <Popover open={addOpen} onOpenChange={setAddOpen} placement="top" align="start" anchorRef={addButtonRef} bare
            trigger={(
              <Tooltip label={addOpen ? undefined : t('project.addMenu')}>
                <button ref={addButtonRef} type="button" aria-haspopup="menu" aria-expanded={addOpen} onClick={() => setAddOpen(!addOpen)} aria-label={t('project.addMenu')}
                  className="promptcut-composer-tool">
                  <Plus size={16} strokeWidth={1.75} />
                </button>
              </Tooltip>
            )}>
            {/* the popup menu (Studio's globals.css .pc-menu) */}
            <div role="menu" aria-label={t('project.addMenu')} className="pc-menu flex w-max min-w-[224px] max-w-[320px] flex-col">
              {addItem(<Paperclip aria-hidden />, t('project.addAttachment'), () => attachInputRef.current?.click(), attachKeys)}
              {app.pickFolder ? addItem(<Folder aria-hidden />, t('project.addFolder'), () => void attachFolder()) : null}
              {addItem(<Blocks aria-hidden />, t('project.addSkillRef'), () => typeTrigger('/'), '/')}
              {addItem(<AtSign aria-hidden />, t('project.addReference'), () => typeTrigger('@'), '@')}
            </div>
          </Popover>
          {/* the Community is the sidebar's page, where what it has is found and looked after; here a video is made with
              what was added (skills and connectors from Add, at the start of the row) */}
          {/* Assets: what this video is made with, at hand beside the chat (its media, and Promptcut's templates, text, music
              and effects); the sidebar's Library, where everything the person keeps is looked after, is another place */}
          <Tooltip label={t('project.assets')}>
            <button type="button" onClick={() => app.setAssetsOpen(!assetsOpen)} aria-pressed={assetsOpen} data-quiet-pressed="" className="promptcut-composer-tool" aria-label={t('project.assets')}>
              <Inbox size={16} strokeWidth={1.75} aria-hidden />
            </button>
          </Tooltip>
          <div className="min-w-0 flex-1" />
          {/* the AI by its name: its menu picks which one answers, and with what */}
          <div className="flex min-w-0 shrink items-center">
            <ModelPopover
              placement="top"
              align="end"
              agent={agent}
              prefs={agentPrefs}
              onPick={(id) => keepOnSession(() => ({ agent: id }))}
              onPref={(id, configId, value) => keepOnSession((s) => ({ agentPrefs: { ...s.agentPrefs, [id]: { ...s.agentPrefs?.[id], [configId]: value } } }))}
            />
          </div>
          {/* something written while the turn runs: the button queues it, and the stop is still here, before it */}
          {(active || resumeWaiting) && !stopping && asset ? (
            <Tooltip label={t('composer.stopTask')} shortcut="Esc">
              <button
                type="button"
                onClick={() => stopTurn(asset.id)}
                className="promptcut-composer-tool"
                aria-label={t('composer.stopTask')}
              >
                <Square size={11} fill="currentColor" />
              </button>
            </Tooltip>
          ) : null}
          <Tooltip label={sendLabel} shortcut={stopping ? 'Esc' : continuing || blockShown ? undefined : 'Enter'}>
            <button
              type="button"
              onClick={stopping ? () => { if (asset) stopTurn(asset.id); } : continuing ? continueTask : submitFollowUp}
              /* written but blocked: still pressable (it says why, under the composer), so the reason is never silent */
              disabled={!stopping && (continuing ? !canContinue : !canSend && !blockShown)}
              aria-disabled={blockShown ? true : undefined}
              aria-describedby={blockShown ? sendStatusId : undefined}
              data-composer-action
              data-send-state={stopping ? 'stop' : sendReady ? 'ready' : blockShown ? 'blocked' : 'empty'}
              className={`ml-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-100 aria-disabled:cursor-not-allowed ${sendTone}`}
              aria-label={sendLabel}
            >
              {stopping ? <Square size={10} fill="currentColor" /> : continuing ? <Play size={12} fill="currentColor" /> : queueing ? <ListPlus size={15} /> : <ArrowUp size={16} strokeWidth={2.2} />}
            </button>
          </Tooltip>
        </div>
      </div>
      {/* why what is written cannot be sent now, and what to do; a live region kept in place so a reader hears it */}
      <div id={sendStatusId} role="status" aria-live="polite" data-send-blocked={blockShown ?? undefined}
        data-send-tried={blockShown && blockedTries ? '' : undefined}
        className={`flex min-w-0 items-center gap-2 px-2 text-xs ${blockedTries ? 'text-[var(--text)]' : 'text-[var(--text-muted)]'} ${blockShown ? '' : 'sr-only'}`}>
        {blockShown ? <>
          <span className="min-w-0 flex-1">{t(blockWords(blockShown).status).replace('{agent}', agentName)}</span>
          {blockOpensSettings(blockShown) && desktopBridge()?.openSettings ? (
            <button type="button" onClick={() => desktopBridge()?.openSettings?.('agents')}
              className="shrink-0 rounded px-1 font-medium text-[var(--accent)] underline-offset-2 hover:underline">
              {t('composer.openSettings')}
            </button>
          ) : null}
        </> : null}
      </div>
      <input
        ref={attachInputRef}
        type="file"
        multiple
        hidden
        onChange={(event) => { attachFiles(Array.from(event.target.files ?? [])); event.target.value = ''; }}
      />
    </div>
  );

  /* Esc stops the turn while it runs (the send button's other half): only one pressed in the chat, not held, and not
     just after one in Studio (lib/esc-stop.ts) */
  const escStops = React.useRef(escStopper());
  React.useEffect(() => {
    if ((!active && !resumeWaiting) || !asset) return undefined;
    const onKey = (event: KeyboardEvent) => { if (escStops.current(event, inChat(event.target))) stopTurn(asset.id); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, asset, resumeWaiting, stopTurn]);

  return (
    <ChatProjectContext.Provider value={projectKey}>
     <ActAssetUrlContext.Provider value={projectFileUrl}>
     <LearningsOpenContext.Provider value={openLearnings}>
     <PlanActionsContext.Provider value={planButtons}>
      <PromptPillHoverContext.Provider value={pillHover.hover}>
        <WaitingContext.Provider value={Boolean(localTurn?.state.question || localTurn?.state.permission || spendAsk)}>
          <StickToBottomContext.Provider value={thread}>
            {/* with the assets open only the composer shows, at the bottom, floating over Studio's drawer: the drawer
                runs on under it, fading out behind it so the words under the composer stay clear */}
            <aside
              /* a file from the disk dropped anywhere on the chat is brought along, a pill where it was let go (on the words) or
                 at the cursor; Studio's things dropped on it become pills too */
              onDragOver={(event) => {
                if (!showsDropCaret(event.dataTransfer)) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = 'copy';
                setDropping(true);
              }}
              onDragLeave={(event) => {
                if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
                setDropping(false);
              }}
              onDrop={(event) => {
                setDropping(false);
                /* Studio's first (a file of its media pane may carry the file too): dropped on the words, the editor has
                   put the pills where it was let go; anywhere else on the chat, they go where the cursor was */
                if (transferHasStudioRefs(event.dataTransfer)) {
                  if (!event.nativeEvent.defaultPrevented) {
                    composerRef.current?.insertReferences(takeStudioRefs(studioRefsFromTransfer(event.dataTransfer)), { x: event.clientX, y: event.clientY });
                  }
                  event.preventDefault();
                  event.stopPropagation();
                  return;
                }
                if (!transferHasFiles(event.dataTransfer)) return;
                event.preventDefault();
                event.stopPropagation();
                attachFiles(filesFromTransfer(event.dataTransfer), { x: event.clientX, y: event.clientY });
              }}
              data-chat-drop=""
              className={`relative flex min-h-0 min-w-0 flex-col overflow-hidden ${assetsOverlay ? 'mt-auto shrink-0' : 'flex-1 bg-[var(--bg-panel)]'}`}>
              {/* while something is dragged over the chat: the whole pane takes it, and says so */}
              {dropping && !assetsOverlay ? (
                <div aria-hidden className="pointer-events-none absolute inset-2 z-30 grid place-items-center rounded-[var(--r-xl)] border-2 border-dashed border-[var(--accent)] bg-[color-mix(in_srgb,var(--bg-panel)_95%,transparent)] backdrop-blur-[2px]">
                  <div className="flex flex-col items-center gap-2 text-[var(--text)]">
                    <ImagePlus size={26} className="text-[var(--accent)]" />
                    <span className="text-[13px] font-medium">{t('composer.dropHere')}</span>
                  </div>
                </div>
              ) : null}
              <div className={`relative min-h-0 min-w-0 flex-1 flex-col ${assetsOverlay ? 'hidden' : 'flex'}`}>
                {titleSlot && createPortal(<ConversationTitle key={sessionId} sessionId={sessionId}
                  title={shownSessions.find(item => item.id === sessionId)?.title.trim() || ''}
                  pinned={Boolean(shownSessions.find(item => item.id === sessionId)?.pinned)} running={running.has(sessionId)}
                  unread={Boolean(shownSessions.find(item => item.id === sessionId)?.unread)}
                  archived={Boolean(shownSessions.find(item => item.id === sessionId)?.archived)}
                  onRename={onRenameSession} onPin={onPinSession} onUnread={onUnreadSession} onArchive={onArchiveSession} onDelete={onDeleteSession}
                  onFork={(shownSessions.find(item => item.id === sessionId)?.turns ?? 0) > 0 ? (id) => onForkSession(id) : undefined}
                  onNew={() => { onNewSession(); }}
                  history={managerSlot ? undefined : <ConversationManager dismissSidebar={() => {}}
                    sessions={shownSessions} currentSessionId={sessionId} running={running}
                    onSelectSession={id => { showManagedChat(); onSelectSession(id); }}
                    onNewSession={() => { showManagedChat(); return onNewSession(); }}
                    onRenameSession={onRenameSession} onPinSession={onPinSession} onArchiveSession={onArchiveSession} />}
                  editorHidden={editorHidden} onToggleEditor={toggleEditor}
                  onLearnings={openLearnings ?? undefined}
                  planFirst={planFirst} onPlanFirst={(mode) => setProjectPlanFirst(projectKey, mode)}
                  placement={placement} onPlace={app.setPlacement ? (next, openAssets) => { app.setPlacement!(next); if (openAssets) app.setAssetsOpen(true); } : undefined} />, titleSlot)}
                {managerSlot && createPortal(<ConversationManager dismissSidebar={managerSlot.dismissSidebar}
                  sessions={shownSessions}
                  currentSessionId={sessionId}
                  running={running}
                  onSelectSession={id => { showManagedChat(); onSelectSession(id); }}
                  onNewSession={() => { showManagedChat(); return onNewSession(); }}
                  onRenameSession={onRenameSession}
                  onPinSession={onPinSession}
                  onArchiveSession={onArchiveSession}
                />, managerSlot.node)}
                <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
                  {/* the first message well below the session bar, as a chat app opens a conversation; the last well above
                      the composer, room for the way back to it */}
                  <div
                    ref={thread.viewportRef}
                    data-conversation-viewport
                    onScroll={(event) => setScrolled(event.currentTarget.scrollTop > 2)}
                    className={`flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto overflow-x-hidden [overflow-anchor:none] [scrollbar-gutter:stable] px-4${blank ? ' pb-2 pt-3.5' : ' pt-8 pb-24'}`}
                  >
                    {/* the conversation keeps to a reading column, however wide the chat is made */}
                    {blank ? (
                      <div ref={thread.contentRef} className="mx-auto flex min-h-full w-full max-w-[var(--chat-column)] flex-col">
                        {!unsentAsk && <ProjectStarters onPrompt={appendSuggestion} />}
                      </div>
                    ) : (
                      <div ref={thread.contentRef} className="mx-auto w-full min-w-0 max-w-[var(--chat-column)] shrink-0">
                        <PromptPillRevealContext.Provider value={sentPills}>
                          <TurnUndoContext.Provider value={onUndo}>
                          <TurnRevertContext.Provider value={onRevert}>
                          <ProjectFolderContext.Provider value={projectFolder}>
                            <ConversationMenuProvider key={sessionId} project={project} onAttach={attachConversationTarget}>
                              <LiveConversation
                                store={liveStore}
                                turns={opLog}
                                liveAssetId={isActive(asset) ? asset!.id : null}
                                liveActive={active}
                                liveActivity={activity}
                                lastTurnRef={tail.lastTurnRef}
                              />
                            </ConversationMenuProvider>
                          </ProjectFolderContext.Provider>
                          </TurnRevertContext.Provider>
                          </TurnUndoContext.Provider>
                        </PromptPillRevealContext.Provider>
                      </div>
                    )}
                  </div>
                  <div aria-hidden className={`pointer-events-none absolute inset-x-0 top-0 h-6 bg-gradient-to-b from-[var(--bg-panel)] to-transparent transition-opacity duration-150 ${scrolled && !blank ? 'opacity-100' : 'opacity-0'}`} />
                  {blank ? null : <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-[var(--bg-panel)] to-transparent" />}
                  {!blank && !thread.atBottom && (
                    <Tooltip label={t('project.jumpToLatest')}>
                      <button
                        type="button"
                        onClick={() => thread.scrollToBottom({ smooth: true })}
                        aria-label={t('project.jumpToLatest')}
                        className="absolute bottom-4 left-1/2 flex h-9 w-9 -translate-x-1/2 items-center justify-center rounded-full border border-[var(--border-strong)] bg-[var(--bg-raised)] text-[var(--text-muted)] shadow-[0_2px_10px_rgba(0,0,0,0.18)] transition hover:bg-[var(--bg-field)] hover:text-[var(--text)]"
                      >
                        <ArrowDown size={17} />
                      </button>
                    </Tooltip>
                  )}
                </div>
              </div>

              {/* Measure the whole footer so the drawer keeps its controls clear of the return action and composer. */}
              <div ref={composerBlockRef} className={`relative flex shrink-0 flex-col px-4 pb-1.5 [&>*]:mx-auto [&>*]:w-full [&>*]:max-w-[var(--chat-column)] ${assetsOverlay ? 'bg-[linear-gradient(to_bottom,transparent_var(--back-row,0px),var(--bg-panel)_var(--back-row,0px))]' : ''}`}>
                {assetsOverlay ? (
                  /* 4 px over the button, 8 under it: the drawer's foot beside it is set to meet its middle (Studio LibraryDrawer footInset) */
                  <div ref={backRowRef} className="flex justify-center pb-2 pt-1">
                    <button type="button" className="pointer-events-auto promptcut-chat-pill" style={{ background: 'var(--bg-panel)' }}
                      onClick={() => { app.setAssetsOpen(false); composerRef.current?.focus(); }}>
                      <ChevronLeft size={15} aria-hidden />{t('project.backToChat')}
                    </button>
                  </div>
                ) : null}
                <div className="flex flex-col gap-2" data-composer-cards="">
                  {/* what is said apart from the conversation, each a notice on the composer (NoticeCard): Studio's
                      own trouble, the asks waiting on the person, then this conversation's */}
                  {assetsOverlay ? null : banners}
                  {spendAsk ? (
                    <ComposerCard role="alertdialog" icon={<Coins size={14} />} title={spendAsk.title}
                      body={spendAsk.body ? <span className="break-words">{spendAsk.body}</span> : undefined}>
                      <CardActions>
                        <CardButton weight="quiet" onClick={() => app.asks.answer(spendAsk.id, false)}>{spendAsk.denyLabel}</CardButton>
                        <CardButton weight="primary" onClick={() => app.asks.answer(spendAsk.id, true)}>{spendAsk.allowLabel}</CardButton>
                      </CardActions>
                    </ComposerCard>
                  ) : null}
                  {localTurn?.state.question ? (
                    <LocalAgentQuestionCard
                      key={localTurn.state.question.requestId}
                      questions={localTurn.state.question.questions}
                      onDone={(answers) => { if (asset) void answerLocalAgentQuestion(asset.id, answers); }}
                    />
                  ) : null}
                  {localTurn?.state.permission ? (
                    <AgentPermissionCard
                      key={localTurn.state.permission.requestId}
                      agentName={agentName}
                      permission={localTurn.state.permission}
                      onAnswer={(optionId) => { if (asset) void answerLocalAgentPermission(asset.id, optionId); }}
                    />
                  ) : null}
                  {undoAsk ? (
                    <Notice tone="warn" role="alertdialog" title={t('undo.title')} onClose={() => setUndoAsk(null)}
                      actions={<>
                        <CardButton weight="quiet" onClick={() => setUndoAsk(null)}>{t('undo.cancel')}</CardButton>
                        <CardButton weight="danger" onClick={() => { const entry = undoAsk; setUndoAsk(null); void undoNow.current(entry); }}>{t('undo.confirm')}</CardButton>
                      </>}>
                      {t('undo.description')}
                    </Notice>
                  ) : null}
                  {revertAsk ? (
                    <Notice tone="warn" role="alertdialog" title={t('undo.revertTitle')} onClose={() => setRevertAsk(null)}
                      actions={<>
                        <CardButton weight="quiet" onClick={() => setRevertAsk(null)}>{t('undo.cancel')}</CardButton>
                        <CardButton weight="danger" onClick={() => { const entry = revertAsk; setRevertAsk(null); void revertNow.current(entry); }}>{t('undo.confirm')}</CardButton>
                      </>}>
                      {t('undo.revertDescription')}
                    </Notice>
                  ) : null}
                  {turnError && !closed.has(errorNoticeKey) ? (
                    <Notice tone="error" below onClose={() => close(errorNoticeKey)}
                      actions={<>
                        {/* what to send when it keeps failing */}
                        <CopyDiagnostics />
                        {/* failed for its account: Settings → Agents to switch it */}
                        {switchFor ? <CardButton weight="secondary" onClick={() => desktopBridge()?.openSettings?.('agents')}>{t('composer.switchAccount')}</CardButton> : null}
                        {onAccount && !onAccountPicked ? <CardButton weight="primary" onClick={pickAccountModel}>{t('composer.useAccountModel').replace('{model}', onAccount.name)}</CardButton> : null}
                      </>}>
                      {keyless ? t(onAccount ? 'composer.routeNoKey' : 'composer.routeNoKeyNoAccount')
                        : turnError === 'The model service took too long to respond. Try again or switch models.' ? t('composer.modelTimeout')
                          : modelConnection || oldConnectionError ? t('composer.modelConnection') : turnError}
                      {modelConnection || oldConnectionError ? <ModelConnectionDetails failure={modelConnection} legacyError={turnError} model={asset?.localAgent?.model} /> : null}
                      {onAccountPicked ? ` ${t('composer.accountModelPicked').replace('{model}', onAccountPicked.name)}` : null}
                      {switchFor?.who ? ` ${t('composer.signedInAs').replace('{account}', switchFor.who)}` : null}
                    </Notice>
                  ) : null}
                  {localTurn?.state.balance && !closed.has(`balance:${sessionId}`) ? <BalanceNotice balance={localTurn.state.balance} onClose={() => close(`balance:${sessionId}`)} /> : null}
                  {unsentAsk && (
                    <Notice title={starting ? t('starter.checking') : heldCount > 1
                      ? t('starter.unsentMany').replace('{count}', String(heldCount))
                      : t(!online ? 'starter.offline' : !agentReady ? 'starter.connect' : 'starter.unsent')} onClose={dismissAsk}
                      actions={!starting && agentReady ? (
                        <CardButton weight="primary" disabled={!online || !chatRestored} onClick={() => {
                          const { text, refs, context } = unsentAsk.request;
                          if (sendWords(text, refs, context, unsentAsk.broll)) dismissAsk();
                        }}>{t('starter.send')}</CardButton>
                      ) : null}>
                      <div data-unsent-request="" className="max-h-24 overflow-auto">
                        {unsentAsk.request.refs.length > 0 && <div className="font-medium tabular-nums text-[var(--text)]">
                          {unsentAsk.request.refs.map((ref) => ref.label).join(', ')}
                        </div>}
                        {unsentAsk.request.text}
                        {unsentAsk.broll && <div className="text-xs">B-roll · {unsentAsk.broll.style?.name ?? 'Auto'}</div>}
                        {heldCount > 1 && (!online || !agentReady) && (
                          <div className="mt-1">{t(online ? 'starter.connect' : 'starter.offline')}</div>
                        )}
                      </div>
                    </Notice>
                  )}
                  {restoredDraft === sessionId && followUpFilled ? (
                    <Notice onClose={() => setRestoredDraft(null)}
                      actions={<CardButton weight="quiet" onClick={discardRestored}>{t('composer.draftDiscard')}</CardButton>}>
                      <span data-draft-restored="">{t('composer.draftRestored')}</span>
                    </Notice>
                  ) : null}
                  {followUpError ? <Notice tone="error" onClose={() => setFollowUpError(null)}>{followUpError}</Notice> : null}
                  {contextFull ? (
                    <Notice onClose={() => setContextNoticeOff(sessionId)}
                      actions={<CardButton weight="secondary" onClick={onNewSession}>{t('composer.contextFullNew')}</CardButton>}>{t('composer.contextFull')}</Notice>
                  ) : null}
                  {/* what was written while the agent worked, waiting for its turn to end */}
                  <QueuedMessages items={queuedBubbles} paused={queuePaused} canSendNow={chatRestored && online}
                    onSendNow={sendQueuedNow} onEdit={editQueued} onRemove={removeQueued} />
                  {editComposerCard}
                </div>
              </div>
            </aside>
          </StickToBottomContext.Provider>
        </WaitingContext.Provider>
      </PromptPillHoverContext.Provider>
      {/* the person's saved rules, from the conversation's … menu or a saved proposal's See all */}
      <LearningsDialog open={learningsOpen} onClose={closeLearnings} />
     </PlanActionsContext.Provider>
     </LearningsOpenContext.Provider>
     </ActAssetUrlContext.Provider>
    </ChatProjectContext.Provider>
  );
}

/** The conversation subscribes to the transcript on its own, so streamed tokens re-render only it, not the whole page. */
function LiveConversation({ store, ...rest }: { store: LocalTranscriptStore } & Omit<React.ComponentProps<typeof ProjectConversation>, 'liveTranscript'>) {
  const transcript = React.useSyncExternalStore(store.subscribe, store.get, store.get);
  return <ProjectConversation {...rest} liveTranscript={transcript} />;
}
