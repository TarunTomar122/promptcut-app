// @ts-check
/**
 * Sound effects from the edit itself, only when the person asks: the moments in the timeline that want a sound (a
 * picture, card or title coming on, a punch-in, a clip starting to move) and a sparse cue sheet for them, one fitting
 * sound per moment, varied. Pure: the timeline in, the cues out; sound-actions `autoSfx` places them.
 */
import { clipKind } from 'promptcut/kernel/media-kind';

/** @typedef {'appear' | 'card' | 'broll' | 'punch' | 'motion'} MomentType */
/** @typedef {{ at: number, type: MomentType, kind: import('./sfx-listen.mjs').SfxKind, weight: number, clip: string, pan?: number }} Moment */
/** @typedef {{ id?: string, src?: string, at?: number, time?: [number, number], speed?: number, style?: string, disabled?: boolean, attrs?: Record<string, string> }} Clip */
/** @typedef {{ clips?: Clip[], hidden?: boolean, captions?: unknown, attrs?: Record<string, string> }} Track */

/** How sparse: seconds between two effects at least; effects in any 30 seconds at most; one per this many seconds on average at most. */
export const SPARSE = Object.freeze({ gap: 2.5, per30: 4, every: 6, cluster: 0.6, opening: 0.2 });

const KIND_OF = /** @type {Record<MomentType, import('./sfx-listen.mjs').SfxKind>} */ ({ card: 'pop', appear: 'pop', broll: 'whoosh', punch: 'hit', motion: 'whoosh' });
const WEIGHT = /** @type {Record<MomentType, number>} */ ({ card: 4, appear: 3, broll: 3, motion: 2, punch: 1 });

const length = (/** @type {Clip} */ clip) => (Array.isArray(clip.time) ? (clip.time[1] - clip.time[0]) / (clip.speed || 1) : null);
const declarations = (/** @type {string | undefined} */ style) => Object.fromEntries((style ?? '').split(';').map((part) => {
  const at = part.indexOf(':');
  return at < 0 ? null : [part.slice(0, at).trim().toLowerCase(), part.slice(at + 1).trim()];
}).filter((x) => x != null));
const px = (/** @type {string | undefined} */ value) => (value && /^-?[\d.]+px$/.test(value) ? Number.parseFloat(value) : null);
/** How wide a clip is drawn: its box's, else its style's width; null when it fills the stage. @param {Clip & { box?: { w?: number } }} clip */
const widthOf = (clip) => (Number.isFinite(clip.box?.w) ? Number(clip.box?.w) : px(declarations(clip.style).width));

/**
 * The moments in a timeline that want a sound. The main picture (the video file that fills most of the film: the
 * talking head) gives only its punch-ins: a cut inside it, a jump cut, wants none. Every other picture coming on is a
 * moment: a page or a still (a card, a title, a sticker) pops, a video cutaway comes with a whoosh. A clip that starts
 * with a motion of its own (a CSS animation) whooshes. Caption tracks, hidden tracks, effects' own tracks and
 * switched-off clips give none.
 * @param {Track[]} tracks @param {{ stage?: { w?: number, h?: number } }} [film] @returns {Moment[]}
 */
export function findMoments(tracks, { stage } = {}) {
  const visual = [];
  for (const [index, track] of tracks.entries()) {
    if (track.hidden || track.captions) continue;
    for (const clip of track.clips ?? []) {
      const kind = clipKind(clip.src);
      if (clip.disabled || !kind || kind === 'sound' || /** @type {any} */ (clip).sound === true) continue;
      visual.push({ clip, kind, index, at: clip.at ?? 0 });
    }
  }
  /* the main picture: the video that covers most of the film */
  const cover = new Map();
  for (const row of visual) if (row.kind === 'video') cover.set(row.clip.src, (cover.get(row.clip.src) ?? 0) + (length(row.clip) ?? 0));
  const main = [...cover.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  /** @type {Moment[]} */
  const moments = [];
  const byTrack = Map.groupBy(visual.filter((row) => row.clip.src === main), (row) => row.index);
  for (const rows of byTrack.values()) {
    rows.sort((a, b) => a.at - b.at);
    for (let i = 1; i < rows.length; i++) {
      const before = rows[i - 1], now = rows[i];
      const end = before.at + (length(before.clip) ?? 0);
      if (Math.abs(end - now.at) > 0.05) continue;
      const widthBefore = widthOf(before.clip) ?? stage?.w ?? 0;
      const widthNow = widthOf(now.clip) ?? stage?.w ?? 0;
      if (widthNow > widthBefore * 1.04) moments.push({ at: now.at, type: 'punch', kind: KIND_OF.punch, weight: WEIGHT.punch, clip: String(now.clip.id) });
    }
  }
  for (const row of visual) {
    if (row.clip.src === main) continue;
    const type = row.kind === 'video' ? 'broll' : row.kind === 'page' ? 'card' : 'appear';
    moments.push({ at: row.at, type, kind: KIND_OF[type], weight: WEIGHT[type], clip: String(row.clip.id) });
  }
  for (const row of visual) {
    const animation = declarations(row.clip.style).animation ?? declarations(row.clip.style)['animation-name'];
    if (!animation || /\bfade|opacity\b/i.test(animation)) continue;
    moments.push({ at: row.at, type: 'motion', kind: KIND_OF.motion, weight: WEIGHT.motion, clip: String(row.clip.id) });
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
    const near = kept.filter((k) => Math.abs(k.at - best.at) < 30).map((k) => k.at).concat(best.at).sort((a, b) => a - b);
    let crowded = false;
    for (let i = 0; i < near.length; i++) if (near.filter((at) => at >= near[i] && at - near[i] < 30).length > r.per30) crowded = true;
    if (crowded) continue;
    kept.push(best);
  }
  return kept.sort((a, b) => a.at - b.at);
}

/** What else may stand in for a kind when the library has none of it. */
const STAND_IN = /** @type {Record<string, import('./sfx-listen.mjs').SfxKind[]>} */ ({
  pop: ['pop', 'chime'], hit: ['hit', 'pop'], whoosh: ['whoosh', 'riser'], riser: ['riser', 'whoosh'], click: ['click'], chime: ['chime', 'pop'],
});

/**
 * One sound for each moment: one that fits the moment's kind and is fit to use, varied: never the one just used, never
 * one used less than 3 seconds before, the least used first, then the person's own, then the best heard. A moment with
 * nothing fitting is left out (`skipped`).
 * @param {Moment[]} moments
 * @param {{ id: string, kind: string, problem: string | null, score: number, local?: boolean, shutter?: boolean }[]} sounds
 * @param {{ id: string, at: number }[]} [existing] effects already on the film
 */
export function chooseSounds(moments, sounds, existing = []) {
  const usable = sounds.filter((s) => !s.problem && !s.shutter);
  const used = new Map();
  for (const e of existing) used.set(e.id, (used.get(e.id) ?? 0) + 1);
  const placed = [...existing].sort((a, b) => a.at - b.at);
  const cues = [], skipped = [];
  for (const moment of moments) {
    const before = placed.filter((p) => p.at <= moment.at).at(-1);
    const after = placed.find((p) => p.at > moment.at);
    const tooSoon = (/** @type {string} */ id) => placed.some((p) => p.id === id && Math.abs(p.at - moment.at) < 3);
    let pick = null;
    for (const kind of STAND_IN[moment.kind] ?? [moment.kind]) {
      const fits = usable.filter((s) => s.kind === kind && s.id !== before?.id && s.id !== after?.id && !tooSoon(s.id))
        .sort((a, b) => (used.get(a.id) ?? 0) - (used.get(b.id) ?? 0) || Number(Boolean(b.local)) - Number(Boolean(a.local)) || b.score - a.score || a.id.localeCompare(b.id));
      if (fits.length) { pick = fits[0]; break; }
    }
    if (!pick) { skipped.push({ at: moment.at, type: moment.type, why: `no ${moment.kind} sound to use` }); continue; }
    used.set(pick.id, (used.get(pick.id) ?? 0) + 1);
    placed.push({ id: pick.id, at: moment.at });
    placed.sort((a, b) => a.at - b.at);
    cues.push({ id: pick.id, at: moment.at, for: moment.type, ...(moment.pan ? { pan: moment.pan } : {}) });
  }
  return { cues, skipped };
}
