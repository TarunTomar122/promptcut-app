// @ts-check
/**
 * The captions of a film as pictures to lay over it, for an export that reads its footage itself: each stretch of
 * frames over which the captions stand still drawn once, alone and on nothing, by the film's own page (timeline.mjs
 * drawCaptions, the file's STYLE as the page reads it), cut to what is painted.
 *
 * A picture holds from frame `a` up to, not including, frame `b`. Frame f is the film at min(f / fps, duration − 1e-4),
 * as render.mjs draws it, and a cue is on from its start up to, not including, its end, as the page has it: the
 * stretches are counted from those two and nothing else, and what is on in each is asked of the page.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { deflateSync, inflate } from 'node:zlib';
import { FilmPage } from './host.mjs';

const inflated = promisify(inflate);

/** @typedef {{ a: number, b: number, file: string, x: number, y: number }} CaptionPicture */

/* how many pages draw the pictures at once */
const PAGES = 4;

/**
 * The first frame at or after second `x` (`after`: after it), up to `frames`: the frame's second is counted as the
 * page is given it, so a time that falls on a frame lands on the side the page puts it.
 * @param {number} x @param {number} fps @param {number} frames @param {number | null} duration @param {boolean} [after]
 */
export function frameAt(x, fps, frames, duration, after = false) {
  const at = (/** @type {number} */ f) => (duration == null ? f / fps : Math.min(f / fps, duration - 1e-4));
  const reached = (/** @type {number} */ f) => (after ? at(f) > x : at(f) >= x);
  let f = Math.max(0, Math.min(frames, Math.ceil(x * fps) - 1));
  while (f > 0 && reached(f - 1)) f--;
  while (f < frames && !reached(f)) f++;
  return f;
}

const CRC = Uint32Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
/** A PNG's chunk. @param {string} type @param {Buffer} data */
function chunk(type, data) {
  const out = Buffer.alloc(data.length + 12);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'latin1');
  data.copy(out, 8);
  let c = 0xffffffff;
  for (let i = 4; i < data.length + 8; i++) c = CRC[(c ^ out[i]) & 255] ^ (c >>> 8);
  out.writeUInt32BE((c ^ 0xffffffff) >>> 0, data.length + 8);
  return out;
}

/**
 * A picture of the whole frame cut to what is painted in it: the PNG of that box alone, the same pixels, and where its
 * corner is. `null`: nothing is painted. `undefined`: not a PNG read here (8 bits of red, green, blue and alpha, not
 * interlaced: what the browser writes).
 *
 * The frame is clear but for a few rows, so only those are worked out: a row whose bytes are all zero under a clear
 * row is clear whatever its filter.
 * @param {Buffer} png @returns {Promise<{ png: Buffer, x: number, y: number, w: number, h: number } | null | undefined>}
 */
export async function inked(png) {
  if (png.length < 33 || png.toString('latin1', 12, 16) !== 'IHDR' || png[24] !== 8 || png[25] !== 6 || png[28] !== 0) return undefined;
  const w = png.readUInt32BE(16), h = png.readUInt32BE(20), row = w * 4, step = row + 1;
  const parts = [];
  for (let i = 8; i + 12 <= png.length;) {
    const size = png.readUInt32BE(i);
    if (png.toString('latin1', i + 4, i + 8) === 'IDAT') parts.push(png.subarray(i + 8, i + 8 + size));
    i += size + 12;
  }
  /* (in one piece: read a little at a time, as it is by default, it takes ten times as long) */
  const raw = await inflated(parts.length === 1 ? parts[0] : Buffer.concat(parts), { chunkSize: step * h + 64 });
  if (raw.length !== step * h) return undefined;
  const clear = Buffer.alloc(row);
  /** @type {Map<number, Buffer>} the rows with something painted, as pixels */
  const rows = new Map();
  let before = clear, x0 = w, x1 = 0;
  for (let y = 0; y < h; y++) {
    const at = y * step + 1;
    if (before === clear && !raw.compare(clear, 0, row, at, at + row)) continue;
    const kind = raw[at - 1], line = raw.subarray(at, at + row);
    if (kind > 4) return undefined;
    if (kind === 1) for (let x = 4; x < row; x++) line[x] += line[x - 4];
    else if (kind === 2) for (let x = 0; x < row; x++) line[x] += before[x];
    else if (kind === 3) for (let x = 0; x < row; x++) line[x] += ((x >= 4 ? line[x - 4] : 0) + before[x]) >> 1;
    else if (kind === 4) {
      for (let x = 0; x < row; x++) {
        const a = x >= 4 ? line[x - 4] : 0, b = before[x], c = x >= 4 ? before[x - 4] : 0;
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        line[x] += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
    }
    let first = 3;
    while (first < row && !line[first]) first += 4;
    if (first >= row) {
      /* nothing seen in it: clear, if it is nothing at all (the rows under it are then told as the rows above were) */
      before = line.equals(clear) ? clear : line;
      continue;
    }
    let last = row - 1;
    while (!line[last]) last -= 4;
    x0 = Math.min(x0, first >> 2); x1 = Math.max(x1, (last >> 2) + 1);
    rows.set(y, line);
    before = line;
  }
  if (!rows.size) return null;
  const ys = [...rows.keys()], y0 = ys[0], y1 = /** @type {number} */ (ys.at(-1)) + 1, cw = x1 - x0, ch = y1 - y0;
  const cut = Buffer.alloc((cw * 4 + 1) * ch);
  for (const [y, line] of rows) line.copy(cut, (y - y0) * (cw * 4 + 1) + 1, x0 * 4, x1 * 4);
  const head = Buffer.alloc(13);
  head.writeUInt32BE(cw, 0); head.writeUInt32BE(ch, 4); head[8] = 8; head[9] = 6;
  return { png: Buffer.concat([png.subarray(0, 8), chunk('IHDR', head), chunk('IDAT', deflateSync(cut, { level: 1 })), chunk('IEND', Buffer.alloc(0))]), x: x0, y: y0, w: cw, h: ch };
}

/**
 * The pictures of stretches in order as one list: a picture that goes on into the next stretch unchanged is one.
 * @param {(CaptionPicture[] | null | undefined)[]} stretches @returns {CaptionPicture[]}
 */
export function joinedPictures(stretches) {
  /** @type {CaptionPicture[]} */
  const out = [];
  for (const piece of stretches.flat()) {
    if (!piece) continue;
    const last = out.at(-1);
    if (last && last.b === piece.a && last.file === piece.file && last.x === piece.x && last.y === piece.y) last.b = piece.b;
    else out.push({ ...piece });
  }
  return out;
}

/**
 * The film's caption tracks as it stands in the page: which are drawn, whether one is under a clip, when the cues on
 * can change, and whether a word said or not yet said looks any different. Run in the page.
 */
function captionFacts() {
  const stage = /** @type {any} */ (window).__filmEditor?.stage;
  if (!stage?.captionBoundaries) return null;
  const layers = /** @type {HTMLElement[]} */ ([...document.querySelectorAll('[data-film-captions]')])
    .filter((el) => getComputedStyle(el).visibility !== 'hidden')
    .map((el) => Number(el.dataset.filmCaptions));
  const pictures = (stage.clips() ?? []).filter((/** @type {any} */ c) => c.kind !== 'sound' && !c.hidden && !c.disabled && !c.missing);
  let wordsStyled = false, unread = false;
  const visit = (/** @type {CSSRuleList} */ rules) => {
    for (const rule of rules) {
      if (rule instanceof CSSStyleRule && /\.(past|future)\b/.test(rule.selectorText)) wordsStyled = true;
      const inside = /** @type {any} */ (rule).cssRules;
      if (inside?.length) visit(inside);
    }
  };
  for (const sheet of document.styleSheets) { try { visit(sheet.cssRules); } catch { unread = true; } }
  return {
    layers,
    under: layers.some((ti) => pictures.some((/** @type {any} */ c) => c.ti < ti)),
    boundaries: /** @type {number[]} */ (stage.captionBoundaries()),
    wordsStyled: wordsStyled || unread,
  };
}

/**
 * The page drawn at second t, and its captions told: none on (`null`), or what is on (`key`: its elements, as
 * written), its timed words' seconds, and whether it moves. Run in the page: the same calls a host's seek makes
 * (host.mjs), without the waits for video, which is off here.
 * @param {[number, boolean]} given
 */
async function drawnCaptions([t, classes]) {
  const w = /** @type {any} */ (window);
  w.filmHost?.time?.(t, 0);
  await w.film.frame(t, { sample: 0, samples: 1, preview: false });
  w.filmHost?.settle?.(t);
  const layers = /** @type {HTMLElement[]} */ ([...document.querySelectorAll('[data-film-captions]')]).filter((el) => el.querySelector('.cue') && getComputedStyle(el).visibility !== 'hidden');
  if (!layers.length) return null;
  let moving = false, key = '';
  /** @type {number[]} */
  const words = [];
  for (const layer of layers) {
    if (layer.getAnimations({ subtree: true }).some((a) => a.playState !== 'idle')) moving = true;
    const html = layer.innerHTML;
    key += `${layer.dataset.filmCaptions}\n${classes ? html : html.replace(/ class="(?:past|future)?"/g, '').replace(/ (past|future)"/g, '"').replace(/class="(?:past|future) /g, 'class="')}\n`;
    for (const el of /** @type {HTMLElement[]} */ ([...layer.querySelectorAll('.cue-text, .cue-text *')])) {
      if (el.dataset.t != null) words.push(Number(el.dataset.t));
      const s = getComputedStyle(el);
      if (parseFloat(s.transitionDuration) > 0 || parseFloat(s.transitionDelay) > 0) moving = true;
    }
  }
  return { key, words, moving };
}

/**
 * A film's captions as pictures over its frames: `[{ a, b, file, x, y }]`, each PNG (transparent but for the words,
 * cut to them) laid with its corner at pixel x, y of the output from frame a up
 * to, not including, frame b; in order,
 * none over another. `[]`: no caption is ever on. `null`: not something pictures can stand for (captions that move:
 * an animation or a transition in their style; a caption track under a clip; an output that is not the stage's shape).
 *
 * One caption track with cues of their own lines is what this is made for; tracks drawn together and cues on at once
 * are drawn as the page stacks them, one picture for each set on. Timed words (`<00:00:01.000>`) are one picture when
 * no rule styles a word said or not yet said (`:past`, `:future`), else one for each stretch between words.
 *
 * `film` is left as it is: the pictures are drawn in pages of their own (up to four, side by side), in its browser,
 * opened and closed here. The same words in the same place again are the same file.
 *
 * `progress(upto, rows)`: told as the pictures are drawn, in the film's order: every picture that starts before frame
 * `upto` is made, and `rows()` are those, joined as the whole list is. Cut to frames before `upto` they are what the
 * whole list cut the same way will be (its last may go on further once more is drawn). Not told when nothing is
 * drawn (no captions), and what was told counts for nothing when the answer is null.
 * @param {{ film: FilmPage, fps: number, frames: number, size: { w: number, h: number }, dir: string, signal?: AbortSignal,
 *   progress?: (upto: number, rows: () => CaptionPicture[]) => void }} opts
 * @returns {Promise<CaptionPicture[] | null>}
 */
export async function macCaptions({ film, fps, frames, size, dir, signal, progress, over = false }) {
  const meta = film?.meta;
  if (!meta || !(meta.width > 0) || !(meta.height > 0) || !(fps > 0) || !Number.isInteger(frames) || frames < 0 || !(size?.w > 0) || !(size?.h > 0)) return null;
  const scale = size.w / meta.width;
  if (Math.round(meta.height * scale) !== size.h) return null;
  signal?.throwIfAborted();
  /* asked of the film's own page first: a film without captions opens nothing */
  const before = await film.page.evaluate(captionFacts);
  if (!before) return null;
  if (!before.layers.length || !before.boundaries.length || !frames) return [];
  /* captions with a clip over them: only for a caller that lays what is over them itself (`over`) */
  if (before.under && !over) return null;
  const duration = meta.duration ?? null;
  const at = (/** @type {number} */ f) => (duration == null ? f / fps : Math.min(f / fps, duration - 1e-4));
  /* a picture costs the browser a frame of its own (some 30 ms): a few pages draw them side by side */
  const stretches = new Set(before.boundaries.map((x) => frameAt(x, fps, frames, duration))).size;
  const pages = await Promise.all(Array.from({ length: Math.max(1, Math.min(PAGES, Math.ceil(stretches / 16))) }, () => FilmPage.open(film.browser, film.origin, film.entry, { scale, transparent: true })
    .then(async (page) => {
      try {
        await page.page.addStyleTag({ content: 'html, body { background: transparent !important; }' });
        await page.page.evaluate(() => { for (const c of /** @type {any} */ (window).__filmEditor?.stage.clips() ?? []) c.hidden = true; });
      } catch (e) { await page.close().catch(() => {}); throw e; }
      return page;
    })).map((opening) => opening.catch((e) => e instanceof Error ? e : new Error(String(e)))));
  const stop = new AbortController();
  const halt = () => stop.abort(signal?.reason);
  signal?.addEventListener('abort', halt, { once: true });
  try {
    const failed = pages.find((p) => p instanceof Error);
    if (failed) throw failed;
    signal?.throwIfAborted();
    const open = /** @type {FilmPage[]} */ (pages);
    const facts = await open[0].page.evaluate(captionFacts);
    if (!facts) return null;
    /* the frames a cue comes on or goes off at, in order, and the stretches between them */
    const cuts = [...new Set([0, frames, ...facts.boundaries.map((x) => frameAt(x, fps, frames, duration))])].sort((a, b) => a - b);
    mkdirSync(dir, { recursive: true });
    /** @type {Map<string, Promise<{ file: string, x: number, y: number } | null | undefined>>} the pictures made, by what is in them (undefined: none can be) */
    const made = new Map();
    /**
     * A picture of what the page shows now, cut to what is painted (null: nothing is; undefined: not as the output is).
     * The whole frame is asked for, as an export asks (FilmPage.capture), and cut here: a part asked of the browser
     * has some lines' letters drawn a part of a pixel aside, no longer the frame's own.
     * @param {FilmPage} page @param {number} n its first frame
     */
    const picture = async (page, n) => {
      const whole = await page.capture({ format: 'png' });
      if (whole.readUInt32BE(16) !== size.w || whole.readUInt32BE(20) !== size.h) return undefined;
      const cut = await inked(whole);
      if (cut === null) return null;
      const file = join(dir, `captions-${n}.png`);
      writeFileSync(file, cut?.png ?? whole);
      return { file, x: cut?.x ?? 0, y: cut?.y ?? 0 };
    };
    /**
     * The pictures of frames a to b, drawn in `page`; null: they can not stand for them.
     * @param {FilmPage} page @param {number} a @param {number} b @param {boolean} whole not cut at its words yet
     * @returns {Promise<CaptionPicture[] | null>}
     */
    const stretch = async (page, a, b, whole) => {
      stop.signal.throwIfAborted();
      const drawn = await page.page.evaluate(drawnCaptions, /** @type {[number, boolean]} */ ([at(a), facts.wordsStyled]));
      if (!drawn) return [];
      if (drawn.moving) return null;
      /* words that look said or not yet said: the stretch is cut where one turns, and each piece drawn */
      if (whole && facts.wordsStyled && drawn.words.length) {
        const inside = [...new Set([a, b, ...drawn.words.flatMap((x) => [frameAt(x, fps, frames, duration), frameAt(x, fps, frames, duration, true)]).filter((f) => f > a && f < b)])].sort((p, q) => p - q);
        if (inside.length > 2) {
          /** @type {CaptionPicture[]} */
          const pieces = [];
          for (let i = 0; i + 1 < inside.length; i++) {
            const piece = await stretch(page, inside[i], inside[i + 1], false);
            if (!piece) return null;
            pieces.push(...piece);
          }
          return pieces;
        }
      }
      /* the same words in the same place are one picture, drawn by the page that came to them first */
      let known = made.get(drawn.key);
      if (!known) made.set(drawn.key, known = picture(page, a));
      const pic = await known;
      return pic === undefined ? null : pic ? [{ a, b, ...pic }] : [];
    };
    /** @type {(CaptionPicture[] | null)[]} */
    const drawnStretches = new Array(cuts.length - 1);
    let next = 0, unfit = false, told = 0;
    await Promise.all(open.map(async (page) => {
      try {
        while (!unfit && next < cuts.length - 1) {
          const i = next++;
          drawnStretches[i] = await stretch(page, cuts[i], cuts[i + 1], true);
          if (!drawnStretches[i]) unfit = true;
          else if (progress && i === told) {
            /* the pages draw side by side: only what is drawn with nothing missing before it is told */
            while (told < cuts.length - 1 && drawnStretches[told]) told++;
            const upto = told;
            progress(cuts[upto], () => joinedPictures(drawnStretches.slice(0, upto)));
          }
        }
      } catch (e) { stop.abort(e); throw e; }
    }));
    if (unfit) return null;
    return joinedPictures(drawnStretches);
  } finally {
    signal?.removeEventListener('abort', halt);
    await Promise.all(pages.map((p) => (p instanceof Error ? null : p.close().catch(() => {}))));
  }
}
