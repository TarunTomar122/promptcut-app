/**
 * Exports run on this machine, in Studio's server (plugins/film/server/exports.mjs): the dialog queues them, the tray
 * follows them (the project's event stream says every change of a job), cancels them, and opens what they made.
 */
import type { FilmFrameFill, FilmFrameId } from './film-frame';
import type { ExportQuality, ExportVideoCodec } from './export-spec';

/** `burnSubtitles`: the film's subtitles drawn into the picture, as the editor shows them. */
type Framing = { frame?: FilmFrameId; fill?: FilmFrameFill; burnSubtitles?: boolean };

/** One export, as the server takes it. `range` is [from, to] in seconds; `name` is what its files are called (the
 * project's name when there is none). */
/**
 * How an editing-program export writes its pages. A draft: `auto` (a page with no clear pixel in any frame as H.264, the
 * others as lossless PNG), `png`, or `prores` (422 HQ and 4444 the same way). An XML: ProRes 4444 or PNG.
 */
export type NleAlpha = 'auto' | 'png' | 'prores' | 'prores4444';

export type ExportRequest = { range?: [number, number]; ranges?: [number, number][]; label?: string; name?: string; workers?: number } & (
  /* `bitrate`: the picture's bits a second, held on the processor, in place of `quality` (a delivery's rate or size);
     `maxrate`: its peaks (a size's are held to its bitrate) */
  | (Framing & { kind: 'video'; codec: ExportVideoCodec; shortEdge?: number; fps: number; quality?: ExportQuality; bitrate?: number; maxrate?: number; audio: boolean;
    cameraFinish?: { track: number; mode: 'clean' | 'bright' };
    clip?: string; scale?: number; preset?: string; sidecar?: 'srt' | 'vtt'; loudness?: number;
    /** a cover of the film (`covers/<name>`) drawn as the first frame (h264 and hevc) */
    cover?: string })
  | (Framing & { kind: 'gif'; width: number; fps: number })
  | { kind: 'audio'; format: 'wav' | 'm4a' | 'mp3'; mix: boolean; stems: boolean; loudness?: number }
  | (Framing & { kind: 'stills'; as?: 'files' | 'zip'; format: 'png' | 'jpg'; shortEdge: number; at?: number[] })
  | (Framing & { kind: 'poster'; format: 'png' | 'jpg'; shortEdge: number; at?: number })
  | { kind: 'subtitles'; format: 'srt' | 'vtt' | 'txt' }
  | (Framing & { kind: 'slides'; format: 'pptx' | 'pdf'; shortEdge: number; at?: number[] })
  /* for an editing program: an XML and media folder; `media: 'link'` points at the sources where they are instead of cloning them */
  | { kind: 'nle'; format?: 'xml' | 'fcpxml' | 'jianying' | 'capcut'; fps: number; audio: 'clips' | 'stems'; media?: 'copy' | 'link';
      /* how the pages, rendered with their alpha, are written */
      alpha?: NleAlpha }
  /* the project itself: its work, and the parts of its .promptcut asked; a zip of its folder, or the folder */
  | { kind: 'project'; parts: ProjectPart[]; as: 'zip' | 'folder' }
);

/** What a project's export may take besides its work (studio/server/projects.mjs PROJECT_PARTS). */
export type ProjectPart = 'history' | 'chat' | 'logs';
export const PROJECT_PARTS: readonly ProjectPart[] = ['history', 'chat', 'logs'];

/** How big a project's export is: its work, and each part it has (null: none), in bytes. */
export type ProjectSizes = { work: number } & Record<ProjectPart, number | null>;

export type ExportJobStatus = 'waiting' | 'running' | 'done' | 'failed' | 'cancelled';
export type ExportPhase = 'preparing' | 'audio' | 'loudness' | 'rendering' | 'encoding' | 'retrying' | 'muxing' | 'cover' | 'subtitles' | 'copying' | 'packaging' | 'saving' | 'checking' | 'finishing';

export interface ExportJob {
  id: string;
  project: string;
  version?: number;
  reusedFrom?: string;
  colorSkipped?: boolean;
  retryOf?: string;
  submission?: string;
  filmRev?: string;
  ask?: ExportRequest;
  /** The project's name. */
  name: string;
  /** What the dialog called it ("YouTube", "ProRes 4444", "Full mix"…); empty for an export asked elsewhere. */
  label: string;
  kind: ExportRequest['kind'];
  status: ExportJobStatus;
  phase: ExportPhase | null;
  phaseAt?: number | null;
  grades?: { done: number; total: number; processed?: number; estimated?: number; remainingMs?: number };
  /** A fraction of the current stage, when the server can measure that stage. */
  phaseProgress?: number | null;
  /** Sound may be worked on concurrently with picture rendering. */
  audioPhase?: 'audio' | 'loudness' | null;
  /** 0 to 1. */
  progress: number;
  framesDone: number;
  framesTotal: number;
  /** Frames per second drawn. */
  rate: number;
  etaMs: number | null;
  encoder: string | null;
  /** Absolute paths of the files made (one, or the mix and its stems). */
  outputs: string[];
  bytes: number | null;
  /** Whether a transparent export lets anything through (sampled frames); null when not measured. */
  alpha: { any: boolean } | null;
  /** A draft's app's drafts folder that refused the write: the draft is in the exports folder instead. */
  draftsRefused?: string;
  /** The export stopped because the disk is full. */
  diskFull?: boolean;
  /** The frames are drawn without a graphics chip (no driver that reaches it): the export is slow. */
  software?: boolean;
  /** Shared browser limit selected for an editing-project export. */
  renderWorkers?: number;
  /** Maximum simultaneous postprocessing tasks in an editing-project pipeline. */
  postWorkers?: number;
  error?: string;
  /** Cancel was asked and the export is stopping (still `running` until it has). */
  cancelling?: boolean;
  at: number;
  startedAt: number | null;
  finishedAt: number | null;
}

/** What this machine's ffmpeg encodes, for the choices that depend on it. */
export interface ExportCapabilities {
  h264: boolean;
  hevc: boolean;
  /** HEVC held to a bitrate (libx265) */
  hevcBitrate: boolean;
  hevcAlpha: boolean;
  vp9: boolean;
  prores: boolean;
  /** ProRes encoded by the Mac's media engine, not by ffmpeg's prores_ks */
  proresChip: boolean;
  mp3: boolean;
}

const endpoint = (projectId: string) => `/api/plugins/film/projects/${encodeURIComponent(projectId)}/exports`;

async function call<T>(url: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const res = await fetch(url, {
    ...init,
    ...(init?.json !== undefined ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(init.json) } : {}),
  });
  const body = await res.json().catch(() => ({})) as { error?: string; code?: string };
  if (!res.ok) throw Object.assign(new Error(body.error || `Studio answered ${res.status}`), { code: body.code });
  return body as T;
}

/** The queue is fetched independently of media probes and project folder scans. */
export function listExports(projectId: string): Promise<{ exports: ExportJob[] }> {
  return call(`${endpoint(projectId)}?view=queue`, { cache: 'no-store', signal: AbortSignal.timeout(8000) });
}

export function exportSettings(projectId: string, signal: AbortSignal): Promise<{ folder: string; can: ExportCapabilities; render: { auto: number; max: number }; drafts: { jianying: boolean; capcut: boolean } }> {
  return call(`${endpoint(projectId)}?view=settings`, { signal, cache: 'no-store' });
}

export function exportCaptions(projectId: string, signal: AbortSignal): Promise<{ subtitles: number; captionTracks: boolean }> {
  return call(`${endpoint(projectId)}?view=captions`, { signal, cache: 'no-store' });
}

export function exportProjectSizes(projectId: string, signal: AbortSignal): Promise<ProjectSizes> {
  return call(`${endpoint(projectId)}?view=project`, { signal, cache: 'no-store' });
}

/** A video file's frame rate (`media?what=probe`); null when it has none or can't be read. */
export async function probeFps(projectId: string, path: string): Promise<number | null> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/media?what=probe&path=${encodeURIComponent(path)}`, { cache: 'no-store' });
  if (!res.ok) return null;
  const body = await res.json().catch(() => null) as { fps?: number } | null;
  return typeof body?.fps === 'number' && body.fps > 0 ? body.fps : null;
}

/** Queue exports, all or none. `folder`: where to write them (absolute, or ~/…); missing = the default folder. */
export async function startExports(projectId: string, jobs: readonly ExportRequest[], folder?: string, filmRev?: string,
  submission: string = crypto.randomUUID(), preview = false): Promise<ExportJob[]> {
  try {
    const body = await call<{ exports: ExportJob[] }>(endpoint(projectId), {
      method: 'POST', json: { jobs, folder, filmRev, submission, preview: preview || undefined }, signal: AbortSignal.timeout(8000),
    });
    if (!Array.isArray(body.exports) || body.exports.length !== jobs.length) throw new TypeError('Incomplete export response');
    return body.exports;
  } catch (error) {
    if (!(error instanceof TypeError || (error instanceof DOMException && error.name === 'TimeoutError'))) throw error;
    // The queue may already be rendering. Read it before offering another attempt.
    const result = await listExports(projectId).catch(() => null);
    const found = result?.exports.filter(job => job.submission === submission);
    if (found?.length === jobs.length) return found.reverse();
    throw new TypeError('Export not confirmed');
  }
}

export async function cancelExport(projectId: string, jobId: string): Promise<void> {
  await call(`${endpoint(projectId)}/${encodeURIComponent(jobId)}`, { method: 'DELETE', signal: AbortSignal.timeout(8000) });
}

export async function retryExport(projectId: string, jobId: string, filmRev?: string): Promise<ExportJob> {
  const body = await call<{ export: ExportJob }>(`${endpoint(projectId)}/${encodeURIComponent(jobId)}/retry`, {
    method: 'POST', json: { filmRev }, signal: AbortSignal.timeout(8000),
  });
  return body.export;
}

/** Show the export's file in the system's file manager. */
export async function revealExport(projectId: string, jobId: string): Promise<void> {
  await call(`${endpoint(projectId)}/${encodeURIComponent(jobId)}/reveal`, { method: 'POST', json: {} });
}

/** Open the export's file in the app the system opens it with. */
export async function openExport(projectId: string, jobId: string): Promise<void> {
  await call(`${endpoint(projectId)}/${encodeURIComponent(jobId)}/open`, { method: 'POST', json: {} });
}

export function jobIsActive(job: ExportJob): boolean {
  return job.status === 'waiting' || job.status === 'running';
}

/** A delayed acknowledgement or queue read can be older than a progress event. Only
 * declare a job lost if it was already active when this particular read began. */
export function mergeExportJobs(previous: ExportJob[], incoming: readonly ExportJob[], snapshot?: {
  active: ReadonlyMap<string, number | undefined>; stopped: string;
}): ExportJob[] {
  const byId = new Map(previous.map(j => [j.id, j]));
  const received = new Set<string>();
  for (const job of incoming) {
    received.add(job.id);
    const prior = byId.get(job.id);
    if (prior && (!jobIsActive(prior) || (prior.version != null && (job.version ?? -1) <= prior.version)
      || (job.status === 'waiting' && prior.status === 'running'))) continue;
    byId.set(job.id, job);
  }
  if (snapshot) for (const [id, version] of snapshot.active) {
    const job = byId.get(id);
    if (job && jobIsActive(job) && !received.has(id) && job.version === version) {
      byId.set(id, { ...job, status: 'failed', phase: null, etaMs: null, cancelling: false, error: snapshot.stopped,
        finishedAt: Date.now(), filmRev: undefined });
    }
  }
  return [...byId.values()].sort((a, b) => b.at - a.at);
}

export function latestAttempts(jobs: ExportJob[]): ExportJob[] {
  const superseded = new Set(jobs.map(j => j.retryOf));
  return jobs.filter(j => !superseded.has(j.id));
}

export function basenameOf(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '—';
  const kb = n / 1024;
  if (kb < 1023.5) return `${Math.max(1, Math.round(kb))} KB`;
  const mb = n / (1024 * 1024);
  if (mb < 1023.5) return `${mb.toFixed(mb < 10 ? 1 : 0)} MB`;
  return `${(n / (1024 ** 3)).toFixed(2)} GB`;
}

import { formatDuration } from 'promptcut/studio';

export { formatDuration };

/**
 * A moment or a length of the film in the export dialog: m:ss, with tenths where it is not a whole second (0:07.5),
 * so a film of 7.5 s doesn't read as 0:08.
 */
export function formatFilmTime(ms: number): string {
  const tenths = Math.max(0, Math.round(ms / 100));
  const whole = formatDuration(Math.floor(tenths / 10) * 1000);
  return tenths % 10 ? `${whole}.${tenths % 10}` : whole;
}

/**
 * What the tray's head says once nothing runs: how the exports ended, in the person's words. `tone` picks its mark:
 * a failure needs reading; all cancelled is neither good nor bad; anything made is done.
 */
export function endedHeadline(jobs: readonly ExportJob[], t: (key: string) => string): { tone: 'ok' | 'err' | 'muted' | 'warn'; text: string } {
  const n = (status: ExportJobStatus) => jobs.filter((j) => j.status === status).length;
  const done = n('done');
  const cancelled = n('cancelled');
  const failed = n('failed');
  if (failed === jobs.length) return { tone: 'err', text: t(failed === 1 ? 'plugin.film.exportTray.failedOne' : 'plugin.film.exportTray.failedAll') };
  if (cancelled === jobs.length) return { tone: 'muted', text: t(cancelled === 1 ? 'plugin.film.exportTray.cancelledOne' : 'plugin.film.exportTray.cancelledAll') };
  if (!failed && jobs.some(j => j.status === 'done' && j.colorSkipped)) return { tone: 'warn', text: t('plugin.film.exportTray.checkColor') };
  if (done === jobs.length) return { tone: 'ok', text: t('plugin.film.exportTray.finished') };
  const parts = [
    done ? t('plugin.film.exportTray.countDone').replace('{n}', String(done)) : '',
    cancelled ? t('plugin.film.exportTray.countCancelled').replace('{n}', String(cancelled)) : '',
    failed ? t('plugin.film.exportTray.countFailed').replace('{n}', String(failed)) : '',
  ].filter(Boolean);
  return { tone: failed ? 'err' : done ? 'ok' : 'muted', text: parts.join(', ') };
}
