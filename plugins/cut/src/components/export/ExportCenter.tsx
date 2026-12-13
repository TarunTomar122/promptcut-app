/**
 * The export center: the project menu's "Export".
 *
 * Video files open presets-first, like a share sheet: a few destination cards (Original, YouTube, X, Shorts / Reels,
 * Custom), the quality, a plain summary of what comes out and one Export button. Each card fills the same editable
 * encoding settings; the format, shape, resolution, frame rate, sound, subtitles, covers, every other platform preset,
 * render speed and sharing sit behind the "Advanced" disclosure. Other destinations cover editing projects,
 * transparent assets, GIFs, sound, stills and project files.
 *
 * Everything renders on this machine, in Studio's server (see lib/export-jobs): the dialog closes as soon as the
 * exports are queued, and the export tray follows them.
 *
 * What was chosen last time for each destination is kept in this browser (localStorage) and comes back next time.
 */
import { readKeptValue } from 'promptcut/kernel/brand-compat';
import {
  AlertTriangle, AudioLines, Captions, Check, ChevronDown, ChevronRight, Clapperboard, Film, FolderArchive, FolderOpen, Images, Layers, Loader2,
  SlidersHorizontal, Sparkles, X,
} from 'lucide-react';
import React from 'react';
import { createPortal } from 'react-dom';

import { useLanguage, useT } from 'promptcut/studio/react';
import { CODEC_LABEL, coversApi, coverThumb, EXPORT_ALPHA_CODECS, exportCaptions, exportEstimateBytes, exportFilmPixels, exportFramedDims, exportGifDims, exportGifEstimateBytes, exportPreset, exportPresetsFor, exportProjectSizes, exportSettings, FILM_FRAME_IDS, filmFrameBox, filmFrameRatio, formatBytes, formatFilmTime, formatTimecode, FRAME_RATES, probeFps, PROJECT_PARTS, rangeMarks, shapeOf, sizeTargetBitrate, sizeTargetLeast, startExports, TARGET_CODECS, TARGET_MBPS, targetAudioBps, targetEstimateBytes, type CoverInfo, type ExportCapabilities, type ExportJob, type ExportQuality, type ExportRequest, type ExportVideoCodec, type FilmFrameFill, type FilmFrameId, type NleAlpha, type ProjectPart, type ProjectSizes } from '@promptcut/film/page';
import { type FilmRange } from '@promptcut/film/page';
import { appHost as studioHost, pickFolder } from 'promptcut/studio';
import { LARGE_DIALOG, LARGE_DIALOG_BACKDROP, LARGE_DIALOG_SIDE, MenuSelect } from 'promptcut/studio/ui';
import { CustomFrame } from '../FramePicker';
import { applyRangeDelivery, exportEdgeText, readExportRanges, requestDurationMs, type ExportRangeDraft, type RangeDelivery } from '../../lib/export-range';
import { DEFAULT_VIDEO_EXPORT, legacySocialVideo, patchVideoExport, readVideoExport, videoExportPreset, type VideoExportSettings } from '../../lib/video-export-preset';
import { announceDeliveryLoudness, DELIVERY_LOUDNESS, keptLoudness } from '../../lib/delivery-loudness';
import { cleanMoments, loadSharedMoments, MOMENTS_MAX, momentSeconds, saveMoments } from '../../lib/export-moments';
import { EXPORT_COPY, loudnessName } from './export-copy';
import { MomentPicker } from './MomentPicker';
import { RangePicker } from './RangePicker';
import styles from './ExportCenter.module.css';

type Dest = 'video' | 'alpha' | 'nle' | 'gif' | 'audio' | 'subtitles' | 'images' | 'project';
type ExportScope = 'all' | 'timeline' | 'custom';
function supportsRange(dest: Dest, alphaClip: boolean): boolean {
  return dest === 'video' || dest === 'gif' || dest === 'audio' || dest === 'subtitles' || (dest === 'alpha' && !alphaClip);
}
type ImageOutput = 'files' | 'zip' | 'pdf' | 'pptx';
const IMAGE_OUTPUTS: readonly ImageOutput[] = ['files', 'zip', 'pdf', 'pptx'];

const DESTS: readonly { id: Dest; icon: React.ReactNode }[] = [
  { id: 'video', icon: <Film size={16} /> },
  { id: 'nle', icon: <Clapperboard size={16} /> },
  { id: 'alpha', icon: <Layers size={16} /> },
  { id: 'gif', icon: <Sparkles size={16} /> },
  { id: 'audio', icon: <AudioLines size={16} /> },
  { id: 'subtitles', icon: <Captions size={16} /> },
  { id: 'images', icon: <Images size={16} /> },
  { id: 'project', icon: <FolderArchive size={16} /> },
];

/** XML destinations: names are not translated; formats and help stay with their editor. */
const NLE_APPS = {
  premiere: { name: 'Premiere Pro', format: 'xml', hint: 'plugin.cut.exportCenter.nleHintPremiere' },
  resolve: { name: 'DaVinci Resolve', format: 'xml', hint: 'plugin.cut.exportCenter.nleHintResolve' },
  finalcut: { name: 'Final Cut Pro', format: 'fcpxml', hint: 'plugin.cut.exportCenter.nleHintFinalCut' },
} as const;
const DRAFT_APP_NAME = { jianying: 'Jianying', capcut: 'CapCut' } as const;

/** "As now" in a frame choice: the delivery frame picked beside the player. */
type FrameChoice = FilmFrameId | 'current';

/** The stems the server makes (exports.mjs STEMS): a video's own sound is the footage's, whatever the timeline calls it. */
type StemKind = 'voice' | 'music' | 'sfx' | 'footage';
const STEM_KINDS: readonly StemKind[] = ['voice', 'music', 'sfx', 'footage'];

/** "The whole film" in the transparent source list (a block is its clip id). */
const WHOLE_FILM = '__film__';

interface Settings {
  dest: Dest;
  workers: number | 'auto';
  video: VideoExportSettings;
  gif: { width: number; fps: number; frame: FrameChoice; fill: FilmFrameFill; burn: boolean };
  /** `source`: a block's clip id, or the whole film. */
  alpha: { codec: ExportVideoCodec; source: string; shortEdge: number; scale: number; fps: number; audio: boolean };
  /** `loudness`: the mix's, as a video's (lib/delivery-loudness); the stems stay as they are */
  audio: { format: 'wav' | 'm4a' | 'mp3'; mix: boolean; stems: boolean; loudness: number | null; loudnessChosen?: boolean };
  /** For an editing program: the sound as clips or as mixed stems. */
  /** the app it is for: `draft` 剪映 (in Chinese) or CapCut (elsewhere), the same draft; `auto`: the draft when that app
      is on this computer, else Premiere Pro */
  nle: { app: 'auto' | 'draft' | keyof typeof NLE_APPS; fps: number | 'source'; audio: 'clips' | 'stems';
    media: 'link' | 'copy';
    /** How the pages are written: for a draft, and for Premiere Pro or DaVinci Resolve (Final Cut Pro takes ProRes). */
    alphaDraft: NleAlpha; alphaXml: NleAlpha };
  subtitles: { format: 'srt' | 'vtt' | 'txt' };
  images: { as: ImageOutput; format: 'png' | 'jpg'; shortEdge: number; frame: FrameChoice; fill: FilmFrameFill; burn: boolean };
  /** The project itself: a zip or a folder, and which parts besides its work (conversations and logs are private). */
  project: { as: 'zip' | 'folder' } & Record<ProjectPart, boolean>;
  /** Where exports are written. Empty = the default folder. */
  folder: string;
}

const DEFAULTS: Settings = {
  dest: 'video',
  workers: 'auto',
  video: { ...DEFAULT_VIDEO_EXPORT },
  gif: { width: 640, fps: 15, frame: 'current', fill: 'contain', burn: true },
  alpha: { codec: 'prores4444', source: WHOLE_FILM, shortEdge: 1080, scale: 1, fps: 30, audio: true },
  audio: { format: 'wav', mix: true, stems: false, loudness: DELIVERY_LOUDNESS },
  nle: { app: 'auto', fps: 'source', audio: 'clips', media: 'copy', alphaDraft: 'auto', alphaXml: 'prores4444' },
  subtitles: { format: 'srt' },
  images: { as: 'files', format: 'png', shortEdge: 1080, frame: 'current', fill: 'contain', burn: false },
  project: { as: 'zip', history: false, chat: false, logs: false },
  folder: '',
};

const STORE_KEY = 'promptcut.exportCenter.v1';

/** Retain previous settings, including projects last exported from the former social-platform page. */
function loadSettings(language: string, projectFps: number): Settings {
  const first = DEFAULTS;
  try {
    const raw = JSON.parse(readKeptValue(localStorage, STORE_KEY) ?? 'null') as (Omit<Partial<Settings>, 'dest' | 'nle'> & {
      nle?: Partial<Settings['nle']> & { footage?: unknown; subtitles?: unknown };
      dest?: Dest | 'social' | 'slides';
      presets?: string[]; socialQuality?: ExportQuality; socialSubs?: 'auto' | 'on' | 'off';
      slides?: Omit<Settings['images'], 'as' | 'format'> & { format?: 'pdf' | 'pptx' };
    }) | null;
    if (!raw || typeof raw !== 'object') return first;
    const { footage: _oldFootage, subtitles: _oldSubtitles, ...savedNle } = raw.nle ?? {};
    const nle = { ...DEFAULTS.nle, ...savedNle };
    if (nle.media !== 'link' && nle.media !== 'copy') nle.media = DEFAULTS.nle.media;
    if (nle.app !== 'auto' && nle.app !== 'draft' && !Object.hasOwn(NLE_APPS, nle.app)) nle.app = 'auto';
    const images = { ...DEFAULTS.images, ...raw.images };
    if (!IMAGE_OUTPUTS.includes(images.as)) images.as = 'files';
    if (raw.dest === 'slides') {
      const { format, ...framing } = raw.slides ?? {};
      Object.assign(images, framing, { as: format === 'pdf' ? 'pdf' : 'pptx' });
    }
    const offered = exportPresetsFor(language);
    const previousPlatform = Array.isArray(raw.presets)
      ? raw.presets.find((id) => offered.some((p) => p.id === id))
      : language === 'zh-CN' ? 'bilibili' : 'youtube';
    const video = raw.dest === 'social'
      ? legacySocialVideo(previousPlatform ?? 'default', raw.socialQuality, raw.socialSubs, projectFps)
      : readVideoExport(raw.video);
    if (exportPreset(video.preset) && !offered.some((p) => p.id === video.preset)) video.preset = 'custom';
    return {
      ...DEFAULTS,
      ...raw,
      dest: raw.dest === 'slides' ? 'images' : raw.dest === 'social' ? 'video' : raw.dest ?? DEFAULTS.dest,
      /* sound starts on each time: switched off for one export and kept, every later one came out silent unnoticed */
      video,
      gif: { ...DEFAULTS.gif, ...raw.gif },
      alpha: { ...DEFAULTS.alpha, ...raw.alpha, audio: true },
      audio: { ...DEFAULTS.audio, ...raw.audio, loudness: keptLoudness(raw.audio ? raw.audio.loudness : DELIVERY_LOUDNESS, raw.audio?.loudnessChosen === true) },
      nle,
      workers: Number.isInteger(raw.workers) && Number(raw.workers) >= 1 && Number(raw.workers) <= 8 ? Number(raw.workers) : 'auto',
      subtitles: { ...DEFAULTS.subtitles, ...raw.subtitles },
      images,
      /* the parts besides the work start off each time (history, chat and logs are the person's own): only zip or
         folder is kept */
      project: { ...DEFAULTS.project, ...(raw.project?.as === 'folder' ? { as: 'folder' } : {}) },
    };
  } catch {
    return first;
  }
}

function saveSettings(s: Settings): void {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(s)); } catch { /* storage off (private window) */ }
  /* the preview is heard at the video's loudness */
  announceDeliveryLoudness();
}

const SHORT_EDGES = [480, 720, 1080, 1440, 2160];
/** The loudness a video can be exported at, in LUFS: streaming sites, podcasts, broadcast (EBU R128). */
const LOUDNESS_TARGETS = [-14, -16, -23] as const;
/** The loudness choices, said as what they are for. */
const LOUDNESS_NAMES: Record<(typeof LOUDNESS_TARGETS)[number], string> = {
  [-14]: EXPORT_COPY.loudnessChoiceStandard, [-16]: EXPORT_COPY.loudnessChoicePodcast, [-23]: EXPORT_COPY.loudnessChoiceBroadcast,
};
/**
 * The video page's destination cards, each an existing preset (video-export-preset): the project's own shape
 * ('default'), then platforms (lib/export-spec EXPORT_PRESETS). Any other preset, or settings changed by hand, is
 * the Custom card.
 */
const VIDEO_CARDS: readonly { preset: string; title: string }[] = [
  { preset: 'default', title: EXPORT_COPY.cardOriginal },
  { preset: 'youtube', title: EXPORT_COPY.cardYoutube },
  { preset: 'shorts', title: EXPORT_COPY.cardVertical },
];
const STILL_EDGES = [720, 1080, 1440, 2160];
/** A video's rates: the project's list (lib/timecode), one spec for both. */
const FPS_CHOICES = FRAME_RATES;
const GIF_WIDTHS = [320, 480, 640, 800, 1080];
const GIF_FPS = [10, 12, 15, 20, 24];
const VIDEO_CODECS: ExportVideoCodec[] = ['h264', 'hevc', 'prores422hq', 'prores4444', 'hevc_alpha', 'vp9', 'png'];
const ALPHA_SCALES = [0.5, 1, 2];
/** The rates editors take; a source at another NTSC rate (23.976, 59.94) comes as the "source" choice. */
const NLE_FPS = [23.976, 24, 25, 29.97, 30, 50, 59.94, 60];
/** How a draft and an XML write their pages (exports.mjs), the default first. */
const NLE_ALPHA: Record<'draft' | 'xml', readonly NleAlpha[]> = { draft: ['auto', 'png', 'prores'], xml: ['prores4444', 'png'] };
const NLE_ALPHA_NAME: Record<Exclude<NleAlpha, 'auto'>, string> = { png: 'PNG', prores: 'ProRes', prores4444: 'ProRes 4444' };
const VIDEO_SRC = /\.(mp4|m4v|mov|webm|mkv|avi|ogv)$/i;

/** Whether this machine's ffmpeg makes a codec (unknown until the server answers: assumed yes). */
function codecAvailable(codec: ExportVideoCodec, can: ExportCapabilities | null): boolean {
  if (!can) return true;
  switch (codec) {
    case 'h264': return can.h264;
    case 'hevc': return can.hevc;
    case 'hevc_alpha': return can.hevcAlpha;
    case 'vp9': return can.vp9;
    case 'prores422hq':
    case 'prores4444': return can.prores;
    case 'png': return true;
  }
}

export interface ExportCenterProps {
  open: boolean;
  onClose: () => void;
  projectId: string;
  /** Save pending edits before choosing the displayed revision to export. */
  savedRevision?: (timeSensitive?: boolean) => Promise<string | undefined>;
  savingEdits?: boolean;
  refreshPreview?: () => void;
  title: string;
  /** The film's length. */
  durationMs: number;
  stage: { w: number; h: number };
  /** The delivery frame picked beside the player. */
  frame: FilmFrameId;
  /**
   * What the timeline shows (its picture clips and sounds): scene boundaries for the range, the count of scene
   * stills, which stems there are. Missing: the range is the whole film or a part from 0, and the server finds the rest.
   */
  cameraTrack?: number | null;
  film?: {
    scenes: readonly { startMs: number; durMs: number; label: string; src?: string }[];
    sounds: readonly { kind: Exclude<StemKind, 'footage'>; durMs: number; src?: string }[];
    /** Video clips not probed yet: the film is not known to be silent while there are any. */
    unprobed?: number;
  } | null;
  /** Where the playhead is: the image picked to begin with (the middle of the film without it). */
  playheadMs?: number;
  /** The markers on the film (ms): the images or slides can be one at each. */
  markersMs?: readonly number[];
  /** The timeline's motion-graphic blocks: a transparent export can be just one of them. */
  mgBlocks?: readonly { clipId: string; label: string; startMs: number; durMs: number }[];
  /** From a block's "Export this clip": opens on transparent assets with that block chosen. */
  focusClipId?: string;
  /** The marked timeline range when this export was opened. */
  timelineRange?: FilmRange | null;
  /** The exports were queued (the tray shows them). */
  onQueued?: (jobs: ExportJob[]) => void;
  /** The film's covers (lib/covers): shown with a video, the ticked ones exported as pictures beside it; `edit` opens the cover studio. */
  covers?: { projectId: string; list: readonly CoverInfo[]; main: string | null; edit: () => void } | null;
  /** The project's frame rate (`.promptcut/settings.json`, else its footage's): a video's rate unless another is picked. */
  projectFps?: number;
  /** Media files the film uses that are gone: an export that draws or plays the film stops at them, so it is held back. */
  missingFiles?: readonly string[];
  /** The loudness the project's template set (its settings' `loudness`, LUFS): the export's unless the person picks one. */
  projectLoudness?: number | null;
}

/** Delivery types that draw the project's picture. */
const PICTURE_EXPORTS: ReadonlySet<Dest> = new Set(['video', 'alpha', 'gif', 'images']);

export function ExportCenter(props: ExportCenterProps) {
  const { open, onClose, timelineRange, durationMs: totalMs } = props;
  const t = useT();
  const language = useLanguage();
  /** the platforms offered in this language (a platform picked in another and not offered here is not exported) */
  const presets = React.useMemo(() => exportPresetsFor(language), [language]);
  const [can, setCan] = React.useState<ExportCapabilities | null>(null);
  const [renderAuto, setRenderAuto] = React.useState<number | null>(null);
  /** 剪映 and CapCut on this computer: an editing project for one goes into its drafts */
  const [draftApps, setDraftApps] = React.useState<{ jianying: boolean; capcut: boolean }>({ jianying: false, capcut: false });
  const [s, setS] = React.useState<Settings>(DEFAULTS);
  /* the loudness a video or a mix is delivered at: the person's pick, else the project's (a template's), else as mixed */
  const videoLoudness = s.video.loudnessChosen ? s.video.loudness : (props.projectLoudness ?? s.video.loudness);
  const audioLoudness = s.audio.loudnessChosen ? s.audio.loudness : (props.projectLoudness ?? s.audio.loudness);
  const [hydrated, setHydrated] = React.useState(false);
  const [scope, setScope] = React.useState<ExportScope>('all');
  const range = scope !== 'all';
  const projectFps = props.projectFps ?? 30;
  const timelineDraft: ExportRangeDraft | null = timelineRange
    ? { id: 'timeline', from: exportEdgeText(timelineRange.startMs, projectFps), to: exportEdgeText(timelineRange.endMs, projectFps) }
    : null;
  const [rangeParts, setRangeParts] = React.useState<ExportRangeDraft[]>([]);
  const [rangeDelivery, setRangeDelivery] = React.useState<RangeDelivery>('separate');
  const [working, setWorking] = React.useState<'finishingEdits' | 'queueing' | null>(null);
  /* the covers exported as pictures with a video: the main one, until others are ticked */
  const [coverPick, setCoverPick] = React.useState<readonly string[] | null>(null);
  /* the film's cover as the video's first frame (platforms that take the first frame show it) */
  const [coverFirst, setCoverFirst] = React.useState(false);
  const coversTicked = coverPick ?? (props.covers?.main ? [props.covers.main] : []);
  const [result, setResult] = React.useState<{ ok: boolean; text: string } | null>(null);
  /** The "Advanced" disclosure: closed unless the video was set up by hand. */
  // A creative change belongs to this export, never a future project's defaults.
  const [finish, setFinish] = React.useState<'off' | 'clean' | 'bright'>('off');
  const [advanced, setAdvanced] = React.useState(false);
  const [defaultFolder, setDefaultFolder] = React.useState<string>('');
  /** How many subtitle cues the film has (null until the server says). */
  const [captionCount, setCaptionCount] = React.useState<number | null>(null);
  /** Whether they are the film's caption tracks: part of its picture, in every export unless the track is hidden. */
  const [captionTracks, setCaptionTracks] = React.useState(false);
  /** How big the project and each of its parts are (null: not known yet). */
  const [projectSizes, setProjectSizes] = React.useState<ProjectSizes | null>(null);
  /** The footage's frame rate, as an editor's rate (an editor wants the source's exact rate: 29.97 in a 30 timeline slips a frame every 1,000). */
  const [nleSourceFps, setNleSourceFps] = React.useState<number | null>(null);
  /** The folder being typed after "Change…" (null when not editing). */
  const [folderDraft, setFolderDraft] = React.useState<string | null>(null);
  /** What the files are called, as typed here: the project's name to begin with, and when left empty. */
  const [exportName, setExportName] = React.useState<string>('');
  /** Whether that name was typed over: only then is it sent, so a dialog left alone exports as it always did. */
  const [nameTyped, setNameTyped] = React.useState(false);
  const dialogRef = React.useRef<HTMLDivElement>(null);
  const contentRef = React.useRef<HTMLDivElement>(null);
  const advancedRef = React.useRef<HTMLButtonElement>(null);
  // A different format starts at its own first option, even after scrolling
  // deep into the previous format's advanced controls.
  React.useLayoutEffect(() => {
    if (contentRef.current) contentRef.current.scrollTop = 0;
  }, [s.dest]);
  const showAdvanced = () => {
    setAdvanced(true);
    requestAnimationFrame(() => {
      const toggle = advancedRef.current;
      if (toggle?.getAttribute('aria-expanded') !== 'true') return;
      toggle.focus({ preventScroll: true });
      toggle.scrollIntoView({ block: 'start', inline: 'nearest' });
    });
  };
  // Waiting for an edit is cancellable. Once the request has gone out,
  // cancellation belongs to the tray so it can stop an actual render.
  const sending = React.useRef<{ waiting: boolean } | null>(null);
  const close = React.useCallback(() => {
    if (sending.current && !sending.current.waiting) return;
    sending.current = null;
    onClose();
  }, [onClose]);
  const submission = React.useRef<{ signature: string; id: string } | null>(null);

  React.useLayoutEffect(() => {
    if (!open) return;
    const previous = document.activeElement;
    dialogRef.current?.focus({ preventScroll: true });
    return () => {
      if (sending.current?.waiting) sending.current = null;
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, [open]);

  React.useEffect(() => {
    if (!open) return;
    const loaded = loadSettings(language, props.projectFps ?? 30);
    const loadedAlphaClip = props.mgBlocks?.some((b) => b.clipId === loaded.alpha.source) ?? false;
    const next: Settings = props.focusClipId
      ? { ...loaded, dest: 'alpha', alpha: { ...loaded.alpha, source: props.focusClipId } }
      : timelineRange && !supportsRange(loaded.dest, loadedAlphaClip) ? { ...loaded, dest: 'video' } : loaded;
    setS(next);
    setFinish('off');
    /* the advanced settings open by themselves only for a video set up by hand (the Custom card) */
    setAdvanced(next.dest === 'video' && !VIDEO_CARDS.some((c) => c.preset === next.video.preset));
    setHydrated(true);
    submission.current = null;
    setResult(null);
    setWorking(null);
    setFolderDraft(null);
    /* a name is this export's, not a setting: each visit starts from the project's own */
    setExportName(props.title);
    setNameTyped(false);
    setScope(timelineDraft ? 'timeline' : 'all');
    setRangeParts([timelineDraft ?? { id: 'initial', from: '0', to: exportEdgeText(Math.min(3000, totalMs), projectFps) }]);
    setRangeDelivery('separate');
    setCaptionCount(null);
    setCaptionTracks(false);
    setProjectSizes(null);
    const life = new AbortController();
    void exportSettings(props.projectId, life.signal).then((r) => {
      if (life.signal.aborted) return;
      setCan(r.can);
      setRenderAuto(r.render.auto);
      setDraftApps(r.drafts);
      setDefaultFolder(r.folder);
    }).catch(() => {});
    void exportCaptions(props.projectId, life.signal).then((r) => {
      if (life.signal.aborted) return;
      setCaptionCount(r.subtitles);
      setCaptionTracks(r.captionTracks);
    }).catch(() => {});
    return () => life.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  React.useEffect(() => {
    if (hydrated) saveSettings(s);
  }, [s, hydrated]);

  React.useEffect(() => {
    if (!open) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.key === 'Escape') { close(); return; }
      const dialog = dialogRef.current;
      if (e.key !== 'Tab' || !dialog || !(e.target instanceof Node) || !dialog.contains(e.target)) return;
      const choices = Array.from(dialog.querySelectorAll<HTMLElement>(
        'button, input, select, textarea, a[href], [tabindex]',
      )).filter(el => el.tabIndex >= 0 && !el.matches(':disabled') && !el.closest('[inert]') && el.getClientRects().length);
      const first = choices[0], last = choices.at(-1);
      if (!first || !last || (e.shiftKey ? e.target === first || e.target === dialog : e.target === last)) {
        e.preventDefault();
        (e.shiftKey ? last : first)?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, close]);

  const stage = props.stage;
  const film = props.film ?? null;
  const soundKinds = React.useMemo(
    () => new Set<StemKind>((film?.sounds ?? []).filter((x) => x.durMs > 0).map((x) => (x.src && VIDEO_SRC.test(x.src) ? 'footage' : x.kind))),
    [film],
  );
  /* silent only when every video's file said it has no sound: one not probed yet (or that failed to be) may have */
  const knownSilent = film != null && soundKinds.size === 0 && !film.unprobed;

  const blocks = React.useMemo(() => props.mgBlocks ?? [], [props.mgBlocks]);
  const captions = captionCount ?? 0;

  /* the first footage clip's rate, for the editor's "source" choice */
  const footageSrc = React.useMemo(
    () => [...(film?.scenes ?? [])].sort((a, b) => a.startMs - b.startMs).find((sc) => sc.src && VIDEO_SRC.test(sc.src))?.src ?? null,
    [film],
  );
  React.useEffect(() => {
    setNleSourceFps(null);
    if (!open || !footageSrc) return undefined;
    let live = true;
    void probeFps(props.projectId, footageSrc).then((fps) => {
      if (!live || fps == null) return;
      setNleSourceFps(NLE_FPS.find((f) => Math.abs(f - fps) < 0.05) ?? null);
    }).catch(() => {});
    return () => { live = false; };
  }, [open, footageSrc, props.projectId]);

  /* Clip edges remain shortcuts; the time fields can name any point in the film. */
  const boundaries = React.useMemo(() => rangeMarks(film?.scenes ?? [], totalMs), [film, totalMs]);

  const activeParts = scope === 'timeline' ? (timelineDraft ? [timelineDraft] : []) : rangeParts;
  const parsedRanges = range ? readExportRanges(activeParts, totalMs, projectFps) : null;
  const rangeMs = range && parsedRanges ? parsedRanges.reduce((n, [from, to]) => n + (to - from) * 1000, 0) : totalMs;

  const resolveFrame = (f: FrameChoice): FilmFrameId => (f === 'current' ? props.frame : f);
  /* 'source' is the project's own rate */
  const fpsFor = (f: number | 'source'): number => (f === 'source' ? projectFps : f);

  /* All four deliveries share the same picks. Read the old separate lists on first use, without losing a selection. */
  const [moments, setMoments] = React.useState<number[]>([]);
  React.useEffect(() => {
    if (!open || !(totalMs > 0)) return;
    const output = loadSettings(language, projectFps).images.as;
    const previous = output === 'pdf' || output === 'pptx' ? 'slides' : 'images';
    const list = cleanMoments(loadSharedMoments(props.projectId, previous) ?? [], totalMs, projectFps, MOMENTS_MAX.frames);
    setMoments(list);
    saveMoments(props.projectId, 'frames', list);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, props.projectId, totalMs > 0]);
  const pickMoments = (list: number[]) => {
    setMoments(list);
    saveMoments(props.projectId, 'frames', list);
  };

  const patch = <K extends keyof Settings>(key: K, value: Partial<Settings[K]> | Settings[K]) => {
    setS((prev) => key === 'video' ? { ...prev, video: patchVideoExport(prev.video, value as Partial<VideoExportSettings>) } : ({
      ...prev,
      [key]: typeof value === 'object' && !Array.isArray(value) && value !== null
        ? { ...(prev[key] as object), ...(value as object) }
        : value,
    }));
  };

  const dest: Dest = DESTS.some((d) => d.id === s.dest) ? s.dest : 'video';
  React.useEffect(() => {
    if (!open || dest !== 'project') return undefined;
    const life = new AbortController();
    void exportProjectSizes(props.projectId, life.signal).then((sizes) => {
      if (!life.signal.aborted) setProjectSizes(sizes);
    }).catch(() => {});
    return () => life.abort();
  }, [open, dest, props.projectId]);
  const imageDocument = s.images.as === 'pdf' || s.images.as === 'pptx';
  const alphaBlock = blocks.find((b) => b.clipId === s.alpha.source);
  const canRange = totalMs > 0 && supportsRange(dest, Boolean(alphaBlock));
  const scopeUnavailable = !canRange && range;
  const rangeInvalid = canRange && range && !parsedRanges;
  const rangeError = activeParts.length ? t('plugin.cut.exportCenter.rangeInvalid').replace('{end}', exportEdgeText(totalMs, projectFps)) : t('plugin.cut.exportCenter.rangePickOne');
  /* how long what comes out is: one element alone is its own length, not the film's */
  const outMs = dest === 'alpha' && alphaBlock ? alphaBlock.durMs : rangeMs;
  const selectedVideoPreset = exportPreset(s.video.preset);
  const videoCodec: ExportVideoCodec = codecAvailable(s.video.codec, can) && VIDEO_CODECS.includes(s.video.codec) ? s.video.codec : 'h264';
  /* the cover put first: the one shaped most like the video (the main one when two are as close) */
  const firstCover = React.useMemo(() => {
    const list = props.covers?.list ?? [];
    if (!list.length) return null;
    const want = filmFrameRatio(resolveFrame(s.video.frame), props.stage);
    const off = (c: CoverInfo) => Math.abs(Math.log(c.stage.w / c.stage.h / want)) - (c.folder === props.covers?.main ? 1e-6 : 0);
    return [...list].sort((a, b) => off(a) - off(b))[0]!.folder;
  }, [props.covers, s.video.frame, props.stage]); // eslint-disable-line react-hooks/exhaustive-deps
  const firstCoverInfo = props.covers?.list.find((c) => c.folder === firstCover);
  const firstCoverRatio = firstCoverInfo ? shapeOf(firstCoverInfo.stage).ratio : '';
  /* a delivery's bitrate or size, for the codecs held to one on the processor (HEVC's needs libx265) */
  const targetable = TARGET_CODECS.includes(videoCodec) && (videoCodec !== 'hevc' || !can || can.hevcBitrate !== false);
  const videoTarget = targetable ? s.video.target : null;
  // Keep unfinished input out of saved settings. The draft stays visible
  // across blur so a click on Export can't submit the last valid number.
  const [targetDraft, setTargetDraft] = React.useState<string | null>(null);
  const targetHintId = React.useId();
  React.useEffect(() => setTargetDraft(null), [open, dest, videoTarget]);
  const targetText = targetDraft ?? String(videoTarget === 'bitrate' ? s.video.targetMbps : s.video.targetMB);
  const changeTarget = (text: string) => {
    setTargetDraft(text);
    const n = parseTarget(text);
    if (n != null) patch('video', videoTarget === 'bitrate' ? { targetMbps: n } : { targetMB: n });
  };
  const alphaCodec: ExportVideoCodec = EXPORT_ALPHA_CODECS.includes(s.alpha.codec) && codecAvailable(s.alpha.codec, can) ? s.alpha.codec : 'prores4444';
  const audioFormat = s.audio.format === 'mp3' && can && !can.mp3 ? 'wav' : s.audio.format;
  /* the same draft is 剪映's or CapCut's: the one on this computer, else (both or neither) 剪映 in Chinese and CapCut in
     any other language; always by its own name */
  const known: 'jianying' | 'capcut' = language === 'zh-CN' ? 'jianying' : 'capcut';
  const draftApp = draftApps[known] || !draftApps[known === 'jianying' ? 'capcut' : 'jianying'] ? known : known === 'jianying' ? 'capcut' : 'jianying';
  const draftHere = draftApps[draftApp];
  /** a translation naming the draft's app */
  const tApp = (path: string) => t(path).replaceAll('{app}', DRAFT_APP_NAME[draftApp]);
  const nleApp = s.nle.app === 'auto' ? (draftHere ? 'draft' : 'premiere') : s.nle.app;
  /* a draft goes into its app's drafts folder, whatever folder is picked */
  const toDrafts = dest === 'nle' && nleApp === 'draft' && draftHere;
  /* Final Cut Pro takes ProRes only: no choice */
  const nleAlphaKind = nleApp === 'draft' ? 'draft' : nleApp === 'finalcut' ? null : 'xml';
  const nleAlphaPicked = nleAlphaKind === 'draft' ? s.nle.alphaDraft : s.nle.alphaXml;
  const nleAlpha: NleAlpha = !nleAlphaKind ? 'prores4444'
    : NLE_ALPHA[nleAlphaKind].includes(nleAlphaPicked) && (!nleAlphaPicked.startsWith('prores') || codecAvailable('prores4444', can)) ? nleAlphaPicked : NLE_ALPHA[nleAlphaKind][0];
  const codecName = (c: ExportVideoCodec) => CODEC_LABEL[c] + (c === 'png' ? ` ${t('plugin.cut.exportCenter.sequence')}` : '');

  /* the parts of the project asked that it has (a part it has none of is left out) */
  const projectParts = React.useMemo(
    () => PROJECT_PARTS.filter((part) => s.project[part] && (projectSizes == null || projectSizes[part] != null)),
    [s.project, projectSizes],
  );

  /* ── the exports this screen asks for ── */
  const cameraTrack = videoCodec === 'h264' || videoCodec === 'hevc' ? props.cameraTrack : null;
  const baseRequests = React.useMemo((): ExportRequest[] => {
    /* subtitles drawn into the picture: only a film that has some */
    const burn = (on: boolean) => (on && !captionTracks ? { burnSubtitles: true } : {});
    switch (dest) {
      case 'video': {
        const v = s.video;
        return [{
          kind: 'video', codec: videoCodec, frame: resolveFrame(v.frame), fill: v.fill, shortEdge: v.shortEdge, fps: fpsFor(v.fps),
          ...(videoTarget === 'bitrate' ? { bitrate: Math.round(v.targetMbps * 1e6) } : videoTarget === 'size' ? {} : { quality: v.quality }),
          ...(cameraTrack != null && finish !== 'off' ? { cameraFinish: { track: cameraTrack, mode: finish } } : {}),
          audio: v.audio, label: selectedVideoPreset?.name ?? codecName(videoCodec), ...burn(v.burn),
          ...(selectedVideoPreset ? { preset: selectedVideoPreset.name } : {}),
          ...((captionCount == null || captions > 0) && v.sidecar !== 'none' && videoCodec !== 'png' ? { sidecar: v.sidecar } : {}),
          ...(v.audio && videoLoudness != null && videoCodec !== 'png' ? { loudness: videoLoudness } : {}),
          ...(scope !== 'timeline' && coverFirst && firstCover && (videoCodec === 'h264' || videoCodec === 'hevc') ? { cover: firstCover } : {}),
        }];
      }
      case 'alpha': {
        const a = s.alpha;
        return alphaBlock
          ? [{ kind: 'video', codec: alphaCodec, clip: alphaBlock.clipId, scale: a.scale, fps: a.fps, quality: 'high', audio: a.audio, label: alphaBlock.label }]
          : [{ kind: 'video', codec: alphaCodec, frame: 'native', shortEdge: a.shortEdge, fps: a.fps, quality: 'high', audio: a.audio, label: codecName(alphaCodec) }];
      }
      case 'gif':
        return [{ kind: 'gif', frame: resolveFrame(s.gif.frame), fill: s.gif.fill, width: s.gif.width, fps: s.gif.fps, label: 'GIF', ...burn(s.gif.burn) }];
      case 'audio': {
        const stems = s.audio.stems;
        const mixed = stems ? s.audio.mix : true;
        return [{ kind: 'audio', format: audioFormat, stems, mix: mixed, label: t(stems ? 'plugin.cut.exportCenter.audioStems' : 'plugin.cut.exportCenter.audioMix'),
          ...(mixed && audioLoudness != null ? { loudness: audioLoudness } : {}) }];
      }
      case 'nle':
        return [{
          kind: 'nle', format: nleApp === 'draft' ? draftApp : NLE_APPS[nleApp].format, fps: s.nle.fps === 'source' ? (nleSourceFps ?? projectFps) : s.nle.fps, audio: s.nle.audio, media: s.nle.media, alpha: nleAlpha,
          label: nleApp === 'draft' ? tApp('plugin.cut.exportCenter.nleDraftTitle') : `${NLE_APPS[nleApp].name} XML`,
        }];
      case 'subtitles':
        return [{ kind: 'subtitles', format: s.subtitles.format, label: s.subtitles.format === 'txt' ? t('plugin.cut.exportCenter.transcript') : s.subtitles.format.toUpperCase() }];
      case 'images': {
        const at = momentSeconds(moments);
        if (!at.length) return [];
        const framing = { shortEdge: s.images.shortEdge, frame: resolveFrame(s.images.frame), fill: s.images.fill, at, ...burn(s.images.burn) };
        return s.images.as === 'pdf' || s.images.as === 'pptx'
          ? [{ kind: 'slides', format: s.images.as, ...framing, label: s.images.as.toUpperCase() }]
          : [{ kind: 'stills', as: s.images.as, format: s.images.format, ...framing, label: momentsSummary(s.images.as, at.length, t) }];
      }
      case 'project':
        return [{
          kind: 'project', as: s.project.as, parts: projectParts,
          label: t(s.project.as === 'zip' ? 'plugin.cut.exportCenter.projectZip' : 'plugin.cut.exportCenter.projectFolder'),
        }];
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cameraTrack, finish, dest, s, can, nleApp, nleAlpha, draftApp, props.frame, blocks, nleSourceFps, captions, captionCount, captionTracks, projectParts, moments, coverFirst, firstCover, scope]); // eslint-disable-line react-hooks/exhaustive-deps

  /* the sound a video's size target leaves room for: none when the film is known to have none */
  const targetAudio = (r: ExportRequest) => (r.kind === 'video' && r.audio && !knownSilent ? targetAudioBps(r.codec) : 0);
  const requests = React.useMemo(() => {
    const ranged = canRange && range && parsedRanges ? applyRangeDelivery(baseRequests, parsedRanges, rangeDelivery) : baseRequests;
    const requestedWorkers = s.workers;
    const asked = ranged.map((r) => requestedWorkers !== 'auto' && ['video', 'gif', 'nle'].includes(r.kind) ? { ...r, workers: requestedWorkers } : r);
    if (dest !== 'video' || videoTarget !== 'size') return asked;
    /* a size is a bitrate for each file, from its own length, its peaks held to it: the file never comes out over */
    return asked.map((r) => {
      if (r.kind !== 'video') return r;
      const bitrate = Math.min(TARGET_MBPS[1] * 1e6, sizeTargetBitrate(r.codec, s.video.targetMB * 1e6, requestDurationMs(r, totalMs), targetAudio(r)));
      return { ...r, bitrate, maxrate: bitrate };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [baseRequests, canRange, range, parsedRanges, rangeDelivery, dest, videoTarget, s.video.targetMB, s.workers, totalMs, knownSilent]);

  /* One likely size, not a range (a range from a fifth to four times over told nobody anything): what is in the picture
     decides a video's or a GIF's size (export-spec.ts), so the estimate is a typical film's, the middle of the spread
     on a log scale; ProRes spends about its full rate on camera footage, so its upper end; held to a bitrate and sound
     are near exact. */
  const estBytes = React.useMemo(() => requests.reduce<number>((total, r) => {
    const likely = ([low, high]: readonly [number, number]) => total + Math.sqrt(Math.max(0, low) * Math.max(0, high));
    if (r.kind === 'video') {
      /* one block's size depends on the block: not guessed */
      if (r.clip) return total;
      /* held to a bitrate: about that, a still picture less */
      if (r.bitrate) return total + targetEstimateBytes(r.bitrate, requestDurationMs(r, totalMs), targetAudio(r));
      const frame = r.frame ?? 'native', fill = r.fill ?? 'contain';
      const size = exportFramedDims(stage, frame, fill, r.shortEdge ?? Math.min(stage.w, stage.h));
      const range = exportEstimateBytes({
        codec: r.codec, size, filmPixels: exportFilmPixels(stage, frame, fill, size), fps: r.fps, quality: r.quality ?? 'high', durationMs: requestDurationMs(r, totalMs),
        audio: r.audio && r.codec !== 'png' && !knownSilent, proresKs: !can?.proresChip, mainVideo: props.cameraTrack != null,
      });
      return r.codec.startsWith('prores') ? total + range[1] / 1.1 : likely(range);
    }
    if (r.kind === 'gif') {
      const frame = r.frame ?? 'native', fill = r.fill ?? 'contain';
      const size = exportGifDims(filmFrameBox(stage, frame, fill), r.width);
      return likely(exportGifEstimateBytes({ size, filmPixels: exportFilmPixels(stage, frame, fill, size), fps: r.fps, durationMs: requestDurationMs(r, totalMs) }));
    }
    if (r.kind === 'audio') {
      /* 48 kHz 16-bit stereo; AAC and MP3 at 256k (exports.mjs SOUND_CODECS) */
      const per = r.format === 'wav' ? 192_000 : 32_000;
      const files = (r.mix ? 1 : 0) + (r.stems ? soundKinds.size : 0);
      return total + per * (requestDurationMs(r, totalMs) / 1000) * Math.max(1, files);
    }
    if (r.kind === 'project' && projectSizes) {
      return total + r.parts.reduce((n, part) => n + (projectSizes[part] ?? 0), projectSizes.work);
    }
    return total;
  }, 0), [requests, stage, totalMs, soundKinds, knownSilent, projectSizes, can, props.cameraTrack]); // eslint-disable-line react-hooks/exhaustive-deps
  /* "≈ 23 MB" */
  const estText = estBytes > 0 ? EXPORT_COPY.estimate.replace('{size}', formatBytes(estBytes)) : '';
  /* a size asked is what the file stays under, said in its own words (formatBytes counts in 1024s) */
  const sizeCap = dest === 'video' && videoTarget === 'size' && requests.length === 1 ? `≤ ${Number(s.video.targetMB.toFixed(2))} MB` : '';

  const folder = s.folder || defaultFolder;
  const folderLabel = folderName(folder) || t('plugin.cut.exportCenter.defaultFolder');

  const fileCount = requests.reduce((n, r) => {
    if (r.kind === 'stills' && r.as === 'files') return n + (r.at?.length ?? 1);
    if (r.kind === 'audio') return n + (r.mix ? 1 : 0) + (r.stems ? Math.max(1, soundKinds.size) : 0);
    if (r.kind === 'video' && r.sidecar) return n + 2;
    return n + 1;
  }, 0);

  /* The preview's missing-file report is advisory. A selection may render without those sources. */
  const missing = props.missingFiles ?? [];
  const missingReason = missing.length && PICTURE_EXPORTS.has(dest) && !(canRange && range)
    ? t('plugin.cut.exportCenter.missingMedia').replace('{n}', String(missing.length))
      .replace('{files}', missing.slice(0, 3).map((f) => f.split('/').pop()).join(', ') + (missing.length > 3 ? ', …' : ''))
    : null;
  const targetError = ((): string | null => {
    if (dest !== 'video' || !videoTarget) return null;
    if (parseTarget(targetText) == null) return t('plugin.cut.exportCenter.targetNumber');
    const mbps = videoTarget === 'bitrate' ? s.video.targetMbps : Math.min(...requests.map((r) => (r.kind === 'video' ? r.bitrate ?? 0 : Infinity))) / 1e6;
    if (videoTarget === 'bitrate' && !(mbps >= TARGET_MBPS[0] && mbps <= TARGET_MBPS[1])) return t('plugin.cut.exportCenter.targetRange');
    if (videoTarget === 'size' && !(mbps >= TARGET_MBPS[0])) {
      const least = Math.max(...requests.map((r) => (r.kind === 'video' ? sizeTargetLeast(r.codec, requestDurationMs(r, totalMs), targetAudio(r)) : 0)));
      return t('plugin.cut.exportCenter.targetTooSmall').replace('{min}', `${Math.ceil(least / 1e5) / 10} MB`);
    }
    return null;
  })();
  const emptyReason = ((): string | null => {
    if (!totalMs && dest !== 'project') return t('plugin.cut.exportCenter.emptyFilm');
    if (scopeUnavailable) return t('plugin.cut.exportCenter.rangeUnavailable');
    if (rangeInvalid) return rangeError;
    if (targetError) return targetError;
    if (dest === 'images' && moments.length === 0) return t('plugin.cut.exportCenter.pickMoments');
    if (dest === 'images' && imageDocument && moments.length > MOMENTS_MAX.slides) return t('plugin.cut.exportCenter.imagePageLimit').replace('{n}', String(MOMENTS_MAX.slides));
    if (dest === 'subtitles' && captionCount != null && captions === 0) return t('plugin.cut.exportCenter.noCaptions');
    if (dest === 'audio' && knownSilent) return t('plugin.cut.exportCenter.noAudio');
    return null;
  })();

  /* ── doing it ── */
  const queue = async (jobs: ExportRequest[], sample = false) => {
    if (sending.current || working || emptyReason) return;
    const attempt = { waiting: true };
    sending.current = attempt;
    dialogRef.current?.focus({ preventScroll: true });
    setResult(null);
    setWorking('finishingEdits');
    try {
      /* the name typed here, unless there is none or its field is hidden (a draft is named by its app): every way out
         of this screen comes through here */
      const typed = sample ? (exportName.trim() || props.title) + ' - Preview' : nameTyped && !toDrafts ? exportName.trim() : '';
      const named = typed ? jobs.map((job, index) => ({ ...job, name: typed + (canRange && range && rangeDelivery === 'separate' && (parsedRanges?.length ?? 0) > 1 ? ` - ${String(index + 1).padStart(2, '0')}` : '') })) : jobs;
      const needsFilm = named.some((job) => job.kind !== 'project');
      const timeSensitive = sample || range || dest === 'images' || (dest === 'video' && videoTarget === 'size');
      const saved = await props.savedRevision?.(timeSensitive);
      if (sending.current !== attempt) return;
      attempt.waiting = false;
      const revision = needsFilm ? saved : undefined;
      setWorking('queueing');
      if (needsFilm && props.savedRevision && !revision) throw new Error(t('plugin.cut.exportCenter.waitForFilm'));
      // Reuse the same receipt only while this dialog is still waiting for confirmation.
      // The server knows the default directory even before exportSettings resolves.
      const outputFolder = s.folder || undefined;
      const signature = JSON.stringify([props.projectId, named, outputFolder, revision, sample]);
      if (submission.current?.signature !== signature) submission.current = { signature, id: crypto.randomUUID() };
      const queued = await startExports(props.projectId, named, outputFolder, revision, submission.current.id, sample);
      props.onQueued?.(queued);
      /* the ticked covers, as pictures beside the video */
      if (!sample && dest === 'video' && scope !== 'timeline' && props.covers && coversTicked.length) {
        void coversApi.draw(props.covers.projectId, [...coversTicked], 'jpg', { folder: folder || undefined, reveal: false }).catch(() => {});
      }
      onClose();
    } catch (e) {
      if (sending.current !== attempt) return;
      if (e instanceof Error && 'code' in e && e.code === 'export-preview-expired') {
        props.refreshPreview?.();
        setResult({ ok: false, text: t('plugin.cut.exportCenter.previewRefreshing') });
      } else {
        setResult({ ok: false, text: e instanceof TypeError ? t('plugin.cut.exportCenter.engineDown') : (e instanceof Error ? e.message : String(e)) });
      }
    } finally {
      if (sending.current === attempt) {
        sending.current = null;
        setWorking(null);
      }
    }
  };

  const commitFolder = () => {
    if (folderDraft == null) return;
    const next = folderDraft.trim();
    patch('folder', next === defaultFolder ? '' : next);
    setFolderDraft(null);
  };
  /* the app's own folder dialog where there is an app (lib/host.ts `folders`); in a browser, the path typed */
  /* the system's folder dialog: the app's own where there is an app (lib/host.ts `folders`), else the one Studio opens
     on this computer for the page; only where neither can, the path is typed */
  const [picking, setPicking] = React.useState(false);
  const changeFolder = async () => {
    if (picking) return;
    setPicking(true);
    try {
      const ask = { title: t('plugin.cut.exportCenter.pickTitle'), button: t('plugin.cut.exportCenter.pickButton'), ...(folder ? { at: folder } : {}) };
      const pick = studioHost?.folders?.pick;
      const picked = pick ? await pick(ask) : await pickFolder(ask.title, ask.at);
      if (picked) patch('folder', picked === defaultFolder ? '' : picked);
    } catch {
      setFolderDraft(folder);
    } finally {
      setPicking(false);
    }
  };

  if (!open || typeof document === 'undefined') return null;

  const primaryLabel = working ? t(`plugin.cut.exportCenter.${working}`)
    : (fileCount > 1 ? t('plugin.cut.exportCenter.exportN').replace('{n}', String(fileCount)) : t('plugin.cut.exportCenter.export'));
  // A proof goes through the same queue, saved revision, grade, mix and
  // encoder as delivery. Never queue adjacent parts or publish sidecars.
  const candidate = requests[0];
  const proof = candidate?.kind === 'video' && !candidate.clip && !candidate.ranges && requests.length === 1 ? candidate : null;
  const [low, high] = proof?.range ?? [0, totalMs / 1000];
  const from = Math.max(low, Math.min(high - 5, (props.playheadMs ?? 0) / 1000));
  const to = Math.min(high, from + 5);
  const disabled = Boolean(working) || Boolean(emptyReason) || (dest === 'nle' && s.nle.app === 'auto' && !can);

  /* ── the video page's share sheet ── */
  /* the card lit: a preset of its own, else Custom (settings changed by hand, or another platform's preset) */
  const cardPreset = VIDEO_CARDS.some((c) => c.preset === s.video.preset) ? s.video.preset : 'custom';
  const videoFrame = resolveFrame(s.video.frame);
  const videoDims = exportFramedDims(stage, videoFrame, s.video.fill, s.video.shortEdge);
  /* the shape asked is not the film's: fit it with bars or fill and crop, said beside the cards */
  const videoFrameDiffers = videoFrame !== 'native' && Math.abs(filmFrameRatio(videoFrame, stage) - stage.w / Math.max(1, stage.h)) > 0.01;
  const dimsText = (d: { w: number; h: number }) => `${d.w} × ${d.h}`;
  const qualityText = targetError || videoCodec.startsWith('prores') || videoCodec === 'png' ? ''
    : videoTarget === 'bitrate' ? formatMbps(s.video.targetMbps * 1e6)
    : videoTarget === 'size' ? `≤ ${Number(s.video.targetMB.toFixed(2))} MB`
    : `${t(`plugin.cut.exportCenter.q${s.video.quality[0]!.toUpperCase()}${s.video.quality.slice(1)}`)} ${t('plugin.cut.exportCenter.quality').toLowerCase()}`;
  const pictureSummary = [dimsText(videoDims), `${fpsFor(s.video.fps)} fps`, codecName(videoCodec), qualityText].filter(Boolean).join(' · ');
  const soundSummary = !s.video.audio || videoCodec === 'png' ? EXPORT_COPY.soundOff : `${EXPORT_COPY.loudnessLabel}: ${loudnessName(videoLoudness)}`;
  const subtitlesSummary = captions > 0 ? [
    captionTracks ? EXPORT_COPY.subtitlesDrawn : s.video.burn ? EXPORT_COPY.subtitlesBurned : EXPORT_COPY.subtitlesNotBurned,
    s.video.sidecar !== 'none' && videoCodec !== 'png' ? EXPORT_COPY.subtitlesFile.replace('{format}', s.video.sidecar.toUpperCase()) : '',
  ].filter(Boolean).join(' ') : '';
  const rendersHere = ['video', 'alpha', 'gif', 'nle'].includes(dest);
  /* what the disclosure holds, said on it while it is closed */
  const advancedHint = [
    dest === 'video' ? EXPORT_COPY.advancedHintVideo : rendersHere ? EXPORT_COPY.advancedHintRender : '',
  ].filter(Boolean).join(' · ');

  return createPortal(
    <div
      /* a plain dim, no backdrop blur: a blur over the whole window is drawn again on every frame of a wheel scroll in
         the dialog, and the window flickered on macOS */
      className={LARGE_DIALOG_BACKDROP}
      onClick={close}
    >
      <div
        ref={dialogRef}
        role="dialog"
        tabIndex={-1}
        aria-modal="true"
        aria-label={t('plugin.cut.exportCenter.title')}
        aria-busy={Boolean(working)}
        className={`${LARGE_DIALOG} ${styles.dialog} outline-none`}
        style={{ animation: 'promptcut-rise 0.16s ease-out both' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* left: the video first, the other formats under it */}
        {/* the list scrolls when the window is short; the note under it stays whole */}
        <nav inert={!!working} className={`${LARGE_DIALOG_SIDE} ${styles.side}`}>
          <h2 className="shrink-0 px-6 pb-4 pt-6 text-[16px] font-semibold tracking-tight text-[var(--text)]">{t('plugin.cut.exportCenter.title')}</h2>
          <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto overscroll-contain px-3 pb-2">
          {DESTS.map((d, index) => {
            const on = dest === d.id;
            return (
              <React.Fragment key={d.id}>
                {index === 1 ? (
                  <span className="px-3 pb-1 pt-4 text-[12px] font-medium text-[var(--text-muted)]">{EXPORT_COPY.otherFormats}</span>
                ) : null}
                <button
                  type="button"
                  aria-pressed={on}
                  title={t(`plugin.cut.exportCenter.dest.${d.id}`)}
                  onClick={() => { patch('dest', d.id); setResult(null); }}
                  className={`flex items-start gap-3 rounded-lg px-3 py-2 text-left transition ${
                    on ? 'bg-[var(--bg-pressed)]' : 'hover:bg-[var(--bg-hover)]'
                  }`}
                >
                  <span className={`mt-0.5 shrink-0 ${on ? 'text-[var(--text)]' : 'text-[var(--text-muted)]'}`}>{d.icon}</span>
                  <span className="min-w-0">
                    <span className={`block text-[13px] font-medium ${on ? 'text-[var(--text)]' : 'text-[var(--text-muted)]'}`}>
                      {t(`plugin.cut.exportCenter.dest.${d.id}`)}
                    </span>
                    {/* the video's and the selected one's line only: the list stays quiet */}
                    {on || d.id === 'video' ? (
                      <span className="mt-0.5 block text-[12px] leading-snug text-[var(--text-muted)]">
                        {(EXPORT_COPY.destHint[d.id] ?? '').replaceAll('{app}', DRAFT_APP_NAME[draftApp])}
                      </span>
                    ) : null}
                  </span>
                </button>
              </React.Fragment>
            );
          })}
          </div>
          <div className="shrink-0 border-t border-[var(--border)] px-6 py-4 text-[12px] leading-relaxed text-[var(--text-muted)]">
            {t('plugin.cut.exportCenter.engineDesktop')}
          </div>
        </nav>

        {/* right: settings and summary */}
        <div className="flex min-w-0 flex-1 flex-col">
          <div className={`${styles.heading} flex shrink-0 items-start gap-2 px-6 pb-2 pt-6`}>
            <div className="min-w-0 flex-1">
              <h3 className="text-[16px] font-semibold tracking-tight text-[var(--text)]">
                {dest === 'video' ? EXPORT_COPY.destinationTitle : t(`plugin.cut.exportCenter.dest.${dest}`)}
              </h3>
              <p className="mt-1 text-[13px] leading-relaxed text-[var(--text-muted)]">
                {dest === 'video' ? EXPORT_COPY.videoDesc : tApp(`plugin.cut.exportCenter.destDesc.${dest}`)}
              </p>
            </div>
            <button
              type="button"
              onClick={close}
              disabled={working === 'queueing'}
              aria-label={t('plugin.cut.exportDialog.close')}
              className="rounded-lg p-1 text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text)]"
            >
              <X size={16} />
            </button>
          </div>

          <div ref={contentRef} inert={!!working} className={`${styles.content} min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 pb-6 pt-4`}>
            <div className="flex flex-col gap-6">
              {/* the destination cards: one click sets the size, shape and frame rate */}
              {dest === 'video' && (
                <div className="flex flex-col gap-3" data-export-presets="">
                  <div className={styles.cards}>
                    {[...VIDEO_CARDS, { preset: 'custom', title: EXPORT_COPY.cardCustom }].map((card) => {
                      const on = cardPreset === card.preset;
                      const custom = card.preset === 'custom';
                      const settings = custom ? s.video : videoExportPreset(card.preset, projectFps);
                      const frame = resolveFrame(settings.frame);
                      const dims = exportFramedDims(stage, frame, s.video.fill, settings.shortEdge);
                      const sub = custom
                        ? (on ? `${selectedVideoPreset ? `${selectedVideoPreset.name} · ` : ''}${dimsText(dims)}` : EXPORT_COPY.cardCustomSub)
                        : dimsText(dims);
                      return (
                        <button
                          key={card.preset}
                          type="button"
                          aria-pressed={on}
                          data-export-preset={card.preset}
                          onClick={() => {
                            if (custom) {
                              if (cardPreset !== 'custom') patch('video', { preset: 'custom' });
                              showAdvanced();
                            } else {
                              patch('video', videoExportPreset(card.preset, projectFps));
                            }
                          }}
                          className={`${styles.preset} relative flex flex-col items-start justify-between rounded-xl border text-left transition ${
                            on ? 'border-[var(--accent)] bg-[var(--accent-soft)]' : 'border-[var(--border)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]'
                          }`}
                        >
                          {on && <Check size={15} strokeWidth={2.5} aria-hidden className="absolute right-2 top-2 text-[var(--accent)]" />}
                          {custom && !on ? (
                            <span className="grid h-[22px] place-items-center text-[var(--text-muted)]"><SlidersHorizontal size={18} /></span>
                          ) : (
                            <AspectGlyph frame={frame} stage={stage} fill={s.video.fill} size={22} />
                          )}
                          <span className="flex min-w-0 flex-col gap-0.5">
                            <span className="text-[14px] font-semibold text-[var(--text)]">{card.title}</span>
                            <span className="text-[12px] leading-snug tabular-nums text-[var(--text-muted)]">{sub}</span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  {selectedVideoPreset?.maxDurationSec != null && rangeMs / 1000 > selectedVideoPreset.maxDurationSec ? (
                    <p className="text-[12px] text-[var(--warn)]">{t('plugin.cut.exportCenter.tooLong').replace('{max}', formatFilmTime(selectedVideoPreset.maxDurationSec * 1000))}</p>
                  ) : null}
                  {videoFrameDiffers ? (
                    <div className="flex flex-wrap items-center gap-3">
                      <Segmented
                        value={s.video.fill}
                        options={[
                          { value: 'contain', label: t('plugin.cut.exportCenter.fillContain') },
                          { value: 'cover', label: t('plugin.cut.exportCenter.fillCover') },
                        ]}
                        onChange={(fill) => patch('video', { fill })}
                      />
                    </div>
                  ) : null}
                </div>
              )}
              {(canRange || timelineRange || range) && (
                <Field compact={scope === 'all'} label={t('plugin.cut.exportCenter.range')}>
                  <Segmented<ExportScope>
                    value={scope}
                    options={[
                      { value: 'all', label: props.savingEdits ? t('plugin.cut.exportCenter.rangeAll') : `${t('plugin.cut.exportCenter.rangeAll')} · ${formatFilmTime(totalMs)}` },
                      ...(timelineRange ? [{ value: 'timeline' as const, label: t('plugin.cut.exportCenter.rangeTimeline') }] : []),
                      { value: 'custom', label: t('plugin.cut.exportCenter.rangePart') },
                    ]}
                    onChange={(next) => { setScope(next); setResult(null); }}
                  />
                  {scope === 'timeline' && timelineRange ? (
                    <p className="text-[12px] text-[var(--text-muted)] tabular-nums">
                      {formatTimecode(timelineRange.startMs, { fps: projectFps })} – {formatTimecode(timelineRange.endMs, { fps: projectFps })}
                    </p>
                  ) : null}
                  {scope === 'custom' && canRange ? (
                    <RangePicker
                      projectId={props.projectId}
                      totalMs={totalMs}
                      fps={projectFps}
                      stage={stage}
                      boundaries={boundaries}
                      value={rangeParts}
                      onChange={(parts) => { setRangeParts(parts); setResult(null); }}
                      delivery={rangeDelivery}
                      onDelivery={setRangeDelivery}
                      error={rangeInvalid ? rangeError : null}
                    />
                  ) : null}
                </Field>
              )}
              {dest === 'video' && (
                <>
                  {!(videoCodec.startsWith('prores') || videoCodec === 'png') && (
                    <Field compact={!videoTarget} label={t('plugin.cut.exportCenter.quality')}>
                      <QualityPicker
                        value={videoTarget ?? s.video.quality}
                        targets={targetable}
                        onChange={(q) => patch('video', q === 'bitrate' || q === 'size' ? { target: q } : { quality: q, target: null })}
                        t={t}
                      />
                      {videoTarget && (
                        <div className="flex max-w-[400px] flex-col gap-2">
                          <TargetInput
                            value={targetText}
                            invalid={!!targetError}
                            hint={targetHintId}
                            unit={videoTarget === 'bitrate' ? 'Mb/s' : 'MB'}
                            label={t(videoTarget === 'bitrate' ? 'plugin.cut.exportCenter.qBitrate' : 'plugin.cut.exportCenter.qSize')}
                            onChange={changeTarget}
                          />
                          <Hint>
                            <span id={targetHintId} aria-live="polite" className={targetError ? 'text-[var(--warn)]' : undefined}>
                              {targetError ?? (videoTarget === 'bitrate'
                                ? t('plugin.cut.exportCenter.targetBitrateHint')
                                : t('plugin.cut.exportCenter.targetSizeHint').replace('{rate}', formatMbps(Math.min(...requests.map((r) => (r.kind === 'video' ? r.bitrate ?? 0 : Infinity))))))}
                            </span>
                          </Hint>
                        </div>
                      )}
                    </Field>
                  )}
                  {cameraTrack != null && (
                    <Field compact label={t('plugin.cut.exportCenter.cameraFinish')}>
                      <Segmented<'off' | 'clean' | 'bright'>
                        value={finish}
                        options={[
                          { value: 'off', label: t('plugin.cut.exportCenter.cameraOriginal') },
                          { value: 'clean', label: t('plugin.cut.exportCenter.cameraClean') },
                          { value: 'bright', label: t('plugin.cut.exportCenter.cameraBright') },
                        ]}
                        onChange={(mode) => { setFinish(mode); setResult(null); }}
                      />
                      <Hint>
                        {t(finish === 'off' ? 'plugin.cut.exportCenter.cameraOriginalHint'
                          : finish === 'clean' ? 'plugin.cut.exportCenter.cameraCleanHint' : 'plugin.cut.exportCenter.cameraBrightHint')}
                      </Hint>
                    </Field>
                  )}
                  {/* what comes out, said plainly: the settings behind Advanced, read without opening it */}
                  <Field compact label={EXPORT_COPY.summaryTitle}>
                    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-2 rounded-xl border border-[var(--border)] px-4 py-3 text-[13px]" data-export-summary="">
                      <dt className="text-[var(--text-muted)]">{EXPORT_COPY.summaryPicture}</dt>
                      <dd className="tabular-nums text-[var(--text)]">{pictureSummary}</dd>
                      <dt className="text-[var(--text-muted)]">{EXPORT_COPY.summarySound}</dt>
                      <dd className="text-[var(--text)]" data-export-loudness="">{soundSummary}</dd>
                      {subtitlesSummary ? (
                        <>
                          <dt className="text-[var(--text-muted)]">{EXPORT_COPY.summarySubtitles}</dt>
                          <dd className="text-[var(--text)]">{subtitlesSummary}</dd>
                        </>
                      ) : null}
                      {/* the ticked covers come out beside the video: said, since their choice is under Advanced */}
                      {props.covers && scope !== 'timeline' && coversTicked.length ? (
                        <>
                          <dt className="text-[var(--text-muted)]">{t('plugin.cut.covers.exportField')}</dt>
                          <dd className="text-[var(--text)]">{EXPORT_COPY.summaryCovers.replace('{n}', String(coversTicked.length)).replace('{s}', coversTicked.length === 1 ? '' : 's')}</dd>
                        </>
                      ) : null}
                    </dl>
                  </Field>
                </>
              )}

              {dest === 'alpha' && (
                <>
                  <Field label={t('plugin.cut.exportCenter.alphaSource')}>
                    <div className="flex max-h-[200px] flex-col gap-1.5 overflow-y-auto overscroll-contain pr-1">
                      {[{ clipId: WHOLE_FILM, label: t('plugin.cut.exportCenter.alphaWhole'), startMs: 0, durMs: totalMs }, ...blocks].map((b) => {
                        const on = (alphaBlock ? alphaBlock.clipId : WHOLE_FILM) === b.clipId;
                        return (
                          <button
                            key={b.clipId}
                            type="button"
                            aria-pressed={on}
                            onClick={() => patch('alpha', { source: b.clipId })}
                            className={`flex items-center gap-2.5 rounded-lg border px-3 py-2 text-left transition ${
                              on ? 'border-[var(--text)] bg-[var(--bg-hover)]' : 'border-[var(--border)] hover:border-[var(--text-faint)]'
                            }`}
                          >
                            <span className={`h-3.5 w-3.5 shrink-0 rounded-full border ${on ? 'border-[4px] border-[var(--text)]' : 'border-[var(--text-faint)]'}`} />
                            <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-[var(--text)]">{b.label}</span>
                            <span className="shrink-0 text-[12px] tabular-nums text-[var(--text-muted)]">
                              {b.clipId === WHOLE_FILM ? t('plugin.cut.exportCenter.alphaWholeHint') : `${formatFilmTime(b.startMs)} · ${formatFilmTime(b.durMs)}`}
                            </span>
                          </button>
                        );
                      })}
                      {blocks.length === 0 && <Hint>{t('plugin.cut.exportCenter.alphaNoBlocks')}</Hint>}
                    </div>
                  </Field>
                  <Field label={t('plugin.cut.exportCenter.format')}>
                    <div className="grid grid-cols-2 gap-2">
                      {EXPORT_ALPHA_CODECS.map((c) => {
                        const unavailable = !codecAvailable(c, can);
                        return (
                          <OptionCard
                            key={c}
                            on={alphaCodec === c}
                            disabled={unavailable}
                            title={codecName(c)}
                            desc={unavailable ? t('plugin.cut.exportCenter.notOnThisComputer') : t(`plugin.cut.exportCenter.alphaCodecHint.${c}`)}
                            onClick={() => patch('alpha', { codec: c })}
                          />
                        );
                      })}
                    </div>
                  </Field>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    {alphaBlock ? (
                      <Field label={t('plugin.cut.exportCenter.alphaScale')}>
                        <Chips value={s.alpha.scale} options={ALPHA_SCALES.map((k) => ({ value: k, label: `${k}×` }))} onChange={(scale) => patch('alpha', { scale })} />
                      </Field>
                    ) : (
                      <Field label={t('plugin.cut.exportCenter.resolution')}>
                        <Chips
                          value={s.alpha.shortEdge}
                          options={SHORT_EDGES.map((p) => ({ value: p, label: p === 2160 ? '4K' : `${p}p` }))}
                          onChange={(shortEdge) => patch('alpha', { shortEdge })}
                        />
                      </Field>
                    )}
                    <Field label={t('plugin.cut.exportCenter.fps')}>
                      <FpsSelect
                        label={t('plugin.cut.exportCenter.fps')}
                        value={s.alpha.fps}
                        rates={FPS_CHOICES}
                        own={{ fps: projectFps, note: t('plugin.cut.exportCenter.fpsProject') }}
                        onPick={(fps) => patch('alpha', { fps })}
                      />
                    </Field>
                  </div>
                  {alphaCodec !== 'png' && (
                    <Toggle checked={s.alpha.audio} onChange={(audio) => patch('alpha', { audio })} label={t('plugin.cut.exportCenter.includeAudio')} />
                  )}
                  <Callout>{t('plugin.cut.exportCenter.alphaHint')}</Callout>
                </>
              )}

              {dest === 'nle' && (
                <>
                  <Field label={t('plugin.cut.exportCenter.nleFor')}>
                    <Segmented
                      value={nleApp}
                      options={[
                        { value: 'draft', label: DRAFT_APP_NAME[draftApp] },
                        { value: 'premiere', label: NLE_APPS.premiere.name },
                        { value: 'resolve', label: NLE_APPS.resolve.name },
                        { value: 'finalcut', label: NLE_APPS.finalcut.name },
                      ]}
                      onChange={(app) => patch('nle', { app })}
                    />
                  </Field>
                  <Field label={t('plugin.cut.exportCenter.nleMedia')}>
                    <Segmented value={s.nle.media} options={[
                      { value: 'link', label: t('plugin.cut.exportCenter.nleMediaLink') },
                      { value: 'copy', label: t('plugin.cut.exportCenter.nleMediaCopy') },
                    ]} onChange={(media) => patch('nle', { media })} />
                    <Hint>{t(s.nle.media === 'link' ? 'plugin.cut.exportCenter.nleMediaLinkHint' : 'plugin.cut.exportCenter.nleMediaCopyHint')}</Hint>
                  </Field>
                  {nleAlphaKind && (
                    <Field label={t('plugin.cut.exportCenter.nleAlpha')}>
                      <div className="grid grid-cols-2 gap-2">
                        {NLE_ALPHA[nleAlphaKind].map((c) => {
                          const unavailable = c.startsWith('prores') && !codecAvailable('prores4444', can);
                          return (
                            <OptionCard
                              key={c}
                              on={nleAlpha === c}
                              disabled={unavailable}
                              title={c === 'auto' ? t('plugin.cut.exportCenter.nleAlphaAuto') : NLE_ALPHA_NAME[c]}
                              desc={unavailable ? t('plugin.cut.exportCenter.notOnThisComputer') : t(`plugin.cut.exportCenter.nleAlphaHint.${c}`)}
                              onClick={() => patch('nle', nleAlphaKind === 'draft' ? { alphaDraft: c } : { alphaXml: c })}
                            />
                          );
                        })}
                      </div>
                    </Field>
                  )}
                  <Field label={t('plugin.cut.exportCenter.fps')}>
                    <FpsSelect
                      label={t('plugin.cut.exportCenter.fps')}
                      value={s.nle.fps === 'source' ? (nleSourceFps ?? 30) : s.nle.fps}
                      rates={NLE_FPS}
                      own={nleSourceFps ? { fps: nleSourceFps, note: t('plugin.cut.exportCenter.fpsSource') } : null}
                      onPick={(fps) => patch('nle', { fps: fps === nleSourceFps ? 'source' : fps })}
                    />
                  </Field>
                  <Field label={t('plugin.cut.exportCenter.nleAudio')}>
                    <Segmented
                      value={s.nle.audio}
                      options={[
                        { value: 'clips', label: t('plugin.cut.exportCenter.nleAudioClips') },
                        { value: 'stems', label: t('plugin.cut.exportCenter.nleAudioStems') },
                      ]}
                      onChange={(audio) => patch('nle', { audio })}
                    />
                  </Field>
                  <Hint>{tApp(nleApp === 'draft'
                    ? draftHere ? 'plugin.cut.exportCenter.nleHintDraft' : 'plugin.cut.exportCenter.nleHintDraftNone'
                    : NLE_APPS[nleApp].hint)}</Hint>
                </>
              )}

              {dest === 'gif' && (
                <>
                  <FrameField
                    value={s.gif.frame}
                    fill={s.gif.fill}
                    current={props.frame}
                    stage={stage}
                    onChange={(frame) => patch('gif', { frame })}
                    onFill={(fill) => patch('gif', { fill })}
                    t={t}
                  />
                  <Field label={t('plugin.cut.exportCenter.gifWidth')}>
                    <Chips value={s.gif.width} options={GIF_WIDTHS.map((w) => ({ value: w, label: `${w}px` }))} onChange={(width) => patch('gif', { width })} />
                  </Field>
                  <Field label={t('plugin.cut.exportCenter.fps')}>
                    <Chips value={s.gif.fps} options={GIF_FPS.map((f) => ({ value: f, label: `${f}` }))} onChange={(fps) => patch('gif', { fps })} />
                  </Field>
                  {captions > 0 && (
                    captionTracks ? <Hint>{t('plugin.cut.exportCenter.captionTracksDrawn')}</Hint> : <Toggle checked={s.gif.burn} onChange={(burn) => patch('gif', { burn })} label={t('plugin.cut.exportCenter.burnIn')} />
                  )}
                  <Hint>{t('plugin.cut.exportCenter.gifHint')}</Hint>
                </>
              )}

              {dest === 'audio' && (
                <>
                  <Field label={t('plugin.cut.exportCenter.format')}>
                    <div className="grid grid-cols-3 gap-2">
                      {(['wav', 'm4a', 'mp3'] as const).map((f) => {
                        const unavailable = f === 'mp3' && can != null && !can.mp3;
                        return (
                          <OptionCard
                            key={f}
                            on={audioFormat === f}
                            disabled={unavailable}
                            title={f.toUpperCase()}
                            desc={unavailable ? t('plugin.cut.exportCenter.notOnThisComputer') : t(`plugin.cut.exportCenter.audioHint.${f}`)}
                            onClick={() => patch('audio', { format: f })}
                          />
                        );
                      })}
                    </div>
                  </Field>
                  <Field label={t('plugin.cut.exportCenter.contents')}>
                    <div className="flex flex-col gap-2">
                      <Toggle checked={s.audio.mix || !s.audio.stems} onChange={(mix) => patch('audio', { mix })} label={t('plugin.cut.exportCenter.audioMix')} disabled={!s.audio.stems} />
                      <Toggle checked={s.audio.stems} onChange={(stems) => patch('audio', { stems })} label={t('plugin.cut.exportCenter.audioStems')} />
                      {s.audio.stems && film && (
                        <p className="pl-[38px] text-[12px] text-[var(--text-muted)]">
                          {STEM_KINDS.filter((k) => soundKinds.has(k)).map((k) => t(`plugin.cut.exportCenter.stem.${k}`)).join(' · ') || t('plugin.cut.exportCenter.noAudio')}
                        </p>
                      )}
                    </div>
                  </Field>
                  {(s.audio.mix || !s.audio.stems) && (
                    <Field label={t('plugin.cut.exportCenter.loudness')}>
                      <Segmented
                        value={audioLoudness == null ? 'mixed' : String(audioLoudness)}
                        options={[
                          ...LOUDNESS_TARGETS.map((n) => ({ value: String(n), label: LOUDNESS_NAMES[n] })),
                          { value: 'mixed', label: t('plugin.cut.exportCenter.loudnessAsMixed') },
                        ]}
                        onChange={(v) => patch('audio', { loudness: v === 'mixed' ? null : Number(v), loudnessChosen: true })}
                      />
                      <Hint>{EXPORT_COPY.loudnessHint}</Hint>
                    </Field>
                  )}
                  <Hint>{t('plugin.cut.exportCenter.stemsHint')}</Hint>
                </>
              )}

              {dest === 'subtitles' && (
                <>
                  <Field label={t('plugin.cut.exportCenter.format')}>
                    <div className="grid grid-cols-3 gap-2">
                      {(['srt', 'vtt', 'txt'] as const).map((f) => (
                        <OptionCard
                          key={f}
                          on={s.subtitles.format === f}
                          title={f === 'txt' ? t('plugin.cut.exportCenter.transcript') : f.toUpperCase()}
                          desc={t(`plugin.cut.exportCenter.subsHint.${f}`)}
                          onClick={() => patch('subtitles', { format: f })}
                        />
                      ))}
                    </div>
                  </Field>
                  <Hint>{t('plugin.cut.exportCenter.captionCount').replace('{n}', String(captions))}</Hint>
                </>
              )}

              {dest === 'project' && (
                <>
                  <Field label={t('plugin.cut.exportCenter.format')}>
                    <div className="grid grid-cols-2 gap-2">
                      {(['zip', 'folder'] as const).map((as) => (
                        <OptionCard
                          key={as}
                          on={s.project.as === as}
                          title={t(as === 'zip' ? 'plugin.cut.exportCenter.projectZip' : 'plugin.cut.exportCenter.projectFolder')}
                          desc={t(as === 'zip' ? 'plugin.cut.exportCenter.projectZipHint' : 'plugin.cut.exportCenter.projectFolderHint')}
                          onClick={() => patch('project', { as })}
                        />
                      ))}
                    </div>
                  </Field>
                  <Field label={t('plugin.cut.exportCenter.contents')}>
                    <div className="flex flex-col gap-2.5">
                      <PartToggle
                        checked
                        locked
                        onChange={() => {}}
                        label={t('plugin.cut.exportCenter.projectPart.work')}
                        hint={t('plugin.cut.exportCenter.projectPartHint.work')}
                        size={projectSizes ? formatBytes(projectSizes.work) : ''}
                      />
                      {PROJECT_PARTS.map((part) => {
                        const none = projectSizes != null && projectSizes[part] == null;
                        return (
                          <PartToggle
                            key={part}
                            checked={s.project[part] && !none}
                            disabled={none}
                            onChange={(on) => patch('project', { [part]: on })}
                            label={t(`plugin.cut.exportCenter.projectPart.${part}`)}
                            hint={none ? t('plugin.cut.exportCenter.projectPartNone') : t(`plugin.cut.exportCenter.projectPartHint.${part}`)}
                            size={!none && projectSizes ? formatBytes(projectSizes[part] ?? 0) : ''}
                          />
                        );
                      })}
                    </div>
                  </Field>
                  <Hint>{t('plugin.cut.exportCenter.projectHint')}</Hint>
                </>
              )}

              {/* One set of frames, delivered as picture files, a zip, PDF or PPTX. */}
              {dest === 'images' && (
                <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_272px]">
                  <MomentPicker
                    projectId={props.projectId}
                    totalMs={totalMs}
                    fps={projectFps}
                    stage={stage}
                    frame={resolveFrame(s.images.frame)}
                    fill={s.images.fill}
                    scenes={film?.scenes ?? []}
                    markersMs={props.markersMs ?? []}
                    playheadMs={props.playheadMs}
                    value={moments}
                    onChange={pickMoments}
                    max={imageDocument ? MOMENTS_MAX.slides : MOMENTS_MAX.frames}
                    note={captions > 0 && s.images.burn && !captionTracks ? t('plugin.cut.exportCenter.moments.noSubtitles') : undefined}
                  />
                  <div className="flex min-w-0 flex-col gap-5">
                    <Field label={t('plugin.cut.exportCenter.imageOutput')}>
                      <div className="grid grid-cols-2 gap-2">
                        {IMAGE_OUTPUTS.map((output) => (
                          <OptionCard
                            key={output}
                            on={s.images.as === output}
                            title={output === 'files' ? t('plugin.cut.exportCenter.imageFiles') : output.toUpperCase()}
                            desc={t(output === 'files' ? 'plugin.cut.exportCenter.imageFilesHint' : output === 'zip' ? 'plugin.cut.exportCenter.imageZipHint' : `plugin.cut.exportCenter.slidesHint.${output}`)}
                            onClick={() => patch('images', { as: output })}
                          />
                        ))}
                      </div>
                    </Field>
                    {!imageDocument && (
                      <Field label={t('plugin.cut.exportCenter.imageFormat')}>
                        <Segmented
                          value={s.images.format}
                          options={[{ value: 'png', label: 'PNG' }, { value: 'jpg', label: 'JPG' }]}
                          onChange={(format) => patch('images', { format })}
                        />
                      </Field>
                    )}
                    <FrameField
                      value={s.images.frame}
                      fill={s.images.fill}
                      current={props.frame}
                      stage={stage}
                      onChange={(frame) => patch('images', { frame })}
                      onFill={(fill) => patch('images', { fill })}
                      t={t}
                    />
                    <Field label={t('plugin.cut.exportCenter.resolution')}>
                      <Chips
                        value={s.images.shortEdge}
                        options={STILL_EDGES.map((p) => ({ value: p, label: p === 2160 ? '4K' : `${p}p` }))}
                        onChange={(shortEdge) => patch('images', { shortEdge })}
                      />
                    </Field>
                    {captions > 0 && (
                      captionTracks ? <Hint>{t('plugin.cut.exportCenter.captionTracksDrawn')}</Hint> : <Toggle checked={s.images.burn} onChange={(burn) => patch('images', { burn })} label={t('plugin.cut.exportCenter.burnIn')} />
                    )}
                  </div>
                </div>
              )}

              {/* Advanced: everything a creator rarely needs, closed until asked for (or the video was set up by hand) */}
              {advancedHint ? (
                <div className="flex flex-col border-t border-[var(--border)] pt-4" data-export-advanced="">
                  <button
                    type="button"
                    ref={advancedRef}
                    aria-expanded={advanced}
                    onClick={() => advanced ? setAdvanced(false) : showAdvanced()}
                    className="-mx-2 flex items-center gap-2 rounded-lg px-2 py-2 text-left transition hover:bg-[var(--bg-hover)]"
                  >
                    <ChevronRight size={14} aria-hidden className={`shrink-0 text-[var(--text-muted)] transition-transform ${advanced ? 'rotate-90' : ''}`} />
                    <span className="text-[13px] font-medium text-[var(--text)]">{EXPORT_COPY.advanced}</span>
                    {!advanced ? <span className="min-w-0 truncate text-[12px] text-[var(--text-muted)]">{advancedHint}</span> : null}
                  </button>
                  {advanced ? (
                    <div className="flex flex-col gap-6 pt-4">
                      {dest === 'video' && (
                        <>
                          <Field label={EXPORT_COPY.allPresets}>
                            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                              <div className="inline-flex w-fit min-w-[160px] max-w-full">
                                <MenuSelect
                                  className="max-w-[280px]"
                                  menuWidth="content"
                                  label={t('plugin.cut.exportCenter.videoPreset')}
                                  value={s.video.preset}
                                  size="md"
                                  groups={[
                                    { choices: [{ value: 'default', label: EXPORT_COPY.cardOriginal }] },
                                    { label: t('plugin.cut.exportCenter.platformPresets'), choices: presets.map((p) => ({ value: p.id, label: `${p.name} · ${p.frame}` })) },
                                    ...(s.video.preset === 'custom' ? [{ choices: [{ value: 'custom', label: t('plugin.cut.exportCenter.presetCustom') }] }] : []),
                                  ]}
                                  onPick={(id) => { if (id !== 'custom') patch('video', videoExportPreset(id, projectFps)); }}
                                />
                              </div>
                              <span className="text-[12px] leading-relaxed text-[var(--text-muted)]">
                                {s.video.preset === 'custom' ? t('plugin.cut.exportCenter.presetCustomHint') : EXPORT_COPY.allPresetsHint}
                              </span>
                            </div>
                          </Field>
                          <Field label={EXPORT_COPY.videoFormat}>
                            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                              {VIDEO_CODECS.map((c) => {
                                const unavailable = !codecAvailable(c, can);
                                return (
                                  <OptionCard
                                    key={c}
                                    on={videoCodec === c}
                                    disabled={unavailable}
                                    title={codecName(c)}
                                    desc={unavailable ? t('plugin.cut.exportCenter.notOnThisComputer') : t(`plugin.cut.exportCenter.codecHint.${c}`)}
                                    onClick={() => patch('video', { codec: c })}
                                  />
                                );
                              })}
                            </div>
                          </Field>
                          <FrameField
                            label={EXPORT_COPY.shape}
                            value={s.video.frame}
                            fill={s.video.fill}
                            current={props.frame}
                            stage={stage}
                            onChange={(frame) => patch('video', { frame })}
                            onFill={(fill) => patch('video', { fill })}
                            showFill={false}
                            t={t}
                          />
                          <div className="flex flex-wrap items-start gap-x-8 gap-y-6">
                            <Field label={t('plugin.cut.exportCenter.resolution')}>
                              <Chips
                                value={s.video.shortEdge}
                                options={SHORT_EDGES.map((p) => {
                                  const d = exportFramedDims(stage, videoFrame, s.video.fill, p);
                                  return { value: p, label: p === 2160 ? '4K' : `${p}p`, sub: `${d.w}×${d.h}` };
                                })}
                                onChange={(shortEdge) => patch('video', { shortEdge })}
                              />
                            </Field>
                            <Field label={t('plugin.cut.exportCenter.fps')}>
                              <FpsSelect
                                label={t('plugin.cut.exportCenter.fps')}
                                value={fpsFor(s.video.fps)}
                                rates={FPS_CHOICES}
                                own={{ fps: projectFps, note: t('plugin.cut.exportCenter.fpsProject') }}
                                onPick={(fps) => patch('video', { fps: fps === projectFps ? 'source' : fps })}
                              />
                            </Field>
                          </div>
                          {videoCodec !== 'png' && (
                            <Field label={t('plugin.cut.exportCenter.audio')}>
                              <Toggle checked={s.video.audio} onChange={(audio) => patch('video', { audio })} label={t('plugin.cut.exportCenter.includeAudio')} />
                              {s.video.audio && (
                                <>
                                  <Segmented
                                    value={videoLoudness == null ? 'mixed' : String(videoLoudness)}
                                    options={[
                                      ...LOUDNESS_TARGETS.map((n) => ({ value: String(n), label: LOUDNESS_NAMES[n] })),
                                      { value: 'mixed', label: t('plugin.cut.exportCenter.loudnessAsMixed') },
                                    ]}
                                    onChange={(v) => patch('video', { loudness: v === 'mixed' ? null : Number(v), loudnessChosen: true })}
                                  />
                                  <Hint>{EXPORT_COPY.loudnessHint}</Hint>
                                </>
                              )}
                            </Field>
                          )}
                          {videoCodec !== 'png' && captions > 0 && (
                            <Field label={t('plugin.cut.exportCenter.subtitles')}>
                              {captionTracks ? <Hint>{t('plugin.cut.exportCenter.captionTracksDrawn')}</Hint> : <Toggle checked={s.video.burn} onChange={(burn) => patch('video', { burn })} label={t('plugin.cut.exportCenter.burnIn')} />}
                              <Segmented
                                value={s.video.sidecar}
                                options={[
                                  { value: 'none', label: t('plugin.cut.exportCenter.noSidecar') },
                                  { value: 'srt', label: '+ SRT' },
                                  { value: 'vtt', label: '+ VTT' },
                                ]}
                                onChange={(sidecar) => patch('video', { sidecar })}
                              />
                            </Field>
                          )}
                          {props.covers && scope !== 'timeline' ? (
                            <Field label={t('plugin.cut.covers.exportField')}>
                              {props.covers.list.length ? (
                                <div className="flex flex-wrap items-end gap-3" data-export-covers="">
                                  {props.covers.list.map((c) => {
                                    const on = coversTicked.includes(c.folder);
                                    const shape = shapeOf(c.stage);
                                    return (
                                      <button key={c.folder} type="button" role="checkbox" aria-checked={on} data-export-cover={c.folder}
                                        onClick={() => setCoverPick(on ? coversTicked.filter((f) => f !== c.folder) : [...coversTicked, c.folder])}
                                        className="flex flex-col items-center gap-1">
                                        <img src={coverThumb(props.covers!.projectId, c, 200)} alt="" draggable={false}
                                          className={`max-h-[84px] max-w-[120px] rounded-[6px] transition ${on ? 'ring-2 ring-[var(--accent)]' : 'opacity-45 ring-1 ring-[var(--border)]'}`} />
                                        <span className="text-[12px] text-[var(--text-muted)]">{on ? '✓ ' : ''}{shape.ratio}{c.folder === props.covers!.main ? ` · ${t('plugin.cut.covers.mainBadge')}` : ''}</span>
                                      </button>
                                    );
                                  })}
                                </div>
                              ) : <Hint>{t('plugin.cut.covers.exportNone')}</Hint>}
                              <button type="button" onClick={() => { onClose(); props.covers!.edit(); }} className="self-start text-[13px] text-[var(--accent)] hover:underline">
                                {props.covers.list.length ? t('plugin.cut.covers.exportEdit') : t('plugin.cut.covers.exportMake')} ›
                              </button>
                              <Hint>{t('plugin.cut.covers.exportHint')}</Hint>
                              {props.covers.list.length ? (
                                <label className={`flex items-start gap-2 text-[13px] ${videoCodec === 'h264' || videoCodec === 'hevc' ? 'text-[var(--text)]' : 'text-[var(--text-faint)]'}`}>
                                  <input type="checkbox" data-export-cover-first="" className="mt-0.5" checked={coverFirst} disabled={!(videoCodec === 'h264' || videoCodec === 'hevc')}
                                    onChange={(e) => setCoverFirst(e.target.checked)} />
                                  <span>{t('plugin.cut.covers.exportFirst')}<span className="mt-0.5 block text-[12px] text-[var(--text-muted)]">
                                    {videoCodec === 'h264' || videoCodec === 'hevc' ? t('plugin.cut.covers.exportFirstNote').replace('{ratio}', firstCoverRatio) : t('plugin.cut.covers.exportFirstCodec')}
                                  </span></span>
                                </label>
                              ) : null}
                            </Field>
                          ) : null}
                        </>
                      )}
                      {rendersHere && (
                        <Field label={EXPORT_COPY.renderSpeed}>
                          <Segmented<number | 'auto'> value={s.workers} options={[
                            { value: 'auto', label: renderAuto == null ? t('plugin.cut.exportCenter.workersAuto') : t('plugin.cut.exportCenter.workersAutoCount').replace('{n}', String(renderAuto)) },
                            ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ value: n, label: String(n) })),
                          ]} onChange={(workers) => setS((current) => ({ ...current, workers }))} />
                          <Hint>{EXPORT_COPY.renderSpeedHint}</Hint>
                        </Field>
                      )}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>

          {/* bottom: where it goes (a button like the dialog's other pickers: a click picks another folder), what it is
              called, what comes out, and the primary button */}
          <div className={`${styles.footer} flex shrink-0 flex-wrap items-center gap-x-6 gap-y-3 border-t border-[var(--border)] px-6 py-4`}>
            {result && <p role="alert" className="w-full text-[13px] leading-snug text-[var(--err)]">{result.text}</p>}
            <div inert={!!working} className="flex min-w-[280px] max-w-[560px] flex-1 items-center gap-2">
              {toDrafts ? (
                <span className="flex h-10 min-w-0 items-center gap-2 rounded-lg border border-[var(--border)] px-3 text-[13px] text-[var(--text-muted)]">
                  <Clapperboard size={15} className="shrink-0" />
                  <span className="truncate">{tApp('plugin.cut.exportCenter.nleDraftTitle')}</span>
                </span>
              ) : folderDraft != null ? (
                <input
                  autoFocus
                  value={folderDraft}
                  spellCheck={false}
                  aria-label={t('plugin.cut.exportCenter.saveTo')}
                  onChange={(e) => setFolderDraft(e.target.value)}
                  onFocus={(e) => e.currentTarget.select()}
                  onBlur={commitFolder}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') { e.preventDefault(); commitFolder(); }
                    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setFolderDraft(null); }
                  }}
                  className="h-10 min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--bg-panel)] px-3 font-mono text-[12px] text-[var(--text)] outline-none focus:border-[var(--text-faint)]"
                />
              ) : (
                <button
                  type="button"
                  onClick={() => void changeFolder()}
                  disabled={picking}
                  title={folder}
                  aria-label={`${t('plugin.cut.exportCenter.saveTo')}: ${folder || folderLabel}. ${t('plugin.cut.exportCenter.change')}`}
                  className="flex h-10 min-w-0 max-w-[45%] shrink-0 items-center gap-2 rounded-lg border border-[var(--border)] pl-3 pr-2.5 text-[13px] text-[var(--text)] outline-none transition hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] focus-visible:border-[var(--accent)] disabled:opacity-60"
                >
                  {picking ? <Loader2 size={15} className="shrink-0 animate-spin text-[var(--text-muted)]" /> : <FolderOpen size={15} className="shrink-0 text-[var(--text-muted)]" />}
                  <span className="min-w-0 truncate">{folderLabel}</span>
                  <ChevronDown size={12} aria-hidden className="shrink-0 text-[var(--text-faint)]" />
                </button>
              )}
              {/* what the files are called: the project's own name unless typed over (a draft is named by its app) */}
              {!toDrafts && folderDraft == null && (
                <input
                  value={exportName}
                  spellCheck={false}
                  placeholder={props.title}
                  aria-label={t('plugin.cut.exportCenter.fileName')}
                  title={t('plugin.cut.exportCenter.fileName')}
                  onChange={(e) => { setExportName(e.target.value); setNameTyped(true); }}
                  onFocus={(e) => e.currentTarget.select()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing && !disabled) { e.preventDefault(); void queue(requests); }
                  }}
                  className="h-10 min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--bg-panel)] px-3 text-[13px] text-[var(--text)] outline-none transition focus:border-[var(--text-faint)]"
                />
              )}
            </div>
            <div className="ml-auto flex min-w-0 items-center gap-4">
              <div className="min-w-0 text-right text-[12px] leading-snug">
                {props.savingEdits && dest !== 'project' ? (
                  <span role="status" className="text-[var(--text-muted)]">{t('plugin.cut.exportCenter.updatingDuration')}</span>
                ) : emptyReason ? (
                  <span data-export-reason="" className="text-[var(--text-muted)]">{emptyReason}</span>
                ) : missingReason ? (
                  <span className="text-[var(--warn)]">{missingReason}</span>
                ) : (
                  <>
                    {/* a project is not a length of film: its size only */}
                    {/* pictures are counted, not timed */}
                    {dest === 'images' ? (
                      <span className="block text-[var(--text)] tabular-nums">{momentsSummary(s.images.as, moments.length, t)}</span>
                    ) : dest !== 'project' ? (
                      <span className="block text-[var(--text)] tabular-nums">
                        {`${fileCount === 1 ? '1 file' : `${fileCount} files`} · ${formatFilmTime(outMs)}`}
                      </span>
                    ) : null}
                    {sizeCap ? <span className="block text-[12px] text-[var(--text-muted)] tabular-nums">{sizeCap}</span>
                      : estText ? <span className="block text-[12px] text-[var(--text-muted)] tabular-nums" data-export-estimate="">{estText}</span> : null}
                  </>
                )}
              </div>
              {working === 'finishingEdits' ? (
                <button type="button" onClick={close} className="h-10 shrink-0 rounded-lg px-3 text-[13px] text-[var(--text)] hover:bg-[var(--bg-hover)]">
                  {t('plugin.cut.exportTray.cancel')}
                </button>
              ) : null}
              {proof && to > from && !working && (
                <button type="button" data-export-proof="" disabled={disabled}
                  title={`Save a sample from ${from.toFixed(1)}s to ${to.toFixed(1)}s in the Previews folder. Open it in the export tray.`}
                  className="h-10 shrink-0 rounded-lg border border-[var(--border)] px-3 text-[13px] font-medium text-[var(--text)] hover:bg-[var(--bg-hover)] disabled:opacity-40"
                  onClick={() => void queue([{ ...proof, range: [from, to], label: 'Preview', sidecar: undefined, cover: from === low ? proof.cover : undefined }], true)}>
                  Preview {Number((to - from).toFixed(1))}s
                </button>
              )}
              <button
                type="button"
                onClick={() => void queue(requests)}
                aria-busy={!!working} aria-live="polite"
                disabled={disabled}
                /* the one primary on the sheet: the accent, filled */
                className="flex h-10 min-w-[120px] shrink-0 items-center justify-center gap-2 rounded-lg bg-[var(--accent)] px-6 text-[14px] font-semibold text-[var(--on-accent)] transition hover:bg-[var(--primary-hover)] disabled:cursor-not-allowed disabled:opacity-40"
              >
                {working ? <Loader2 size={14} className="animate-spin motion-reduce:animate-none" /> : null}
                {primaryLabel}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/* ── small parts ────────────────────────────────────────────────────────── */

/** What the picked moments come out as: one picture, pictures in a zip, or pages. */
function momentsSummary(output: ImageOutput, n: number, t: (k: string) => string): string {
  if (output === 'pdf' || output === 'pptx') return `${output.toUpperCase()} · ${t(n === 1 ? 'plugin.cut.exportCenter.summarySlide' : 'plugin.cut.exportCenter.summarySlides').replace('{n}', String(n))}`;
  if (output === 'zip') return t(n === 1 ? 'plugin.cut.exportCenter.summaryImageZip' : 'plugin.cut.exportCenter.summaryImagesZip').replace('{n}', String(n));
  return t(n === 1 ? 'plugin.cut.exportCenter.summaryImage' : 'plugin.cut.exportCenter.summaryImages').replace('{n}', String(n));
}

/** A folder's own name, the last part of its path (the whole path is the button's tooltip). */
function folderName(path: string): string {
  return path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;
}

function Field({ label, children, compact }: { label: string; children: React.ReactNode; compact?: boolean }) {
  return (
    <div className="flex flex-col gap-2" data-export-compact={compact || undefined}>
      <span className="text-[13px] font-medium text-[var(--text)]">{label}</span>
      {children}
    </div>
  );
}

function Hint({ children }: { children: React.ReactNode }) {
  return <p className="text-[12px] leading-relaxed text-[var(--text-muted)]">{children}</p>;
}

function Callout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-2 rounded-xl border border-[var(--border)] bg-[var(--bg-field)] px-3 py-2.5 text-[12px] leading-relaxed text-[var(--text-muted)]">
      <AlertTriangle size={14} className="mt-0.5 shrink-0 text-[var(--warn)]" />
      <span>{children}</span>
    </div>
  );
}

function OptionCard({ on, disabled, title, desc, onClick }: {
  on: boolean; disabled?: boolean; title: string; desc: string; onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      disabled={disabled}
      onClick={onClick}
      className={`flex flex-col items-start gap-1 rounded-lg border px-3 py-2 text-left transition disabled:cursor-not-allowed disabled:opacity-45 ${
        on ? 'border-[var(--border-strong)] bg-[var(--bg-pressed)]' : 'border-[var(--border)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]'
      }`}
    >
      <span className="text-[13px] font-medium text-[var(--text)]">{title}</span>
      <span className="text-[12px] leading-snug text-[var(--text-muted)]">{desc}</span>
    </button>
  );
}

/**
 * A frame rate, from an editor's list: the film's own (or its footage's) is in it whatever it is, said beside its
 * number ("30 fps · project").
 */
function FpsSelect({ label, value, rates, own, onPick }: {
  label: string;
  value: number;
  rates: readonly number[];
  own: { fps: number; note: string } | null;
  onPick: (fps: number) => void;
}) {
  const all = [...new Set([...rates, ...(own ? [own.fps] : [])])].sort((a, b) => a - b);
  const name = (f: number) => `${f} fps${own && f === own.fps ? ` · ${own.note}` : ''}`;
  return (
    <div className="inline-flex w-fit min-w-[132px] max-w-full">
      <MenuSelect
        size="md"
        className="max-w-[180px]"
        label={label}
        value={String(value)}
        groups={[{ choices: all.map((f) => ({ value: String(f), label: name(f) })) }]}
        onPick={(v) => onPick(Number(v))}
      />
    </div>
  );
}

function Chips<V extends string | number>({ value, options, onChange }: {
  value: V;
  options: readonly { value: V; label: string; sub?: string }[];
  onChange: (v: V) => void;
}) {
  return (
    <div className="flex flex-wrap items-start gap-2">
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={String(o.value)}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(o.value)}
            className={`flex min-w-[64px] flex-col items-center rounded-lg border px-3 py-1.5 transition ${
              on ? 'border-[var(--border-strong)] bg-[var(--bg-pressed)] text-[var(--text)]' : 'border-[var(--border)] text-[var(--text-muted)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]'
            }`}
          >
            <span className="text-[13px] font-medium tabular-nums">{o.label}</span>
            {o.sub ? <span className="text-[12px] tabular-nums text-[var(--text-muted)]">{o.sub}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

function Segmented<V extends string | number>({ value, options, onChange }: {
  value: V;
  options: readonly { value: V; label: string }[];
  onChange: (v: V) => void;
}) {
  return (
    /* a capsule in a capsule: the same even gap all round, so their curves run side by side */
    <div className="inline-flex max-w-full self-start overflow-x-auto rounded-full bg-[var(--bg-field)] p-[3px]">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
          className={`h-8 shrink-0 whitespace-nowrap rounded-full px-4 text-[13px] font-medium transition ${
            o.value === value ? 'bg-[var(--bg-panel)] text-[var(--text)] ring-1 ring-[var(--border)]' : 'text-[var(--text-muted)] hover:text-[var(--text)]'
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/**
 * A switch and its words: lit when on, quieter when off, faint when it can't be had. `locked`: always on (a part that
 * is always taken), shown on in full, not to be switched.
 */
function Toggle({ checked, onChange, label, disabled, locked }: {
  checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean; locked?: boolean;
}) {
  const tone = disabled ? 'text-[var(--text-faint)]' : checked || locked ? 'text-[var(--text)]' : 'text-[var(--text-muted)]';
  return (
    <label className={`flex select-none items-center gap-2 text-[13px] ${tone} ${disabled || locked ? 'cursor-default' : 'cursor-pointer'}`}>
      <button
        type="button"
        role="switch"
        aria-checked={checked || Boolean(locked)}
        aria-readonly={locked || undefined}
        disabled={disabled}
        onClick={() => { if (!locked) onChange(!checked); }}
        className={`relative h-[18px] w-[30px] shrink-0 rounded-full transition ${checked || locked ? 'bg-[var(--switch-on)]' : 'bg-[var(--border-strong)]'} ${locked ? 'cursor-default' : ''} disabled:opacity-50`}
      >
        <span className={`absolute top-[2px] h-[14px] w-[14px] rounded-full bg-white shadow-[0_1px_2px_rgba(0,0,0,0.2)] transition-[left] ${checked || locked ? 'left-[14px]' : 'left-[2px]'}`} />
      </button>
      {label}
    </label>
  );
}

/** A part of the project to take or leave: the switch, what the part is, and how big. */
function PartToggle({ checked, onChange, label, hint, size, disabled, locked }: {
  checked: boolean; onChange: (v: boolean) => void; label: string; hint: string; size: string; disabled?: boolean; locked?: boolean;
}) {
  return (
    <div className="flex flex-col gap-0.5">
      <div className="flex items-center gap-2">
        <Toggle checked={checked} onChange={onChange} label={label} disabled={disabled} locked={locked} />
        {size && <span className="ml-auto font-mono text-[12px] tabular-nums text-[var(--text-muted)]">{size}</span>}
      </div>
      <p className="pl-[38px] text-[12px] leading-snug text-[var(--text-muted)]">{hint}</p>
    </div>
  );
}

/** A quality, or (`targets`: a codec held to one) a delivery's bitrate or file size in its place. */
function QualityPicker<Q extends ExportQuality | 'bitrate' | 'size'>({ value, onChange, targets = false, t }: {
  value: Q; onChange: (q: Q) => void; targets?: boolean; t: (k: string) => string;
}) {
  const options = [
    { value: 'standard', label: t('plugin.cut.exportCenter.qStandard') },
    { value: 'high', label: t('plugin.cut.exportCenter.qHigh') },
    { value: 'master', label: t('plugin.cut.exportCenter.qMaster') },
    ...(targets ? [{ value: 'bitrate', label: t('plugin.cut.exportCenter.qBitrate') }, { value: 'size', label: t('plugin.cut.exportCenter.qSize') }] : []),
  ] as { value: Q; label: string }[];
  return <Segmented value={value} options={options} onChange={onChange} />;
}

/** A bitrate in Mb/s, as the dialog says it. @param bits a second */
const formatMbps = (bits: number) => `${Number((bits / 1e6).toFixed(bits < 1e8 ? 1 : 0))} Mb/s`;

function parseTarget(text: string): number | null {
  const n = Number(text);
  return /^(?:\d+\.?\d*|\.\d+)$/.test(text.trim()) && Number.isFinite(n * 1e6) && n > 0 ? n : null;
}

function TargetInput({ value, unit, label, invalid, hint, onChange }: {
  value: string; unit: string; label: string; invalid: boolean; hint: string; onChange: (text: string) => void;
}) {
  return (
    <label className={`flex h-8 w-[160px] items-center gap-2 rounded-lg border bg-[var(--bg-panel)] px-3 text-[13px] focus-within:border-[var(--text-faint)] ${!invalid ? 'border-[var(--border)]' : 'border-[var(--warn)]'}`}>
      <input
        value={value}
        inputMode="decimal"
        spellCheck={false}
        aria-label={`${label} (${unit})`}
        aria-invalid={invalid}
        aria-describedby={hint}
        onChange={(e) => onChange(e.target.value)}
        className="min-w-0 flex-1 bg-transparent font-mono tabular-nums text-[var(--text)] outline-none"
      />
      <span className="shrink-0 text-[var(--text-muted)]">{unit}</span>
    </label>
  );
}

/** A small glyph: the frame's shape, and inside it the film as it lands. */
function AspectGlyph({ frame, stage, fill = 'contain', size = 14 }: { frame: FilmFrameId; stage: { w: number; h: number }; fill?: FilmFrameFill; size?: number }) {
  const box = filmFrameBox(stage, frame, fill);
  const k = size / Math.max(box.w, box.h);
  const w = Math.max(6, box.w * k);
  const h = Math.max(6, box.h * k);
  return (
    <span className="relative inline-block shrink-0 overflow-hidden rounded-[2px] border border-[var(--text-faint)]" style={{ width: w, height: h }}>
      <span
        className="absolute bg-[var(--text-muted)] opacity-50"
        style={{
          left: box.inner.left * k,
          top: box.inner.top * k,
          width: box.inner.w * k,
          height: box.inner.h * k,
        }}
      />
    </span>
  );
}

function FrameField({ value, fill, current, stage, onChange, onFill, t, label, showFill = true }: {
  /** The field's name: "Frame" unless said otherwise. */
  label?: string;
  /** Whether the fit (bars or crop) is offered here: the video page says it beside its cards instead. */
  showFill?: boolean;
  value: FrameChoice;
  fill: FilmFrameFill;
  current: FilmFrameId;
  stage: { w: number; h: number };
  onChange: (f: FrameChoice) => void;
  onFill: (f: FilmFrameFill) => void;
  t: (k: string) => string;
}) {
  const resolved = value === 'current' ? current : value;
  const differs = resolved !== 'native' && Math.abs(filmFrameRatio(resolved, stage) - stage.w / Math.max(1, stage.h)) > 0.01;
  return (
    <Field label={label ?? t('plugin.cut.exportCenter.frame')}>
      <div className="flex flex-wrap gap-2">
        {[...FILM_FRAME_IDS, ...(FILM_FRAME_IDS.includes(resolved) ? [] : [resolved])].map((f) => {
          const on = resolved === f;
          return (
            <button
              key={f}
              type="button"
              aria-pressed={on}
              onClick={() => onChange(f === current ? 'current' : f)}
              className={`flex h-8 items-center gap-2 rounded-lg border px-3 text-[13px] font-medium transition ${
                on ? 'border-[var(--border-strong)] bg-[var(--bg-pressed)] text-[var(--text)]' : 'border-[var(--border)] text-[var(--text-muted)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]'
              }`}
            >
              <AspectGlyph frame={f} stage={stage} fill={fill} />
              {f === 'native' ? t('plugin.cut.exportCenter.frameNative') : f}
            </button>
          );
        })}
        <CustomFrame chip value={resolved} onPick={(f) => onChange(f === current ? 'current' : f)} />
      </div>
      {showFill && differs && (
        <Segmented
          value={fill}
          options={[
            { value: 'contain', label: t('plugin.cut.exportCenter.fillContain') },
            { value: 'cover', label: t('plugin.cut.exportCenter.fillCover') },
          ]}
          onChange={onFill}
        />
      )}
    </Field>
  );
}
