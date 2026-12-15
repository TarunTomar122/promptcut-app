/**
 * A project in Studio: the top bar, then the assets, the picture and the inspector side by side, and the timeline
 * across the bottom. Every pane floats on the darker board; the seams between them are the board showing through and
 * can be dragged.
 *
 * The film is film.html in the project folder. Edits made here show at once (applied with the server's own code) and
 * are written one at a time (see editor/use-film.ts); the agent's writes come in through the folder's events.
 */
import { readKeptValue } from 'promptcut/kernel/brand-compat';
import { currentLibraryPath } from 'promptcut/kernel/brand-compat';
import * as React from 'react';
import * as ReactDOM from 'react-dom';
import { useDirections } from './directions/use-directions';
import { DirectionBrowser } from './directions/DirectionBrowser';
import { Palette, BookmarkPlus, ClipboardCopy, ClipboardPaste, FolderOpen, Gauge, Info, Layers, LibraryBig, Loader2, MessageSquarePlus, Plus, Settings2, TriangleAlert, Upload } from 'lucide-react';
import { keyedBox, poseAt } from '../lib/motion-keys';
import { CoverDesigner, type CoverLivePlace, type CoverPlayer } from './cover/CoverDesigner';
import {
  useFrame, useKeyHint, useLanguage, useMediaImages, usePluginsOn, usePublishWiring, useRecorder, useSteady, useT,
} from 'promptcut/studio/react';
import { cut, publishCut, useAdded, wordsIn, type CutChange, type CutClip, type CutState } from '../extend';
import { PluginBoundary } from '../extend/boundary';
import { addCue, applyOps, assetDropInsert, assetRunInsert, assetRunMs, clipboardItemsOf, clipboardNow, compactScale, compoundFolder, compoundOf, coversApi, coverThumb, createViewerZoom, cuePlain, cueRule, cutForClick, cutMovesOn, declared, dissolvedOf, editModelOf, exactRate, FILM_SUBTITLE_LANGUAGES, filmApi, filmClipKind, filmDocLoc, filmFrameBox, filmShape, filmSrcIsPage, filmSrcIsStill, filmSrcKind, filmTrackBadges, findTransitions, foldHeads, footageFps, frameMs, freshLink, headsOf, headStyle, isLibraryText, joinedStyle, laneOfBlock, layoutTracks, linkedIds, madeOfSpeech, magnetOn, mainTrackOf, missingStreams, parseFilmDocLoc, pairedLinks, PARTS, pasteEdit, pendingDropOf, placeCues, planAddStreams, planCutRange, planCutRanges, planDetachAudio, planMove, planRemoveTransition, planResizeTransition, planRippleTrim, planRoom, planSpeed, planTransition, PLAYBACK_SPEED_MAX, Player, presetCuts, presetsOn, Preview, readMotion, readVtt, restStyle, setCueRule, setTimecodeFps, shifted, slowestSpeed, snapToFrame, soundLaneHit, soundOnly, speechClips, srcInto, srcOutOf, stepFrames, takesMotion, textVars, TRANSITION_MS, untouchedSpeech, WHITE_PAGE, usePreviewPrefs, useSettledProblem, withCutMove, withIds, withMotion, withPendingBlocks, withPreset, withStreams, withWords, writePreviewPref, writeVtt, type AssetDropTarget, type AssetLaneHit, type AssetRunInsert, type ClipFacts, type CoverList, type CutRef, type EditMode, type FilmBox, type FilmDoc, type FilmFrameId, type FilmInfo, type FilmOverride, type FilmValue, type MediaFacts, type MgTransform, type Motion, type NodeOverride, type OverridePivot, type PendingDrop, type PlayedReport, type Preset, type PresetSlot, type PreviewHandle, type StageElement, type StageElementStyle, type StageGeometry, type TimelineBlock, type TimelineClipboardItem, type TimelineTrack, type TransitionAsk, type TransitionPlan } from '@promptcut/film/page';
import { alike, clipRef, cutsOf, cutTrack, FILM, filmCommandOf, filmCommandOfRef, filmFrame, filmReference, filmRefOf, filmRefOfLink, isLibraryClip, isTextClip, layerRef, markRange, momentRef, onCut, orderedRange, placedGroup, rangeRef, regionRef, subtitleRef, trackRef, withLibraryLook as withLook, withRootVars, type Clip, type ClipFrameSource, type Film, type FilmRange, type Op, type ProjectSettings, type FilmCommand, type FilmRef } from '@promptcut/film/page';
import { formatDuration, fromLibrary, libraryBox, type SavedGroupClip } from 'promptcut/studio';
import { libraryItemOfClip } from '../lib/library-clip';
import { JUMP_FRAMES, loopBack, playStart, shuttleRate, type CaptionsActions, type CaptionsMake, type ProjectFilm } from '@promptcut/film/page';
import { ApiError, appHost as studioHost, attachedBlocks, blockKey, BUILT_IN, builtInItem, comboOf, currentKeymap, defaultTextWords, factsOfProbe, isComputerFileDrag, itemByCid, keyAction, libraryDragItem, libraryUrl, nameOf, onProjectCoverChange, pageUrl, parseCombo, parseLink, project, projectEvents, resourceKindOf, savedSources, saveToEntry, srcHitsAsset, TEXT_COMPONENT, type BlockPlace, type BlockRoom, type BlockSizer, type Command as StudioCommand, type DockRect, type LibraryActions, type LibraryItem, type MediaSources, type ProjectFile as WorkspaceResource, type ProjectListing as Listing, type Ref as StudioRef, type Reference, type ResourceDragItem, type SavedTaken, type StageBox } from 'promptcut/studio';
import { emptyFilm, useFilm, type OutsideStep, type Step } from '../editor/use-film';
import { usePreviewRenders } from '../editor/use-preview-renders';
import { changesPicture, colorFiles } from '../lib/picture-files';
import { STANDARD, changedElsewhere, colorFilesChanged, colorWriting, onColorWritten, readColorTexts, useColorWriting, writeColorFiles, type ColorHost } from '../lib/color-files';
import { trackNames } from '../lib/timeline-look';
import { draftOf, filterWrite } from '../lib/clip-color';
import { filterUrl } from 'promptcut/color';
import { replaceClip, type ReplaceFamily, type ReplaceFile } from '../lib/clip-replace';
import { fillFor, filmLength, filmTemplate, isSlotSrc, markedClips, placeFrame, retimedTemplate, templateFolderOf, templateMark, templateMarks, templateOf, templateOfFolder, withPlaceFrame } from '../lib/template-instance';
import { keepTemplateFilm, TemplateFilmSection, TemplateSection, type TemplateHost } from './TemplateSection';
import { ClipMotionSection, type ClipMotionHost } from './ClipMotionSection';
import { TemplatePicker } from './TemplatePicker';
import { organizeTracks } from '../lib/organize-tracks';
import { useAgentWorking } from '../lib/agent-working';
import { startWork, useAutoRun } from '../lib/auto-run';
import { useLiveEdit } from '../lib/live-edit';
import { LiveEditLayer } from './LiveEditLayer';
import { CopyFootage, FootageStatus, OriginalStrip, useOriginalPreview } from './CopyFootage';
import { FirstHints } from './FirstHints';
import { EditShowLayer } from './EditShowLayer';
import { ProcessingVeil, RunStatus, runIsStatus } from './ProcessingVeil';
import {
  ContextMenu, DEFAULT_INSPECTOR, DOCK_GAP, isTextField, isTypingTarget, MIN_DOCK_H, MIN_INSPECTOR, MIN_STAGE_H,
  MIN_VIEWER, PANE_BAR, PANE_BTN_ON, PANE_TOGGLE, PANE_TOGGLE_ICON, Tooltip, type ContextMenuEntry,
} from 'promptcut/studio/ui';
import { attrsOf, pasteAttrs, type AttrGroup, type CopiedAttrs } from '../lib/clip-attrs';
import { cutPoints, nextCut } from '../lib/timeline-nav';
import { anyLocked, lockedEdits } from '../lib/track-lock';
import { placeExcerpts, placeMedia, type SourceRange } from '../lib/media-place';
import { LibraryTrial, type TemplatePreviewState } from './library/LibraryTrial';
import { hugText } from '../lib/text-box';
import { apartOnTracks, stackClipEdit, toggleClipEdits, type ClipEdit } from '../lib/film-clip-edits';
import { readTimelinePrefs, switchesOf } from '../lib/timeline-prefs';
import { createPlaceKeeper, decideResume, readPlace, writePlace, type ResumeView } from '../lib/timeline-resume';
import { linkedSpan, linkedTrackLocked, planLinkedDuration, planRetime, planSpeeds, retimeRange, retimeVtt, slowestSpeeds } from '../lib/clip-retime';
import { canChangeSpeed } from '../lib/clip-speed';
import { MIXED } from '../lib/mixed';
import { fadeMsOf, type FadeMs } from '../lib/clip-fade';
import { hasSoundToDetach } from '../lib/clip-volume';
import { splitHalves } from '../lib/timeline-split';
import { freezeSourceMs } from '../lib/freeze-frame';
import { clipSourceMs, frameRequestMs, sourceFrameMs } from '../lib/scrub-lens';
import type { LensFrameSource } from './ScrubLens';
import { ladderStepMs, THUMB_CELL_PX, thumbAnchorTimes } from '../lib/thumb-cache';
import { clipThumbId, overridesToken } from '../lib/thumb-frame';
import { useLoadedThumbs } from '../lib/use-loaded-thumbs';
import { stillHasSmallCopy, useStillThumbs } from '../lib/still-thumbs';
import { stripCell, stripHas, stripShots, useThumbStrips } from '../lib/thumb-strips';
import { versionOf } from '../lib/thumb-versions';
import { droppedOverrides, overrideTarget, undoneFields, type DroppedEdits, type PersonEdit } from '../lib/dropped-overrides';
import { canvasFor, firstPictureSize, fitToCanvas } from '../lib/canvas-fit';
import { positionOf } from '../lib/stage-crop';
import { boxNow, chatPointOf, draftBoxesAt, draftMarksOf, sameClip, NO_DRAFT, type DraftMarks, type PictureMarks } from '../lib/chat-marks';
import { filmChat } from '../lib/film-chat';
import { popupOpen } from '../lib/popup-open';
import { FrameMarkLayer } from './FrameMarkLayer';
import { focusedSpot, focusSpot, onSpotFocus, setSpotPlayer, useFocusedSpot } from '../lib/spot-focus';
import { usePageChanges } from './use-page-changes';
import { CaptionInspector, type CaptionTrackInfo } from './CaptionInspector';
import { CaptionStage } from './CaptionStage';
import { CaptionsMaker } from './CaptionsMaker';
import { captionSelectionNow, captionTrackNow, configureCaptionTracks, followCaptionEdits, refreshCaptionTracks, setCaptionSelection, useCaptionSelection, useCaptionTracksOf, writeCaptionTrack, writeCaptionTracksWith } from '../lib/caption-tracks';
import { cueClipId, cueEditOf, cueOf, cueStandIn, isCueClip, withCueBlocks, type KeptCue } from '../lib/caption-blocks';

/** The viewer's width the inspector gives way to, until the person sizes them by hand. */
const COMFORTABLE_VIEWER = 440;

/** How long a clip graded on the color workbench is on the film, seconds. */

import { useFilmSubtitles } from '../lib/use-film-subtitles';
import { LayersPanel } from './LayersPanel';
import type { LayerRow, LayerSelection } from '../lib/layers-tree';
import { SourcePreview } from './SourcePreview';
import type { Levels } from './VoiceReview';
import { readLines } from '../lib/read-lines';
import { DialogueEditor } from './DialogueEditor';
import { safeCaptionPause, finishDialogueCaptions, batchDialogueCaptions } from '../lib/dialogue-captions';
import { previewWindow, type Passage } from '../lib/dialogue-cut';
import { cutawayLayout } from 'promptcut/kernel/cutaway-layout';
import { afterCaption } from '../lib/media-place';
import { checkPickedShots } from '../lib/shot-selection';
import { sequenceAt } from '../lib/excerpts';
import { TakeFinder } from './TakeFinder';
import { ResourceInspector, type MadeProps } from './ResourceInspector';
import { FilmInspector, type ManySpeed } from './FilmInspector';
import { Timeline, timelineFitHeight, timelineMinimumHeight, type ClipLanes, type TimelineCommands, type TimelineHistory } from './Timeline';
import { AddedTabs, InspectorAsk, type AddedTab } from './InspectorWorkspace';
import { trackHeightsOf } from '../lib/track-heights';
import { brollRequest } from '../lib/broll-request';
import { useEditorTools } from './use-editor-tools';
import { trackFlagStep, type SessionTimeline } from './OperationHistory';
import { FilmFullscreenBar, useFullscreenKeys } from './FilmFullscreenBar';
import { ViewerBar } from './ViewerBar';
import { AudioMeters, AUDIO_METERS_WIDTH } from './AudioMeters';
import { ViewerZoom, ViewerZoomButton } from './ViewerZoom';
import { ShapeChips } from './ShapeChips';
import { ChatSideSettings, useChatSide } from './ChatSideSettings';
import type { PlaybackClock } from './LiveTime';
import { ExportCenter } from './export/ExportCenter';
import { PasteAttrsDialog } from './PasteAttrsDialog';
import { RetimeFilmDialog } from './RetimeFilmDialog';
import { ExportComparison } from './export/ExportComparison';
import type { ExportJob } from '@promptcut/film/page';
import { ExportTray, type ExportTrayHandle } from './export/ExportTray';
import { FilmStageSelect, type FilmStageControl, type FilmStageSelectRequest, type LayerGeometry, type StageClipEdit, type StagePick } from './FilmStageSelect';
import { openSection } from './inspector-fields';
import { FontScopeContext, type FontScope } from '../lib/use-fonts';
import { stageMenu, stageRecoveryMenu, type StageArrangeResult, type StageMenuContext, type StagePictureActions } from './stage-menu';
import type { StageEditFailure, StageTextEdit } from './FilmInspector';
import { layerTarget, pageClipOf, recoverLayer } from '../lib/stage-layers';
import { pictureStyle, relativeTo, withText, withVar, type TemplateControls } from '../lib/template-controls';
import { readVarMotion } from '../lib/page-motion';
import { propsAttr, propsOf, withPropValue, type ComponentProp } from '../lib/component-props';
import { pointersOf, propsWithoutDeleted, withDeleted } from '../lib/layer-delete';
import {
  isLayerClipboardKey, PASTE_OFFSET, pasteGoals, pasteOffset, readLayerClipboard, whyNowhere, writeLayerClipboard, type CopiedLayers,
  type LayerClipboard,
} from '../lib/layer-clipboard';
import { idsIn, pastedElsewhere, pastedPage, withoutPaste, withPaste, type PasteItem, type PasteLayer, type PastedPage } from '../lib/layer-paste';
import { pasteTargets, targetById } from '../lib/layer-paste-target';
import { type PropsHost } from './PropertiesSection';
import type { LayerPropsActions } from './FilmInspector';
import { deliveryChoice, deliveryGainDb, onDeliveryLoudness } from '../lib/delivery-loudness';
import { groupInsertAt, groupInsertOps, keyframesOps } from '../lib/saved-insert';
import { pageClips, pageMayHave, similarEdits } from '../lib/similar-layers';
import type { MaskSession } from '../lib/stage-mask';
import type { MaskShape } from '../lib/clip-mask';
import { nextOverrides, overrideOf, type OverrideGeometry, type OverrideTarget } from '../lib/film-overrides';
/* Studio's public interface for what it offers (the app's chat, its commands, the edit's `add`, Settings), and the
   shell's frame and wiring, Promptcut-internal, for the rest */
import { blocks, chat as studioChat, onCommand, openSettings, provide } from 'promptcut/studio';

/** How far a caption track's translation sits above it (% of the frame): about a line. */
const TRANSLATION_LIFT_PCT = 7;

const PANE = 'relative flex min-h-0 min-w-0 flex-col overflow-hidden';
/* Promptcut's app (Studio's <html data-promptcut="app">): the edit without its extras (the cover tile, the layers pane) */
const APP = typeof document !== 'undefined' && document.documentElement.dataset.promptcut === 'app';
/** The files a picture inside a page can be replaced with. */
const PICTURE_FILE = /\.(png|jpe?g|gif|webp|avif|svg|bmp)$/i;
/* ⌘ is the modifier on a Mac, Ctrl elsewhere (the editor's keys, lib/timeline-keys) */
const MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

/** How long the pages' reports of their lengths are gathered before the timeline is laid out again for them. */
const SPANS_SETTLE_MS = 120;
const TIMELINE_H = 200;
const TIMELINE_SHARE = 0.45;
const TIMELINE_SPARE = 48;

/**
 * Which edit-history label a batch of clip edits gets: by its most telling property; a track's switch by its badge; a
 * move or a trim of one or two clips by their names ("Moved title2").
 */
function editStepLabel(edits: readonly ClipEdit[], tracks: readonly TimelineTrack[]): string {
  const props = new Set(edits.map((e) => e.prop));
  const [first] = edits;
  if (first && props.size === 1 && (first.prop === 'locked' || first.prop === 'hidden' || first.prop === 'muted')) {
    const badge = tracks.find((tr) => tr.docIndex === parseFilmDocLoc(first.loc)?.track)?.badge ?? '';
    return trackFlagStep(first.prop, first.value === true, badge);
  }
  if (props.has('box')) return 'plugin.cut.history.stepTransform';
  if (props.has('fade')) return 'plugin.cut.history.stepFade';
  if (props.has('volume') || props.has('muted')) return 'plugin.cut.history.stepVolume';
  if (props.has('disabled')) return first?.value === true ? 'plugin.cut.history.stepClipsDisabled' : 'plugin.cut.history.stepClipsEnabled';
  if (first?.prop === 'reverse' && edits.length === 1) {
    const id = tracks.flatMap((tr) => tr.blocks).find((b) => b.loc === first.loc)?.clipId;
    if (id) return clipStep(first.value === true ? 'plugin.cut.history.stepReverse' : 'plugin.cut.history.stepForward', [id]);
  }
  if (props.has('trackOrder')) return 'plugin.cut.history.stepTrackOrder';
  if (props.has('locked') || props.has('hidden')) return 'plugin.cut.history.stepTrackFlag';
  if (['at', 'start', 'end', 'track'].some((p) => props.has(p))) {
    const blocks = tracks.flatMap((tr) => tr.blocks);
    const names = [...new Set(edits.map((e) => blocks.find((b) => b.loc === e.loc)?.clipId ?? ''))];
    if (names.some((n) => !n) || names.length > 2) return 'plugin.cut.history.stepMove';
    return clipStep(props.has('start') || props.has('end') ? 'plugin.cut.history.stepTrimmed' : 'plugin.cut.history.stepMoved', names);
  }
  return 'plugin.cut.history.stepStyle';
}

/** The white page under a dip to white (plugins/film/server/transition-pages.mjs keeps it once). */
const WHITE_SRC = 'transitions/white.html';
const WHITE_SAVED_SRC = /^saved\/promptcut\/transitions-white-card\/white\.html$/;
/** A transition page of the library over a cut (not a dip's white page, which its dip takes away). */
const isTransitionPage = (src: string | undefined): boolean => {
  const path = src ? currentLibraryPath(src) : '';
  return path.startsWith('saved/promptcut/transitions-') && !WHITE_SAVED_SRC.test(path);
};

/** An edit-history label naming the clips it was done to (see OperationHistory's stepText): "Deleted slow". */
const clipStep = (key: string, ids: readonly string[]) => `${key}|${ids.join(', ')}`;

/** Where keyframes are, ms on a bar that starts at second `from` of their time and is `lenMs` long; each once. */
function keyTimesMs(motion: Motion, from: number, lenMs: number): number[] {
  const out = new Set<number>();
  for (const keys of Object.values(motion)) for (const k of keys ?? []) { const ms = Math.round((k.t - from) * 1000); if (ms >= 0 && ms <= lenMs) out.add(ms); }
  return [...out].sort((a, b) => a - b);
}

/** A compound clip's folder (`parts/<name>`), from its src; null for any other clip. */

/** The project's id-named clips by their place in film.html (`film.html#t.c`). */
function clipIdAt(film: Film | null, loc: string): string | null {
  const at = parseFilmDocLoc(loc);
  return at ? film?.tracks[at.track]?.clips[at.clip]?.id ?? null : null;
}

const AUDIO_METERS_KEY = 'promptcut.viewer.audioMeters';
const AUDIO_METERS_POSITION_KEY = 'promptcut.viewer.audioMetersPosition';

export function ProjectView({ projectId, onProject }: {
  projectId: string;
  /** go to another project */
  onProject: (id: string) => void;
}) {
  const t = useT();
  /* what the shell holds of the project (shell/ProjectFrame): the project and its files as read there, how they were
     made, the media pane's operations on them, the toast. What is read of the project here is put there with its
     operations (adoptFilm, readFilm, listFiles) */
  const {
    toast, showToast, loaded: loadedRead, failure, firstRead: firstReadRaw, adoptFilm, readFilm, listFiles, rawListing, facts, probeMedia, proxies, onUndecoded, prefsTick,
    folder, mediaSources, listing, mediaMade, setMissingMedia, findMissing,
    projectApi, onPick, onBring, onImport,
    slots,
    showWorkbench, keptOpen, workModes,
    libraryIndex, showFile, saveThings, folders, onLibraryDownloadFailed,
    title,
    arrangement, openBlock, openLibrary, libraryPane,
  } = useFrame(projectId);
  /* the project as the shell read it, with what the film library adds as it opens it (its `opened` hook: the film) */
  const loaded = loadedRead as ProjectFilm | null;
  const firstRead = firstReadRaw as ProjectFilm | null;
  const keyHint = useKeyHint();
  /* whether a workbench kept in a box of its own (the canvas) is shown over the cut */
  const keptOver = keptOpen != null;
  /**
   * film.html not in the folder: `none`, the project has no film yet (it was not there as the project opened, nor since:
   * a project need not have one, src/project-folder.mjs): an empty film is edited, and the first edit written starts it;
   * `gone`, it was there and went (an agent writing it again, or it lost): said on the
   * picture until it is back, and edits wait. Null: it is there.
   */
  const [filmMissing, setFilmMissing] = React.useState<'none' | 'gone' | null>(null);
  const filmNoneRef = React.useRef(false);
  filmNoneRef.current = filmMissing === 'none';
  /* what the shell's first read of the project said of film.html, taken as it is drawn (never painted before it is) */
  const [firstReadSeen, setFirstReadSeen] = React.useState<typeof firstRead>(null);
  if (firstRead && firstRead !== firstReadSeen) {
    setFirstReadSeen(firstRead);
    filmNoneRef.current = Boolean(firstRead.filmMissing);
    setFilmMissing(firstRead.filmMissing ? 'none' : null);
  }
  /** why the picture could not draw the film (shown on the stage; the timeline then places clips by film.html alone) */
  const [previewError, setPreviewError] = React.useState<string | null>(null);
  const previewErrorRef = React.useRef(previewError);
  previewErrorRef.current = previewError;
  const [info, setInfo] = React.useState<FilmInfo | null>(null);
  const preview = React.useRef<PreviewHandle>(null);

  /* ── the film's picture, as the folder changes (the project and its files are read by the shell: shell/project-read) ── */
  React.useEffect(() => {
    const stop = projectEvents(projectId, (event) => {
      /* a picture that could not be drawn is tried again whenever the folder changes: the missing file arrived, or
         the clip that named it is gone from film.html now that the edit is written */
      const film = event.type === 'followed' && (event.file == null || event.file === FILM);
      if (previewErrorRef.current && ((film && !event.missing) || event.type === 'files')) { preview.current?.reload?.(); }
      /* film.html alone gone: the project stays open (an agent at work in it goes on), and the picture says so until
         the film is back; a page opened while it was missing reads it then */
      if (film && event.missing) { setFilmMissing((was) => (was === 'none' ? 'none' : 'gone')); return; }
      if (event.type !== 'files') return;
      // A rewritten VTT doesn't have to change the media listing. Read
      // the new cues even when the list of imported clips stayed the same.
      if (!event.paths?.length || event.paths.some(path => /\.vtt$/i.test(path))) {
        refreshCaptionTracks(projectId);
        preview.current?.captions?.();
      }
      /* a page, or a file pages use, changed on disk: the picture is drawn from them again. So is a media file a clip
         plays, made again in place (a render written over the last one): its element would go on playing what it
         had loaded of the old file. Other media under assets/ are loaded as they are used, and what no page loads
         (an agent's notes and scripts) leaves the picture as it is (lib/picture-files) */
      const used = new Set(blocksRef.current.map((b) => b.src).filter(Boolean));
      const reloads = changesPicture(event.paths, used);
      if (reloads) preview.current?.reload?.();
      else if (event.paths && blocksRef.current.some(b => b.kind === 'mg')) {
        const paths = event.paths.filter(path => path.startsWith('assets/'));
        const viewer = preview.current;
        if (paths.length) void viewer?.stage?.<boolean>('usesPageFiles', { paths }).then(found => {
          if (found && viewer === preview.current) viewer?.reload?.();
        });
      }
      colorFilesChanged(projectId, event.paths);
      /* color files someone else changed (an agent, another window): the clips they grade drawn through them again.
         Those this page wrote it has said already, as each landed (onColorWritten below): said again here, the
         picture would be given the same grade twice */
      const graded = reloads ? [] : colorFiles(event.paths);
      if (graded.length) void changedElsewhere(projectId, graded).then((paths) => { if (paths.length) void preview.current?.stage?.('regraded', { paths }); });
    });
    /* a color file this page wrote (a change, its undo, its redo): the picture drawn through it again at once */
    const heard = onColorWritten((id, paths) => { if (id === projectId) void preview.current?.stage?.('regraded', { paths }); });
    return () => { stop(); heard(); };
  }, [projectId]);

  /* the last film the folder had, to tell what an outside write left out (see droppedOverrides) */
  const lastServerDoc = React.useRef<Film | null>(null);
  const [dropped, setDropped] = React.useState<DroppedEdits[] | null>(null);
  /* the person's field edits an outside write changed (see undoneFields), and the steps they were made in. They are
     watched as long as their values are in the film, across any number of outside writes; `settledEdits` are the ones
     the person already put back or left out, and those whose clip went */
  const [undone, setUndone] = React.useState<PersonEdit[]>([]);
  const personSteps = React.useRef<readonly Step[]>([]);
  const settledEdits = React.useRef(new Set<PersonEdit>());
  /* the film as loaded: a new project name (a rename, or the snapshot a reconnecting page is sent) leaves it as it is;
     a project with no film yet has an empty one */
  const initial = React.useMemo(() => (loaded?.doc && loaded.value ? { value: loaded.value, rev: loaded.rev }
    : loaded?.filmMissing ? { value: emptyFilm(), rev: loaded.rev } : null), [loaded?.doc, loaded?.value, loaded?.rev, loaded?.filmMissing]);
  React.useEffect(() => { if (initial) lastServerDoc.current = initial.value; }, [initial]);
  /* the film with every edit made here, at once: an edit begun before the one before it was drawn (a color typed,
     then a stroke added with the same click) starts from it, not from the film before it */
  const filmRef = React.useRef<Film | null>(initial?.value ?? null);
  /* a change written from outside (the chat, music, B-roll, a run) shown: counted, for the timeline to play it (EditShowLayer) */
  const [outsideSeq, setOutsideSeq] = React.useState(0);
  const film = useFilm(projectId, initial, React.useCallback((value: Film, kind: 'edit' | 'server', head?: string, presented?: boolean) => {
    const before = filmRef.current;
    filmRef.current = value;
    if (kind === 'server' && before && before !== value) setOutsideSeq((n) => n + 1);
    if (!presented) preview.current?.update(value, head);
    if (kind === 'server') {
      const found = droppedOverrides(lastServerDoc.current as unknown as FilmDoc, value as unknown as FilmDoc);
      if (found.length) setDropped(found);
      /* what the person set (and is still in the film), that this write changed */
      const edits = personSteps.current.flatMap((s) => s.redo.flatMap((op) => (op.op === 'props' ? op.edits : [])));
      /* compared with the film shown here (the person's edits in it), not the folder's last: an edit of theirs being
         written is no change */
      const fields = undoneFields(before as unknown as FilmDoc, value as unknown as FilmDoc, edits, settledEdits.current);
      for (const e of fields.gone) settledEdits.current.add(e);
      if (fields.undone.length) {
        const key = (e: PersonEdit) => `${e.clip}\u0000${e.prop}`;
        const fresh = new Set(fields.undone.map(key));
        setUndone((cur) => [...cur.filter((e) => !fresh.has(key(e))), ...fields.undone]);
      }
      lastServerDoc.current = value;
    }
  }, []), (latest) => {
    adoptFilm(latest);
    setFilmMissing((was) => (!latest.filmMissing ? null : was === 'none' ? 'none' : 'gone'));
  }, { presentOnDraw: true, editUnavailable: t('plugin.cut.project.filmBroken'), saveFailed: t('plugin.cut.project.saveFailed'), noFilmYet: () => filmNoneRef.current });
  personSteps.current = film.steps.done;
  filmRef.current = film.film;
  const { candidate, present } = film;
  /* a film written from outside (an Auto run, the chat) being drawn before the timeline shows it: said in the
     timeline's status place, and told to the Auto panel, which holds its "made" until the timeline has it */
  const [covered, setCovered] = React.useState(false);
  const coveredRef = React.useRef(false);
  const drawingOutside = Boolean(candidate?.before) && !previewError && !covered;
  /* a look's strength dragged in the Auto panel: its clips drawn at that share of their look as it goes (the picture's
     own LUT, nothing made); the look at the new strength is put on once it is let go of */
  React.useEffect(() => {
    const told = (event: Event) => {
      const d = (event as CustomEvent<{ projectId?: string; owner?: string; amount?: number }>).detail;
      if (d?.projectId === projectId && typeof d.amount === 'number') void preview.current?.stage?.('lookAmount', { owner: d.owner ?? null, amount: d.amount });
    };
    window.addEventListener('promptcut:look-amount', told);
    return () => window.removeEventListener('promptcut:look-amount', told);
  }, [projectId]);
  React.useEffect(() => {
    const told = window as unknown as { promptcutFilmDrawing?: Record<string, boolean> };
    (told.promptcutFilmDrawing ??= {})[projectId] = drawingOutside;
    window.dispatchEvent(new CustomEvent('promptcut:film-drawing', { detail: { projectId, drawing: drawingOutside } }));
    if (!drawingOutside) return undefined;
    const work = startWork(projectId, 'Updating your timeline', 'Putting the new edit on your timeline');
    return () => work.end();
  }, [projectId, drawingOutside]);
  const value = film.film ?? candidate?.value ?? null;
  /* On open, use the first read for the transport and pane layout while the preview draws that revision. */
  const layoutFilm = value ?? (film.broken ? null : initial?.value);
  const previewRevision = React.useMemo(() => {
    // A covered desktop view may stop painting. Keep the latest disk candidate, but
    // only ask it to draw once the tab can actually deliver a first frame.
    return candidate && !covered ? { rev: candidate.rev, present: () => !coveredRef.current && present(candidate) } : null;
  }, [candidate, present, covered]);
  /* on `showError`, which stays the same: `toast` is new with every message, so showing it would run this again, and
     again (the editor gone) */
  const { showError } = toast;
  React.useEffect(() => { if (film.error) showError(film.error); }, [film.error, showError]);

  /* for the pictures' thumbnails in a menu built after the render that made it */
  const mediaSourcesRef = React.useRef(mediaSources);
  mediaSourcesRef.current = mediaSources;
  /* other preferences: the preview is loaded again behind the picture (the shell asks for the proxies again) */
  React.useEffect(() => { if (prefsTick) preview.current?.reload?.(); }, [prefsTick]);
  /* the caption tracks' files: read again when the folder changed (the agent may have written one), the picture too */
  React.useEffect(() => {
    if (!rawListing) return;
    refreshCaptionTracks(projectId);
    preview.current?.captions?.();
  }, [rawListing, projectId]);
  React.useEffect(() => () => setCaptionSelection(null), [projectId]);
  /* which workbench is shown (the canvas over the panes, the edit, Motion, a plugin's surface) is the shell's
     (shell/workbenches); what it asks of the edit as it changes that is kept here */
  /* opening it stops the film playing (the panes under it are hidden): the player's pause, set once it is made */
  const pauseRef = React.useRef<() => void>(() => {});
  const toggleRef = React.useRef<() => void>(() => {});

  /* ── transport: the sound is the clock; the picture follows it, drawn in the preview from the player's line ── */
  const player = React.useRef(new Player());
  const presenting = React.useRef(false);
  presenting.current = Boolean(candidate);
  const needsPreview = React.useRef<(atMs: number, endMs: number, pending: boolean) => boolean>(() => false);
  const [waitingForMedia, setWaitingForMedia] = React.useState(false);
  const playPending = React.useRef<object | null>(null);
  React.useEffect(() => {
    const p = player.current;
    p.onAnchor = (anchor) => preview.current?.play?.(anchor);
    return () => { playPending.current = null; p.onAnchor = null; p.close(); };
  }, []);
  const [playing, setPlaying] = React.useState(false);
  const [preparingPlayback, setPreparingPlayback] = React.useState(false);
  const deferredProxy = React.useRef(false);
  React.useEffect(() => {
    if (!playing && !preparingPlayback && deferredProxy.current) {
      deferredProxy.current = false;
      preview.current?.reload?.();
    }
  }, [playing, preparingPlayback]);

  const [timeMs, setTimeMs] = React.useState(0);
  const timeRef = React.useRef(0);
  timeRef.current = timeMs;
  /* Where the project was left (lib/timeline-resume): a seek or play asked for before it is taken back (a chat link's
     moment, a command, a key) wins over it; the seek that takes it back is not one of those. */
  const resumeExplicitRef = React.useRef(false);
  const resumingRef = React.useRef(false);
  const markExplicit = () => { if (!resumingRef.current) resumeExplicitRef.current = true; };
  const listeners = React.useRef(new Set<() => void>());
  /* where playback stops by itself (Play range: the range's end), ms; null: the film's end */
  const stopAtRef = React.useRef<number | null>(null);
  // During Preview cut the running player jumps over this span, without touching the film.
  const audition = React.useRef<FilmRange[] | null>(null);
  /* loop playback (⇧L, the viewer's button): the range marked, else the whole film, over and over */
  const [loop, setLoop] = React.useState(false);
  /* the picture's videos shown as their files are, their color grades left off: a before and after (⇧D) */
  const [ungraded, setUngraded] = React.useState(false);
  const loopRef = React.useRef(loop);
  loopRef.current = loop;
  /* the speed picked in the viewer's playback settings: what plays once a J/K/L shuttle is let go */
  const speedRef = React.useRef(1);
  /* the range marked (set below, with the timeline's): what loops */
  const rangeNowRef = React.useRef<FilmRange | null>(null);
  const clock = React.useMemo<PlaybackClock>(() => ({
    get: () => player.current.time() * 1000,
    subscribe: (fn) => { listeners.current.add(fn); return () => listeners.current.delete(fn); },
    line: () => { const a = player.current.anchor(); return a ? { ms: a.t * 1000, at: a.at, rate: a.rate } : null; },
  }), []);
  /* the player never says 0 (it divides by its length): an empty film is 0.001 s long, here 0 */
  const drawnMs = (info?.duration ?? 0) > 0.001 ? Math.round(info!.duration * 1000) : 0;
  /* the picture at t: at the film's very end (where nothing plays any more) its last frame, not black */
  const pictureAt = React.useCallback((t: number) => {
    const d = player.current.duration;
    return d > 0 ? Math.min(t, d - 1e-3) : t;
  }, []);

  React.useEffect(() => {
    if (!playing) return undefined;
    let frame = 0;
    let lastTick = 0;
    const tick = (now: number) => {
      if (playPending.current) { frame = requestAnimationFrame(tick); return; }
      const t = player.current.time();
      /* looping: back to the start of what loops once its end is reached */
      const skip = audition.current?.[0];
      if (skip && t * 1000 >= skip.startMs) {
        audition.current?.shift();
        player.current.seek(skip.endMs / 1000);
        setTimeMs(skip.endMs);
        for (const fn of listeners.current) fn();
        frame = requestAnimationFrame(tick);
        return;
      }
      const back = !audition.current && loopRef.current ? loopBack(t * 1000, rangeNowRef.current, player.current.duration * 1000) : null;
      if (back != null) {
        stopAtRef.current = null;
        /* the player plays on from there: the preview is told its new line */
        player.current.seek(back / 1000);
        setTimeMs(back);
        for (const fn of listeners.current) fn();
        frame = requestAnimationFrame(tick);
        return;
      }
      const stopAt = stopAtRef.current;
      if (stopAt != null && t * 1000 >= stopAt) {
        audition.current = null;
        stopAtRef.current = null;
        player.current.pause();
        player.current.seek(stopAt / 1000);
        setPlaying(false);
        setTimeMs(stopAt);
        preview.current?.seek(pictureAt(stopAt / 1000));
        for (const fn of listeners.current) fn();
        return;
      }
      /* the picture draws itself from the player's line (Preview's play); the playhead, timecode and subtitles read the
         clock; the rest of the editor hears the time a few times a second (each time, all of it renders again) */
      for (const fn of listeners.current) fn();
      if (now - lastTick > 250) { lastTick = now; setTimeMs(t * 1000); }
      if (!player.current.playing || t >= player.current.duration - 1e-3) {
        player.current.pause();
        setPlaying(false);
        setTimeMs(player.current.time() * 1000);
        preview.current?.seek(pictureAt(player.current.time()));
        return;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [pictureAt, playing]);

  /* After a jump or a pause, cue the target picture before starting the audio clock. A later seek or pause can
     supersede the cue while the decoder is working. */
  const startPlayback = React.useCallback((from = player.current.time()) => {
    if (coveredRef.current) return;
    markExplicit();
    const p = player.current;
    if (!(p.duration > 0)) return;
    const playAt = from >= p.duration - 1e-3 ? 0 : Math.max(0, from);
    const request = {};
    playPending.current = request;
    setPreparingPlayback(true);
    if (p.playing) { p.pause(); setPlaying(false); }
    p.seek(playAt);
    setTimeMs(playAt * 1000);
    for (const fn of listeners.current) fn();
    const start = (ready: boolean | null) => {
      if (playPending.current !== request) return;
      playPending.current = null;
      setPreparingPlayback(false);
      if (ready === null) {
        stopAtRef.current = null;
        return;
      }
      /* A decoder that cannot cue a still frame can resume on the normal playback clock. */
      p.play(playAt);
      setPlaying(true);
    };
    /* A native opening can be followed by a shot the browser cannot decode. Only a required
       conversion starts a wait. Once waiting, let the nearby sources settle together so the
       viewer does not swap files across a cut. Pause, seek and unmount supersede this cue. */
    const until = performance.now() + 5000;
    let pending = false;
    const endMs = Math.min(stopAtRef.current ?? Infinity, (playAt + 4 * p.rate) * 1000);
    const cue = () => {
      if (playPending.current !== request) return;
      const converting = needsPreview.current(playAt * 1000, endMs, pending);
      if (converting) pending = true;
      if (pending && performance.now() < until && (converting || presenting.current)) {
        setWaitingForMedia(true);
        window.setTimeout(cue, 80);
        return;
      }
      setWaitingForMedia(false);
      const frame = preview.current?.cue?.(pictureAt(playAt));
      if (frame) void frame.then(start);
      else start(true);
    };
    cue();
  }, [pictureAt]);
  const seek = React.useCallback((ms: number) => {
    markExplicit();
    const p = player.current;
    const t = Math.max(0, Math.min(ms / 1000, p.duration || ms / 1000));
    if ((p.playing || playPending.current) && t < p.duration - 1e-3) { startPlayback(t); return; }
    playPending.current = null;
    setPreparingPlayback(false);
    if (p.playing) { p.pause(); setPlaying(false); }
    p.seek(t);
    setTimeMs(t * 1000);
    preview.current?.seek(pictureAt(t));
    for (const fn of listeners.current) fn();
  }, [pictureAt, startPlayback]);
  /* ── J / K / L: the shuttle. 1×, 2× and 4× forward are the player's own (with sound); backwards, the picture alone
     is sought along at that rate, silent, as a scrub is (the player plays forward only, at most 4×) ── */
  const shuttleRateRef = React.useRef(0);
  const shuttleFrame = React.useRef(0);
  /** The shuttle let go: the player back at the speed picked if the shuttle changed its rate. */
  const stopShuttle = React.useCallback(() => {
    if (shuttleFrame.current) cancelAnimationFrame(shuttleFrame.current);
    shuttleFrame.current = 0;
    if (shuttleRateRef.current !== 0 && player.current.rate !== speedRef.current) {
      player.current.setRate(speedRef.current);
      setRateState(player.current.rate);
    }
    shuttleRateRef.current = 0;
  }, []);
  const stopPlayback = React.useCallback(() => {
    audition.current = null;
    stopAtRef.current = null;
    playPending.current = null;
    setPreparingPlayback(false);
    /* a picture-alone shuttle stops too */
    if (shuttleFrame.current) { cancelAnimationFrame(shuttleFrame.current); shuttleFrame.current = 0; shuttleRateRef.current = 0; }
    if (!player.current.playing) return false;
    player.current.pause();
    setPlaying(false);
    return true;
  }, []);
  const pause = React.useCallback(() => {
    if (!stopPlayback()) return;
    /* stopped on the frame being shown: the timecode, the picture and an edit at the playhead all mean that frame */
    player.current.seek(snapToFrame(player.current.time() * 1000) / 1000);
    setTimeMs(player.current.time() * 1000);
    preview.current?.seek(pictureAt(player.current.time()));
    for (const fn of listeners.current) fn();
  }, [pictureAt, stopPlayback]);
  pauseRef.current = pause;

  // Electron keeps each project alive behind Home. Native tab changes are
  // authoritative even when Chromium never dispatches visibilitychange.
  const { reconcile } = film;
  React.useEffect(() => {
    const tabs = studioHost?.tabs;
    if (!tabs) return;
    const cover = () => {
      coveredRef.current = true;
      pauseRef.current();
      setCovered(true);
    };
    const offCover = tabs.onCovered?.(cover);
    const offChange = tabs.onChange((list) => {
      const self = list.find((tab) => tab.projectId === projectId);
      if (!self) return;
      if (!self.active) { cover(); return; }
      if (!coveredRef.current) return;
      coveredRef.current = false;
      setCovered(false);
      reconcile();
    });
    return () => { offCover?.(); offChange(); };
  }, [projectId, reconcile]);
  const toggle = React.useCallback(() => {
    stopShuttle();
    if (player.current.playing || playPending.current) { pause(); return; }
    if (!(player.current.duration > 0)) return;
    stopAtRef.current = null;
    /* looping, it starts inside what loops */
    const now = player.current.time();
    const from = loopRef.current ? playStart(now * 1000, rangeNowRef.current, player.current.duration * 1000) / 1000 : now;
    startPlayback(from);
  }, [pause, startPlayback, stopShuttle]);
  toggleRef.current = toggle;
  /** J, K or L pressed (see lib/timeline-keys shuttleRate). */
  const shuttle = React.useCallback((key: 'j' | 'k' | 'l') => {
    const was = shuttleRateRef.current || (player.current.playing ? player.current.rate : 0);
    const rate = shuttleRate(was, key);
    if (rate === 0) { stopShuttle(); pause(); return; }
    if (!(player.current.duration > 0)) return;
    if (rate > 0 && rate <= PLAYBACK_SPEED_MAX) {
      if (shuttleFrame.current) { cancelAnimationFrame(shuttleFrame.current); shuttleFrame.current = 0; }
      shuttleRateRef.current = rate;
      player.current.setRate(rate);
      setRateState(player.current.rate);
      if (!player.current.playing) { stopAtRef.current = null; startPlayback(); }
      return;
    }
    pause();
    shuttleRateRef.current = rate;
    const end = player.current.duration * 1000;
    let at = player.current.time() * 1000;
    let last = performance.now();
    let told = 0;
    const step = (now: number) => {
      at = Math.max(0, Math.min(end, at + (now - last) * rate));
      last = now;
      const done = at <= 0 || at >= end;
      /* the picture is told every 40 ms, as a scrub tells it */
      if (now - told >= 40 || done) { told = now; seek(at); }
      if (done) { shuttleFrame.current = 0; shuttleRateRef.current = 0; return; }
      shuttleFrame.current = requestAnimationFrame(step);
    };
    shuttleFrame.current = requestAnimationFrame(step);
  }, [pause, seek, startPlayback, stopShuttle]);
  React.useEffect(() => () => { if (shuttleFrame.current) cancelAnimationFrame(shuttleFrame.current); }, []);
  /* Play range (its key, the ruler's menu): from its start, stopping at its end */
  const playRange = React.useCallback((range: FilmRange) => {
    stopPlayback();
    if (!(player.current.duration > 0)) return;
    stopAtRef.current = range.endMs;
    startPlayback(range.startMs / 1000);
  }, [startPlayback, stopPlayback]);
  /* a B-roll spot's Play this part (lib/spot-focus) plays its stretch the same way */
  React.useEffect(() => setSpotPlayer(playRange), [playRange]);
  React.useEffect(() => {
    const previewCut = (event: Event) => {
      if ((event as CustomEvent).detail?.projectId !== projectId || !(player.current.duration > 0)) return;
      event.preventDefault();
      stopPlayback();
      startPlayback(0);
    };
    window.addEventListener('promptcut:preview-cut', previewCut);
    return () => window.removeEventListener('promptcut:preview-cut', previewCut);
  }, [projectId, startPlayback, stopPlayback]);
  /* a browser that held the sound back lets it start on the next click or key anywhere on the page */
  React.useEffect(() => {
    const wake = () => player.current.wake();
    window.addEventListener('pointerdown', wake, true);
    window.addEventListener('keydown', wake, true);
    return () => { window.removeEventListener('pointerdown', wake, true); window.removeEventListener('keydown', wake, true); };
  }, []);
  /* scrubbing the timeline pauses, and stays paused */
  /* while scrubbing, the picture and the timecode follow each step the timeline tells (every frame); the rest of the
     editor, which renders whole each time, hears the time a few times a second, and once more as the scrub ends */
  const scrubTold = React.useRef(0);
  const scrubPreview = React.useCallback((ms: number) => {
    markExplicit();
    const wasPlaying = stopPlayback();
    const seconds = snapToFrame(ms) / 1000;
    const t = Math.max(0, Math.min(seconds, player.current.duration || seconds));
    player.current.seek(t);
    preview.current?.scrub(pictureAt(t));
    for (const fn of listeners.current) fn();
    const now = performance.now();
    if (wasPlaying || now - scrubTold.current > 100) { scrubTold.current = now; setTimeMs(t * 1000); }
  }, [pictureAt, stopPlayback]);
  const scrubCommit = React.useCallback((ms: number) => { stopPlayback(); seek(ms); }, [stopPlayback, seek]);
  const fullscreenScrubResume = React.useRef<{ playing: boolean; stopAt: number | null } | null>(null);
  const fullscreenScrubPreview = React.useCallback((ms: number) => {
    fullscreenScrubResume.current ??= { playing: player.current.playing || Boolean(playPending.current), stopAt: stopAtRef.current };
    scrubPreview(ms);
  }, [scrubPreview]);
  const fullscreenScrubCommit = React.useCallback((ms: number) => {
    const resume = fullscreenScrubResume.current;
    fullscreenScrubResume.current = null;
    const at = snapToFrame(ms);
    if (resume?.playing && at / 1000 < player.current.duration - 1e-3) {
      stopAtRef.current = resume.stopAt;
      startPlayback(at / 1000);
    } else seek(at);
  }, [seek, startPlayback]);
  /* Skimming shows a silent frame without moving the playback clock or the edit's playhead. */
  const skimPreview = React.useCallback((ms: number | null) => {
    if (player.current.playing || playPending.current || shuttleFrame.current) return;
    if (ms == null) preview.current?.seek(pictureAt(player.current.time()));
    else preview.current?.scrub(pictureAt(ms / 1000));
  }, [pictureAt]);

  /* a seek asked for past the film's end as it was (the end of a clip just put on): made once the film is that long */
  const seekWhenLonger = React.useRef<number | null>(null);
  /* A page that opened for the first time says its length, as the film's spans: many at once while the playhead is
     dragged over pages not opened yet. The timeline is laid out again (every clip: layoutTracks) once for those that
     come within a moment, not for each; what the film says of itself in full (onInfo) wins over those still waiting. */
  const spansSoon = React.useRef<{ spans: FilmInfo['spans']; timer: number } | null>(null);
  const dropSpansSoon = React.useCallback(() => {
    if (spansSoon.current) window.clearTimeout(spansSoon.current.timer);
    spansSoon.current = null;
  }, []);
  const onSpans = React.useCallback((next: FilmInfo['spans']) => {
    if (spansSoon.current) { spansSoon.current.spans = next; return; }
    const soon = { spans: next, timer: window.setTimeout(() => {
      if (spansSoon.current !== soon) return;
      spansSoon.current = null;
      setInfo((had) => (had ? { ...had, spans: soon.spans } : had));
    }, SPANS_SETTLE_MS) };
    spansSoon.current = soon;
  }, []);
  React.useEffect(() => dropSpansSoon, [dropSpansSoon]);
  const onInfo = React.useCallback((next: FilmInfo) => {
    dropSpansSoon();
    setInfo(next);
    if (loaded) player.current.load(new URL(loaded.folder).origin, next.sounds, next.duration);
    const want = seekWhenLonger.current;
    if (want != null && next.duration * 1000 >= want - 1) { seekWhenLonger.current = null; seek(want); }
  }, [loaded, seek, dropSpansSoon]);

  /* ── the timeline: film.html + where the preview placed each clip ── */
  const spans = React.useMemo(() => info?.spans ?? [], [info]);
  /* the Layers panel reads its tree again when film.html changes, when the preview drew the film anew (a page
     written: a layer pasted into it, or the agent's edit), and when a page that came on is shown (it is in the tree
     only once drawn; the picture says so, and nothing else is rebuilt for it) */
  const [pageShown, setPageShown] = React.useState(0);
  /* the picture drawn again (a reload) is told again whether its grades are left off */
  React.useEffect(() => { void preview.current?.stage?.('compare', { off: ungraded, split: null }); }, [ungraded, pageShown]);
  const layersKey = React.useMemo(() => ({}), [film.film, info, pageShown]); // eslint-disable-line react-hooks/exhaustive-deps
  /* a file's length draws a clip that plays to its end before the preview places it (a split's second half, a drop);
     a video file that is a sound alone (a song kept as an .mp4) is drawn as a sound */
  const mediaFacts = React.useMemo<MediaFacts>(() => new Map([...facts].map(([path, f]) => [path, {
    audio: f.audio, ...(f.durationMs ? { duration: f.durationMs / 1000 } : {}), ...(soundOnly(path, f) ? { soundOnly: true } : {}),
    ...(f.sounds && f.sounds > 1 ? { sounds: f.sounds } : {}),
  }])), [facts]);
  const factsRef = React.useRef(facts);
  factsRef.current = facts;
  React.useEffect(() => {
    probeMedia(layoutFilm?.tracks.flatMap((track) => track.clips.map((clip) => clip.src)) ?? []);
  }, [layoutFilm, probeMedia]);
  const [pendingDrops, setPendingDrops] = React.useState<PendingDrop[]>([]);
  /* the caption tracks' files, read: their cues are blocks of their rows (lib/caption-blocks) */
  const captionSrcs = React.useMemo(() => (layoutFilm?.tracks ?? []).flatMap((tr) => (tr.captions ? [tr.captions.src] : [])), [layoutFilm]);
  const cuesOf = useCaptionTracksOf(projectId, captionSrcs);
  const baseTracks = React.useMemo(() => (
    layoutFilm ? layoutTracks(filmShape(layoutFilm as unknown as FilmDoc, spans, mediaFacts, Boolean(previewError))) : []
  ), [layoutFilm, spans, mediaFacts, previewError]);
  // On first open, lay out the actual clips while the viewer decodes its
  // first frame. Keep edits, automatic tools and selection tied to the
  // committed revision. Later revisions still swap with their picture.
  const firstTracks = React.useMemo(() => withCueBlocks(baseTracks, cuesOf), [baseTracks, cuesOf]);
  const timelineTracks = React.useMemo<TimelineTrack[]>(() => {
    if (!film.film) return [];
    return pendingDrops.length ? withPendingBlocks(firstTracks, pendingDrops) : firstTracks;
  }, [film.film, firstTracks, pendingDrops]);
  const tracksRef = React.useRef(timelineTracks);
  tracksRef.current = timelineTracks;
  /* the clips' links (`data-link`, by clip id): clips sharing one are edited together (lib/timeline-edit) */
  const clipLinks = React.useMemo(() => pairedLinks(film.film?.tracks ?? []), [film.film]);
  const clipLinksRef = React.useRef(clipLinks);
  clipLinksRef.current = clipLinks;
  /** The timeline as an edit sees it now (lib/timeline-edit). */
  const editModel = React.useCallback(() => editModelOf(tracksRef.current, clipLinksRef.current), []);
  /** The main track (the lowest picture track), where the magnet acts: the inspector asks. */
  const mainTrack = React.useMemo(() => mainTrackOf(editModelOf(timelineTracks)), [timelineTracks]);
  /** How slow a clip can go without the magnet, with the clips linked to it (they take its speed too): the inspector asks. */
  const speedFloorOf = React.useCallback((block: TimelineBlock) => {
    if (!block.clipId) return 0;
    const model = editModel();
    return slowestSpeed(model, [block.clipId, ...linkedIds(model, [block.clipId]).filter((id) => id !== block.clipId)]);
  }, [editModel]);
  const blocksRef = React.useRef<readonly TimelineBlock[]>([]);
  blocksRef.current = React.useMemo(() => timelineTracks.flatMap((tr) => tr.blocks), [timelineTracks]);
  /* Until the first draw, use the duration already known for this revision or the length the timeline can read.
     If the preview fails, use the timeline's length without the stand-ins for clips that have no length. */
  const cachedDuration = !film.film && !previewError && layoutFilm && initial && (!candidate || candidate.rev === initial.rev)
    ? loaded?.project.duration ?? 0 : 0;
  const durationBlocks = film.film ? blocksRef.current : baseTracks.flatMap((track) => track.blocks);
  const totalMs = info && !previewError ? drawnMs : cachedDuration > 0.001 ? Math.round(cachedDuration * 1000)
    : durationBlocks.reduce((end, b) => (b.noLength || b.cue ? end : Math.max(end, Math.round(b.endMs))), 0);
  /* before the preview is up (a long film still loading), that reading is the film's length too: the playhead moves
     and plays at once, the picture and the sound join it as they come (see onInfo) */
  React.useEffect(() => {
    if (!info) player.current.duration = totalMs / 1000;
  }, [info, totalMs]);

  /*
   * ── Opened where it was left (lib/timeline-resume) ──
   * Read once. Decided once the film's length is known: taken back only for the same film and when nothing was asked
   * for first; else the opening fit at 0, as always. The timeline holds its opening fit until then ('wait'), and only
   * while a place is kept. The playhead is sought there, never played. Nothing is written until the timeline has
   * shown the opening (see onTimelineView), so a mount never writes 0 over the place.
   */
  const keptPlace = React.useMemo(() => readPlace(projectId), [projectId]);
  const resumeRef = React.useRef<ResumeView | null | 'wait'>('wait');
  if (resumeRef.current === 'wait') {
    resumeRef.current = decideResume({
      kept: keptPlace, filmMs: totalMs, final: Boolean(info) || Boolean(previewError), explicit: resumeExplicitRef.current,
    });
  }
  const resumeView = resumeRef.current;
  const resumeSought = React.useRef(false);
  React.useEffect(() => {
    if (!resumeView || resumeView === 'wait' || resumeSought.current) return;
    resumeSought.current = true;
    /* a seek made between the decision and here wins too */
    if (resumeExplicitRef.current || !(resumeView.ms > 0) || player.current.playing || playPending.current) return;
    resumingRef.current = true;
    try { seek(resumeView.ms); } finally { resumingRef.current = false; }
  }, [resumeView, seek]);
  const totalMsRef = React.useRef(totalMs);
  totalMsRef.current = totalMs;
  const placeViewRef = React.useRef<{ scrollMs: number; laneMs: number } | null>(null);
  const [placeKeeper] = React.useState(() => createPlaceKeeper((place) => writePlace(projectId, place)));
  /** The place now, as it is kept: the playhead, the timeline's view, the film's length. */
  const notePlace = React.useCallback(() => {
    const view = placeViewRef.current;
    if (!view) return;
    placeKeeper.note({ ms: timeRef.current, scrollMs: view.scrollMs, laneMs: view.laneMs, filmMs: totalMsRef.current });
  }, [placeKeeper]);
  /* the playhead once it rests (not each tick of playback), and the film's length after an edit */
  React.useEffect(() => { if (!playing) notePlace(); }, [timeMs, playing, totalMs, notePlace]);
  React.useEffect(() => {
    const hidden = () => { if (document.visibilityState === 'hidden') placeKeeper.flush(); };
    const flush = () => placeKeeper.flush();
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', hidden);
    /* unmounted (StrictMode's pretend one too): written now only once armed */
    return () => { window.removeEventListener('pagehide', flush); document.removeEventListener('visibilitychange', hidden); placeKeeper.flush(); };
  }, [placeKeeper]);

  /* ── the project's editor settings (`.promptcut/settings.json`): its frame rate, its tracks' names ── */
  const [settings, setSettings] = React.useState<ProjectSettings | null>(null);
  const trackHeights = React.useMemo(() => trackHeightsOf(settings?.trackHeights ?? [], film.film?.tracks ?? []), [settings?.trackHeights, film.film]);
  React.useEffect(() => {
    setSettings(null);
    void filmApi.settings(projectId).then(setSettings, () => setSettings({}));
    return projectEvents(projectId, (event) => {
      if (event.type !== 'plugin' || event.plugin !== 'autocut') return;
      const data = event.data as { type?: string; status?: string } | null;
      if (data?.type === 'run' && data.status === 'done') void filmApi.settings(projectId).then(setSettings, () => {});
    });
  }, [projectId]);
  const patchSettings = React.useCallback((patch: Parameters<typeof filmApi.patchSettings>[1]) =>
    filmApi.patchSettings(projectId, patch).then(setSettings, (e: Error) => { toast.showError(e.message); }), [projectId, toast]);
  /* the rate frames are counted in: the project's own, else that of the footage filling most of the film (else the
     project's other videos'), else 30 */
  const footageRate = React.useMemo(() => footageFps([
    ...timelineTracks.flatMap((tr) => tr.blocks).filter((b) => b.kind === 'video' && b.src).map((b) => ({ fps: facts.get(b.src!)?.fps, weight: b.endMs - b.startMs })),
    ...(rawListing?.files ?? []).filter((f) => f.kind === 'video').map((f) => facts.get(f.path)?.fps),
  ]), [timelineTracks, rawListing, facts]);
  const projectFps = settings?.fps ?? footageRate;
  /* stretches that play late, rendered in the background to play smoothly (editor/use-preview-renders) */
  const { renders: rendersOn, stats: statsOn } = usePreviewPrefs();
  /* the project's files as the film's pages are drawn from them: a change only to its covers (covers/, the cover design
     writing them) asks none of the timeline's pictures again and renders none of the film again */
  const [pageFilesTick, setPageFilesTick] = React.useState(0);
  React.useEffect(() => projectEvents(projectId, (event) => {
    if (event.type !== 'files' || (event.paths?.length && event.paths.every((path) => path.startsWith('covers/')))) return;
    setPageFilesTick((n) => n + 1);
  }), [projectId]);
  const previewRenders = usePreviewRenders({ projectId, folder, fps: exactRate(projectFps), playing: playing || preparingPlayback, on: rendersOn, film: film.film, files: pageFilesTick, preview, duration: totalMs / 1000 });
  /* Settings → Developer: how playing goes, in the viewer's corner, said about once a second */
  const showingStats = statsOn && playing;
  const [played, setPlayed] = React.useState<PlayedReport | null>(null);
  React.useEffect(() => { if (!showingStats) setPlayed(null); }, [showingStats]);
  const renderPreview = React.useCallback((clipId?: string) => {
    const range = rangeNowRef.current;
    const block = clipId ? blocksRef.current.find((b) => b.clipId === clipId) : blocksRef.current.find((b) => b.kind === 'video' && b.startMs <= player.current.time() * 1000 && b.endMs > player.current.time() * 1000);
    const a = range ? range.startMs / 1000 : block ? block.startMs / 1000 : Math.max(0, player.current.time());
    const b = range ? range.endMs / 1000 : block ? block.endMs / 1000 : Math.min(totalMs / 1000, a + 5);
    pause(); writePreviewPref('renders', true); previewRenders.request([[Math.max(0, a), Math.min(totalMs / 1000, b)]]);
  }, [previewRenders.request, totalMs, pause]);
  const visionPreview = { ...previewRenders, render: renderPreview };
  const onPlayed = React.useCallback((report: PlayedReport) => {
    previewRenders.onPlayed(report);
    if (showingStats) setPlayed(report);
  }, [previewRenders, showingStats]);
  React.useEffect(() => { setTimecodeFps(projectFps); }, [projectFps]);
  React.useEffect(() => () => setTimecodeFps(30), []);
  const frameRate = React.useMemo(() => ({ fps: projectFps, fromFootage: settings?.fps == null, onChange: (fps: number) => patchSettings({ fps }) }), [projectFps, settings, patchSettings]);

  /* selection, by clip id: a block's own id is its place, and that changes when it moves */
  const lockedSelection = React.useMemo(() => new Set(timelineTracks.filter((tr) => tr.locked)
    .flatMap((tr) => tr.blocks.map((b) => b.clipId ?? b.id))), [timelineTracks]);
  const lockedSelectionRef = React.useRef(lockedSelection);
  lockedSelectionRef.current = lockedSelection;
  const [storedSelectedKeys, writeSelectedKeys] = React.useState<readonly string[]>([]);
  const selectedKeys = React.useMemo(() => storedSelectedKeys.some((key) => lockedSelection.has(key))
    ? storedSelectedKeys.filter((key) => !lockedSelection.has(key)) : storedSelectedKeys, [lockedSelection, storedSelectedKeys]);
  const setSelectedKeys = React.useCallback((update: React.SetStateAction<readonly string[]>) => {
    writeSelectedKeys((keys) => {
      const next = typeof update === 'function' ? update(keys) : update;
      const locked = lockedSelectionRef.current;
      return next.some((key) => locked.has(key)) ? next.filter((key) => !locked.has(key)) : next;
    });
  }, []);
  React.useLayoutEffect(() => {
    if (selectedKeys !== storedSelectedKeys) writeSelectedKeys(selectedKeys);
  }, [selectedKeys, storedSelectedKeys]);
  const selectedKeysRef = React.useRef(selectedKeys);
  selectedKeysRef.current = selectedKeys;
  const selectedBlocks = React.useMemo(() => {
    const keys = new Set(selectedKeys);
    return blocksRef.current.filter((b) => keys.has(b.clipId ?? b.id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timelineTracks, selectedKeys]);
  const selectedIds = React.useMemo(() => selectedBlocks.map((b) => b.id), [selectedBlocks]);
  /* the clips of film.html among them: a caption track's cues are picked with them, and have their own inspector */
  const selectedClips = React.useMemo(() => selectedBlocks.filter((b) => !b.cue), [selectedBlocks]);
  /* the timeline's commands (⌘B, Q / W, ⌥← / →, its switches), for the keys bound here */
  const timelineCommands = React.useRef<TimelineCommands | null>(null);
  /**
   * The picture has the keyboard (the last press was on it; the inspector and the picture's own bars and menus keep
   * it): the arrow keys move what is in hand there. Anywhere else they move the playhead. The frame round what is in
   * hand is the only mark: a ring round the whole picture read as the picture being selected.
   */
  const [viewerFocus, setViewerFocus] = React.useState(false);
  React.useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const el = e.target as Element | null;
      if (el?.closest?.('[data-viewer-picture]')) { setViewerFocus(true); return; }
      if (el?.closest?.('[data-film-inspector], [role="menu"], [data-popover-panel]')) return;
      setViewerFocus(false);
    };
    window.addEventListener('pointerdown', onDown, true);
    return () => window.removeEventListener('pointerdown', onDown, true);
  }, []);

  /* ── layout ── */
  /* how the window is laid out is the shell's (shell/layout, shell/arrangement): it lays out the edit's blocks (the
     viewer, the layers, the inspector, the timeline) wherever the arrangement shown puts them, and the edit draws each
     into its place (InBlock). What the edit reads of where they are (`arrangement`): their places by id, the room they
     share where the panels are docked, and their boxes where they float. How each is drawn there (the timeline fitted
     to its tracks, the inspector left out of a narrow window while idle) is the edit's (editSizes below), told to the
     shell through the wiring (`blocks`). A block shown or hidden here is told with `openBlock` */
  const own = React.useMemo(() => {
    const places: Record<string, BlockPlace> = {}, free: Record<string, DockRect> = {};
    for (const block of arrangement.spec.blocks) {
      if (block.owner !== 'cut') continue;
      const place = arrangement.layout.blocks[block.key], box = arrangement.free?.[block.key];
      if (place) places[block.id] = place;
      if (box) free[block.id] = box;
    }
    return { places, free: arrangement.free ? free : null };
  }, [arrangement]);
  const timelineOpen = Boolean(own.places.timeline?.open);
  const inspectorOpen = Boolean(own.places.inspector?.open);
  const setLayersPaneOpen = React.useCallback((value: boolean) => openBlock('cut', 'layers', value), [openBlock]);
  const setInspectorOpen = React.useCallback((value: boolean) => openBlock('cut', 'inspector', value), [openBlock]);
  const layersPaneRef = React.useRef<HTMLDivElement | null>(null);
  const closeInspector = React.useCallback(() => setInspectorOpen(false), [setInspectorOpen]);
  const [chatTab, setChatTab] = React.useState<'settings' | 'chat'>('settings');
  const [pickedTransition, setPickedTransition] = React.useState<string | null>(null);
  /* a B-roll spot clicked on the timeline shows in the inspector (lib/spot-focus): open, nothing else selected */
  React.useEffect(() => onSpotFocus(() => {
    if (!focusedSpot()) return;
    setChatTab('settings');
    setPickedTransition(null);
    setSelectedKeys([]);
    setInspectorContent('selection');
    setInspectorOpen(true);
  }), [setInspectorOpen, setSelectedKeys]); // eslint-disable-line react-hooks/exhaustive-deps
  React.useEffect(() => () => focusSpot(null), [projectId]);
  React.useEffect(() => { if (selectedKeys.length) focusSpot(null); }, [selectedKeys]);
  /* the timeline fits its tracks (not taller than they need, up to 45% of the window) unless the person dragged it */
  const sizingTracks = film.film ? timelineTracks : baseTracks;
  const fitTimelineHeight = React.useRef<number>(TIMELINE_H);
  if (!pendingDrops.length) {
    const cap = Math.round(window.innerHeight * 0.45);
    fitTimelineHeight.current = Math.max(TIMELINE_H, Math.min(timelineFitHeight(sizingTracks), cap));
  }
  const timelineFit = fitTimelineHeight.current;
  const timelineMin = Math.max(MIN_DOCK_H, timelineMinimumHeight(sizingTracks, trackHeights));

  /* what is selected in the picture: a layer of a page, or a clip in hand */
  const [stageElement, setStageElement] = React.useState<StageElement | null>(null);
  React.useLayoutEffect(() => {
    if (stageElement?.clipLoc && anyLocked(film.film, [stageElement.clipLoc])) setStageElement(null);
  }, [film.film, stageElement]);
  /* the inspector's font menu: this project's fonts, for the page the layer in hand is in */
  const stageClipLoc = stageElement?.clipLoc;
  const fontScope = React.useMemo<FontScope>(() => {
    const src = stageClipLoc ? blocksRef.current.find((b) => b.loc === stageClipLoc)?.src : undefined;
    return { projectId, folder, page: src && filmSrcIsPage(src) ? src : null, tick: pageFilesTick };
  }, [projectId, folder, stageClipLoc, pageFilesTick, timelineTracks]);
  const stageElementRef = React.useRef(stageElement);
  stageElementRef.current = stageElement;
  /* the inspector shows a media file, or what is selected */
  const [pickedMedia, setPickedMedia] = React.useState<WorkspaceResource | null>(null);
  const dismissLibraryPreview = React.useRef<() => boolean>(() => false);
  const [libraryPreviewBar, setLibraryPreviewBar] = React.useState<HTMLDivElement | null>(null);
  const [libraryPreviewPicture, setLibraryPreviewPicture] = React.useState<HTMLDivElement | null>(null);
  /* the file picked is one of Saved (lib/saved): shown from there, and brought into the project when it is used */
  const [pickedSaved, setPickedSaved] = React.useState(false);
  /* the file picked is one of another project's media (the drawer's Projects): shown from there, copied in when used */
  const [pickedFrom, setPickedFrom] = React.useState<{ project: string; sources: MediaSources } | null>(null);
  /* what the inspector shows: the selection, the cues picked ('captions'), captions being made ('make-captions', the
     timeline's 字幕), or a file of the media */
  const [inspectorContent, setInspectorContent] = React.useState<'selection' | 'captions' | 'make-captions' | WorkspaceResource>('selection');
  const subs = useFilmSubtitles(projectId);
  /** Cues of a caption track picked (on its row, or on the picture): their look and words in the inspector. */
  const showCaptionLook = React.useCallback(() => {
    setSelectedKeys((keys) => keys.filter((k) => isCueClip(k)));
    setStageElement(null);
    setInspectorContent('captions');
    setInspectorOpen(true);
  }, []);
  const pickMedia = React.useCallback((file: WorkspaceResource | null) => {
    if (file) { dismissLibraryPreview.current(); pause(); }
    setPickedMedia(file);
    /* one of the project's, unless the Saved pane says otherwise right after (pickSaved), or another project's */
    setPickedSaved(false);
    setPickedFrom(null);
    if (file) { setInspectorContent(file); setInspectorOpen(true); }
    else setInspectorContent((c) => (typeof c === 'object' ? 'selection' : c));
  }, [pause]);
  /* Blank space anywhere in the workspace dismisses a source preview. Controls and selectable items handle their
     own presses, including the timeline, which also returns from preview on a clip click. */
  React.useEffect(() => {
    const interactive = [
      'button, a[href], input, select, textarea, [contenteditable], [draggable="true"]',
      '[role="button"], [role="tab"], [role="slider"], [role="treeitem"], [role="menu"], [role="listbox"], [role="dialog"]',
      '[data-media-key], [data-library-card], [data-library-audio], [data-library-voice], [data-asset-preview-control]',
      '[data-workspace-timeline], [data-popover-panel]',
    ].join(', ');
    const onDown = (event: PointerEvent) => {
      if (event.button !== 0 || !(event.target instanceof Element)) return;
      /* a source preview's own surface can be dragged onto the film, yet beside its picture it is blank space */
      const hit = event.target.closest(interactive);
      if (hit && !hit.matches('[data-source-drag]')) return;
      dismissLibraryPreview.current();
      if (pickedMedia) pickMedia(null);
    };
    window.addEventListener('pointerdown', onDown, true);
    return () => window.removeEventListener('pointerdown', onDown, true);
  }, [pickedMedia, pickMedia]);
  /* a caption's cues picked on the timeline are the picked cues of the caption inspector and the picture too, and
     those picked there are picked on the timeline (one selection, seen in three places) */
  const fromTimeline = React.useRef(false);
  const onTimelineSelected = React.useCallback((ids: readonly string[]) => {
    const members = new Set(ids);
    const picked = blocksRef.current.filter((b) => members.has(b.id) && !lockedSelectionRef.current.has(b.clipId ?? b.id));
    setSelectedKeys(picked.map((b) => b.clipId ?? b.id));
    setPickedTransition(null);
    const cues = picked.flatMap((b) => (b.cue ? [b.cue] : []));
    const src = cues[0]?.src;
    const next = src && cues.every((c) => c.src === src) ? { src, ids: new Set(cues.map((c) => c.id)) } : null;
    const now = captionSelectionNow();
    /* told only when it changes (the effect below then knows it came from here) */
    if (next?.src !== now?.src || next?.ids.size !== now?.ids.size || [...(next?.ids ?? [])].some((id) => !now?.ids.has(id))) {
      fromTimeline.current = true;
      setCaptionSelection(next);
    }
    if (picked.length) {
      setInspectorContent(cues.length === picked.length ? 'captions' : 'selection');
      setInspectorOpen(true);
      setStageElement((el) => (el && el.kind !== 'clip' ? null : el));
    }
  }, [setSelectedKeys]);
  const cuePick = useCaptionSelection();
  React.useEffect(() => {
    if (fromTimeline.current) { fromTimeline.current = false; return; }
    const cues = cuePick ? [...cuePick.ids].map((id) => cueClipId(cuePick.src, id)) : [];
    setSelectedKeys((keys) => {
      const next = [...keys.filter((k) => !isCueClip(k)), ...cues];
      return next.length === keys.length && next.every((k, i) => k === keys[i]) ? keys : next;
    });
  }, [cuePick]);
  /* a B-roll spot shown in it (lib/spot-focus) is something in hand: the inspector is not idle */
  const spotInHand = Boolean(useFocusedSpot());
  const inspectorIdle = inspectorContent === 'selection' && !stageElement && !selectedBlocks.length && !spotInHand && !pickedTransition;
  /* a file of the library in hand: its properties are asked for (the viewer's settings button) where the row is short,
     as they would take the library's place while it is being browsed */
  const inspectorFile = typeof inspectorContent === 'object';
  /* asked for by its button with nothing picked (the film's own settings) or a file in hand, where the row is short */
  const [inspectorAsked, setInspectorAsked] = React.useState(false);
  React.useEffect(() => { if (!inspectorOpen) setInspectorAsked(false); }, [inspectorOpen]);
  const filmRead = Boolean(layoutFilm);
  /* the app's chat column (apps/desktop), when it is shown and wide enough: what is picked is set up there, over the
     chat, so the tool open at the left (Effects, Text…) stays open while it is adjusted */
  const chatSide = useChatSide();
  /**
   * How the edit's blocks are drawn where the panels are docked, in `room` (the row's width beside the viewer, the
   * column's height; 0: not measured yet), with their places (by id) and, where the panels float, their boxes.
   */
  const editSizes = React.useCallback((room: BlockRoom, places: Readonly<Record<string, BlockPlace>>, free: Readonly<Partial<Record<string, DockRect>>> | null) => {
    const { width: rowWidth, height: colHeight } = room;
    /* a height the person dragged is theirs, as tall as the picture's minimum allows; until then the tracks' fit (not
       taller than they need, nor than 45% of the column) */
    const storedTimelineHeight = places.timeline?.size ?? null;
    const timelineHeight = storedTimelineHeight ?? timelineFit;
    const timelineTallest = colHeight ? Math.max(MIN_DOCK_H, colHeight - MIN_STAGE_H - DOCK_GAP) : Infinity;
    const timelineMinHeight = Math.min(timelineMin, timelineTallest);
    const preferredTimelineHeight = storedTimelineHeight !== null
      ? Math.min(timelineHeight ?? TIMELINE_H, timelineTallest)
      : colHeight
        ? Math.min(timelineHeight, timelineTallest, timelineFit + TIMELINE_SPARE, Math.max(MIN_DOCK_H, Math.round(colHeight * TIMELINE_SHARE)))
        : Math.min(timelineHeight ?? TIMELINE_H, timelineFit + TIMELINE_SPARE);
    const timelineShownHeight = Math.max(timelineMinHeight, preferredTimelineHeight);
    const rowNarrow = rowWidth > 0 && rowWidth < MIN_VIEWER + DEFAULT_INSPECTOR + 240;
    const inspectorWanted = places.inspector?.size ?? DEFAULT_INSPECTOR;
    /* the picture comes first. With the library's pane beside the work, the inspector is drawn in the library's place
       while something of the film is picked, and the library is back once nothing is: two panes beside the picture,
       never three. A file of the library in hand, or nothing picked, is shown there only when asked for */
    const beside = !free && rowWidth > 0 ? room.library : undefined;
    /* one rule, in a window of any size: while the library's pane is beside the work, the inspector is drawn in its
       place (never at the picture's other side there). Beside the picture only when the library is put away or is
       under the work */
    const inspectorShort = beside != null;
    const inspectorWants = Boolean(places.inspector?.open) && ((!inspectorIdle && !inspectorFile) || inspectorAsked);
    /* with the chat's column beside the work, the settings go there, and the library keeps its place */
    const inspectorInChat = inspectorShort && chatSide != null && inspectorWants;
    const inspectorOver = inspectorShort && chatSide == null && inspectorWants;
    const inspectorShown = inspectorShort ? inspectorOver : Boolean(places.inspector?.open) && (Boolean(free) || !(rowNarrow && inspectorIdle));
    /* beside the picture, the inspector narrows (to its least) before the viewer goes under a comfortable width */
    const viewerFloor = COMFORTABLE_VIEWER;
    const inspectorShownWidth = inspectorOver ? beside!.width
      : free?.inspector?.width ?? (rowWidth && inspectorShown ? Math.max(200, Math.min(inspectorWanted, Math.max(MIN_INSPECTOR, rowWidth - viewerFloor - 8), rowWidth - MIN_VIEWER - 8)) : inspectorWanted);
    const layersWidth = places.layers?.size ?? 240;
    const layersRoom = rowWidth - (inspectorShown && !inspectorOver ? inspectorShownWidth : 0) - MIN_VIEWER - 16;
    const layersShownWidth = free?.layers?.width ?? (rowWidth ? Math.min(layersWidth, layersRoom) : layersWidth);
    const layersFit = Boolean(free) || !rowWidth || layersShownWidth >= 180;
    const layersShown = Boolean(places.layers?.open) && layersFit;
    return {
      timelineShownHeight, timelineMinHeight, timelineShown: Boolean(places.timeline?.open) && filmRead, inspectorShown, inspectorShownWidth, inspectorOver, inspectorShort,
      inspectorInChat, layersWidth, layersShownWidth, layersFit, layersShown,
    };
  }, [timelineFit, timelineMin, inspectorIdle, inspectorFile, inspectorAsked, filmRead, chatSide]);
  const { inspectorShown: inspectorDocked, inspectorShownWidth: inspectorDockedWidth, inspectorShort, inspectorInChat, layersShownWidth, layersFit, layersShown } = editSizes(arrangement.room, own.places, own.free);
  /* in the chat's column: shown there (its Chat tab lets the chat be read meanwhile, the pick kept) */
  const inspectorShown = inspectorDocked || inspectorInChat;
  const inspectorShownWidth = inspectorInChat && chatSide ? chatSide.width : inspectorDockedWidth;
  /* something new picked: its settings come up, even after the chat was looked at */
  const pickKey = selectedKeys.join(',');
  React.useEffect(() => { setChatTab('settings'); }, [pickKey, inspectorContent]);
  /* the chat asked for from anywhere (a reference, a skill, a question: apps/desktop bridge) is looked at */
  React.useEffect(() => {
    const shown = () => setChatTab('chat');
    window.addEventListener('promptcut:chat-shown', shown);
    return () => window.removeEventListener('promptcut:chat-shown', shown);
  }, []);

  /* ── edits: the timeline's and the inspector's, turned into the server's operations by clip id ── */
  /* the picture's controls, set by FilmStageSelect (declared here: every edit asks it to write its arrow keys' first) */
  const stageControl = React.useRef<FilmStageControl | null>(null);
  /**
   * Every edit goes through here: what the arrow keys moved on the picture and is not written yet is written first, so
   * it is a step of its own before this one (and is never written after an undo, over it).
   */
  const filmEdit = film.edit;
  const filmRecord = film.record;
  /* A timeline edit can start with a caption preview and write before the film's own queue.
     Keep that interval visible, and include it in the revision used for export and history. */
  const pendingCues = React.useRef<Promise<string | null> | null>(null);
  const [savingCues, setSavingCues] = React.useState(false);
  const savedRevision = React.useCallback(async (timeSensitive = false) => {
    const shown = filmRef.current;
    if (await pendingCues.current) throw new Error('The edit could not be saved. Check the timeline before exporting.');
    const revision = await film.savedRevision();
    // A two-file undo can replace the timeline after the user picked exact times.
    // Keep their inputs for review instead of clipping them to the new end.
    if (timeSensitive && shown !== filmRef.current) throw new Error(t('plugin.cut.exportCenter.reviewTiming'));
    return revision;
  }, [film.savedRevision, t]);
  const edit = React.useCallback(async (ops: Op[], label?: string, quiet?: boolean, outside?: OutsideStep): Promise<string | null> => {
    stageControl.current?.flushPending();
    /* a text of the library put in without a box of its own would be laid out over the whole picture, its words in
       the middle of an empty page as big as the frame: it gets its catalog shape's box (libraryBox) */
    ops = ops.map((op) => {
      if (op.op !== 'insert') return op;
      const clip = op.clip as { src?: string; box?: unknown; size?: unknown } | undefined;
      if (!clip?.src || clip.box || clip.size || !isLibraryText(clip.src)) return op;
      const folder = /^saved\/promptcut\/text-([^/]+)\//.exec(currentLibraryPath(clip.src))?.[1] ?? '';
      const item = builtInItem(`${BUILT_IN}/text/${folder}`) ?? builtInItem(`${BUILT_IN}/${TEXT_COMPONENT}`);
      const box = libraryBox(item ?? { w: 1600, h: 260, fit: 0.14 }, stageRef.current ?? { w: 1920, h: 1080 });
      return box ? { ...op, clip: { ...op.clip, box, size: { w: box.w, h: box.h } } as never } : op;
    });
    /* the caption tracks' cues are clips of the timeline (lib/caption-blocks): what an edit does to them is written to
       their files first, and is one undo step with what it does to film.html */
    const current = filmRef.current;
    if (film.historyPending()) return 'Wait for Undo or Redo to finish saving.';
    if (pendingCues.current) return 'Wait for the caption edit to finish.';
    if (!current || outside || !current.tracks.some((tr) => tr.captions)) return filmEdit(ops, label, quiet, outside);
    const split = cueEditOf(current as never, ops, (src) => captionTrackNow(projectId, src), copiedCues.current);
    if (!split) return t('plugin.cut.captionTrack.onlyCues');
    const follow = split.follow && readTimelinePrefs().linkage;
    if (!follow && !split.files.length) return filmEdit(split.ops, label, quiet);
    // A file watcher can reload the identical film during a slow caption save.
    // Only an actual edit invalidates the planned operations.
    const conflict = 'Review the changed timeline before retrying.';
    const timelineChanged = () => filmRef.current !== current && !alike(filmRef.current, current);
    const save = async () => {
      if (follow) {
        const problem = await followCaptionEdits(projectId, split);
        if (problem) return problem;
        if (timelineChanged()) return conflict;
      }
      const cues = split.files.length ? await writeCaptionTracksWith(projectId, split.files) : null;
      if (typeof cues === 'string') return cues;
      const followSelection = () => {
        const sel = captionSelectionNow();
        if (!sel || !split.moved?.length) return;
        const picked = [...sel.ids].map((id) => split.moved!.find((c) => c.from === cueClipId(sel.src, id)) ?? { src: sel.src, id });
        const src = picked[0]?.src;
        setCaptionSelection(src && picked.every((c) => c.src === src) ? { src, ids: new Set(picked.map((c) => c.id)) } : null);
      };
      /* Empty caption tracks remain available for another caption or a drag back onto them. Removing a whole track is
         explicit (the track's menu), rather than a side effect of moving or deleting its last cue. */
      const filmOps = split.ops;
      if (!filmOps.length) {
        if (cues) filmRecord(label ?? 'plugin.cut.history.stepEdit', cues);
        followSelection();
        return null;
      }
      const why = timelineChanged() ? conflict
        : await filmEdit(filmOps, label, quiet, cues ?? undefined);
      if (why && cues) {
        const rollback = await cues.undo();
        if (rollback) return 'Check the caption track before retrying. ' + rollback;
      }
      if (!why) followSelection();
      return why;
    };
    setSavingCues(true);
    pendingCues.current = save();
    try { return await pendingCues.current; }
    finally { pendingCues.current = null; setSavingCues(false); }
  }, [filmEdit, filmRecord, film.historyPending, projectId, t]);
  /** `quiet`: the caller shows why an edit was refused itself (the inspector does, beside its field) */
  const editBlocks = React.useCallback((given: ClipEdit[], quiet = false): Promise<string | null> => {
    const current = filmRef.current;
    /* a box changed (on the picture, by its fields) while its position, scale or rotation moves: a keyframe at the
       playhead for those, as an animation editor keys a value changed with its stopwatch on (lib/motion-keys keyedBox);
       an edit that writes the clip's keyframes itself is taken as it is */
    const asked = given.flatMap((e): ClipEdit[] => {
      if (e.prop !== 'box' || !e.value || given.some((o) => o.loc === e.loc && o.prop === 'motion')) return [e];
      const id = clipIdAt(current, e.loc);
      const clip = id ? current?.tracks.flatMap((tr) => tr.clips).find((c) => c.id === id) : null;
      const block = blocksRef.current.find((bl) => bl.clipId === id);
      if (!clip || !block?.size) return [e];
      const local = (timeRef.current - block.startMs) / 1000;
      if (local < 0 || local > (block.endMs - block.startMs) / 1000) return [e];
      const motion = readMotion(clip as { id: string; style?: string }, current?.keyframes);
      const keyed = keyedBox((clip.box ?? {}) as Record<string, number>, e.value as Record<string, number>, block.size, motion, local, 1 / Math.max(1, projectFps));
      if (!keyed) return [e];
      return [{ loc: e.loc, prop: 'box', value: Object.keys(keyed.box).length ? keyed.box as Record<string, number> : null }, { loc: e.loc, prop: 'motion', value: keyed.motion as unknown as Record<string, unknown> }];
    });
    /* a locked track is the person's: nothing on it changes, whichever way the edit came (the picture, the inspector) */
    if (lockedEdits(asked, current).length) return Promise.resolve(t('plugin.cut.timeline.trackLocked'));
    const edits = apartOnTracks(asked, blocksRef.current);
    const mapped = edits.map((e) => ({ clip: clipIdAt(current, e.loc), prop: e.prop, value: e.value }));
    if (mapped.some((e) => !e.clip)) return Promise.resolve(t('plugin.cut.timeline.editFail'));
    return edit([{ op: 'props', edits: mapped as { clip: string; prop: string; value: never }[] }], editStepLabel(edits, tracksRef.current), quiet);
  }, [edit, t, projectFps]);
  /* the one clip in hand, whose keyframes the picture shows it at (lib/motion-keys) */
  const motionBlock = selectedBlocks.length === 1 && selectedBlocks[0]!.clipId && selectedBlocks[0]!.loc ? selectedBlocks[0]! : null;
  /* the film's clips by id: the timeline asks of each of its blocks as it draws, hundreds of them */
  const filmClipById = React.useMemo(() => new Map((film.film?.tracks ?? []).flatMap((tr) => tr.clips.map((c) => [c.id, c] as const))), [film.film]);
  const motionOfBlock = React.useCallback((block: TimelineBlock | null): Motion => {
    const clip = block?.clipId ? filmClipById.get(block.clipId) : null;
    return clip ? readMotion(clip as { id: string; style?: string }, film.film?.keyframes) : {};
  }, [film.film, filmClipById]);
  /* where a clip's keyframes have its picture at the playhead: its frame on the picture is drawn there */
  const blockByClip = React.useMemo(() => {
    const index = new Map<string, TimelineBlock>();
    for (const track of timelineTracks) for (const block of track.blocks) {
      if (block.clipId && !index.has(block.clipId)) index.set(block.clipId, block);
    }
    return index;
  }, [timelineTracks]);
  const poseOf = React.useCallback((clipId: string) => {
    const block = blockByClip.get(clipId);
    if (!block) return null;
    const local = Math.min(Math.max((timeRef.current - block.startMs) / 1000, 0), (block.endMs - block.startMs) / 1000);
    const style = (filmClipById.get(clipId) as { style?: string } | undefined)?.style ?? '';
    const still = (p: 'ax' | 'ay') => { const n = Number.parseFloat(declared(style, `--fx-${p}`) ?? ''); return Number.isFinite(n) ? n : 0; };
    return poseAt(motionOfBlock(block), local, { ax: still('ax'), ay: still('ay') });
  }, [motionOfBlock, filmClipById, blockByClip]);
  const stagePoseKey = motionBlock?.clipId && !playing ? JSON.stringify(poseOf(motionBlock.clipId)) : '';
  /* ── what other plugins read of Cut and add to it (extend/: its plug-in points), each drawn while its plugin is on ── */
  const pluginsOn = usePluginsOn(projectId);
  const cutClips = React.useMemo<CutClip[]>(() => selectedClips.flatMap((b) => {
    const clip = b.clipId ? filmClipById.get(b.clipId) : undefined;
    const kind = clip ? (clip.sound ? 'sound' : filmSrcKind(clip.src)) : null;
    return clip && kind ? [{ id: clip.id, kind, src: clip.src, startMs: b.startMs, endMs: b.endMs }] : [];
  }), [selectedClips, filmClipById]);
  const cutState = React.useMemo<CutState>(() => ({ projectId, clips: cutClips, film: film.film ?? null, timeMs }), [projectId, cutClips, film.film, timeMs]);
  const cutEdit = React.useCallback((changes: readonly CutChange[]): Promise<string | null> => {
    const asked = changes.map((c) => ({ loc: blocksRef.current.find((b) => b.clipId === c.clip)?.loc, prop: c.prop, value: c.value }));
    if (!asked.length || asked.some((c) => !c.loc || typeof c.prop !== 'string' || !c.prop)) return Promise.resolve(t('plugin.cut.timeline.editFail'));
    return editBlocks(asked as ClipEdit[]);
  }, [editBlocks, t]);
  React.useEffect(() => { publishCut(cutState, { edit: cutEdit, seek }); }, [cutState, cutEdit, seek]);
  React.useEffect(() => () => publishCut(null, null), []);
  const cutLanguage = useLanguage();
  const sectionsAdded = useAdded(cut.inspector, pluginsOn);
  /* the inspector's tabs plugins added, for the clips in hand (none in hand: none) */
  const addedTabs = React.useMemo<AddedTab[]>(() => (cutClips.length ? sectionsAdded.filter((s) => {
    try { return s.when ? s.when(cutClips) : true; } catch { return false; }
  }).map((s) => ({ key: `${s.plugin}:${s.id}`, label: wordsIn(s.title, cutLanguage), content: <PluginBoundary plugin={s.plugin}><s.Section cut={cutState} /></PluginBoundary> })) : []), [sectionsAdded, cutClips, cutState, cutLanguage]);
  const lanesAdded = useAdded(cut.lanes, pluginsOn);
  /* rows plugins added under the track of the one clip in hand */
  const clipLanes = React.useMemo<ClipLanes | null>(() => {
    const clip = cutClips.length === 1 ? cutClips[0]! : null;
    const lanes = clip ? lanesAdded.filter((l) => { try { return l.when ? l.when(clip) : true; } catch { return false; } }) : [];
    if (!clip || !lanes.length) return null;
    return {
      clipId: clip.id,
      height: lanes.reduce((h, l) => h + l.height, 0),
      heads: lanes.map((l) => (
        <div key={`${l.plugin}:${l.id}`} style={{ height: l.height }} className="overflow-hidden" data-plugin-lane-head={`${l.plugin}:${l.id}`}>
          <PluginBoundary plugin={l.plugin}><l.Head cut={cutState} clip={clip} /></PluginBoundary>
        </div>
      )),
      body: (pxPerMs: number) => (
        <div className="absolute top-0" style={{ left: clip.startMs * pxPerMs, width: Math.max(2, (clip.endMs - clip.startMs) * pxPerMs) }}>
          {lanes.map((l) => (
            <div key={`${l.plugin}:${l.id}`} style={{ height: l.height }} className="relative overflow-hidden" data-plugin-lane={`${l.plugin}:${l.id}`}>
              <PluginBoundary plugin={l.plugin}><l.Body cut={cutState} clip={clip} pxPerMs={pxPerMs} /></PluginBoundary>
            </div>
          ))}
        </div>
      ),
    };
  }, [cutClips, lanesAdded, cutState]);
  /** An edit the timeline planned (lib/timeline-edit), as it planned it: one write, one undo step. */
  /* a template's clip made longer or shorter on the timeline: its film retimed first (set where its films are read) */
  const retimeRef = React.useRef<(ops: Op[]) => Promise<Op[]>>(async (ops) => ops);
  const editOps = React.useCallback((ops: Op[], label: string) => retimeRef.current(ops).then((next) => edit(next, label)), [edit]);

  /* ── a clip's attributes copied onto others (lib/clip-attrs, ⌘⇧C / ⌘⇧V) ── */
  const [copiedAttrs, setCopiedAttrs] = React.useState<CopiedAttrs | null>(null);
  const [pasteAttrsOpen, setPasteAttrsOpen] = React.useState(false);
  const filmClipOf = React.useCallback((id: string) => filmRef.current?.tracks.flatMap((tr) => tr.clips).find((c) => c.id === id) ?? null, []);
  const copyAttrs = React.useCallback((blocks: readonly TimelineBlock[]) => {
    const clip = blocks.map((b) => (b.clipId ? filmClipOf(b.clipId) : null)).find(Boolean);
    if (!clip) { toast.show(t('plugin.cut.clipAttrs.selectFirst')); return; }
    setCopiedAttrs(attrsOf(clip));
    toast.show(t('plugin.cut.clipAttrs.copied'));
  }, [filmClipOf, toast, t]);
  const askPasteAttrs = React.useCallback((blocks: readonly TimelineBlock[]) => {
    if (!copiedAttrs) { toast.show(t('plugin.cut.clipAttrs.nothing')); return; }
    if (!blocks.some((b) => b.clipId && b.loc)) { toast.show(t('plugin.cut.clipAttrs.selectFirst')); return; }
    setPasteAttrsOpen(true);
  }, [copiedAttrs, toast, t]);
  const doPasteAttrs = React.useCallback((groups: ReadonlySet<AttrGroup>) => {
    setPasteAttrsOpen(false);
    if (!copiedAttrs) return;
    const targets = selectedClips.flatMap((b) => {
      const clip = b.clipId && b.loc ? filmClipOf(b.clipId) : null;
      return clip ? [{ loc: b.loc!, clip, lengthS: (b.endMs - b.startMs) / 1000 }] : [];
    });
    const edits = pasteAttrs(copiedAttrs, groups, targets);
    if (edits.length) void editBlocks(edits).then((err) => { if (err) toast.showError(err); });
  }, [copiedAttrs, selectedClips, filmClipOf, editBlocks, toast]);

  /* ── fades and transitions: each clip's fades (its `overrides`' own entry), and the transitions they make ── */
  const clipFades = React.useMemo(() => new Map<string, FadeMs>((film.film?.tracks ?? []).flatMap((tr) => tr.clips.flatMap((c) => {
    const fade = fadeMsOf(c);
    return fade[0] > 0 || fade[1] > 0 ? [[c.id, fade] as const] : [];
  }))), [film.film]);
  /** What a transition's plan needs of each clip: picture or sound, its fades, whether it is the white page. */
  const clipFacts = React.useMemo(() => {
    const facts = new Map<string, ClipFacts>();
    for (const tr of film.film?.tracks ?? []) {
      for (const c of tr.clips) {
        const moveIn = cutMovesOn(c.style).in;
        const src = c.src.split('#')[0]!;
        facts.set(c.id, {
          /* a <video> of a sound alone (a song kept as an .mp4) is a sound */
          picture: filmClipKind(c) !== 'audio' && !mediaFacts.get(c.src)?.soundOnly, fade: fadeMsOf(c), src,
          ...(src === WHITE_SRC || WHITE_SAVED_SRC.test(currentLibraryPath(src)) ? { white: true } : {}),
          ...(moveIn ? { moveIn: { slug: moveIn.slug, ms: Math.round(moveIn.secs * 1000) } } : {}),
        });
      }
    }
    return (id: string) => facts.get(id);
  }, [film.film, mediaFacts]);
  /* a move is called by its library transition's name */
  const moveLanguage = useLanguage();
  /* the library's transitions made of a clip's own way out and the next one's way in, by their presets' names */
  const cutPresets = React.useMemo(() => {
    const byName = new Map<string, LibraryItem>();
    for (const item of libraryIndex?.items ?? []) {
      if (item.cat !== 'transition' || item.kind !== 'motion' || item.lap) continue;
      for (const p of Object.values(item.motion ?? {})) if (p?.name && !byName.has(p.name)) byName.set(p.name, item);
    }
    return byName;
  }, [libraryIndex]);
  const filmTransitions = React.useMemo(() => {
    const model = editModelOf(timelineTracks, clipLinks);
    const found = findTransitions(model, clipFacts).map((tr) => {
      const item = tr.move ? itemByCid(`transition/move-${tr.move}`) ?? builtInItem(`${BUILT_IN}/transitions/move-${tr.move}`) ?? builtInItem(`${BUILT_IN}/motions/move-${tr.move}`) : null;
      return item ? { ...tr, label: nameOf(item.name, moveLanguage) } : tr;
    });
    const styles = new Map((film.film?.tracks ?? []).flatMap((tr) => tr.clips.map((c) => [c.id, c.style] as const)));
    const taken = new Set(found.flatMap((tr) => [tr.a, tr.b]));
    const fixed = presetCuts(model, (id) => presetsOn(styles.get(id)), (name) => cutPresets.has(name))
      .filter((tr) => !taken.has(tr.a) || !taken.has(tr.b))
      .map((tr) => { const item = cutPresets.get(tr.move ?? ''); return item ? { ...tr, label: nameOf(item.name, moveLanguage) } : tr; });
    return [...found, ...fixed];
  }, [timelineTracks, clipLinks, clipFacts, moveLanguage, film.film, cutPresets]);
  /* the heads of transitions on one track folded away on the timeline: each shown by its mark on the main track */
  const foldedHeads = React.useMemo(() => headsOf(editModelOf(timelineTracks, clipLinks), filmTransitions), [timelineTracks, clipLinks, filmTransitions]);
  const pickTransition = React.useCallback((key: string | null) => {
    setPickedTransition(key);
    if (key) {
      focusSpot(null);
      setChatTab('settings');
      setSelectedKeys([]);
      setInspectorContent('selection');
      setInspectorOpen(true);
    }
  }, []);
  const pickedTr = filmTransitions.find((x) => x.key === pickedTransition) ?? null;
  React.useEffect(() => {
    if (pickedTransition && !pickedTr) setPickedTransition(null);
  }, [pickedTransition, pickedTr]);
  /**
   * A transition put on a cut, made longer or shorter, or taken away (lib/transitions): planned on the timeline as it
   * is (on the main track with the magnet what follows an overlap closes up, linked clips along), one write and one
   * undo step. The menus put on fades only; other transitions are an agent's to write.
   */
  const askTransition = React.useCallback(async (ask: TransitionAsk): Promise<string | null> => {
    const model = editModel();
    /* the magnet acts on the main track: there an overlap closes up what follows, no gap opens after it */
    const cutClip = ask.kind === 'add' ? ask.cut.a : filmTransitions.find((x) => x.key === ask.key)?.a;
    const cutTrack = model.find((tr) => tr.clips.some((c) => c.id === cutClip))?.index;
    const { magnet, linkage } = switchesOf(readTimelinePrefs());
    const opts = { ripple: magnetOn(model, cutTrack, magnet), linkage, linked: true, whiteSrc: WHITE_SRC };
    let plan: TransitionPlan;
    let label: string;
    /* a dip to white stands on its white page: in the project before the clip that plays it */
    if (ask.kind === 'add' && ask.type === 'dip-white') {
      try { await filmApi.transitionPage(projectId, 'white', WHITE_PAGE); } catch (e) { return e instanceof Error ? e.message : String(e); }
    }
    if (ask.kind === 'add') {
      /* the default length, on the frame grid */
      const frame = frameMs(1);
      /* a move as long as the library has it */
      const ms = ask.move ? ask.move.in.secs * 1000 : TRANSITION_MS;
      plan = planTransition(model, clipFacts, ask.type, ask.cut, ask.durationMs ?? Math.round(ms / frame) * frame, opts);
      label = 'plugin.cut.history.stepTransition';
    } else {
      const tr = filmTransitions.find((x) => x.key === ask.key);
      if (!tr) return t('plugin.cut.transitions.none');
      /* one of the clips' own ways out and in (presetCuts): taken off them; its length is the library's */
      if (tr.fixed) {
        if (ask.kind !== 'remove') return null;
        const edits = ([[tr.a, 'out'], [tr.b, 'in']] as const).flatMap(([id, slot]) => {
          const was = filmClipOf(id)?.style ?? '';
          const next = withPreset(was, slot, null);
          return next !== was ? [{ clip: id, prop: 'style', value: next || null }] : [];
        });
        return edits.length ? edit([{ op: 'props', edits } as Op], 'plugin.cut.history.stepTransitionRemove') : null;
      }
      plan = ask.kind === 'remove' ? planRemoveTransition(model, clipFacts, tr, opts) : planResizeTransition(model, clipFacts, tr, ask.durationMs, opts);
      label = ask.kind === 'remove' ? 'plugin.cut.history.stepTransitionRemove' : 'plugin.cut.history.stepTransitionResize';
    }
    if ('error' in plan) return t(plan.error === 'locked' ? 'plugin.cut.transitions.locked' : plan.error === 'short' ? 'plugin.cut.transitions.short' : 'plugin.cut.transitions.none');
    /* the clips' ways in and out, in the same write: a shot cut for a transition on one track, its head keeping its way
       in and its rest its ways out (lib/clip-presets headStyle, restStyle), whole again when it is taken off; a move's
       two halves (withCutMove) put on, made as long as the overlap now, or taken off */
    const styles: { clip: string; prop: string; value: string | null }[] = [];
    const styleOf = (id: string) => filmClipOf(id)?.style ?? '';
    const restyle = (id: string, value: string, was = styleOf(id)) => { if (value !== was) styles.push({ clip: id, prop: 'style', value: value || null }); };
    const secs = (plan.lapMs ?? 0) / 1000;
    const half = (style: string, edge: 'in' | 'out', p: { name: string; ease: string } | undefined) => withCutMove(style, edge, p && secs > 0 ? { name: p.name, secs, ease: p.ease } : null);
    const keyframes: Op[] = [];
    if (ask.kind === 'add') {
      const cutFor = new Set((plan.pieces ?? []).map((p) => p.head));
      for (const p of plan.pieces ?? []) restyle(p.rest, restStyle(styleOf(p.head)), styleOf(p.head));
      const out = plan.replaced?.a ?? ask.cut.a;
      const into = plan.replaced?.b ?? ask.cut.b;
      if (out) restyle(out, half(styleOf(out), 'out', ask.move?.out));
      if (into) {
        // Removing an overlap rejoins the incoming clip. Keep its outgoing animation.
        const rest = plan.replaced && plan.lapMs == null
          ? filmTransitions.find(tr => tr.a === out && tr.b === into)?.rest : undefined;
        const style = rest ? joinedStyle(styleOf(into), styleOf(rest)) : styleOf(into);
        restyle(into, half(cutFor.has(into) ? headStyle(style) : style, 'in', ask.move?.in));
      }
      for (const id of cutFor) if (id !== into) restyle(id, headStyle(styleOf(id)));
      if (ask.move) keyframes.push({ op: 'keyframes', set: Object.fromEntries(Object.values(ask.move).map((p) => [p.name, p.body])) } as Op);
    } else {
      const tr = filmTransitions.find((x) => x.key === ask.key);
      if (tr && ask.kind === 'remove') {
        restyle(tr.a, withCutMove(styleOf(tr.a), 'out', null));
        restyle(tr.b, tr.rest ? joinedStyle(styleOf(tr.b), styleOf(tr.rest)) : withCutMove(styleOf(tr.b), 'in', null));
      } else if (tr?.kind === 'move') {
        restyle(tr.a, half(styleOf(tr.a), 'out', cutMovesOn(styleOf(tr.a)).out));
        restyle(tr.b, half(styleOf(tr.b), 'in', cutMovesOn(styleOf(tr.b)).in));
      }
    }
    const ops = [...plan.ops, ...keyframes, ...(styles.length ? [{ op: 'props', edits: styles } as Op] : [])];
    return ops.length ? edit(ops, label) : null;
  }, [editModel, clipFacts, filmTransitions, filmClipOf, edit, t, projectId]);
  /**
   * The inspector's edits (its refusals it says beside its field). A new speed goes to the clips linked to the clip
   * too. On the main track with the magnet (the timeline's switch) a speed or a length that makes the clip longer or
   * shorter pushes or pulls what follows, as a ripple trim does; elsewhere a speed too slow to fit before the next clip
   * is refused, and the inspector says why. With linkage what rides on the main track stays on its footage.
   */
  /**
   * A line of words' motion played on the picture, so a change to it is seen: its way in from its start, its way out to
   * its end, a couple of rounds of its loop from the playhead. A moment after it was written (the picture has it then).
   */
  const playTextMotion = React.useCallback((clipId: string, slot: 'in' | 'loop' | 'out') => {
    window.setTimeout(() => {
      const b = blocksRef.current.find((x) => x.clipId === clipId);
      const at = b?.loc ? parseFilmDocLoc(b.loc) : null;
      if (!b || !at) return;
      const vars = textVars(filmRef.current?.tracks[at.track]?.clips[at.clip]?.overrides as unknown[] | undefined);
      const ms = (key: string) => (Number.parseFloat(vars[key] ?? '') || 0.5) * 1000;
      if (slot === 'in') playRange({ startMs: b.startMs, endMs: Math.min(b.endMs, b.startMs + ms('--in-time') + 400) });
      else if (slot === 'out') playRange({ startMs: Math.max(b.startMs, b.endMs - ms('--out-time') - 400), endMs: b.endMs });
      else {
        const from = Math.min(Math.max(b.startMs, timeRef.current), b.endMs - 100);
        playRange({ startMs: from, endMs: Math.min(b.endMs, from + 2 * ms('--loop-time')) });
      }
    }, 150);
  }, [playRange]);
  /** A clip's animation played on the picture once put on, as a line of words' is: its way in, its way out, its loop. */
  const playClipMotion = React.useCallback((clipId: string, slot: PresetSlot, secs: number) => {
    window.setTimeout(() => {
      const b = blocksRef.current.find((x) => x.clipId === clipId);
      if (!b) return;
      const ms = secs * 1000;
      if (slot === 'in') playRange({ startMs: b.startMs, endMs: Math.min(b.endMs, b.startMs + ms + 400) });
      else if (slot === 'out') playRange({ startMs: Math.max(b.startMs, b.endMs - ms - 400), endMs: b.endMs });
      else {
        const from = Math.min(Math.max(b.startMs, timeRef.current), b.endMs - 100);
        playRange({ startMs: from, endMs: Math.min(b.endMs, from + Math.max(2 * ms, 1500)) });
      }
    }, 150);
  }, [playRange]);
  const editClips = React.useCallback(async (edits: ClipEdit[]): Promise<string | null> => {
    const [one] = edits;
    const block = one && edits.length === 1 ? blocksRef.current.find((b) => b.loc === one.loc) : undefined;
    if (block?.loc && lockedEdits(edits, filmRef.current).length) return t('plugin.cut.timeline.trackLocked');
    /* a line of words given new words or a new look: its box stays its words (FilmStageControl fitText), in one edit */
    if (block?.loc && one!.prop === 'overrides' && isTextClip(block.src ?? '')) {
      const fitted = await stageControl.current?.fitText(block.loc, (one!.value ?? []) as unknown as unknown[]);
      if (fitted) {
        const failed = await editBlocks(fitted as unknown as ClipEdit[], true);
        if (failed) void stageControl.current?.fitText(block.loc, null);
        return failed;
      }
    }
    const model = editModel();
    const prefs = readTimelinePrefs();
    const switches = switchesOf(prefs);
    /* the magnet acts on the main track alone: a clip on it, or one linked to a clip on it (a cut's sound under its picture) */
    const trackOfClip = (id: string | undefined) => model.find((tr) => tr.clips.some((c) => c.id === id))?.index;
    const magnet = Boolean(block?.clipId) && [block!.clipId!, ...linkedIds(model, [block!.clipId!])].some((id) => magnetOn(model, trackOfClip(id), prefs.magnet));
    const tailProp = block?.reverse ? 'start' : 'end';
    if (!block?.clipId || (one!.prop !== 'speed' && one!.prop !== 'at' && !(one!.prop === tailProp && magnet))) return editBlocks(edits, true);
    const ids = [block.clipId, ...linkedIds(model, [block.clipId]).filter((id) => id !== block.clipId)];
    if (linkedTrackLocked(model, ids)) return Promise.resolve(t('plugin.cut.timeline.linkedLocked'));
    if (one!.prop === 'at') {
      /* a start typed in: the clip (and those linked to it) moves as a drag would: on the main track with the magnet
         it goes in at the insert point there; elsewhere it lands there, or on a new track beside its own when that
         time is taken. Nothing there is cut */
      const startMs = Number(one!.value) * 1000 + (block.anchor?.parentStartMs ?? 0);
      if (!Number.isFinite(startMs)) return Promise.resolve(t('plugin.cut.timeline.editFail'));
      const plan = planMove(model, { ids, deltaMs: startMs - block.startMs, pointerMs: startMs, mode: 'place', ...switches });
      if (!plan) return Promise.resolve(t('plugin.cut.timeline.trackLocked'));
      return plan.ops.length ? edit(plan.ops, clipStep('plugin.cut.history.stepMoved', [block.clipId]), true) : Promise.resolve(null);
    }
    if (one!.prop === 'speed') {
      const speed = typeof one!.value === 'number' ? one!.value : 1;
      const plan = planSpeed(model, ids, speed, { ripple: magnet, ...switches });
      if (plan.slowest != null) return Promise.resolve(t('plugin.cut.inspector.speedTooSlow').replace('{n}', String(plan.slowest)));
      return plan.ops.length ? edit(plan.ops, `history.stepSpeed|${block.clipId}`, true) : Promise.resolve(null);
    }
    /* a new length, with the magnet: a ripple trim of the tail by the difference (source seconds over the speed) */
    const k = block.anchor?.trimFrom != null && block.speed ? block.speed : 1;
    const deltaMs = ((Number(one!.value) - Number(one!.from ?? one!.value)) * (block.reverse ? -1000 : 1000)) / k;
    const plan = planRippleTrim(model, ids, 'end', deltaMs, switches);
    return plan.ops.length ? edit(plan.ops, `history.stepRippleTrimmed|${block.clipId}`, true) : Promise.resolve(null);
  }, [editBlocks, editModel, edit, t]);
  /**
   * Several clips' speed, for the inspector (lib/clip-retime planSpeeds): one speed for every video and sound among
   * them and the clips linked to them, in one write. With the magnet, when one of them is on the main track, what
   * follows on their tracks moves (as one clip's speed does there); else each run of them keeps its start and the
   * speed goes no slower than fits.
   */
  const manySpeedOf = React.useCallback((blocks: readonly TimelineBlock[]): ManySpeed | null => {
    const picked = blocks.filter((b) => b.clipId && canChangeSpeed(b));
    if (!picked.length) return null;
    const model = editModel();
    const speedable = new Set(blocksRef.current.filter((b) => b.clipId && canChangeSpeed(b)).map((b) => b.clipId!));
    const ids = linkedIds(model, picked.map((b) => b.clipId!)).filter((id) => speedable.has(id));
    const idSet = new Set(ids);
    const prefs = readTimelinePrefs();
    const switches = switchesOf(prefs);
    const main = mainTrackOf(model);
    const ripple = prefs.magnet && model.some((tr) => tr.index === main && !tr.locked && tr.clips.some((c) => idSet.has(c.id)));
    const first = picked[0]!.speed ?? 1;
    /* how long they last together, first start to last end: now, and at a speed */
    const inHand = model.flatMap((tr) => (tr.locked ? [] : tr.clips.filter((c) => idSet.has(c.id) && !c.still)));
    const spanMs = inHand.length ? Math.max(...inHand.map((c) => c.endMs)) - Math.min(...inHand.map((c) => c.startMs)) : 0;
    const spanAt = (speed: number) => planSpeeds(model, ids, speed, { ripple, ...switches }).span?.afterMs ?? spanMs;
    const selected = picked.map(b => b.clipId!);
    const duration = picked.length === blocks.length ? linkedSpan(model, selected) : null;
    return {
      id: ids.slice().sort().join('|'),
      count: picked.length,
      skipped: blocks.length - picked.length,
      speed: picked.every((b) => (b.speed ?? 1) === first) ? first : MIXED,
      floor: ripple ? 0 : slowestSpeeds(model, ids),
      ripple,
      spanMs,
      spanAt,
      ...(duration == null ? {} : {
        linked: {
          ms: duration,
          speech: switches.linkage && model.some(tr => tr.index === main && tr.clips.some(c => idSet.has(c.id)))
            && model.some(tr => tr.captions && !tr.locked && tr.clips.some(c => c.timedText)),
          trim: async (ms: number) => {
            const plan = planLinkedDuration(editModel(), selected, ms, ripple, switches);
            if (!plan) return t('plugin.cut.inspector.linkedNoRoom');
            const label = ripple ? 'plugin.cut.history.stepRippleTrimmed' : 'plugin.cut.history.stepTrimmed';
            return plan.ops.length ? edit(plan.ops, clipStep(label, selected.slice(0, 1)), true) : null;
          },
        },
      }),
      onCommit: async (speed) => {
        const current = editModel();
        if (linkedTrackLocked(current, ids)) return t('plugin.cut.timeline.linkedLocked');
        const plan = planSpeeds(current, ids, speed, { ripple, ...switches });
        if (plan.slowest != null) return t('plugin.cut.inspector.speedTooSlow').replace('{n}', String(plan.slowest));
        if (!plan.ops.length) return null;
        const named = picked.map((b) => b.clipId!);
        return edit(plan.ops, named.length <= 2 ? clipStep('plugin.cut.history.stepSpeed', named) : 'plugin.cut.history.stepSpeedMany', true);
      },
    };
  }, [editModel, edit, t]);
  const removeBlock = React.useCallback((block: TimelineBlock): Promise<string | null> => {
    if (!block.clipId) return Promise.resolve(t('plugin.cut.timeline.removeFail'));
    return edit([{ op: 'remove', clip: block.clipId }], clipStep('plugin.cut.history.stepRemoved', [block.clipId]));
  }, [edit, t]);
  const removeBlocks = React.useCallback((blocks: readonly TimelineBlock[]): Promise<string | null> => {
    const ops: Op[] = blocks.flatMap((b) => (b.clipId ? [{ op: 'remove' as const, clip: b.clipId }] : []));
    const gone = blocks.flatMap((b) => (b.clipId ? [b.clipId] : []));
    return ops.length ? edit(ops, gone.length <= 2 ? clipStep('plugin.cut.history.stepRemoved', gone) : 'plugin.cut.history.stepRemove') : Promise.resolve(null);
  }, [edit]);
  /**
   * Clips split at one moment, in one edit (the timeline sends a clip with the clips linked to it). The right halves
   * of linked clips are linked to each other with a link of their own, as the left halves stay linked.
   */
  const splitBlocks = React.useCallback((blocks: readonly TimelineBlock[], atMs: number): Promise<string | null> => {
    const current = filmRef.current;
    const clips = current?.tracks.flatMap((tr) => tr.clips) ?? [];
    const model = editModel();
    /* a caption's cue is cut as a still is (its halves' lengths); its words are parted by its file (lib/caption-blocks) */
    const sec = (ms: number) => Math.round(ms) / 1000;
    const cueOps: Op[] = blocks.filter((b) => b.cue && atMs > b.startMs && atMs < b.endMs).map((b) => ({
      op: 'split', clip: b.clipId!, left: { end: sec(atMs - b.startMs) }, right: { at: sec(atMs), end: sec(b.endMs - atMs) },
    }));
    const halves = blocks.flatMap((block) => {
      if (!block.clipId || block.cue || !block.anchor?.move) return [];
      /* the halves' trims are the source's seconds, and the rest starts exactly where the first half ends */
      const clip = clips.find((c) => c.id === block.clipId);
      const split = splitHalves(block, atMs, Array.isArray(clip?.time) && clip.time.length === 2 ? clip.time[1] : undefined);
      return split ? [{ block, split, link: clip?.attrs?.['data-link'] }] : [];
    });
    if (!halves.length && !cueOps.length) return Promise.resolve(t('plugin.cut.timeline.splitFail'));
    const rightLinks = new Map<string, string>();
    const taken = new Set<string>();
    for (const { link } of halves) {
      if (!link || rightLinks.has(link) || halves.filter((h) => h.link === link).length < 2) continue;
      const made = freshLink(model, `${link}-b`, taken);
      taken.add(made);
      rightLinks.set(link, made);
    }
    /* a selected clip's selection goes to its right half: named here so it can be selected once written */
    const selected = new Set(selectedKeysRef.current);
    const used = new Set(clips.map((c) => c.id));
    const rightIds = new Map<string, string>();
    for (const { block } of halves) {
      if (!selected.has(block.clipId!)) continue;
      let id = `${block.clipId}-b`;
      for (let n = 2; used.has(id); n++) id = `${block.clipId}-b-${n}`;
      used.add(id);
      rightIds.set(block.clipId!, id);
    }
    const ops: Op[] = halves.map(({ block, split, link }) => ({
      op: 'split',
      clip: block.clipId!,
      left: split.left,
      /* a half left alone with a link (its linked clip not under the cut) keeps none: it would pull the other along */
      right: { ...split.right, link: link ? rightLinks.get(link) ?? null : null },
      ...(rightIds.has(block.clipId!) ? { rightId: rightIds.get(block.clipId!)! } : {}),
    }));
    return edit([...ops, ...cueOps], halves.length ? clipStep('plugin.cut.history.stepSplit', halves.slice(0, 2).map((h) => h.block.clipId!)) : 'plugin.cut.captionTrack.stepSplit').then((err) => {
      if (!err && rightIds.size) setSelectedKeys((keys) => keys.map((k) => rightIds.get(k) ?? k));
      return err;
    });
  }, [edit, editModel, t]);
  /**
   * Videos' sounds taken apart from their pictures, as an editor unlinks them (lib/timeline-edit planDetachAudio): each
   * the same file's sound alone, at the same seconds and speed, on a sound track that has room for it (a new one under
   * the sound tracks only when none has), linked to its video (`data-link`) so they still move, trim, split and delete
   * together; the videos silent from then on. One edit, one step to undo.
   */
  const detachAudio = React.useCallback((blocks: readonly TimelineBlock[]): Promise<string | null> => {
    const clips = new Map((filmRef.current?.tracks ?? []).flatMap((tr) => tr.clips.map((c) => [c.id, c] as const)));
    const videos = blocks.flatMap((b) => {
      const clip = b.clipId ? clips.get(b.clipId) : undefined;
      return clip ? [clip] : [];
    });
    /* a recording's other sounds it has no clip of yet come off with its own (lib/clip-streams) */
    const more = (video: Clip) => missingStreams(filmRef.current?.tracks ?? [], video, factsRef.current.get(video.src)?.sounds);
    const ops = videos.length ? planDetachAudio(editModel(), videos, more) : [];
    if (!ops.length) return Promise.resolve(t('plugin.cut.timeline.detachFail'));
    return edit(ops, clipStep('plugin.cut.history.stepDetachAudio', videos.slice(0, 2).map((c) => c.id)));
  }, [edit, editModel, t]);
  /**
   * A recording's other sounds (the microphone and the computer's sound kept apart) put in under its videos, each a
   * sound clip of its own linked to its video (lib/clip-streams, timeline-edit planAddStreams): one edit.
   */
  const addStreams = React.useCallback((blocks: readonly TimelineBlock[]): Promise<string | null> => {
    const clips = new Map((filmRef.current?.tracks ?? []).flatMap((tr) => tr.clips.map((c) => [c.id, c] as const)));
    const videos = blocks.flatMap((b) => {
      const clip = b.clipId ? clips.get(b.clipId) : undefined;
      return clip ? [clip] : [];
    });
    const ops = planAddStreams(editModel(), videos, (video) => missingStreams(filmRef.current?.tracks ?? [], video, factsRef.current.get(video.src)?.sounds));
    if (!ops.length) return Promise.resolve(t('plugin.cut.timeline.editFail'));
    return edit(ops, clipStep('plugin.cut.history.stepAddStreams', videos.slice(0, 2).map((c) => c.id)));
  }, [edit, editModel, t]);
  /**
   * A placement's ops with each video's other sounds put in with it (lib/clip-streams withStreams), and a word that
   * says so: a recording with the microphone and the computer's sound apart comes in whole.
   */
  const withFileSounds = React.useCallback((ops: Op[], told?: ReadonlyMap<string, { sounds?: number; durationMs?: number }>) => {
    const made = withStreams(editModel(), ops, (src) => {
      const known = factsRef.current.get(src), here = told?.get(src);
      return { sounds: here?.sounds ?? known?.sounds, durationMs: here?.durationMs ?? known?.durationMs };
    });
    return { ops: made.ops, said: made.added ? t('plugin.cut.timeline.streamsPlaced').replace('{n}', String(made.added)) : null };
  }, [editModel, t]);
  /**
   * Clips made one compound clip (plugins/film/server/compound.mjs): their own film written under parts/, then one edit puts
   * it where they were (undone and redone as any); and one taken apart, its clips back where it plays them.
   */
  const makeCompound = React.useCallback(async (blocks: readonly TimelineBlock[]): Promise<string | null> => {
    const current = filmRef.current;
    const ids = blocks.flatMap((b) => (b.clipId ? [b.clipId] : []));
    if (!current || !ids.length) return null;
    const ends = Object.fromEntries(blocksRef.current.flatMap((b) => (b.clipId ? [[b.clipId, b.endMs / 1000]] : [])));
    const draft = compoundOf(current as unknown as FilmValue, ids, ends, `${PARTS}/compound`);
    if (!draft) return null;
    try {
      const { folder } = await filmApi.writePartFilm(projectId, 'compound', draft.film as unknown as Film);
      const made = compoundOf(filmRef.current as unknown as FilmValue, ids, ends, folder);
      if (!made) return null;
      const err = await edit(made.ops as Op[], clipStep('plugin.cut.history.stepCompound', ids));
      if (!err) setSelectedKeys([folder.split('/').pop()!]);
      return err;
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  }, [edit, projectId]);
  const breakCompound = React.useCallback(async (block: TimelineBlock): Promise<string | null> => {
    const folder = compoundFolder(block.src);
    if (!folder || !block.clipId) return null;
    try {
      const { film: inner } = await filmApi.readPartFilm(projectId, folder);
      const ops = dissolvedOf(filmRef.current as unknown as FilmValue, block.clipId, inner as unknown as FilmValue, folder);
      return ops ? await edit(ops as Op[], clipStep('plugin.cut.history.stepUncompound', [block.clipId])) : null;
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  }, [edit, projectId]);
  /* a compound clip double-clicked: its film opened as a project of its own, which leads back here */
  const enterCompound = React.useCallback((block: TimelineBlock) => {
    const folder = compoundFolder(block.src);
    if (!folder) return;
    void filmApi.openPartFilm(projectId, folder).then(({ project }) => onProject(project.id), (e) => toast.showError(e instanceof Error ? e.message : String(e)));
  }, [projectId, onProject, toast]);
  const [clipboard, setClipboard] = React.useState<readonly TimelineClipboardItem[]>([]);
  /* layers copied (lib/layer-clipboard): kept in the browser, so another window or project pastes them too; the
     timeline's clipboard and this one are emptied by a copy to the other, so a paste pastes what was copied last */
  const [layerBoard, setLayerBoard] = React.useState<LayerClipboard | null>(readLayerClipboard);
  const layerBoardRef = React.useRef(layerBoard);
  layerBoardRef.current = layerBoard;
  React.useEffect(() => {
    const onStorage = (e: StorageEvent) => { if (isLayerClipboardKey(e.key)) setLayerBoard(readLayerClipboard()); };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);
  const keepLayerBoard = React.useCallback((board: LayerClipboard | null) => {
    writeLayerClipboard(board);
    setLayerBoard(board);
  }, []);
  /* the clips copied as film.html had them then: a clip cut (⌘X) is gone from the film, and is pasted from these */
  const copiedClips = React.useRef(new Map<string, Clip>());
  /* and the captions copied, as their files had them (a cue cut is pasted from these) */
  const copiedCues = React.useRef(new Map<string, KeptCue>());
  const copyBlocks = React.useCallback((blocks: readonly TimelineBlock[]) => {
    const clips = new Map((filmRef.current?.tracks ?? []).flatMap((tr) => tr.clips.map((c) => [c.id, c] as const)));
    copiedClips.current = new Map(blocks.flatMap((b) => {
      const clip = b.clipId ? clips.get(b.clipId) : undefined;
      return clip ? [[clip.id, structuredClone(clip)] as const] : [];
    }));
    copiedCues.current = new Map(blocks.flatMap((b) => {
      const vtt = b.cue ? captionTrackNow(projectId, b.cue.src) : null;
      const cue = vtt?.cues.find((c) => c.id === b.cue!.id);
      return vtt && cue ? [[b.clipId!, { cue: structuredClone(cue), rule: cueRule(vtt, `::cue(#${cue.id})`) }] as const] : [];
    }));
    setClipboard(clipboardItemsOf(blocks, timelineTracks));
    keepLayerBoard(null);
  }, [timelineTracks, keepLayerBoard, projectId]);
  /**
   * Layers copied (⌘C, the menus): per page clip, each as writing it into a page needs it (plugins/film/server/stage.js
   * `layerSource`). Null, or why not.
   */
  const copyLayers = React.useCallback(async (elements: readonly StageElement[]): Promise<string | null> => {
    const doc = filmRef.current as unknown as FilmDoc | null;
    if (!doc) return t('plugin.cut.layers.copyFail');
    const byClip = new Map<string, { clip: FilmDoc['tracks'][number]['clips'][number]; targets: OverrideTarget[] }>();
    for (const element of elements) {
      const found = pageClipOf(doc, element);
      const target = layerTarget(element);
      if (!found || !target) continue;
      const entry = byClip.get(found.clip.id) ?? { clip: found.clip, targets: [] };
      entry.targets.push(target);
      byClip.set(found.clip.id, entry);
    }
    const clips: CopiedLayers[] = [];
    for (const { clip, targets } of byClip.values()) {
      const layers = await preview.current?.stage?.<(PasteLayer | null)[]>('layerSource', { clip: clip.id, of: targets });
      if (!layers?.length || layers.some((l) => !l)) return t('plugin.cut.layers.copyFail');
      clips.push({ from: clip.id, src: clip.src, layers: layers as PasteLayer[] });
    }
    if (!clips.length) return t('plugin.cut.layers.copyFail');
    keepLayerBoard({ project: projectId, atMs: Math.round(timeRef.current), clips });
    setClipboard([]);
    return null;
  }, [keepLayerBoard, projectId, t]);
  /* one paste at a time: the next one reads the page the last one wrote, as the picture draws it */
  const pasting = React.useRef<Promise<unknown>>(Promise.resolve());
  /**
   * The copied layers pasted (lib/layer-clipboard pasteGoals): each written into a page (lib/layer-paste), into its
   * own page as itself, into another page as it looks, the files it loads brought in first from another project.
   * Every page written and film.html's changes are one step: one undo takes them all back. The pasted layers are
   * selected together, to be moved as one. Null, or why not.
   */
  const pasteLayers = React.useCallback((intoLoc: string | null): Promise<string | null> => {
    const run = pasting.current.then(() => pasteNowRef.current(intoLoc));
    pasting.current = run.catch(() => {});
    return run;
  }, []);
  const pasteNowRef = React.useRef<(intoLoc: string | null) => Promise<string | null>>(async () => null);
  pasteNowRef.current = async (intoLoc: string | null): Promise<string | null> => {
    const board = layerBoardRef.current;
    const doc = filmRef.current as unknown as FilmDoc | null;
    if (!board || !doc) return t('plugin.cut.timeline.menuPasteEmpty');
    const pageClips = doc.tracks.flatMap((track) => track.clips.filter((c) => filmSrcIsPage(c.src)).map((c) => ({ id: c.id, src: c.src, locked: Boolean(track.locked), hidden: Boolean(track.hidden) })));
    const heldLoc = intoLoc ?? stageElementRef.current?.clipLoc ?? null;
    const heldAt = heldLoc ? parseFilmDocLoc(heldLoc) : null;
    const heldId = heldAt ? doc.tracks[heldAt.track]?.clips[heldAt.clip]?.id : undefined;
    const now = timeRef.current;
    const under = pageClips.filter((c) => {
      const b = blocksRef.current.find((x) => x.clipId === c.id);
      return !c.hidden && b && now >= b.startMs && now < b.endMs;
    });
    const goals = pasteGoals(board, projectId, pageClips.find((c) => c.id === heldId) ?? null, under, pageClips);
    if (!goals.length) return t(whyNowhere(board, projectId, pageClips) === 'locked' ? 'plugin.cut.timeline.trackLocked' : 'plugin.cut.layers.pasteNoPage');
    const { spot, n } = pasteOffset(board, goals);
    /* from another project: the files it loads brought in first (none: nothing to bring) */
    let moved = (path: string) => path;
    const loads = board.clips.some((c) => c.layers.some((l) => l.snapshot && [l.snapshot.html, ...l.snapshot.fonts].some((x) => x.includes(l.snapshot!.base))));
    if (board.project !== projectId && loads) {
      try {
        /* each page's files (copied from several clips: each one's), all under the same place here */
        let prefix = '';
        for (const src of new Set(board.clips.map((c) => c.src))) {
          const brought = (await filmApi.bringClip(projectId, board.project, { src })).src;
          prefix = brought.slice(0, brought.length - src.length);
        }
        moved = (path) => `${prefix}${path}`;
      } catch (e) {
        return e instanceof Error ? e.message : String(e);
      }
    }
    const ops: Op[] = [];
    const steps: OutsideStep[] = [];
    const sources = new Map<string, string>();
    const made: string[] = [];
    /* each copy, by its clip, to be selected once drawn */
    const copies: { clip: string; at: string }[] = [];
    const undoAll = async () => { for (const st of [...steps].reverse()) await st.undo().catch(() => null); };
    for (const goal of goals) {
      const into = doc.tracks.flatMap((track) => track.clips).find((c) => c.id === goal.clip)!;
      let page: { text: string; rev: string };
      try { page = await filmApi.readPage(projectId, into.src); } catch (e) { await undoAll(); return e instanceof Error ? e.message : String(e); }
      let out: PastedPage | null = null;
      if (goal.kind === 'own') {
        const targets = pasteTargets(page.text, goal.layers);
        const after = targets ? await preview.current?.stage?.<{
          places: { after: number; siblings: string[] }[];
          moved: (string | null)[];
          looks: NonNullable<PasteItem['look']>[];
        }>('afterCopy', { clip: into.id, of: goal.layers.map((l) => ({ at: l.at })) }) : null;
        /* pasted at this spot before: over the last copy */
        const lastAts = board.pasted?.spot === spot ? board.pasted.ats ?? [] : [];
        out = targets && after ? pastedPage(page.text, goal.layers.map((layer, i) => {
          const lastId = lastAts[i] ? idsIn(lastAts[i]!)[0]?.id : undefined;
          const last = lastId ? targetById(page.text, lastId) : null;
          return { layer, target: targets[i]!, place: after.places[i], look: after.looks[i], ...(last ? { over: last } : {}) };
        }), PASTE_OFFSET * n) : null;
        /* the clip's changes that would find others once the copies are there point at what they found */
        if (out && after && into.overrides) {
          const overrides = structuredClone(into.overrides);
          after.moved.forEach((at, i) => { const o = overrides[i]; if (at && o?.at) { o.at = at; delete o.n; } });
          if (JSON.stringify(overrides) !== JSON.stringify(into.overrides)) ops.push({ op: 'set', clip: into.id, field: 'overrides', value: overrides });
        }
      }
      /* another page, or a layer its page's code makes as it plays (it is not in the file): as it looks */
      out ??= pastedElsewhere(page.text, into.src, goal.layers, PASTE_OFFSET * n, board.project === projectId ? undefined : moved);
      if (!out) { await undoAll(); return t('plugin.cut.layers.copyFail'); }
      const written = await writeIntoPage(into, page, out, ops);
      if (typeof written === 'string') { await undoAll(); return written; }
      steps.push(written.step);
      if (written.src !== into.src) sources.set(into.src, written.src);
      for (const at of out.ats) if (at) copies.push({ clip: into.id, at });
      made.push(...out.ats);
    }
    const outside: OutsideStep = {
      undo: async () => { for (const st of [...steps].reverse()) { const why = await st.undo(); if (why) return why; } return null; },
      redo: async () => { for (const st of steps) { const why = await st.redo(); if (why) return why; } return null; },
    };
    if (ops.length) {
      const failed = await edit(ops, 'plugin.cut.history.stepPaste', false, outside);
      if (failed) { await undoAll(); return failed; }
    } else film.record('plugin.cut.history.stepPaste', outside);
    /* a clip given a page of its own: the layers copied from it are of that page now */
    const clips = board.clips.map((c) => (sources.has(c.src) ? { ...c, src: sources.get(c.src)! } : c));
    keepLayerBoard({ ...board, clips, pasted: { spot, n, ats: made } });
    if (copies.length) await selectPasted(copies, 20_000);
    return null;
  };
  /**
   * The page of clip `into` written as a paste made it (`out`, from the page read as `page`). A page other clips show
   * too is not written: this clip gets a page of its own first (`<name> 2.html` beside it, its src in `ops`), the others
   * keep theirs as it is. Its undo puts the page back, or, the page changed since (the agent wrote it), takes out what
   * the paste wrote in. The step, and the page's place; or why it was not written.
   */
  const writeIntoPage = async (into: FilmDoc['tracks'][number]['clips'][number], page: { text: string; rev: string }, out: PastedPage, ops: Op[]): Promise<{ step: OutsideStep; src: string } | string> => {
    const doc = filmRef.current as unknown as FilmDoc | null;
    const shared = Boolean(doc?.tracks.some((track) => track.clips.some((x) => x.id !== into.id && x.src === into.src)));
    const text = out.text;
    try {
      if (shared) {
        const dot = into.src.lastIndexOf('.');
        const [stem, ext] = dot > into.src.lastIndexOf('/') ? [into.src.slice(0, dot), into.src.slice(dot)] : [into.src, '.html'];
        let path = '';
        let rev: string | null = null;
        for (let k = 2; rev == null; k++) {
          path = `${stem} ${k}${ext}`;
          rev = await filmApi.writePage(projectId, path, text, null).catch((e: unknown) => {
            if (e instanceof ApiError && e.status === 409 && k < 50) return null;
            throw e;
          });
        }
        const made = rev;
        ops.unshift({ op: 'set', clip: into.id, field: 'src', value: path });
        return {
          src: path,
          step: {
            /* written since (the agent): kept, the clip goes back to the page it showed */
            undo: () => filmApi.writePage(projectId, path, null, made, true).then(() => null, () => null),
            redo: () => filmApi.writePage(projectId, path, text, null).then(() => null),
          },
        };
      }
      const path = into.src;
      const made = await filmApi.writePage(projectId, path, text, page.rev);
      /* an undo of a page written since takes out what the paste wrote, and says where it was, for the redo */
      let undone: { rev: string | null; at: number[]; text: string } | null = null;
      return {
        src: path,
        step: {
          undo: async () => {
            try {
              await filmApi.writePage(projectId, path, page.text, made, true);
              undone = null;
              return null;
            } catch (e) {
              if (!(e instanceof ApiError && e.status === 409)) throw e;
              const now = await filmApi.readPage(projectId, path);
              const back = withoutPaste(now.text, out.inserted);
              if (back == null) return t('plugin.cut.layers.pasteChanged');
              undone = { rev: await filmApi.writePage(projectId, path, back.text, now.rev, true), at: back.at, text: back.text };
              return null;
            }
          },
          redo: async () => {
            if (!undone) await filmApi.writePage(projectId, path, text, page.rev);
            else await filmApi.writePage(projectId, path, withPaste(undone.text, out.inserted, undone.at), undone.rev);
            return null;
          },
        },
      };
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  };
  /* what was pasted is selected, all of it together, once the picture draws it (a new page loads first, slowly on a
     slow computer); the copies the picture has not drawn within `wait` ms are left out */
  const selectPasted = async (copies: readonly { clip: string; at: string }[], wait = 3000) => {
    let there: { loc: string; clipLoc: string }[] = [];
    for (const end = Date.now() + wait; ;) {
      const doc = filmRef.current as unknown as FilmDoc | null;
      const found = await Promise.all(copies.map(async ({ clip, at }) => {
        const clipLoc = doc?.tracks.flatMap((tr, ti) => tr.clips.map((c, ci) => (c.id === clip ? filmDocLoc(ti, ci) : null))).find(Boolean);
        return clipLoc && await preview.current?.stage?.<object>('layer', { clip, loc: at, any: true }) ? { loc: at, clipLoc } : null;
      }));
      there = found.filter((x): x is { loc: string; clipLoc: string } => x != null);
      if (there.length === copies.length || Date.now() >= end) break;
      await new Promise((done) => window.setTimeout(done, 150));
    }
    if (there.length) selectStageLayers(there);
  };
  /**
   * A paste (⌘V, the menu) at a time: onto the track given (`lane`; `pointed`: under the pointer, so copies from
   * several tracks move there together) or each copy's own, never cutting what is
   * there: a taken spot opens a track beside it; with the magnet a copy for the main track goes in there, at the cut
   * nearest the playhead (lib/timeline-clipboard pasteEdit). A clip cut since it was copied comes back as it was copied (under a
   * new id).
   */
  const pasteAt = React.useCallback((lane: string | null, atMs: number, pointed = false): Promise<string | null> => {
    /* layers copied last: pasted as layers, over a clip of that row when one is selected there */
    if (layerBoardRef.current) {
      const row = lane ? timelineTracks.find((tr) => tr.lane === lane) : null;
      const picked = row?.blocks.find((b) => selectedClips.some((x) => x.id === b.id) && b.loc);
      return pasteLayers(picked?.loc ?? row?.blocks.find((b) => b.loc)?.loc ?? null);
    }
    if (!clipboard.length) return Promise.resolve(t('plugin.cut.timeline.menuPasteEmpty'));
    const { items, missing } = clipboardNow(clipboard, timelineTracks);
    const cut = clipboard.filter((item) => !items.some((i) => i.clipId === item.clipId) && (copiedClips.current.has(item.clipId) || copiedCues.current.has(item.clipId)));
    if (missing > cut.length) toast.show(t('plugin.cut.timeline.pasteGone'));
    const all = [...items, ...cut].sort((a, b) => a.startMs - b.startMs);
    if (!all.length) return Promise.resolve(null);
    const ops = pasteEdit(all, timelineTracks, editModel(), atMs, lane, { mode: 'place', pointed, ...switchesOf(readTimelinePrefs()) });
    if (!ops) return Promise.resolve(t('plugin.cut.timeline.trackLocked'));
    const gone = new Set(cut.map((item) => item.clipId));
    const written = ops.map((op): Op => {
      if (op.op !== 'insert' || !op.from || !gone.has(op.from)) return op;
      /* a new id: the place it had may be another clip's by now, and a stale reading of the timeline would edit it */
      const { from, ...rest } = op;
      const kept = copiedCues.current.get(from);
      if (kept) return { ...rest, clip: cueStandIn(from, (kept.cue.end - kept.cue.start) * 1000) as never };
      const { id: _id, ...clip } = structuredClone(copiedClips.current.get(from)!);
      return { ...rest, clip };
    });
    return edit(written, 'plugin.cut.history.stepPaste');
  }, [clipboard, timelineTracks, selectedClips, pasteLayers, editModel, edit, t, toast]);
  /** Room for clips dropped onto a track (an insert pushes on, an overwrite cuts out): after the inserts, in one edit. */
  const roomFor = React.useCallback((spans: { track: number | { insert: number } | undefined; atSec: number; durMs: number }[], mode?: EditMode): Op[] => {
    const onTracks = spans.flatMap((s) => (typeof s.track === 'number' ? [{ track: s.track, startMs: Math.round(s.atSec * 1000), endMs: Math.round(s.atSec * 1000) + s.durMs }] : []));
    if (!mode || !onTracks.length) return [];
    return planRoom(editModel(), onTracks, { mode, ...switchesOf(readTimelinePrefs()) }).ops;
  }, [editModel]);
  /* a group of Saved or the library, laid out for this picture (lib/library placedGroup); a template of the library has
     its music (one of the library's) taken in too, on a track of its own under it, fading out at its end */
  const templateClips = React.useCallback(async (saved: string | undefined, clips: SavedGroupClip[], marked = true): Promise<SavedGroupClip[]> => {
    const item = builtInItem(saved);
    /* a template of the library: each of its clips marked as this time's of it (lib/template-instance), so it is one
       template in the inspector (TemplateSection) */
    const laid = placedGroup(clips, stageRef.current ?? { w: 1920, h: 1080 });
    const mark = marked && item?.cat === 'template' ? templateMark(item.id, templateMarks(filmRef.current?.tracks ?? [])) : null;
    const placed = mark ? markedClips(laid, mark) : laid;
    const music = item?.music ? builtInItem(`${BUILT_IN}/${item.music}`) : null;
    if (!item?.music || !music) return placed;
    let taken: SavedTaken;
    try { taken = await project(projectId).takeSaved(`${BUILT_IN}/${item.music}`); } catch { return placed; }
    if (!('path' in taken)) return placed;
    const len = Math.min(item.durationMs ?? 0, music.durationMs ?? Infinity) / 1000;
    /* under every track of the film, where its sound tracks are (a new track past the last goes last, ops.mjs) */
    const below = 1000;
    const tune = { track: below, at: 0, clip: { src: taken.path, time: [0, len], overrides: [{ fade: [0, Math.min(1.5, len / 3)] }] } };
    return [...placed, ...(mark ? markedClips([tune], mark) : [tune])];
  }, [projectId]);
  const language = useLanguage();
  /** The clip put in since `before` (the clips there were), picked on the timeline once it is drawn there. */
  const pickNewClip = React.useCallback((before: ReadonlySet<string>) => {
    let left = 30;
    const find = () => {
      const block = blocksRef.current.find((b) => b.clipId && !before.has(b.clipId));
      if (block) { setStageElement(null); setSelectedKeys([block.clipId ?? block.id]); return; }
      if (--left > 0) requestAnimationFrame(find);
    };
    requestAnimationFrame(find);
  }, []);
  /* the person's own chosen for a template's places at once (TemplatePicker): its places' lengths, and what it does with them */
  const [templateAsk, setTemplateAsk] = React.useState<{ name: string; slots: number[]; use: (paths: string[]) => void } | null>(null);
  /*
   * A template of the library: one compound clip, from where it was asked (the playhead, or where it was dropped), its
   * film of its own (parts/templates-<id>) the template's clips laid out for this picture, its example pictures in its
   * places and its music under them: it plays as the template's example until the person's own go in its places
   * (TemplateSection, or a file dropped on it on the timeline), its words and looks changed there too.
   */
  /** A template of the library as a film of its own, laid out for this picture, its files taken into the project. */
  const buildTemplateFilm = React.useCallback(async (item: LibraryItem): Promise<{ film: FilmValue; name: string; length: number } | null> => {
    let taken: SavedTaken;
    try { taken = await project(projectId).takeSaved(`${BUILT_IN}/${item.id}`); } catch (e) { toast.show(e instanceof Error ? e.message : String(e)); return null; }
    if (!('clips' in taken)) return null;
    const name = item.id.replace(/\//g, '-');
    /* its clips named from a folder under parts/ (any: they are all as deep) */
    const clips = (await templateClips(`${BUILT_IN}/${item.id}`, taken.clips, false))
      .map((c) => ({ ...c, clip: { ...c.clip, src: srcInto(String(c.clip.src), `${PARTS}/${name}`) } }));
    const film = applyOps({ stage: { ...(stageRef.current ?? { w: 1920, h: 1080 }) }, tracks: [] } as unknown as FilmValue, groupInsertOps(clips, 0, 0, [], taken.keyframes) as never) as FilmValue;
    return { film, name, length: filmLength(film.tracks as never) };
  }, [projectId, templateClips, toast]);
  const insertTemplate = React.useCallback(async (item: LibraryItem, at: number, track: Parameters<typeof groupInsertAt>[0]) => {
    const made = await buildTemplateFilm(item);
    if (!made) return;
    const { film: inner, name, length: len } = made;
    let folder: string;
    try { ({ folder } = await filmApi.writePartFilm(projectId, name, inner as unknown as Film)); } catch (e) { toast.showError(e instanceof Error ? e.message : String(e)); return; }
    keepTemplateFilm(folder, inner);
    const before = new Set(blocksRef.current.flatMap((b) => (b.clipId ? [b.clipId] : [])));
    const failed = await edit([{ op: 'insert', clip: { src: `${folder}/film.html`, time: [0, len] } as never, at, track: track ?? { insert: 0 } }] as never, 'plugin.cut.history.stepDrop');
    if (failed) { toast.show(failed); return; }
    toast.show(t('plugin.cut.assetDrawer.added').replace('{name}', nameOf(item.name, language)));
    pickNewClip(before);
  }, [projectId, buildTemplateFilm, edit, toast, t, language, pickNewClip]);
  /** The library's actions as the film is now: what a transition put on after another was taken off calls. */
  const libraryRef = React.useRef<{
    transitionOn: (item: LibraryItem, given?: CutRef | null, nearMs?: number) => Promise<void>;
    put: (item: LibraryItem, cut: CutRef, nearMs?: number, durationMs?: number) => Promise<void>;
  } | null>(null);
  const dropAsset = React.useCallback(async (file: ResourceDragItem, target: AssetDropTarget, atMs: number): Promise<string | null> => {
    /* a transition page of the library dropped: on the cut nearest, in place of what that cut has */
    const cutItem = file.saved ? builtInItem(file.saved) : null;
    if (cutItem?.cat === 'transition' && cutItem.place === 'cut' && libraryRef.current) { void libraryRef.current.transitionOn(cutItem, null, atMs); return null; }
    const plan = assetDropInsert(file, timelineTracks, target, atMs, stageRef.current);
    if ('error' in plan) return plan.error === 'locked' ? t('plugin.cut.timeline.trackLocked') : t('plugin.cut.timeline.dropNotClip');
    /* a file of another project's media: copied into this one's assets first, then put where it was dropped as one of
       this project's files goes */
    if (file.fromProject) {
      let path: string;
      try { path = await project(projectId).fileFrom(file.fromProject, file.path); } catch (e) { return e instanceof Error ? e.message : String(e); }
      const { fromProject: _from, ...rest } = file;
      return dropAssetRef.current({ ...rest, path }, target, atMs);
    }
    /* a thing of Saved (lib/saved): brought into the project first (a file imported, a bundle's files copied in), then
       put where it was dropped: a file as a file of the project goes, a clip as it was saved */
    if (file.saved) {
      /* a template: the person's own for its places first */
      const asked = builtInItem(file.saved);
      if (asked?.kind === 'group') { void insertTemplate(asked, plan.at, plan.track); return null; }
      /* a text style: a new line of words in it, in its box (a title's taller) */
      const style = builtInItem(file.saved);
      const textStyle = style?.kind === 'textstyle' ? style : null;
      const from = textStyle ? `${BUILT_IN}/${TEXT_COMPONENT}` : file.saved;
      let taken: SavedTaken;
      try { taken = await project(projectId).takeSaved(from); } catch (e) { return e instanceof Error ? e.message : String(e); }
      /* a group: its tracks new ones, where it was dropped */
      if ('clips' in taken) return edit(groupInsertOps(await templateClips(file.saved, taken.clips), plan.at, groupInsertAt(plan.track), editModel(), taken.keyframes), 'plugin.cut.history.stepDrop');
      if ('path' in taken) {
        const { saved: _from, ...rest } = file;
        return dropAssetRef.current({ ...rest, path: taken.path, ...(asked?.cat === 'music' ? { soundRole: 'music' } : {}) }, target, atMs);
      }
      /* a sticker of the library: in the middle of the picture at a size it reads, not over all of it; a line of words
         in a box that hugs them (lib/text-box) */
      const own = builtInItem(from);
      const shape = textStyle?.w ? textStyle : own;
      const stageNow = stageRef.current ?? { w: 1920, h: 1080 };
      const shaped = libraryBox(shape, stageNow);
      /* a line of words says the default words, in a box that hugs them */
      const words = own?.id === TEXT_COMPONENT ? textStyle?.words ?? defaultTextWords() : undefined;
      const vars = textStyle?.vars ?? file.vars;
      const box = shaped && own && words != null ? await hugText(pageUrl(own), shaped, stageNow.w, vars, words) : shaped;
      const overrides = words != null ? withWords(vars ? withRootVars((taken.clip as { overrides?: unknown[] }).overrides, vars) : (taken.clip as { overrides?: unknown[] }).overrides, words) : undefined;
      const clip = { ...taken.clip, ...(box ? { box, size: { w: box.w, h: box.h } } : {}), ...(overrides ? { overrides } : {}) };
      const durMs = file.durationMs ?? assetRunMs([file]);
      /* the thing tried on the picture is the thing now put in: the try goes; what was put in is picked, as "+" does */
      dismissLibraryPreview.current();
      const before = new Set(blocksRef.current.flatMap((b) => (b.clipId ? [b.clipId] : [])));
      const picked = (failed: string | null) => { if (!failed) pickNewClip(before); return failed; };
      /* a transition of Promptcut's library (lib/library): its middle on the cut it was put near, never pushing or
         cutting what is under it */
      if (builtInItem(file.saved)?.place === 'cut') {
        const at = onCut(plan.at, durMs, cutsOf(timelineTracks));
        return edit([{ op: 'insert', clip: clip as never, at, track: cutTrack(timelineTracks, plan.track, at, durMs) }], 'plugin.cut.history.stepDrop');
      }
      return picked(await edit([
        { op: 'insert', clip: clip as never, at: plan.at, ...(plan.track != null ? { track: plan.track } : {}) },
        ...roomFor([{ track: plan.track, atSec: plan.at, durMs }], target.edit),
      ], 'plugin.cut.history.stepDrop'));
    }
    const pending = pendingDropOf(file, target, atMs);
    if (pending) setPendingDrops((all) => [...all, pending]);
    try {
      /* a recording's other sounds come in with it, under it (lib/clip-streams) */
      const placed = withFileSounds([
        { op: 'insert', clip: plan.element as never, at: plan.at, ...(plan.track != null ? { track: plan.track } : {}) },
        ...roomFor([{ track: plan.track, atSec: plan.at, durMs: assetRunMs([file]) }], target.edit),
      ], new Map([[file.path, file]]));
      const failed = await edit(placed.ops, 'plugin.cut.history.stepDrop');
      if (!failed && placed.said) toast.show(placed.said);
      return failed;
    } finally {
      if (pending) setPendingDrops((all) => all.filter((d) => d.id !== pending.id));
    }
  }, [timelineTracks, edit, roomFor, t, projectId, editModel, language, pickNewClip, insertTemplate, withFileSounds, toast]);
  const dropAssetRef = React.useRef(dropAsset);
  dropAssetRef.current = dropAsset;
  /**
   * A media file put on the timeline without a drag (lib/media-place): the media pane's "+" and Enter and the library's
   * (at the playhead, which stays where it is), the source viewer's `,` and `.` (insert or overwrite the part marked, at
   * the playhead; the playhead then goes to its end: `follow`); a cut of the canvas, at the end of the film.
   */
  const addMedia = React.useCallback(async (file: WorkspaceResource & Pick<ResourceDragItem, 'soundRole'>, how: { mode?: EditMode; range?: SourceRange | null; atPlayhead?: boolean; follow?: boolean } = {}) => {
    const target = timelineCommands.current?.target() ?? null;
    const at = how.atPlayhead || target != null ? snapToFrame(timeRef.current) : 'end';
    const plan = placeMedia(editModel(), { file, range: how.range ?? null, target, at, ...(how.mode ? { mode: how.mode } : {}), ...switchesOf(readTimelinePrefs()), stage: stageRef.current });
    if ('error' in plan) { toast.show(plan.error === 'locked' ? t('plugin.cut.timeline.trackLocked') : t('plugin.cut.timeline.dropNotClip')); return false; }
    /* a recording's other sounds come in with it, under it (lib/clip-streams) */
    const placed = withFileSounds(plan.ops, new Map([[file.path, file]]));
    const failed = await edit(placed.ops, 'plugin.cut.history.stepDrop');
    if (failed) { toast.show(failed); return false; }
    if (placed.said) toast.show(placed.said);
    if (how.follow) {
      const end = plan.startMs + plan.durMs;
      pause();
      if (end <= player.current.duration * 1000 + 1) seek(end);
      else seekWhenLonger.current = end;
    }
    return true;
  }, [editModel, edit, pause, seek, t, toast, withFileSounds]);
  /* a cut on the canvas: its files at the timeline's end, one after the other, then the edit shown */
  const sendFromCanvas = React.useCallback(async (list: WorkspaceResource[]) => {
    for (const file of list) if (!(await addMedia(file))) return;
    toast.show(t('plugin.cut.canvas.cut.sent').replace('{n}', String(list.length)));
    showWorkbench('cut');
  }, [addMedia, t, toast]); // eslint-disable-line react-hooks/exhaustive-deps
  /* a file on the canvas put on the timeline: at its end, as the Assets' "+" does when nothing is picked */
  const addFromCanvas = React.useCallback(async (file: WorkspaceResource) => {
    if (await addMedia(file)) toast.show(t('plugin.cut.canvas.added'));
  }, [addMedia, t, toast]);
  /*
   * A thing of Saved put on the timeline without a drag (its "+", Enter, the source viewer's `,` and `.`): brought into
   * the project first, then as a file of the project goes (`how`), or a clip as it was saved, at the playhead on the
   * targeted track; a group on new tracks at the top, from the playhead.
   */
  const placeSaved = React.useCallback(async (file: WorkspaceResource, how: { mode?: EditMode; range?: SourceRange | null; atPlayhead?: boolean; follow?: boolean } = {}) => {
    let taken: SavedTaken;
    try { taken = await project(projectId).takeSaved(file.path); } catch (e) { toast.show(e instanceof Error ? e.message : String(e)); return; }
    if ('path' in taken) {
      const { bundle: _bundle, ...rest } = file;
      await addMedia({ ...rest, path: taken.path, ...(builtInItem(file.path)?.cat === 'music' ? { soundRole: 'music' } : {}) }, how);
      return;
    }
    /* a group: on new tracks at the top, from the playhead */
    if ('clips' in taken) {
      const failed = await edit(groupInsertOps(taken.clips, snapToFrame(timeRef.current) / 1000, 0, editModel(), taken.keyframes), 'plugin.cut.history.stepDrop');
      if (failed) toast.show(failed);
      return;
    }
    const target = timelineCommands.current?.target() ?? null;
    const plan = placeMedia(editModel(), { file, range: null, target, at: snapToFrame(timeRef.current), ...switchesOf(readTimelinePrefs()), stage: stageRef.current });
    if ('error' in plan) { toast.show(plan.error === 'locked' ? t('plugin.cut.timeline.trackLocked') : t('plugin.cut.timeline.dropNotClip')); return; }
    const clip = taken.clip;
    const failed = await edit([...keyframesOps(taken.keyframes), ...plan.ops.map((op) => (op.op === 'insert' ? { ...op, clip: clip as never } : op))], 'plugin.cut.history.stepDrop');
    if (failed) toast.show(failed);
  }, [projectId, editModel, edit, addMedia, t, toast]);
  const placeFromSource = React.useCallback((mode: EditMode, range: SourceRange | null) => {
    if (pickedMedia && pickedFrom) {
      /* another project's: copied into this one's assets first */
      void project(projectId).fileFrom(pickedFrom.project, pickedMedia.path).then(
        (path) => addMedia({ ...pickedMedia, path }, { mode, range, atPlayhead: true, follow: true }),
        (e: unknown) => toast.showError(e instanceof Error ? e.message : String(e)));
    } else if (pickedMedia && pickedSaved) void placeSaved(pickedMedia, { mode, range, atPlayhead: true, follow: true });
    else if (pickedMedia) void addMedia(pickedMedia, { mode, range, atPlayhead: true, follow: true });
  }, [addMedia, placeSaved, pickedMedia, pickedSaved, pickedFrom, projectId, toast]);
  /*
   * Promptcut's library in the assets drawer (components/library/LibraryDrawer, lib/library). A click tries a thing in
   * the viewer, nothing written (components/library/LibraryTrial; a look through the stage's look preview, on the clip
   * it would go on). Enter or "+" puts it in: a page or a sound taken into the project and put at the
   * playhead (a sound as a file of the project goes, a page on a new track at the top, a transition's middle on the
   * cut), a look written into the clips' style, a fade made on a cut as the timeline's menu makes one; what was put
   * in is then picked on the timeline, so the inspector shows what can be changed in it. A drag onto the timeline
   * goes through dropAsset, or for a look or a fade through applyDrop.
   */
  const [libraryTrial, setLibraryTrial] = React.useState<LibraryItem | null>(null);
  const [templateStatus, setTemplateStatus] = React.useState<Partial<Record<string, 'failed'>>>({});
  const onTemplateState = React.useCallback((id: string, state: TemplatePreviewState) => {
    setTemplateStatus((current) => {
      if (state === null) {
        if (!(id in current)) return current;
        const copy = { ...current }; delete copy[id]; return copy;
      }
      return current[id] === state ? current : { ...current, [id]: state };
    });
  }, []);
  const beginLibraryPreview = React.useCallback(() => { pause(); pickMedia(null); }, [pause, pickMedia]);
  /* tried again, it starts again */
  const [libraryTrialRound, setLibraryTrialRound] = React.useState(0);
  const trialVideos = React.useRef<string[]>([]);
  /* Starting the film ends any library preview. Only the film controls start playback. */
  React.useEffect(() => { if (playing || keptOver) dismissLibraryPreview.current(); }, [playing, keptOver]);
  const library = React.useMemo(() => {
    /* a transition page picked is no clip a transition goes on (the one just put in is picked) */
    const picked = () => selectedClips.flatMap((b) => (b.clipId && !isTransitionPage(b.src) ? [b.clipId] : []));
    const target = () => timelineCommands.current?.target() ?? null;
    /* the cut a transition goes on: the picked clip's, else the one nearest the playhead; and the track it is on */
    const cutHere = (nearMs?: number) => {
      const model = editModel();
      const cut = cutForClick(model, 'dissolve', nearMs == null ? picked() : [], nearMs ?? timeRef.current, target());
      const clips = model.flatMap((tr) => tr.clips.map((c) => ({ ...c, track: tr.index })));
      const after = clips.find((c) => c.id === cut?.b);
      const before = clips.find((c) => c.id === cut?.a);
      const edge = after ?? before;
      return cut && edge ? { cut, atMs: after ? after.startMs : before!.endMs, track: edge.track } : null;
    };
    /* the clips a look goes on: the picked pictures, else the main track's clip under the playhead */
    const lookTargets = (): { loc: string; style: string | undefined }[] => {
      const pics = selectedClips.flatMap((b) => {
        const clip = b.clipId && b.loc ? filmClipOf(b.clipId) : null;
        return clip && !clip.sound && filmSrcKind(clip.src) !== 'sound' ? [{ loc: b.loc!, style: clip.style }] : [];
      });
      if (pics.length) return pics;
      const model = editModel();
      const main = mainTrackOf(model);
      const ms = timeRef.current;
      const under = model.find((tr) => tr.index === main)?.clips.find((c) => ms >= c.startMs && ms < c.endMs);
      const block = under ? blocksRef.current.find((b) => b.clipId === under.id) : undefined;
      const clip = under ? filmClipOf(under.id) : null;
      return block?.loc && clip ? [{ loc: block.loc, style: clip.style }] : [];
    };
    /* what was just put in, picked on the timeline once it is drawn there */
    const pickAdded = pickNewClip;
    const clipIds = () => new Set(blocksRef.current.flatMap((b) => (b.clipId ? [b.clipId] : [])));
    const videoTargets = (on: ReturnType<typeof lookTargets>) => on.flatMap((target) => {
      const block = blocksRef.current.find((b) => b.loc === target.loc);
      const clip = block?.clipId ? filmClipOf(block.clipId) : null;
      return clip && !clip.sound && filmSrcKind(clip.src) === 'video' ? [clip.id] : [];
    });
    const look = (item: LibraryItem, on: { loc: string; style: string | undefined }[]) => {
      if (!on.length) { toast.show(t('plugin.cut.assetDrawer.pickClips')); return; }
      if (item.lut) {
        const ids = videoTargets(on);
        if (!ids.length) { toast.show(t('plugin.cut.assetDrawer.pickClips')); return; }
        void filmApi.bundledLook(projectId, item.id, ids)
          .then((write) => colorHost.commit(write, 'plugin.cut.history.stepColor'))
          .then((err) => {
            if (err) toast.showError(err);
            else toast.show(t('plugin.cut.assetDrawer.looked').replace('{name}', nameOf(item.name, language)).replace('{n}', String(ids.length)));
          })
          .catch((error) => toast.showError(error instanceof Error ? error.message : t('plugin.cut.inspector.lutInvalid')));
        return;
      }
      /* a video wears it as a file of the project, graded at its own depth (lib/clip-color); a picture or a page in CSS */
      const videos = on.flatMap((c) => {
        const block = blocksRef.current.find((b) => b.loc === c.loc);
        return block?.kind === 'video' && block.clipId && item.grade ? [{ id: block.clipId, style: c.style, loc: c.loc }] : [];
      });
      const rest = on.filter((c) => !videos.some((v) => v.loc === c.loc));
      void (async () => {
        if (videos.length && item.grade) {
          const filter = { id: item.id, title: nameOf(item.name, 'en'), grade: item.grade };
          const text = await readColorTexts(projectId, [filterUrl(item.id, 1), ...Object.keys(STANDARD)]);
          const err = await colorHost.commit(filterWrite(videos, text, filter, 1, STANDARD), 'plugin.cut.history.stepColor');
          if (err) return err;
        }
        return rest.length ? editBlocks(rest.map((c) => ({ loc: c.loc, prop: 'style', value: withLook(c.style, item.filter ?? null) }))) : null;
      })().then((err) => {
        if (err) toast.showError(err);
        else toast.show(t('plugin.cut.assetDrawer.looked').replace('{name}', nameOf(item.name, language)).replace('{n}', String(on.length)));
      });
    };
    /* a motion preset (plugins/film/lib/clip-motion.mjs withPreset): on the picked clips, in its slots; a camera move on the cut
       nearest, the clip before it going out and the one after it coming in. Its keyframes go in the film's style */
    const motion = (item: LibraryItem, on?: CutRef, durationMs?: number) => {
      const presets = item.motion ?? {};
      /* two shots moving at once: the next one overlapping the last, as a transition of the timeline's */
      if (item.place === 'cut' && item.lap && presets.in) {
        const cut = on ?? cutHere()?.cut ?? null;
        if (!cut?.a || !cut.b) { toast.show(t('plugin.cut.assetDrawer.noCut')); return; }
        void askTransition({ kind: 'add', type: 'move', cut, durationMs, move: { in: presets.in, ...(presets.out ? { out: presets.out } : {}) } }).then((err) => {
          if (err) toast.show(err);
          else toast.show(t('plugin.cut.assetDrawer.added').replace('{name}', nameOf(item.name, language)));
        });
        return;
      }
      const keyframes = Object.fromEntries(Object.values(presets).map((p) => [p!.name, p!.body]));
      const styled: { clip: string; prop: string; value: string | null }[] = [];
      if (item.place === 'cut') {
        const cut = on ?? cutHere()?.cut ?? null;
        if (!cut) { toast.show(t('plugin.cut.assetDrawer.noCut')); return; }
        for (const [id, slot] of [[cut.a, 'out'], [cut.b, 'in']] as const) {
          const clip = id ? filmClipOf(id) : null;
          if (clip && presets[slot]) styled.push({ clip: clip.id, prop: 'style', value: withPreset(clip.style, slot, presets[slot]!) || null });
        }
      } else {
        for (const c of lookTargets()) {
          const id = clipIdAt(filmRef.current, c.loc);
          if (!id) continue;
          let style = c.style;
          for (const slot of ['in', 'out', 'loop'] as const) if (presets[slot]) style = withPreset(style, slot, presets[slot]!);
          styled.push({ clip: id, prop: 'style', value: style || null });
        }
      }
      if (!styled.length) { toast.show(t('plugin.cut.assetDrawer.pickClips')); return; }
      void edit([{ op: 'keyframes', set: keyframes }, { op: 'props', edits: styled as never }], 'plugin.cut.history.stepDrop').then((err) => {
        if (err) toast.showError(err);
        else toast.show(t('plugin.cut.assetDrawer.added').replace('{name}', nameOf(item.name, language)));
      });
    };
    const fade = (item: LibraryItem, cut: CutRef | null, durationMs?: number) => {
      if (!cut || !item.fade) { toast.show(t('plugin.cut.assetDrawer.noCut')); return; }
      void askTransition({ kind: 'add', type: item.fade, cut, durationMs }).then((err) => { if (err) toast.show(err); });
    };
    /* the text component's clips picked, which a text style or motion goes on */
    const textTargets = () => selectedClips.flatMap((b) => {
      const clip = b.clipId && b.loc ? filmClipOf(b.clipId) : null;
      return clip && b.loc && isTextClip(clip.src) ? [{ loc: b.loc, overrides: clip.overrides }] : [];
    });
    /* a text style (or a look of one's own): a new line of words in it at the playhead, as its "+" says, whatever is
       picked (a look goes on picked words from the Text inspector's word art) */
    const textLine = (item: LibraryItem) => {
      const text = builtInItem(`${BUILT_IN}/${TEXT_COMPONENT}`);
      if (text) void place(text, item.vars ?? {}, nameOf(item.name, language), item.w ? item : text, undefined, item.words);
    };
    /* a text motion: on the words picked; none picked, a new line of words with it at the playhead */
    const textLook = (item: LibraryItem) => {
      const vars = item.vars ?? {};
      const on = textTargets();
      if (!on.length) {
        const text = builtInItem(`${BUILT_IN}/${TEXT_COMPONENT}`);
        /* its box the basic line's own (a title's taller), else the text's */
        if (text) void place(text, vars, nameOf(item.name, language), item.w ? item : text);
        return;
      }
      /* as the Text inspector puts them on: a look in place of the last one, a motion in its slot; one line of words
         refitted to its new look (editClips), several each as they are */
      const slot = item.kind === 'textmotion' && (item.group === 'in' || item.group === 'loop' || item.group === 'out') ? item.group : null;
      const next = (own: unknown[] | undefined) => (slot ? withMotion(own, slot, vars) : withRootVars(own, vars));
      const edits = on.map((c) => ({ loc: c.loc, prop: 'overrides' as const, value: next(c.overrides as unknown[] | undefined) as never }));
      void (on.length === 1 ? editClips(edits as never) : editBlocks(edits as never)).then((err) => {
        if (err) { toast.showError(err); return; }
        toast.show(t('plugin.cut.assetDrawer.looked').replace('{name}', nameOf(item.name, language)).replace('{n}', String(on.length)));
        /* a motion put on: played, so it is seen */
        const id = on.length === 1 ? clipIdAt(filmRef.current, on[0]!.loc) : null;
        if (slot && id) playTextMotion(id, slot);
      });
    };
    /** `vars`: the page's CSS variables set on the clip put in (a text style or motion on new words), named `as`, its box
        `shape`'s (libraryBox). */
    const place = async (item: LibraryItem, vars?: Record<string, string>, as?: string, shape: LibraryItem = item, nearMs?: number, says?: string) => {
      const name = as ?? nameOf(item.name, language);
      const drag = libraryDragItem(item, name);
      if (!drag) return;
      let at = snapToFrame(timeRef.current) / 1000;
      let track: number | { insert: number } = { insert: 0 };
      if (item.place === 'cut') {
        const here = cutHere(nearMs);
        if (!here) { toast.show(t('plugin.cut.assetDrawer.noCut')); return; }
        at = Math.max(0, Math.round(here.atMs - (item.durationMs ?? 0) / 2) / 1000);
        track = cutTrack(timelineTracks, here.track, at, item.durationMs ?? 0);
      }
      let taken: SavedTaken;
      try { taken = await project(projectId).takeSaved(`${BUILT_IN}/${item.id}`); } catch (e) { toast.show(e instanceof Error ? e.message : String(e)); return; }
      const before = clipIds();
      if ('path' in taken) {
        if (await addMedia({ path: taken.path, name, dir: '', size: 0, ...(item.cat === 'music' ? { soundRole: 'music' } : {}), kind: item.kind === 'file' ? drag.kind : 'audio', mtimeMs: 0, ...(drag.durationMs ? { durationMs: drag.durationMs } : {}) }, { atPlayhead: true })) {
          toast.show(t('plugin.cut.assetDrawer.added').replace('{name}', name));
          pickAdded(before);
        }
        return;
      }
      /* a template: its tracks new ones at the top, from the playhead, laid out for this picture */
      if ('clips' in taken) {
        const failed = await edit(groupInsertOps(await templateClips(`${BUILT_IN}/${item.id}`, taken.clips), at, groupInsertAt(track), editModel(), taken.keyframes), 'plugin.cut.history.stepDrop');
        if (failed) { toast.show(failed); return; }
        toast.show(t('plugin.cut.assetDrawer.added').replace('{name}', name));
        pickAdded(before);
        return;
      }
      if (!('clip' in taken)) return;
      /* in a box of its own, the page drawn at the box's size (not the picture's, shrunk into it); a line of words in a
         box that hugs them (lib/text-box) */
      const stageNow = stageRef.current ?? { w: 1920, h: 1080 };
      const shaped = libraryBox(shape, stageNow);
      /* a line of words says the default words, in a box that hugs them */
      const words = item.id === TEXT_COMPONENT ? says ?? defaultTextWords() : undefined;
      const box = shaped && words != null ? await hugText(pageUrl(item), shaped, stageNow.w, vars, words) : shaped;
      const own = (taken.clip as { overrides?: unknown[] }).overrides;
      const overrides = words != null ? withWords(vars ? withRootVars(own, vars) : own, words) : vars ? withRootVars(own, vars) : undefined;
      const clip = { ...taken.clip, ...(box ? { box, size: { w: box.w, h: box.h } } : {}), ...(overrides ? { overrides } : {}) };
      const failed = await edit([{ op: 'insert', clip: clip as never, at, track }], 'plugin.cut.history.stepDrop');
      if (failed) { toast.show(failed); return; }
      toast.show(t('plugin.cut.assetDrawer.added').replace('{name}', name));
      pickAdded(before);
    };
    /* a filter on a track of its own over the film, from the playhead, its own length: a see-through page whose
       backdrop-filter grades every layer under it (lib/library isFilterLayer); dropped on a clip, that clip alone */
    const filterLayer = async (item: LibraryItem) => {
      if (!item.filter) return;
      const name = nameOf(item.name, language);
      let taken: SavedTaken;
      try { taken = await project(projectId).takeSaved(`${BUILT_IN}/${item.id}`); } catch (e) { toast.show(e instanceof Error ? e.message : String(e)); return; }
      if (!('clip' in taken)) return;
      const before = clipIds();
      const at = snapToFrame(timeRef.current) / 1000;
      const clip = { ...taken.clip, style: `backdrop-filter: ${item.filter}` };
      const failed = await edit([{ op: 'insert', clip: clip as never, at, track: { insert: 0 } }], 'plugin.cut.history.stepDrop');
      if (failed) { toast.show(failed); return; }
      toast.show(t('plugin.cut.assetDrawer.added').replace('{name}', name));
      pickAdded(before);
    };
    /* one transition a cut, as an editor has it: what the cut has already (a transition of the timeline's, the clips'
       own ways out and in, a page of the library's over it) taken off first, then this one put on, by the library's
       actions as the film is once that is written */
    const transitionOn = async (item: LibraryItem, given?: CutRef | null, nearMs?: number) => {
      const cut = given ?? cutHere(nearMs)?.cut ?? null;
      if (!cut) { toast.show(t('plugin.cut.assetDrawer.noCut')); return; }
      const clips = editModel().flatMap((tr) => tr.clips);
      const atMs = cut.a ? clips.find((c) => c.id === cut.a)?.endMs : clips.find((c) => c.id === cut.b)?.startMs;
      const old = filmTransitions.find((x) => (cut.a ? x.a === cut.a : x.b === cut.b) && (!cut.b || x.b === cut.b || x.rest === cut.b));
      const pages = atMs == null ? [] : blocksRef.current.filter((b) => b.clipId && isTransitionPage(b.src) && b.startMs <= atMs + 60 && b.endMs >= atMs - 60);
      // Native overlaps and dips can change in a single undoable write. Removing
      // the old effect first loses the user's length and leaves a bare cut on failure.
      const timed = item.kind === 'fade' || (item.kind === 'motion' && item.lap && item.motion?.in);
      const duration = timed && old && !old.fixed ? old.endMs - old.startMs : undefined;
      if (old && duration && !pages.length && (old.rest || old.kind === 'dip-black' || old.kind === 'dip-white')) {
        return put(item, cut, nearMs, duration);
      }
      let next: CutRef = cut;
      const settle = async (write: () => Promise<string | null>) => {
        const was = libraryRef.current;
        const err = await write();
        if (err) return err;
        for (let i = 0; i < 90 && libraryRef.current === was; i++) await new Promise((r) => requestAnimationFrame(r));
        return null;
      };
      if (old) {
        const err = await settle(() => askTransition({ kind: 'remove', key: old.key }));
        if (err) { toast.show(err); return; }
        if (old.rest && cut.b === old.rest) next = { a: cut.a, b: old.b };
      }
      if (pages.length) {
        const err = await settle(() => edit(pages.map((b) => ({ op: 'remove' as const, clip: b.clipId! })), 'plugin.cut.history.stepDrop'));
        if (err) { toast.show(err); return; }
      }
      const now = old || pages.length ? libraryRef.current?.put ?? put : put;
      await now(item, next, nearMs, duration);
    };
    const put = async (item: LibraryItem, cut: CutRef, nearMs?: number, durationMs?: number) => {
      if (item.kind === 'fade') fade(item, cut, durationMs);
      else if (item.kind === 'motion') motion(item, cut, durationMs);
      else await place(item, undefined, undefined, item, nearMs);
    };
    const actions: LibraryActions = {
      add: (item) => {
        if (item.kind === 'look' && item.lut) look(item, lookTargets());
        else if (item.kind === 'look') void filterLayer(item);
        else if (item.cat === 'transition' && (item.kind === 'fade' || item.kind === 'motion' || item.place === 'cut')) void transitionOn(item);
        else if (item.kind === 'fade') fade(item, cutHere()?.cut ?? null);
        else if (item.kind === 'motion') motion(item);
        else if (item.kind === 'group') void insertTemplate(item, snapToFrame(timeRef.current) / 1000, { insert: 0 });
        else if (item.kind === 'textstyle') textLine(item);
        else if (item.kind === 'textmotion') textLook(item);
        else void place(item);
      },
      tryOut: (item) => {
        if (item?.lut) {
          trialVideos.current = videoTargets(lookTargets());
          if (!trialVideos.current.length) { setLibraryTrial(null); toast.show(t('plugin.cut.assetDrawer.pickClips')); return; }
        }
        setLibraryTrial(item);
        if (item) setLibraryTrialRound((r) => r + 1);
      },
    };
    /* a look or a fade dropped on the timeline (Timeline onApplyDrop): on that clip, on that cut */
    const applyDrop = async (file: ResourceDragItem, at: { blockId: string } | { cut: { a: string | null; b: string | null } }): Promise<string | null> => {
      const item = builtInItem(file.saved);
      if (!item) return null;
      dismissLibraryPreview.current();
      if ('cut' in at) { void transitionOn(item, at.cut); return null; }
      const block = blocksRef.current.find((b) => b.id === at.blockId);
      const clip = block?.clipId ? filmClipOf(block.clipId) : null;
      look(item, block?.loc && clip ? [{ loc: block.loc, style: clip.style }] : []);
      return null;
    };
    return { actions, applyDrop, lookTargets, place, cutHere, transitionOn, put };
  }, [language, selectedClips, editModel, projectId, addMedia, timelineTracks, edit, filmClipOf, editBlocks, editClips, playTextMotion, askTransition, t, toast, insertTemplate, filmTransitions]);
  libraryRef.current = library;
  const saveBlocks = React.useCallback((blocks: readonly TimelineBlock[], into: string, together = false) => {
    const kept = blocks.filter((b) => b.clipId);
    /* several as one: laid out as they are, from the first one's start to the last one's end */
    if (together && kept.length > 1) {
      const startMs = Math.min(...kept.map((b) => b.startMs));
      const endMs = Math.max(...kept.map((b) => b.endMs));
      /* named and pictured by the top one that draws a picture */
      const trackOf = (b: TimelineBlock) => parseFilmDocLoc(b.loc ?? '')?.track ?? 0;
      const byTrack = [...kept].sort((a, b) => trackOf(a) - trackOf(b) || a.startMs - b.startMs);
      const top = byTrack.find((b) => b.kind === 'mg' || b.kind === 'video') ?? byTrack[0]!;
      const w = top.box?.w ?? top.size?.w;
      const h = top.box?.h ?? top.size?.h;
      const name = `${top.title}${kept.length > 1 ? ` +${kept.length - 1}` : ''}`;
      void saveThings({ groups: [{ ids: kept.map((b) => b.clipId!), name, durationMs: endMs - startMs, ...(w ? { w } : {}), ...(h ? { h } : {}) }], into }, 1);
      return;
    }
    const clips = kept.map((b) => {
      const w = b.box?.w ?? b.size?.w;
      const h = b.box?.h ?? b.size?.h;
      return { id: b.clipId!, name: b.title, durationMs: Math.max(0, b.endMs - b.startMs), ...(w ? { w } : {}), ...(h ? { h } : {}) };
    });
    void saveThings({ clips, into }, clips.length);
  }, [saveThings]);
  /* one clip, or several as one (each one alone, too) */
  const hasDirections = pluginsOn.includes('autocut');
  const directions = useDirections(projectId, hasDirections);
  const { browser: directionBrowser, show: showDirections, name: directionName } = directions;
  const openDirections = React.useCallback(() => {
    pauseRef.current();
    showDirections({ frame: null });
  }, []);
  React.useEffect(() => {
    if (!hasDirections) return;
    const open = (event: Event) => {
      const chat = (event as CustomEvent).detail;
      if (!chat) return openDirections();
      if (chat.projectId !== projectId) return;
      pauseRef.current();
      showDirections({ frame: null, chat });
    };
    window.addEventListener('promptcut:broll-directions', open);
    return () => window.removeEventListener('promptcut:broll-directions', open);
  }, [hasDirections, openDirections, projectId, showDirections]);
  const styleFrame = (b: TimelineBlock) => {
    pauseRef.current();
    // Sample this exact clip, including a generated page, even when another track covers it.
    const at = timeRef.current >= b.startMs && timeRef.current < b.endMs ? timeRef.current : (b.startMs + b.endMs) / 2;
    const ms = Math.max(0, Math.round(freezeSourceMs(b, at) ?? 0));
    const path = encodeURIComponent(b.src!);
    const clip = b.clipId ? '&clip=' + encodeURIComponent(b.clipId) : '';
    const src = `/api/projects/${encodeURIComponent(projectId)}/media?what=frame&path=${path}&ms=${ms}&w=720${clip}`;
    showDirections({ frame: { src } });
  };
  const saveEntry = (blocks: readonly TimelineBlock[]): ContextMenuEntry[] => {
    const n = blocks.filter((b) => b.clipId).length;
    if (!n) return [];
    /* to a place of the person's shelf (lib/library-places): the one there, or picked from them */
    const icon = <BookmarkPlus size={14} />;
    const entries = n === 1
      ? saveToEntry(folders, { id: 'save', label: t('plugin.cut.saved.add'), many: t('plugin.cut.saved.addTo'), icon, pick: (into) => saveBlocks(blocks, into) })
      : [
        ...saveToEntry(folders, { id: 'save', label: t('plugin.cut.saved.addTogether').replace('{n}', String(n)), many: t('plugin.cut.saved.addTogetherTo').replace('{n}', String(n)), icon, pick: (into) => saveBlocks(blocks, into, true) }),
        ...saveToEntry(folders, { id: 'save-each', label: t('plugin.cut.saved.addEach'), many: t('plugin.cut.saved.addEachTo'), icon, pick: (into) => saveBlocks(blocks, into) }),
      ];
    // Linked audio is selected along with a shot. Count only the visual clips.
    const pictures = blocks.filter(b => b.clipId && b.src && !b.cue && (b.kind === 'video' || b.kind === 'mg'));
    if (!hasDirections || !pictures.length) return entries;
    const styles: ContextMenuEntry[] = [];
    if (studioChat.ask) styles.push({
      id: 'restyle-broll', label: pictures.length === 1 ? 'Restyle this shot in chat…' : 'Restyle these shots in chat…',
      icon: <MessageSquarePlus size={14}/>,
      onSelect: () => {
        pauseRef.current();
        studioChat.ask?.({
          text: 'Restyle ' + (pictures.length === 1 ? 'this shot' : 'these shots') + ' using the B-roll direction. Keep the timing and audio intact.',
          refs: pictures.map(block => filmReference(clipRef(block, refSource.current), stageRef.current)),
          send: false,
        });
      },
    });
    if (pictures.length === 1) styles.push({ id: 'save-broll-style', label: 'Save as B-roll style…', icon: <Palette size={14}/>, onSelect: () => styleFrame(pictures[0]) });
    return [...entries, ...styles];
  };
  /* caption tracks' edits are steps of the editor's history; a file written, the picture reads it again */
  React.useEffect(() => { configureCaptionTracks({ record: film.record, written: () => preview.current?.captions?.() }); }, [film.record]);
  /**
   * What is said in the film made a caption track (plugins/film/server/caption-tracks.mjs), on top: one undo step. False when
   * it was not (said why).
   */
  /* the caption tracks the library's captions act on (components/library/CaptionsPane): the captions of speech are made
     again on the top one made of what is said (SPEECH_NOTE), a caption typed in goes on the picked track */
  const captionRows = timelineTracks.filter((tr) => tr.captions && tr.docIndex != null);
  const speechRow = captionRows.find((tr) => { const vtt = cuesOf(tr.captions!.src); return vtt ? madeOfSpeech(vtt) : false; }) ?? null;
  const captionRow = captionRows.find((tr) => tr.captions?.src === cuePick?.src)
    ?? captionRows.find((tr) => !tr.locked) ?? captionRows[0] ?? null;
  const speechSrc = speechRow?.captions?.src ?? null;
  /** Captions of what `clips` say (null: all that speak): again on the speech's track, else on a new one; its file, or null. */
  const captionsFromSpeech = React.useCallback(async (clips: readonly string[] | null): Promise<string | null> => {
    /* captions there already: what is said now, in their place, their look kept (a cue's own look goes with it) */
    if (speechSrc) {
      const got = await fetch(`/api/plugins/film/projects/${encodeURIComponent(projectId)}/caption-tracks/speech${clips ? `?clips=${encodeURIComponent(clips.join(','))}` : ''}`).then((r) => (r.ok ? r.json() : null), () => null) as { text?: string } | null;
      const was = captionTrackNow(projectId, speechSrc);
      if (typeof got?.text !== 'string' || !was) { toast.show(t('plugin.cut.timeline.editFail')); return null; }
      const said = withIds(readVtt(got.text));
      if (!said.cues.length) { toast.show(t('plugin.cut.timeline.captionsNone')); return null; }
      /* its note says what its cues are now, so it follows the cuts again from here */
      let next = { ...was, notes: said.notes, cues: said.cues.map((c) => ({ ...c, settings: was.cues[0]?.settings ?? c.settings })) };
      for (const c of was.cues) next = setCueRule(next, `::cue(#${c.id})`, null);
      const why = await writeCaptionTrack(projectId, speechSrc, next, 'plugin.cut.captionTrack.stepRemake');
      if (why) { toast.show(why); return null; }
      return speechSrc;
    }
    const res = await fetch(`/api/plugins/film/projects/${encodeURIComponent(projectId)}/caption-tracks/from-subtitles`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: t('plugin.cut.captionTrack.fileName'), ...(clips ? { clips } : {}) }),
    }).catch(() => null);
    const body = await res?.json().catch(() => ({})) as { src?: string; text?: string; error?: string } | undefined;
    if (!res?.ok || !body?.src) { toast.show(body?.error ?? t('plugin.cut.timeline.editFail')); return null; }
    if (!body.text?.includes('-->')) { toast.show(t('plugin.cut.timeline.captionsNone')); return null; }
    const why = await editOps([{ op: 'captions', at: 0, captions: { src: body.src, kind: 'captions', label: t('plugin.cut.captionTrack.name') } }], 'plugin.cut.captionTrack.stepAuto');
    if (why) { toast.show(why); return null; }
    return body.src;
  }, [projectId, speechSrc, editOps, toast, t]);
  /**
   * A caption track's translation (components/CaptionInspector) put in the film just above it, its lines a little
   * higher so the two languages read one over the other: one undo step. Null, or why not.
   */
  const addTranslation = React.useCallback(async (from: string | null, src: string, language: string): Promise<string | null> => {
    const at = Math.max(0, from ? film.film?.tracks.findIndex((tr) => tr.captions?.src === from) ?? 0 : 0);
    /* alone (no track of the words said under it): where its captions were made to sit */
    const got = from ? await fetch(`/api/plugins/film/projects/${encodeURIComponent(projectId)}/caption-tracks/file?src=${encodeURIComponent(src)}`).then((r) => r.json(), () => null) as { text?: string } | null : null;
    if (typeof got?.text === 'string') {
      const above = writeVtt(placeCues(withIds(readVtt(got.text)), null, 0, -TRANSLATION_LIFT_PCT));
      await fetch(`/api/plugins/film/projects/${encodeURIComponent(projectId)}/caption-tracks/file`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ src, text: above }) }).catch(() => null);
    }
    const name = FILM_SUBTITLE_LANGUAGES.find((l) => l.code === language)?.native ?? language;
    return editOps([{ op: 'captions', at, captions: { src, kind: 'subtitles', srclang: language, label: `${t('plugin.cut.captionTrack.name')} · ${name}` } }], 'plugin.cut.captionTrack.stepTranslate');
  }, [projectId, film.film, editOps, t]);
  /** A caption put in on a caption track at a time (a caption row's menu): picked, its words to type in the inspector. */
  const addCaption = React.useCallback(async (src: string, atMs: number): Promise<string | null> => {
    if (tracksRef.current.some((tr) => tr.captions?.src === src && tr.locked)) return t('plugin.cut.timeline.trackLocked');
    const vtt = captionTrackNow(projectId, src);
    if (!vtt) return t('plugin.cut.timeline.editFail');
    if (atMs >= totalMs - 100) return t('plugin.cut.captionTrack.pastEnd');
    const made = addCue(vtt, snapToFrame(atMs) / 1000, t('plugin.cut.subtitleRow.newText'), totalMs / 1000);
    if (!made) return t('plugin.cut.subtitleRow.noRoom');
    const why = await writeCaptionTrack(projectId, src, made.vtt, 'plugin.cut.captionTrack.stepAdd');
    if (!why) { setCaptionSelection({ src, ids: new Set([made.id]) }); showCaptionLook(); }
    return why;
  }, [projectId, totalMs, showCaptionLook, t]);
  /**
   * A new caption track on top (the library's captions, components/library/CaptionsPane): of a file's captions (SRT or
   * WebVTT, `file`; from `atMs` on when it was dropped there), or with one caption at the playhead, picked, its words to
   * type in the inspector. One undo step.
   */
  const newCaptionTrack = React.useCallback(async (file: File | null, atMs = 0): Promise<string | null> => {
    let text = '';
    let picked: string | null = null;
    if (file) text = await file.text();
    else {
      const atMs = snapToFrame(timeRef.current);
      const made = atMs < totalMs - 100 ? addCue(readVtt('WEBVTT\n'), atMs / 1000, t('plugin.cut.subtitleRow.newText'), totalMs / 1000) : null;
      if (!made) { toast.show(t(atMs >= totalMs - 100 ? 'plugin.cut.captionTrack.pastEnd' : 'plugin.cut.subtitleRow.noRoom')); return null; }
      text = writeVtt(made.vtt);
      /* Extra tracks begin above the existing captions, so simultaneous lines can be read straight away. Their
         positions stay editable on the picture, independently of which timeline row they occupy. */
      if (captionRows.length) text = writeVtt(placeCues(made.vtt, null, 0, -Math.min(captionRows.length, 5) * TRANSLATION_LIFT_PCT));
      picked = made.id;
    }
    const res = await fetch(`/api/plugins/film/projects/${encodeURIComponent(projectId)}/caption-tracks/new`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: file ? file.name.replace(/\.[^.]+$/, '') : t('plugin.cut.captionTrack.fileName'), text }),
    }).catch(() => null);
    const body = await res?.json().catch(() => ({})) as { src?: string; error?: string } | undefined;
    if (!res?.ok || !body?.src) { toast.show(body?.error ?? t('plugin.cut.timeline.editFail')); return null; }
    const src = body.src;
    /* dropped at a time: its captions from there on, their words' times with them */
    const by = file && atMs > 0 ? snapToFrame(atMs) / 1000 : 0;
    if (by && typeof (body as { text?: string }).text === 'string') {
      const vtt = readVtt((body as { text: string }).text);
      const later = writeVtt({ ...vtt, cues: vtt.cues.map((c) => ({ ...c, start: c.start + by, end: c.end + by, text: shifted(c.text, by) })) });
      await fetch(`/api/plugins/film/projects/${encodeURIComponent(projectId)}/caption-tracks/file`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ src, text: later }) }).catch(() => null);
    }
    const why = await editOps([{ op: 'captions', at: 0, captions: { src, kind: 'captions', label: file ? file.name.replace(/\.[^.]+$/, '') : t('plugin.cut.captionTrack.name') } }], file ? 'plugin.cut.captionTrack.stepImport' : 'plugin.cut.captionTrack.stepNew');
    if (why) { toast.show(why); return null; }
    if (picked) { setCaptionSelection({ src, ids: new Set([picked]) }); showCaptionLook(); }
    return src;
  }, [projectId, totalMs, captionRows.length, editOps, showCaptionLook, toast, t]);
  /** A caption at the playhead: on the picked caption track, else the first unlocked one or a new track. */
  const captionHere = React.useCallback(async () => {
    const src = captionRow?.captions?.src;
    if (!src) { await newCaptionTrack(null); return; }
    const why = await addCaption(src, timeRef.current);
    if (why) toast.show(why);
  }, [captionRow, newCaptionTrack, addCaption, toast]);
  /**
   * Captions translated into `language` (the library's New captions): a caption track's (`src`), on a track just above
   * it; or captions given whole (`text`: what is said, a subtitle file), alone on a track on top.
   */
  const translateTrack = React.useCallback(async (from: { src: string } | { text: string; name: string }, language: string) => {
    const res = await fetch(`/api/plugins/film/projects/${encodeURIComponent(projectId)}/caption-tracks/translate`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...from, language }),
    }).catch(() => null);
    const body = await res?.json().catch(() => ({})) as { src?: string; error?: string; code?: string } | undefined;
    if (!res?.ok || !body?.src) {
      toast.show(body?.code === 'no-translator' ? t(studioHost?.agents ? 'plugin.cut.timeline.subtitleTranslateAgent' : 'plugin.cut.timeline.subtitleTranslateConnect') : t('plugin.cut.timeline.subtitleTranslateFailed'));
      return;
    }
    const why = await addTranslation('src' in from ? from.src : null, body.src, language);
    if (why) toast.show(why);
  }, [projectId, addTranslation, toast, t]);
  /** Subtitle files (SRT, WebVTT) among files dropped on the timeline or the picture: each a caption track from `atMs`. */
  const takeSubtitleFiles = React.useCallback((files: File[], atMs: number): File[] => {
    const subtitles = files.filter((f) => /\.(srt|vtt)$/i.test(f.name));
    for (const f of subtitles) void newCaptionTrack(f, atMs);
    return files.filter((f) => !subtitles.includes(f));
  }, [newCaptionTrack]);
  /* the captions of what is said kept in step with the film (server caption-tracks syncSpeechCaptions), from the
     transcripts as they are: a voice made with its words timed is never heard again. Asked as the project opens and
     whenever what is said changes (a voice put in, a clip cut or moved); not part of the person's undo */
  /* the media the film's words come from: their clips are marked on the timeline */
  const transcribedSrcs = React.useMemo(() => new Set((subs.captions?.cues ?? []).flatMap((c) => (c.src ? [c.src.replace(/#.*$/, '')] : []))), [subs.captions]);
  /* the caption inspector's Info: a caption track's badge, name and language, and where its captions come from */
  const captionInfoOf = React.useCallback((src: string): CaptionTrackInfo => {
    const row = captionRows.find((tr) => tr.captions?.src === src);
    const track = row?.docIndex != null ? film.film?.tracks[row.docIndex]?.captions : undefined;
    const vtt = cuesOf(src);
    const clips = vtt ? speechClips(vtt) : null;
    return {
      badge: row?.badge ?? null, label: track?.label ?? null, language: track?.srclang ?? null,
      speech: vtt && madeOfSpeech(vtt) ? { clips: clips ? clips.map((src) => src.replace(/^.*\//, '')) : null, auto: untouchedSpeech(vtt) } : null,
    };
  }, [captionRows, film.film, cuesOf]);
  /**
   * The words of captions cut out of the film, picture and sound with them (the caption inspector's Info): each stretch
   * (those that touch as one) taken out and the film closed up, the last first, each planned on the film the one
   * before made.
   */
  const cutRanges = React.useCallback(async (ranges: readonly { startMs: number; endMs: number }[]): Promise<string | null> => {
    const joined: { startMs: number; endMs: number }[] = [];
    for (const r of [...ranges].sort((a, b) => a.startMs - b.startMs)) {
      const last = joined.at(-1);
      if (last && r.startMs <= last.endMs + 1) last.endMs = Math.max(last.endMs, r.endMs);
      else joined.push({ ...r });
    }
    for (const r of joined.reverse()) {
      const before = filmRef.current;
      const plan = planCutRange(editModel(), r);
      if (!plan.ops.length) continue;
      const why = await edit(plan.ops, 'plugin.cut.captionTrack.stepCut');
      if (why) { toast.show(why); return why; }
      for (let i = 0; i < 80 && filmRef.current === before; i += 1) await new Promise((done) => window.setTimeout(done, 25));
      await new Promise((done) => requestAnimationFrame(() => done(null)));
    }
    return null;
  }, [editModel, edit, toast]);
  /* the clips that speak, for the library's New captions to choose from: with a transcript, or wanting one */
  const heardClips = React.useMemo(() => {
    const wanting = new Set(subs.captions?.untranscribed ?? []);
    return timelineTracks.flatMap((tr) => (tr.muted || tr.hidden ? [] : tr.blocks.flatMap((b) => {
      const src = b.src?.replace(/#.*$/, '');
      if (!b.clipId || !src || b.cue || b.disabled) return [];
      const transcribed = transcribedSrcs.has(src);
      return transcribed || wanting.has(src) ? [{ clipId: b.clipId, name: b.title || src, src, startMs: b.startMs, endMs: b.endMs, transcribed }] : [];
    })));
  }, [timelineTracks, transcribedSrcs, subs.captions]);
  /* the clips with no transcript ticked to be transcribed for New captions (there and on the timeline): ticked by
     themselves only while nothing in the film has its words yet (then they are what speaks; else most likely music) */
  const [captionTicks, setCaptionTicks] = React.useState<ReadonlyMap<string, boolean>>(() => new Map());
  const [captionChoosing, setCaptionChoosing] = React.useState(false);
  const captionPicked = React.useMemo(() => {
    const anyReady = heardClips.some((h) => h.transcribed);
    return new Set(heardClips.filter((h) => !h.transcribed && (captionTicks.get(h.clipId) ?? !anyReady)).map((h) => h.clipId));
  }, [heardClips, captionTicks]);
  const pickCaptionClip = React.useCallback((clipId: string, on: boolean) => setCaptionTicks((m) => new Map(m).set(clipId, on)), []);
  const timelineCaptionPick = React.useMemo(() => (captionChoosing ? {
    lit: new Set(heardClips.filter((h) => h.transcribed || captionPicked.has(h.clipId)).map((h) => h.clipId)),
    choosable: new Set(heardClips.filter((h) => !h.transcribed).map((h) => h.clipId)),
    picked: captionPicked,
    toggle: (clipId: string) => pickCaptionClip(clipId, !captionPicked.has(clipId)),
  } : null), [captionChoosing, heardClips, captionPicked, pickCaptionClip]);
  const saidKey = subs.captions ? JSON.stringify(subs.captions.cues.map((c) => [c.startMs, c.durMs, c.text])) : null;
  React.useEffect(() => {
    if (saidKey == null) return undefined;
    let gone = false;
    const timer = window.setTimeout(() => {
      void fetch(`/api/plugins/film/projects/${encodeURIComponent(projectId)}/caption-tracks/sync`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: t('plugin.cut.captionTrack.fileName'), label: t('plugin.cut.captionTrack.name') }),
      }).then((r) => (r.ok ? r.json() : null), () => null).then((body: { made?: string } | null) => { if (!gone && body?.made) toast.show(t('plugin.cut.captionTrack.autoMade')); });
    }, 300);
    return () => { gone = true; window.clearTimeout(timer); };
  }, [projectId, saidKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const relinkInputRef = React.useRef<HTMLInputElement>(null);
  const relinkTarget = React.useRef<TimelineBlock | null>(null);
  const relinkBlock = React.useCallback(async (block: TimelineBlock, path: string | null) => {
    if (!block.loc) return;
    if (path == null) { relinkTarget.current = block; relinkInputRef.current?.click(); return; }
    const error = await editBlocks([{ loc: block.loc, prop: 'src', value: path }]);
    if (error) toast.show(error);
  }, [editBlocks, toast]);
  /* media files gone to the trash take their clips off the timeline, in one step a person can undo. Studio cannot take
     a file back from the system's trash: undone, the clips come back, and a file still not there is named, to be put
     back from the trash or relinked (its clips show missing till then) */
  const dropClipsForAssets = React.useCallback((paths: readonly string[]): Promise<string | null> => {
    const doomed = blocksRef.current.filter((b) => !!b.src && paths.some((p) => srcHitsAsset(b.src!, p)));
    const ops: Op[] = doomed.flatMap((b) => (b.clipId ? [{ op: 'remove' as const, clip: b.clipId }] : []));
    if (!ops.length) return Promise.resolve(null);
    const gone = doomed.flatMap((b) => (b.clipId ? [b.clipId] : []));
    const label = gone.length <= 2 ? clipStep('plugin.cut.history.stepRemoved', gone) : 'plugin.cut.history.stepRemove';
    const files = [...paths];
    const outside: OutsideStep = {
      undo: async () => {
        const listed = await fetch(`${projectApi}/files`).then((r) => (r.ok ? r.json() : null), () => null) as { files?: { path: string }[]; pages?: { path: string }[] } | null;
        const there = new Set([...listed?.files ?? [], ...listed?.pages ?? []].map((f) => f.path));
        const missing = listed ? files.filter((p) => !there.has(p)) : [];
        if (missing.length) {
          toast.show(t('plugin.cut.exportCenter.missingMedia').replace('{n}', String(missing.length))
            .replace('{files}', missing.slice(0, 3).map((f) => f.split('/').pop()).join(', ') + (missing.length > 3 ? ', …' : '')));
        }
        return null;
      },
      /* made again: the clips off once more; the files stay where they are now */
      redo: async () => null,
    };
    /* a caption's cue is taken off by its file (edit's cue path), which an outside step would skip */
    return edit(ops, label, false, doomed.some((b) => b.cue) ? undefined : outside);
  }, [edit, projectApi, toast, t]);
  /* markers, solo, track heights, loudness, freeze frame, replace (use-editor-tools); a replacement from this computer
     is picked and brought in as the media pane's Import does (pickReplacement, below) */
  const pickReplacementRef = React.useRef<(family: ReplaceFamily) => Promise<string | null>>(async () => null);
  const pickReplacement = React.useCallback((family: ReplaceFamily) => pickReplacementRef.current(family), []);
  const tools = useEditorTools({
    projectId, tracks: timelineTracks, heights: trackHeights, film: film.film, settings, patchSettings, player, timeRef, seek: scrubCommit, edit: editOps, record: film.record,
    editModel, selectedClipIds: selectedKeys, listing, toast, pickFile: pickReplacement,
  });
  /*
   * ── Change film speed (lib/clip-retime planRetime): every track faster or slower by one factor, picture and sound in
   * sync. film.html, the caption tracks' files and the film's markers change in one undo step. ──
   */
  const [retimeOpen, setRetimeOpen] = React.useState(false);
  const openRetime = React.useCallback(() => setRetimeOpen(true), []);
  const closeRetime = React.useCallback(() => setRetimeOpen(false), []);
  const retimeMarkersStep = tools.retimeMarkersStep;
  const retimeFacts = React.useCallback(() => ({
    speedable: new Set(blocksRef.current.filter((b) => b.clipId && canChangeSpeed(b)).map((b) => b.clipId!)),
    fades: clipFades,
    styleOf: (id: string) => filmClipOf(id)?.style,
  }), [clipFades, filmClipOf]);
  const retimeInfo = React.useMemo(() => {
    if (!retimeOpen) return null;
    const model = editModel();
    const facts = retimeFacts();
    return {
      range: retimeRange(model, facts.speedable),
      lengthAt: (factor: number) => planRetime(model, factor, facts).lengthMs,
      lockedTracks: (filmRef.current?.tracks ?? []).filter((tr) => tr.locked && tr.clips.length).length,
      /* pages have no speed: they are made shorter or longer, their own animation at its own pace */
      pages: (filmRef.current?.tracks ?? []).filter((tr) => !tr.locked).flatMap((tr) => tr.clips).filter((c) => filmSrcIsPage(c.src)).length,
    };
  }, [retimeOpen, editModel, retimeFacts]);
  const retimeFilm = React.useCallback(async (factor: number): Promise<string | null> => {
    const current = filmRef.current;
    if (!current) return t('plugin.cut.timeline.editFail');
    const plan = planRetime(editModel(), factor, retimeFacts());
    /* the caption tracks' cues are on the film's time: their files, retimed, are written first (put back if refused) */
    const files = current.tracks.flatMap((tr) => {
      const vtt = tr.captions && !tr.locked ? captionTrackNow(projectId, tr.captions.src) : null;
      return vtt && tr.captions ? [{ src: tr.captions.src, next: retimeVtt(vtt, factor) }] : [];
    });
    const cues = files.length ? await writeCaptionTracksWith(projectId, files) : null;
    if (typeof cues === 'string') return cues;
    /* the film's markers too, made before the film's edit as the caption files are (and put back with them) */
    const markers = retimeMarkersStep(factor);
    const marked = markers ? await markers.redo() : null;
    if (marked) { await cues?.undo(); return marked; }
    const steps = [cues, markers].filter((s): s is OutsideStep => Boolean(s));
    const outside: OutsideStep | undefined = steps.length ? {
      undo: async () => { for (const s of [...steps].reverse()) { const why = await s.undo(); if (why) return why; } return null; },
      redo: async () => { for (const s of steps) { const why = await s.redo(); if (why) return why; } return null; },
    } : undefined;
    const label = 'plugin.cut.history.stepRetimeFilm';
    if (!plan.ops.length) {
      if (outside) filmRecord(label, outside);
      return null;
    }
    const why = await edit(plan.ops, label, true, outside);
    if (why) { await markers?.undo(); await cues?.undo(); }
    return why;
  }, [editModel, retimeFacts, projectId, retimeMarkersStep, edit, filmRecord, t]);
  const applyRetime = React.useCallback(async (factor: number) => {
    const why = await retimeFilm(factor);
    if (!why) setRetimeOpen(false);
    return why;
  }, [retimeFilm]);
  /* the timeline's menus offer it too: on the ruler, and on empty space (a film with clips) */
  const filmHasClips = Boolean(film.film?.tracks.some((tr) => tr.clips.length));
  const timelineFilmItem = React.useMemo(() => (filmHasClips ? {
    id: 'retime-film', label: t('plugin.cut.retime.open'), icon: <Gauge size={14} />, shortcut: keyHint('speed'), onSelect: openRetime,
  } : undefined), [filmHasClips, t, keyHint, openRetime]);
  const toolsRulerMenu = tools.timeline.rulerMenu;
  /* the sound's meters beside the time: there until hidden, in Studio; in Promptcut's app not there until asked for
     (a right click on the time, or the timeline's own menu, shows them), so the bar is the time and the transport */
  const [showMeters, setShowMeters] = React.useState(() => {
    try { const kept = readKeptValue(localStorage, AUDIO_METERS_KEY); return APP ? kept === 'shown' : kept !== 'hidden'; }
    catch { return !APP; }
  });
  const [metersInTimeline, setMetersInTimeline] = React.useState(() => {
    try { return readKeptValue(localStorage, AUDIO_METERS_POSITION_KEY) === 'right'; }
    catch { return false; }
  });
  const meterTrigger = React.useRef<HTMLButtonElement>(null);
  const [meterMenu, setMeterMenu] = React.useState<{ x: number; y: number; flipTo?: number } | null>(null);
  const openMeterMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    if (e.type === 'click') {
      const rect = e.currentTarget.getBoundingClientRect();
      setMeterMenu(current => current?.flipTo !== undefined ? null : { x: rect.left, y: rect.bottom + 4, flipTo: rect.top - 4 });
    } else {
      setMeterMenu({ x: e.clientX, y: e.clientY });
    }
  };
  const meterVisibilityItem = React.useMemo(() => ({
    id: 'audio-meters',
    label: t(showMeters ? 'plugin.cut.editorTools.metersHide' : 'plugin.cut.editorTools.metersShow'),
    onSelect: () => {
      setShowMeters(!showMeters);
      try {
        if (showMeters) localStorage.setItem(AUDIO_METERS_KEY, 'hidden');
        else if (APP) localStorage.setItem(AUDIO_METERS_KEY, 'shown');
        else localStorage.removeItem(AUDIO_METERS_KEY);
      } catch { /* still applied in this editor */ }
    },
  }), [showMeters, t]);
  const moveMeters = () => {
    setMetersInTimeline(!metersInTimeline);
    try {
      if (metersInTimeline) localStorage.removeItem(AUDIO_METERS_POSITION_KEY);
      else localStorage.setItem(AUDIO_METERS_POSITION_KEY, 'right');
    } catch { /* still applied in this editor */ }
  };
  const timelineMetersShown = metersInTimeline && showMeters;
  const timelineMeterItem = metersInTimeline ? meterVisibilityItem : undefined;
  const shownTracks = React.useMemo(() => foldHeads(tools.tracks, foldedHeads), [tools.tracks, foldedHeads]);
  const organizeTimelineTracks = React.useCallback(async () => {
    const current = filmRef.current;
    if (!current) return;
    if (current !== film.film || pendingDrops.length) { toast.show(t('plugin.cut.timeline.applying')); return; }
    const durations = new Map<string, number>();
    for (const span of spans) if (span.native != null) durations.set(span.src, span.native);
    for (const [src, fact] of mediaFacts) if (fact.duration != null) durations.set(src, fact.duration);
    const protectedTracks = new Set(tools.timeline.solo.tracks);
    if (mainTrack != null) protectedTracks.add(mainTrack);
    for (const row of shownTracks) {
      if (row.docIndex != null && (row.main || row.height != null)) protectedTracks.add(row.docIndex);
    }
    const protectedClips = new Set(clipFades.keys());
    for (const tr of filmTransitions) {
      for (const id of [tr.a, tr.b, tr.rest, tr.white]) if (id) protectedClips.add(id);
    }
    const ops = organizeTracks(current, durations, protectedTracks, protectedClips);
    if (!ops.length) { toast.show(t('plugin.cut.timeline.organizeTracksNone')); return; }
    const why = await edit(ops, 'plugin.cut.history.stepTrackOrganize');
    if (why) toast.showError(why);
  }, [film.film, pendingDrops, spans, mediaFacts, shownTracks, tools.timeline.solo.tracks, mainTrack, clipFades, filmTransitions, edit, toast, t]);
  /* a template put in as one compound clip: its film read from its folder (TemplateFilmSection keeps each) */
  const loadTemplateFilm = React.useCallback(async (dir: string) => (await filmApi.readPartFilm(projectId, dir)).film as unknown as FilmValue, [projectId]);
  /*
   * What the inspector offers of a template put in as one compound clip (`block`, its film `film` in `dir`): its places,
   * words, looks, switches, pictures and sound (lib/template-instance filmTemplate). A change writes its film again in a
   * folder of its own and shows the clip from there: one step, undone as any other, the film before kept as it was.
   */
  const templateFilmHost = React.useCallback((block: TimelineBlock, dir: string, film: FilmValue): TemplateHost => {
    const offered = filmTemplate(film.tracks as never);
    const item = builtInItem(`${BUILT_IN}/${templateOfFolder(dir)}`);
    const clipOf = (id: string) => film.tracks.flatMap((tr) => tr.clips).find((c) => c.id === id) as unknown as Clip | undefined;
    /* a file of its film as the project names it */
    const outer = (src: string) => srcOutOf(src.split('#')[0]!, dir);
    const lenOf = (c: Clip) => Math.round(((c.time?.[1] ?? 0) - (c.time?.[0] ?? 0)) * 1000);
    const own = (kind: 'picture' | 'sound') => (listing?.files ?? []).filter((f) => (kind === 'sound' ? f.kind === 'audio' : f.kind === 'video' || f.kind === 'image') && !fromLibrary(f.path));
    /* the film as it is to be, written in a folder of its own; the clip shown from there (and changed so, `also`) */
    const rewriteFilm = async (next: FilmValue, label: string, also: { prop: string; value: unknown }[] = [], name = dir.split('/').pop()!.replace(/-\d+$/, '')) => {
      let made: string;
      try { ({ folder: made } = await filmApi.writePartFilm(projectId, name, next as unknown as Film)); } catch (e) { toast.showError(e instanceof Error ? e.message : String(e)); return; }
      keepTemplateFilm(made, next);
      const err = await edit([{ op: 'props', edits: [{ clip: block.clipId!, prop: 'src', value: `${made}/film.html` }, ...also.map((x) => ({ clip: block.clipId!, ...x }))] }] as never, label);
      if (err) toast.showError(err);
    };
    const rewrite = (ops: Op[], label: string) => rewriteFilm(applyOps(film, ops as never) as FilmValue, label);
    const step = `history.stepReplaced|${block.clipId}`;
    /* a file of the project in a place (or the sound's): its edits */
    const putEdits = (id: string, file: { path: string; kind: string; durationMs?: number }) => {
      const c = clipOf(id);
      const plan = c ? replaceClip(c, lenOf(c), { ...file, path: srcInto(file.path, dir) }) : null;
      return plan && !('error' in plan) ? plan.edits.map((e) => ({ clip: id, ...e })) : [];
    };
    const put = (id: string, file: { path: string; kind: string; durationMs?: number }) => {
      const edits = putEdits(id, file);
      if (edits.length) void rewrite([{ op: 'props', edits }] as never, step);
    };
    const fileEntries = (id: string, kind: 'picture' | 'sound'): ContextMenuEntry[] => [
      ...own(kind).map((f) => ({ id: `use:${f.path}`, label: f.name, onSelect: () => put(id, f) })),
      ...(own(kind).length ? [{ id: 'sep', separator: true as const }] : []),
      { id: 'computer', label: t('plugin.cut.template.import'), onSelect: () => { void pickReplacement(kind).then((path) => { if (path) put(id, { path, kind: kind === 'sound' ? 'audio' : PICTURE_FILE.test(path) ? 'image' : 'video' }); }); } },
    ];
    const setOverrides = (pairsOf: { clip: string; value: unknown }[], label: string) => {
      if (pairsOf.length) void rewrite([{ op: 'props', edits: pairsOf.map((x) => ({ clip: x.clip, prop: 'overrides', value: x.value })) }] as never, label);
    };
    const switchOf = (key: string) => offered.switches.find((s) => `${s.clip} ${s.prop.name}` === key);
    const pictureOf = (key: string) => offered.pictures.find((s) => `${s.clip} ${s.prop.name}` === key);
    const thumbOf = (src: string, ms = 0) => {
      const path = outer(src);
      return PICTURE_FILE.test(path) ? `${folder}${path.split('/').map(encodeURIComponent).join('/')}`
        : /\.html?$/i.test(path) ? null : `/api/projects/${encodeURIComponent(projectId)}/media?what=frame&path=${encodeURIComponent(path)}&ms=${ms}&w=200`;
    };
    const empty = offered.places.filter((s) => s.empty).map((s) => s.clip);
    const placeFiles = (paths: string[], ids: string[]) => ids.flatMap((id, i) => {
      const path = paths[i];
      if (!path) return [];
      const f = listing?.files.find((x) => x.path === path);
      return putEdits(id, { path, kind: f?.kind ?? (PICTURE_FILE.test(path) ? 'image' : 'video'), ...(f?.durationMs ? { durationMs: f.durationMs } : {}) });
    });
    return {
      instance: { mark: dir, id: templateOfFolder(dir), clips: film.tracks.flatMap((tr) => tr.clips.map((c) => c.id)), slots: offered.places, words: offered.words },
      name: item ? nameOf(item.name, language) : dir,
      slotOf: (id) => { const c = clipOf(id); return { durMs: c ? lenOf(c) : 0, thumb: c ? thumbOf(c.src, Math.round((c.time?.[0] ?? 0) * 1000)) : null }; },
      pickEntries: (id) => fileEntries(id, 'picture'),
      put: (id, file) => put(id, file),
      fill: own('picture').length && empty.length ? () => {
        const used = new Set(filmRef.current?.tracks.flatMap((tr) => tr.clips.map((c) => c.src.split('#')[0]!)) ?? []);
        const picks = fillFor(empty.length, own('picture'), used);
        const edits = placeFiles(picks.map((f) => f.path), empty);
        if (edits.length) void rewrite([{ op: 'props', edits }] as never, step);
      } : null,
      pickMany: () => setTemplateAsk({
        name: item ? nameOf(item.name, language) : dir,
        slots: offered.places.map((s) => { const c = clipOf(s.clip); return c ? lenOf(c) : 0; }),
        use: (paths) => { const edits = placeFiles(paths, offered.places.map((s) => s.clip)); if (edits.length) void rewrite([{ op: 'props', edits }] as never, step); },
      }),
      setWord: (w, text) => { const c = clipOf(w.clip); if (c) setOverrides([{ clip: w.clip, value: withText(c.overrides as never, w.at, w.n, text) }], 'plugin.cut.history.stepEdit'); },
      pageUrl: (id) => { const c = clipOf(id); return c && folder ? `${folder}${outer(c.src)}` : null; },
      pickAll: null,
      looks: offered.looks.map((l) => { const c = clipOf(l.clips[0]!); return { key: `${l.var} ${l.name}`, name: l.name, var: l.var, value: l.value, page: c && folder ? `${folder}${outer(c.src)}` : null }; }),
      setLook: (key, value) => {
        const look = offered.looks.find((l) => `${l.var} ${l.name}` === key);
        if (look) setOverrides(look.clips.flatMap((id) => { const c = clipOf(id); return c ? [{ clip: id, value: withVar(c.overrides as never, look.var, value) }] : []; }), 'plugin.cut.history.stepStyle');
      },
      switches: offered.switches.map((s) => ({ key: `${s.clip} ${s.prop.name}`, name: s.prop.name, on: s.on })),
      setSwitch: (key, on) => { const s = switchOf(key); const c = s ? clipOf(s.clip) : null; if (s && c) setOverrides([{ clip: s.clip, value: withPropValue(c.overrides as never, s.prop, on ? null : false) }], 'plugin.cut.history.stepStyle'); },
      pictures: offered.pictures.map((s) => {
        const c = clipOf(s.clip);
        const page = c ? outer(c.src) : '';
        const at = s.value ? new URL(s.value, `http://x/${page}`).pathname.slice(1) : null;
        return { key: `${s.clip} ${s.prop.name}`, name: s.prop.name, thumb: at && folder ? `${folder}${at}` : null };
      }),
      pictureEntries: (key) => {
        const s = pictureOf(key);
        const c = s ? clipOf(s.clip) : null;
        if (!s || !c) return [];
        const set = (path: string) => setOverrides([{ clip: s.clip, value: withPropValue(c.overrides as never, s.prop, relativeTo(outer(c.src), path)) }], 'plugin.cut.history.stepEdit');
        return [
          ...own('picture').filter((f) => f.kind === 'image').map((f) => ({ id: `use:${f.path}`, label: f.name, onSelect: () => set(f.path) })),
          { id: 'computer', label: t('plugin.cut.template.import'), onSelect: () => { void pickReplacement('picture').then((path) => { if (path) set(path); }); } },
        ];
      },
      frameOf: (id) => {
        const c = clipOf(id);
        if (!c) return null;
        const path = outer(c.src);
        const video = !PICTURE_FILE.test(path) && !/\.html?$/i.test(path);
        const dur = listing?.files.find((f) => f.path === path)?.durationMs;
        return { frame: placeFrame(typeof c.style === 'string' ? c.style : undefined), inSec: video ? c.time?.[0] ?? 0 : null, maxIn: video && dur ? Math.max(0, dur / 1000 - lenOf(c) / 1000) : 0 };
      },
      setFrame: (id, frame) => { const c = clipOf(id); if (c) void rewrite([{ op: 'props', edits: [{ clip: id, prop: 'style', value: withPlaceFrame(typeof c.style === 'string' ? c.style : undefined, frame) }] }] as never, 'plugin.cut.history.stepStyle'); },
      setIn: (id, sec) => { const c = clipOf(id); if (c) void rewrite([{ op: 'props', edits: [{ clip: id, prop: 'time', value: [Math.round(sec * 1000) / 1000, Math.round((sec + lenOf(c) / 1000) * 1000) / 1000] }] }] as never, 'plugin.cut.history.stepStyle'); },
      setLooks: (values) => {
        const edits = new Map<string, unknown>();
        for (const [key, value] of values) {
          const look = offered.looks.find((l) => `${l.var} ${l.name}` === key);
          for (const id of look?.clips ?? []) {
            const had = edits.get(id) ?? clipOf(id)?.overrides;
            edits.set(id, withVar(had as never, look!.var, value));
          }
        }
        setOverrides([...edits].map(([clip, value]) => ({ clip, value })), 'plugin.cut.history.stepStyle');
      },
      length: filmLength(film.tracks as never),
      setLength: (sec) => { void rewriteFilm(retimedTemplate(film as never, sec) as FilmValue, 'plugin.cut.history.stepStyle', [{ prop: 'time', value: [0, Math.round(sec * 1000) / 1000] }]); },
      swapOptions: (templateItemsRef.current ?? []).map((i) => ({ id: i.id, name: nameOf(i.name, language) })),
      swapTo: (id) => {
        const next = builtInItem(`${BUILT_IN}/${id}`);
        if (next) void (async () => {
          const made = await buildTemplateFilm(next);
          if (!made) return;
          /* the person's own clips into its places in order, and the words they changed into its words in order */
          const mine = offered.places.filter((p) => !p.empty).map((p) => clipOf(p.clip)!).filter(Boolean);
          const into = filmTemplate(made.film.tracks as never);
          const innerOf = (id2: string) => made.film.tracks.flatMap((tr) => tr.clips).find((c) => c.id === id2) as unknown as Clip;
          const edits: { clip: string; prop: string; value: unknown }[] = [];
          into.places.forEach((p, i) => {
            const from = mine[i];
            if (!from) return;
            const path = outer(from.src);
            const f = listing?.files.find((x) => x.path === path);
            const c = innerOf(p.clip);
            const plan = replaceClip(c, lenOf(c), { path: srcInto(path, `${PARTS}/${made.name}`), kind: f?.kind ?? (PICTURE_FILE.test(path) ? 'image' : 'video'), ...(f?.durationMs ? { durationMs: f.durationMs } : {}) });
            if (!('error' in plan)) edits.push(...plan.edits.map((e) => ({ clip: p.clip, ...e })));
          });
          /* the words the person wrote: not those the template has of its own (its saved.json's) */
          const own = new Map<string, string>();
          try {
            const was = (await (await fetch(libraryUrl(`${templateOfFolder(dir)}/saved.json`))).json()) as { clips?: { clip: { src?: string; overrides?: { at?: string; n?: number; text?: string }[] } }[] };
            for (const c of was.clips ?? []) for (const o of c.clip.overrides ?? []) if (typeof o.text === 'string') own.set(`${(c.clip.src ?? '').split('/').pop()} ${o.at} ${o.n ?? ''}`, o.text);
          } catch { /* none known: every word set is the person's */ }
          const said = offered.words.filter((w) => w.text != null && own.get(`${(clipOf(w.clip)?.src ?? '').split('#')[0]!.split('/').pop()} ${w.at} ${w.n ?? ''}`) !== w.text);
          into.words.forEach((w, i) => {
            const was = said[i];
            if (was) edits.push({ clip: w.clip, prop: 'overrides', value: withText(innerOf(w.clip).overrides as never, w.at, w.n, was.text) });
          });
          const film2 = edits.length ? applyOps(made.film, [{ op: 'props', edits }] as never) as FilmValue : made.film;
          await rewriteFilm(film2, 'plugin.cut.history.stepEdit', [{ prop: 'time', value: [0, made.length] }], made.name);
        })();
      },
      sounds: offered.sounds.map((s) => ({ key: s.clip, name: outer(s.src).split('/').pop() ?? s.src })),
      soundEntries: (key) => [
        ...fileEntries(key, 'sound'),
        { id: 'sep-off', separator: true as const },
        { id: 'remove', label: t('plugin.cut.timeline.removeBlock'), danger: true, onSelect: () => { void rewrite([{ op: 'remove', clip: key }] as never, 'plugin.cut.history.stepRemove'); } },
      ],
    };
  }, [listing, language, projectId, edit, toast, folder, t, pickReplacement, buildTemplateFilm]);
  /*
   * A template's clip made longer or shorter on the timeline (its `start` / `end`): its film retimed to that length
   * (lib/template-instance retimedTemplate: its places stretch, its opening and its end keep their time) and written
   * in a folder of its own, the clip shown from there from its start, in the same edit.
   */
  retimeRef.current = async (ops) => {
    const out: Op[] = [];
    for (const op of ops) {
      if (op.op !== 'props') { out.push(op); continue; }
      const edits = [...(op as { edits: { clip: string; prop: string; value: unknown }[] }).edits];
      for (const id of new Set(edits.filter((e) => e.prop === 'start' || e.prop === 'end').map((e) => e.clip))) {
        const clip = filmRef.current?.tracks.flatMap((tr) => tr.clips).find((c) => c.id === id);
        const dir = templateFolderOf(clip?.src);
        if (!clip || !dir) continue;
        const film = await loadTemplateFilm(dir).catch(() => null);
        if (!film) continue;
        const was = filmLength(film.tracks as never);
        const time = (clip as { time?: number[] }).time ?? [0, was];
        const startE = edits.find((e) => e.clip === id && e.prop === 'start');
        const endE = edits.find((e) => e.clip === id && e.prop === 'end');
        const from = startE ? Number(startE.value ?? 0) : time[0] ?? 0;
        const to = endE ? Number(endE.value ?? was) : time[1] ?? was;
        const len = Math.round((to - from) * 1000) / 1000;
        if (!(len > 0.2) || Math.abs(len - was) < 0.01) continue;
        let made: string;
        try { ({ folder: made } = await filmApi.writePartFilm(projectId, dir.split('/').pop()!.replace(/-\d+$/, ''), retimedTemplate(film as never, len) as unknown as Film)); } catch { continue; }
        keepTemplateFilm(made, retimedTemplate(film as never, len));
        for (let i = edits.length - 1; i >= 0; i--) if (edits[i]!.clip === id && (edits[i]!.prop === 'start' || edits[i]!.prop === 'end')) edits.splice(i, 1);
        edits.push({ clip: id, prop: 'src', value: `${made}/film.html` }, { clip: id, prop: 'start', value: 0 }, { clip: id, prop: 'end', value: len });
      }
      out.push({ ...op, edits } as Op);
    }
    return out;
  };
  /* a file dropped on a template's clip on the timeline: in the place playing where it was dropped (else the nearest) */
  const dropOnTemplate = React.useCallback(async (block: TimelineBlock, file: ResourceDragItem, atMs: number) => {
    const dir = templateFolderOf(block.src);
    if (!dir) return;
    const film = await loadTemplateFilm(dir).catch(() => null);
    if (!film) return;
    const at = (atMs - block.startMs) / 1000 + (block.inMs ?? 0) / 1000;
    const places = filmTemplate(film.tracks as never).places.map((s) => film.tracks.flatMap((tr) => tr.clips).find((c) => c.id === s.clip)!) as unknown as { id: string; at?: number; time?: readonly number[] }[];
    const span = (c: { at?: number; time?: readonly number[] }) => [c.at ?? 0, (c.at ?? 0) + ((c.time?.[1] ?? 0) - (c.time?.[0] ?? 0))] as const;
    const here = places.find((c) => { const [a, b] = span(c); return at >= a && at < b; })
      ?? [...places].sort((p, q) => Math.abs(span(p)[0] - at) - Math.abs(span(q)[0] - at))[0];
    if (here) templateFilmHost(block, dir, film).put(here.id, file);
  }, [loadTemplateFilm, templateFilmHost]);
  const replaceDroppedAsset = React.useCallback(async (block: TimelineBlock, file: ResourceDragItem, atMs: number): Promise<string | null> => {
    let source: ResourceDragItem & ReplaceFile = file;
    if (file.fromProject) {
      try { source = { ...file, path: await project(projectId).fileFrom(file.fromProject, file.path) }; } catch (e) { return e instanceof Error ? e.message : String(e); }
      delete source.fromProject;
    }
    if (file.saved) {
      const item = builtInItem(file.saved);
      if (item?.kind === 'group') return t('plugin.cut.editorTools.replaceKind');
      const taken = await project(projectId).takeSaved(item?.kind === 'textstyle' ? `${BUILT_IN}/${TEXT_COMPONENT}` : file.saved);
      if ('clips' in taken) return t('plugin.cut.editorTools.replaceKind');
      source = { ...file, path: 'path' in taken ? taken.path : taken.clip.src,
        ...(item?.cat === 'effect' && 'clip' in taken ? { effect: taken.clip as Pick<Clip, 'attrs' | 'style'> } : {}) };
    }
    const target = blocksRef.current.find((b) => b.clipId === block.clipId);
    if (!target || target.src !== block.src) return t('plugin.cut.timeline.editFail');
    if (lockedSelectionRef.current.has(target.clipId ?? target.id)) return t('plugin.cut.timeline.trackLocked');
    if (templateFolderOf(target.src)) {
      await dropOnTemplate(target, source, atMs);
      return null;
    }
    return tools.timeline.onReplaceDrop(target, source);
  }, [dropOnTemplate, projectId, t, tools.timeline.onReplaceDrop]);
  /* a template of the library the picked clip belongs to: its places for pictures, its words, picked whole
     (TemplateSection, lib/template-instance) */
  const templateSection = React.useCallback((blocks: readonly TimelineBlock[]): React.ReactNode => {
    /* put in as one compound clip: its film's */
    const one = blocks.length === 1 ? blocks[0]! : null;
    const dir = one ? templateFolderOf(one.src) : null;
    if (one && dir) return <TemplateFilmSection key={dir} folder={dir} load={loadTemplateFilm} hostOf={(film) => templateFilmHost(one, dir, film)} />;
    const value = filmRef.current;
    const first = blocks[0]?.clipId;
    const instance = first && value ? templateOf(value.tracks, first) : null;
    /* one of its clips, or several all its own */
    if (!instance || !value || !blocks.every((b) => b.clipId && instance.clips.includes(b.clipId))) return null;
    const item = builtInItem(`${BUILT_IN}/${instance.id}`);
    const blockOf = (id: string) => blocksRef.current.find((b) => b.clipId === id);
    const clipOf = (id: string) => value.tracks.flatMap((tr) => tr.clips).find((c) => c.id === id);
    const pictures = (listing?.files ?? []).filter((f) => (f.kind === 'video' || f.kind === 'image') && !fromLibrary(f.path));
    const host: TemplateHost = {
      instance,
      name: item ? nameOf(item.name, language) : instance.mark,
      slotOf: (id) => {
        const b = blockOf(id);
        const src = clipOf(id)?.src;
        const path = src && !isSlotSrc(src) ? src.split('#')[0]! : null;
        /* a picture as itself, a video its frame where the place starts it */
        const thumb = !path ? null : PICTURE_FILE.test(path) ? `${folder}${path.split('/').map(encodeURIComponent).join('/')}`
          : `/api/projects/${encodeURIComponent(projectId)}/media?what=frame&path=${encodeURIComponent(path)}&ms=${Math.round(b?.inMs ?? 0)}&w=200`;
        return { durMs: b ? b.endMs - b.startMs : 0, thumb };
      },
      /* a place takes the person's own videos and pictures (or one from this computer), not pages */
      pickEntries: (id) => {
        const b = blockOf(id);
        const own = new Set(pictures.map((f) => `replace:${f.path}`));
        const entries = b ? tools.replaceEntries(b).filter((e) => !e.id.startsWith('replace:') || own.has(e.id)) : [];
        return entries[0] && 'separator' in entries[0] ? entries.slice(1) : entries;
      },
      put: (id, file) => { const b = blockOf(id); if (b) tools.timeline.onReplaceDrop(b, file); },
      fill: pictures.length ? () => {
        const empty = instance.slots.filter((s) => s.empty).map((s) => s.clip);
        const used = new Set(value.tracks.flatMap((tr) => tr.clips.map((c) => c.src.split('#')[0]!)));
        const picks = fillFor(empty.length, pictures, used);
        const edits = picks.flatMap((file, i) => {
          const clip = clipOf(empty[i]!);
          const b = blockOf(empty[i]!);
          const plan = clip && b ? replaceClip(clip, b.endMs - b.startMs, file) : null;
          return plan && !('error' in plan) ? plan.edits.map((e) => ({ clip: clip!.id, ...e })) : [];
        });
        if (edits.length) void edit([{ op: 'props', edits }], `history.stepReplaced|${empty[0]}`).then((err) => { if (err) toast.showError(err); });
      } : null,
      setWord: (w, text) => {
        const b = blockOf(w.clip);
        const clip = clipOf(w.clip);
        if (b?.loc && clip) void editBlocks([{ loc: b.loc, prop: 'overrides', value: withText(clip.overrides as never, w.at, w.n, text) as never }]);
      },
      pageUrl: (id) => { const src = clipOf(id)?.src; return src && folder ? `${folder}${src.split('#')[0]}` : null; },
      pickAll: blocks.length < instance.clips.length ? () => { setStageElement(null); setSelectedKeys(instance.clips); } : null,
    };
    return <TemplateSection host={host} />;
  }, [listing, language, projectId, tools, edit, editBlocks, toast, folder, loadTemplateFilm, templateFilmHost]);
  /* a clip's animation (ClipMotionSection, lib/clip-presets): one of the library's motions in its In, Out or Loop, drawn
     on the clip's own picture, written into its style with the motion's keyframes and played once put on */
  const motionSection = React.useCallback((block: TimelineBlock): React.ReactNode => {
    const clip = block.clipId ? filmClipOf(block.clipId) : null;
    if (!clip || !block.src || !takesMotion(block)) return null;
    const path = block.src.split('#')[0]!;
    const api = `/api/projects/${encodeURIComponent(projectId)}/media`;
    /* a picture as itself; a video its frame a moment in; a page its poster */
    const picture = PICTURE_FILE.test(path) ? `${folder}${path.split('/').map(encodeURIComponent).join('/')}`
      : block.kind === 'video' ? `${api}?what=frame&path=${encodeURIComponent(path)}&ms=${Math.round((block.inMs ?? 0) + Math.min(1000, (block.endMs - block.startMs) / 2))}&w=240`
        : `${api}?what=poster&path=${encodeURIComponent(path)}`;
    const style = typeof clip.style === 'string' ? clip.style : undefined;
    const host: ClipMotionHost = {
      picture,
      cover: block.kind === 'video',
      on: presetsOn(style),
      lengthSecs: (block.endMs - block.startMs) / 1000,
      put: (slot: PresetSlot, preset: Preset | null) => {
        const ops = [
          ...(preset ? [{ op: 'keyframes', set: { [preset.name]: preset.body } }] : []),
          { op: 'props', edits: [{ clip: clip.id, prop: 'style', value: withPreset(style, slot, preset) || null }] },
        ];
        void edit(ops as never, 'plugin.cut.history.stepMotion').then((err) => {
          if (err) toast.showError(err);
          else if (preset) playClipMotion(clip.id, slot, preset.secs);
        });
      },
    };
    return <ClipMotionSection key={clip.id} host={host} />;
  }, [filmClipOf, projectId, folder, edit, toast, playClipMotion]);

  /* how many of the person's edits an outside write undid: edits inside pages it left out, and clip edits it changed */
  const undoneCount = (dropped ?? []).reduce((n, d) => n + d.dropped.length, 0) + undone.length;
  /* edits left out or undone by an outside write: put them back on the clips as they are now */
  const restoreDropped = React.useCallback(async () => {
    const found = dropped;
    const again = undone;
    setDropped(null);
    setUndone([]);
    for (const e of again) settledEdits.current.add(e);
    if (again.length) { const failed = await film.edit([{ op: 'props', edits: again as never }], 'plugin.cut.history.stepRestoreEdits'); if (failed) toast.show(failed); }
    const current = filmRef.current;
    if (!found?.length || !current) return;
    const edits: ClipEdit[] = [];
    for (const d of found) {
      const at = parseFilmDocLoc(d.loc);
      const clip = at ? current.tracks[at.track]?.clips[at.clip] : undefined;
      if (!clip || clip.src !== d.src) continue;
      const have = new Set(((clip.overrides ?? []) as never[]).map(overrideTarget));
      const back = d.dropped.filter((o) => !have.has(overrideTarget(o)));
      if (back.length) edits.push({ loc: d.loc, prop: 'overrides', value: [...(clip.overrides ?? []), ...back] as unknown as Record<string, unknown> });
    }
    if (edits.length) { const failed = await editBlocks(edits); if (failed) toast.show(failed); }
  }, [dropped, undone, film, editBlocks, toast]);

  /* ── the picture: what is selected in it, and its edits (film.html `overrides` on the page clip, `box` on a clip) ── */
  const clipPreviewRef = React.useRef<((clipLoc: string, patch: Partial<MgTransform> | null) => void) | null>(null);
  const lookPreviewRef = React.useRef<((clipLoc: string, css: string | null) => void) | null>(null);
  /* where the thing in hand is, for the inspector only: it changes every frame of a drag */
  const geometryStore = React.useMemo(() => createGeometryStore(), []);
  /* the viewer's zoom: only the picture and its fit button re-render as it changes (components/ViewerZoom) */
  const viewerZoom = React.useMemo(() => createViewerZoom(), []);
  /* the layers selected together on the picture (its geometry's group), by name: the Layers panel shows each of them,
     and is drawn again when they change, not with every frame they are dragged */
  const groupKey = React.useSyncExternalStore(geometryStore.subscribe, () => groupLayersKey(geometryStore.get()));
  const [stageSelectRequest, setStageSelectRequest] = React.useState<FilmStageSelectRequest | null>(null);
  const [inlineTextFailure, setInlineTextFailure] = React.useState<{ loc: string; value: string; failure: StageEditFailure; seq: number } | null>(null);
  const setSelectedLocs = React.useCallback((locs: readonly string[], toggle = false) => {
    const want = new Set(locs);
    const keys = blocksRef.current.filter((b) => b.loc && want.has(b.loc)).map((b) => b.clipId ?? b.id);
    setSelectedKeys((current) => toggle ? [...current.filter((key) => !keys.includes(key)), ...keys.filter((key) => !current.includes(key))] : keys);
  }, []);
  /* the picture and the timeline share one selection of clips; a layer picked in the picture drops the timeline's */
  const selectStageElement = React.useCallback((element: StageElement | null, rowClipLocs?: readonly string[]) => {
    if (element?.clipLoc && anyLocked(filmRef.current, [element.clipLoc])) return;
    setStageElement(element);
    if (element) setInspectorContent('selection');
    if (element && element.kind !== 'clip') setInspectorOpen(true);
    if (rowClipLocs) {
      const cues = rowClipLocs.flatMap((loc) => { const cue = cueOf(loc); return cue ? [cue] : []; });
      const src = cues[0]?.src;
      const next = src && cues.every((c) => c.src === src) ? { src, ids: new Set(cues.map((c) => c.id)) } : null;
      const now = captionSelectionNow();
      if (next?.src !== now?.src || next?.ids.size !== now?.ids.size || [...(next?.ids ?? [])].some((id) => !now?.ids.has(id))) {
        fromTimeline.current = true;
        setCaptionSelection(next);
      }
      if (next && cues.length === rowClipLocs.length && !element) showCaptionLook();
      setSelectedLocs(rowClipLocs);
      return;
    }
    setSelectedLocs(element?.kind === 'clip' && element.clipLoc ? [element.clipLoc] : []);
  }, [setSelectedLocs, showCaptionLook]);

  /* ── the app Studio is embedded in (lib/host.ts): what the person points at, handed to it; what it asks to be shown ── */
  /* the library's templates, for one to take another's place (TemplateSection) */
  const templateItemsRef = React.useRef<LibraryItem[]>([]);
  templateItemsRef.current = (libraryIndex?.items ?? []).filter((i) => i.cat === 'template' && i.kind === 'group');
  /* the range marked on the timeline (⇧-drag on the ruler, I and O): Studio's, told to the app with the selection */
  const [rangeSelection, setMarkedRange] = React.useState<FilmRange | null>(null);
  const markedRange = React.useMemo(() => rangeSelection
    && orderedRange(Math.min(totalMs, rangeSelection.startMs), Math.min(totalMs, rangeSelection.endMs)), [rangeSelection, totalMs]);
  const markTimelineRange = React.useCallback((point: 'in' | 'out', atMs = player.current.time() * 1000) => {
    setMarkedRange((range) => markRange(range, point, snapToFrame(atMs), totalMs) ?? range);
  }, [totalMs]);
  const rangeFromClips = React.useCallback(() => {
    if (!selectedBlocks.length) return;
    setMarkedRange(orderedRange(Math.min(...selectedBlocks.map((b) => b.startMs)), Math.max(...selectedBlocks.map((b) => b.endMs))));
  }, [selectedBlocks]);
  const [exportTarget, setExportTarget] = React.useState<{ kind: 'film'; range: FilmRange | null } | { kind: 'clip'; id: string } | null>(null);
  const exportOpen = exportTarget != null;
  const promptcutExport = React.useCallback(() => {
    if (previewError && !markedRange) toast.showError(`${t('plugin.cut.project.filmCannotExport')} ${previewError}`);
    else if (totalMs > 0) setExportTarget({ kind: 'film', range: markedRange });
    else toast.show(t('plugin.cut.project.filmNotReady'));
  }, [markedRange, previewError, totalMs, toast, t]);
  /* Auto's "Next: export" (plugins/autocut) asks for the same window as the Export button */
  const askExportRef = React.useRef(promptcutExport);
  askExportRef.current = promptcutExport;
  React.useEffect(() => {
    const on = (e: Event) => { if ((e as CustomEvent<{ projectId?: string }>).detail?.projectId === projectId) askExportRef.current(); };
    window.addEventListener('promptcut:ask-export', on);
    return () => window.removeEventListener('promptcut:ask-export', on);
  }, [projectId]);
  /* Clicking a range in chat briefly points it out, separately from the editing selection. */
  const [flashRange, setFlashRange] = React.useState<FilmRange | null>(null);
  React.useEffect(() => {
    if (!flashRange) return;
    const timer = setTimeout(() => setFlashRange(null), 1200);
    return () => clearTimeout(timer);
  }, [flashRange]);
  rangeNowRef.current = markedRange;
  /* the film's stage, for boxes in stage px (film.html's, set below with the picture) */
  const stageRef = React.useRef({ w: 1920, h: 1080 });
  /* the app's chat, told of the film's things as the film library makes them references (lib/film-chat) */
  const refChat = React.useMemo(() => filmChat(() => stageRef.current), []);
  /* Promptcut: a range marked on the timeline goes into the message being written at once (a pill with its frames),
     and a new range takes the old one's place; clearing the range takes it out. The person then just types what to do
     with that part. Held a moment, so dragging a range out or nudging its ends does not flood the composer. */
  const autoRangeRef = React.useRef<FilmRef | null>(null);
  React.useEffect(() => {
    const { refer, unrefer } = refChat;
    if (!refer) return undefined;
    const timer = setTimeout(() => {
      const before = autoRangeRef.current;
      const next = markedRange && markedRange.endMs - markedRange.startMs >= 100 ? rangeRef(projectId, markedRange, blocksRef.current) : null;
      if (before && next && JSON.stringify(before) === JSON.stringify(next)) return;
      if (before) unrefer?.(before);
      autoRangeRef.current = next;
      if (next) refer(next);
    }, 250);
    return () => clearTimeout(timer);
  }, [markedRange, projectId]); // eslint-disable-line react-hooks/exhaustive-deps
  /* a clip's reference shows its own frame, asked by its file's version: set with the thumbnails below, read through a
     ref (the menus' callbacks outlive the render they were made in, and the versions come later) */
  const refSource = React.useRef<ClipFrameSource>({ projectId });
  const refOfBlock = (b: TimelineBlock) => clipRef(b, refSource.current);
  /* what a link to the film names, as the edit's reference: what an agent points back at in the app's chat */
  const describeFilm = React.useRef<(link: string) => Reference | null>(() => null);
  describeFilm.current = (link) => {
    // A revised caption file opens at its first available cue. Look the cue
    // up here, since splitting and combining lines can change its id.
    const captions = FILM + '#captions=';
    if (link.startsWith(captions)) {
      const source = link.slice(captions.length);
      const cue = blocksRef.current.find(b => b.cue && encodeURIComponent(b.cue.src) === source);
      return cue ? filmReference(refOfBlock(cue), stageRef.current) : null;
    }
    const ref = filmRefOfLink(link, (id) => {
      const block = blocksRef.current.find((b) => b.clipId === id);
      return block ? refOfBlock(block) : null;
    });
    return ref ? filmReference(ref, stageRef.current) : null;
  };
  /* a layer where it is drawn now: the picture reports the thing in hand (geometryStore) once it has measured it */
  const refOfLayer = (el: StageElement): FilmRef => {
    const g = geometryStore.get();
    const box: StageBox | null = g?.kind === 'layer' && g.loc === el.loc ? { x: g.x, y: g.y, w: g.w, h: g.h } : null;
    return layerRef(el, { projectId: refSource.current.projectId, ms: timeRef.current, box, stage: stageRef.current });
  };
  const layerPicked = (el: StageElement | null): el is StageElement => Boolean(el && el.kind !== 'clip' && !el.isMgOuter);
  /* the caption cues picked (on their track's row, or on the picture): each a reference as a subtitle line is */
  const captionPick = useCaptionSelection();
  const pickedCaptionRefs = (): FilmRef[] => {
    const sel = captionSelectionNow();
    const vtt = sel ? captionTrackNow(projectId, sel.src) : null;
    if (!sel || !vtt) return [];
    return vtt.cues.flatMap((c, i) => (sel.ids.has(c.id)
      ? [subtitleRef(projectId, { startMs: Math.round(c.start * 1000), durMs: Math.round((c.end - c.start) * 1000), text: cuePlain(c.text).trim() }, { index: i + 1 })]
      : []));
  };
  /** A thing in hand on the picture as a reference: a whole clip as its block is, a layer where it is drawn. */
  const refOfStagePick = (pick: StagePick): FilmRef | null => {
    const el = pick.element;
    if (el.kind === 'clip' || el.isMgOuter) {
      const block = el.clipLoc ? blocksRef.current.find((b) => b.loc === el.clipLoc) : undefined;
      return block ? refOfBlock(block) : null;
    }
    return layerRef(el, { projectId: refSource.current.projectId, ms: timeRef.current, box: pick.box, stage: stageRef.current });
  };
  /**
   * What ⌘L references: the caption cues picked, else the layer picked in the picture (each of several), else each
   * clip selected and the range, else the moment.
   */
  const selectedRefs = (): FilmRef[] => {
    const lines = pickedCaptionRefs();
    if (lines.length) return lines;
    const el = stageElementRef.current;
    if (layerPicked(el)) return [refOfLayer(el)];
    const layers = stageControl.current?.picked() ?? [];
    if (layers.length > 1) return layers.flatMap((p) => refOfStagePick(p) ?? []);
    const refs = selectedClips.map(refOfBlock);
    if (markedRange) refs.push(rangeRef(projectId, markedRange, blocksRef.current));
    if (refs.length) return refs;
    return [momentRef(projectId, timeRef.current)];
  };
  /* where the playhead rests, for the library's effects drawn on the frame the person is on (LibraryDrawer):
     told once it has stopped moving, so not while playing or scrubbing */
  /* each change of the film counted, so a frame drawn of it before is not taken for one drawn after */
  const [filmRev, setFilmRev] = React.useState(0);
  React.useEffect(() => { setFilmRev((r) => r + 1); }, [film.film]);
  React.useEffect(() => {
    const timer = setTimeout(() => {
      const detail = { projectId, ms: Math.round(timeMs), rev: filmRev, totalMs };
      (window as { promptcutPlayhead?: typeof detail }).promptcutPlayhead = detail;
      window.dispatchEvent(new CustomEvent('promptcut:playhead', { detail }));
    }, 500);
    return () => clearTimeout(timer);
  }, [projectId, timeMs, filmRev, totalMs]);
  const hostSelection = React.useMemo(() => refChat.select, [refChat]);
  const lastClipPick = React.useRef(selectedKeys);
  React.useLayoutEffect(() => {
    if (!hostSelection) return undefined;
    const publish = () => {
      const refs: FilmRef[] = selectedClips.map(refOfBlock);
      if (layerPicked(stageElement)) refs.push(refOfLayer(stageElement));
      refs.push(...pickedCaptionRefs());
      hostSelection(projectId, { time: Math.round(timeMs) / 1000, refs, range: markedRange ? { start: Math.round(markedRange.startMs) / 1000, end: Math.round(markedRange.endMs) / 1000 } : null });
    };
    // A committed clip pick (including Escape) belongs in the draft immediately.
    // Only waiting for a quiet playhead can starve it throughout playback.
    if (lastClipPick.current !== selectedKeys) {
      lastClipPick.current = selectedKeys;
      publish();
      return undefined;
    }
    const timer = setTimeout(publish, 80);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hostSelection, projectId, timeMs, selectedKeys, selectedClips, stageElement, markedRange, captionPick]);
  /* a box the app shows on the picture (show-box), flashed there */
  const [flashBox, setFlashBox] = React.useState<{ box: StageBox; seq: number } | null>(null);
  /* what the app's chat points at (lib/chat-marks): the pill hovered there, the references of the message being written */
  /* a thing of the film's under the pointer (the workbench's `hover`), else one of Studio's own (a file: `highlight`) */
  const [chatFilmRef, setChatFilmRef] = React.useState<FilmRef | null>(null);
  const [chatOwnRef, setChatOwnRef] = React.useState<StudioRef | null>(null);
  const chatRef = chatFilmRef ?? chatOwnRef;
  const [draftMarks, setDraftMarks] = React.useState<DraftMarks>(NO_DRAFT);
  const hostCommands = React.useRef<(command: FilmCommand | StudioCommand, edit?: boolean) => void>(() => {});
  hostCommands.current = (command, edit) => {
    if (command.type === 'highlight') { setChatOwnRef(command.ref ?? null); return; }
    if (command.type === 'seek' && Number.isFinite(command.time)) { pause(); seek(command.time * 1000); return; }
    if ((command.type === 'show-range' || command.type === 'show-subtitle') && Number.isFinite(command.start) && Number.isFinite(command.end)) {
      /* a subtitle's span marked, the playhead at its start */
      const startMs = Math.max(0, Math.min(command.start, command.end) * 1000);
      const endMs = Math.max(command.start, command.end) * 1000;
      if (command.type === 'show-range') {
        if (endMs > startMs) setFlashRange({ startMs, endMs });
        pause();
        seek(startMs);
        return;
      }
      if (endMs > startMs) setMarkedRange({ startMs, endMs });
      pause();
      seek(startMs);
      return;
    }
    if (command.type === 'show-box' && Number.isFinite(command.time) && command.box) {
      pause();
      seek(command.time * 1000);
      setFlashBox((cur) => ({ box: command.box, seq: (cur?.seq ?? 0) + 1 }));
      return;
    }
    if (command.type === 'show-track') {
      /* the track's clips selected: the timeline frames them, the inspector shows them */
      const keys = blocksRef.current.filter((b) => b.loc && parseFilmDocLoc(b.loc)?.track === command.track).map((b) => b.clipId ?? b.id);
      if (!keys.length) return;
      setStageElement(null);
      setSelectedKeys(keys);
      return;
    }
    if (command.type !== 'select-clip') return;
    const block = blocksRef.current.find((b) => (command.id && b.clipId === command.id) || (command.loc && b.loc === command.loc));
    if (!block) return;
    setStageElement(null);
    // A link in chat should open the same editing controls as picking the
    // clip on the timeline, including when chat and the inspector share a pane.
    if (edit) {
      dismissLibraryPreview.current();
      onTimelineSelected([block.id]);
      setChatTab('settings');
      pause();
      // Open a graphic mid-animation to avoid its empty first frame.
      // Ordinary clip links still seek to the start.
      seek(block.kind === 'mg' ? (block.startMs + block.endMs) / 2 : block.startMs);
    } else {
      setSelectedKeys([block.clipId ?? block.id]);
      if (command.seek) { pause(); seek(block.startMs); }
    }
  };
  const chatPoint = React.useMemo(() => chatPointOf(chatRef), [chatRef]);
  const timelineChat = React.useMemo(() => ({
    clip: chatPoint?.clip ?? null, track: chatPoint?.track ?? null, span: chatPoint?.span ?? null, draft: draftMarks,
  }), [chatPoint, draftMarks]);
  /* on the picture: the hovered clip's box while it shows at the playhead, a hovered layer's or region's box and the
     message's numbered ones when the picture is of their moment */
  const chatOnPicture = ((): PictureMarks => {
    const hovered = chatRef?.kind === 'clip' && chatPoint?.clip
      ? blocksRef.current.find((b) => sameClip(chatPoint.clip!, { clipId: b.clipId, loc: b.loc }))
      : undefined;
    const showing = hovered?.loc && (hovered.kind === 'mg' || hovered.kind === 'video') && timeMs >= hovered.startMs && timeMs < hovered.endMs;
    return { clipLoc: showing ? hovered.loc! : null, box: boxNow(chatPoint?.box, timeMs), numbered: draftBoxesAt(draftMarks, timeMs) };
  })();
  /* what the pointer is over, told to the app (its chat lights the pills that point at it) */
  const hostHover = refChat.hover;
  const hoverBlock = React.useCallback((b: TimelineBlock | null) => hostHover?.(b ? refOfBlock(b) : null), [hostHover]); // eslint-disable-line react-hooks/exhaustive-deps
  const hoverLayer = React.useCallback((hit: { element: StageElement; box: StageBox } | null) => {
    hostHover?.(hit ? layerRef(hit.element, { projectId: refSource.current.projectId, ms: timeRef.current, box: hit.box, stage: stageRef.current }) : null);
  }, [hostHover]);
  React.useEffect(() => () => hostHover?.(null), [hostHover]);

  const editStageOverride = React.useCallback(async (
    element: StageElement, rawPatch: OverrideGeometry | null, allCopies = false, pivot?: OverridePivot,
  ): Promise<string | null> => {
    const patch = rawPatch && pivot && stageControl.current ? await stageControl.current.previewOverride(element, rawPatch, pivot) : rawPatch;
    /* the blocks written inside a line keep their place and look: their overrides go with it, one edit */
    const riders = await stageControl.current?.riders(element, patch) ?? [];
    /* the film read after the last wait and written with nothing between: an edit made meanwhile is in it, and kept */
    const doc = filmRef.current as unknown as FilmDoc | null;
    const found = doc ? pageClipOf(doc, element) : null;
    const target = layerTarget(element, allCopies);
    if (!found || !target) return t('plugin.cut.timeline.editFail');
    let next = nextOverrides(found.clip.overrides, target, patch);
    for (const r of riders) next = nextOverrides(next ?? undefined, { at: r.at, ...(r.n != null ? { n: r.n } : {}) }, r.patch);
    /* the panel shows the new numbers at once; refused, they go back */
    const now = next ? overrideOf(next, target) : null;
    const before = element.override ?? null;
    setStageElement((el) => (el?.loc === element.loc ? { ...el, override: now ? {
      ...(now.t ? { t: now.t } : {}), ...(now.s != null ? { s: now.s } : {}), ...(now.r != null ? { r: now.r } : {}),
      ...(now.style ? { style: now.style } : {}), ...(now.lock ? { lock: true } : {}), ...(now.text != null ? { text: now.text } : {}),
    } as StageElement['override'] : null } : el));
    const failed = await editBlocks([{ loc: found.loc, prop: 'overrides', value: next as unknown as Record<string, unknown> | null }]);
    if (failed) {
      setStageElement((el) => (el?.loc === element.loc ? { ...el, override: before } : el));
      stageControl.current?.release(element);
    }
    /* a style taken away: the panel reads the page's own value again, once the picture has it */
    if (!failed && (patch === null || patch.style)) {
      window.setTimeout(() => {
        void stageControl.current?.describe(element).then((fresh) => {
          if (fresh) setStageElement((el) => (el?.loc === element.loc ? { ...el, style: fresh.style, ...(fresh.picture ? { picture: fresh.picture } : {}) } : el));
        });
      }, 120);
    }
    return failed;
  }, [editBlocks, t]);
  const editStageOverrideRef = React.useRef(editStageOverride);
  editStageOverrideRef.current = editStageOverride;
  /* several layers at once (moved, hidden, aligned together): one write, one undo step */
  const editStageOverrides = React.useCallback(async (list: ReadonlyArray<{ element: StageElement; patch: OverrideGeometry | null }>): Promise<string | null> => {
    const riders: Awaited<ReturnType<FilmStageControl['riders']>>[] = [];
    for (const { element, patch } of list) riders.push(await stageControl.current?.riders(element, patch) ?? []);
    /* read after the waits, as for one layer (editStageOverride) */
    const doc = filmRef.current as unknown as FilmDoc | null;
    if (!doc || !list.length) return t('plugin.cut.timeline.editFail');
    const byClip = new Map<string, ReturnType<typeof nextOverrides>>();
    for (const [i, { element, patch }] of list.entries()) {
      const found = pageClipOf(doc, element);
      const target = layerTarget(element);
      if (!found || !target) continue;
      const prev = byClip.has(found.loc) ? byClip.get(found.loc) ?? undefined : found.clip.overrides;
      let next = nextOverrides(prev, target, patch);
      for (const r of riders[i]!) next = nextOverrides(next ?? undefined, { at: r.at, ...(r.n != null ? { n: r.n } : {}) }, r.patch);
      byClip.set(found.loc, next);
    }
    if (!byClip.size) return t('plugin.cut.timeline.editFail');
    return editBlocks([...byClip].map(([loc, value]) => ({ loc, prop: 'overrides', value: value as unknown as Record<string, unknown> | null })));
  }, [editBlocks, t]);
  /* layers deleted (lib/layer-delete): in each clip a `display: none` entry for each, and every change or property
     that pointed only at them, or inside them, gone too (the stage tells which); one write, one undo step */
  const deleteLayers = React.useCallback(async (elements: readonly StageElement[]): Promise<string | null> => {
    type Clip = NonNullable<ReturnType<typeof pageClipOf>>['clip'];
    /* the layers by the clip they are in (its place in film.html) */
    const byClip = (doc: FilmDoc) => {
      const out = new Map<string, { clip: Clip; targets: OverrideTarget[] }>();
      for (const element of elements) {
        const found = pageClipOf(doc, element);
        const target = layerTarget(element);
        if (!found || !target) continue;
        const entry = out.get(found.loc) ?? { clip: found.clip, targets: [] };
        entry.targets.push(target);
        out.set(found.loc, entry);
      }
      return out;
    };
    const keyOf = (at: OverrideTarget) => JSON.stringify([at.at, at.n ?? null]);
    const asked = filmRef.current ? byClip(filmRef.current as unknown as FilmDoc) : null;
    if (!asked?.size) return t('plugin.cut.timeline.editFail');
    /* per clip, where its changes and properties point that is only at the deleted layers or inside them */
    const gone = new Map<string, Set<string>>();
    for (const { clip, targets } of asked.values()) {
      const pointers = pointersOf(clip.overrides, propsOf(clip));
      const all = [...pointers.overrides, ...pointers.props].filter((at): at is OverrideTarget => at != null);
      const answer = await preview.current?.stage?.<boolean[]>('within', { clip: clip.id, of: targets, targets: all }) ?? [];
      gone.set(clip.id, new Set(all.filter((_, i) => answer[i] === true).map(keyOf)));
    }
    /* the film read again after asking: an edit kept meanwhile is not written over */
    const doc = filmRef.current as unknown as FilmDoc | null;
    const now = doc ? byClip(doc) : null;
    if (!now?.size) return t('plugin.cut.timeline.editFail');
    const edits: ClipEdit[] = [];
    for (const [loc, { clip, targets }] of now) {
      const out = gone.get(clip.id) ?? new Set<string>();
      const isGone = (at: OverrideTarget | null) => Boolean(at && out.has(keyOf(at)));
      const props = propsOf(clip);
      const pointers = pointersOf(clip.overrides, props);
      const overrides = withDeleted(clip.overrides, targets, pointers.overrides.map(isGone));
      edits.push({ loc, prop: 'overrides', value: overrides as unknown as Record<string, unknown> | null });
      const kept = propsWithoutDeleted(props, pointers.props.map(isGone));
      if (kept.length !== props.length) edits.push({ loc, prop: 'props', value: propsAttr(kept) });
    }
    const failed = await editBlocks(edits);
    /* refused (a locked track), what is in hand stays in hand */
    if (!failed) {
      setStageElement((el) => (el && elements.some((x) => x.loc === el.loc && x.clipId === el.clipId) ? null : el));
      stageControl.current?.letGo(elements);
    }
    return failed;
  }, [editBlocks, t]);
  const editStageStyle = React.useCallback(async (loc: string, patch: StageElementStyle): Promise<string | null> => {
    const held = stageElementRef.current;
    if (!held?.clipLoc) return t('plugin.cut.timeline.editFail');
    const clean: Record<string, string | number | null> = {};
    for (const [key, v] of Object.entries(patch)) clean[key] = v ?? null;
    /* kept with what holds the other layers where they are (a wider font would push the words beside it on) */
    const hold = await stageControl.current?.holdStyle(held, clean) ?? {};
    const message = await editStageOverrideRef.current(held, { style: { ...clean, ...hold } } as OverrideGeometry);
    if (!message) setStageElement((cur) => (cur && (cur.loc === loc || cur.loc?.split('#')[0] === loc) ? { ...cur, style: { ...cur.style, ...patch } } : cur));
    return message;
  }, [t]);
  /* "All like it": the style for every layer of its tag and classes, in each page clip that may have one
     (lib/similar-layers), read from the pages' own files */
  const similarClips = React.useCallback(async (element: StageElement): Promise<{ doc: FilmDoc; holds: Set<string> } | null> => {
    const doc = filmRef.current as unknown as FilmDoc | null;
    if (!doc || !element.similar) return null;
    const srcs = [...new Set(pageClips(doc).map((c) => c.src))];
    const sources = await Promise.all(srcs.map((src) => fetch(`${folder}${src.split('/').map(encodeURIComponent).join('/')}`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.text() : ''), () => '')));
    return { doc, holds: new Set(srcs.filter((_, i) => pageMayHave(sources[i]!, element.similar!))) };
  }, [folder]);
  const countSimilar = React.useCallback(async (element: StageElement): Promise<number> => {
    const found = await similarClips(element);
    const own = found ? pageClipOf(found.doc, element)?.loc : undefined;
    return found ? pageClips(found.doc).filter((c) => c.loc === own || found.holds.has(c.src)).length : 0;
  }, [similarClips]);
  const editStageStyleSimilar = React.useCallback(async (element: StageElement, patch: StageElementStyle): Promise<string | null> => {
    const found = await similarClips(element);
    const own = found ? pageClipOf(found.doc, element) : null;
    if (!found || !own || !element.similar) return t('plugin.cut.timeline.editFail');
    const clean: Record<string, string | number | null> = {};
    for (const [key, v] of Object.entries(patch)) clean[key] = v ?? null;
    const edits = similarEdits(found.doc, element.similar, clean, (src) => found.holds.has(src), own.loc);
    const message = await editBlocks(edits.map((e) => ({ loc: e.loc, prop: 'overrides', value: e.value as unknown as Record<string, unknown> | null })));
    if (!message) setStageElement((cur) => (cur && cur.loc === element.loc ? { ...cur, style: { ...cur.style, ...patch } } : cur));
    return message;
  }, [similarClips, editBlocks, t]);
  const previewStageStyle = React.useCallback((_loc: string, patch: StageElementStyle) => {
    const held = stageElementRef.current;
    if (held) stageControl.current?.previewStyle(held, patch);
  }, []);
  const previewStageText = React.useCallback((_loc: string, v: string) => {
    const held = stageElementRef.current;
    if (held) stageControl.current?.previewText(held, v);
  }, []);
  /* `on`: the element typed in, when it is known (typing in place); the inspector edits the one it shows. A double-click
     selects and types at once, so the element held may still be the one before: written to that, the edit failed */
  /* kept with what holds the other layers where they are (more words would push those beside them on): `hold`, worked
     out as the words were typed in place, else asked for now */
  const editStageText = React.useCallback(async (e: StageTextEdit, on?: StageElement, typedHold?: Record<string, string | null>): Promise<StageEditFailure | null> => {
    const held = on ?? stageElementRef.current;
    if (!held?.clipLoc) return { error: t('plugin.cut.timeline.editFail') };
    const hold = typedHold ?? await stageControl.current?.holdStyle(held, {}, e.value) ?? {};
    stageControl.current?.previewText(held, e.value);
    const failed = await editStageOverrideRef.current(held, { text: e.value, ...(Object.keys(hold).length ? { style: hold } : {}) } as OverrideGeometry);
    if (failed) { stageControl.current?.previewText(held, e.expect); return { error: failed }; }
    setStageElement((el) => (el?.text?.loc === e.loc ? { ...el, text: { ...el.text, value: e.value }, label: e.value.slice(0, 40) } : el));
    return null;
  }, [t]);
  const previewStageOverride = React.useCallback((_loc: string, g: NodeOverride, pivot?: OverridePivot) => {
    const held = stageElementRef.current;
    if (held) void stageControl.current?.previewOverride(held, g as OverrideGeometry, pivot);
  }, []);
  const transformStageLayer = React.useCallback(
    (element: StageElement, g: LayerGeometry) => editStageOverride(element, { t: g.t, s: compactScale(g.s[0], g.s[1]), r: g.r }),
    [editStageOverride],
  );
  const transformStageLayers = React.useCallback((list: ReadonlyArray<{ element: StageElement; g: LayerGeometry }>) => {
    void editStageOverrides(list.map(({ element, g }) => ({ element, patch: { t: g.t, s: compactScale(g.s[0], g.s[1]), r: g.r } })))
      .then((failed) => { if (failed) toast.show(failed); });
  }, [editStageOverrides, toast]);
  const editStageTextInline = React.useCallback(async (element: StageElement, v: string, hold?: Record<string, string | null>) => {
    const text = element.text;
    if (!text) return t('plugin.cut.timeline.editFail');
    const failed = await editStageText({ loc: text.loc, value: v, expect: text.value }, element, hold ?? {});
    if (failed) {
      setInlineTextFailure((cur) => ({ loc: text.loc, value: v, failure: failed, seq: (cur?.seq ?? 0) + 1 }));
      return failed.error;
    }
    setInlineTextFailure(null);
    setStageElement((el) => (el?.loc === element.loc && el.text ? { ...el, text: { ...el.text, value: v } } : el));
    return null;
  }, [editStageText, t]);
  const editClipsFromStage = React.useCallback(async (edits: StageClipEdit[]) => {
    const failed = await editBlocks(edits as unknown as ClipEdit[]);
    if (failed) toast.show(failed);
    return failed;
  }, [editBlocks, toast]);
  /* layers selected on the picture from here (several: together); `toggle`, each added or taken away, as a Shift-click */
  const selectStageLayers = React.useCallback((layers: FilmStageSelectRequest['layers'], toggle = false) => {
    setStageSelectRequest((cur) => ({ layers, ...(toggle ? { toggle } : {}), seq: (cur?.seq ?? 0) + 1 }));
  }, []);
  const selectStageParent = React.useCallback((loc: string, clipLoc?: string) => {
    selectStageLayers([{ loc, ...(clipLoc ? { clipLoc } : {}) }]);
  }, [selectStageLayers]);
  const selectStageClip = React.useCallback((clipLoc: string, toggle = false) => {
    /* a caption's row in Layers: its cue picked, as a click on it on the picture does */
    const cue = cueOf(clipLoc);
    if (cue) { setCaptionSelection({ src: cue.src, ids: new Set([cue.id]) }); showCaptionLook(); return; }
    setStageElement(null);
    setSelectedLocs([clipLoc], toggle);
  }, [setSelectedLocs, showCaptionLook]);
  /* a marquee on the picture around several clips: the timeline selects them */
  const selectStageClips = React.useCallback((locs: readonly string[]) => { setStageElement(null); setSelectedLocs([...locs]); }, [setSelectedLocs]);
  /* ── the Layers panel: its rows select on the picture, outline there, hide, lock and restack (overrides) ── */
  const [pointedLayer, setPointedLayer] = React.useState<{ clipId: string; loc: string } | null>(null);
  /* its rows selected: each layer of a group in hand, else the one layer */
  const layersSelected = React.useMemo((): { clipId?: string; loc: string | null }[] => {
    if (groupKey) return (JSON.parse(groupKey) as [string, string | null][]).map(([clipId, loc]) => ({ clipId, loc }));
    return stageElement && stageElement.kind !== 'clip' ? [{ ...(stageElement.clipId ? { clipId: stageElement.clipId } : {}), loc: stageElement.loc }] : [];
  }, [groupKey, stageElement]);
  /* the captions shown at the playhead, which the picture's stage does not list: each by its caption track's place */
  const layerCaptions = React.useMemo(() => timelineTracks.flatMap((tr) => (tr.captions && !tr.hidden && tr.docIndex != null
    ? tr.blocks.flatMap((b) => (b.cue && b.clipId && b.startMs <= timeMs && timeMs < b.endMs
      ? [{ clip: b.clipId, track: tr.docIndex!, selected: Boolean(cuePick?.src === b.cue.src && cuePick.ids.has(b.cue.id)) }] : []))
    : [])), [timelineTracks, timeMs, cuePick]);
  const askStage = React.useCallback(<T,>(op: string, args: object = {}): Promise<T | null> => (
    preview.current?.stage?.<T>(op, args) ?? Promise.resolve(null)
  ), []);
  const layerClipOf = React.useCallback((clipId: string) => {
    const b = blocksRef.current.find((x) => x.clipId === clipId);
    /* a thing of the library: one row, as it is one thing on the picture */
    /* a thing of the library by its name there (every emoji's page is emoji.html) */
    const item = b ? libraryItemOfClip(b.src) : null;
    return b ? {
      label: item ? nameOf(item.name, language) : b.title, kind: b.kind, ...(b.loc ? { loc: b.loc } : {}), ...(b.src ? { src: b.src } : {}),
      ...(isLibraryClip(b.src) ? { whole: true } : {}), ...(b.words != null ? { words: true } : {}),
    } : null;
  }, [language]);
  const selectLayerRows = React.useCallback((rows: readonly LayerSelection[]) => {
    const layers: FilmStageSelectRequest['layers'][number][] = [];
    const clipLocs: string[] = [];
    for (const { clipId, loc } of rows) {
      const clipLoc = blocksRef.current.find((b) => b.clipId === clipId)?.loc;
      if (!clipLoc) continue;
      if (loc == null) clipLocs.push(clipLoc);
      else layers.push({ loc, clipLoc });
    }
    setStageSelectRequest((cur) => ({ layers, clipLocs, seq: (cur?.seq ?? 0) + 1 }));
  }, []);
  const layerElement = (clipId: string, at: string, n: number | undefined, label: string): StageElement => (
    { kind: 'box', loc: n ? `${at}#${n}` : at, label, clipId, ...(n ? { instance: n } : {}) }
  );
  const toggleLayerRow = React.useCallback((clipId: string, row: LayerRow, what: 'hidden' | 'locked') => {
    const at = row.instance ? row.loc.slice(0, -`#${row.instance}`.length) : row.loc;
    const patch = what === 'hidden' ? { style: { visibility: row.hidden ? null : 'hidden' } } : { lock: !row.locked };
    void editStageOverrides([{ element: layerElement(clipId, at, row.instance, row.label), patch: patch as OverrideGeometry }]).then((f) => { if (f) toast.show(f); });
  }, [editStageOverrides, toast]); // eslint-disable-line react-hooks/exhaustive-deps
  const deleteLayerRow = React.useCallback((clipId: string, row: LayerRow) => {
    const at = row.instance ? row.loc.slice(0, -`#${row.instance}`.length) : row.loc;
    /* its outline on the picture goes with it */
    setPointedLayer(null);
    void deleteLayers([layerElement(clipId, at, row.instance, row.label)]).then((f) => { if (f) toast.show(f); });
  }, [deleteLayers, toast]); // eslint-disable-line react-hooks/exhaustive-deps
  /* a Layers row's right-click: the picture's own menu, its layer (or clip) taken in hand there first */
  const openLayerMenu = React.useCallback((target: { clipId: string; loc?: string }, at: { x: number; y: number }) => {
    /* a caption has no menu on the picture: the right-click picks it */
    if (isCueClip(target.clipId)) { selectStageClip(target.clipId); return; }
    const clipLoc = blocksRef.current.find((b) => b.clipId === target.clipId)?.loc;
    if (clipLoc) stageControl.current?.openMenu({ clipLoc, ...(target.loc != null ? { loc: target.loc } : {}) }, at);
  }, [selectStageClip]);
  const restackLayers = React.useCallback((clipId: string, edits: StageArrangeResult['edits']) => {
    void editStageOverrides(edits.map(({ target, style }) => ({ element: layerElement(clipId, target.at, target.n, target.at), patch: { style } as OverrideGeometry })))
      .then((f) => { if (f) toast.show(f); });
  }, [editStageOverrides, toast]); // eslint-disable-line react-hooks/exhaustive-deps
  /* a clip that has keyframes shows them on its bar, cutting it or animating it: what moves is in sight */
  const withKeyMarks = React.useCallback((b: TimelineBlock): TimelineBlock => {
    if (!b.clipId || (b.kind !== 'mg' && b.kind !== 'video')) return b;
    const clip = filmClipById.get(b.clipId);
    const own = keyTimesMs(motionOfBlock(b), 0, b.endMs - b.startMs);
    const vars = clip ? Object.values(readVarMotion(clip.id, clip.overrides as readonly FilmOverride[] | undefined, film.film?.keyframes)).flatMap((v) => v.keys.map((k) => Math.round(k.t * 1000))) : [];
    const keysMs = [...new Set([...own, ...vars])].filter((ms) => ms >= 0 && ms <= b.endMs - b.startMs).sort((x, y) => x - y);
    return keysMs.length ? { ...b, keysMs } : b;
  }, [film.film, filmClipById, motionOfBlock]);
  const editTracks = React.useMemo(() => shownTracks.map((tr) => (tr.blocks.some((b) => b.clipId) ? { ...tr, blocks: tr.blocks.map(withKeyMarks) } : tr)), [shownTracks, withKeyMarks]);
  const previewClip = React.useCallback((clipLoc: string, patch: Partial<MgTransform> | null) => clipPreviewRef.current?.(clipLoc, patch), []);
  const previewLook = React.useCallback((clipLoc: string, css: string | null) => lookPreviewRef.current?.(clipLoc, css), []);
  /* each film track's name as the timeline shows it ("Video", "B-roll"…), by its place in the film */
  const trackNameRef = React.useRef<Map<number, string>>(new Map());
  trackNameRef.current = React.useMemo(() => {
    const names = trackNames(shownTracks);
    const byDoc = new Map<number, string>();
    for (const tr of shownTracks) if (tr.docIndex != null && !byDoc.has(tr.docIndex)) byDoc.set(tr.docIndex, names.get(tr.lane) ?? '');
    return byDoc;
  }, [shownTracks]);
  /* a color change on its way to the picture (a slider dragged, a grade written, "apply to all"): said over the picture
     for as long as a clip on it does not show the color chosen for it, asked of the page a few times a second
     meanwhile. Said at once, from the moment the change is made, until two looks in a row find every clip showing it */
  const [colorBusy, setColorBusy] = React.useState(false);
  const colorWatch = React.useRef(0);
  const watchColor = React.useCallback(() => {
    const run = ++colorWatch.current;
    const started = Date.now();
    let quiet = 0;
    setColorBusy(true);
    const look = async () => {
      if (run !== colorWatch.current) return;
      const n = await preview.current?.stage?.<number>('grading').catch(() => 0) ?? 0;
      if (run !== colorWatch.current) return;
      quiet = n > 0 ? 0 : quiet + 1;
      /* watched until the picture has it and nothing is being written any more (a write's grade comes after it) */
      if ((quiet >= 2 && !colorWriting(projectId)) || Date.now() - started > 60_000) { setColorBusy(false); return; }
      window.setTimeout(() => { void look(); }, 80);
    };
    window.setTimeout(() => { void look(); }, 40);
  }, [projectId]);
  React.useEffect(() => () => { colorWatch.current++; }, []);
  /* a change being written (queued behind another, or slow to land) is watched from when it starts */
  const colorWrites = useColorWriting(projectId);
  React.useEffect(() => { if (colorWrites) watchColor(); }, [colorWrites, watchColor]);
  /* how many drafts each clip was shown: a write tells by it whether the person dragged again since they let go */
  const colorDrafts = React.useRef(new Map<string, number>());
  /* a video clip's color (inspector-color): shown on the picture as dragged, baked there from the files as changed;
     written as the files and film.html's styles in one undo step, the draft kept on the picture until that is drawn */
  const colorHost = React.useMemo<ColorHost>(() => ({
    projectId,
    preview(write, ids) {
      for (const id of ids) {
        const draft = write ? draftOf(write, id) : null;
        if (draft) colorDrafts.current.set(id, (colorDrafts.current.get(id) ?? 0) + 1);
        void preview.current?.stage?.('grade', { id, draft });
      }
      watchColor();
    },
    mark: () => new Map(colorDrafts.current),
    warm(ids) { for (const id of ids) void preview.current?.stage?.('grade', { id, draft: { warm: true } }); },
    async commit(write, label, since) {
      const check = () => {
        const tracks = filmRef.current?.tracks ?? [];
        if (write.styles.some((w) => tracks.some((tr) => tr.locked && tr.clips.some((c) => c.id === w.id)))) return t('plugin.cut.timeline.trackLocked');
        const clips = tracks.flatMap((tr) => tr.clips);
        if (write.styles.some((w) => {
          if (w.expect === undefined) return false;
          const clip = clips.find((c) => c.id === w.id);
          return !clip || (clip.style || null) !== w.expect || (w.expectSrc !== undefined && clip.src !== w.expectSrc);
        })) return t('plugin.cut.inspector.lutClipChanged');
        return clips;
      };
      const before = check();
      if (typeof before === 'string') return before;
      const step = await writeColorFiles(projectId, write.files);
      if (typeof step === 'string') return step;
      /* files written that could not all be taken back: a step of the history, so Undo takes back what is still changed */
      if ('why' in step) { filmRecord(label ?? 'plugin.cut.history.stepEdit', step.left); return step.why; }
      const takeBack = async (why: string) => {
        const left = await step.back();
        if (left) filmRecord(label ?? 'plugin.cut.history.stepEdit', left.left);
        return left ? `${why} ${left.why}` : why;
      };
      const clips = check();
      if (typeof clips === 'string') return takeBack(clips);
      const changed = write.styles.filter((w) => (clips.find((c) => c.id === w.id)?.style ?? null) !== w.style);
      const ops: Op[] = changed.length ? [{ op: 'props', edits: changed.map((w) => ({ clip: w.id, prop: 'style', value: w.style as never })) }] : [];
      const failed = ops.length ? await edit(ops, label, false, step) : (filmRecord(label ?? 'plugin.cut.history.stepEdit', step), null);
      if (failed) return takeBack(failed);
      /* (the files it changed were said as each landed: onColorWritten) a clip shown another draft since the person let
         go of this one keeps that on the picture */
      for (const w of write.styles) {
        const keep = since != null && (colorDrafts.current.get(w.id) ?? 0) !== (since.get(w.id) ?? 0);
        void preview.current?.stage?.('grade', { id: w.id, draft: { written: true, ...(keep ? { keep: true } : {}) } });
      }
      watchColor();
      return null;
    },
    /* the video clips on the track of the clip in hand (the main video's, not the B-roll's too): what the inspector's
       "Apply to all" copies a grade to */
    clips(of) {
      const tracks = filmRef.current?.tracks ?? [];
      const on = of ? tracks.findIndex((track) => track.clips.some((c) => c.id === of)) : -1;
      return tracks.flatMap((track, i) => (track.captions || track.locked || (on >= 0 && i !== on) ? [] : track.clips.flatMap((c) => (
        !c.sound && filmSrcKind(c.src) === 'video' ? [{ id: c.id, style: c.style }] : []))));
    },
    trackName(of) {
      const on = (filmRef.current?.tracks ?? []).findIndex((track) => track.clips.some((c) => c.id === of));
      return on < 0 ? null : trackNameRef.current.get(on) || null;
    },
  }), [projectId, edit, filmRecord, t, workModes, showWorkbench, watchColor]);
  /* the inspector's Crop: crop mode on the picture, for the video or still in hand there */
  const startStageCrop = React.useCallback(() => { stageControl.current?.startCrop(); }, []);
  const editStageMask = React.useCallback((session: MaskSession | null) => { stageControl.current?.editMask(session); }, []);
  const pageChangesOf = usePageChanges(preview, filmRef);
  /* the project's files as listed now, for the pictures a picture is replaced with (a host outlives a render) */
  const listingRef = React.useRef(listing);
  listingRef.current = listing;
  /* another file in the place of a picture inside a page (an <img>, a box painted with one image): the clip's override,
     the file named from the page's folder, as a picture property writes it */
  const putLayerPicture = React.useCallback((element: StageElement, path: string | null) => {
    const doc = filmRef.current as unknown as FilmDoc | null;
    const found = doc ? pageClipOf(doc, element) : null;
    const picture = element.picture;
    if (!found || !picture) { toast.show(t('plugin.cut.timeline.editFail')); return; }
    const style = pictureStyle(picture.kind, path == null ? null : relativeTo(found.clip.src, path));
    /* a box holding one picture: the file goes on its <img> */
    const target: StageElement = picture.at
      ? { ...element, loc: picture.n ? `${picture.at}#${picture.n}` : picture.at, ...(picture.n ? { instance: picture.n } : { instance: undefined }), override: null }
      : element;
    void editStageOverrideRef.current(target, { style }).then((failed) => {
      if (failed) { toast.show(failed); return; }
      /* the layer in hand shows the picture now on it once the page has it */
      window.setTimeout(() => {
        void stageControl.current?.describe(element).then((fresh) => {
          if (fresh) setStageElement((el) => (el?.loc === element.loc ? { ...el, ...(fresh.picture ? { picture: fresh.picture } : {}) } : el));
        });
      }, 150);
    });
  }, [t]); // eslint-disable-line react-hooks/exhaustive-deps
  const pictureActions = React.useMemo<StagePictureActions>(() => ({
    pictures: () => (listingRef.current?.files ?? []).filter((f) => PICTURE_FILE.test(f.path)).map((f) => ({ path: f.path, name: f.path.split('/').pop() ?? f.path, url: mediaSourcesRef.current.file(f) })),
    pickFromComputer: () => pickReplacement('picture'),
    put: putLayerPicture,
  }), [pickReplacement, putLayerPicture]);
  /* a page clip's component properties (lib/component-props): its data-props, read and written by its id */
  const clipPropsOf = React.useCallback((clipId: string | undefined): ComponentProp[] => (
    clipId ? propsOf(filmRef.current?.tracks.flatMap((tr) => tr.clips).find((c) => c.id === clipId)) : []
  ), []);
  const writeClipProps = React.useCallback((clipId: string | undefined, next: readonly ComponentProp[]) => {
    const loc = blocksRef.current.find((b) => b.clipId === clipId)?.loc;
    if (!loc) { toast.show(t('plugin.cut.timeline.editFail')); return; }
    void editBlocks([{ loc, prop: 'props', value: propsAttr(next) }]).then((failed) => { if (failed) toast.show(failed); });
  }, [editBlocks, t]); // eslint-disable-line react-hooks/exhaustive-deps
  /* a layer made a property of its clip (the inspector's ◇), or no longer one */
  const layerProps = React.useMemo<LayerPropsActions>(() => ({
    list: (element) => clipPropsOf(element.clipId),
    save: (element, next) => writeClipProps(element.clipId, next),
  }), [clipPropsOf, writeClipProps]);
  /* a page clip's Properties (components/PropertiesSection): what its page shows read on the picture, previewed there,
     filled in as its overrides by the inspector */
  const propsHostOf = React.useCallback((block: TimelineBlock): PropsHost | null => {
    const clip = block.clipId;
    if (!clip) return null;
    const overridesNow = () => {
      const at = parseFilmDocLoc(blocksRef.current.find((b) => b.clipId === clip)?.loc ?? '');
      return (at ? filmRef.current?.tracks[at.track]?.clips[at.clip]?.overrides : undefined) as readonly FilmOverride[] | undefined;
    };
    /* a line of words: a look previewed refits its box as it goes (FilmStageControl fitText), the last one asked shown */
    const text = isTextClip(block.src);
    let pending: readonly unknown[] | null | undefined;
    let fitting = false;
    const fitPreview = (next: readonly unknown[] | null | undefined) => {
      pending = next;
      if (fitting) return;
      fitting = true;
      void (async () => {
        while (pending !== undefined) {
          const now = pending;
          pending = undefined;
          const loc = blocksRef.current.find((b) => b.clipId === clip)?.loc;
          if (loc) await stageControl.current?.fitText(loc, now);
        }
        fitting = false;
      })();
    };
    return {
      read: () => askStage<TemplateControls>('controls', { clip }),
      props: () => clipPropsOf(clip),
      setProps: (next) => writeClipProps(clip, next),
      overrides: overridesNow,
      preview: (target, patch) => {
        if (text && target.at === ':root' && !target.n) {
          fitPreview(patch?.style ? withRootVars(overridesNow() as unknown[] | undefined, patch.style) : null);
          return;
        }
        void (patch ? askStage('tweak', { clip, at: target.at, ...(target.n ? { n: target.n } : {}), patch }) : askStage('release', { clip }));
      },
      ...(text ? {
        fits: true,
        settle: () => { pending = undefined; },
        playMotion: (slot: 'in' | 'loop' | 'out') => playTextMotion(clip, slot),
      } : {}),
      page: block.src ?? '',
      pictures: pictureActions.pictures,
      pickPicture: () => pickReplacement('picture'),
      point: (target) => setPointedLayer(target ? { clipId: clip, loc: target.n ? `${target.at}#${target.n}` : target.at } : null),
    };
  // A rewritten page can change text and add editable layers without touching
  // film.html. Read the new document when the picture swaps, like the Layers panel.
  }, [askStage, pickReplacement, pictureActions, clipPropsOf, writeClipProps, playTextMotion, layersKey]); // eslint-disable-line react-hooks/exhaustive-deps
  /* a clip's own CSS as film.html has it, and the look the player measured (the Inspector's Look section) */
  const clipLookOf = React.useCallback((clipLoc: string) => {
    const at = parseFilmDocLoc(clipLoc);
    const clip = at ? filmRef.current?.tracks[at.track]?.clips[at.clip] : undefined;
    if (!clip) return null;
    return { css: typeof clip.style === 'string' ? clip.style : '', look: spans.find((s) => s.id === clip.id)?.look ?? null, cls: clip.class ?? '' };
  }, [spans]);
  const openClipExportRef = React.useRef<(clipId: string) => void>(() => {});
  /* the picture's menu is built before Duplicate is: it reaches it through a ref */
  const duplicateRef = React.useRef<(blocks: readonly TimelineBlock[]) => Promise<string | null>>(async () => null);
  /* the whole clip's actions in the picture's menu: the timeline's own */
  const blockAt = (clipLoc: string) => blocksRef.current.find((b) => b.loc === clipLoc) ?? null;
  /* a clip with the clips linked to it, as the timeline acts on them */
  const withLinkedBlocks = (b: TimelineBlock): TimelineBlock[] => {
    if (!b.clipId) return [b];
    const ids = new Set(linkedIds(editModel(), [b.clipId]));
    return blocksRef.current.filter((x) => x === b || (x.clipId != null && ids.has(x.clipId)));
  };
  const stageMenuFor = React.useCallback((el: StageElement, ctx: StageMenuContext) => stageMenu(el, ctx, {
    editOverride: (element, patch) => { void editStageOverrideRef.current(element, patch).then((f) => { if (f) toast.show(f); }); },
    editOverrides: (list) => { void editStageOverrides(list).then((f) => { if (f) toast.show(f); }); },
    deleteLayers: (list) => { void deleteLayers(list).then((f) => { if (f) toast.show(f); }); },
    copyLayers: (list) => { void copyLayers(list).then((f) => { if (f) toast.show(f); }); },
    selectParent: selectStageParent,
    selectClip: selectStageClip,
    notify: (message) => toast.show(message),
    picture: pictureActions,
    clip: {
      isLocked: (clipLoc) => Boolean(timelineTracks.find((tr) => tr.blocks.some((b) => b.loc === clipLoc))?.locked),
      canSplit: (clipLoc) => { const b = blockAt(clipLoc); const now = timeRef.current; return !!b && now > b.startMs + 100 && now < b.endMs - 100; },
      split: (clipLoc) => {
        const b = blockAt(clipLoc);
        const now = timeRef.current;
        const under = b ? withLinkedBlocks(b).filter((x) => now > x.startMs + 100 && now < x.endMs - 100) : [];
        if (under.length) void splitBlocks(under, now).then((f) => { if (f) toast.show(f); });
      },
      copy: (clipLoc) => { const b = blockAt(clipLoc); if (b) copyBlocks([b]); },
      canPaste: () => clipboard.length > 0 || layerBoardRef.current != null,
      paste: (clipLoc) => {
        if (layerBoardRef.current) { void pasteLayers(clipLoc).then((f) => { if (f) toast.show(f); }); return; }
        const lane = timelineTracks.find((tr) => tr.blocks.some((b) => b.loc === clipLoc))?.lane ?? null;
        void pasteAt(lane, timeRef.current).then((f) => { if (f) toast.show(f); });
      },
      /* as ⌘D: right after it on its own track, in the timeline's mode */
      duplicate: (clipLoc) => {
        const b = blockAt(clipLoc);
        if (b?.clipId) void duplicateRef.current(withLinkedBlocks(b));
      },
      bringToFront: (clipLoc) => { const e = stackClipEdit(filmRef.current?.tracks ?? [], clipLoc, 'front'); if (e) void editBlocks([e]); },
      sendToBack: (clipLoc) => { const e = stackClipEdit(filmRef.current?.tracks ?? [], clipLoc, 'back'); if (e) void editBlocks([e]); },
      resetTransform: (clipLoc) => { void editBlocks([{ loc: clipLoc, prop: 'box', value: null }]); },
      exportClip: (clipId) => openClipExportRef.current(clipId),
      remove: (clipLoc) => { const b = blockAt(clipLoc); if (b) { void removeBlocks(withLinkedBlocks(b)); setStageElement(null); } },
    },
  }, t), [editStageOverrides, selectStageParent, selectStageClip, splitBlocks, copyBlocks, copyLayers, pasteLayers, clipboard, timelineTracks, pasteAt, editBlocks, removeBlocks, t, toast, pictureActions]); // eslint-disable-line react-hooks/exhaustive-deps
  /*
   * "Reference in chat", first on the menus of a clip, a layer and a track, a line under it, when the app around Studio
   * has a chat. The references are made when it is chosen: a layer right-clicked is measured just after its menu
   * opens. ⌘L does the same for what is selected (the clips or the layer right-clicked are), so a clip's and a layer's
   * item says so.
   */
  const referEntry = (refs: () => FilmRef[], withKey = true): ContextMenuEntry[] => {
    const refer = refChat.refer;
    if (!refer) return [];
    return [{
      id: 'refer', label: t('plugin.cut.host.refer'), icon: <MessageSquarePlus size={14} />,
      ...(withKey ? { shortcut: keyHint('refer') } : {}),
      onSelect: () => { for (const ref of refs()) refer(ref); },
    }];
  };
  /** Two groups of menu entries, a line between them when both have some. */
  const menuGroups = (a: readonly ContextMenuEntry[], b: readonly ContextMenuEntry[]): ContextMenuEntry[] => (a.length && b.length ? [...a, { id: `${a[a.length - 1]!.id}-sep`, separator: true }, ...b] : [...a, ...b]);
  /* the picture's menu, and so the Layers panel's (one menu: the row's layer is taken in hand on the picture first);
     several layers in hand are referenced each where it is drawn */
  const stageMenuWithRefer = React.useCallback((el: StageElement, ctx: StageMenuContext): readonly ContextMenuEntry[] => {
    const entries = stageMenuFor(el, ctx);
    const block = el.clipLoc ? blocksRef.current.find((b) => b.loc === el.clipLoc) : null;
    const whole = el.kind === 'clip' || el.isMgOuter;
    const refs = (): FilmRef[] => (ctx.multi
      ? (stageControl.current?.picked() ?? []).flatMap((p) => refOfStagePick(p) ?? [])
      : [whole ? refOfBlock(block!) : refOfLayer(el)]);
    const refer = whole && !block ? [] : referEntry(refs);
    return menuGroups(refer, menuGroups(whole && block ? saveEntry([block]) : [], entries));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stageMenuFor, t, keyHint, saveBlocks, hasDirections]);
  /* copy and paste attributes, in the clip menu */
  const attrsEntries = (blocks: readonly TimelineBlock[]): ContextMenuEntry[] => [
    { id: 'copy-attrs', label: t('plugin.cut.clipAttrs.copy'), icon: <ClipboardCopy size={14} />, shortcut: keyHint('copy-attrs'), disabled: blocks.length !== 1, onSelect: () => copyAttrs(blocks) },
    { id: 'paste-attrs', label: t('plugin.cut.clipAttrs.pasteMenu'), icon: <ClipboardPaste size={14} />, shortcut: keyHint('paste-attrs'), disabled: !copiedAttrs, hint: t('plugin.cut.clipAttrs.nothing'), onSelect: () => askPasteAttrs(blocks) },
  ];
  const askForBroll = studioChat.ask;
  const brollMenu = React.useCallback((range: FilmRange, marked: boolean): ContextMenuEntry[] => {
    if (!hasDirections || !askForBroll || range.endMs - range.startMs < 100) return [];
    const make = (sound: boolean) => {
      pauseRef.current();
      const ref = rangeRef(projectId, range, blocksRef.current, true);
      askForBroll({ ...brollRequest(sound), refs: [filmReference(ref, stageRef.current)] });
    };
    return [{
      id: 'make-broll', label: marked ? 'Make B-roll for range' : 'Make B-roll', icon: <Layers size={14} />,
      submenu: [
        { id: 'make-broll-picture', label: 'Picture only', onSelect: () => make(false) },
        { id: 'make-broll-sound', label: 'With sound effects', onSelect: () => make(true) },
      ],
    }];
  }, [hasDirections, askForBroll, projectId]);
  const timelineRulerMenu = React.useCallback((atMs: number): ContextMenuEntry[] => {
    const items = toolsRulerMenu(atMs);
    const extra = markedRange ? brollMenu(markedRange, true) : [];
    return [...extra, ...items, ...(timelineFilmItem ? [{ id: 'film-sep', separator: true as const }, timelineFilmItem] : [])];
  }, [toolsRulerMenu, timelineFilmItem, markedRange, brollMenu]);
  const timelineMenuExtra = React.useCallback((blocks: readonly TimelineBlock[], clicked?: TimelineBlock) => {
    if (!blocks.length) return [];
    const lead = referEntry(() => blocks.map(refOfBlock));
    // Linked audio often comes along for the ride. Bound the request to the picture.
    const pictures = blocks.filter(b => b.kind === 'video' && b.clipId && !b.cue);
    if (pictures.length === 1) {
      const picture = pictures[0]!;
      const inside = markedRange && markedRange.startMs < picture.endMs && markedRange.endMs > picture.startMs;
      lead.push(...brollMenu(inside ? markedRange : picture, Boolean(inside)));
    }
    if (clicked && compoundFolder(clicked.src)) {
      lead.push({ id: 'enter-compound', label: t('plugin.cut.timeline.menuEnterCompound'), icon: <FolderOpen size={14} />, onSelect: () => enterCompound(clicked) });
    }
    return menuGroups(lead, menuGroups(menuGroups(saveEntry(blocks), tools.menuExtra(blocks)), attrsEntries(blocks)));
  }, [brollMenu, markedRange, t, keyHint, tools.menuExtra, copiedAttrs, copyAttrs, askPasteAttrs, saveBlocks, enterCompound, hasDirections]); // eslint-disable-line react-hooks/exhaustive-deps
  const trackMenuExtra = React.useCallback((track: TimelineTrack) => {
    const docIndex = track.docIndex;
    const refer = docIndex == null || !refChat.refer ? [] : referEntry(() => { const ref = trackRef(tracksRef.current, docIndex); return ref ? [ref] : []; }, false);
    /* the track and all on it, one undo step: a caption track taken out of the film (its file kept for the undo), a track
       of clips by its clips (a track with none goes, ops.mjs) */
    const src = track.captions?.src;
    const clips = (docIndex == null ? [] : filmRef.current?.tracks[docIndex]?.clips ?? []).map((c) => c.id);
    const remove: ContextMenuEntry[] = docIndex == null || (!src && !clips.length) ? [] : [{
      id: 'delete-track', label: t('plugin.cut.timeline.deleteTrack'), danger: true,
      disabled: Boolean(track.locked), ...(track.locked ? { hint: t('plugin.cut.timeline.trackLocked') } : {}),
      onSelect: () => {
        const ops: Op[] = src ? [{ op: 'uncaptions', src }] : clips.map((clip) => ({ op: 'remove', clip }));
        void edit(ops, 'plugin.cut.history.stepTrackDelete').then((why) => { if (why) toast.show(why); });
      },
    }];
    const add: ContextMenuEntry[] = src ? [{
      id: 'new-caption-track', label: t('plugin.cut.captionTrack.stepNew'), icon: <Plus size={14} />,
      onSelect: () => { void newCaptionTrack(null); },
    }] : [];
    return menuGroups(menuGroups(menuGroups(refer, add), tools.headMenuExtra(track)), remove);
  }, [t, tools.headMenuExtra, edit, toast, newCaptionTrack]); // eslint-disable-line react-hooks/exhaustive-deps
  /* clips dragged out of the timeline onto the app's chat */
  const referBlocks = React.useCallback((blocks: TimelineBlock[]) => { for (const b of blocks) refChat.refer?.(refOfBlock(b)); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  /* the inspector's "Ask AI about this clip": the clips picked go to the chat (shown, if it was put away) as what the
     next message is about, as dragging them onto the chat does. No chat (Studio in a browser): no such button */
  const askSelected = React.useRef<TimelineBlock[]>([]);
  askSelected.current = selectedBlocks;
  const askMany = selectedBlocks.length > 1;
  const inspectorAsk = React.useMemo(() => (refChat.refer ? {
    label: t(askMany ? 'plugin.cut.inspector.askAiMany' : 'plugin.cut.inspector.askAi'),
    ask: () => { studioHost?.panel?.setOpen?.(true); referBlocks(askSelected.current); },
  } : null), [t, askMany, referBlocks]);
  const markedRangeRef = React.useCallback((range: FilmRange) => rangeRef(projectId, range, blocksRef.current), [projectId]);
  /* the ruler points at time for the chat: a ⌘-click, that moment; a ⌘-drag, that span */
  const referRuler = React.useCallback((what: { atMs: number } | { range: FilmRange }) => {
    const refer = refChat.refer;
    if (!refer) return;
    refer('atMs' in what ? momentRef(projectId, what.atMs) : rangeRef(projectId, what.range, blocksRef.current));
  }, [projectId]); // eslint-disable-line react-hooks/exhaustive-deps
  /* the picture's Mask menu: the shape goes to the clip's Mask section (put on, its handles shown), opened */
  const [maskAsk, setMaskAsk] = React.useState<{ shape: MaskShape | 'none'; clipLoc: string; n: number } | null>(null);
  const maskAsked = React.useCallback(() => setMaskAsk(null), []);
  const openMaskSection = React.useCallback((shape: MaskShape | 'none', clipLoc: string) => {
    setMaskAsk({ shape, clipLoc, n: Date.now() });
    openSection('mask');
    setInspectorContent('selection');
    setInspectorOpen(true);
    window.setTimeout(() => {
      document.querySelector('[data-film-inspector] [data-section="mask"]')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }, 60);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  /**
   * Duplicate (⌘D, the clip menus'): copies right after the clips, each on its own track, going in
   * between (what follows on that track moves on; with linkage, what rides on the main track along), so nothing is
   * covered; never a new track.
   */
  const duplicateBlocks = React.useCallback(async (blocks: readonly TimelineBlock[]) => {
    const picked = blocks.filter((b) => b.clipId);
    if (!picked.length) return null;
    const tracks = tracksRef.current;
    const ops = pasteEdit(clipboardItemsOf(picked, tracks), tracks, editModel(), Math.max(...picked.map((b) => b.endMs)), null, { mode: 'insert', ...switchesOf(readTimelinePrefs()) });
    const failed = !ops ? t('plugin.cut.timeline.trackLocked') : ops.length ? await edit(ops, picked.length <= 2 ? clipStep('plugin.cut.history.stepDuplicated', picked.map((b) => b.clipId!)) : 'plugin.cut.history.stepDuplicate') : null;
    if (failed) toast.show(failed);
    return failed;
  }, [editModel, edit, t, toast]);
  duplicateRef.current = duplicateBlocks;
  /* a box drawn on the picture with ⌘ held, at the playhead */
  const referRegion = React.useCallback((region: { box: StageBox; clipIds: string[]; texts: string[] }) => {
    refChat.refer?.(regionRef(projectId, timeRef.current, region.box, region, stageRef.current));
  }, [projectId]);
  const recoveryMenu = React.useCallback(() => stageRecoveryMenu(filmRef.current as unknown as FilmDoc, (layer, action) => {
    const doc = filmRef.current as unknown as FilmDoc | null;
    const e = doc && recoverLayer(doc, layer, action);
    if (e) void editBlocks([{ ...e, value: e.value as unknown as Record<string, unknown> | null }]).then((f) => { if (f) toast.show(f); });
  }, t), [editBlocks, t, toast]);
  const selectedLocs = React.useMemo(() => selectedClips.flatMap((b) => (b.loc ? [b.loc] : [])), [selectedClips]);
  /* what the inspector shows is on a locked track: shown, not changed */
  const inspectorLocked = anyLocked(film.film, [stageElement?.clipLoc, ...selectedLocs]);

  /* ── undo, redo and the edit history ── */
  /** Undo or redo, after what the arrow keys moved on the picture is written (so it is the step undone, not lost). */
  const stepHistory = React.useCallback((kind: 'undo' | 'redo') => {
    stageControl.current?.flushPending();
    const turn = () => { if (kind === 'undo') film.undo(); else film.redo(); };
    if (pendingCues.current) void pendingCues.current.then(why => { if (!why) turn(); });
    else turn();
  }, [film.undo, film.redo]); // eslint-disable-line react-hooks/exhaustive-deps
  const sessionTimeline = React.useMemo<SessionTimeline>(() => ({
    steps: [...film.steps.done, ...[...film.steps.undone].reverse()].map((s) => ({ label: s.label, at: s.at })),
    cursor: film.steps.done.length,
  }), [film.steps]);
  const timelineHistory = React.useMemo<TimelineHistory>(() => ({
    canUndo: film.canUndo,
    canRedo: film.canRedo,
    step: stepHistory,
    ops: sessionTimeline,
    rollbackTo: film.rollbackTo,
  }), [film.canUndo, film.canRedo, stepHistory, film.rollbackTo, sessionTimeline]);

  /* ── thumbnails: video frames from ffmpeg, page frames drawn headless (server), stills as they are ── */
  const [thumbView, setThumbView] = React.useState<{ fromMs: number; toMs: number; pxPerMs: number } | null>(null);
  /* what the timeline shows, for the thumbnails and for the place kept (lib/timeline-resume): its first report once the
     opening is decided is the opening shown (fitted, or taken back); from then on what changes is the person's */
  const onTimelineView = React.useCallback((view: { fromMs: number; toMs: number; pxPerMs: number; scrollMs: number; laneMs: number }) => {
    setThumbView(view);
    placeViewRef.current = { scrollMs: view.scrollMs, laneMs: view.laneMs };
    if (resumeRef.current === 'wait') return;
    placeKeeper.arm();
    notePlace();
  }, [notePlace, placeKeeper]);
  const mtimeOf = React.useMemo(() => new Map([...(rawListing?.files ?? []), ...(rawListing?.pages ?? [])].map((f) => [f.path, f.mtime])), [rawListing]);
  /* a sound made again in place is heard as it is now, not as it was decoded */
  React.useEffect(() => { player.current.setVersions((src) => mtimeOf.get(src)); }, [mtimeOf]);
  /* the preview heard at the loudness the film is delivered at (lib/delivery-loudness): as mixed (each sound as loud
     as its file at its clip's volume, as the library plays it) until the person picks a target at export; then the
     mix measured as it is (again once its sounds, or a file of theirs, change; a moment after the last change), turned
     by the difference. As mixed, nothing is measured */
  const [picked, setPicked] = React.useState(deliveryChoice);
  React.useEffect(() => onDeliveryLoudness(setPicked), []);
  /* the person's pick at export first (a target, or "As mixed" picked: as mixed, even over a template's), else the
     loudness the project's template set (its settings' `loudness`), as the export resolves it */
  const deliveryLufs = picked.chosen ? picked.lufs : settings?.loudness ?? null;
  const mixKey = React.useMemo(() => (info?.sounds.length
    ? JSON.stringify([info.duration, info.sounds.map((s) => [s.src, s.at, s.from, s.to, s.volume, s.speed, s.reverse, s.fade, mtimeOf.get(s.src)])])
    : ''), [info, mtimeOf]);
  const [mixLufs, setMixLufs] = React.useState<{ key: string; lufs: number | null } | null>(null);
  const toTarget = deliveryLufs != null;
  React.useEffect(() => {
    if (!mixKey || !info || !toTarget) return undefined;
    let live = true;
    const sounds = info.sounds, duration = info.duration;
    /* nothing is said while it is measured: it follows every edit of a sound, changes nothing the person made, and
       the last measure stands meanwhile */
    const wait = window.setTimeout(() => {
      void filmApi.mixLoudness(projectId, sounds, duration).then((r) => { if (live) setMixLufs({ key: mixKey, lufs: r.lufs }); }, () => {});
    }, 800);
    return () => { live = false; window.clearTimeout(wait); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, mixKey, toTarget]);
  /* while a change is measured, the last measure stands: the sound does not jump to as-mixed and back */
  // Monitor quiet recordings through the player's limiter. Never change clip gain or export settings.
  const [boost, setBoost] = React.useState(false);
  React.useEffect(() => {
    player.current.setDelivery(deliveryGainDb(deliveryLufs, mixKey ? mixLufs?.lufs : null) + (boost ? 10 : 0));
  }, [deliveryLufs, mixLufs, mixKey, boost]);
  refSource.current = { projectId, version: (path) => mtimeOf.get(path) };
  /* a page clip's pictures are drawn with the changes made inside it (its overrides), by its id: changed, asked again */
  const tweakTokens = React.useMemo(() => {
    const out = new Map<string, string>();
    for (const track of film.film?.tracks ?? []) {
      for (const clip of track.clips) {
        const token = clip.id && filmSrcIsPage(clip.src) ? overridesToken(clip.overrides) : '';
        if (token) out.set(clip.id!, token);
      }
    }
    return out;
  }, [film.film]);
  /* each video's strip (lib/thumb-strips): every clip of the file draws its pictures from it at once */
  const stripWanted = React.useMemo(() => {
    const out = new Map<string, number>();
    for (const track of timelineTracks) {
      for (const b of track.blocks) {
        if (b.kind === 'video' && b.src && !filmSrcIsStill(b.src) && !out.has(b.src)) out.set(b.src, mtimeOf.get(b.src) ?? 0);
      }
    }
    return out;
  }, [timelineTracks, mtimeOf]);
  const strips = useThumbStrips(projectId, stripWanted);
  /* each picture clip in or near view: its file's small copy (lib/still-thumbs), which its cells are drawn from */
  const stillWanted = React.useMemo(() => {
    const out = new Map<string, number>();
    if (!thumbView) return out;
    const span = thumbView.toMs - thumbView.fromMs;
    const fromMs = Math.max(0, thumbView.fromMs - span);
    const toMs = thumbView.toMs + span;
    for (const b of blocksRef.current) {
      if (b.kind === 'video' && b.src && b.endMs > fromMs && b.startMs < toMs && stillHasSmallCopy(b.src) && !out.has(b.src)) out.set(b.src, mtimeOf.get(b.src) ?? 0);
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [thumbView, timelineTracks, mtimeOf]);
  const fileAddress = React.useCallback((path: string) => `${folder}${path.split('/').map(encodeURIComponent).join('/')}`, [folder]);
  const stills = useStillThumbs(projectId, stillWanted, fileAddress);
  const thumbs = React.useMemo(() => {
    const out = new Map<string, string>();
    if (!thumbView || !(thumbView.pxPerMs > 0)) return out;
    /* a page's frames change with the files it loads too (pageFilesTick: asked again, an unchanged one answered 304), and
       with the clip's own changes (`clip`, and its token in the version) */
    const media = (path: string, ms: number, clip?: string) => {
      const token = clip ? tweakTokens.get(clip) : undefined;
      return `/api/projects/${encodeURIComponent(projectId)}/media?what=frame&path=${encodeURIComponent(path)}&ms=${Math.round(ms)}&w=${THUMB_CELL_PX * 2}&v=${mtimeOf.get(path) ?? 0}${filmSrcIsPage(path) ? `.${pageFilesTick}` : ''}${token ? `.${token}&clip=${encodeURIComponent(clip!)}` : ''}`;
    };
    const span = thumbView.toMs - thumbView.fromMs;
    const fromMs = Math.max(0, thumbView.fromMs - span);
    const toMs = thumbView.toMs + span;
    const pictures = blocksRef.current.filter((b) => (b.kind === 'mg' || b.kind === 'video') && b.src && b.endMs > fromMs && b.startMs < toMs);
    /* every clip's own shots are asked for before any shot past a clip's edges: the server shoots them in that order,
       and until a clip's own arrive its cells borrow the nearest it has (lib/thumb-pick) — a trimmed clip borrowed the
       frame from before its in-point, often its source's black first frame */
    const margins: Array<[string, string]> = [];
    for (const b of pictures) {
      const still = /\.(png|jpe?g|webp|avif|gif|bmp|svg)$/i.test(b.src!);
      const token = b.clipId ? tweakTokens.get(b.clipId) ?? '' : '';
      const key = (into: number) => `${mtimeOf.get(b.src!) ?? 0}${token ? `.${token}` : ''}:${clipThumbId(b)}@${into}#v`;
      if (still) {
        /* a picture: its file's small copy once it is in (lib/still-thumbs); the file itself where none is made */
        const from = stillHasSmallCopy(b.src!) ? stills.get(b.src!) : fileAddress(b.src!);
        if (from) out.set(key(0), from);
        continue;
      }
      const speed = b.speed && b.speed > 0 ? b.speed : 1;
      const trimMs = (b.anchor?.trimFrom ?? 0) * 1000;
      /* shot on the source's own grid (from its start, a step a cell in source ms), as BlockThumbs draws them: a trim
         keeps the shots and only crops the row. Past the clip's edges too, half a screen each way (and inside the
         file): an edge pulled out shows the source it reveals, not its edge frame again */
      const stepMs = ladderStepMs((THUMB_CELL_PX / thumbView.pxPerMs) * speed);
      const marginMs = (span / 2) * speed;
      const start = Math.max(b.startMs, fromMs), end = Math.min(b.endMs, toMs);
      const seenFrom = trimMs + (b.reverse ? b.endMs - end : start - b.startMs) * speed;
      const seenTo = trimMs + (b.reverse ? b.endMs - start : end - b.startMs) * speed;
      const lowerEdgeVisible = b.reverse ? b.endMs <= toMs : b.startMs >= fromMs;
      const upperEdgeVisible = b.reverse ? b.startMs >= fromMs : b.endMs <= toMs;
      const lo = Math.max(0, seenFrom - (lowerEdgeVisible ? marginMs : 0));
      /* past the end only when the source's length is known (before it is probed, a shot there is a frame after the
         file's end, which the server refuses) */
      const hi = b.sourceDurMs != null ? Math.min(b.sourceDurMs, seenTo + (upperEdgeVisible ? marginMs : 0)) : seenTo;
      /* a page's tile shows the frame from its middle, not its first: a scene starts on its fade-in, often blank */
      const lastMs = (b.sourceDurMs ?? Infinity) - 40;
      const grid: number[] = [];
      for (let into = Math.floor(lo / stepMs) * stepMs; into < hi; into += stepMs) grid.push(Math.round(into));
      const own = { startMs: Math.round(trimMs), endMs: Math.round(trimMs + (b.endMs - b.startMs) * speed) };
      /* a moment its file's strip has a picture of (within half of what a cell stands for) is not asked for: the
         cell shows as much of it from the strip, there already */
      const strip = b.kind === 'video' ? strips.get(b.src!) : undefined;
      for (const at of [...grid, ...thumbAnchorTimes({ times: grid, spans: [own] })]) {
        if (strip && stripHas(strip.times, at, stepMs / 2, own)) continue;
        const drawn = b.kind === 'mg' ? Math.round(Math.max(at, Math.min(at + stepMs / 2, lastMs))) : at;
        if (at >= own.startMs - stepMs && at <= own.endMs) out.set(key(at), media(b.src!, drawn, b.clipId));
        else margins.push([key(at), media(b.src!, drawn, b.clipId)]);
      }
    }
    for (const [k, u] of margins) if (!out.has(k)) out.set(k, u);
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [thumbView, timelineTracks, projectId, mtimeOf, folder, pageFilesTick, tweakTokens, strips, stills, fileAddress]);
  /* drawn once loaded: a zoom keeps the pictures it has until the new shots arrive */
  const loadedThumbs = useLoadedThumbs(thumbs);
  /* each video clip's pictures from its file's strip, as shots of its own (the same keys): there from the start, and
     through any zoom, trim, split or move; a frame asked for by itself stands over the strip's at its moment */
  const shownThumbs = React.useMemo(() => {
    if (!strips.size || !thumbView) return loadedThumbs;
    const out = new Map<string, string>();
    /* each clip drawn from a strip, and the version of its file the strip stands for */
    const current = new Map<string, string>();
    const span = thumbView.toMs - thumbView.fromMs;
    const fromMs = Math.max(0, thumbView.fromMs - span);
    const toMs = thumbView.toMs + span;
    for (const b of blocksRef.current) {
      if (b.kind !== 'video' || !b.src || !(b.endMs > fromMs && b.startMs < toMs)) continue;
      const strip = strips.get(b.src);
      if (!strip) continue;
      const speed = b.speed && b.speed > 0 ? b.speed : 1;
      const trimMs = (b.anchor?.trimFrom ?? 0) * 1000;
      /* the clip's version, as its own frames' keys say it (thumbs, above) */
      const token = b.clipId ? tweakTokens.get(b.clipId) ?? '' : '';
      const version = `${mtimeOf.get(b.src) ?? 0}${token ? `.${token}` : ''}:${clipThumbId(b)}`;
      current.set(clipThumbId(b), version);
      for (const i of stripShots(strip.times, trimMs, trimMs + (b.endMs - b.startMs) * speed)) out.set(`${version}@${strip.times[i]}#v`, stripCell(strip, i));
    }
    if (!out.size) return loadedThumbs;
    for (const [key, url] of loadedThumbs) {
      /* a frame of the file as it was before (kept while none of the new file's is asked for by itself: its strip
         has every cell) is not drawn beside the new strip's pictures */
      const of = versionOf(key);
      const now = of ? current.get(of.clip) : undefined;
      if (now !== undefined && of!.version !== now) continue;
      out.set(key, url);
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadedThumbs, strips, thumbView, timelineTracks, mtimeOf, tweakTokens]);
  const posters = React.useMemo(() => {
    const out: Record<string, string> = {};
    for (const b of blocksRef.current) {
      if (!b.src || out[b.src]) continue;
      if (b.kind === 'mg' || (b.kind === 'video' && !/\.(png|jpe?g|webp|avif|gif|bmp|svg)$/i.test(b.src))) {
        out[b.src] = `/api/projects/${encodeURIComponent(projectId)}/media?what=poster&path=${encodeURIComponent(b.src)}&v=${mtimeOf.get(b.src) ?? 0}`;
      }
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timelineTracks, projectId, mtimeOf]);
  /* each drawn once it has had its turn among Studio's media requests (lib/media-queue) */
  const shownPosters = useMediaImages(posters);
  /* the film's picture at the playhead, for the library's filter and effect cards to show themselves on: the frame of
     the video or picture there (the main track's first), else of the film's first; none without one. Kept while it
     plays, read again a second at a time once it stands */
  const frameSecRef = React.useRef(0);
  if (!playing) frameSecRef.current = Math.floor(timeMs / 1000);
  const frameSec = frameSecRef.current;
  const libraryFrame = React.useMemo(() => {
    const film = blocksRef.current.filter((b) => b.kind === 'video' && b.src && !isLibraryClip(b.src));
    if (!film.length) {
      /* none of the person's own in the film: the first video or picture of theirs in the project, never the
         library's sample */
      const own = (listing?.files ?? []).find((f) => (f.kind === 'video' || f.kind === 'image') && !fromLibrary(f.path));
      if (!own) return null;
      if (own.kind === 'image') return `${folder}${own.path.split('/').map(encodeURIComponent).join('/')}?v=${Math.round(own.mtimeMs)}`;
      return `/api/projects/${encodeURIComponent(projectId)}/media?what=frame&path=${encodeURIComponent(own.path)}&ms=${Math.round(Math.min(1000, (own.durationMs ?? 2000) / 2))}&w=360&v=${Math.round(own.mtimeMs)}`;
    }
    const at = frameSec * 1000;
    const here = film.filter((b) => b.startMs <= at && at < b.endMs);
    const main = timelineTracks.find((tr) => tr.main);
    const b = here.find((x) => main?.blocks.some((m) => m.id === x.id)) ?? here[0] ?? film[0]!;
    const ms = freezeSourceMs(b, here.includes(b) ? at : b.startMs) ?? 0;
    /* a picture as itself: it has no frames to take */
    if (PICTURE_FILE.test(b.src!)) return `${folder}${b.src!.split('/').map(encodeURIComponent).join('/')}?v=${mtimeOf.get(b.src!) ?? 0}`;
    return `/api/projects/${encodeURIComponent(projectId)}/media?what=frame&path=${encodeURIComponent(b.src!)}&ms=${ms}&w=360&v=${mtimeOf.get(b.src!) ?? 0}`;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frameSec, timelineTracks, projectId, mtimeOf, folder, listing]);
  const waveEpoch = React.useRef(Date.now());
  const waveUrl = React.useCallback((src: string, stream?: number) => {
    const mtime = mtimeOf.get(src) ?? 0;
    const version = compoundFolder(src) ? `${mtime}.${waveEpoch.current}.${pageFilesTick}` : mtime;
    /* another of its file's sounds than the first: that one's (film.html's #track=) */
    const track = stream && stream > 1 ? `&track=${stream}` : '';
    return `/api/projects/${encodeURIComponent(projectId)}/media?what=wave&path=${encodeURIComponent(src)}${track}&v=${version}`;
  }, [projectId, mtimeOf, pageFilesTick]);
  /* clips whose files are gone, and where the same name may be now. A file a clip names that the listing does not have
     is gone only once a listing read after it was first named still lacks it: one just brought in as its clip was put
     on the timeline (from Saved, the library) is not in the listing read before, and is not shown missing meanwhile */
  const firstMissedIn = React.useRef(new Map<string, Listing>());
  const [mediaTrouble, awaitingFiles] = React.useMemo(() => {
    const out = new Map<string, 'decode' | 'unreachable' | 'missing'>();
    if (!rawListing) return [out, false] as const;
    const paths = new Set([...rawListing.files.map((f) => f.path), ...rawListing.pages.map((p) => p.path)]);
    let awaiting = false;
    for (const b of blocksRef.current) {
      if (!b.src || !(b.src.startsWith('assets/') || /\.html?$/i.test(b.src))) continue;
      /* a link is listed though it leads nowhere: its file is as gone as one that is not listed */
      if (paths.has(b.src) && !rawListing.links?.[b.src]?.missing) { firstMissedIn.current.delete(b.src); continue; }
      const since = firstMissedIn.current.get(b.src);
      if (!since) firstMissedIn.current.set(b.src, rawListing);
      if (!since || since === rawListing) { awaiting = true; continue; }
      out.set(b.src, 'missing');
    }
    return [out, awaiting] as const;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rawListing, timelineTracks]);
  /* the files read again for what is awaited */
  React.useEffect(() => { if (awaitingFiles) void listFiles(); }, [awaitingFiles, rawListing, listFiles]);
  /* while an agent changes the film, a file gone is on its way: its clips wait, and the viewer says nothing of it */
  const agentWorking = useAgentWorking();
  /* Auto making or remaking the film: the timeline is veiled (ProcessingVeil) and editing keys wait until it is done;
     the playback keys and anything typed in a field (the chat) still go */
  const autoRun = useAutoRun(projectId);
  const autoBlocking = Boolean(autoRun?.blocking);
  /* the edit drawn on the timeline as Auto makes it, in place of a card over it (said in the toolbar meanwhile) */
  const { live: liveEdit, clear: clearLive } = useLiveEdit(projectId);
  const livePlaying = Boolean(liveEdit && !(liveEdit.ended && liveEdit.ended.status !== 'done'));
  React.useEffect(() => { if (liveEdit?.ended && liveEdit.ended.status !== 'done') clearLive(); }, [liveEdit?.ended, clearLive]);
  const liveDrawing = Boolean(liveEdit && livePlaying);
  /* the run that drew its edit stays said in the toolbar to its end (its voice cleaned after the edit landed), never the card */
  const [liveRun, setLiveRun] = React.useState(false);
  React.useEffect(() => { if (liveDrawing) setLiveRun(true); else if (!autoRun) setLiveRun(false); }, [liveDrawing, autoRun]);
  const liveShown = Boolean((liveDrawing || liveRun) && autoRun && !autoRun.quiet && autoRun.blocking);
  /* over the timeline's rows: Auto's cut as it is made, and any change from outside as it lands (not one Auto's cut draws) */
  const showQuiet = Boolean(liveEdit) || liveRun;
  const liveLayer = React.useCallback((geo: { pxPerMs: number; rows: readonly (TimelineTrack & { top: number; height: number })[] }) => (
    <>
      {liveEdit && livePlaying ? <LiveEditLayer live={liveEdit} rows={geo.rows} pxPerMs={geo.pxPerMs} onDone={clearLive} /> : null}
      <EditShowLayer rows={geo.rows} pxPerMs={geo.pxPerMs} seq={outsideSeq} quiet={showQuiet} />
    </>
  ), [liveEdit, livePlaying, clearLive, outsideSeq, showQuiet]);
  /* work that leaves the timeline free, and what it just set: said in the timeline toolbar's status place, with an Undo
     while what it set is still the step an undo takes back (nothing edited since) */
  const lastStep = film.steps.done.at(-1);
  const runUndoes = Boolean(autoRun?.undoLabel && lastStep && lastStep.label === autoRun.undoLabel && Date.now() - lastStep.at < 20_000);
  const runStatus = runIsStatus(autoRun) || (liveShown && autoRun)
    ? <RunStatus run={autoRun} onUndo={runUndoes ? () => { stepHistory('undo'); autoRun.dismiss?.(); } : null} />
    : null;
  React.useEffect(() => {
    if (!autoBlocking) return undefined;
    const PLAYBACK = new Set([' ', 'k', 'j', 'l', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'Escape']);
    const hold = (e: KeyboardEvent) => {
      const at = e.target as HTMLElement | null;
      if (at?.closest?.('input, textarea, select, [contenteditable="true"], [contenteditable=""]')) return;
      if (e.key === 'Tab' || (e.key === 'Enter' && e.composedPath().some((node) => node instanceof HTMLButtonElement))) return;
      const command = e.metaKey || e.ctrlKey;
      /* with ⌘: only what edits (undo, cut, paste, duplicate, delete); without: everything but playback */
      const edits = command ? ['z', 'x', 'v', 'd', 'backspace', 'delete'].includes(e.key.toLowerCase()) : !PLAYBACK.has(e.key);
      if (!edits) return;
      e.preventDefault(); e.stopImmediatePropagation();
    };
    window.addEventListener('keydown', hold, true);
    return () => window.removeEventListener('keydown', hold, true);
  }, [autoBlocking]);
  const unreadableFilm = film.broken ?? (!film.film && loaded && !loaded.doc && !loaded.filmMissing ? loaded : null);
  const filmProblem = filmMissing === 'gone' ? 'missing' : unreadableFilm?.rev ?? null;
  const showFilmProblem = useSettledProblem(filmProblem, agentWorking);
  const timelineTrouble = React.useMemo(() => (agentWorking && [...mediaTrouble.values()].includes('missing')
    ? new Map([...mediaTrouble].map(([src, why]) => [src, why === 'missing' ? 'waiting' as const : why])) : mediaTrouble), [agentWorking, mediaTrouble]);
  /** The file of a clip under the playhead that is gone (on a track that is seen), for the viewer to say. */
  const missingHere = React.useMemo(() => {
    if (!mediaTrouble.size) return null;
    const hit = timelineTracks.filter((tr) => !tr.hidden).flatMap((tr) => tr.blocks)
      .find((b) => b.src && mediaTrouble.get(b.src) === 'missing' && timeMs >= b.startMs && timeMs < b.endMs);
    return hit?.src ? hit.src.split('/').pop() ?? hit.src : null;
  }, [mediaTrouble, timelineTracks, timeMs]);
  needsPreview.current = (atMs, endMs, pendingBatch) => {
    const pending = Object.entries(proxies).filter(([, p]) => (pendingBatch || p.needed) && (p.state === 'waiting' || p.state === 'making'));
    if (!pending.length) return false;
    // A cut on the current source may already have a playable graded copy. Its
    // file-wide conversion is not a reason to hold Play. The existing decoder
    // cue and preparation cover take care of the picture under the playhead.
    const visible = timelineTracks.filter(tr => !tr.hidden);
    const active = new Set<string>();
    for (const tr of visible) for (const b of tr.blocks) {
      if (!b.src || b.off || b.kind !== 'video' || b.startMs > atMs || b.endMs <= atMs) continue;
      for (const [path] of pending) if (srcHitsAsset(b.src, path)) active.add(path);
    }
    return visible.some(tr => tr.blocks.some(b =>
      b.src && !b.off && b.kind === 'video' && b.startMs > atMs && b.startMs < endMs &&
      pending.some(([path]) => !active.has(path) && srcHitsAsset(b.src!, path))));
  };
  /** The footage of a clip under the playhead (on a track that is seen) that this browser does not decode and whose
      proxy is not made yet (or could not be): the viewer says so over the picture, which is empty meanwhile. */
  const preparingHere = React.useMemo(() => {
    const pending = Object.entries(proxies).filter(([, p]) => p.needed && p.state !== 'ready');
    if (!pending.length) return null;
    for (const b of timelineTracks.filter((tr) => !tr.hidden).flatMap((tr) => tr.blocks)) {
      if (!b.src || b.off || b.kind !== 'video' || timeMs < b.startMs || timeMs >= b.endMs) continue;
      const hit = pending.find(([path]) => srcHitsAsset(b.src!, path));
      if (hit) {
        const asset = listing?.files.find(file => file.path === hit[0]);
        const poster = asset && mediaSources.poster?.(asset);
        const progress = hit[1].state === 'making' && hit[1].ratio ? Math.min(99, Math.round(100 * hit[1].ratio)) : 0;
        return { path: hit[0], clipId: b.clipId, poster, progress, ...hit[1] };
      }
    }
    return null;
  }, [proxies, timelineTracks, timeMs, listing, mediaSources]);
  // File progress can outlast the wait for the visible clip by many seconds.
  // Check the active frame only while waiting. Never cover a playable cut
  // or briefly flash the poster when crossing already decoded cuts.
  const waitingId = preparingHere?.state !== 'failed' ? preparingHere?.clipId : undefined;
  const [coveredClip, setCoveredClip] = React.useState<string | null>(null);
  React.useEffect(() => {
    setCoveredClip(null);
    if (!waitingId) return;
    let disposed = false;
    let timer: number;
    const check = async () => {
      const decoded = await preview.current?.stage?.<boolean>('videoDecoded', { id: waitingId }).catch(() => false);
      if (disposed) return;
      setCoveredClip(decoded ? null : waitingId);
      if (!decoded) timer = window.setTimeout(check, 180);
    };
    void check();
    return () => { disposed = true; window.clearTimeout(timer); };
  }, [waitingId, pageShown, projectId, preparingHere?.path]);
  const relinkCandidates = React.useCallback((src: string): string[] => {
    const name = src.split('/').pop()?.toLowerCase();
    return name ? (rawListing?.files ?? []).filter((f) => f.path.split('/').pop()?.toLowerCase() === name && f.path !== src).map((f) => f.path) : [];
  }, [rawListing]);
  const usedSrcs = React.useMemo(() => blocksRef.current.flatMap((b) => (b.src ? [b.src] : [])), [timelineTracks]);

  /* ── media pane actions ── */
  /* media that cannot be found (studio/server/media-reconnect.mjs): asked for when a link leads nowhere or a clip
     names a file that is gone. What Studio finds on its own is connected again unasked, and said once; for the
     rest the person points at the folder it is in now */
  const linkMissing = React.useMemo(() => Object.values(rawListing?.links ?? {}).some((l) => l.missing), [rawListing]);
  const clipMissing = React.useMemo(() => [...mediaTrouble.values()].includes('missing'), [mediaTrouble]);
  React.useEffect(() => {
    if (!linkMissing && !clipMissing) { setMissingMedia([]); return undefined; }
    let live = true;
    void filmApi.missingMedia(projectId).then((missing) => { if (live) setMissingMedia(missing); }, () => {});
    return () => { live = false; };
  }, [projectId, rawListing, linkMissing, clipMissing]);
  /** What the inspector says of how a file of the project was made. */
  const madeFor = (file: WorkspaceResource): MadeProps | undefined => {
    if ((pickedSaved || pickedFrom) && file === pickedMedia) return undefined;
    const made = mediaMade[file.path];
    return made ? {
      made, sources: mediaSources,
      fileAt: (path) => listing?.files.find((f) => f.path === path),
      onShow: (path) => showFile(path),
    } : undefined;
  };
  React.useEffect(() => projectEvents(projectId, (e) => {
    if (e.type !== 'files' || !e.reconnected) return;
    showToast(t('plugin.cut.media.reconnected').replace('{n}', String(e.reconnected)));
    /* the picture had nothing to draw for it: drawn again now that it is back */
    preview.current?.reload?.();
  }), [projectId, showToast, t]);
  /* the person's own from this computer, into the project, for a template's places: where they landed */
  const importOwn = React.useCallback(async (): Promise<string[]> => {
    const picked = await onPick(t('plugin.cut.template.import'), false);
    if (picked !== 'no-dialog') return picked.length ? onBring(picked, 'assets', 'auto') : [];
    const files = await new Promise<File[]>((done) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.multiple = true;
      input.accept = 'video/*,image/*';
      input.addEventListener('change', () => done([...(input.files ?? [])]));
      input.addEventListener('cancel', () => done([]));
      input.click();
    });
    return files.length ? onImport(files, 'assets', () => {}) : [];
  }, [onPick, onBring, onImport, t]);
  pickReplacementRef.current = async (family) => {
    /* the system's dialog where there is one (the app, or Studio on this computer), else the browser's */
    const picked = await onPick(t('plugin.cut.editorTools.replacePick'), false);
    if (picked !== 'no-dialog') {
      if (!picked.length) return null;
      const [at] = await onBring([picked[0]!], 'assets', 'auto');
      return at ?? null;
    }
    const file = await new Promise<File | null>((done) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = family === 'sound' ? 'audio/*,video/*' : 'video/*,image/*,.html,.htm';
      input.addEventListener('change', () => done(input.files?.[0] ?? null));
      input.addEventListener('cancel', () => done(null));
      input.click();
    });
    if (!file) return null;
    const [at] = await onImport([file], 'assets', () => {});
    return at ?? null;
  };

  /* ── files dropped from the computer: imported into assets/ (the media pane's own import), then put on the film ── */
  /**
   * A file just imported, as the media pane would hand it to a drop: its kind from its name, its length and size probed
   * (a video file that is a sound alone, a song kept as an .mp4, is a sound).
   */
  const resourceOf = React.useCallback(async (path: string): Promise<ResourceDragItem> => {
    const kind = resourceKindOf(path);
    const base: ResourceDragItem = { path, name: path.slice(path.lastIndexOf('/') + 1), kind, dir: '', size: 0, mtimeMs: 0 };
    if (kind !== 'video' && kind !== 'image' && kind !== 'audio') return base;
    const probe = await fetch(`${projectApi}/media?what=probe&path=${encodeURIComponent(path)}`).then((r) => (r.ok ? r.json() : null), () => null);
    const facts = factsOfProbe(probe);
    return { ...base, ...facts, kind: resourceKindOf(path, facts) };
  }, [projectApi]);
  /**
   * Import `files`, then insert them as `where` says (worked out from their real lengths), making room for them where
   * they land on a track with an edit mode: one step to undo.
   */
  const importAndPlace = React.useCallback(async (
    files: File[],
    where: (items: ResourceDragItem[]) => { inserts: AssetRunInsert[] } | { error: 'not-clip' | 'locked' },
    mode?: EditMode,
  ): Promise<string | null> => {
    let items: ResourceDragItem[];
    /* said on the timeline while it is copied in and read (a big file, another drive), how far through */
    const named = files.length === 1 ? files[0]!.name : `${files.length} files`;
    const work = startWork(projectId, 'Bringing in', named);
    try {
      const paths = await onImport(files, 'assets', (file, ratio) => {
        work.update(files.length > 1 ? `${named}: ${file + 1} of ${files.length}` : named, (file + ratio) / files.length);
      });
      work.update(`Reading ${named}`, 1);
      items = await Promise.all(paths.map(resourceOf));
    } catch (e) {
      return e instanceof Error && e.message ? e.message : t('plugin.cut.assets.uploadFailed');
    } finally { work.end(); }
    const plan = where(items);
    if ('error' in plan) return plan.error === 'locked' ? t('plugin.cut.timeline.trackLocked') : t('plugin.cut.timeline.dropNotClip');
    const first = plan.inserts[0];
    const last = plan.inserts.at(-1);
    /* the run is one span on its track: from the first's start to the last's end */
    const room = first && last ? roomFor([{ track: first.track, atSec: first.at, durMs: Math.round((last.at - first.at) * 1000) + last.durMs }], mode) : [];
    /* a recording's other sounds come in with it, under it (lib/clip-streams) */
    const placed = withFileSounds([
      ...plan.inserts.map((i): Op => ({ op: 'insert', clip: i.element as never, at: i.at, ...(i.track != null ? { track: i.track } : {}) })),
      ...room,
    ], new Map(items.map((i) => [i.path, i])));
    const failed = await edit(placed.ops, 'plugin.cut.history.stepDrop');
    if (!failed && placed.said) toast.show(placed.said);
    return failed;
  }, [onImport, resourceOf, edit, roomFor, t, withFileSounds, toast, projectId]);
  /* on the timeline: where they were dropped, as a drag from the media pane lands */
  const dropFiles = React.useCallback(async (
    all: File[], hit: AssetLaneHit | null, atMs: number, mode?: EditMode, target?: AssetDropTarget | { replace: TimelineBlock },
  ): Promise<string | null> => {
    const files = takeSubtitleFiles(all, atMs);
    if (!files.length) return null;
    if (target && 'replace' in target) {
      const work = startWork(projectId, 'Bringing in', files[0]!.name);
      try {
        const [path] = await onImport(files, 'assets', (_, ratio) => work.update(files[0]!.name, ratio));
        work.update(`Reading ${files[0]!.name}`, 1);
        const item = path ? await resourceOf(path) : null;
        work.end();
        return item ? replaceDroppedAsset(target.replace, item, atMs) : null;
      } finally { work.end(); }
    }
    return importAndPlace(files, (items) => assetRunInsert(items, tracksRef.current, hit, atMs, mode, stageRef.current, target), mode);
  }, [importAndPlace, onImport, replaceDroppedAsset, resourceOf, takeSubtitleFiles, projectId]);
  /* recording from the microphone (voice-over's Record tab): the edit's own, so it goes on while that panel is closed */
  const recorder = useRecorder(React.useMemo(() => ({
    now: () => snapToFrame(timeRef.current),
    onSave: (file: File, atMs: number) => importAndPlace([file], (items) => (
      assetRunInsert(items, tracksRef.current, soundLaneHit(tracksRef.current, atMs, assetRunMs(items)), atMs))),
  }), [importAndPlace]));
  /* on the picture: at the playhead, pictures on a new track on top, sounds on a sound track */
  const dropFilesOnPicture = React.useCallback((all: File[]) => {
    const atMs = snapToFrame(timeRef.current);
    const files = takeSubtitleFiles(all, atMs);
    if (!files.length) return Promise.resolve(null);
    return importAndPlace(files, (items) => {
      const sounds = items.filter((f) => f.kind === 'audio');
      const pictures = items.filter((f) => f.kind !== 'audio');
      const tracks = tracksRef.current;
      const heard = sounds.length ? assetRunInsert(sounds, tracks, soundLaneHit(tracks, atMs, assetRunMs(sounds)), atMs) : { inserts: [] };
      const seen = pictures.length ? assetRunInsert(pictures, tracks, { lane: -1, band: 'body' }, atMs, undefined, stageRef.current) : { inserts: [] };
      /* the sounds first: the pictures' new track goes in at the top and moves every track under it down one */
      const inserts = [...('inserts' in heard ? heard.inserts : []), ...('inserts' in seen ? seen.inserts : [])];
      if (inserts.length) return { inserts };
      return 'error' in seen ? seen : 'error' in heard ? heard : { error: 'not-clip' };
    });
  }, [importAndPlace, takeSubtitleFiles]);
  const [pictureDrop, setPictureDrop] = React.useState(false);
  /* the cover a sound of the library shows over the picture is the shell's drawer's, put there from another React
     root: what is dragged over it reaches the picture's handlers now, and is left alone as it was before */
  const overLibraryCover = (e: React.DragEvent) => Boolean(libraryPreviewPicture?.contains(e.target as Node));
  const pictureDropProps = {
    onDragOver: (e: React.DragEvent) => {
      if (overLibraryCover(e) || !isComputerFileDrag(e.dataTransfer)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      setPictureDrop(true);
    },
    onDragLeave: (e: React.DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setPictureDrop(false); },
    onDrop: (e: React.DragEvent) => {
      if (overLibraryCover(e)) return;
      setPictureDrop(false);
      if (!isComputerFileDrag(e.dataTransfer) || !e.dataTransfer.files.length) return;
      e.preventDefault();
      void dropFilesOnPicture([...e.dataTransfer.files]).then((failed) => { if (failed) toast.show(failed); });
    },
  };
  /* anywhere else in the page a dropped file is imported into the media pane: left to the browser, it would open the
     file in place of Studio. While one is dragged, frames let it through (globals.css) */
  const importDroppedRef = React.useRef<(files: File[]) => void>(() => {});
  importDroppedRef.current = (files) => {
    const named = files.length === 1 ? files[0]!.name : `${files.length} files`;
    const work = startWork(projectId, 'Bringing in', named);
    void onImport(files, 'assets', (file, ratio) => work.update(files.length > 1 ? `${named}: ${file + 1} of ${files.length}` : named, (file + ratio) / files.length)).then(
      (landed) => { if (landed.length) toast.show(t('plugin.cut.assets.imported').replace('{n}', String(landed.length))); },
      (e: Error) => toast.show(e.message || t('plugin.cut.assets.uploadFailed')),
    ).finally(() => work.end());
  };
  React.useEffect(() => {
    const root = document.documentElement;
    const done = () => { delete root.dataset.fileDrag; setPictureDrop(false); };
    const over = (e: DragEvent) => {
      if (!e.dataTransfer || !isComputerFileDrag(e.dataTransfer)) return;
      root.dataset.fileDrag = '';
      if (e.defaultPrevented) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    };
    const leave = (e: DragEvent) => { if (!e.relatedTarget) done(); };
    const drop = (e: DragEvent) => {
      if (!e.dataTransfer || !isComputerFileDrag(e.dataTransfer)) return;
      if (e.defaultPrevented) return;
      e.preventDefault();
      if (e.dataTransfer.files.length) importDroppedRef.current([...e.dataTransfer.files]);
    };
    window.addEventListener('dragenter', over);
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    /* the drag is over wherever it lands, even where the drop goes no further (the timeline keeps it to itself) */
    window.addEventListener('drop', done, true);
    window.addEventListener('drop', drop);
    window.addEventListener('dragend', done);
    return () => {
      done();
      window.removeEventListener('dragenter', over);
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', done, true);
      window.removeEventListener('drop', drop);
      window.removeEventListener('dragend', done);
    };
  }, []);

  /* ── picture: the delivery frame, fullscreen ── */
  // Measure the first frame against the incoming film. A temporary 1080p stage
  // forces a second player and fresh decoders when the actual frame appears.
  const stage = layoutFilm?.stage ?? { w: 1920, h: 1080 };
  stageRef.current = stage;
  const empty = !film.film?.tracks.some((tr) => tr.clips.length);
  const copyingStyle = (autoRun?.operation === 'reel' || autoRun?.operation === 'like-video')
    && !autoRun.stopped && !autoRun.note && !autoRun.failed;
  const pendingFootage = React.useMemo(() => {
    if (!empty) return [];
    return (listing?.files ?? []).filter(f => (f.kind === 'video' || f.kind === 'image' || f.kind === 'audio')
      && /^assets\/[^/]+$/i.test(f.path) && !fromLibrary(f.path));
  }, [empty, listing]);
  const originalPreview = useOriginalPreview(projectId, pendingFootage, mediaSources);
  /* the canvas (the stage in film.html), from the viewer's ratio button or the inspector: another shape
     keeps the canvas's short side (canvasFor; a typed size is that size), and every picture on it is scaled by one
     factor into the new canvas, centered, in the same edit (one undo). Laying the film out again for the new canvas
     is the agent's (the inspector gives the words) */
  /* "Fit (original)": the shape of the film's first picture (canvas-fit's firstPictureSize) */
  const originalSize = React.useMemo(() => firstPictureSize((film.film?.tracks ?? []).flatMap((track) => track.clips), spans), [spans, film.film]);
  /** The edit that makes the canvas `size`, the film fitted into it (see canvas-fit). */
  const canvasOps = React.useCallback((size: { w: number; h: number }): Op[] => {
    const own = new Map(spans.map((span) => [span.id, span.w && span.h ? { w: span.w, h: span.h } : null]));
    const reflows = new Set(spans.filter((span) => span.reflows).map((span) => span.id));
    const looks = new Map(spans.map((span) => [span.id, span.look]));
    const clips = (film.film?.tracks ?? []).flatMap((track) => track.clips.map((clip) => ({
      id: clip.id,
      kind: clip.sound ? 'sound' as const : filmSrcKind(clip.src),
      own: own.get(clip.id) ?? null,
      box: (clip.box as FilmBox | undefined) ?? null,
      reflows: reflows.has(clip.id),
      size: clip.size ?? null,
      fit: looks.get(clip.id)?.fit ?? null,
      position: positionOf(looks.get(clip.id)?.position),
    })));
    return [
      { op: 'stage', w: size.w, h: size.h },
      ...fitToCanvas(clips, stage, size).flatMap((fit) => [
        { op: 'set' as const, clip: fit.id, field: 'box', value: fit.box },
        ...(fit.size ? [{ op: 'set' as const, clip: fit.id, field: 'size', value: fit.size }] : []),
      ]),
    ];
  }, [stage, spans, film.film]);
  /* a canvas size shown on the picture while its width or height is dragged, not kept yet */
  const [canvasDraft, setCanvasDraft] = React.useState<{ w: number; h: number } | null>(null);
  const shownStage = canvasDraft ?? stage;
  /* the picture is the canvas, nothing around it: another shape is another canvas (a delivery frame is the export's) */
  const frameBox = React.useMemo(() => filmFrameBox(shownStage, 'native'), [shownStage]);
  const previewCanvas = React.useCallback((size: { w: number; h: number } | null) => {
    const value = film.film;
    if (!value) return;
    if (!size || (size.w === stage.w && size.h === stage.h)) {
      setCanvasDraft((cur) => { if (cur) preview.current?.update(value); return null; });
      return;
    }
    let shown: Film;
    try { shown = applyOps(structuredClone(value), canvasOps(size)) as Film; } catch { return; }
    setCanvasDraft(size);
    preview.current?.update(shown);
  }, [film.film, stage, canvasOps]);
  const changeCanvas = React.useCallback((next: FilmFrameId, given?: { w: number; h: number }) => {
    const size = given ?? canvasFor(stage, next);
    setCanvasDraft(null);
    if (size.w === stage.w && size.h === stage.h) { if (canvasDraft && film.film) preview.current?.update(film.film); return; }
    void edit(canvasOps(size), 'plugin.cut.history.stepEdit');
  }, [edit, stage, canvasOps, canvasDraft, film.film]);
  const stageFullRef = React.useRef<HTMLDivElement>(null);
  const [nativeFullscreen, setFullscreen] = React.useState(false);
  const [review, setReview] = React.useState<{ turn: string; id: string; ids: string[] } | null>(null);
  const [prior, setPrior] = React.useState<{prior: Film | null; next: Film; resources: boolean} | null>(null);
  const [compare, setCompare] = React.useState(false);
  const [confirmRestore, setConfirmRestore] = React.useState(false);
  const previousView = React.useRef<PreviewHandle>(null);
  const fullscreen = nativeFullscreen || !!review;
  const closeReview = React.useCallback(() => { pause(); setReview(null); setCompare(false); setConfirmRestore(false); }, [pause]);
  React.useEffect(() => {
    setPrior(null);
    if (!review?.turn) return;
    const controller = new AbortController();
    void fetch('/api/projects/' + encodeURIComponent(projectId) + '/history/turns/' + encodeURIComponent(review.turn) + '/comparison',
      { signal: controller.signal }).then(res => res.ok ? res.json() : null).then(result => {
        if (!controller.signal.aborted && result?.comparison?.next) setPrior(result.comparison);
      }).catch(()=>{});
    return () => controller.abort();
  }, [projectId, review?.turn]);
  const currentId = review?.id;
  const reviewBlock = currentId ? blockByClip.get(currentId) : null;
  const beforeFilm = prior?.prior;
  // History captures the timeline, but referenced HTML, audio and media are
  // read from disk. Drawing an unchanged clip would show today's content twice.
  const sameLayout = React.useMemo(() => {
    if (!beforeFilm || !currentId || !prior) return false;
    const row = (value: Film) => value.tracks.findIndex(track => track.clips.some(clip => clip.id === currentId));
    const index = row(beforeFilm);
    if (index < 0 || index !== row(prior.next)) return false;
    const pick = (value: Film) => value.tracks[index]?.clips.find(clip => clip.id === currentId);
    return alike(pick(beforeFilm), pick(prior.next)) && alike(beforeFilm.stage, prior.next.stage);
  }, [beforeFilm, prior, currentId]);
  const canCompare = !sameLayout && !!beforeFilm?.tracks.some(track=>track.clips.length);
  const reviewTitle = (reviewBlock?.title || currentId || '').replace(/\.(mp4|mov|mkv|webm|m4a|wav|mp3|html?)$/i, '')
    .replace(/[_-]+/g, ' ').replace(/^./, ch => ch.toUpperCase());
  const playChange = (id: string) => {
    const block = blocksRef.current.find(b=>b.clipId === id);
    if (!block) return;
    setCompare(false); setConfirmRestore(false);
    const startMs = Math.max(0, block.startMs);
    playRange({startMs, endMs: Math.min(player.current.duration * 1000, block.endMs + 1300)});
  };
  const reviewIndex = review ? review.ids.indexOf(review.id) : -1;
  const stepReview = (step: number) => {
    if (!review) return;
    const id = review.ids[reviewIndex+step];
    if (!id) return;
    setReview({...review, id}); playChange(id);
  };
  // Compare without writing a timeline or playing a second audio mix.
  React.useEffect(() => {
    if (compare && beforeFilm) {
      previousView.current?.update(beforeFilm);
      previousView.current?.seek(player.current.time());
    }
  }, [compare, beforeFilm]);
  // Only revert an independent, still-identical change. Never ripple a
  // later trim, alter a shared file or silently replace someone's work.
  const restoreOps = React.useMemo((): Op[] => {
    if (!currentId || !prior || !reviewBlock || !film.film || agentWorking) return [];
    const live = filmClipById.get(currentId);
    const pick = (f: Film | null) => f?.tracks.flatMap(track=>track.clips).find(clip=>clip.id===currentId);
    const original = pick(prior.prior), made = pick(prior.next);
    if (!live || !made || !alike(live,made) || film.film.tracks.some(tr=>tr.locked && tr.clips.includes(live))) return [];
    if (!original) {
      const track = film.film.tracks.findIndex(t=>t.clips.includes(live));
      if (track < 0 || track === mainTrack || linkedIds(editModel(), [currentId]).some(id => id !== currentId) || !['mg','video'].includes(reviewBlock.kind)) return [];
      return [{op:'remove',clip:currentId}];
    }
    if (live.src !== original.src || live.at !== original.at || !alike(live.time, original.time)) return [];
    const fields = Object.fromEntries(['style','box','size','volume','overrides','disabled'].flatMap(field=>{
      const was = original[field as keyof typeof original];
      return alike(was, live[field as keyof typeof live]) ? [] : [[field, was ?? null]];
    }));
    return Object.keys(fields).length ? [{op:'fields',clip:currentId,fields}] : [];
  }, [currentId, prior, film.film, filmClipById, reviewBlock, agentWorking, mainTrack, editModel]);
  const restoreClip = async () => {
    if (!restoreOps.length) return;
    if (!confirmRestore) { pause(); setConfirmRestore(true); return; }
    const error = await edit(restoreOps, 'plugin.cut.history.stepRestoreEdits');
    closeReview();
    if (error) toast.show(error);
  };
  const reviewing = !!review;
  React.useLayoutEffect(() => {
    const el = stageFullRef.current;
    if (!reviewing || !el) return;
    const active = document.activeElement;
    el.setAttribute('popover', 'manual');
    el.showPopover();
    el.querySelector<HTMLButtonElement>('[data-review-close]')?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); closeReview(); }
      if (e.key === 'Tab') {
        const buttons = Array.from(el.querySelectorAll<HTMLElement>('[data-review-bar] button:not([disabled])'));
        const next = buttons.indexOf(document.activeElement as HTMLElement) + (e.shiftKey ? -1 : 1);
        buttons[(next + buttons.length) % buttons.length]?.focus(); e.preventDefault();
      }
    };
    window.addEventListener('keydown',key,true);
    return () => {
      window.removeEventListener('keydown',key,true);
      if (el.matches(':popover-open')) el.hidePopover();
      el.removeAttribute('popover');
      if (active instanceof HTMLElement && active.isConnected) active.focus({ preventScroll: true });
    };
  }, [reviewing,closeReview]);
  const startReview = React.useRef<(id:string,ids:string[],turn:string)=>void>(()=>{});
  startReview.current = (id, ids, turn) => {
    const kept = [...new Set(ids.filter(i=>blockByClip.has(i)))];
    if (!blockByClip.has(id) || !viewerReady || coverLiveOn || nativeFullscreen) { toast.show('Wait for the timeline to finish loading.'); return; }
    dismissLibraryPreview.current();
    setReview({id, ids:kept.includes(id)?kept:[id,...kept], turn});
    playChange(id);
  };
  React.useEffect(() => {
    if (!libraryTrial?.lut || fullscreen) return undefined;
    const ids = trialVideos.current;
    let canceled = false;
    let shown = false;
    void filmApi.bundledLook(projectId, libraryTrial.id, ids).then((write) => {
      if (canceled) return;
      shown = true;
      colorHost.preview(write, ids);
    }).catch((error) => {
      if (canceled) return;
      setLibraryTrial(null);
      toast.showError(error instanceof Error ? error.message : t('plugin.cut.inspector.lutInvalid'));
    });
    return () => {
      canceled = true;
      if (shown) colorHost.preview(null, ids);
    };
  }, [libraryTrial, libraryTrialRound, fullscreen, projectId, colorHost, toast, t]);
  /* the cover design shows the edit's own player over its cover while a moment of the film is picked (cover/
     CoverDesigner): the stage lifted into the page's top layer at that place (as full screen lifts it: nothing loads
     again), cut to the cover's shape, its zoom and its marks off; null: in its place */
  const [coverLive, setCoverLive] = React.useState<CoverLivePlace | null>(null);
  const coverLiveOn = coverLive != null;
  React.useLayoutEffect(() => {
    const el = stageFullRef.current;
    if (!el || !coverLiveOn || typeof el.showPopover !== 'function') return undefined;
    el.setAttribute('popover', 'manual');
    try { el.showPopover(); } catch { /* lifted already */ }
    return () => {
      try { el.hidePopover(); } catch { /* not lifted */ }
      el.removeAttribute('popover');
    };
  }, [coverLiveOn]);
  React.useEffect(() => {
    const onChange = () => {
      const active = document.fullscreenElement === stageFullRef.current && !!stageFullRef.current;
      if (!active && fullscreenScrubResume.current !== null) fullscreenScrubCommit(player.current.time() * 1000);
      setFullscreen(active);
    };
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, [fullscreenScrubCommit]);
  const toggleFullscreen = React.useCallback(() => {
    if (reviewing) { closeReview(); return; }
    if (document.fullscreenElement) void document.exitFullscreen();
    else void stageFullRef.current?.requestFullscreen();
  }, [reviewing,closeReview]);
  const [volume, setVolumeState] = React.useState(1);
  const [muted, setMutedState] = React.useState(false);
  const [rate, setRateState] = React.useState(1);
  /** Play at this speed from now on (the viewer's playback settings, the full-screen player's). */
  const setSpeed = React.useCallback((speed: number) => {
    player.current.setRate(speed);
    speedRef.current = player.current.rate;
    setRateState(player.current.rate);
  }, []);
  /* full screen only: elsewhere K, M, C and F are the editor's keys */
  useFullscreenKeys({
    enabled: fullscreen,
    onToggle: toggle,
    onToggleMute: () => { player.current.setMuted(!player.current.muted); setMutedState(player.current.muted); },
    onExit: toggleFullscreen,
  });

  /*
   * ── keys (lib/keymap, the scheme chosen in Settings; by default): Space plays, J / K / L shuttle, I / O mark a range,
   * ← / → step a frame (⇧ ten), ↑ / ↓ go from cut to cut, ⌘Z / ⇧⌘Z undo; the timeline's own (⌘B, Q / W, ⌥← / →, N…)
   * through its commands. Not while typing, nor in a dialog. ──
   */
  const tabbed = React.useRef(false);
  React.useEffect(() => {
    const byKey = (e: KeyboardEvent) => { if (e.key === 'Tab') tabbed.current = true; };
    const byPointer = () => { tabbed.current = false; };
    window.addEventListener('keydown', byKey, true);
    window.addEventListener('pointerdown', byPointer, true);
    return () => { window.removeEventListener('keydown', byKey, true); window.removeEventListener('pointerdown', byPointer, true); };
  }, []);
  /* K (stop) held down: J and L (back, forward) step a frame (K+J, K+L) */
  const kHeld = React.useRef(false);
  React.useEffect(() => {
    const up = (e: KeyboardEvent) => {
      const key = parseCombo(comboOf({ key: e.key, code: e.code, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false }, MAC) ?? '')?.key;
      if (key && currentKeymap()['shuttle-stop'].some((combo) => parseCombo(combo)?.key === key)) kHeld.current = false;
    };
    const lost = () => { kHeld.current = false; };
    window.addEventListener('keyup', up, true);
    window.addEventListener('blur', lost);
    return () => { window.removeEventListener('keyup', up, true); window.removeEventListener('blur', lost); };
  }, []);
  /**
   * With an app that has a chat (lib/host.ts `refer`): ⌘L (Ctrl+L) references what is selected (selectedRefs). True:
   * the key was taken.
   */
  const referKeysRef = React.useRef<(event: KeyboardEvent) => boolean>(() => false);
  referKeysRef.current = (event) => {
    const refer = refChat.refer;
    const el = event.target as HTMLElement | null;
    if (!refer || event.defaultPrevented || isTypingTarget(el) || el?.closest?.('[role="dialog"]')) return false;
    if (keyAction(event) === 'refer') {
      event.preventDefault();
      for (const ref of selectedRefs()) refer(ref);
      return true;
    }
    return false;
  };
  /* the keys, read fresh each time (they act on what is selected and marked now) */
  const keyNowRef = React.useRef<(event: KeyboardEvent) => void>(() => {});
  keyNowRef.current = (event) => {
    if (referKeysRef.current(event)) return;
    const el = event.target as HTMLElement | null;
    /* the cover design (a window over the edit) has keys of its own */
    if (document.querySelector('[data-cover-design]')) return;
    const cmd = keyAction(event);
    if (cmd === 'undo' || cmd === 'redo') {
      /* A drop returns focus to its library card. Keep film undo there, while search and host text
         fields retain their own native undo. */
      if (el?.closest('[role="dialog"]') || (el?.closest('[data-studio-library]') ? isTextField(el) : isTypingTarget(el))) return;
      /* not checked against canUndo: a nudge on the picture not written yet is written first, and is the step undone */
      event.preventDefault();
      stepHistory(cmd);
      return;
    }
    if (cmd === 'play-pause') {
      /* the library's panes are Studio's own: Space plays there too (its "+" just pressed is not pressed again), but
         not in its search field */
      if (el?.closest?.('[data-studio-library]') ? isTextField(el) : isTypingTarget(el)) return;
      if (event.repeat) { event.preventDefault(); return; }
      if (el?.closest('[role="dialog"]')) return;
      if (tabbed.current && el?.closest('button, a, [role="button"]')) return;
      event.preventDefault();
      const active = document.activeElement;
      if (!tabbed.current && active && active !== document.body && 'blur' in active) (active as HTMLElement).blur();
      if (!player.current.playing && !pickedMedia) {
        const from = timelineCommands.current?.takeSkim();
        if (from != null) seek(from);
      }
      toggle();
      return;
    }
    if (event.defaultPrevented || isTypingTarget(el) || el?.closest?.('[role="dialog"]')) return;
    /* Esc lets the range go as it lets the selection go (those listen on their own); a menu or a panel open takes it */
    if (event.key === 'Escape' && !popupOpen('[role="menu"], [role="listbox"], [data-popover-panel]')) {
      if (dismissLibraryPreview.current()) { event.preventDefault(); return; }
      if (markedRange) setMarkedRange(null);
    }
    if (!cmd) return;
    /* a menu or a list open has the arrows; a slider (the ruler, a volume) steps itself with ← / → */
    if (el?.closest?.('[role="menu"], [role="listbox"]') && (/^(frame|second|prev|next|start|end|nudge|overwrite-track)/.test(cmd))) return;
    if (el?.closest?.('[role="slider"], input[type="range"]') && /^(frame|second|start|end)/.test(cmd)) return;
    const commands = timelineCommands.current;
    const now = player.current.time() * 1000;
    const go = (ms: number) => { pause(); seek(Math.max(0, Math.min(totalMs, ms))); };
    const take = () => event.preventDefault();
    const once = !event.repeat;
    switch (cmd) {
      case 'export':
        if (keptOver || fullscreen) return;
        take();
        if (once && !exportOpen) promptcutExport();
        return;
      case 'preview-fullscreen':
        if (!(totalMs > 0)) return;
        take();
        if (once) toggleFullscreen();
        return;
      case 'shuttle-back': case 'shuttle-stop': case 'shuttle-forward': {
        /* the source viewer has its own playhead: J / K / L are the film's only while the film is shown */
        if (pickedMedia || !(totalMs > 0)) return;
        take();
        if (cmd === 'shuttle-stop') { kHeld.current = true; if (once) shuttle('k'); return; }
        if (kHeld.current) { go(stepFrames(now, cmd === 'shuttle-back' ? -1 : 1)); return; }
        if (once) shuttle(cmd === 'shuttle-back' ? 'j' : 'l');
        return;
      }
      case 'mark-in': case 'mark-out':
        if (!(totalMs > 0)) return;
        take();
        /* an end that would leave no range (I at the film's end) leaves the range as it was */
        markTimelineRange(cmd === 'mark-in' ? 'in' : 'out', now);
        return;
      case 'clear-range':
        if (!markedRange) return;
        take();
        setMarkedRange(null);
        return;
      case 'go-in': case 'go-out':
        if (!markedRange) return;
        take();
        go(cmd === 'go-in' ? markedRange.startMs : markedRange.endMs);
        return;
      case 'loop':
        take();
        if (once) setLoop((on) => !on);
        return;
      case 'compare-grades':
        take();
        if (once) setUngraded((on) => !on);
        return;
      case 'play-range':
        if (!(totalMs > 0)) return;
        take();
        if (!once) return;
        if (markedRange) playRange(markedRange); else toggle();
        return;
      case 'frame-back': case 'frame-forward': case 'jump-back': case 'jump-forward': case 'start': case 'end': {
        if (!(totalMs > 0)) return;
        take();
        /* a frame (or ten, ⇧) on from the frame the playhead is on, so stepping never drifts */
        const frames = (cmd.endsWith('back') ? -1 : 1) * (cmd.startsWith('jump') ? JUMP_FRAMES : 1);
        const next = cmd === 'start' ? 0 : cmd === 'end' ? totalMs : stepFrames(now, frames);
        pause();
        seek(Math.max(0, Math.min(totalMs, next)));
        return;
      }
      case 'prev-cut': case 'next-cut': {
        if (!(totalMs > 0)) return;
        take();
        const to = nextCut(cutPoints(tracksRef.current), now, cmd === 'next-cut' ? 1 : -1);
        if (to != null) go(to);
        return;
      }
      case 'toggle-clip': {
        const edits = toggleClipEdits(selectedClips);
        if (!edits.length) return;
        take();
        if (once) void editBlocks(edits);
        return;
      }
      case 'duplicate':
        if (!selectedBlocks.length) return;
        take();
        if (once) void duplicateBlocks(selectedBlocks);
        return;
      case 'add-marker': case 'next-marker': case 'prev-marker':
        /* markers (use-editor-tools): the film's, while the film is shown */
        if (pickedMedia || !(totalMs > 0) || !once) return;
        take();
        tools.onKey(cmd);
        return;
      case 'insert-source': case 'overwrite-source':
        /* the source viewer's keys (it takes them first while it is up) */
        return;
      case 'range-clip': {
        /* ⇧X: the range is the selected clips' span */
        if (!selectedBlocks.length) return;
        take();
        rangeFromClips();
        return;
      }
      case 'copy-attrs': if (!selectedBlocks.length) return; take(); if (once) copyAttrs(selectedClips); return;
      case 'paste-attrs': if (!selectedBlocks.length) return; take(); if (once) askPasteAttrs(selectedClips); return;
      case 'speed': {
        /* ⌘R: with nothing selected, the whole film's speed; else the selected clips' speed, in the inspector (one
           clip's, or many at once) */
        if (!once) return;
        if (!selectedBlocks.length) {
          if (!filmRef.current?.tracks.some((tr) => tr.clips.length)) return;
          take();
          setRetimeOpen(true);
          return;
        }
        take();
        setInspectorContent('selection');
        setInspectorOpen(true);
        /* the number beside the slider: typed into at once */
        window.setTimeout(() => document.querySelector<HTMLInputElement>(`[data-speed-field] input[aria-label="${t('plugin.cut.inspector.speed')}"]:not([type=range])`)?.focus(), 80);
        return;
      }
      case 'compound': {
        /* ⌥G: the selected clips made one compound clip */
        const picked = selectedBlocks.filter((b) => b.clipId);
        if (!picked.length || !once) return;
        take();
        void makeCompound(picked).then((err) => { if (err) toast.showError(err); });
        return;
      }
      case 'uncompound': {
        /* ⌥⇧G: the selected compound clip taken apart */
        const held = selectedBlocks.find((b) => compoundFolder(b.src));
        if (!held || !once) return;
        take();
        void breakCompound(held).then((err) => { if (err) toast.showError(err); });
        return;
      }
      case 'detach-audio': {
        /* ⇧⌃S: the selected videos' sounds, each on a track of its own */
        const videos = selectedBlocks.filter(hasSoundToDetach);
        if (!videos.length || !once) return;
        take();
        void detachAudio(videos).then((err) => { if (err) toast.showError(err); });
        return;
      }
      default:
        break;
    }
    if (!commands || !timelineOpen) return;
    switch (cmd) {
      case 'split': take(); if (once) commands.split(); return;
      case 'split-all': take(); if (once) commands.splitAll(); return;
      case 'cut': if (!selectedBlocks.length) return; take(); if (once) commands.cut(); return;
      case 'nudge-back': case 'nudge-forward':
        if (!selectedBlocks.length) return;
        take();
        commands.nudge(cmd === 'nudge-back' ? -1 : 1);
        return;
      case 'overwrite-track-down': case 'overwrite-track-up':
        if (!selectedBlocks.length) return;
        take();
        if (once) commands.overwriteTrack(cmd === 'overwrite-track-up' ? -1 : 1);
        return;
      case 'zoom-fit': take(); commands.zoomFit(); return;
      case 'zoom-in': case 'zoom-out': case 'zoom-reset':
        /* pressed in the picture (the film's frame passes its keys on, with no target here); the window's own presses
           are the timeline's (Timeline zooms on them itself) */
        if (event.target) return;
        take();
        commands.zoom(cmd);
        return;
      case 'toggle-skimming': take(); if (once) commands.toggleSkimming(); return;
      case 'select-left': case 'select-right': take(); if (once) commands.selectSide(cmd === 'select-left' ? -1 : 1); return;
      case 'ripple-start': take(); if (once) commands.rippleTrimStart(); return;
      case 'ripple-end': take(); if (once) commands.rippleTrimEnd(); return;
      case 'toggle-snap': case 'toggle-magnet': case 'toggle-linkage': {
        take();
        if (!once) return;
        const pref = cmd === 'toggle-snap' ? 'snap' : cmd === 'toggle-magnet' ? 'magnet' : 'linkage';
        const on = !readTimelinePrefs()[pref];
        if (pref === 'snap') commands.toggleSnap();
        else if (pref === 'magnet') commands.toggleMagnet();
        else commands.toggleLinkage();
        toast.show(`${t(`plugin.cut.timeline.${pref}`)} · ${t(`plugin.cut.timeline.${pref}${on ? 'On' : 'Off'}`)}`);
        return;
      }
      default:
    }
  };
  /* the same keys pressed while the picture has focus come through the preview (key events stay in their document) */
  const onKeyRef = React.useRef<(event: KeyboardEvent) => void>(() => {});
  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => keyNowRef.current(event);
    onKeyRef.current = onKey;
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  /* ⌘V with the picture's keyboard pastes what was copied last, as the timeline's does (which does not hear it) */
  const pasteKeyRef = React.useRef<() => void>(() => {});
  pasteKeyRef.current = () => {
    if (!layerBoardRef.current && !clipboard.length) return;
    const lane = selectedBlocks[0] ? laneOfBlock(timelineTracks, selectedBlocks[0].id) : null;
    void pasteAt(lane, timeRef.current).then((f) => { if (f) toast.show(f); });
  };
  const previewKey = React.useCallback((event: KeyboardEvent) => {
    if (keyAction(event) === 'paste' && !event.defaultPrevented) { event.preventDefault(); pasteKeyRef.current(); return; }
    onKeyRef.current(event);
  }, []);

  /* ── top bar: title, menus, panels ── */
  /* the film as a whole, for the inspector when nothing is selected, and its tracks' badges */
  const filmSummary = React.useMemo(() => {
    const tracks = film.film?.tracks ?? [];
    return { title, durationMs: totalMs, tracks: tracks.length, clips: tracks.reduce((n, tr) => n + tr.clips.length, 0), empty, badges: filmTrackBadges(tracks) };
  }, [title, totalMs, film.film?.tracks, empty]);
  /* ── the film's covers (lib/covers, plugins/film/server/covers.mjs): the tile at the head of the main track opens the cover
     design, a large window over the edit (components/cover/CoverDesigner); the film stays as it is under it ── */
  const [coverList, setCoverList] = React.useState<CoverList | null>(null);
  const [coverOpen, setCoverOpen] = React.useState(false);
  const coverRequest = React.useRef(0);
  const readCovers = React.useCallback(() => {
    const started = ++coverRequest.current;
    void coversApi.list(projectId).then((list) => { if (started === coverRequest.current) setCoverList(list); }, () => {});
  }, [projectId]);
  React.useEffect(() => {
    if (coverOpen) return;
    readCovers();
    return onProjectCoverChange((changed) => { if (changed === projectId) readCovers(); });
  }, [coverOpen, projectId, readCovers]);
  const mainCoverInfo = coverList?.covers.find((c) => c.folder === coverList.main) ?? null;
  const exportCovers = (folders: string[]) => {
    if (!folders.length) return;
    void coversApi.draw(projectId, folders).then(({ files }) => toast.show(t('plugin.cut.covers.exported').replace('{n}', String(files.length))),
      (e) => toast.showError(t('plugin.cut.covers.failed').replace('{error}', e instanceof Error ? e.message : String(e))));
  };
  /* the film's covers taken away (to the Recycle Bin): the tile is the dashed Cover again */
  const removeCovers = (folders: string[]) => {
    void (async () => {
      for (const folder of folders) await coversApi.discard(projectId, folder); // eslint-disable-line no-await-in-loop
    })().then(() => toast.show(t('plugin.cut.covers.removed')),
      (e) => toast.showError(t('plugin.cut.covers.failed').replace('{error}', e instanceof Error ? e.message : String(e)))).finally(readCovers);
  };
  /* what the cover design is given of the film (cover/CoverDesigner CoverFilm): its picture at a moment from the clip
     there, a picture the timeline has drawn already when it has one near it (shown at once), else that clip's own (a
     page drawn alone, a video's frame, a picture as it is: never the whole film drawn again); where the main track's
     shots start; what the cover shows at once as it opens (the viewer's picture, taken as it is pressed); and the edit's
     own player, which shows a moment as it is picked and is lifted over the cover meanwhile (coverLive) */
  const loadedThumbsRef = React.useRef(loadedThumbs);
  loadedThumbsRef.current = loadedThumbs;
  const coverFrameAt = React.useCallback((ms: number, w: number, stepMs = 100): string | null => {
    const picture = (b: TimelineBlock) => (b.kind === 'video' || b.kind === 'mg') && b.src != null && !b.cue && !b.noLength && b.startMs <= ms && ms < b.endMs;
    const main = tracksRef.current.find((tr) => tr.main);
    const b = main?.blocks.find(picture) ?? blocksRef.current.find(picture);
    if (!b?.src) return null;
    const version = mtimeOf.get(b.src) ?? 0;
    if (PICTURE_FILE.test(b.src)) return `${folder}${b.src.split('/').map(encodeURIComponent).join('/')}?v=${version}`;
    const token = b.clipId ? tweakTokens.get(b.clipId) : undefined;
    const into = freezeSourceMs(b, ms) ?? 0;
    /* the timeline's own picture of this clip nearest the moment, within half of what one stands for */
    const prefix = `${version}${token ? `.${token}` : ''}:${clipThumbId(b)}@`;
    let near: string | null = null;
    let best = stepMs / 2;
    for (const [key, url] of loadedThumbsRef.current) {
      if (!key.startsWith(prefix)) continue;
      const d = Math.abs(Number(key.slice(prefix.length, key.indexOf('#', prefix.length))) - into);
      if (d <= best) { best = d; near = url; }
    }
    if (near) return near;
    /* else asked for on a grid (a tenth of a second, a frame closer in), so the same moment is the same picture */
    const unit = stepMs < 100 ? 1000 / 30 : 100;
    return `/api/projects/${encodeURIComponent(projectId)}/media?what=frame&path=${encodeURIComponent(b.src)}&ms=${Math.round(Math.round(into / unit) * unit)}&w=${w}&v=${version}${filmSrcIsPage(b.src) ? `.${pageFilesTick}` : ''}${token ? `.${token}&clip=${encodeURIComponent(b.clipId!)}` : ''}`;
  }, [projectId, folder, mtimeOf, tweakTokens, pageFilesTick]);
  /* the timeline's scrub lens (components/ScrubLens): a clip's picture at a film time, along the clip's own source
     times even past its edges (a trim pulls them out). Not exact: the timeline's own picture of the clip nearest it,
     within half a second, from memory; exact: that frame cut by the frame server (asked for on the frame's own
     millisecond, lib/scrub-lens frameRequestMs), which the browser then keeps */
  const lensThumbs = React.useRef<{ from: ReadonlyMap<string, string>; by: Map<string, [number, string][]> } | null>(null);
  const lensSource = React.useMemo((): LensFrameSource => ({
    aspect: (film.film?.stage?.w ?? 16) / (film.film?.stage?.h ?? 9),
    frame: (b, ms, exact) => {
      if ((b.kind !== 'video' && b.kind !== 'mg') || b.src == null || b.cue || b.noLength) return null;
      const version = mtimeOf.get(b.src) ?? 0;
      if (PICTURE_FILE.test(b.src)) return `${folder}${b.src.split('/').map(encodeURIComponent).join('/')}?v=${version}`;
      const token = b.clipId ? tweakTokens.get(b.clipId) : undefined;
      const into = clipSourceMs(b, ms);
      if (!exact) {
        const loaded = loadedThumbsRef.current;
        if (lensThumbs.current?.from !== loaded) lensThumbs.current = { from: loaded, by: new Map() };
        const prefix = `${version}${token ? `.${token}` : ''}:${clipThumbId(b)}@`;
        let shots = lensThumbs.current.by.get(prefix);
        if (!shots) {
          shots = [];
          for (const [key, url] of loaded) {
            if (key.startsWith(prefix)) shots.push([Number(key.slice(prefix.length, key.indexOf('#', prefix.length))), url]);
          }
          lensThumbs.current.by.set(prefix, shots);
        }
        let near: string | null = null;
        let best = 500;
        for (const [at, url] of shots) {
          const d = Math.abs(at - into);
          if (d <= best) { best = d; near = url; }
        }
        return near;
      }
      /* the source frame on screen then, on the file's own frame grid (its probed rate; the timeline's until it is
         probed; a page is drawn at any moment) */
      const grid = filmSrcIsPage(b.src) ? null : facts.get(b.src)?.fps ?? projectFps;
      return `/api/projects/${encodeURIComponent(projectId)}/media?what=frame&path=${encodeURIComponent(b.src)}&ms=${frameRequestMs(sourceFrameMs(into, grid))}&w=400&v=${version}${filmSrcIsPage(b.src) ? `.${pageFilesTick}` : ''}${token ? `.${token}&clip=${encodeURIComponent(b.clipId!)}` : ''}`;
    },
  }), [film.film?.stage?.w, film.film?.stage?.h, projectId, folder, mtimeOf, tweakTokens, pageFilesTick, facts, projectFps]);
  const coverShots = React.useMemo(() => {
    const main = timelineTracks.find((tr) => tr.main);
    return [...new Set((main?.blocks ?? []).filter((b) => (b.kind === 'video' || b.kind === 'mg') && !b.cue).map((b) => Math.round(b.startMs)))].sort((a, b) => a - b);
  }, [timelineTracks]);
  const coverPlayer = React.useMemo((): CoverPlayer => ({
    show: (seconds) => skimPreview(seconds * 1000),
    exact: async (seconds) => {
      const p = preview.current;
      if (!p) return;
      const t = pictureAt(seconds);
      p.scrub(t);
      await p.cue?.(t);
    },
    back: () => skimPreview(null),
    place: setCoverLive,
    capture: studioHost?.capture ? (rect) => studioHost!.capture!(rect) : null,
  }), [skimPreview, pictureAt]);
  const [coverInstant, setCoverInstant] = React.useState<string | null>(null);
  const [coverAtMs, setCoverAtMs] = React.useState(0);
  const openCover = React.useCallback(() => {
    pause();
    const at = timeRef.current;
    setCoverAtMs(at);
    const opened = coverList?.covers.find((c) => c.folder === coverList.main) ?? coverList?.covers[0] ?? null;
    if (opened) { setCoverInstant(coverThumb(projectId, opened, 200)); setCoverOpen(true); return; }
    /* none yet: the frame the viewer shows, as it is on screen (the desktop app takes it), else the clip's own there */
    const fallback = coverFrameAt(at, 640);
    const frame = [...document.querySelectorAll<HTMLIFrameElement>('[data-viewer-pane] iframe[title="film"]')].find((f) => f.getBoundingClientRect().width > 0);
    const pane = document.querySelector('[data-viewer-pane]')?.getBoundingClientRect();
    const r = frame?.getBoundingClientRect();
    const whole = r && pane && r.left >= pane.left - 1 && r.top >= pane.top - 1 && r.right <= pane.right + 1 && r.bottom <= pane.bottom + 1;
    if (!studioHost?.capture || !r || !whole) { setCoverInstant(fallback); setCoverOpen(true); return; }
    let over = false;
    const go = (picture: string | null) => { if (over) return; over = true; setCoverInstant(picture ?? fallback); setCoverOpen(true); };
    window.setTimeout(() => go(null), 350);
    void studioHost.capture({ x: r.left, y: r.top, width: r.width, height: r.height }).then(go, () => go(null));
  }, [pause, coverList, projectId, coverFrameAt]);
  /* the design closed: the player back where it was, and the moments it took from it drawn again sharp, the covers read
     once that is done. The server swaps only the quick pictures still on each cover, so a cover changed meanwhile (opened
     again, a title typed) keeps its change; open again by then, the covers are read when it closes */
  const coverOpenNow = React.useRef(coverOpen);
  coverOpenNow.current = coverOpen;
  const closeCover = React.useCallback((done?: { sharpen: string[] }) => {
    setCoverLive(null);
    skimPreview(null);
    setCoverOpen(false);
    if (done?.sharpen.length) void coversApi.sharpen(projectId, done.sharpen).then(() => { if (!coverOpenNow.current) readCovers(); }, () => {});
  }, [skimPreview, projectId, readCovers]);
  const coverTile = React.useMemo(() => ({
    thumb: mainCoverInfo ? coverThumb(projectId, mainCoverInfo, 200) : null,
    open: openCover,
    menu: (): ContextMenuEntry[] => [
      { id: 'open', label: mainCoverInfo ? t('plugin.cut.covers.menuOpen') : t('plugin.cut.covers.tileNewTip'), onSelect: openCover },
      ...(coverList?.covers.length ? [
        { id: 'export', label: t('plugin.cut.covers.menuExport'), onSelect: () => exportCovers(coverList.covers.map((c) => c.folder)) },
        { id: 'remove-gap', separator: true as const },
        { id: 'remove', label: t('plugin.cut.covers.remove'), note: t('covers.removeNote'), danger: true, onSelect: () => removeCovers(coverList.covers.map((c) => c.folder)) },
      ] : []),
    ],
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [mainCoverInfo, coverList, projectId, t, openCover]);
  /* captions of what is said (the library's captions): what went wrong, shown there; with no service to transcribe, it opens Services */
  const [subtitleProblem, setSubtitleProblem] = React.useState<{ text: string; connect: boolean; downloading?: boolean } | null>(null);
  React.useEffect(() => {
    if (!subtitleProblem?.connect) return;
    // Setup only re-enables the action. The user still decides when to run it.
    const update = (event: Event) => {
      const { ready, running, failed, message } = (event as CustomEvent).detail;
      setSubtitleProblem(old => !old?.connect ? old : ready ? null
        : { connect: true, downloading: running, text: running || failed ? message : '' });
    };
    window.addEventListener('promptcut:speech-setup', update);
    return () => window.removeEventListener('promptcut:speech-setup', update);
  }, [subtitleProblem?.connect]);
  const [captionsMaking, setCaptionsMaking] = React.useState(false);
  /**
   * The library's New captions of what is said: by every clip with a transcript and those ticked; in the words said
   * (`original`, on the track of speech, else a new one), translated (on a track of its own), or both.
   */
  const makeCaptions = React.useCallback(async ({ original, translate }: CaptionsMake) => {
    setSubtitleProblem(null);
    setCaptionsMaking(true);
    try {
      const chosen = heardClips.filter((h) => h.transcribed || captionPicked.has(h.clipId));
      /* the chosen clips with no transcript yet are transcribed first; those with one are used as they are (a voice made
         with its words timed is never heard again), and made captions even when the rest cannot be transcribed (which
         the library then says, and why) */
      const need = [...new Set(chosen.filter((h) => !h.transcribed).map((h) => h.src))];
      if (need.length) {
        const r = await subs.transcribe(need);
        if (!r.ok) {
          setSubtitleProblem({ text: r.needsTranscriber ? '' : r.error ?? '', connect: !!r.needsTranscriber });
          if (!chosen.some((h) => h.transcribed)) return;
        }
      }
      /* what speaks is what has its words (a clip not ticked has none): the captions follow whatever speaks from now on */
      const src = original ? await captionsFromSpeech(null) : null;
      if (original && !src) return;
      if (translate && src) await translateTrack({ src }, translate);
      else if (translate) {
        /* the translation alone: of what is said, kept nowhere in the words said */
        const got = await fetch(`/api/plugins/film/projects/${encodeURIComponent(projectId)}/caption-tracks/speech`).then((r) => (r.ok ? r.json() : null), () => null) as { text?: string } | null;
        if (!got?.text?.includes('-->')) { toast.show(t('plugin.cut.timeline.captionsNone')); return; }
        await translateTrack({ text: got.text, name: `${t('plugin.cut.captionTrack.fileName')}.${translate}` }, translate);
      }
    } finally { setCaptionsMaking(false); }
  }, [subs, heardClips, captionPicked, captionsFromSpeech, translateTrack, projectId, toast, t]);
  /** The library's New captions of a subtitle file: as it is, translated, or both. */
  const captionsFromFile = React.useCallback(async (file: File, { original, translate }: CaptionsMake) => {
    setCaptionsMaking(true);
    try {
      const src = original ? await newCaptionTrack(file) : null;
      if (original && !src) return;
      if (translate) await translateTrack(src ? { src } : { text: await file.text(), name: `${file.name.replace(/\.[^.]+$/, '')}.${translate}` }, translate);
    } finally { setCaptionsMaking(false); }
  }, [newCaptionTrack, translateTrack]);
  /* the project's version history is the shell's (shell/history); what it asks of the edit is given with the rest
     below (provide): before it saves a version or puts files back, playing stopped and the edits still waiting to be
     written landed first, so the version holds what the person sees and a restore is not undone by them; once a
     version is put back, here or in another window, the folder's files changed under the editor: its undo steps were
     of the film before, and the film, its settings, markers and captions are read again (each where it is kept:
     use-editor-tools, use-film-subtitles, caption-tracks) */
  const forHistory = React.useRef({ settle: () => film.settled(), restored: () => {} });
  forHistory.current = {
    settle: async () => { pause(); await pendingCues.current; await film.settled(); },
    restored: () => {
      film.forget();
      readFilm();
      void filmApi.settings(projectId).then(setSettings, () => {});
    },
  };
  /* the picture's menu is built before this: it reaches export through a ref */
  const [proofJob, setProofJob] = React.useState<ExportJob | null>(null);
  const checkProof = React.useCallback((job: ExportJob) => { pause(); setProofJob(job); }, [pause]);
  const exportTrayRef = React.useRef<ExportTrayHandle>(null);
  const openClipExport = React.useCallback((clipId: string) => {
    if (!(totalMs > 0)) { toast.show(t('plugin.cut.project.filmNotReady')); return; }
    setExportTarget({ kind: 'clip', id: clipId });
  }, [totalMs, toast, t]);
  openClipExportRef.current = openClipExport;
  const mgBlocks = React.useMemo(() => timelineTracks
    .filter((tr) => !tr.hidden)
    .flatMap((tr) => tr.blocks)
    .filter((b) => b.kind === 'mg' && b.clipId && b.endMs > b.startMs)
    .sort((a, b) => a.startMs - b.startMs)
    .map((b) => ({ clipId: b.clipId!, label: b.title || b.clipId!, startMs: b.startMs, durMs: b.endMs - b.startMs })), [timelineTracks]);
  const exportCameraTrack = React.useMemo(() => {
    if (mainTrack == null || !exportOpen) return null;
    const track = film.film?.tracks[mainTrack];
    if (!track || track.hidden) return null;
    return track.clips.some(c => !c.disabled && !c.sound && filmSrcKind(c.src) === 'video') ? mainTrack : null;
  }, [mainTrack, film.film, exportOpen]);
  const exportFilm = React.useMemo(
    () => (film.film ? filmShape(film.film as unknown as FilmDoc, info?.spans ?? [], mediaFacts) : null),
    [film.film, info, mediaFacts],
  );

  /* what the shell reaches of the edit when it needs it (shell/frame): the picture drawn again, the files the film
     plays; what changing the workbench shown asks of the edit (playing stopped); what the
     layout reads of the edit's panes; what the library does here; and what the edit has on the top bar (below). The
     edit's own functions are called as the latest render made them */
  const forShell = React.useRef({ addFromCanvas, sendFromCanvas, listing });
  forShell.current = { addFromCanvas, sendFromCanvas, listing };
  /* what others put in the film (promptcut/studio addTo: the canvas's file, or its cut, then the film shown), by path;
     the links to the film it shows (lib/links: a clip, a moment, a stretch, as the app's commands they stand for); and
     the app's commands that are the edit's (promptcut/studio onCommand) */
  React.useEffect(() => {
    const show = (link: string) => {
      const command = filmCommandOf(parseLink(link)?.fragment ?? null);
      if (command) hostCommands.current(command);
    };
    const describe = (link: string) => describeFilm.current(link);
    const leaveEdit = provide('cut', {
      opens: [FILM],
      show,
      describe,
      /* a subtitle line pressed in the chat is marked, its panel opened on it; a track's clips selected. The rest of the
         film's things are their links (show) */
      reveal: (reference) => {
        const ref = filmRefOf(reference);
        if (ref?.kind === 'clip' && ref.id && typeof reference.data?.reviewTurn === 'string') {
          const ids = reference.data.reviewIds;
          startReview.current(ref.id, Array.isArray(ids) ? ids : [], reference.data.reviewTurn);
          return true;
        }
        if (ref?.kind === 'clip' && ref.id && reference.data?.editOnTimeline === true) {
          // Clip ids survive reordering. Never fall back to a former slot.
          hostCommands.current({ type: 'select-clip', id: ref.id }, true);
          return true;
        }
        if (ref?.kind !== 'subtitle' && ref?.kind !== 'track') return false;
        hostCommands.current(filmCommandOfRef(ref));
        return true;
      },
      hover: (reference) => setChatFilmRef(filmRefOf(reference)),
      draft: (references, numbers) => setDraftMarks(draftMarksOf(references.map(filmRefOf), numbers)),
      frame: (reference) => { const ref = filmRefOf(reference); return ref ? filmFrame(ref) : null; },
      add: (paths, { show }) => {
        const { listing: listed } = forShell.current;
        const all = listed ? [...listed.files, ...listed.pages] : [];
        const files = paths.flatMap((path) => all.find((f) => f.path === path) ?? []);
        if (show) { void forShell.current.sendFromCanvas(files); return; }
        void (async () => { for (const file of files) await forShell.current.addFromCanvas(file); })();
      },
      settle: () => forHistory.current.settle(),
      restored: () => forHistory.current.restored(),
    });
    return () => { leaveEdit(); };
  }, []);
  React.useEffect(() => onCommand((command) => hostCommands.current(command)), []);
  /* the window is laid out by the shell (shell/layout); how the edit's blocks are drawn there is given here, for
     wherever they are and for the layout's menu, which draws each arrangement with it: each shown or not, its size
     (the layers' kept width while hidden, which rearranging begins from), its seam, and the timeline's fit */
  /* what the inspector shows, said over it where it takes the library's place (the clip's and the film's own have no
     head of their own; a file's properties and the captions' do) */
  const inspectorTitle = inspectorContent !== 'selection' ? '' : selectedBlocks.length > 1 ? t('plugin.cut.inspector.headClips').replace('{n}', String(selectedBlocks.length))
    : selectedBlocks.length === 1 ? t('plugin.cut.inspector.headClip').replace('{length}', `${((selectedBlocks[0]!.endMs - selectedBlocks[0]!.startMs) / 1000).toFixed(1)} s`)
    : pickedTr ? t('plugin.cut.inspector.transition')
    : spotInHand ? t('plugin.cut.inspector.headSpot')
    : stageElement ? t('plugin.cut.inspector.headPicked') : t('plugin.cut.inspector.headVideo');
  const blockSizer = React.useCallback<BlockSizer>((room, places, free) => {
    const drawn = editSizes(room, places, free);
    return {
      viewer: { shown: true, size: 0 },
      layers: { shown: drawn.layersShown, size: drawn.layersShown ? drawn.layersShownWidth : drawn.layersWidth, seam: { min: 180, minRest: MIN_VIEWER, label: t('plugin.cut.layers.resize') } },
      inspector: { shown: drawn.inspectorShown, size: drawn.inspectorShownWidth, seam: { min: MIN_INSPECTOR, minRest: MIN_VIEWER, label: t('plugin.cut.inspector.resize') },
        ...(drawn.inspectorOver ? { over: 'library' as const, ...(inspectorTitle ? { title: inspectorTitle } : {}) } : {}) },
      timeline: { shown: drawn.timelineShown, size: drawn.timelineShownHeight, seam: { min: drawn.timelineMinHeight, minRest: MIN_STAGE_H, label: t('plugin.cut.timeline.resize') }, fit: timelineFit },
    };
  }, [editSizes, timelineFit, t, inspectorTitle]);
  /* the library is the shell's (shell/library); what it does in the edit is given here: a file of the media pane put in
     the film at the playhead or taken in hand (shown in the viewer and the inspector), the library's things added or
     tried over the picture, the captions, the voices. Each the same one until it changes (useSteady) */
  /* the captions' panel of the edit's toolbar: where its button is while it is open */
  /* the timeline's 字幕: captions made in the inspector (components/CaptionsMaker); pressed again, the selection again */
  const makingCaptions = inspectorOpen && inspectorContent === 'make-captions';
  /* kept the same function while what it does stays the same: the timeline is memoized, and a new one each render
     drew all of it again on every time tick */
  const toggleCaptions = React.useCallback(() => {
    if (makingCaptions) { setInspectorContent('selection'); return; }
    setInspectorContent('make-captions');
    setInspectorOpen(true);
  }, [makingCaptions, setInspectorOpen]);
  const libraryCaptions = useSteady<CaptionsActions>({
              heard: heardClips, making: captionsMaking || subs.transcribing, problem: subtitleProblem,
              picked: captionPicked, pick: pickCaptionClip, choosing: setCaptionChoosing,
              speechTrack: speechRow?.badge ?? null, captionTrack: captionRow?.badge ?? null,
              speechAuto: Boolean(speechSrc && cuesOf(speechSrc) && untouchedSpeech(cuesOf(speechSrc)!)),
              make: (o) => void makeCaptions(o), connect: () => openSettings('speech'),
              fromFile: (file, o) => void captionsFromFile(file, o), addOne: () => void captionHere(),
              addTrack: async () => { await newCaptionTrack(null); },
  });
  const libraryPreview = useSteady({ bar: libraryPreviewBar, picture: fullscreen ? null : libraryPreviewPicture, dismissRef: dismissLibraryPreview, begin: beginLibraryPreview });
  const libraryActions = useSteady(library.actions);
  /* the trial's own bar: Done lets it go, Add puts in what is tried (as the drawer's "+": the try goes first) */
  const letGoTrial = React.useCallback(() => { dismissLibraryPreview.current(); }, []);
  const addTried = (item: LibraryItem) => { dismissLibraryPreview.current(); libraryActions.add(item); };
  const [takeFiles, setTakeFiles] = React.useState<WorkspaceResource[] | null>(null);
  const originals = React.useMemo(() => (listing?.files ?? []).filter(file => (file.kind === 'video' || file.kind === 'audio' && !/^assets\/(music|sounds|sfx)\//i.test(file.path))
    && !file.path.startsWith('assets/inspiration/') && !fromLibrary(file.path)), [listing]);
  const findLine = React.useCallback(() => {
    pause();
    dismissLibraryPreview.current();
    pickMedia(null);
    document.querySelector<HTMLVideoElement>('[data-copy-footage] video')?.pause();
    setTakeFiles(originals);
  }, [originals, pause, pickMedia]);
  // A proposal is discovered on open and at the end of a chat turn. The count
  // is optional. Reading speech stays an explicit action inside Transcript.
  const [suggestion, announce] = React.useState<{ revision: string; count: number } | null>(null);
  React.useEffect(() => {
    if (agentWorking) return;
    const ctrl = new AbortController();
    let latest = 0;
    const refresh = () => {
      const request = ++latest;
      void fetch('/api/plugins/autocut/projects/' + encodeURIComponent(projectId) + '/dialogue-proposal',
        { signal: ctrl.signal, cache: 'no-store' }).then(res => res.ok ? res.json() : null)
        .then(result => {
          if (ctrl.signal.aborted || request !== latest) return;
          announce(result?.suggestion ?? null);
        }).catch(() => {});
    };
    refresh();
    window.addEventListener('focus', refresh);
    return () => { ctrl.abort(); window.removeEventListener('focus', refresh); };
  }, [projectId,agentWorking]);
  const [transcriptOpen, setTranscriptOpen] = React.useState(false);
  const openTranscript = React.useCallback(() => {
    pause(); dismissLibraryPreview.current(); pickMedia(null);
    setTranscriptOpen(true);
  }, [pause, pickMedia]);
  const captionText = (id: string) => {
    const cue = cueOf(id);
    return cue ? captionTrackNow(projectId, cue.src)?.cues.find(c => c.id === cue.id)?.text : undefined;
  };
  const cutawaysAt = (ranges: Passage[]) => {
    const model = editModel();
    const main = mainTrackOf(model);
    const upper = new Set(model.filter(t => main != null && t.index < main && !t.locked && !t.captions && !t.transitionBacking)
      .flatMap(t => t.clips.filter(c => !c.link).map(c => c.id)));
    const muted = new Set(filmRef.current?.tracks.flatMap(t => t.clips.filter(c => c.volume === 0).map(c => c.id)));
    return blocksRef.current.flatMap(b => {
      if (!b.clipId || !upper.has(b.clipId) || !muted.has(b.clipId) || b.kind !== 'video') return [];
      const r = ranges.find(r => b.startMs >= r.startMs && b.startMs < r.endMs && b.endMs > r.endMs);
      return r ? [{ id: b.clipId, name: b.src?.split('/').pop() || b.clipId, tail: b.endMs - r.endMs }] : [];
    });
  };
  const cutRisk = (range: Passage) => {
    if (range.overlap) return 'Other speech overlaps these words. Select the whole passage or ask for a change in chat.';
    if (range.endMs - range.startMs < 45) return 'Select a longer phrase to make a cut.';
    if (range.startMs <= 1 && range.endMs >= totalMs - 1) return 'This would remove the entire timeline. Select fewer words.';
    if (tracksRef.current.some(row => row.locked && row.blocks.some(c => c.endMs > range.startMs)))
      return 'A locked track would lose sync. Unlock it before cutting.';
    if (filmRef.current?.tracks.some(t => t.captions && !captionTrackNow(projectId, t.captions.src)))
      return 'Wait for all caption files to load before cutting.';
    if (range.count===0 && tracksRef.current.some(t=>t.captions && t.blocks.some(b=>b.clipId &&
        b.startMs<range.endMs && b.endMs>range.startMs &&
        !safeCaptionPause(captionText(b.clipId) ?? '', b.startMs,b.endMs,range.startMs,range.endMs))))
      return 'This pause overlaps caption text. Adjust the caption first.';
    return null;
  };
  const shellLibrary = useSteady({
    findLine: originals.length ? findLine : undefined,
    add: (file: WorkspaceResource, saved: boolean) => { if (saved) void placeSaved(file, { atPlayhead: true }); else void addMedia(file, { atPlayhead: true }); },
    pickedPath: pickedMedia?.path ?? null, pickedSaved, pickedFrom: pickedFrom?.project ?? null,
    pick: (file: WorkspaceResource | null, how?: { saved?: boolean; quiet?: boolean; from?: { project: string; sources: MediaSources } }) => {
      /* with the canvas over the viewer: in hand only, nothing paused or opened */
      if (how?.quiet) { setPickedMedia(file); setPickedSaved(false); setPickedFrom(null); return; }
      pickMedia(file);
      if (how?.saved) setPickedSaved(Boolean(file));
      if (how?.from && file) setPickedFrom(how.from);
    },
    usedSrcs, onDropClipsForAssets: dropClipsForAssets, litPath: chatPoint?.file ?? null,
    actions: libraryActions, tried: libraryTrial?.id ?? null, templateStatus,
    preview: libraryPreview, captions: libraryCaptions, recorder,
  });
  /* the top bar is the shell's (shell/top-bar); what the edit has on it is given here, and drawn there in the shell's
     own React root: the edit's own buttons (its export and the exports' tray: the
     canvas has its own bars), the picked keyframes' menu, which is kept in the bar, what the edit knows of the film
     for the project's card. Each the same one until what it shows
     changes: the buttons call the edit's functions as the latest render made them */
  const barDoes = useSteady({
    askExport: promptcutExport,
  });
  /* the film's export wherever a workbench of the film is shown (the edit, Screening…); not over the canvas, which
     makes material and has bars of its own */
  const exportAway = keptOver;
  const topBarTools = React.useMemo(() => (<>
    {exportAway ? null : (<>
    {hasDirections && <Tooltip label={directionName ? 'B-roll styles · ' + directionName : 'B-roll styles'} side="bottom">
      <button type="button" aria-label="B-roll styles" aria-haspopup="dialog" onClick={openDirections}
        className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[12px] font-medium text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text)]">
        <Palette size={15} aria-hidden/><span className="hidden lg:inline">B-roll</span>
      </button>
    </Tooltip>}
    <Tooltip label={t('plugin.cut.projectMenu.export')} side="bottom" action="export">
      {/* the edit's one way out, said in words: the top bar's main button */}
      <button type="button" aria-label={t('plugin.cut.projectMenu.export')} aria-haspopup="dialog" aria-expanded={exportOpen}
        className="ml-1 inline-flex h-7 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 text-[13px] font-semibold text-[var(--on-accent)] transition hover:bg-[var(--primary-hover)]"
        onClick={() => barDoes.askExport()}>
        <Upload size={14} strokeWidth={2.2} aria-hidden />{t('plugin.cut.projectMenu.export')}
      </button>
    </Tooltip>
    </>)}
    <ExportTray key={projectId} ref={exportTrayRef} onCompare={checkProof} projectId={projectId} savedRevision={savedRevision} onError={showError} />
  </>), [barDoes, checkProof, exportAway, exportOpen, savedRevision, projectId, showError, t, hasDirections, openDirections, directionName]); // eslint-disable-line react-hooks/exhaustive-deps
  /* Stable callbacks & props for React.memo(Timeline) so playback ticks don't re-render the 6,100-line timeline. */
  const onTimelineRelink = React.useCallback((block: TimelineBlock, path: string | null) => { void relinkBlock(block, path); }, [relinkBlock]);
  const onTimelineSeek = React.useCallback((ms: number) => { seek(ms); }, [seek]);
  const onTimelineCompound = React.useCallback((blocks: readonly TimelineBlock[]) => { void makeCompound(blocks).then((err) => { if (err) toast.showError(err); }); }, [makeCompound, toast]);
  const onTimelineUncompound = React.useCallback((block: TimelineBlock) => { void breakCompound(block).then((err) => { if (err) toast.showError(err); }); }, [breakCompound, toast]);
  const outerId = loaded?.outer?.id;
  const outerName = loaded?.outer?.name;
  const outerFolder = loaded?.outer?.folder;
  const timelineCrumb = React.useMemo(
    () => (outerId && outerName != null && outerFolder != null ? { outer: outerName, name: outerFolder, onBack: () => onProject(outerId) } : null),
    [outerId, outerName, outerFolder, onProject],
  );
  const frozenTimeRef = React.useRef(timeMs);
  if (!playing) frozenTimeRef.current = timeMs;
  const timelineTimeMs = playing ? frozenTimeRef.current : timeMs;
  /* the timeline toolbar's status, the same element until what it shows changes (an inline one broke the timeline's
     memo, so the whole timeline rendered again on every time tick, playing or scrubbing). runStatus is new each render
     while a run is shown, as before; with none (most of the time) this stays put. */
  const timelineStatusDrawing = Boolean(liveEdit) || liveRun;
  const timelineStatusRanged = Boolean(markedRange);
  const timelineStatus = React.useMemo(
    () => <FirstHints projectId={projectId} drawing={timelineStatusDrawing} ranged={timelineStatusRanged}>{runStatus}</FirstHints>,
    [projectId, timelineStatusDrawing, timelineStatusRanged, runStatus],
  );

  const stageW = stage.w, stageH = stage.h, filmClips = filmSummary.clips;
  /* what the edit knows of the film, said on the project's card: its length, its picture's size, its rate, its clips */
  const topBarAbout = React.useMemo(() => ({
    shape: { w: stageW, h: stageH },
    facts: [formatDuration(totalMs), `${stageW} × ${stageH}`, `${Math.round(projectFps * 100) / 100} fps`, filmClips === 1 ? t('plugin.cut.switcher.oneClip') : t('plugin.cut.switcher.clips').replace('{n}', String(filmClips))],
  }), [totalMs, stageW, stageH, projectFps, filmClips, t]);
  /* whether every edit is written: the bar says Saved, Saving while one is on its way, and that the last one was not */
  const savedState = film.error ? 'failed' as const : film.saving || savingCues ? 'saving' as const : 'saved' as const;
  const shellTopBar = React.useMemo(() => ({ tools: topBarTools, menu: null, about: topBarAbout, saved: savedState }), [topBarTools, topBarAbout, savedState]);
  usePublishWiring('cut', React.useMemo(() => ({
    reloadPicture: (optional = false) => {
      // Switching to a lighter copy can rebuild the entire viewer. Keep a playable
      // page until pause. Required conversions and reconnected files must load now.
      if (optional && (player.current.playing || playPending.current)) deferredProxy.current = true;
      else {
        deferredProxy.current = false;
        preview.current?.reload?.();
      }
    },
    srcsInUse: () => blocksRef.current.flatMap((b) => (b.src ? [b.src] : [])),
    pause: () => pauseRef.current(),
    blocks: blockSizer,
    library: shellLibrary,
    topBar: shellTopBar,
  }), [blockSizer, shellLibrary, shellTopBar]));

  /* The page is the shell's (shell/ProjectFrame), and so is its top bar (shell/top-bar). In the edit's own element are
     only the edit's panes; the edit's own dialogs, which lie over the page, are put into the shell's places from here. */
  /* the shell draws the loading screen, and why the project could not be read */
  if (failure || !loaded) return null;

  const viewerReady = Boolean(info);
  return (
    <>
          {transcriptOpen && <DialogueEditor projectId={projectId} rev={film.rev} totalMs={totalMs} nowMs={timeMs}
            playing={playing || preparingPlayback} busy={film.saving || savingCues || !!autoRun} risk={cutRisk}
            close={() => setTranscriptOpen(false)} seek={seek} stop={pause}
            cutaways={cutawaysAt}
            listenAll={ranges => {
              stopPlayback();
              const { from, to, skips } = previewWindow(ranges,totalMs);
              audition.current = skips;
              stopAtRef.current = to;
              startPlayback(from / 1000);
            }}
            listen={(range, skip) => {
              stopPlayback();
              const from = skip ? Math.max(0, range.startMs - 2000) : range.startMs;
              const to = skip ? Math.min(totalMs, range.endMs + 2000) : range.endMs;
              audition.current = skip && from < range.startMs ? [range] : [];
              stopAtRef.current = to;
              startPlayback((skip && from === range.startMs ? range.endMs : from) / 1000);
            }}
            ask={studioChat.ask ? (range) => {
              const ref = rangeRef(projectId, range, blocksRef.current);
              studioChat.ask?.({ text: 'About ' + JSON.stringify(range.text) + ' ', refs: [filmReference(ref, stageRef.current)], send: false });
            } : undefined}
            adjust={async (plan, ids, signal) => {
              const shown = filmRef.current;
              const changed = new Error('The timeline or recordings changed. Measure the voices again.');
              if (!shown || await savedRevision(true) !== plan.rev) throw changed;
              const latest = await readLines<Levels>(projectId, { levels: true }, signal, () => {});
              if (latest.identity !== plan.identity || latest.rev !== plan.rev ||
                  (await filmApi.film(projectId)).rev !== plan.rev || shown !== filmRef.current || coveredRef.current) throw changed;
              signal.throwIfAborted();
              const wanted = new Set(ids);
              const clips = new Map(shown.tracks.flatMap(t => t.clips.map(clip => [clip.id, clip] as const)));
              const ops = latest.rows.filter(r => wanted.has(r.id)).map(({ id, fixed, change }) => {
                const clip = clips.get(id);
                if (!clip || fixed || !change) throw changed;
                return { op: 'fields' as const, clip: id, fields: { volume: change.to === 1 ? null : change.to,
                  attrs: { ...clip.attrs, 'data-sound-mix': change.mixGain } } };
              });
              if (!ops.length || ops.length !== ids.length) throw changed;
              const failed = await edit(ops, 'plugin.cut.history.stepVolume');
              if (failed) throw new Error(failed);
              toast.show('Balanced ' + ops.length + (ops.length === 1 ? ' clip.' : ' clips.'));
            }}
            remove={async (ranges, rev, drop) => {
              const shown = filmRef.current;
              const before = await savedRevision(true);
              const latest = await filmApi.film(projectId);
              if (rev !== before || rev !== latest.rev || shown !== filmRef.current || coveredRef.current)
                throw new Error('The timeline changed. Refresh the transcript before cutting.');
              for (const range of ranges) {
                const problem = cutRisk(range);
                if (problem) throw new Error(problem);
              }
              const dc = batchDialogueCaptions(editModel(), ranges, captionText);
              if (dc.problem) throw new Error(dc.problem);
              const safe = new Set(cutawaysAt(ranges).map(c => c.id));
              if (drop.some(id => !safe.has(id))) throw new Error('The cutaways changed. Review the edit again.');
              const plan = finishDialogueCaptions(planCutRanges(dc.model, ranges, { continuousMusic: true, drop }), dc.plain);
              if (!plan.ops.length || plan.shortMs) throw new Error('Couldn’t close this gap. Check the tracks and try again.');
              const failed = await edit(plan.ops, 'plugin.cut.captionTrack.stepCut');
              if (failed) throw new Error(failed);
              setMarkedRange(null);
              seek(Math.max(0, ranges[0]!.startMs - 800));
              toast.show('Cut ' + (ranges.reduce((sum, r) => sum + r.endMs - r.startMs, 0) / 1000).toFixed(1) + 's from the timeline.');
            }}/>}
          {takeFiles && <TakeFinder projectId={projectId} sources={mediaSources} files={takeFiles}
            photos={listing?.files.filter(f => f.kind === 'image' && /\.(?:png|jpe?g|webp|avif|bmp)$/i.test(f.path)
              && !f.path.startsWith('assets/inspiration/') && !fromLibrary(f.path))} stage={stage}
            afterCue={afterCaption(editModel(), timeMs)}
            inClip={editModel().some(t => t.role === 'video' && t.clips.some(c => c.startMs < timeMs && c.endMs > timeMs))}
            close={() => setTakeFiles(null)} insert={async (lines, append) => {
              const shown = filmRef.current;
              if (lines.some(l => l.cutaway?.identity)) {
                await checkPickedShots(projectId, lines);
                if (shown !== filmRef.current || coveredRef.current)
                  throw new Error('The timeline changed. Check the insertion point before adding your cut.');
              }
              const items = lines.map(line => {
                const file = listing?.files.find(f => f.path === line.file);
                const source = takeFiles.find(f => f.path === line.file);
                if (!file || !source || file.mtimeMs !== source.mtimeMs || file.size !== source.size)
                  throw new Error('A recording changed. Open Find a line again.');
                return { file, range: { inMs: line.start, outMs: line.end }, picture:line.cutaway?.voice ? { ...line.cutaway,
                  still:listing?.files.some(f => f.path === line.cutaway?.file && f.kind === 'image') } : undefined };
              });
              const insertingPicture = items.some(i => i.picture || i.file.kind === 'video');
              if (insertingPicture && filmRef.current?.tracks.some(t => t.captions && !captionTrackNow(projectId, t.captions.src)))
                throw new Error('Wait for the caption tracks to load before inserting.');
              const frame = stageRef.current;
              const plan = placeExcerpts(editModel(), items, append ? 'end' : timeRef.current, switchesOf(readTimelinePrefs()), frame);
              if ('error' in plan) throw new Error(plan.error === 'locked' ? t('plugin.cut.timeline.trackLocked') : t('plugin.cut.timeline.dropNotClip'));
              if (insertingPicture && editModel().some(t => t.captions && t.clips.some(c => c.startMs < plan.startMs && plan.startMs < c.endMs)))
                throw new Error('A caption runs through this point. Move the playhead past it before inserting.');
              const placed = withFileSounds(plan.ops, new Map(items.map(({ file }) => [file.path, file])));
              // Insert after the main-track operations so existing track indices
              // stay valid. Do not detach any audio streams from a silent overlay.
              const lane = typeof plan.track === 'number' ? plan.track : plan.track.insert;
              let firstCover = true;
              for (const { line, at } of sequenceAt(lines, plan.startMs)) {
                const cover = line.cutaway;
                if (!cover || cover.voice) continue;
                placed.ops.push({ op: 'insert', track: firstCover ? { insert: lane } : lane, at: (at + cover.offset) / 1000,
                  clip: { src: cover.file, time: [cover.start / 1000, cover.end / 1000],
                    ...(listing?.files.some(f => f.path === cover.file && f.kind === 'image') ? {} : {volume:0}),
                    ...cutawayLayout(frame, cover.shape ?? frame, cover) } as never });
                firstCover = false;
              }
              const failed = await edit(placed.ops, 'plugin.cut.history.stepDrop');
              if (failed) throw new Error(failed);
              if (placed.said) toast.show(placed.said);
              pause();
              const end = plan.startMs + plan.durMs;
              if (end <= player.current.duration * 1000 + 1) seek(end);
              else seekWhenLonger.current = end;
              return true;
            }} />}
          {/* the panes, each drawn into its block's place, which the shell lays out among the page's panels
              (shell/arrangement) with the seams between them */}
          <>
            <>
              {layersShown ? (
                <InBlock id="layers">
                  <div ref={layersPaneRef} className={`${PANE} flex-1 bg-[var(--bg-panel)]`} data-workspace-layers>
                    <LayersPanel
                      ask={askStage}
                      timeMs={timeMs}
                      playing={playing}
                      filmKey={layersKey}
                      clipOf={layerClipOf}
                      selected={layersSelected}
                      selectedClipLocs={selectedLocs}
                      captions={layerCaptions}
                      onSelectRows={selectLayerRows}
                      onPoint={setPointedLayer}
                      onToggle={toggleLayerRow}
                      onDelete={deleteLayerRow}
                      onMenu={openLayerMenu}
                      onRestack={restackLayers}
                      onNotify={toast.show}
                      width={layersShownWidth}
                      onClose={() => { setPointedLayer(null); setLayersPaneOpen(false); }}
                    />
                  </div>
                </InBlock>
              ) : null}

              <InBlock id="viewer" kept>
              <div className={`${PANE} min-w-0 flex-1 bg-[var(--bg-viewer)]`} data-viewer-pane="" inert={coverOpen}>
                {!studioHost || (own.places.layers && !APP) ? (
                <div className={PANE_BAR}>
                  {/* in a browser, the library opened or closed (the layers are in the layout's menu); in the app, whose
                      chat has the library's button, the layers and the inspector shown or hidden where the arrangement has them */}
                  {!studioHost ? (
                  <Tooltip label={t('plugin.cut.assetDrawer.library')} side="bottom">
                    <button type="button" data-viewer-library="" aria-pressed={libraryPane.open} onClick={() => openLibrary(!libraryPane.open)}
                      aria-label={t('plugin.cut.assetDrawer.library')}
                      className={`${PANE_TOGGLE} ${libraryPane.open ? PANE_BTN_ON : ''}`}>
                      <LibraryBig size={PANE_TOGGLE_ICON} />
                    </button>
                  </Tooltip>
                  ) : own.places.layers && !APP ? (
                  <Tooltip label={t(layersShown ? 'plugin.cut.layers.hidePane' : 'plugin.cut.layers.showPane')} side="bottom">
                    <button type="button"
                      onClick={() => {
                        if (layersShown) { setPointedLayer(null); setLayersPaneOpen(false); return; }
                        setLayersPaneOpen(true);
                        /* asked for in a window too narrow for it: the inspector makes room */
                        if (!layersFit) setInspectorOpen(false);
                      }}
                      aria-label={t(layersShown ? 'plugin.cut.layers.hidePane' : 'plugin.cut.layers.showPane')}
                      className={`${PANE_TOGGLE} ${layersShown ? PANE_BTN_ON : ''}`}>
                      <Layers size={PANE_TOGGLE_ICON} />
                    </button>
                  </Tooltip>
                  ) : null}
                  <span className="min-w-0 flex-1" />
                </div>
                ) : null}
                <input ref={relinkInputRef} type="file" accept="video/*,image/*,audio/*" className="hidden"
                  onChange={(e) => {
                    const picked = e.target.files?.[0];
                    e.target.value = '';
                    const block = relinkTarget.current;
                    if (!picked || !block) return;
                    void onImport([picked], 'assets', () => {}).then(([landed]) => relinkBlock(block, landed ?? `assets/${picked.name}`), (err: Error) => toast.show(err.message));
                  }} />
                {pickedMedia ? (
                  <div className={`absolute inset-x-0 bottom-0 z-20 ${!studioHost || (own.places.layers && !APP) ? 'top-8' : 'top-0'}`}>
                    {/* a bundle of Saved plays its page as its clip had it; any other bundle shows its picture */}
                    <SourcePreview file={pickedSaved && pickedMedia.bundle && !pickedMedia.bundle.page && !pickedMedia.bundle.file ? { ...pickedMedia, kind: 'image' } : pickedMedia} saved={pickedSaved} sources={pickedFrom?.sources ?? (pickedSaved ? savedSources : mediaSources)} onClose={() => pickMedia(null)} onPlace={placeFromSource} />
                    {/* where the file's properties would take the library's place, they are asked for here: the
                        film's own bar (and its settings button) is under this preview. The library's way back
                        leaves the file in hand and the list where it was */}
                    {inspectorShort && own.places.inspector ? (
                      <button type="button" data-source-properties="" aria-pressed={inspectorShown}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          if (inspectorShown) { setInspectorAsked(false); return; }
                          setInspectorAsked(true);
                          setInspectorOpen(true);
                        }}
                        className={`absolute right-2 top-2 z-30 flex h-7 items-center gap-1.5 rounded-[var(--r-md)] px-2.5 text-[12px] font-medium outline-none ring-1 ring-inset ring-[var(--border-strong)] backdrop-blur transition focus-visible:shadow-[var(--focus-ring),0_0_0_1px_var(--accent)] ${inspectorShown ? 'bg-[var(--accent-soft)] text-[var(--accent)]' : 'bg-[color-mix(in_srgb,var(--bg-overlay)_88%,transparent)] text-[var(--text)] hover:bg-[var(--bg-overlay)]'}`}>
                        <Info size={13} aria-hidden />{t('plugin.cut.assets.props')}
                      </button>
                    ) : null}
                  </div>
                ) : null}
                {dropped?.length || undone.length ? (
                  <div role="status" className="@container mx-3 mt-1.5 shrink-0 rounded-lg border border-[var(--border)] bg-[var(--bg-raised)] px-3 py-1 text-[12.5px] text-[var(--text)]">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      {/* edits inside pages left out and clip edits changed back are one thing to the person: their edits, undone */}
                      <span className="min-w-0 basis-full truncate @xs:basis-0 @xs:flex-1" title={t('plugin.cut.project.editsUndone').replace('{n}', String(undoneCount))}>
                        <span className="hidden @xl:inline">{t('plugin.cut.project.editsUndone').replace('{n}', String(undoneCount))}</span>
                        <span className="@xl:hidden">{t('plugin.cut.project.editsUndoneShort').replace('{n}', String(undoneCount))}</span>
                      </span>
                      <button type="button" onClick={() => void restoreDropped()} className="shrink-0 rounded-md bg-[var(--primary)] px-2.5 py-1 text-[var(--on-primary)] transition hover:bg-[var(--primary-hover)]">{t('plugin.cut.project.editsRestore')}</button>
                      <button type="button" onClick={() => { setDropped(null); for (const e of undone) settledEdits.current.add(e); setUndone([]); }} className="shrink-0 rounded-md px-2 py-1 text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text)]">{t('plugin.cut.project.editsLeaveOut')}</button>
                    </div>
                  </div>
                ) : null}
                {/* select-none: a press here is the stage's (a click, a box drawn from the dark around the picture); the
                    browser's own text selection went with it over the film's video and frames and tinted them blue */}
                <div className="relative flex min-h-0 flex-1 select-none items-center justify-center px-3 py-2.5" style={{ containerType: 'size' }} {...pictureDropProps}
                  data-viewer-picture="" data-viewer-focus={viewerFocus ? '1' : '0'}>
                  <div ref={setLibraryPreviewPicture} className="contents" />
                  {pictureDrop ? (
                    <div className="pointer-events-none absolute inset-2 z-30 flex items-center justify-center rounded-lg bg-[color-mix(in_srgb,var(--accent)_10%,transparent)] ring-2 ring-inset ring-[var(--accent)]">
                      <span className="rounded-md bg-[var(--bg-raised)] px-2.5 py-1 text-[12.5px] text-[var(--text)] shadow-sm">{t('plugin.cut.project.dropOnPicture')}</span>
                    </div>
                  ) : null}
                  {showFilmProblem && filmMissing === 'gone' ? (
                    <div data-film-missing="" className="pointer-events-none absolute inset-x-0 top-3 z-20 flex justify-center px-4">
                      <p role="status" className="max-w-[min(30rem,90%)] rounded-lg bg-black/70 px-3.5 py-2 text-center text-[12.5px] leading-snug text-white/90">{t('plugin.cut.project.filmMissing')}</p>
                    </div>
                  ) : null}
                  {value ? (
                    <div ref={stageFullRef} className={`relative flex h-full w-full items-center justify-center ${fullscreen ? 'bg-black' : ''}`}
                      data-cover-live={coverLive ? '' : undefined}
                      data-review-screen={reviewing || undefined}
                      style={reviewing ? { containerType:'size', position:'fixed',inset:0,margin:0,padding:'62px 16px 76px',border:0,
                        width:'100vw',height:'100vh',maxHeight:'none',maxWidth:'none',background:'#0c0d10',color:'#fff' } : coverLive ? {
                        containerType: 'size', position: 'fixed', inset: 'auto', left: coverLive.left, top: coverLive.top, width: coverLive.width, height: coverLive.height,
                        margin: 0, padding: 0, border: 0, overflow: 'hidden', background: '#000', color: 'inherit', clipPath: coverLive.clip,
                      } : { containerType: 'size' }} onClick={fullscreen && !compare ? toggle : undefined}>
                      {coverLive ? <style>{'[data-cover-live] [data-capture-hide]{visibility:hidden!important}'}</style> : null}
                      <ViewerZoom store={viewerZoom} frame={frameBox} off={fullscreen || coverLiveOn}
                        className={`relative bg-black ${frameBox.inner.left < -0.5 || frameBox.inner.top < -0.5 ? 'overflow-hidden' : 'overflow-visible'}`}
                        notices={<>
                          {/* a clip under the playhead whose file is gone plays as nothing (src/timeline.mjs, film-missing):
                              said here, over the picture, with what to do; in sight at any zoom */}
                          {showingStats && played && !coverLiveOn ? (
                            <div data-playback-stats="" className="pointer-events-none absolute right-2 top-2 z-10 rounded-[4px] bg-black/75 px-2 py-1 font-mono text-[11px] tabular-nums text-white">
                              {t('plugin.cut.viewer.stats').replace('{fps}', String(Math.round((played.drawn * 1000) / Math.max(1, played.ms)))).replace('{late}', String(Math.round((played.late * 1000) / Math.max(1, played.ms))))}
                              {' · '}{t(played.rendered ? 'plugin.cut.viewer.statsRendered' : 'plugin.cut.viewer.statsLive')}
                            </div>
                          ) : null}
                          {waitingForMedia && preparingPlayback && !preparingHere && !colorBusy && !coverLiveOn ? (
                            <div data-wait-media="" role="status" className="pointer-events-none absolute bottom-2 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-black/75 px-2.5 py-1 text-[11.5px] text-white">
                              <Loader2 size={12} className="motion-safe:animate-spin" aria-hidden />{t('plugin.cut.project.previewPreparingWait')}
                            </div>
                          ) : null}
                          {colorBusy && !coverLiveOn ? (
                            <div data-color-busy="" role="status" className="pointer-events-none absolute bottom-2 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-black/75 px-2.5 py-1 text-[11.5px] text-white">
                              <Loader2 size={12} className="animate-spin" aria-hidden />{t('plugin.cut.viewer.applyingColor')}
                            </div>
                          ) : null}
                          {missingHere && !fullscreen && !agentWorking && !coverLiveOn ? (
                            <div data-preview-missing="" className="absolute left-2 top-2 z-10 flex max-w-[80%] items-center gap-2 rounded-[4px] bg-black/75 px-2 py-1 text-[11px] text-white">
                              <span className="min-w-0 truncate">{t('plugin.cut.project.previewMissing').replace('{file}', missingHere)}</span>
                              <button type="button" onClick={() => void findMissing()} className="shrink-0 underline underline-offset-2 hover:text-white/80">{t('plugin.cut.media.findMissing')}</button>
                            </div>
                          ) : null}
                          {preparingHere && (!waitingId || coveredClip === waitingId) && !coverLiveOn ? (
                            <div data-preview-preparing="" className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center overflow-hidden bg-black/60 p-4">
                              {preparingHere.poster && (
                                <img alt="" className="absolute inset-0 h-full w-full scale-110 object-cover opacity-50 blur-md" src={preparingHere.poster} />
                              )}
                              <div role="status" className="relative flex max-w-[min(23rem,94%)] flex-col items-center gap-2 rounded-xl bg-black/75 px-5 py-4 text-center text-white">
                                {preparingHere.state === 'failed' ? (
                                  <>
                                    <span className="break-words text-[13px]">{t('plugin.cut.project.previewPrepareFailed').replace('{reason}', preparingHere.reason ?? '')}</span>
                                    <span className="max-w-full truncate text-[11px] text-white/75">{preparingHere.path.split('/').pop()}</span>
                                  </>
                                ) : (
                                  <>
                                    <span className="flex items-center gap-2 text-[13px] font-medium tabular-nums">
                                      {!preparingHere.progress && <Loader2 size={14} className="motion-safe:animate-spin" aria-hidden />}
                                      {preparingHere.progress
                                        ? t('plugin.cut.project.previewPreparing').replace('{p}', String(preparingHere.progress))
                                        : t('plugin.cut.project.previewPreparingWait')}
                                    </span>
                                    {preparingHere.progress > 0 && (
                                      <span className="h-1 w-full overflow-hidden rounded-full bg-white/20">
                                        <span className="block h-full rounded-full bg-white motion-safe:transition-[width]" style={{ width: preparingHere.progress + '%' }} />
                                      </span>
                                    )}
                                    <span className="text-[12px] leading-snug text-white/80">
                                      {t('plugin.cut.project.previewPreparingWhy').replace('{file}', preparingHere.path.split('/').pop() ?? preparingHere.path)}
                                    </span>
                                  </>
                                )}
                              </div>
                            </div>
                          ) : null}
                        </>}>
                        <div className="absolute" style={{
                          left: `${(frameBox.inner.left / frameBox.w) * 100}%`,
                          top: `${(frameBox.inner.top / frameBox.h) * 100}%`,
                          width: `${(frameBox.inner.w / frameBox.w) * 100}%`,
                          height: `${(frameBox.inner.h / frameBox.h) * 100}%`,
                        }}>
                          <Preview ref={preview} folder={folder} stage={shownStage} time={() => player.current.time()} fps={exactRate(projectFps)}
                            onInfo={onInfo} onKey={previewKey} onError={setPreviewError} onPlayed={onPlayed} onUndecoded={onUndecoded} waiting={agentWorking}
                            filmUnavailable={filmProblem !== null} managed revision={previewRevision} onRevisionNeeded={film.refresh}
                            onSpans={onSpans}
                            onShown={() => setPageShown((n) => n + 1)}>
                            {/* grading, the picture is looked at, not arranged: no picking or moving layers on it */}
                            {!fullscreen ? (
                              <FilmStageSelect
                                previewRef={preview}
                                stage={shownStage}
                                doc={value as unknown as FilmDoc}
                                spans={spans}
                                timeMs={timeMs}
                                poseOf={poseOf}
                                poseKey={stagePoseKey}
                                playing={playing}
                                onPause={pause}
                                onSelectElement={selectStageElement}
                                onEditClip={editClipsFromStage}
                                linkedLocs={selectedLocs}
                                onSelectClips={selectStageClips}
                                selectRequest={stageSelectRequest}
                                clipPreviewRef={clipPreviewRef}
                                lookPreviewRef={lookPreviewRef}
                                controlRef={stageControl}
                                onTransformLayer={transformStageLayer}
                                onTransformLayers={transformStageLayers}
                                onEditTextInline={editStageTextInline}
                                onGeometry={geometryStore.set}
                                menuFor={stageMenuWithRefer}
                                recoveryMenu={recoveryMenu}
                                {...(refChat.refer ? { onRegion: referRegion, regionHint: t('plugin.cut.host.regionHint') } : {})}
                                flashBox={flashBox}
                                chat={chatOnPicture}
                                {...(hostHover ? { onHoverLayer: hoverLayer } : {})}
                                onStartMask={openMaskSection}
                                pointLayer={pointedLayer}
                                onDropPicture={putLayerPicture}
                                arrowsMove={viewerFocus}
                              />
                            ) : null}
                            {!fullscreen ? <CaptionStage previewRef={preview} projectId={projectId} stage={shownStage} timeMs={timeMs} onPick={showCaptionLook} onPause={pause} /> : null}
                            {ungraded ? (
                              <button type="button" onClick={() => setUngraded(false)}
                                className="absolute left-2 top-2 z-20 rounded-full bg-black/70 px-2.5 py-1 text-[11px] font-medium text-white backdrop-blur-sm transition hover:bg-black/80">
                                {t('plugin.cut.project.ungraded')}<span className="ml-1.5 text-white/55">{keyHint('compare-grades')}</span>
                              </button>
                            ) : null}
                          </Preview>
                          {/* a paused frame marked for the chat: over the picture, nothing written */}
                          {!fullscreen && !coverLiveOn ? <FrameMarkLayer viewer={stageFullRef} projectId={projectId} stage={shownStage} timeMs={timeMs} playing={playing || preparingPlayback} ready={viewerReady && !empty && !filmProblem} /> : null}
                          {/* a thing of the library tried from the assets drawer: over the picture, nothing written */}
                          {libraryTrial && !fullscreen ? <LibraryTrial key={libraryTrialRound} item={libraryTrial} frame={libraryFrame}
                            target={libraryPreviewBar} onLetGo={letGoTrial} onAdd={libraryTrial.kind === 'group' ? undefined : () => addTried(libraryTrial)} onTemplateState={onTemplateState}
                            onDownloadFailed={onLibraryDownloadFailed} /> : null}
                        </div>
                        {originalPreview && !fullscreen && !libraryTrial && !coverLiveOn && !filmProblem ? (
                          <CopyFootage key={projectId} {...originalPreview} />
                        ) : null}
                        {!viewerReady && !empty && !previewError && !filmProblem ? (
                          <div className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-black">
                            <span role="status" className="text-sweep relative text-[13px] text-white/60">{t('plugin.cut.project.previewStageMount')}</span>
                          </div>
                        ) : null}
                        {fullscreen ? <div className="absolute inset-0 z-[5]" aria-hidden /> : null}
                      </ViewerZoom>
                      {review && compare && beforeFilm && <div className="absolute inset-x-4 top-[62px] bottom-[76px] z-20 bg-black pointer-events-none">
                        <Preview ref={previousView} folder={folder} stage={beforeFilm.stage ?? shownStage} time={()=>player.current.time()}
                          fps={exactRate(projectFps)} onInfo={()=>{}} onError={e=>{if(e){setCompare(false);toast.show('Previous layout unavailable.');}}} />
                      </div>}
                      {review && <div data-review-bar="" className="absolute inset-x-0 top-0 z-30 flex items-center gap-2 bg-[#0c0d10] px-4 py-3 text-[13px] text-white [&_button]:rounded-lg [&_button]:bg-white/10 [&_button]:px-3 [&_button]:py-2 [&_button:hover]:bg-white/20 [&_button:disabled]:opacity-35"
                        onClick={e=>e.stopPropagation()}>
                        <button data-review-close="" onClick={closeReview}>Done</button>
                        <button aria-label="Previous change" disabled={reviewIndex<=0} onClick={()=>stepReview(-1)}>←</button>
                        <span className="tabular-nums">{reviewIndex+1} / {review.ids.length}</span>
                        <button aria-label="Next change" disabled={reviewIndex+1>=review.ids.length} onClick={()=>stepReview(1)}>→</button>
                        <span className="min-w-0 flex-1 truncate px-2 font-medium">{reviewTitle}</span>
                        {sameLayout && prior?.resources && <span className="truncate text-white/75" title="This change is inside a file. Only the current version of that file is available.">Content changed · no earlier preview</span>}
                        {compare && <span className="text-white/75">Previous layout · current media</span>}
                        {canCompare && <button aria-pressed={compare} title="Compare the previous timeline at this time using current media" onClick={()=>{pause();setCompare(!compare);}}>{compare?'Current edit':'Previous layout'}</button>}
                        <button onClick={()=>playChange(review.id)}>Replay</button>
                        {restoreOps.length>0 && <button onClick={restoreClip}>{confirmRestore?'Confirm':restoreOps[0]?.op==='remove'?'Remove clip':'Restore settings'}</button>}
                        {confirmRestore && <button onClick={()=>setConfirmRestore(false)}>Cancel</button>}
                        <button onClick={()=>{closeReview();hostCommands.current({type:'select-clip',id:review.id},true);}}>Edit clip</button>
                      </div>}
                      {fullscreen && !compare ? (
                        <FilmFullscreenBar
                          hostRef={stageFullRef}
                          timeMs={timeMs}
                          totalMs={totalMs}
                          playing={playing || preparingPlayback}
                          volume={volume}
                          muted={muted}
                          rate={rate}
                          onToggle={toggle}
                          onScrubPreview={fullscreenScrubPreview}
                          onScrubCommit={fullscreenScrubCommit}
                          onVolume={(v) => { player.current.setVolume(v); setVolumeState(player.current.volume); setMutedState(player.current.muted); }}
                          onToggleMute={() => { player.current.setMuted(!player.current.muted); setMutedState(player.current.muted); }}
                          onRate={setSpeed}
                          onExit={toggleFullscreen}
                        />
                      ) : null}
                    </div>
                  ) : (
                    filmProblem || layoutFilm ? null : <p className="max-w-[280px] text-center text-[12.5px] text-[var(--text-faint)]">{t('plugin.cut.project.filmEmptyHint')}</p>
                  )}
                </div>
                {showFilmProblem && filmMissing !== 'gone' && unreadableFilm ? (
                  <div data-film-broken="" className="mx-2 mb-1 flex items-start gap-2 rounded-md border border-[var(--warn)] px-2.5 py-1.5 text-[12px] leading-snug text-[var(--text)]">
                    <TriangleAlert size={14} className="mt-px shrink-0 text-[var(--warn)]" aria-hidden />
                    <div className="min-w-0">
                      <p role="status" className="font-medium">{t(film.film ? 'plugin.cut.project.previewPrevious' : 'plugin.cut.project.filmBroken')}</p>
                      {unreadableFilm.problems.length ? (
                        <details className="mt-0.5 text-[var(--text-muted)]">
                          <summary className="cursor-pointer">{t('plugin.cut.project.previewDetails')}</summary>
                          <p className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-words">{unreadableFilm.problems.join('\n')}</p>
                        </details>
                      ) : null}
                    </div>
                  </div>
                ) : null}
                <div ref={setLibraryPreviewBar} data-library-preview-bar="" className="peer empty:hidden" />
                {pendingFootage.length > 0 && !pickedMedia && !filmProblem && <FootageStatus />}
                <div data-project-player="" hidden={Boolean(pickedMedia || pendingFootage.length)} className="peer-[:not(:empty)]:hidden">
                  <ViewerBar
                    timeMs={timeMs}
                    clock={clock}
                    totalMs={totalMs}
                    playing={playing || preparingPlayback}
                    meters={showMeters && !metersInTimeline ? <AudioMeters levels={tools.levels} playing={playing}
                      onMenu={openMeterMenu} menuTrigger={meterTrigger} menuOpen={Boolean(meterMenu)} /> : null}
                    onTimecodeContextMenu={openMeterMenu}
                    onPlayPause={toggle}
                    onEditPoint={(dir) => {
                      if (!(totalMs > 0)) return;
                      const to = nextCut(cutPoints(tracksRef.current), player.current.time() * 1000, dir);
                      if (to != null) { pause(); seek(Math.max(0, Math.min(totalMs, to))); }
                    }}
                    playback={{
                      loop,
                      ranged: Boolean(markedRange),
                      onLoop: () => setLoop((on) => !on),
                      speed: rate,
                      onSpeed: setSpeed,
                      monitor: {
                        muted: muted || volume === 0, boost,
                        toggleMute: () => {
                          if (!volume) { player.current.setVolume(1); setVolumeState(1); }
                          else player.current.setMuted(!muted);
                          setMutedState(player.current.muted);
                        },
                        toggleBoost: () => setBoost(on => !on),
                      },
                    }}
                    onFullscreen={toggleFullscreen}
                    extra={<>
                      {!empty && own.places.inspector ? <ShapeChips stage={stage} original={originalSize} onCanvas={(id) => changeCanvas(id)} /> : null}
                      <ViewerZoomButton store={viewerZoom} />
                    </>}
                    after={own.places.inspector ? (
                      <Tooltip label={t((inspectorShort ? inspectorShown : inspectorOpen) ? 'plugin.cut.inspector.hide' : 'plugin.cut.inspector.show')}>
                        <button type="button" onMouseDown={(e) => e.preventDefault()}
                          onClick={() => {
                            /* where the inspector takes the library's place, the button asks for it whatever is in hand, and gives the library back */
                            if (!inspectorShort) { setInspectorOpen(!inspectorOpen); return; }
                            /* in the chat's column with the chat looked at: the settings back */
                            if (inspectorInChat && chatTab === 'chat') { setChatTab('settings'); return; }
                            if (inspectorShown) { setInspectorAsked(false); setInspectorOpen(false); return; }
                            setInspectorAsked(true);
                            setInspectorOpen(true);
                          }}
                          aria-pressed={inspectorShort ? inspectorShown : inspectorOpen}
                          aria-label={t((inspectorShort ? inspectorShown : inspectorOpen) ? 'plugin.cut.inspector.hide' : 'plugin.cut.inspector.show')}
                          className={`${PANE_TOGGLE} ${(inspectorShort ? inspectorShown : inspectorOpen) ? PANE_BTN_ON : ''}`}>
                          <Settings2 size={PANE_TOGGLE_ICON} />
                        </button>
                      </Tooltip>
                    ) : null}
                  />
                </div>
              </div>
              </InBlock>

              {inspectorShown ? ((body: React.ReactNode) => (inspectorInChat && chatSide
                ? <ChatSideSettings host={chatSide.host} tab={chatTab} onTab={setChatTab} title={inspectorTitle}>{body}</ChatSideSettings>
                : <InBlock id="inspector">{body}</InBlock>))(
                  <div className={`${PANE} flex-1 bg-[var(--bg-panel)]`} data-workspace-inspector>
                  {typeof inspectorContent === 'object' ? (
                    <ResourceInspector file={inspectorContent} url={(pickedFrom && inspectorContent === pickedMedia ? pickedFrom.sources : pickedSaved && inspectorContent === pickedMedia ? savedSources : mediaSources).file(inspectorContent)} made={madeFor(inspectorContent)} width={inspectorShownWidth} onClose={closeInspector} />
                  ) : inspectorContent === 'make-captions' ? (
                    <CaptionsMaker actions={libraryCaptions} width={inspectorShownWidth} onClose={closeInspector} />
                  ) : inspectorContent === 'captions' ? (
                    <CaptionInspector projectId={projectId} width={inspectorShownWidth} onClose={closeInspector} timeMs={timeMs} onSeek={seek} onTranslated={addTranslation}
                      infoOf={captionInfoOf} onCut={cutRanges} onAdd={addCaption} />
                  ) : (
                    <InspectorAsk.Provider value={inspectorAsk}>
                    <AddedTabs.Provider value={addedTabs}>
                    <FontScopeContext.Provider value={fontScope}>
                    <LiveGeometryInspector
                      {...(hasDirections && directionName ? { brollStyle: directionName } : {})}
                      store={geometryStore}
                      element={stageElement}
                      clips={selectedClips}
                      links={clipLinks}
                      mainTrack={mainTrack}
                      speedFloorOf={speedFloorOf}
                      manySpeedOf={manySpeedOf}
                      onRetimeFilm={openRetime}
                      onEditClips={editClips}
                      width={inspectorShownWidth}
                      onEditStyle={editStageStyle}
                      onEditSimilar={editStageStyleSimilar}
                      countSimilar={countSimilar}
                      onPreviewStyle={previewStageStyle}
                      onPreviewText={previewStageText}
                      onEditText={editStageText}
                      inlineTextFailure={inlineTextFailure}
                      onEditOverride={editStageOverride}
                      onPreviewOverride={previewStageOverride}
                      onSelectParent={selectStageParent}
                      onSelectClip={selectStageClip}
                      onPreviewClip={previewClip}
                      pageChangesOf={pageChangesOf}
                      propsHostOf={propsHostOf}
                      layerProps={layerProps}
                      pictures={pictureActions}
                      replaceEntries={tools.replaceEntries}
                      templateSection={templateSection}
                      motionSection={motionSection}
                      clipLookOf={clipLookOf}
                      visionPreview={visionPreview}
                      visionStatus={async (id, retry) => {
                        if (retry) await preview.current?.stage?.('visionRetry', { id });
                        return preview.current?.stage?.('vision', { id });
                      }}
                      onPreviewLook={previewLook}
                      colorHost={colorHost}
                      onStartCrop={startStageCrop}
                      onEditMask={editStageMask}
                      maskAsk={maskAsk}
                      onMaskAsked={maskAsked}
                      stage={stage}
                      film={filmSummary}
                      onCanvas={changeCanvas}
                      onCanvasPreview={previewCanvas}
                      canvasDraft={canvasDraft}
                      canvasOriginal={originalSize}
                      onEditLayers={editStageOverrides}
                      onPlaceLayers={(to) => stageControl.current?.placeLayers(to)}
                      locked={inspectorLocked}
                      rate={frameRate}
                      exportMotionBlur={settings && (settings.motionBlur?.enabled || film.film?.tracks.some((track) => !track.hidden && track.clips.some((clip) => filmSrcIsPage(clip.src))))
                        ? { value: settings.motionBlur, onChange: (motionBlur) => patchSettings({ motionBlur }) }
                        : null}
                      fades={clipFades}
                      transition={pickedTr && !selectedBlocks.length ? {
                        kind: pickedTr.kind,
                        label: pickedTr.label,
                        fixed: pickedTr.fixed,
                        playing,
                        onPreview: () => playing ? pause() : playRange({
                          startMs: Math.max(0, pickedTr.startMs - 600),
                          endMs: Math.min(player.current.duration * 1000, pickedTr.endMs + 600),
                        }),
                        durationMs: pickedTr.endMs - pickedTr.startMs,
                        onDuration: (ms) => askTransition({ kind: 'resize', key: pickedTr.key, durationMs: ms }),
                        onRemove: () => { void askTransition({ kind: 'remove', key: pickedTr.key }).then((err) => { if (err) toast.show(err); }); setPickedTransition(null); },
                      } : null}
                    />
                    </FontScopeContext.Provider>
                    </AddedTabs.Provider>
                    </InspectorAsk.Provider>
                  )}
                  </div>,
              ) : null}
            </>

            {timelineOpen && layoutFilm ? (
              <InBlock id="timeline">
              <div className={`${PANE} flex-1 bg-[var(--bg-panel)]`} data-workspace-timeline
                onPointerDownCapture={() => { dismissLibraryPreview.current(); if (pickedMedia) pickMedia(null); }}>
                {autoRun ? <ProcessingVeil run={autoRun} live={liveShown} /> : null}
                {(film.film || previewError || firstTracks.length > 0) && <div className="absolute inset-0 flex min-h-0 min-w-0 flex-col" data-timeline-scope="main"
                  inert={!film.film} aria-busy={!film.film && !previewError}
                  style={timelineMetersShown ? { right: AUDIO_METERS_WIDTH } : undefined}>
                  {!film.film && !previewError && (
                    <div data-loading-timeline="" className="absolute inset-x-0 top-0 z-20 flex h-[34px] items-center justify-center gap-2 bg-[var(--bg-panel)] text-[12px] text-[var(--text-muted)]">
                      <span className="size-3 rounded-full border-2 border-[var(--border-strong)] border-t-[var(--accent)] motion-safe:animate-spin" />
                      {t('plugin.cut.project.timelineOpening')}
                    </div>
                  )}
                  <Timeline
                    loadingTrackLayout={!film.film}
                    liveLayer={liveLayer}
                    keepMainOnResize={own.places.timeline?.size != null || own.free != null}
                    emptyMenuItem={timelineMeterItem}
                    blockMenuExtra={timelineMenuExtra}
                    chat={timelineChat}
                    {...(hostHover ? { onHoverBlock: hoverBlock } : {})}
                    /* the range (I / O, ⇧-drag on the ruler, Play range) is Studio's own; referring it is the app's */
                    range={markedRange}
                    flashRange={flashRange}
                    onRangeChange={setMarkedRange}
                    onMarkRange={markTimelineRange}
                    onRangeFromClips={rangeFromClips}
                    onExportRange={promptcutExport}
                    trackMenuExtra={trackMenuExtra}
                    onOrganizeTracks={organizeTimelineTracks}
                    transcribed={transcribedSrcs}
                    captionPick={timelineCaptionPick}
                    {...(refChat.refer ? {
                      onReferBlocks: referBlocks, rangeRef: markedRangeRef, onReferRuler: referRuler,
                    } : {})}
                    commandsRef={timelineCommands}
                    /* 字幕: made from the edit's toolbar (the chat's Assets has no captions) */
                    onTranscript={totalMs > 0 ? openTranscript : undefined}
                    suggestionCount={suggestion && suggestion.revision === film.rev ? suggestion.count : 0}
                    onCaptions={toggleCaptions}
                    captionsOpen={makingCaptions}
                    onDuplicate={duplicateBlocks}
                    onPlayRange={playRange}
                    thumbs={shownThumbs}
                    posters={shownPosters}
                    lens={lensSource}
                    mediaTrouble={timelineTrouble}
                    relinkCandidates={relinkCandidates}
                    onRelink={onTimelineRelink}
                    onViewChange={onTimelineView}
                    resumeView={resumeView}
                    tracks={film.film ? editTracks : firstTracks}
                    clipLanes={clipLanes}
                    totalMs={totalMs}
                    timeMs={timelineTimeMs}
                    clock={playing ? clock : null}
                    playing={playing}
                    onSeek={onTimelineSeek}
                    onScrubPreview={scrubPreview}
                    onScrubCommit={scrubCommit}
                    onSkimPreview={pickedMedia ? undefined : skimPreview}
                    onRemove={removeBlock}
                    onRemoveMany={removeBlocks}
                    onSplit={splitBlocks}
                    onAddCaption={addCaption}
                    onDetachAudio={detachAudio}
                    onAddStreams={addStreams}
                    onCompound={onTimelineCompound}
                    onUncompound={onTimelineUncompound}
                    onEnterCompound={enterCompound}
                    crumb={timelineCrumb}
                    cover={APP ? undefined : coverTile}
                    onEditBlocks={editBlocks}
                    onEditOps={editOps}
                    links={clipLinks}
                    fades={clipFades}
                    transitions={filmTransitions}
                    onTransition={askTransition}
                    pickedTransition={pickedTr?.key ?? null}
                    onPickTransition={pickTransition}
                    onCopy={copyBlocks}
                    onPaste={pasteAt}
                    onDropAsset={dropAsset}
                    onApplyDrop={library.applyDrop}
                    onDropFiles={dropFiles}
                    onExportBlock={openClipExport}
                    hasClipboard={clipboard.length > 0 || layerBoard != null}
                    selected={selectedIds}
                    onSelectedChange={onTimelineSelected}
                    waveUrl={waveUrl}
                    history={timelineHistory}
                    emptyContent={originalPreview && !filmProblem && (
                      <OriginalStrip originals={originalPreview} working={copyingStyle || agentWorking} />
                    )}
                    status={timelineStatus}
                    {...tools.timeline}
                    rulerMenu={timelineRulerMenu}
                    filmMenuItem={timelineFilmItem}
                    onReplaceDrop={replaceDroppedAsset}
                  />
                </div>}
                {timelineMetersShown ? (
                  <div className="absolute inset-y-0 right-0">
                    <AudioMeters levels={tools.levels} playing={playing} onMenu={openMeterMenu} vertical />
                  </div>
                ) : null}
              </div>
              </InBlock>
            ) : null}
          </>

      {meterMenu ? (
        <ContextMenu {...meterMenu} trigger={meterTrigger} dense onClose={() => setMeterMenu(null)} items={[
          ...(showMeters ? [{
            id: 'audio-meters-position',
            label: t(metersInTimeline ? 'plugin.cut.editorTools.metersMoveToTimecode' : 'plugin.cut.editorTools.metersMoveToRight'),
            onSelect: moveMeters,
          }] : []),
          meterVisibilityItem,
        ]} />
      ) : null}
      {ReactDOM.createPortal(<>
      {templateAsk ? (
        <TemplatePicker
          name={templateAsk.name}
          slots={templateAsk.slots}
          media={(listing?.files ?? []).filter((f) => (f.kind === 'video' || f.kind === 'image') && !fromLibrary(f.path)).map((f) => ({
            path: f.path, name: f.name, kind: f.kind as 'video' | 'image', ...(f.durationMs ? { durationMs: f.durationMs } : {}),
            thumb: (f.kind === 'video' ? mediaSources.poster?.(f) : undefined) ?? mediaSources.file(f),
          }))}
          used={new Set(blocksRef.current.flatMap((b) => (b.src ? [b.src.split('#')[0]!] : [])))}
          onImport={importOwn}
          onUse={(paths) => { const ask = templateAsk; setTemplateAsk(null); ask.use(paths); }}
          onClose={() => setTemplateAsk(null)}
        />
      ) : null}
      </>, slots.over)}
      {directionBrowser && ReactDOM.createPortal(<DirectionBrowser projectId={projectId} frame={directionBrowser.frame}
        override={directions.override} onOnce={directions.once} onLoaded={directions.apply}
        onClose={() => showDirections(null)} onPick={(style) => {
          directions.pick(style);
          toast.show('Project B-roll style · ' + (style?.name ?? 'Auto'));
        }}/>, document.body)}
      {/* the page's own windows, the library's pane and the layout's seams and editor are the shell's (shell/top-bar,
          shell/library, shell/layout), drawn between these two places */}
      {/* the cover design: a large window over the edit */}
      {coverOpen ? (
        <CoverDesigner projectId={projectId} filmTitle={title} toast={toast} onClose={closeCover}
          film={{ ms: totalMs, atMs: coverAtMs, stage: film.film?.stage ?? { w: 1920, h: 1080 }, frameAt: coverFrameAt, shots: coverShots, instant: coverInstant, player: coverPlayer }} />
      ) : null}
      {ReactDOM.createPortal(<>
      {proofJob && film.film && <ExportComparison changed={!!proofJob.filmRev && proofJob.filmRev !== film.rev} job={proofJob} folder={folder} film={film.film} fps={projectFps}
        mainTrack={mainTrack} url={fileAddress} close={()=>setProofJob(null)}
        openTimeline={at=>{setProofJob(null);pause();seek(at*1000);}} />}
      <ExportCenter
        covers={{ projectId, list: coverList?.covers ?? [], main: coverList?.main ?? null, edit: () => coverTile.open() }}
        open={exportOpen}
        onClose={() => setExportTarget(null)}
        projectId={projectId}
        savedRevision={savedRevision}
        savingEdits={film.saving || savingCues}
        refreshPreview={film.refresh}
        title={title || 'video'}
        durationMs={totalMs}
        stage={stage}
        frame="native"
        film={exportFilm as never}
        cameraTrack={exportCameraTrack}
        playheadMs={timeMs}
        markersMs={tools.timeline.snapPointsMs}
        mgBlocks={mgBlocks}
        focusClipId={exportTarget?.kind === 'clip' ? exportTarget.id : undefined}
        timelineRange={exportTarget?.kind === 'film' ? exportTarget.range : null}
        onQueued={(jobs) => exportTrayRef.current?.push(jobs)}
        projectFps={projectFps}
        missingFiles={[...mediaTrouble].flatMap(([src, why]) => (why === 'missing' ? [src] : []))}
        projectLoudness={settings?.loudness ?? null}
      />
      <PasteAttrsDialog attrs={pasteAttrsOpen ? copiedAttrs : null} onPaste={doPasteAttrs} onCancel={() => setPasteAttrsOpen(false)} />
      <RetimeFilmDialog
        open={Boolean(retimeInfo)}
        lengthMs={totalMs}
        lengthAt={retimeInfo?.lengthAt ?? (() => totalMs)}
        range={retimeInfo?.range ?? { min: 0.1, max: 100 }}
        lockedTracks={retimeInfo?.lockedTracks ?? 0}
        pages={retimeInfo?.pages ?? 0}
        onApply={applyRetime}
        onCancel={closeRetime}
      />
      </>, slots.overLibrary)}
    </>
  );
}

/**
 * A pane of the edit's, drawn into the place of its block (`id`, plugins/edit promptcut.json `blocks`) while it is
 * here: the shell lays out a slot for it and puts the place in it, and the pane is drawn there from then on (so what
 * it measures as it first draws is where it is shown). One `kept` stays drawn once it was, while another workbench's
 * arrangement has no place for it (Screening's): its place waits out of sight at the size it had (studio/blocks), so
 * the viewer's film is not loaded again on the way back.
 */
function InBlock({ id, kept = false, children }: { id: string; kept?: boolean; children: React.ReactNode }) {
  React.useLayoutEffect(() => blocks.draw('cut', id), [id]);
  const key = blockKey('cut', id);
  const there = React.useSyncExternalStore(attachedBlocks.subscribe, () => attachedBlocks.get().has(key));
  const [drawn, setDrawn] = React.useState(false);
  if (kept && there && !drawn) setDrawn(true);
  return there || (kept && drawn) ? ReactDOM.createPortal(children, blocks.slot('cut', id)) : null;
}

interface GeometryStore {
  get: () => StageGeometry | null;
  set: (g: StageGeometry | null) => void;
  subscribe: (fn: () => void) => () => void;
}

/** The layers of a group in hand (`[clipId, loc]` each), as one string; '' for none. */
function groupLayersKey(g: StageGeometry | null): string {
  const elements = g?.kind === 'group' ? g.group?.elements ?? [] : [];
  return elements.length ? JSON.stringify(elements.map((e) => [e.clipId ?? '', e.loc])) : '';
}

/**
 * Where the thing in hand is: only the inspector reads all of it, so a drag re-renders the inspector, not the editor
 * (which reads only which layers a group has, groupLayersKey).
 */
function createGeometryStore(): GeometryStore {
  let value: StageGeometry | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set: (g) => { value = g; for (const fn of listeners) fn(); },
    subscribe: (fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
  };
}

function LiveGeometryInspector({ store, ...props }: Omit<React.ComponentProps<typeof FilmInspector>, 'geometry'> & { store: GeometryStore }) {
  const geometry = React.useSyncExternalStore(store.subscribe, store.get, store.get);
  return <FilmInspector {...props} geometry={geometry} />;
}

/** A point clicked on the picture (0–1 across and down it), as the color workbench's picker asks; Esc lets go without one. */

