// @ts-check
/**
 * The pictures of a film's pages alone, for an engine that composes the footage itself (the Mac's native export).
 *
 * The film's page is opened with every video and still off and its captions not drawn, on nothing: what is left is
 * the HTML pages laid over the footage (a vignette, a card, an explainer), a picture with alpha. Each frame's pages are
 * read, not painted (a third of a millisecond a frame): their markup and what their CSS animations make of each
 * property they animate, as the browser computes it. Two frames that read the same are the same picture, so a
 * vignette that stands for the whole film is drawn once, and so is a card held between its fade in and its fade out,
 * though its animation "runs" all that time. A frame that reads otherwise is a picture of its own: no frame of a
 * moving animation is held.
 *
 * What is read says all of the picture only for pages that are markup and CSS. A page with a script of its own or a
 * canvas (a B-roll scene drawn by `window.film.frame(t)`) draws what no reading tells: every frame it is on is taken
 * a picture of, and two that come out the same picture, byte for byte, are kept as one. The script of the
 * library's still pages (an empty `film.frame` and the clock of its own preview, to the letter) draws nothing by the
 * film's time: such a page is read as markup and CSS. A page with a video, a page
 * inside it, SMIL, or anything that blends with the footage under it (mix-blend-mode, backdrop-filter), and a page
 * under a video or a still, is refused (`MacPagesUnsupported`): the film is then drawn the other way.
 *
 * The engine may lay some pages elsewhere than between the footage and the captions (over the captions, under the
 * footage): it asks for those alone (`pages.only`), and for the rest without them (`pages.skip`). It may also leave
 * a clip to the browser (`pages.clips`: a photo, a video it can't read): that one stays on and is in the pictures, a
 * photo told by its box and look as a page's own element is, a video taken a picture of at every frame.
 *
 * The frames are cut in stretches, drawn by a few pages of the film at once and told in order (`emit`), the first
 * stretch a short one so the engine has its first picture at once.
 *
 * A page that draws goes through the film forwards only, and paints nothing it does not take a picture of: it reads
 * frame after frame until one is a picture not drawn yet, takes it, and reads on. Chromium draws a card a little
 * otherwise (its picture scaled up, resampled another way: a few hundred pixels at the edges of its letters, up to 60
 * levels of 255) once the card was painted at a later moment and then, clear, at an earlier one, and keeps drawing it
 * so; a page that read a whole stretch ahead and came back to draw it did that now and then.
 */
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { join, resolve } from 'node:path';
import { FilmPage } from './host.mjs';

/** A film this way of drawing does not draw as the browser would: drawn the other way. */
export class MacPagesUnsupported extends Error {
  /** @param {string} why */
  constructor(why) {
    super(why);
    this.name = 'MacPagesUnsupported';
    this.code = 'MAC_PAGES_UNSUPPORTED';
  }
}

const REFUSED = 'mac-pages unsupported: ';
/** Frames of the first stretch (the engine starts on its first picture) and of the ones after it. */
const FIRST = 30;
const STRETCH = 120;
/** A picture is cut to its pages' boxes when they take less than this share of the frame. */
const CROP_WORTH = 0.6;
const CAPTURE_MS = 30_000;
const CAPTURE_TRIES = 3;

/** The film's second a frame is asked at, as render asks it. @param {number} f @param {number} fps @param {number} duration */
const secondOf = (f, fps, duration) => Math.min(Math.max(0, f / fps), duration - 1e-4);

/**
 * In the film's page, once: what the film is (its stage, its page clips), refused when its pages can't be laid over
 * the footage as pictures, then every video and still turned off.
 */
const prepare = (/** @type {{ REFUSED: string, only?: string[] | null, skip?: string[], under?: boolean, clips?: string[], placed?: boolean }} */ { REFUSED, only = null, skip = [], under = false, clips = [], placed = false }) => {
  const W = /** @type {any} */ (window);
  const stage = W.__filmEditor?.stage;
  if (!stage?.clips || typeof W.__filmSpans !== 'function') throw new Error(`${REFUSED}not a film's timeline`);
  const body = getComputedStyle(document.body);
  if (body.perspective !== 'none') throw new Error(`${REFUSED}the film has a camera in 3D`);
  if (body.backgroundImage !== 'none') throw new Error(`${REFUSED}the film has a picture behind its stage`);
  /** @type {any[]} */
  const on = [];
  stage.clips().forEach((/** @type {any} */ c, /** @type {number} */ order) => {
    if (c.kind === 'sound' || !c.el || c.hidden || c.disabled || c.missing || !(c.end > c.at)) return;
    on.push({ id: c.id, kind: c.kind, track: c.track, order, at: c.at, end: c.end });
  });
  /* the pages asked for, and the clips the engine leaves to the browser (`clips`) among them: the others are off, as
     the footage the engine reads is */
  const mine = (/** @type {any} */ c) => (c.kind === 'page' || clips.includes(c.id)) && (only ? only.includes(c.id) : !skip.includes(c.id));
  const pages = on.filter((c) => c.kind === 'page' && mine(c));
  /* a page is laid over all the footage: one with a video or a still over it while it is on is not, unless the
     engine asked for the pages it lays under the footage, that clip is drawn here with it, or the engine has seen
     to where each page goes itself (`placed`: it knows a clip that is clear all along hides nothing) */
  if (!under && !placed) for (const p of pages) for (const v of on) {
    /* one that ends as the other starts, to the last digit of a second or not, is not on with it */
    if (v.kind === 'page' || mine(v) || v.at >= p.end - 1e-6 || v.end <= p.at + 1e-6) continue;
    if (v.track < p.track || (v.track === p.track && v.order > p.order)) throw new Error(`${REFUSED}page "${p.id}" is under clip "${v.id}"`);
  }
  for (const c of stage.clips()) if (c.kind !== 'sound' && !mine(c)) c.hidden = true;
  return { width: W.film.width, height: W.film.height, pages: pages.map((p) => ({ id: p.id, at: p.at, end: p.end })) };
};

/**
 * In the film's page: each moment's pages read, one after another, up to and with the first whose picture is not
 * drawn yet (the page is left at that moment, to be taken a picture of), every one of them with `all`. `known` ([key, whether it is drawn
 * still], in the order they came and went): the
 * pictures drawn since the last reading, by any page. `keys`: a number that is the same when their picture is (0: no
 * page on, null: could not be told, a picture of its own); `boxes`: the part of the stage their picture is in (CSS
 * pixels, "x0,y0,x1,y1"), '' when it may be anywhere. Throws (REFUSED) for a page that can't be laid over the footage.
 */
const scan = async (/** @type {{ times: number[], known?: [number, boolean][], all?: boolean, REFUSED: string }} */ { times, known = [], all = false, REFUSED }) => {
  const W = /** @type {any} */ (window);
  const stage = W.__filmEditor.stage;
  const refuse = (/** @type {string} */ why) => { throw new Error(REFUSED + why); };
  /* cyrb53: a string as a 53-bit number */
  const digest = (/** @type {string} */ s) => {
    let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677); }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return 4294967296 * (2097151 & h2) + (h1 >>> 0);
  };
  const flat = (/** @type {string} */ v) => !v || v === 'none' || v === 'normal';
  /** @type {{ docs: WeakSet<Document>, live: WeakSet<Document>, names: WeakMap<Animation, string>, known: Set<number> }} kept from one reading to the next */
  const kept = (W.__macPages ??= { docs: new WeakSet(), live: new WeakSet(), names: new WeakMap(), known: new Set() });
  for (const [key, on] of known) if (on) kept.known.add(key); else kept.known.delete(key);
  const NOT_A_PROPERTY = new Set(['offset', 'computedOffset', 'easing', 'composite']);
  const BLENDS = new Set(['mixBlendMode', 'backdropFilter', 'webkitBackdropFilter']);
  /** The properties an animation animates, by their names in a computed style; null when it is no keyframe effect. @param {Animation} a */
  const animated = (a) => {
    const e = /** @type {any} */ (a.effect);
    if (!e || typeof e.getKeyframes !== 'function') return null;
    const props = new Set();
    for (const frame of e.getKeyframes()) for (const p in frame) if (!NOT_A_PROPERTY.has(p)) props.add(p === 'cssFloat' ? 'float' : p === 'cssOffset' ? 'offset' : p);
    return props;
  };
  /** Which animation this is, said the same by every page of the film: its element's place in its document, and its own among that element's. @param {Animation} a */
  const nameOf = (a) => {
    let name = kept.names.get(a);
    if (name != null) return name;
    const e = /** @type {any} */ (a.effect), target = /** @type {Element | null} */ (e?.target ?? null);
    const path = [];
    for (let n = target; n?.parentElement; n = n.parentElement) path.push(Array.prototype.indexOf.call(n.parentElement.children, n));
    const among = target ? target.getAnimations().filter((x) => /** @type {any} */ (x.effect)?.pseudoElement === e.pseudoElement).indexOf(a) : -1;
    name = `${path.reverse().join('.')}|${e?.pseudoElement ?? ''}|${/** @type {any} */ (a).animationName ?? /** @type {any} */ (a).transitionProperty ?? a.id}|${among}`;
    kept.names.set(a, name);
    return name;
  };
  /**
   * What an animation makes of its element now: each property it animates, as computed. The picture is drawn from
   * these, so two moments that compute alike are one picture, whether the animation runs, waits or holds. Null when
   * that can't be read (not a keyframe effect, a shorthand with no computed text).
   * @param {Animation} a
   */
  const shown = (a) => {
    const props = animated(a);
    if (!props) return null;
    const e = /** @type {any} */ (a.effect), target = /** @type {Element | null} */ (e.target);
    if (!target) return '';
    const view = target.ownerDocument.defaultView;
    if (!view) return null;
    const css = view.getComputedStyle(target, e.pseudoElement || undefined);
    const out = [nameOf(a)];
    for (const p of props) {
      const custom = p.startsWith('--');
      const v = custom ? css.getPropertyValue(p) : /** @type {any} */ (css)[p];
      if (typeof v !== 'string' || (v === '' && !custom)) return null;
      out.push(p, v);
    }
    return out.join('\u0002');
  };
  /** A page's document, the first time it is seen: refused when its picture can't be laid over the footage, said to
      be `live` when it draws by a program (a script, a canvas): no reading tells its picture. @param {Document} d @param {any} c */
  const inspect = (d, c) => {
    const page = `page "${c.id}"`;
    const more = d.querySelector('video, iframe, frame, object, embed, animate, animateTransform, animateMotion, set');
    if (more) refuse(`${page} has a <${more.localName}>`);
    if (d.querySelector('canvas')) kept.live.add(d);
    /* the script of a page of the library that draws nothing by the film's time (a vignette, a wipe: its markup and
       its CSS, read as any such page is): an empty `film.frame`, and the clock of its own preview, which a host never
       starts. Told by its text, comments and spaces apart, to the letter: any other script is a program */
    const IDLE = /^window\.film=\{(?:duration:[\d.]+,)?frame\(\)\{\}\};(?:if\(!window\.filmHost\)\{constt0=performance\.now\(\);constloop=\(\)=>\{constt=\(performance\.now\(\)-t0\)\/1000;window\.film\.frame\(window\.film\.duration\?t%window\.film\.duration:t\);requestAnimationFrame\(loop\);\};loop\(\);\})?$/;
    const idle = (/** @type {Element} */ s) => !s.hasAttribute('src')
      && IDLE.test((s.textContent ?? '').replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '').replace(/\s+/g, ''));
    for (const s of d.querySelectorAll('script')) {
      const type = (s.getAttribute('type') ?? '').trim().toLowerCase();
      if (type && type !== 'module' && !/javascript|ecmascript/.test(type)) continue; // data, not a program
      const text = s.textContent ?? '';
      /* the host's own: its clock, and the film of a page that has none (host.mjs HOST_FLAG, graphicPage) */
      if (!s.hasAttribute('src') && (text.startsWith('window.filmHost={version:') || text.startsWith('window.addEventListener("load",()=>{window.film ??= {frame(){},ready:document.fonts.ready}}'))) continue;
      if (!idle(s)) kept.live.add(d);
    }
    /* what blends inside a page blends with the page's own picture, never with the film under it (a frame's
       document is a group of its own to the browser: its blending and its backdrops stop at its edge), so its
       picture alone is the same picture: only the page's own element blending (scan) is the film's */
    for (const el of d.querySelectorAll('*')) for (const at of el.attributes) if (/^on/i.test(at.name)) kept.live.add(d);
  };
  /** @type {(number | null)[]} */
  const keys = [];
  /** @type {string[]} */
  const boxes = [];
  for (const t of times) {
    W.filmHost?.time?.(t, 0);
    await W.film.frame(t, { sample: 0, samples: 1 });
    W.filmHost?.settle?.(t);
    let told = true, bounded = true;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    /** @type {string[]} */
    const parts = [];
    for (const c of stage.clips()) {
      if (c.kind === 'sound' || c.hidden || !c.el || c.el.style.visibility !== 'visible') continue;
      const el = /** @type {HTMLElement} */ (c.el);
      const own = getComputedStyle(el);
      if (!flat(own.mixBlendMode)) refuse(`${c.kind} "${c.id}" blends with what is under it (mix-blend-mode)`);
      if (!flat(own.backdropFilter)) refuse(`${c.kind} "${c.id}" has a backdrop-filter`);
      const r = el.getBoundingClientRect();
      parts.push(c.id, el.getAttribute('style') ?? '', own.opacity, own.transform, own.scale, own.translate, own.rotate, own.filter, own.clipPath, own.maskImage,
        `${r.x},${r.y},${r.width},${r.height}`);
      /* its picture is inside its box unless something of it is drawn outside */
      if (!flat(own.boxShadow) || own.outlineStyle !== 'none' || !flat(own.filter)) bounded = false;
      x0 = Math.min(x0, r.left); y0 = Math.min(y0, r.top); x1 = Math.max(x1, r.right); y1 = Math.max(y1, r.bottom);
      for (const a of el.getAnimations()) {
        for (const p of animated(a) ?? []) if (BLENDS.has(p)) refuse(`${c.kind} "${c.id}" animates ${p}`);
        const v = shown(a);
        if (v == null) told = false; else parts.push(v);
      }
      /* a clip the engine left to the browser: a photo is the picture its box and look tell (its fit and place in
         the box among them), a video another picture each frame */
      if (c.kind !== 'page') {
        if (c.kind !== 'still' || c.anim) told = false;
        else parts.push(c.src ?? '', own.objectFit, own.objectPosition, own.getPropertyValue('object-view-box'), own.borderRadius, own.boxShadow, own.backgroundColor);
        continue;
      }
      /** @type {Document | undefined} */
      const d = c.win?.document;
      if (!d) throw new Error(`page "${c.id}" is on at ${t}s and not open`);
      if (!kept.docs.has(d)) { inspect(d, c); kept.docs.add(d); }
      if (kept.live.has(d)) told = false;
      parts.push(d.documentElement.outerHTML);
      for (const a of d.getAnimations()) {
        const v = shown(a);
        if (v == null) told = false; else parts.push(v);
      }
    }
    const box = !parts.length || !bounded ? '' : [Math.max(0, x0), Math.max(0, y0), Math.min(innerWidth, x1), Math.min(innerHeight, y1)].join(',');
    const key = !parts.length ? 0 : told ? digest(parts.join('\u0001') + '\u0001' + box) : null;
    keys.push(key);
    boxes.push(box);
    /* a picture to draw: left here for it, and not gone past (see the top of this file) */
    if (!all && key !== 0 && (key == null || !kept.known.has(key))) { if (key != null) kept.known.add(key); break; }
  }
  return { keys, boxes };
};

/** @param {Buffer} png @returns {{ w: number, h: number } | null} a PNG's size, from its header */
function pngSize(png) {
  if (png.length < 24 || png.readUInt32BE(0) !== 0x89504e47 || png.toString('latin1', 12, 16) !== 'IHDR') return null;
  return { w: png.readUInt32BE(16), h: png.readUInt32BE(20) };
}

/** @template T @param {Promise<T>} work @param {number} ms @param {string} why @returns {Promise<T>} */
function inTime(work, ms, why) {
  /** @type {any} */
  let timer;
  return Promise.race([work, new Promise((_, fail) => { timer = setTimeout(() => fail(new Error(why)), ms); })]).finally(() => clearTimeout(timer));
}

/**
 * The part of the frame to take a picture of, in output pixels, from a reading's box: the whole frame (null) unless
 * the pages' boxes are a small enough part of it. Empty (w or h 0): nothing of them is in the frame.
 * @param {string} box @param {number} scale @param {{ w: number, h: number }} size
 * @returns {{ x: number, y: number, w: number, h: number } | null}
 */
export function cropOf(box, scale, size) {
  if (!box) return null;
  const [x0, y0, x1, y1] = box.split(',').map(Number);
  if (![x0, y0, x1, y1].every(Number.isFinite)) return null;
  /* a pixel either side: a box's edge between two pixels is drawn in both, and a little past them by its smoothing */
  const X0 = Math.max(0, Math.floor(x0 * scale) - 1), Y0 = Math.max(0, Math.floor(y0 * scale) - 1);
  const X1 = Math.min(size.w, Math.ceil(x1 * scale) + 1), Y1 = Math.min(size.h, Math.ceil(y1 * scale) + 1);
  if (X1 <= X0 || Y1 <= Y0) return { x: 0, y: 0, w: 0, h: 0 };
  if ((X1 - X0) * (Y1 - Y0) > CROP_WORTH * size.w * size.h) return null;
  return { x: X0, y: Y0, w: X1 - X0, h: Y1 - Y0 };
}

/**
 * Frames [0, frames) as stretches drawn one after another: a short first one, then even ones.
 * @param {number} frames @param {number} [first] @param {number} [each] @returns {{ a: number, b: number }[]}
 */
export function stretches(frames, first = FIRST, each = STRETCH) {
  const out = [];
  for (let a = 0; a < frames;) { const b = Math.min(frames, a + (a === 0 ? first : each)); out.push({ a, b }); a = b; }
  return out;
}

/** How many pages of the film draw at once, by the machine: each is a tab that lays out and paints. @param {number} parts */
function defaultWorkers(parts) {
  /* the encoder waits on animated pages: 6 pages drew them about 3 s sooner on a 10-core Mac (8 no sooner) */
  return Math.max(1, Math.min(6, Math.max(Math.floor(availableParallelism() / 2), availableParallelism() - 4), parts));
}

/**
 * Draw the pictures of a film's pages over frames [0, `frames`) of the output, and tell them in order.
 *
 * `emit({ a, b, file, x, y, once? })` is awaited once for each stretch of frames [a, b) that shows one picture: `file` a PNG
 * with alpha (straight, sRGB as the browser draws it) in `dir`, laid with its top left corner at `x`, `y` of the
 * output (`size`; 0, 0 and the whole frame unless `crop` found the pages in a small part of it), or null where no
 * page is on. The stretches are whole frames, one after another from 0 to `frames` without a gap. One picture has one
 * file; a file may be told again for a later stretch, but for one told `once` (a picture no reading told, of a scene
 * a script draws or a video: a film may have tens of thousands), which the caller may remove once it has used it.
 * Files are left in `dir` for the caller to remove.
 *
 * Throws `MacPagesUnsupported` for a film whose pages can't be drawn this way (it may throw after some stretches were
 * told: every page is looked at in the first second or so, while the first stretches are drawn), Error('cancelled')
 * when `signal` aborts, and any error of the page or of `emit`.
 *
 * @param {{
 *   browser: import('playwright-core').Browser, site: { url: string }, entry: string, root?: string,
 *   fps: number | { fps: number }, frames: number, duration: number, size: { w: number, h: number }, dir: string,
 *   signal?: AbortSignal, emit: (part: { a: number, b: number, file: string | null, x: number, y: number, once?: boolean }) => unknown,
 *   workers?: number, first?: number, crop?: boolean, lookahead?: number,
 *   pages?: { only?: string[], skip?: string[], under?: boolean, clips?: string[], placed?: boolean },
 * }} how `fps`: the output's frame rate; `duration`: the film's seconds (a frame past it shows its last moment);
 *   `first`: the film's frame that output frame 0 shows (a range of it rendered); `workers`: pages drawing at once;
 *   `retire(file)`: asked for, a picture told that no later stretch will be told again is said so (the caller may remove it once it has used it),
 *   `pages`: the page clips drawn, by id (`only` these, or all but `skip`), `under`: they are laid under the footage,
 *   `clips`: the videos and photos the engine does not draw itself, drawn here with the pages (by id, as `only` and `skip` have them)
 * @returns {Promise<{ frames: number, intervals: number, pictures: number, workers: number, external: boolean, firstMs: number, ms: number, spent: { read: number, seek: number, shot: number, keep: number, shots: number } }>}
 */
export async function macPages({ browser, site, entry, fps, frames, duration, size, dir, signal, emit, workers, first = 0, crop = true, lookahead, pages, retire }) {
  const began = performance.now();
  const rate = typeof fps === 'number' ? fps : Number(fps?.fps);
  if (!(rate > 0) || !Number.isInteger(frames) || frames <= 0 || !(duration > 0) || !Number.isInteger(first) || first < 0) throw new TypeError('macPages: fps, frames, duration and first must be positive');
  if (!(size?.w > 0 && size?.h > 0) || typeof emit !== 'function' || !dir) throw new TypeError('macPages: size, dir and emit are needed');
  const into = resolve(dir);
  /** @type {unknown} the first thing that went wrong: every page stops on it */
  let failure = null;
  /** @type {FilmPage[]} */
  const open = [];
  /** @type {(() => void)[]} pages waiting for room ahead of what is told */
  let waiting = [];
  const wake = () => { const all = waiting; waiting = []; for (const go of all) go(); };
  const fail = (/** @type {unknown} */ e) => {
    if (failure) return;
    const said = e instanceof Error ? e.message : String(e);
    const at = said.indexOf(REFUSED);
    failure = signal?.aborted ? new Error('cancelled') : at >= 0 ? new MacPagesUnsupported(said.slice(at + REFUSED.length).split('\n')[0]) : e;
    wake();
  };
  const check = () => { if (failure) throw failure; if (signal?.aborted) { fail(new Error('cancelled')); throw failure; } };
  /* a page in the middle of a frame is let go of at once */
  const aborted = () => { fail(new Error('cancelled')); for (const page of open) void page.close().catch(() => {}); };
  signal?.addEventListener('abort', aborted, { once: true });

  let scale = 1;
  /** A page of the film that draws its pages alone, on nothing, at the output's scale. */
  const openPage = async () => {
    const page = await FilmPage.open(browser, site.url, entry, { scale, transparent: true });
    open.push(page);
    if (failure) { await page.close().catch(() => {}); throw failure; }
    await page.page.addStyleTag({ content: 'html, body { background: transparent !important; } [data-film-captions] { visibility: hidden !important; }' });
    const film = await page.page.evaluate(prepare, { REFUSED, only: pages?.only ?? null, skip: pages?.skip ?? [], under: !!pages?.under, clips: pages?.clips ?? [], placed: !!pages?.placed });
    const tab = { page, film, warm: false, told: 0, /** what had come and gone when the reading it waits for was asked: -1 when it waits for none */ reading: -1,
      /** @type {{ sum: string, shot: Shot, told: Promise<Shot> } | null} the last picture no reading told */ last: null };
    tabs.push(tab);
    return tab;
  };
  /** @typedef {Awaited<ReturnType<typeof openPage>>} Tab */

  /** @typedef {{ file: string | null, x: number, y: number, once?: boolean }} Shot */
  /** @type {Map<number, Promise<Shot>>} each picture read alike, drawn once by whichever page reads it first */
  const states = new Map();
  /** @type {[number, boolean][]} their numbers as they came (true) and went (false): each page is told what it has not heard of */
  const order = [];
  /** @type {any[]} the pages opened */
  const tabs = [];
  /* A picture a reading tells may show again any time later, so it is kept; in a long film of animated scenes that
     is every frame's (tens of thousands, gigabytes). One no stretch has shown for a while is let go of (`retire`
     says its file is done with): what reads the same after that is drawn again. A page that was already reading
     when it went may still say it is drawn, so it is kept until every such reading is back; a page told it went
     stops at it, as at any picture not drawn (it never goes back for one, see the top of this file). */
  const KEEP = 2;
  let toldTo = 0;
  const sweep = () => {
    const floor = Math.min(Infinity, ...tabs.filter((t) => t.reading >= 0).map((t) => t.reading));
    for (const [key, state] of states) {
      if (!state.leaving || state.leaving > floor) continue;
      states.delete(key);
      void state.shot.then((s) => { if (s.file) retire?.(s.file); }, () => {});
    }
  };
  const forget = () => {
    if (typeof retire !== 'function') return;
    for (const [key, state] of states) if (!state.leaving && state.last < toldTo - KEEP) state.leaving = order.push([key, false]);
    sweep();
  };
  const NOTHING = Promise.resolve(/** @type {Shot} */ ({ file: null, x: 0, y: 0 }));
  let pictures = 0, intervals = 0, firstMs = -1;
  /* where the pages' time went, summed over them (ms): reading, seeking, taking a picture, keeping it */
  const spent = { read: 0, seek: 0, shot: 0, keep: 0, shots: 0 };
  const timed = async (/** @type {'read' | 'seek' | 'shot' | 'keep'} */ what, /** @type {() => any} */ run) => { const from = performance.now(); try { return await run(); } finally { spent[what] += performance.now() - from; } };
  /** whether a page closed before the end asked for anything out of the film's folder */
  let external = false;

  /** @param {Tab} tab @param {{ x: number, y: number, w: number, h: number } | null} part @returns {Promise<Buffer>} */
  const capture = async (tab, part) => {
    const { cdp } = tab.page;
    const clip = part ? { x: part.x / scale, y: part.y / scale, width: part.w / scale, height: part.h / scale, scale: 1 }
      : { x: 0, y: 0, width: tab.film.width, height: tab.film.height, scale: 1 };
    for (let tries = 1; ; tries++) {
      try {
        const { data } = await inTime(cdp.send('Page.captureScreenshot', { format: 'png', clip, fromSurface: true, optimizeForSpeed: true }),
          CAPTURE_MS, `the picture did not come within ${CAPTURE_MS / 1000} s`);
        return Buffer.from(data, 'base64');
      } catch (e) {
        if (tries >= CAPTURE_TRIES || !/Unable to capture screenshot/i.test(e instanceof Error ? e.message : '')) throw e;
        await tab.page.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(undefined)))));
      }
    }
  };

  /** The picture of the film's frame f, drawn by a page and written; `untold`: one no reading told, which may be the picture before it `again`. @param {Tab} tab @param {number} f @param {string} box @param {boolean} untold */
  const draw = async (tab, f, box, untold) => {
    let part = crop ? cropOf(box, scale, size) : null;
    if (part && !(part.w > 0 && part.h > 0)) return { shot: { file: null, x: 0, y: 0 }, written: Promise.resolve(), sum: '', again: false };
    const t = secondOf(first + f, rate, duration);
    await timed('seek', () => tab.page.seek(t));
    /* a page's first picture comes out a little off the rest (render.mjs): one is taken and thrown away */
    if (!tab.warm) { await capture(tab, null); tab.warm = true; }
    let png = await timed('shot', () => capture(tab, part));
    spent.shots++;
    let got = pngSize(png);
    /* a part that did not come out as the pixels asked for (a scale that is no whole number): the whole frame */
    if (part && (got?.w !== part.w || got?.h !== part.h)) { part = null; png = await capture(tab, null); got = pngSize(png); }
    if (!part && (got?.w !== size.w || got?.h !== size.h)) throw new Error(`${REFUSED}the pages' picture is ${got?.w} × ${got?.h}, the output ${size.w} × ${size.h}`);
    const x = part?.x ?? 0, y = part?.y ?? 0;
    /* a picture no reading told (a scene a script draws), the same as the one this page took before it: that one */
    const sum = untold ? `${createHash('sha1').update(png).digest('hex')} ${x} ${y}` : '';
    if (untold && tab.last?.sum === sum) return { shot: tab.last.shot, written: Promise.resolve(), again: true };
    const file = join(into, `mac-pages-${String(++pictures).padStart(6, '0')}.png`);
    return { shot: { file, x, y, ...(untold ? { once: true } : {}) }, written: writeFile(file, png), sum, again: false };
  };

  /** Frames [a, b) read and drawn by a page: the stretches of one picture in them. @param {Tab} tab @param {{ a: number, b: number }} part */
  const drawStretch = async (tab, { a, b }, index) => {
    /* a picture no reading told is kept as one over the frames after it in this stretch, not for a later one: told
       `once`, its file may be gone by then */
    tab.last = null;
    const times = [];
    for (let f = a; f < b; f++) times.push(secondOf(first + f, rate, duration));
    /** @type {{ a: number, b: number, shot: Promise<Shot> }[]} */
    const runs = [];
    /** @type {Promise<unknown>[]} */
    const writes = [];
    for (let at = 0; at < times.length;) {
      check();
      const known = order.slice(tab.told);
      tab.told = tab.reading = order.length;
      /* read on to the next picture not drawn yet: the page stops there, and it is drawn before the page goes on */
      const { keys, boxes } = await timed('read', () => tab.page.page.evaluate(scan, { times: times.slice(at), known, REFUSED }));
      if (!keys.length) throw new Error('macPages: a reading read nothing');
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i], f = a + at + i;
        const state = key ? states.get(key) : null;
        /* shown again: kept on, and said to the pages told it had gone */
        if (state) { state.last = Math.max(state.last, index); if (state.leaving) { state.leaving = 0; order.push([key, true]); } }
        let shot = key === 0 ? NOTHING : state?.shot ?? null;
        if (!shot) {
          /* said to be this page's before it is drawn: another page reading the same picture waits for this one */
          /** @type {(s: Shot) => void} */
          let done = () => {};
          /** @type {(e: unknown) => void} */
          let failed = () => {};
          shot = new Promise((yes, no) => { done = yes; failed = no; });
          shot.catch(() => {});
          if (key != null) { states.set(key, { shot, last: index, leaving: 0 }); order.push([key, true]); }
          try {
            const drawn = await draw(tab, f, boxes[i], key == null);
            if (drawn.again) { done(drawn.shot); shot = tab.last?.told ?? shot; } else {
              writes.push(drawn.written.then(() => done(drawn.shot), failed));
              tab.last = key == null && drawn.sum ? { sum: drawn.sum, shot: drawn.shot, told: shot } : null;
            }
          } catch (e) { failed(e); throw e; }
        }
        const last = runs.at(-1);
        if (last && last.shot === shot) last.b = f + 1; else runs.push({ a: f, b: f + 1, shot });
      }
      at += keys.length;
      tab.reading = -1;
      sweep();
    }
    await Promise.all(writes);
    return Promise.all(runs.map(async (r) => ({ a: r.a, b: r.b, ...(await r.shot) })));
  };

  try {
    check();
    await mkdir(into, { recursive: true });
    let tab = await openPage();
    /* the output is the stage at one scale: the page is opened again at it when it is not 1 */
    scale = size.w / tab.film.width;
    if (Math.abs(tab.film.height * scale - size.h) > 0.5) throw new MacPagesUnsupported(`the output (${size.w} × ${size.h}) is not the film's stage (${tab.film.width} × ${tab.film.height}) at one scale`);
    if (scale !== 1) { open.splice(open.indexOf(tab.page), 1); await tab.page.close(); tab = await openPage(); }
    check();

    const parts = stretches(frames);
    const count = Math.max(1, Math.min(Math.floor(workers ?? defaultWorkers(parts.length)), parts.length));
    const ahead = Math.max(count, Math.floor(lookahead ?? count * 3));
    /** @type {Map<number, (Shot & { a: number, b: number })[]>} the stretches drawn and not told yet */
    const drawn = new Map();
    let next = 0, told = 0;
    /** @type {Promise<void> | null} */
    let telling = null;
    /* told in order, by one teller at a time: a stretch drawn ahead of one still being drawn waits for it */
    const tell = () => {
      if (failure || !drawn.has(told)) return;
      // Set the guard before emit can throw synchronously. Otherwise the
      // finally can clear it before assignment and strand the other workers.
      telling ??= Promise.resolve().then(async () => {
        try {
          while (!failure && drawn.has(told)) {
            const runs = /** @type {(Shot & { a: number, b: number })[]} */ (drawn.get(told));
            drawn.delete(told);
            for (const r of runs) {
              check();
              await emit({ a: r.a, b: r.b, file: r.file, x: r.x, y: r.y, ...(r.once ? { once: true } : {}) });
              intervals++;
              if (firstMs < 0) firstMs = performance.now() - began;
            }
            told++;
            toldTo = told;
            forget();
            wake();
          }
        } catch (e) { fail(e); } finally { telling = null; }
        if (!failure && drawn.has(told)) tell();
      });
    };
    /* every page of the film looked at once, at its middle, before long: one that is refused is refused in the film's
       first second, not when the frames reach it. By a page of its own, closed after: one that draws only ever goes
       forwards (see the top of this file) */
    const look = async (/** @type {Promise<Tab> | Tab} */ opening) => {
      try {
        const mine = await opening;
        const from = first / rate, to = (first + frames) / rate;
        const times = mine.film.pages.filter((p) => p.end > from && p.at < to)
          .map((p) => Math.min(duration - 1e-4, Math.max(0, (Math.max(p.at, from) + Math.min(p.end, to)) / 2)));
        for (let i = 0; i < times.length; i += 8) { check(); await mine.page.page.evaluate(scan, { times: times.slice(i, i + 8), all: true, REFUSED }); }
        external ||= mine.page.externalRequests.size > 0;
        open.splice(open.indexOf(mine.page), 1);
        await mine.page.close().catch(() => {});
      } catch (e) { fail(e); }
    };
    /** @param {Promise<Tab> | Tab} opening */
    const work = async (opening) => {
      try {
        const mine = await opening;
        while (!failure && next < parts.length) {
          /* no further ahead of what is told than `ahead` stretches: their pictures are kept until then */
          if (next - told >= ahead) { await new Promise((go) => waiting.push(() => go(undefined))); continue; }
          const i = next++;
          drawn.set(i, await drawStretch(mine, parts[i], i));
          tell();
        }
      } catch (e) { fail(e); }
    };
    /* the first page starts on the first stretch while the others open and the film is looked over; with one page
       drawing, it is looked over before any frame (the page that opened first does it, another one draws) */
    /** @type {Promise<void>[]} */
    const all = [];
    if (!tab.film.pages.length) all.push(work(tab));
    else if (count === 1) { await look(tab); check(); all.push(work(openPage())); }
    else { all.push(work(tab), look(openPage())); }
    for (let i = 1; i < count; i++) all.push(work(openPage()));
    await Promise.all(all);
    while (telling) await telling;
    check();
    if (told !== parts.length) throw new Error(`macPages: ${told} of ${parts.length} stretches told`);
    return { frames, intervals, pictures, workers: count, external: external || open.some(page=>page.externalRequests.size>0), firstMs: Math.round(firstMs), ms: Math.round(performance.now() - began), spent };
  } catch (e) {
    fail(e);
    throw failure;
  } finally {
    signal?.removeEventListener('abort', aborted);
    await Promise.allSettled(open.map((page) => page.close()));
  }
}
