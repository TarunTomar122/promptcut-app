/**
 * How the timeline reads at a glance: what each track is called for a creator (Captions, Video, Voice… rather than
 * V2 / V1 / A1), the colors that tell clips apart, where Auto Cut joined two pieces of a take, and which repeated
 * details on clips say nothing new. Pure functions of the tracks the timeline draws (components/Timeline).
 */
import type { TimelineBlock, TimelineTrack } from '@promptcut/film/page';

/**
 * Captions and text clips: a quiet slate, on purpose (a talking video has hundreds of them), apart from the video's
 * blue and far quieter than the accent, which stays the loudest thing on the timeline. The theme's own
 * (globals.css `--clip-text`): white words on it 11:1 in dark, 6.4:1 in light.
 */
export const CAPTION_CLIP_COLOR = 'var(--clip-text)';
/** Voice clips: a quiet green, so the accent's blue keeps meaning "picked / on" (globals.css `--clip-audio`). */
export const AUDIO_CLIP_COLOR = 'var(--clip-audio)';
/** Music and sound effects, each apart from the voice (globals.css `--clip-music`, `--clip-sfx`). */
export const MUSIC_CLIP_COLOR = 'var(--clip-music)';
export const SFX_CLIP_COLOR = 'var(--clip-sfx)';
/** A sound clip's waveform, brighter than the white-on-color default so it reads on the green. */
export const AUDIO_WAVE_COLOR = 'rgba(196, 240, 214, 0.82)';
/** Auto Cut's joins: a hairline at each, on the track and in the ruler, in the colour of what the AI did (red read as an error). */
export const AUTO_CUT_JOIN_COLOR = 'var(--dawn)';
/**
 * A clip's length and other details on its info strip: 85% white, at least 4.5:1 on every clip color (the lightest,
 * the light theme's video blue, 4.9:1); the `--tl-clip-detail` token's 55% read at 3.8:1 on the dark theme's blue.
 */
export const CLIP_DETAIL_COLOR = 'rgba(255, 255, 255, 0.85)';
/** A track head's name: lighter than --text-muted on the dark theme (#adadad), darker than it on the light one. */
export const HEAD_LABEL_COLOR = 'color-mix(in srgb, var(--text) 45%, var(--text-muted))';

type NamedTrack = Pick<TimelineTrack, 'lane' | 'role' | 'kind' | 'main' | 'overlay' | 'captions' | 'text' | 'badge' | 'docIndex' | 'sectionTitle'> & {
  blocks: readonly Pick<TimelineBlock, 'kind' | 'cue' | 'words'>[];
};

/** A track's name by what it holds; null when nothing says (an empty track, a track of pages laid over nothing). */
export function trackKindName(track: NamedTrack): string | null {
  const blocks = track.blocks;
  if (track.captions || (blocks.length && blocks.every((b) => b.cue || b.kind === 'caption'))) return 'Captions';
  if (track.text || (blocks.length && blocks.every((b) => b.words != null))) return 'Text';
  if (track.role === 'audio' || track.kind === 'audio') {
    const counts = { voice: 0, music: 0, sfx: 0 };
    for (const b of blocks) if (b.kind === 'voice' || b.kind === 'music' || b.kind === 'sfx') counts[b.kind] += 1;
    if (!counts.voice && !counts.music && !counts.sfx) return null;
    if (counts.music > counts.voice && counts.music >= counts.sfx) return 'Music';
    if (counts.sfx > counts.voice && counts.sfx > counts.music) return 'Sound FX';
    return 'Voice';
  }
  if (track.overlay) return 'Overlay';
  if (track.main) return 'Video';
  if (track.role === 'mg') return 'Graphics';
  if (blocks.some((b) => b.kind === 'video')) return 'B-roll';
  if (blocks.some((b) => b.kind === 'mg')) return 'Graphics';
  return null;
}

/**
 * Every row's name, by lane: its kind's name (trackKindName), a second track of the same kind numbered ("Voice 2"),
 * counted as the badges are (pictures from the bottom up, sounds from the top down). The rows one track spreads into
 * share its name. A track nothing names keeps its badge (V3, A2).
 */
export function trackNames(tracks: readonly NamedTrack[]): Map<string, string> {
  const pictures = tracks.filter((tr) => tr.kind !== 'audio').reverse();
  const sounds = tracks.filter((tr) => tr.kind === 'audio');
  const byDoc = new Map<number, string | null>();
  const seen = new Map<string, number>();
  const names = new Map<string, string>();
  for (const track of [...pictures, ...sounds]) {
    let name: string | null;
    if (track.sectionTitle) {
      name = track.sectionTitle;
    } else if (track.docIndex != null && byDoc.has(track.docIndex)) {
      name = byDoc.get(track.docIndex)!;
    } else {
      const own = trackKindName(track);
      if (own) {
        const n = (seen.get(own) ?? 0) + 1;
        seen.set(own, n);
        name = n === 1 ? own : `${own} ${n}`;
      } else {
        name = null;
      }
      if (track.docIndex != null) byDoc.set(track.docIndex, name);
    }
    names.set(track.lane, name ?? track.badge ?? '');
  }
  return names;
}

/** The file a clip plays, without its fragment (`#t=`, `#track=`). */
const fileOf = (src: string | undefined) => (src ? src.replace(/#.*$/, '') : '');

/** The pieces Auto Cut writes after a take's first: `autocut-<24 hex>-v<n>` (plugins/autocut edit.mjs clipRows). */
const AUTO_CUT_PIECE = /^autocut-[0-9a-f]{24}-v\d+$/;

export interface AutoCutJoin {
  lane: string;
  /** Where the join is on the film, ms. */
  ms: number;
  /** How much of the source was taken out there (ms), when the clips' in points say it. */
  removedMs: number | null;
}

/**
 * Where Auto Cut joined two kept pieces of one take: each of its pieces after the first that starts where the clip
 * before it on its track ends, of the same file.
 */
export function autoCutJoins(tracks: readonly Pick<TimelineTrack, 'lane' | 'kind' | 'blocks'>[]): AutoCutJoin[] {
  const joins: AutoCutJoin[] = [];
  for (const track of tracks) {
    if (track.kind === 'audio') continue;
    const blocks = track.blocks.filter((b) => !b.cue).sort((a, b) => a.startMs - b.startMs);
    for (let i = 1; i < blocks.length; i += 1) {
      const b = blocks[i]!;
      const prev = blocks[i - 1]!;
      if (!b.clipId || !AUTO_CUT_PIECE.test(b.clipId)) continue;
      if (Math.abs(prev.endMs - b.startMs) > 1 || fileOf(prev.src) !== fileOf(b.src)) continue;
      let removedMs: number | null = null;
      if (prev.inMs != null && b.inMs != null && !prev.reverse && !b.reverse) {
        const prevOut = prev.inMs + (prev.endMs - prev.startMs) * (prev.speed && prev.speed > 0 ? prev.speed : 1);
        const gap = b.inMs - prevOut;
        if (gap >= 20) removedMs = gap;
      }
      joins.push({ lane: track.lane, ms: b.startMs, removedMs });
    }
  }
  return joins;
}

/** A join's tooltip: what Auto Cut took out there. */
export function autoCutJoinTitle(join: AutoCutJoin): string {
  return join.removedMs != null
    ? `Auto Cut removed ${(join.removedMs / 1000).toFixed(1)}s here`
    : 'Auto Cut joined two pieces here';
}

/** About how wide a character of a B-roll band's 12 px semibold label is, px (no measuring: the bands draw at scroll). */
const BAND_CHAR_PX = 6.9;
/** A band's padding, its clapper and the gap after it, px. */
const BAND_CHROME_PX = 12 + 18;

/**
 * What a B-roll spot's band says, by how wide it is: "B-roll · <name>" when that fits, else the name alone (cut short by
 * the band where it must), nothing on a band too narrow for a few letters (its icon only). The full name is the band's
 * tooltip either way.
 */
export function brollBandLabel(name: string | null | undefined, width: number): string | null {
  const text = name?.trim();
  if (!text) return width - BAND_CHROME_PX >= 6 * BAND_CHAR_PX ? 'B-roll' : null;
  const room = width - BAND_CHROME_PX;
  const full = `B-roll · ${text}`;
  if (room >= full.length * BAND_CHAR_PX) return full;
  return room >= 3 * BAND_CHAR_PX ? text : null;
}

/**
 * The video clips whose own sound is turned off because it plays on a sound track instead (a take split into picture
 * and sound, as Auto Cut writes it): a clip of the same file on a sound track over the same time. Their "muted" mark
 * would be noise on every clip; a video muted on its own keeps it.
 */
export function soundElsewhere(tracks: readonly Pick<TimelineTrack, 'kind' | 'blocks'>[]): Set<string> {
  const heard = new Map<string, [number, number][]>();
  for (const track of tracks) {
    if (track.kind !== 'audio') continue;
    for (const b of track.blocks) {
      const file = fileOf(b.src);
      if (!file || b.disabled) continue;
      const spans = heard.get(file) ?? [];
      spans.push([b.startMs, b.endMs]);
      heard.set(file, spans);
    }
  }
  const ids = new Set<string>();
  if (!heard.size) return ids;
  /* each file's spans by where they start, with the latest end among those up to each: a clip is over one of them when
     the latest end among the spans that start before its own end is past its start. Looked at one by one for every
     clip, a long film of one take (every clip the same file) was its clips times its clips, each time it was drawn */
  const sorted = new Map<string, { starts: number[]; ends: number[] }>();
  for (const [file, spans] of heard) {
    /* a span without a number for an edge is over nothing (it never was), and would leave the rest out of order */
    const real = spans.filter(([s, e]) => !Number.isNaN(s) && !Number.isNaN(e));
    real.sort((a, b) => a[0] - b[0]);
    let latest = -Infinity;
    sorted.set(file, { starts: real.map(([s]) => s), ends: real.map(([, e]) => (latest = Math.max(latest, e))) });
  }
  for (const track of tracks) {
    if (track.kind === 'audio') continue;
    for (const b of track.blocks) {
      if (b.kind !== 'video' || !b.silent) continue;
      const spans = sorted.get(fileOf(b.src));
      if (!spans) continue;
      /* how many spans start before the clip's end (less the millisecond two clips side by side may share) */
      let lo = 0, hi = spans.starts.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (spans.starts[mid] < b.endMs - 1) lo = mid + 1; else hi = mid; }
      if (lo > 0 && spans.ends[lo - 1] > b.startMs + 1) ids.add(b.id);
    }
  }
  return ids;
}

/**
 * The tracks whose clips all say the same name (pieces of one file): the name on each says nothing the first does
 * not, so they show their pictures or waveform and length only (the name stays in their hover title). A track of
 * clips that differ keeps every name.
 */
export function repeatedNameLanes(
  tracks: readonly Pick<TimelineTrack, 'lane' | 'text' | 'captions' | 'blocks'>[],
  nameOf: (block: TimelineBlock) => string,
): Set<string> {
  const lanes = new Set<string>();
  for (const track of tracks) {
    if (track.text || track.captions) continue;
    const blocks = track.blocks.filter((b) => !b.cue && !b.generation);
    if (blocks.length < 2) continue;
    const name = nameOf(blocks[0]!);
    const file = fileOf(blocks[0]!.src);
    if (!file || blocks.some((b) => b.words != null || fileOf(b.src) !== file || nameOf(b) !== name)) continue;
    lanes.add(track.lane);
  }
  return lanes;
}
