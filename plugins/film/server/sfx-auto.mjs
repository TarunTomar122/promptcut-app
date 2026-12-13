// @ts-check
/**
 * Sound effects from the edit itself, only when the person asks, placed the way edited videos use them: on graphics
 * (a card, a title, a picture popping on over the speaker, one sliding in), not on cuts. A cutaway to B-roll, a jump
 * cut and a punch-in are cuts: the voice carries on over them, and a whoosh on each one is the plainest sign of an
 * amateur edit. Few, and the same few sounds all through (one pop, one whoosh), so they read as the video's own,
 * never a different sound each time. Pure: the timeline in, the cues out; sound-actions `autoSfx` places them.
 */
import { clipKind } from 'promptcut/kernel/media-kind';
import { declarations } from '../lib/film-doc.mjs';
import { REUSE } from './sound-dsp.mjs';

/** @typedef {'appear' | 'card' | 'motion'} MomentType */
/** @typedef {{ at: number, type: MomentType, kind: import('./sfx-listen.mjs').SfxKind, weight: number, clip: string }} Moment */
/** @typedef {{ id?: string, src?: string, at?: number, time?: [number, number], speed?: number, style?: string, disabled?: boolean, attrs?: Record<string, string> }} Clip */
/** @typedef {{ clips?: Clip[], hidden?: boolean, captions?: unknown, attrs?: Record<string, string> }} Track */

/** How sparse: seconds between two effects at least (the same sound may come back after REUSE); effects in any 30
 * seconds at most; one per this many seconds on average at most. */
export const SPARSE = Object.freeze({ gap: 8, per30: 3, every: 15, cluster: 0.6, opening: 0.2 });

const KIND_OF = /** @type {Record<MomentType, import('./sfx-listen.mjs').SfxKind>} */ ({ card: 'pop', appear: 'pop', motion: 'whoosh' });
const WEIGHT = /** @type {Record<MomentType, number>} */ ({ card: 4, motion: 3, appear: 2 });

const styleOf = (/** @type {Clip} */ clip) => Object.fromEntries(declarations(clip.style ?? ''));
const px = (/** @type {string | undefined} */ value) => (value && /^-?[\d.]+px$/.test(value) ? Number.parseFloat(value) : null);
/** How wide a clip is drawn: its box's, else its style's width; null when it fills the stage. @param {Clip & { box?: { w?: number } }} clip */
const widthOf = (clip) => (Number.isFinite(clip.box?.w) ? Number(clip.box?.w) : px(styleOf(clip).width));

/**
 * The moments in a timeline that want a sound: a graphic coming on. A page (a card, a title) or a still drawn over the
 * picture (a screenshot, a sticker) pops; one that slides or flies in (a CSS animation, not a fade) whooshes. A still
 * that fills the frame is a cutaway, and video gives none: the main picture's cuts and punch-ins, and cutaways to other
 * footage, are cuts the voice carries over. Caption tracks, hidden tracks, sounds, switched-off clips and a page laid
 * over the whole film (grain, a vignette) give none. `lengths`: each clip's length on the film.
 * @param {Track[]} tracks @param {{ stage?: { w?: number, h?: number }, lengths?: Map<string, number> }} [film] @returns {Moment[]}
 */
export function findMoments(tracks, { stage, lengths = new Map() } = {}) {
  const length = (/** @type {Clip} */ clip) => lengths.get(String(clip.id))
    ?? (Array.isArray(clip.time) && clip.time.length === 2 ? (clip.time[1] - clip.time[0]) / (clip.speed || 1) : 0);
  const visual = [];
  for (const [index, track] of tracks.entries()) {
    if (track.hidden || track.captions) continue;
    for (const clip of track.clips ?? []) {
      const kind = clipKind(clip.src);
      if (clip.disabled || !kind || kind === 'sound' || /** @type {any} */ (clip).sound === true) continue;
      visual.push({ clip, kind, index, at: clip.at ?? 0 });
    }
  }
  /** @type {Moment[]} */
  const moments = [];
  for (const row of visual) {
    if (row.kind === 'video') continue;
    /* a page over a long stretch of the film is a look on it (grain, a vignette), not a graphic coming on */
    if (row.kind === 'page' && length(row.clip) > 60) continue;
    /* a still that fills the frame is a cutaway like any other, a cut; one drawn over the speaker pops on */
    const width = widthOf(row.clip) ?? stage?.w ?? null;
    if (row.kind !== 'page' && (!width || !stage?.w || width >= stage.w * 0.85)) continue;
    const style = styleOf(row.clip);
    const animation = style.animation ?? style['animation-name'];
    /* moving in (a slide, a fly-in): a whoosh; a fade, a scale or no motion: it pops on */
    const moves = Boolean(animation) && /\b(slide|fly|swipe|sweep|whip|swoosh|enter-(left|right|top|bottom)|from-(left|right|top|bottom))/i.test(animation) && !/\bfade|opacity\b/i.test(animation);
    const type = moves ? 'motion' : row.kind === 'page' ? 'card' : 'appear';
    moments.push({ at: row.at, type, kind: KIND_OF[type], weight: WEIGHT[type], clip: String(row.clip.id) });
  }
  return moments.filter((m) => Number.isFinite(m.at)).sort((a, b) => a.at - b.at || b.weight - a.weight);
}

/**
 * A sparse cue sheet from the moments: moments closer than `cluster` seconds are one (the strongest kept), then the
 * strongest first, each kept only with `gap` seconds clear of the rest, at most `per30` in any 30 seconds and one per
 * `every` seconds of film; none in the opening `opening` seconds, none near an effect already there (`taken`).
 * @param {Moment[]} moments @param {{ duration: number, taken?: number[] }} film @param {Partial<typeof SPARSE>} [rules]
 * @returns {Moment[]}
 */
export function sparseMoments(moments, { duration, taken = [] }, rules = {}) {
  const r = { ...SPARSE, ...rules };
  /** @type {{ first: number, best: Moment }[]} */
  const clusters = [];
  for (const m of moments.toSorted((a, b) => a.at - b.at)) {
    const last = clusters.at(-1);
    if (last && m.at - last.first <= r.cluster) { if (m.weight > last.best.weight) last.best = m; }
    else clusters.push({ first: m.at, best: m });
  }
  const budget = Math.max(1, Math.floor(duration / r.every));
  const kept = [];
  for (const { best } of clusters.toSorted((a, b) => b.best.weight - a.best.weight || a.best.at - b.best.at)) {
    if (kept.length >= budget) break;
    if (best.at < r.opening || best.at >= duration - 0.05) continue;
    if ([...kept.map((k) => k.at), ...taken].some((at) => Math.abs(at - best.at) < r.gap)) continue;
    /* the effects already there count in the window too, as the cue check counts them */
    const near = [...kept.map((k) => k.at), ...taken].filter((at) => Math.abs(at - best.at) < 30).concat(best.at).sort((a, b) => a - b);
    let crowded = false;
    for (let i = 0; i < near.length; i++) if (near.filter((at) => at >= near[i] && at - near[i] < 30).length > r.per30) crowded = true;
    if (crowded) continue;
    kept.push(best);
  }
  return kept.sort((a, b) => a.at - b.at);
}

/**
 * The sounds for the moments: one sound per kind for the whole film (one pop, one whoosh), the same each time, as an
 * editor's are. Of the moment's kind and fit to use: one the film has already for that kind if any, else the best:
 * one whose name says what it is, then the person's own, then the best heard. A second of the kind only where the
 * first was just used (less than REUSE seconds before or after). A moment with nothing fitting is left out (`skipped`).
 * @param {Moment[]} moments
 * @param {{ id: string, kind: string, problem: string | null, score: number, named?: boolean, local?: boolean, shutter?: boolean }[]} sounds
 * @param {{ id: string, at: number }[]} [existing] effects already on the film
 */
export function chooseSounds(moments, sounds, existing = []) {
  const usable = sounds.filter((s) => !s.problem && !s.shutter);
  const onFilm = new Set(existing.map((e) => e.id));
  const rank = (/** @type {string} */ kind) => usable.filter((s) => s.kind === kind)
    .sort((a, b) => Number(onFilm.has(b.id)) - Number(onFilm.has(a.id)) || Number(Boolean(b.named)) - Number(Boolean(a.named))
      || Number(Boolean(b.local)) - Number(Boolean(a.local)) || b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, 2);
  /** @type {Map<string, ReturnType<typeof rank>>} */
  const palette = new Map();
  const placed = [...existing];
  const cues = [], skipped = [];
  for (const moment of moments) {
    let options = palette.get(moment.kind);
    if (!options) { options = rank(moment.kind); palette.set(moment.kind, options); }
    const near = (/** @type {string} */ id) => placed.some((p) => p.id === id && Math.abs(p.at - moment.at) < REUSE);
    const pick = options.find((s) => !near(s.id));
    if (!pick) { skipped.push({ at: moment.at, type: moment.type, why: `no ${moment.kind} sound to use` }); continue; }
    placed.push({ id: pick.id, at: moment.at });
    cues.push({ id: pick.id, at: moment.at, for: moment.type });
  }
  return { cues, skipped };
}
