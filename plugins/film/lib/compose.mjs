// @ts-check
/**
 * A film composed by ffmpeg where it is what an editor composes, its pages drawn by the browser only when they change.
 *
 * A browser draws every frame of a film and each is taken as a picture: right for pages, which only a browser draws,
 * and many times slower than it need be for footage and stills, which an editor (CapCut, Premiere) composes on the
 * graphics chip. A film of phone clips under a title and subtitles is mostly footage: drawn in a browser at 4K it came
 * to 3 to 6 frames a second; composed here it is about 60 with the chip's encoder. So each frame's pictures are looked
 * at, the top one down. Footage and stills are composed here when their clip is what an editor does with one: placed
 * in a box, fitted (cover, contain, fill) at a position, colored by CSS filters that change each pixel by its color
 * alone, nothing else (no rounded corner, no mask, no blend, no fade, no 3D, no animation). Their colors are the ones
 * the browser shows them in, learned from it (browser-color.mjs): an iPhone's HDR, a filter, as the page shows them.
 * Pages and captions over them are drawn by the film's page with every composed clip off, on nothing: a picture with
 * alpha, laid over. A page whose document has not changed since the last frame (its markup, its styles, nothing that
 * moves by itself in it) is the same picture, so a title that stands for four seconds is drawn once, not 240 times.
 *
 * What goes this way is decided before anything is drawn (`composeRuns`): a frame where anything else is on (a page
 * under footage, a clip with an effect) is drawn in the browser, and so is a stretch whose pages change so often that
 * drawing them alone costs more than drawing the frames. Then by the picture (`composeChecked`): for each way a clip is
 * composed, a frame is drawn both ways and compared, so a look the rules did not think of keeps its clips in the
 * browser. The parts composed here join the parts a browser draws, encoded the same way (render.mjs).
 */
import { frameStack } from './frame-stack.mjs';
import { styleHasEffect } from 'promptcut/kernel/brand-compat';
import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { clipSpan, lutsOf, readFilmFile, srcHref } from './film-doc.mjs';
import { footageFrames, num } from './direct.mjs';
import { learnedLook, lookChain, lookFilter, lookKind, looksDir } from './browser-color.mjs';
import { hardwareDecoding } from 'promptcut/kernel/encoders';
import { hasAlpha } from 'promptcut/kernel/seekable';
import { eachLimited } from 'promptcut/kernel/server/clone';
import { ffmpegRate } from './rate.mjs';
import { ffmpeg, fileOf, hash, outDir } from './shared.mjs';

/**
 * @typedef {{ fps: number, num: number, den: number }} Rate a frame rate as rate.mjs has it
 * @typedef {import('./browser-color.mjs').Kind} Kind
 * @typedef {{ kind: 'pct' | 'px', v: number }} Offset one of object-position's two
 * @typedef {{ id: string, kind: 'video' | 'still' | 'page', track: number, order: number, at: number, end: number,
 *   file: string | null, from: number, speed: number, box: { x: number, y: number, w: number, h: number }, own: { w: number, h: number },
 *   fit: string, position: [Offset, Offset] | null, filter: string | null, why: string[], look: { kind: Kind, cube: string } | null,
 *   flip: boolean, zoom: number, busy: [number, number][] }} Layer
 *   a picture clip that is drawn; one that is composed here has a `look` (and no `why`). `flip`: mirrored; `zoom`: its
 *   CSS scale (its box is its rect, already scaled); `busy`: the film's seconds an animation or fade of it runs, when
 *   it is drawn in the browser
 * @typedef {{ stage: { w: number, h: number }, ground: string, layers: Layer[], captions?: number[] }} Film
 * @typedef {{ layer: Layer, first: number, frames: number, want: number }} Piece frames [first, first + frames) of a plan of one clip
 * @typedef {{ state: number, runs: [number, number][], at: number }} Picture the pages' picture over frames [from, to) of a plan, drawn at the film's frame `at`
 * @typedef {{ frames: number, pieces: Piece[], pictures: Picture[] }} Plan
 */

/** What the drawing of a frame costs, by its size in megapixels: a browser's (seek and take a picture), a picture of
    the pages (the same, and alpha), and a frame composed here. Measured at 2160 × 3840 on an M5: 280, 300, 15 ms. */
const COST = { browser: 34, picture: 36, composed: 2 };
/** A stretch is composed when that costs less than this share of drawing it. */
const WORTH = 0.8;
/** Changing how a way is composed or checked forgets the ways found alike before. */
const CHECKS = 5;

/**
 * The film's page's clips as its CSS leaves them, in the page: each one's box, fit, filter and what else it does.
 * `how`: true, or `{ translate: true }`, takes a held translate as a held scale is taken; `{ fps }` also reads a
 * video where it moves or fades, at each frame of that rate (`moves`: [frame, x, y, w, h, opacity, zoom, flip], or
 * null when more of it changes there than its box and how clear it is). `how.effects`: the properties that switch a
 * video's own effects on ([name, the least value that does]): a clip one computes on says `effect` in its `why`.
 */
export const pageLayers = (/** @type {any} */ how = false) => {
  const allowTranslation = how === true || Boolean(how?.translate);
  const fps = Number(how?.fps) || 0;
  /** @type {[string, number][]} the properties that switch a video's own effects on, each with the least that does */
  const effects = Array.isArray(how?.effects) ? how.effects : [];
  const E = /** @type {any} */ (window).__filmEditor;
  const spans = new Map(/** @type {any} */ (window).__filmSpans().map((/** @type {any} */ s) => [s.id, s]));
  const flat = (/** @type {string} */ v) => !v || v === 'none' || v === 'normal' || v === 'auto';
  const body = getComputedStyle(document.body);
  /** @type {any[]} */
  const layers = [];
  E.stage.clips().forEach((/** @type {any} */ c, /** @type {number} */ order) => {
    if (c.kind === 'sound' || !c.el || c.hidden || c.disabled || c.missing) return;
    /* a video not mounted yet is a <pc-frame> in its place (host.mjs folderFiles), which CSS written for `video` does
       not reach (the host's own object-fit: contain, for one): it is read as the video it becomes, without its file */
    const held = c.el.localName === 'pc-frame' ? /** @type {HTMLElement} */ (c.el) : null;
    const el = /** @type {HTMLElement} */ (held ? document.createElement('video') : c.el);
    if (held) { for (const attr of held.attributes) if (attr.name !== 'src') el.setAttributeNode(/** @type {Attr} */ (attr.cloneNode())); held.replaceWith(el); }
    /* a clip not on draws no filter (the host's rule, host.mjs): it is read as it is when on */
    const was = el.style.visibility;
    el.style.visibility = 'visible';
    /* its animations and fades, each running over a stretch of its own clock (hold() in timeline.mjs plays them at
       t − at): it is drawn in the browser while one runs (`busy`), and read where none does, held there, as it stays */
    const css = getComputedStyle(el);
    const span = spans.get(c.id);
    const length = Math.max(0, Number(span?.end) - Number(span?.at)) || Number(c.span?.length) || 0;
    /** @type {[number, number][]} */
    const runs = [];
    let endless = false;
    const list = (/** @type {string} */ v) => v.split(',').map((x) => x.trim());
    const secs = (/** @type {string} */ v) => list(v).map((x) => (x.endsWith('ms') ? parseFloat(x) / 1000 : parseFloat(x)) || 0);
    const delays = secs(css.animationDelay), durations = secs(css.animationDuration);
    const counts = list(css.animationIterationCount).map((x) => (x === 'infinite' ? Infinity : parseFloat(x)));
    /* those it plays now and those held before (one past its end without a fill is no longer the element's) */
    const live = [...new Set([...(c.anims ?? []), ...el.getAnimations()])].filter((a) => a.playState !== 'idle' && a.effect?.target === el);
    /* Agents often hold a flip or zoom for the whole shot with identical keyframes.
       Only a single replace-mode scale with explicit endpoints and both fills is
       constant here. Leave partial fills, motion, fades and other properties alone. */
    const names = list(css.animationName);
    const heldScale = (() => {
      if (live.length !== 1 || names.length !== 1 || live[0].animationName !== names[0]) return false;
      const effect = live[0].effect;
      const timing = effect.getTiming();
      if (timing.fill !== 'both' || timing.iterations !== 1 || effect.composite !== 'replace') return false;
      const frames = effect.getKeyframes();
      const value = frames[0]?.scale;
      if (!value || !/^-?[\d.]+(?: [\d.]+)?$/.test(value) || frames[0].offset !== 0 || frames.at(-1)?.offset !== 1) return false;
      return frames.every((/** @type {any} */ f) => f.scale === value && f.translate === frames[0].translate && ['auto', 'replace'].includes(f.composite)
        && Object.keys(f).every((key) => (allowTranslation && key === 'translate') || ['scale', 'offset', 'computedOffset', 'easing', 'composite'].includes(key)));
    })();
    names.forEach((name, i) => {
      if (name === 'none' || heldScale) return;
      const d = delays[i % delays.length], active = durations[i % durations.length] * counts[i % counts.length];
      if (!Number.isFinite(active)) endless = true; else if (active >= 0) runs.push([d, d + active]);
    });
    if (!heldScale) for (const a of live) {
      const d = Number(a.effect?.getTiming().delay) / 1000 || 0, active = Number(a.effect?.getComputedTiming().activeDuration) / 1000;
      if (!Number.isFinite(active)) endless = true; else if (active >= 0) runs.push([d, d + active]);
    }
    if (c.fade && length > 0) {
      if (c.fade[0] > 0) runs.push([0, c.fade[0]]);
      if (c.fade[1] > 0) runs.push([length - c.fade[1], length]);
    }
    /* a little either side: a frame's own time is worked out in floats (t − at) */
    const EPS = 0.002;
    /** @type {[number, number][]} */
    let busy = runs.map(([x, y]) => /** @type {[number, number]} */ ([Math.max(0, x - EPS), Math.min(length, y + EPS)])).filter(([x, y]) => y > x);
    /* the stretches where nothing runs, cut where anything starts or ends: one that takes no time (a jump, at its
       delay) changes the clip there, so the stretches either side of it are read apart */
    const points = [...new Set([0, length, ...runs.flat()].filter((t) => t >= 0 && t <= length))].sort((p, q) => p - q);
    /** @type {[number, number][]} */
    const gaps = [];
    for (let i = 1; i < points.length; i++) {
      const mid = (points[i - 1] + points[i]) / 2;
      if (busy.some(([x, y]) => mid >= x && mid < y)) continue;
      /* a stretch too short to read is drawn */
      if (points[i] - points[i - 1] > 2 * EPS) gaps.push([points[i - 1], points[i]]); else busy.push([points[i - 1], points[i]]);
    }
    gaps.sort((p, q) => (q[1] - q[0]) - (p[1] - p[0]));
    const times = live.map((a) => a.currentTime);
    const at = (/** @type {number} */ local) => { for (const a of live) a.currentTime = local * 1000; };
    /* an effect of its own switched on by any rule (a class, not only its own style), its settings as they compute:
       at any moment it is read, or by an animation of its own that names one (on later, where it is not read) */
    const settings = effects.flatMap(([name]) => [name, name.replace(/^--pc-/, '--of-')]);
    const effectNow = () => effects.some(([name, least]) => Math.abs(parseFloat(css.getPropertyValue(name) || css.getPropertyValue(name.replace(/^--pc-/, '--of-')))) >= least);
    let effect = settings.length > 0 && live.some((a) => (a.effect?.getKeyframes?.() ?? []).some((/** @type {any} */ f) => settings.some((name) => name in f)));
    /* all of it ffmpeg goes by, at a moment of its clock */
    const read = () => {
      if (!effect && settings.length) effect = effectNow();
      const k = getComputedStyle(el), b = el.getBoundingClientRect();
      return { rect: [b.x, b.y, b.width, b.height], transform: k.transform, scale: k.scale, translate: k.translate, rotate: k.rotate,
        opacity: c.faded && c.base != null ? Number(c.base) : Number(k.opacity), blend: k.mixBlendMode, clip: k.clipPath, mask: k.maskImage,
        shadow: k.boxShadow, outline: k.outlineStyle === 'none' ? 0 : parseFloat(k.outlineWidth) || 0, backdrop: k.backdropFilter, view: k.getPropertyValue('object-view-box'), filter: k.filter, fit: k.objectFit,
        position: k.objectPosition, background: k.backgroundColor, backgroundImage: k.backgroundImage, visibility: k.visibility,
        edges: [k.borderTopLeftRadius, k.borderTopRightRadius, k.borderBottomLeftRadius, k.borderBottomRightRadius, k.borderTopWidth, k.borderRightWidth,
          k.borderBottomWidth, k.borderLeftWidth, k.paddingTop, k.paddingRight, k.paddingBottom, k.paddingLeft].map(parseFloat) };
    };
    /* read where nothing runs, the longest such stretch; one that shows otherwise is drawn too. None: all of it is */
    let now;
    if (!gaps.length || endless) { now = read(); busy = [[0, length]]; } else {
      at((gaps[0][0] + gaps[0][1]) / 2);
      now = read();
      const kept = JSON.stringify(now);
      for (const g of gaps.slice(1)) { at((g[0] + g[1]) / 2); if (JSON.stringify(read()) !== kept) busy.push(g); }
    }
    /* placed and sized alike on both axes, mirrored or not, never turned: the box it lands in is its rect */
    const shape = (/** @type {ReturnType<typeof read>} */ r) => {
      const m = r.transform === 'none' ? null : new DOMMatrix(r.transform);
      const square = !m || (m.is2D && Math.abs(m.b) < 1e-6 && Math.abs(m.c) < 1e-6 && m.d > 0 && Math.abs(Math.abs(m.a) - m.d) < 1e-6);
      const [sx = 1, sy = sx, sz = 1] = flat(r.scale) ? [] : r.scale.split(/\s+/).map(Number);
      const even = sy > 0 && Math.abs(Math.abs(sx) - sy) < 1e-6 && sz === 1;
      const lifted = !flat(r.translate) && Number.parseFloat(r.translate.split(/\s+/)[2] ?? '0') !== 0;
      return { m, square, sx, even, lifted, flip: (!!m && m.a < 0) !== (sx < 0), zoom: (m ? m.d : 1) * Math.abs(sx) };
    };
    /* where it moves or fades, what it is at each of the output's frames there (its animations held at that frame's
       own time, as hold() in timeline.mjs holds them): told when its box and how clear it is are all that change */
    /** @type {number[][] | null} */
    let moves = null;
    if (fps > 0 && c.kind === 'video' && busy.length && span && !(c.faded && live.length)) {
      const rest = (/** @type {ReturnType<typeof read>} */ r) => JSON.stringify({ ...r, rect: 0, transform: 0, scale: 0, translate: 0, opacity: 0 });
      const kept = rest(now), seen = new Set();
      moves = [];
      sampling: for (const [x, y] of busy) {
        for (let f = Math.max(0, Math.ceil((span.at + x) * fps - 1e-6)); f / fps <= span.at + y + 1e-6; f++) {
          if (seen.has(f) || f / fps < span.at || f / fps >= span.end) continue;
          seen.add(f);
          at(f / fps - span.at);
          const r = read(), k = shape(r);
          if (rest(r) !== kept || !k.square || !k.even || k.lifted || !flat(r.rotate)) { moves = null; break sampling; }
          moves.push([f, ...r.rect, r.opacity, k.zoom, k.flip ? 1 : 0]);
        }
      }
    }
    live.forEach((a, i) => { if (times[i] != null) a.currentTime = times[i]; });
    const { m, square, sx, even, lifted } = shape(now);
    /* a background shows where the picture leaves room in its box: none for a video covering or filling it from a
       position in its own box (a share of 0 to 100%) */
    const fills = c.kind === 'video' && ['cover', 'fill'].includes(now.fit)
      && now.position.split(/\s+/).every((/** @type {string} */ v) => /%$/.test(v) && parseFloat(v) >= 0 && parseFloat(v) <= 100);
    const why = [
      now.opacity !== 1 && 'opacity', !flat(now.blend) && 'blend', !flat(now.clip) && 'clip-path', !flat(now.mask) && 'mask',
      !square && 'transform', !flat(now.rotate) && 'rotate', !even && 'scale',
      lifted && 'translate', !flat(now.shadow) && 'shadow', now.outline > 0 && 'outline', !flat(now.backdrop) && 'backdrop-filter',
      /* a part of the picture shown (a crop, as the edit's zoom writes it): not a box ffmpeg fits the whole picture to */
      !flat(now.view) && 'object-view-box',
      now.edges.some((v) => v !== 0) && 'border',
      (!['rgba(0, 0, 0, 0)', 'transparent'].includes(now.background) || !flat(now.backgroundImage)) && !fills && 'background',
      /* hidden where nothing runs (an animation of its visibility): drawn */
      now.visibility !== 'visible' && 'visibility',
      c.anim && 'moving picture',
      effect && 'effect',
    ].filter(Boolean);
    const r = { x: now.rect[0], y: now.rect[1], width: now.rect[2], height: now.rect[3] };
    layers.push({ id: c.id, kind: c.kind, track: c.track, order, src: c.src, at: span?.at, end: span?.end, native: span?.native ?? null, w: span?.w ?? 0, h: span?.h ?? 0,
      rect: [r.x, r.y, r.width, r.height], fit: now.fit, position: now.position, view: flat(now.view) ? '' : now.view, filter: now.filter, style: String(c.row?.style ?? ''), why,
      flip: (!!m && m.a < 0) !== (sx < 0), zoom: (m ? m.d : 1) * Math.abs(sx), busy,
      opacity: now.opacity, fade: c.fade ?? null, length, ...(fps > 0 ? { moves } : {}) });
    el.style.visibility = was;
    if (held) el.replaceWith(held);
  });
  return { ground: body.backgroundColor, picture: body.backgroundImage, depth: body.perspective, layers };
};

/** object-position as CSS computes it: two offsets, each a share of the room left or pixels; null for anything else. @param {string} css @returns {[Offset, Offset] | null} */
export function positionOf(css) {
  const parts = String(css).trim().split(/\s+/);
  if (parts.length !== 2) return null;
  const one = (/** @type {string} */ p) => (/^-?[\d.]+%$/.test(p) ? { kind: /** @type {const} */ ('pct'), v: parseFloat(p) / 100 }
    : /^-?[\d.]+px$/.test(p) ? { kind: /** @type {const} */ ('px'), v: parseFloat(p) } : null);
  const x = one(parts[0]), y = one(parts[1]);
  return x && y ? [x, y] : null;
}

/** What ffprobe says of a file's picture, null when it has none, undefined on a failed probe. @param {string} file @returns {Promise<Record<string, any> | null | undefined>} */
export function probed(file) {
  return new Promise((done) => {
    execFile('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries',
      'stream=codec_name,pix_fmt,width,height,start_time,sample_aspect_ratio,field_order,color_space,color_transfer,color_primaries,color_range,view_ids_available:stream_tags=alpha_mode:format=start_time', '-of', 'json', file],
    { windowsHide: true, timeout: 20_000 }, (error, stdout) => {
      /* `file_start`: where the file's own clock starts (its earliest stream: sound that begins before the picture) */
      try {
        const got = error ? undefined : JSON.parse(String(stdout));
        const stream = got?.streams?.[0] ?? null;
        done(error ? undefined : stream && { ...stream, file_start: got.format?.start_time });
      } catch { done(undefined); }
    });
  });
}

/**
 * The film's pictures as its page has them, each one composed here or said why not (`why`); null when the film is
 * drawn in the browser whole (a camera in 3D, a picture behind the stage, a page that is not a film's).
 * @param {{ page: import('playwright-core').Page }} film the film's page, ready
 * @param {{ root: string, entry: string, browser: import('playwright-core').Browser, renderer?: string, timeline?: string,
 *   graded?: (file: string, luts: string[], time: number[] | null) => { file: string, from: number } | null }} how
 *   `timeline`: the film.html the page was served (a host's edit, as render's `timeline`), else the one on disk
 * @returns {Promise<Film | null>}
 */
export async function composeLayers(film, { root, entry, browser, renderer = '', timeline, graded }) {
  const doc = readFilmFile(timeline ?? readFileSync(join(root, decodeURI(entry)), 'utf8')).doc;
  const facts = doc && await film.page.evaluate(pageLayers, false).catch(() => null);
  if (!doc || !facts || facts.depth !== 'none' || facts.picture !== 'none') return null;
  const rgb = /^rgba?\((\d+), (\d+), (\d+)(?:, 1)?\)$/.exec(facts.ground);
  const ground = rgb ? `0x${rgb.slice(1, 4).map((n) => Number(n).toString(16).padStart(2, '0')).join('')}` : facts.ground === 'rgba(0, 0, 0, 0)' ? '0x000000' : null;
  if (!ground) return null;
  /** @type {Map<string, any>} */
  const rows = new Map(doc.tracks.flatMap((t) => t.clips.map((c) => [c.id, c])));
  /* Inspect each actual file once per render, including graded copies and
     stills. A long timeline must not spawn a process for every cut at once. */
  /** @type {Map<string, Record<string, any> | null | undefined>} */
  const streams = new Map();
  /** @type {Map<string, {file: string, from: number} | null>} */
  const copies = new Map();
  for (const f of facts.layers) {
    if (f.kind === 'page') continue;
    const row = rows.get(f.id);
    if (!row || /^[a-z][a-z0-9+.-]*:|^\/\//i.test(row.src)) continue;
    try {
      const file = fileOf(root, entry, srcHref(row.src));
      if (!existsSync(file)) continue;
      streams.set(file, null);
      if (f.kind !== 'video' || row.reverse) continue;
      const luts = lutsOf(row);
      if (!luts.length) continue;
      copies.set(f.id, null);
      const copy = graded?.(file, luts.map((lut) => fileOf(root, entry, srcHref(lut))), row.time?.length === 2 ? row.time : null);
      if (copy) {
        copies.set(f.id, copy);
        streams.set(copy.file, null);
      }
    } catch { /* missing sources and missing grades handled per layer below */ }
  }
  await eachLimited([...streams.keys()], 6, async (file) => { streams.set(file, await probed(file)); });
  /** @type {Layer[]} */
  const layers = [];
  for (const f of facts.layers) {
    const row = rows.get(f.id);
    if (!row || !(f.end > f.at)) return null;
    /** @type {Layer['busy']} */
    const busy = f.busy ?? [];
    /** @type {Layer} */
    const layer = { id: f.id, kind: f.kind, track: f.track, order: f.order, at: f.at, end: f.end, file: null, from: 0, speed: 1,
      box: { x: f.rect[0], y: f.rect[1], w: f.rect[2], h: f.rect[3] }, own: { w: f.w, h: f.h }, fit: f.fit, position: positionOf(f.position),
      /* the mirror is read from the transform (flip): its variable is not an effect here */
      filter: lookFilter(f.filter), why: [...f.why, ...(styleHasEffect(f.style.replace(/--(?:pc|of)-flip-x\s*:[^;]*;?/g, '')) ? ['effect'] : [])], look: null,
      flip: !!f.flip, zoom: f.zoom > 0 ? f.zoom : 1, busy: busy.map(([a, b]) => [f.at + a, f.at + b]) };
    if (f.kind === 'page') { layers.push(layer); continue; }
    try { layer.file = fileOf(root, entry, srcHref(row.src)); } catch { layer.why.push('a file out of the folder'); }
    if (layer.file && (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(row.src) || !existsSync(layer.file))) { layer.why.push('a file not here'); layer.file = null; }
    let stream = null;
    if (f.kind === 'video' && layer.file) {
      stream = streams.get(layer.file);
      // A known audio-only MP4 draws nothing. A failed probe must never
      // silently remove a visible clip from a composited frame.
      if (stream === null) continue;
      if (!stream) { layer.why.push('a video not read'); layers.push(layer); continue; }
    }
    layers.push(layer);
    if (f.kind === 'video' && row.reverse) layer.why.push('reverse playback');
    if (layer.filter == null) layer.why.push('a filter that reads other pixels');
    if (!['cover', 'contain', 'fill'].includes(layer.fit)) layer.why.push(`object-fit: ${layer.fit}`);
    if (!layer.position) layer.why.push('object-position');
    if (!(layer.own.w > 0 && layer.own.h > 0)) layer.why.push('no size');
    if (layer.why.length || !layer.file) continue;
    if (f.kind === 'video') {
      const cut = clipSpan(row, f.native ?? NaN);
      layer.from = cut.from; layer.speed = cut.speed;
      if (lutsOf(row).length) {
        const copy = copies.get(f.id);
        if (!copy) { layer.why.push('a grade without its copy'); continue; }
        layer.file = copy.file;
        layer.from -= copy.from;
        stream = streams.get(copy.file);
        if (!stream) { layer.why.push('a grade not read'); continue; }
      }
      if (stream?.sample_aspect_ratio && !['1:1', '0:1', 'N/A'].includes(stream.sample_aspect_ratio)) { layer.why.push('pixels not square'); continue; }
      if (stream?.field_order && !['progressive', 'unknown'].includes(stream.field_order)) { layer.why.push('fields'); continue; }
      /* a video with an alpha (HEVC's, ProRes 4444) shows what is under it through its clear parts: drawn */
      if (stream && hasAlpha(stream)) { layer.why.push('a video with alpha'); continue; }
    } else {
      /* a still with an alpha shows what is under it through its clear parts: drawn by the browser */
      stream = streams.get(layer.file);
      if (!stream) { layer.why.push('a still not read'); continue; }
      if (/^(rgba|bgra|argb|abgr|ya|gbrap|yuva|pal8)/.test(String(stream.pix_fmt))) { layer.why.push('a still with alpha'); continue; }
    }
    const kind = f.kind === 'video' ? lookKind(stream) : lookKind(stream, 'image');
    if (!kind) { layer.why.push('a kind of picture not learned'); continue; }
    const cube = await learnedLook(browser, kind, /** @type {string} */ (layer.filter), { renderer });
    if (!cube) { layer.why.push('colors not learned'); continue; }
    layer.look = { kind, cube };
  }
  /* the tracks of captions: laid over all the footage composed, so none may be under a picture */
  return { stage: doc.stage, ground, layers, captions: doc.tracks.flatMap((t, i) => (t.captions && !t.hidden ? [i] : [])) };
}

/** The clips on at t, the top one first (the first track's; within a track, the later clip, painted over the earlier). @param {Film} film @param {number} t */
const onAt = (film, t) => film.layers.filter((l) => t >= l.at && t < l.end).sort(paintOrder);

/** @param {Layer} a @param {Layer} b */
function paintOrder(a, b) { return a.track - b.track || b.order - a.order; }

/**
 * Whether frame t is composed here: every picture on is composed, or is a page (or captions) over all of them.
 * @param {Film} film @param {number} t
 */
export function composable(film, t) {
  return canCompose(film, t, onAt(film, t));
}

/** @param {Film} film @param {number} t @param {Layer[]} on */
function canCompose(film, t, on) {
  let under = false;
  for (const l of on) {
    /* a page laid over the footage, as it is: not one that blends with it */
    if (l.kind === 'page') { if (under || l.why.includes('blend') || l.why.includes('backdrop-filter')) return false; continue; }
    if (!l.look || l.busy.some(([a, b]) => t >= a && t < b)) return false;
    /* captions are laid over every picture composed: a picture over a track of captions is drawn */
    if (film.captions?.some((track) => track > l.track)) return false;
    under = true;
  }
  return true;
}

/** The film's second a frame is asked at, as render asks it. @param {number} f @param {number} fps @param {number} duration */
const secondOf = (f, fps, duration) => Math.min(Math.max(0, f / fps), duration - 1e-4);

/** In the pages' page: each moment's pages and captions, as a number that is the same when their pictures are; null when something in them moves by itself. */
const pagesAt = async (/** @type {number[]} */ times) => {
  const W = /** @type {any} */ (window);
  /* cyrb53: a string as a 53-bit number */
  const digest = (/** @type {string} */ s) => {
    let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677); }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return 4294967296 * (2097151 & h2) + (h1 >>> 0);
  };
  /** An animation in its active stretch: between its delay and its end (one without an end is always). @param {Animation} a */
  const running = (a) => {
    const k = a.effect?.getComputedTiming(), delay = Number(a.effect?.getTiming().delay) || 0, local = Number(k?.localTime);
    return a.playState !== 'idle' && local >= delay && local < delay + Number(k?.activeDuration);
  };
  /** Where an animation that does not run now holds: its place in it, and what it holds (its keyframes may be set anew). @param {Animation} a */
  const held = (a) => {
    const k = a.effect?.getComputedTiming();
    return JSON.stringify([k?.progress ?? null, k?.currentIteration ?? null, /** @type {KeyframeEffect | null} */ (a.effect)?.getKeyframes?.() ?? null]);
  };
  /* A word timestamp changes the past/future classes, even for a plain
     subtitle. Compare one picture per cue when no style can see the change.
     Unknown styles or authored word highlights keep the full markup. */
  const plainWords = (() => {
    if (!document.querySelector('[data-film-captions]')) return false;
    try {
      const sheets = [...document.styleSheets, ...document.adoptedStyleSheets];
      return sheets.every((sheet) => [...sheet.cssRules].every((rule) =>
        !/past|future|class|@import|\\/i.test(rule.cssText)));
    } catch { return false; }
  })();
  const captionKeys = new Map();
  const captionKey = (/** @type {Element} */ el) => {
    const html = el.outerHTML;
    if (!plainWords || !html.includes('data-t=')) return html;
    if (!captionKeys.has(html)) {
      const copy = /** @type {Element} */ (el.cloneNode(true));
      for (const word of copy.querySelectorAll('[data-t]')) {
        word.classList.remove('past', 'future');
        if (!word.classList.length) word.removeAttribute('class');
      }
      captionKeys.set(html, copy.outerHTML);
    }
    return captionKeys.get(html);
  };
  /** @type {(number | null)[]} */
  const out = [];
  // With the footage off and no pages or word styling, a still cue can
  // only change when a cue enters or leaves. Recheck animations at each
  // boundary, including animations waiting for a delayed start.
  const stage = W.__filmEditor.stage;
  /** @type {number[] | undefined} */
  const edges = plainWords && stage.clips().every((/** @type {any} */ c) => c.hidden || c.kind === 'sound')
    ? stage.captionBoundaries?.() : undefined;
  const stillLayers = edges && [...document.querySelectorAll('[data-film-captions]')];
  let edge = 0, until = -Infinity;
  for (const t of times) {
    if (t < until) { out.push(out[out.length - 1]); continue; }
    W.filmHost?.time?.(t, 0);
    await W.film.frame(t, { sample: 0, samples: 1 });
    W.filmHost?.settle?.(t);
    let moving = false;
    const parts = [];
    for (const c of edges ? [] : stage.clips()) {
      if (c.kind !== 'page' || !c.el || c.el.style.visibility !== 'visible') continue;
      const own = getComputedStyle(c.el);
      parts.push(c.id, c.el.getAttribute('style') ?? '', own.opacity, own.transform, own.scale, own.translate, own.rotate, own.filter, own.clipPath, own.maskImage);
      /* its own animation running now (a fade, a crop wiping in): a picture of each moment */
      const anims = c.el.getAnimations();
      if (anims.some(running)) { moving = true; break; }
      for (const a of anims) parts.push(held(a));
      /** @type {Document | undefined} */
      const d = c.win?.document;
      if (!d) { moving = true; break; }
      parts.push(d.documentElement.outerHTML);
      if (d.querySelector('canvas, video, iframe, object, embed, animate, animateTransform, animateMotion, set')) moving = true;
      /* one running now is a picture of each moment; one waiting to start or held at its end (an entrance that
         stays) is the same picture all that time: where it is goes into the picture's number */
      else if (d.getAnimations?.().some(running)) moving = true;
      else for (const a of d.getAnimations?.() ?? []) parts.push(held(a));
      if (moving) break;
    }
    let animated = false;
    for (const el of stillLayers ?? document.querySelectorAll('[data-film-captions]')) {
      parts.push(captionKey(el));
      /* a cue's own animations (a word fading in): running, a picture of each moment; else where each one is */
      const anims = el.getAnimations({ subtree: true });
      if (anims.length) animated = true;
      if (anims.some(running)) { moving = true; break; }
      for (const a of anims) parts.push(held(a));
    }
    if (edges && !animated) {
      while (edge < edges.length && edges[edge] <= t) edge++;
      until = edges[edge] ?? Infinity;
    }
    out.push(moving ? null : parts.length ? digest(parts.join('\u0001')) : 0);
  }
  return out;
};

/**
 * The pictures of the film's pages over frames [f0, f1): for each frame, which picture it is (the same number, the
 * same picture; 0 none, nothing on but composed clips). Read from `pages` (a page of the film with every composed clip
 * off, see pagesAlone), where each frame's pages are drawn into their documents and those read, never painted: a
 * few milliseconds a frame. A frame whose pages move by themselves (a canvas, a video, an animation running) is a
 * picture of its own.
 * @param {{ page: import('playwright-core').Page }} pages @param {number} f0 @param {number} f1 @param {number} fps @param {number} duration
 * @returns {Promise<Int32Array>}
 */
export async function pageStates(pages, f0, f1, fps, duration) {
  const states = new Int32Array(f1 - f0);
  /** @type {Map<number, number>} */
  const seen = new Map([[0, 0]]);
  let next = 1;
  for (let a = f0; a < f1; a += 960) {
    const times = [];
    for (let f = a; f < Math.min(f1, a + 960); f++) times.push(secondOf(f, fps, duration));
    const got = await pages.page.evaluate(pagesAt, times);
    got.forEach((d, i) => {
      if (d == null) { states[a - f0 + i] = next++; return; }
      if (!seen.has(d)) seen.set(d, next++);
      states[a - f0 + i] = /** @type {number} */ (seen.get(d));
    });
  }
  return states;
}

/**
 * A page of the film that draws its pages and captions alone, on nothing: every video and still off (a frame where one
 * is on and not composed here is drawn whole).
 * @param {{ page: import('playwright-core').Page }} page a page of the film opened to be transparent
 */
export async function pagesAlone(page) {
  await page.page.addStyleTag({ content: 'html, body { background: transparent !important; }' });
  await page.page.evaluate(() => {
    for (const c of /** @type {any} */ (window).__filmEditor.stage.clips()) if (c.kind === 'video' || c.kind === 'still') c.hidden = true;
  });
}

/**
 * Frames [f0, f1) as runs, each composed here or drawn: where every frame can be composed and doing so costs less
 * (`states`: pageStates' over [f0, f1)). A run begins and ends `grid` frames (or a multiple) from f0, as render's
 * chunks do; a stretch shorter than `least` frames is drawn with what is around it. `pixels`: a frame's, as written;
 * `workers`: the browsers that would draw it.
 * @param {Film} film @param {Int32Array} states @param {number} f0 @param {number} f1 @param {number} fps @param {number} duration
 * @param {{ grid: number, least: number, pixels: number, workers: number }} how
 * @returns {{ a: number, b: number, composed: boolean }[]}
 */
export function composeRuns(film, states, f0, f1, fps, duration, { grid, least, pixels, workers }) {
  /** @type {{ a: number, b: number, composed: boolean }[]} */
  const runs = [];
  const put = (/** @type {number} */ a, /** @type {number} */ b, /** @type {boolean} */ composed) => {
    if (b <= a) return;
    const last = runs.at(-1);
    if (last && last.composed === composed) last.b = b;
    else runs.push({ a, b, composed });
  };
  const mp = pixels / 1e6;
  /** @type {Set<number>} the pages' pictures a stretch composed before needs: drawn once, for every stretch */
  const drawn = new Set();
  /* is a stretch worth composing: the pictures of its pages not drawn yet, drawn alone, and its frames composed,
     against its frames drawn */
  const worth = (/** @type {number} */ a, /** @type {number} */ b) => {
    const pictures = new Set();
    for (let f = a; f < b; f++) if (states[f - f0] && !drawn.has(states[f - f0])) pictures.add(states[f - f0]);
    const yes = pictures.size * COST.picture * mp + (b - a) * COST.composed * mp < WORTH * ((b - a) * COST.browser * mp) / Math.max(1, workers);
    if (yes) for (const p of pictures) drawn.add(p);
    return yes;
  };
  const layers = frameStack(film.layers, secondOf(f0, fps, duration), secondOf(f1 - 1, fps, duration), paintOrder);
  let at = f0;
  for (let f = f0; f <= f1; f++) {
    const t = secondOf(f, fps, duration);
    if (f < f1 && canCompose(film, t, layers(t))) continue;
    const a = f0 + Math.ceil((at - f0) / grid) * grid;
    const b = f === f1 ? f1 : f0 + Math.floor((f - f0) / grid) * grid;
    if (b - a >= least) {
      /* each grid's worth on its own: a stretch whose pages change on every frame is drawn, the rest composed */
      put(runs.at(-1)?.b ?? f0, a, false);
      for (let s = a; s < b; s += grid) put(s, Math.min(b, s + grid), worth(s, Math.min(b, s + grid)));
    }
    at = f + 1;
  }
  put(runs.at(-1)?.b ?? f0, f1, false);
  return runs;
}

/**
 * Frames [a, b) of the film as a plan: the pieces of each composed clip on in them, and the pages' pictures over them.
 * @param {Film} film @param {Int32Array} states pageStates' from frame `f0` @param {number} f0 @param {number} a @param {number} b
 * @param {number} fps @param {number} duration
 * @returns {Plan}
 */
export function composePlan(film, states, f0, a, b, fps, duration) {
  /** @type {Map<Layer, Piece>} */
  const pieces = new Map();
  /** @type {Map<number, Picture>} */
  const pictures = new Map();
  /** @type {{ state: number, first: number } | null} */
  let lit = null;
  const close = (/** @type {number} */ f) => {
    if (!lit) return;
    const p = pictures.get(lit.state) ?? { state: lit.state, runs: [], at: lit.first + a };
    p.runs.push([lit.first, f - a]);
    pictures.set(lit.state, p);
    lit = null;
  };
  const layers = frameStack(film.layers, secondOf(a, fps, duration), secondOf(b - 1, fps, duration), paintOrder);
  for (let f = a; f < b; f++) {
    const t = secondOf(f, fps, duration);
    for (const l of layers(t)) {
      if (l.kind === 'page') continue;
      const piece = pieces.get(l);
      if (piece && piece.first + piece.frames === f - a) { piece.frames++; continue; }
      if (piece) throw new Error(`clip "${l.id}" comes on twice in a part`);
      pieces.set(l, { layer: l, first: f - a, frames: 1, want: l.from + (t - l.at) * l.speed });
    }
    const state = states[f - f0];
    if (lit && lit.state !== state) close(f);
    if (state && !lit) lit = { state, first: f - a };
  }
  close(b);
  return { frames: b - a, pieces: [...pieces.values()], pictures: [...pictures.values()] };
}

/**
 * Where a clip's picture lands in output pixels: scaled to `w` × `h`, cropped to its box (`cw` × `ch` from `cx`,
 * `cy` of the scaled picture), laid at `x`, `y` of the stage. As CSS fits a picture in its box: cover fills it,
 * contain fits inside it, fill stretches to it; object-position sets where in the room left it sits.
 * @param {Layer} l @param {number} scale
 */
export function placed(l, scale) {
  const bw = l.box.w * scale, bh = l.box.h * scale;
  const k = l.fit === 'cover' ? Math.max(bw / l.own.w, bh / l.own.h) : Math.min(bw / l.own.w, bh / l.own.h);
  const w = l.fit === 'fill' ? Math.round(bw) : Math.max(1, Math.round(l.own.w * k));
  const h = l.fit === 'fill' ? Math.round(bh) : Math.max(1, Math.round(l.own.h * k));
  const [px, py] = /** @type {[Offset, Offset]} */ (l.position);
  const off = (/** @type {Offset} */ o, /** @type {number} */ room) => (o.kind === 'pct' ? room * o.v : o.v * scale * l.zoom);
  /* the picture's corner from the box's: negative where it overflows */
  const ox = Math.round(off(px, bw - w)), oy = Math.round(off(py, bh - h));
  const x0 = Math.round(l.box.x * scale), y0 = Math.round(l.box.y * scale);
  /* the part inside the box */
  const cx = Math.max(0, -ox), cy = Math.max(0, -oy);
  const cw = Math.min(w - cx, Math.round(bw) - Math.max(0, ox)), ch = Math.min(h - cy, Math.round(bh) - Math.max(0, oy));
  const x = x0 + Math.max(0, ox);
  /* mirrored: the picture as it is, then turned over inside its box */
  return { w, h, cx, cy, cw, ch, x: l.flip ? 2 * x0 + Math.round(bw) - x - cw : x, y: y0 + Math.max(0, oy) };
}

/**
 * ffmpeg's inputs and filters for a plan, output `size` (the stage at `scale`): the stage's ground, each piece from the
 * bottom up (its frames on the film's clock, fitted to its box, through its look) laid where it is on the frames it is
 * on, then each picture of the pages over the frames it is on at (`pictures`: its file, a PNG with alpha, by its
 * state). `[film]` is 8-bit RGB. Run in looksDir(), where the looks are read by name.
 * @param {Plan} plan @param {Film} film
 * @param {{ size: { w: number, h: number }, scale: number, rate: Rate, decoding?: string[], pictures?: Map<number, string> }} how
 * @returns {{ inputs: string[], graph: string, count: number }}
 */
export function composeGraph(plan, film, { size, scale, rate, decoding = [], pictures = new Map() }) {
  const R = ffmpegRate(rate);
  const inputs = [];
  let input = 0, under = 0;
  const at = (/** @type {number} */ first) => `setpts=PTS+${first}/((${R})*TB)`;
  /* the bottom first: the last track, and in a track the earlier clip */
  const pieces = [...plan.pieces].sort((p, q) => q.layer.track - p.layer.track || p.layer.order - q.layer.order);
  // A continuous, opaque bottom track can be joined directly. Otherwise
  // the ground and every earlier cut pass through every overlay filter.
  // Reject gaps, overlaps, partial coverage and stills before changing the graph.
  const bottom = pieces.filter(p => p.layer.track === pieces[0].layer.track);
  let cursor = 0;
  const solid = bottom.length > 0 && bottom.every(p => {
    if (p.layer.kind !== 'video' || p.first !== cursor) return false;
    const box = placed(p.layer, scale);
    cursor += p.frames;
    return box.x === 0 && box.y === 0 && box.cw === size.w && box.ch === size.h;
  }) && cursor === plan.frames;
  const chains = solid ? [] : [`color=c=${film.ground}:s=${size.w}x${size.h}:r=${R}:d=${num(plan.frames / rate.fps + 1)},format=gbrp,trim=end_frame=${plan.frames}[b0]`];
  for (const p of pieces) {
    const l = p.layer;
    const look = /** @type {{ kind: Kind, cube: string }} */ (l.look);
    const at0 = placed(l, scale);
    if (at0.cw <= 0 || at0.ch <= 0) continue;
    const fit = `scale=${at0.w}:${at0.h}:flags=bilinear,crop=${at0.cw}:${at0.ch}:${at0.cx}:${at0.cy}${l.flip ? ',hflip' : ''}`;
    if (l.kind === 'video') {
      const frames = footageFrames(/** @type {string} */ (l.file), { want: p.want, speed: l.speed, frames: p.frames }, rate, decoding);
      inputs.push(...frames.input);
      const video = `${frames.chain(input++)},${fit},${lookChain(look.kind, look.cube)},format=gbrp`;
      if (solid && l.track === bottom[0].layer.track) {
        const i = input - 1;
        chains.push(`${video},setsar=1[v${i}]`);
        if (input === bottom.length) {
          // Use frame numbers, avoiding accumulated duration rounding at 29.97 fps.
          const cuts = bottom.map((_, n) => `[v${n}]`).join('');
          const join = input > 1 ? `concat=n=${input}:v=1:a=0,` : '';
          chains.push(`${cuts}${join}settb=${rate.den}/${rate.num},setpts=N[b0]`);
        }
        continue;
      }
      chains.push(`${video},${at(p.first)}[p${under}]`);
    } else {
      /* a still is fitted and colored once, then held for its frames */
      inputs.push('-i', /** @type {string} */ (l.file));
      chains.push(`[${input++}:v:0]${fit},${lookChain(look.kind, look.cube)},format=gbrp,loop=loop=${p.frames - 1}:size=1:start=0,settb=AVTB,setpts=N/((${R})*TB),${at(p.first)}[p${under}]`);
    }
    chains.push(`[b${under}][p${under}]overlay=x=${at0.x}:y=${at0.y}:format=gbrp:eof_action=pass:repeatlast=0[b${under + 1}]`);
    under++;
  }
  for (const pic of plan.pictures) {
    const file = pictures.get(pic.state);
    if (!file) throw new Error(`no picture of the pages for state ${pic.state}`);
    inputs.push('-i', file);
    const on = pic.runs.map(([from, to]) => `between(n,${from},${to - 1})`).join('+');
    chains.push(`[${input++}:v:0]scale=${size.w}:${size.h},format=gbrap[q${under}]`);
    chains.push(`[b${under}][q${under}]overlay=format=gbrp:eof_action=repeat:enable='${on}'[b${under + 1}]`);
    under++;
  }
  chains.push(`[b${under}]null[film]`);
  return { inputs, graph: chains.join(';'), count: input };
}

/** How many pictures a file holds. @param {string} file @returns {Promise<number>} */
function framesIn(file) {
  return new Promise((done) => {
    execFile('ffprobe', ['-v', 'error', '-count_packets', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_packets', '-of', 'csv=p=0', file],
      { windowsHide: true }, (error, stdout) => done(error ? -1 : parseInt(String(stdout), 10)));
  });
}

/**
 * A plan's frames encoded into `file` with `format` (render's: the same options as the parts a browser draws), its
 * footage decoded on the graphics chip where it decodes here, and again on the processor when that fails. A file
 * that does not come to the plan's frames exactly is an error, as any other: the part is then drawn in the browser.
 * @param {Plan} plan @param {Film} film @param {string} file
 * `onFrames`: told how many of the plan's frames are written, as they are (a try on the processor after the chip's
 * failed counts from 0 again).
 * @param {{ size: { w: number, h: number }, scale: number, rate: Rate, format: { video: string[], pix: string }, pictures: Map<number, string>, signal?: AbortSignal, onFrames?: (n: number) => void }} how
 */
export async function compose(plan, film, file, { size, scale, rate, format, pictures, signal, onFrames }) {
  const chip = await hardwareDecoding();
  /** @type {unknown} */
  let failure = null;
  for (const decoding of chip.length ? [chip, []] : [[]]) {
    const { inputs, graph } = composeGraph(plan, film, { size, scale, rate, decoding, pictures });
    let encodedFrames = 0;
    const run = ffmpeg([...inputs, '-filter_complex', `${graph};[film]${format.pix}[out]`, '-map', '[out]', '-r', ffmpegRate(rate), ...format.video, file], {
      what: 'ffmpeg',
      cwd: looksDir(),
      onFrames: (n) => { encodedFrames = n; onFrames?.(n); },
    });
    const stop = () => run.proc.kill('SIGKILL');
    signal?.addEventListener('abort', stop, { once: true });
    try {
      await run.done;
      const frames = encodedFrames === plan.frames ? encodedFrames : await framesIn(file);
      if (frames !== plan.frames) throw new Error(`ffmpeg: ${frames} frames composed, ${plan.frames} wanted`);
      return;
    } catch (e) {
      if (signal?.aborted) throw new Error('cancelled');
      failure = e;
    } finally {
      signal?.removeEventListener('abort', stop);
    }
  }
  throw failure;
}

/* What sets a frame composed here apart from the one a browser drew, in levels of 255 (direct.mjs's, which measured
   them): a block of 8 × 8 pixels, the whole frame, its color. */
const BLOCK_APART = 24;
const FRAME_APART = 1.8;
const COLOR_APART = 1.8;

/**
 * How far a plan of one frame composed here is from the picture the browser drew (`drawn`, a PNG at `size`), within
 * `region` (output pixels; the whole frame without one): their difference in brightness averaged over blocks of 8 × 8
 * pixels (`most`, the furthest block apart; `mean`, all of it) and in color over all of it, in levels of 255. Null
 * when it could not be told.
 * @param {Plan} plan @param {Film} film @param {Buffer} drawn
 * @param {{ size: { w: number, h: number }, scale: number, rate: Rate, pictures: Map<number, string>, decoding?: string[] }} how
 * @param {{ x: number, y: number, w: number, h: number }} [region]
 * @returns {Promise<{ most: number, mean: number, color: number } | null>}
 */
export function composedApart(plan, film, drawn, how, region) {
  const { inputs, graph, count } = composeGraph(plan, film, how);
  /* even, inside the frame: 4:2:0's color is a pixel of two by two */
  const even = (/** @type {number} */ n) => Math.max(0, Math.floor(n / 2) * 2);
  const x = even(region?.x ?? 0), y = even(region?.y ?? 0);
  const W = even(Math.min(how.size.w, (region?.x ?? 0) + (region?.w ?? how.size.w)) - x), H = even(Math.min(how.size.h, (region?.y ?? 0) + (region?.h ?? how.size.h)) - y);
  if (W < 16 || H < 16) return Promise.resolve(null);
  const crop = `crop=${W}:${H}:${x}:${y}`;
  const w = Math.ceil(W / 16) * 2, h = Math.ceil(H / 16) * 2;
  return new Promise((done) => {
    const proc = spawn('ffmpeg', ['-hide_banner', '-nostdin', '-loglevel', 'error', ...inputs, '-f', 'image2pipe', '-c:v', 'png', '-i', 'pipe:0',
      '-filter_complex', `${graph};[film]${crop},scale=out_color_matrix=bt709:out_range=tv,format=yuv420p[made];[${count}:v]scale=${how.size.w}:${how.size.h},${crop},scale=out_color_matrix=bt709:out_range=tv,format=yuv420p[drawn];`
        + `[made][drawn]blend=all_mode=difference,scale=${w}:${h}:flags=area[out]`,
      '-map', '[out]', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'yuv420p', 'pipe:1'], { cwd: looksDir(), stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    /** @type {Buffer[]} */
    const out = [];
    proc.stdout.on('data', (d) => out.push(d));
    proc.on('error', () => done(null));
    proc.on('close', (code) => {
      const blocks = Buffer.concat(out);
      if (code !== 0 || blocks.length !== w * h * 1.5) return done(null);
      let sum = 0, most = 0, color = 0;
      for (let i = 0; i < w * h; i++) { const v = blocks[i]; sum += v; if (v > most) most = v; }
      for (let i = w * h; i < blocks.length; i++) color += blocks[i];
      done({ most, mean: sum / (w * h), color: color / (blocks.length - w * h) });
    });
    proc.stdin.on('error', () => {});
    proc.stdin.end(drawn);
  });
}

/** Whether a composed frame is the browser's picture. @param {{ most: number, mean: number, color: number } | null} far */
export const alikeComposed = (far) => !!far && far.most < BLOCK_APART && far.mean < FRAME_APART && far.color < COLOR_APART;

/**
 * The ways clips are composed, told by the picture: for each (files of a kind, through a look, fitted alike), a frame
 * where it is on and composed is drawn by the film's page (`drawn`, at the export's scale) and composed here; one that
 * is not the same picture keeps its clips in the browser (their look taken off, `why` said). The footage alone: the
 * film's page has its pages and captions off (composeFilm), and none are laid over what is composed, so a page over a
 * clip can neither hide it nor stand in for it.
 * @param {{ seek: (t: number) => Promise<unknown>, capture: (how: { format: 'png' }) => Promise<Buffer> }} drawn
 * @param {Film} film @param {Int32Array} states @param {number} f0 @param {number} f1
 * A way found alike is remembered (`known`, by the browser it was found with): it is not checked again.
 * @param {{ size: { w: number, h: number }, scale: number, rate: Rate, duration: number, known?: string }} how
 * @returns {Promise<{ checked: number, known: number, refused: string[] }>}
 */
export async function composeChecked(drawn, film, states, f0, f1, { size, scale, rate, duration, known }) {
  const fps = rate.fps;
  /** @type {Map<string, Layer[]>} */
  const ways = new Map();
  for (const l of film.layers) {
    if (!l.look) continue;
    /* files of one kind through one look, fitted alike, compose alike: one is checked for all (a film of fifteen
       phone clips in two places checks two, not fifteen) */
    const p = placed(l, scale);
    const way = JSON.stringify([l.kind, l.look.kind, l.look.cube, l.fit, l.own, p.w, p.h, p.cx, p.cy, p.cw, p.ch, l.flip]);
    ways.set(way, [...(ways.get(way) ?? []), l]);
  }
  /** @type {string[]} */
  const refused = [];
  let checked = 0, skipped = 0, warm = false;
  const chip = await hardwareDecoding();
  /* the ways found alike before, by this browser on this machine (composeFilm's `known`) */
  const book = join(looksDir(), 'alike.json');
  /** @type {Record<string, number>} */
  let alike = {};
  try { alike = known ? JSON.parse(readFileSync(book, 'utf8')) : {}; } catch { alike = {}; }
  const keyOf = (/** @type {string} */ way) => hash(Buffer.from(`${known}\0${scale}\0${way}`));
  for (const [way, layers] of ways.entries()) {
    if (known && alike[keyOf(way)]) { skipped++; continue; }
    /* a frame of one of its clips where everything on is composed and it is the top picture (none covers it): a
       quarter in, the middle, three quarters, else any half second of it. One with no such frame here is not
       composed: nothing has said it is the browser's picture */
    let f = -1;
    /** @type {Layer | null} */
    let picked = null;
    /* on at that frame, and at least half of its picture uncovered by the footage and stills above it (each point
       counted once, on a grid of its picture); pages are off in the check */
    const seen = (/** @type {Layer} */ l, /** @type {Layer[]} */ on) => {
      if (!on.includes(l)) return false;
      const above = on.slice(0, on.indexOf(l)).filter((o) => o.kind !== 'page');
      if (!above.length) return true;
      /* the part of its picture on the stage, on a grid */
      const p = placed(l, 1), N = 16;
      const x0 = Math.max(0, p.x), y0 = Math.max(0, p.y), x1 = Math.min(film.stage.w, p.x + p.cw), y1 = Math.min(film.stage.h, p.y + p.ch);
      if (x1 <= x0 || y1 <= y0) return false;
      let hidden = 0;
      for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
        const x = x0 + ((i + 0.5) * (x1 - x0)) / N, y = y0 + ((j + 0.5) * (y1 - y0)) / N;
        if (above.some((o) => x >= o.box.x && x < o.box.x + o.box.w && y >= o.box.y && y < o.box.y + o.box.h)) hidden++;
      }
      return hidden <= (N * N) / 2;
    };
    for (const l of layers) {
      const halves = Math.ceil((l.end - l.at) * 2);
      const shares = [0.25, 0.5, 0.75, ...Array.from({ length: halves }, (_, i) => (i + 0.5) / halves)];
      for (const share of shares) {
        const g = Math.round((l.at + (l.end - l.at) * share) * fps);
        const t = secondOf(g, fps, duration);
        if (g >= f0 && g < f1 && t >= l.at && t < l.end && composable(film, t) && seen(l, onAt(film, t))) { f = g; picked = l; break; }
      }
      if (picked) break;
    }
    if (!picked) {
      const here = layers.filter((l) => l.end * fps > f0 && l.at * fps < f1);
      for (const l of here) { l.look = null; l.why.push('no frame to check it on'); }
      refused.push(...here.map((l) => l.id));
      continue;
    }
    const t = secondOf(f, fps, duration);
    const plan = { ...composePlan(film, states, f0, f, f + 1, fps, duration), pictures: [] };
    const pictures = new Map();
    if (!warm) { await drawn.seek(secondOf(Math.max(0, f - 1), fps, duration)); await drawn.capture({ format: 'png' }); warm = true; }
    await drawn.seek(t);
    const shot = await drawn.capture({ format: 'png' });
    /* within the clip's own box: what another clip on at that frame does is that clip's to answer for */
    const p = placed(picked, scale);
    /* decoded as the export decodes it: on the graphics chip where it can be */
    const region = { x: p.x, y: p.y, w: p.cw, h: p.ch };
    const far = (chip.length ? await composedApart(plan, film, shot, { size, scale, rate, pictures, decoding: chip }, region) : null)
      ?? await composedApart(plan, film, shot, { size, scale, rate, pictures }, region);
    checked++;
    if (alikeComposed(far)) {
      if (known) {
        alike[keyOf(way)] = Date.now();
        try { writeFileSync(`${book}.${process.pid}`, JSON.stringify(alike)); renameSync(`${book}.${process.pid}`, book); } catch { /* checked again next time */ }
      }
      continue;
    }
    for (const l of layers) { l.look = null; l.why.push(`not the browser's picture (${far ? `${far.mean.toFixed(2)} apart, a block ${far.most}` : 'could not compare'})`); }
    refused.push(...layers.map((l) => l.id));
  }
  return { checked, known: skipped, refused };
}

/**
 * A film's composing, decided before any frame is drawn: its layers (composeLayers), the pictures of its pages over
 * [f0, f1) (pageStates), each way a clip is composed checked against the browser's frame (composeChecked), and the
 * frames as runs (composeRuns). Null when nothing is composed. `picture(f, state)` draws the pages' picture of a
 * state at frame f, once (a PNG with alpha in the render's folder); `close()` lets go of the pages it opened and
 * removes the pictures.
 * @param {{ browser: import('playwright-core').Browser, site: { url: string }, entry: string, root: string, dir: string, renderer: string, timeline?: string,
 *   scale: number, size: { w: number, h: number }, rate: Rate, f0: number, f1: number, end: number, second: number, workers: number,
 *   graded: (file: string, luts: string[], time: number[] | null) => { file: string, from: number } | null }} how
 */
export async function composeFilm({ browser, site, entry, root, dir, renderer, timeline, scale, size, rate, f0, f1, end, second, workers, graded }) {
  const { FilmPage } = await import('./host.mjs');
  /** @type {import('./host.mjs').FilmPage | null} */
  let drawn = await FilmPage.open(browser, site.url, entry, { scale });
  /** @type {import('./host.mjs').FilmPage | null} */
  let pages = null;
  /** @type {string | null} */
  let folder = null;
  const close = async () => {
    await drawn?.close().catch(() => {});
    await pages?.close().catch(() => {});
    drawn = pages = null;
    if (folder) rmSync(folder, { recursive: true, force: true });
  };
  try {
    const film = await composeLayers(drawn, { root, entry, browser, renderer, timeline, graded });
    if (!film || !film.layers.some((l) => l.look)) { await close(); return null; }
    const alone = pages = await FilmPage.open(browser, site.url, entry, { scale, transparent: true });
    await pagesAlone(alone);
    const states = await pageStates(alone, f0, f1, rate.fps, end);
    const into = folder = mkdtempSync(join(outDir(dir, 'render'), `.pages-${process.pid}-`));
    /** @type {Map<number, Promise<string>>} */
    const made = new Map();
    /* one picture at a time: the page is at one moment */
    let queue = Promise.resolve();
    let warm = false;
    const picture = (/** @type {number} */ f, /** @type {number} */ state) => {
      if (!made.has(state)) {
        const file = join(into, `pages-${state}.png`);
        const drawing = queue.then(async () => {
          /* a page's first picture comes out a little off the rest (render.mjs): one is taken and thrown away */
          if (!warm) { await alone.seek(secondOf(Math.max(0, f - 1), rate.fps, end)); await alone.capture({ format: 'png' }); warm = true; }
          await alone.seek(secondOf(f, rate.fps, end));
          writeFileSync(file, await alone.capture({ format: 'png' }));
          return file;
        });
        queue = drawing.then(() => {}, () => {});
        made.set(state, drawing);
      }
      return /** @type {Promise<string>} */ (made.get(state));
    };
    /* a way checked alike before by this browser, on this machine, is not checked again */
    const known = JSON.stringify([CHECKS, browser.version(), renderer, process.platform, process.arch]);
    /* the check compares the footage alone (composeChecked): the pages and captions of the page it draws off */
    await drawn.page.addStyleTag({ content: '[data-film-captions] { visibility: hidden !important; }' });
    await drawn.page.evaluate(() => { for (const c of /** @type {any} */ (window).__filmEditor.stage.clips()) if (c.kind === 'page') c.hidden = true; });
    const checks = await composeChecked(drawn, film, states, f0, f1, { size, scale, rate, duration: end, known });
    await drawn.close().catch(() => {});
    drawn = null;
    const runs = composeRuns(film, states, f0, f1, rate.fps, end, { grid: second, least: second, pixels: size.w * size.h, workers });
    if (!runs.some((r) => r.composed)) { await close(); return null; }
    return { film, states, runs, picture, close, checks, drawnPictures: () => made.size };
  } catch (e) {
    await close();
    throw e;
  }
}

/**
 * A plan's frames as ffmpeg composes them, raw (8-bit planar RGB, `size`), as keeps-change.mjs reads a moment: its
 * input options and the bytes. Decoded on the graphics chip where it decodes here, else on the processor.
 * @param {Plan} plan @param {Film} film
 * @param {{ size: { w: number, h: number }, scale: number, rate: Rate, pictures: Map<number, string> }} how
 * @returns {Promise<{ input: string[], data: Buffer }>}
 */
export async function composeFrames(plan, film, { size, scale, rate, pictures }) {
  const chip = await hardwareDecoding();
  /** @type {unknown} */
  let failure = null;
  for (const decoding of chip.length ? [chip, []] : [[]]) {
    const { inputs, graph } = composeGraph(plan, film, { size, scale, rate, decoding, pictures });
    try {
      const data = await new Promise((done, fail) => {
        const proc = spawn('ffmpeg', ['-hide_banner', '-nostdin', '-loglevel', 'error', ...inputs, '-filter_complex', `${graph};[film]format=gbrp[out]`, '-map', '[out]',
          '-frames:v', String(plan.frames), '-f', 'rawvideo', '-pix_fmt', 'gbrp', 'pipe:1'], { cwd: looksDir(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
        /** @type {Buffer[]} */
        const out = [];
        let err = '';
        proc.stdout.on('data', (d) => out.push(d));
        proc.stderr.on('data', (d) => { err += d; });
        proc.on('error', fail);
        proc.on('close', (code) => (code === 0 ? done(Buffer.concat(out)) : fail(new Error(`ffmpeg: ${err.trim() || `exit ${code}`}`))));
      });
      if (/** @type {Buffer} */ (data).length !== size.w * size.h * 3 * plan.frames) throw new Error('ffmpeg: not every frame composed');
      return { input: ['-f', 'rawvideo', '-pix_fmt', 'gbrp', '-s', `${size.w}x${size.h}`, '-framerate', '30', '-i', 'pipe:0'], data: /** @type {Buffer} */ (data) };
    } catch (e) {
      failure = e;
    }
  }
  throw failure;
}
