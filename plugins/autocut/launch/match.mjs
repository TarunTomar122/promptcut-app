/**
 * The match-cut montage's shots: for an anchor (a shape held in one place in the frame, or a logo held in the middle),
 * many moments of archive films are looked through and the ones where the anchor works are kept, each framed so the
 * anchor sits where it sits in every other shot.
 *
 * Films are searched with the plan's terms, a small copy of each is downloaded, its shots found by ffmpeg's scene
 * detection and a frame from the middle of several of them set out on numbered sheets (tick marks every tenth on each
 * frame's edges). The person's AI agent looks at the sheets and says which frames work: for a horizon, the height the
 * line crosses the frame at; for a circle, its box; for a logo, the calm, textured ones. Each kept frame is then framed
 * (`frameShot`: the crop that puts the shape at the anchor's place, a zoom no larger than the picture can bear) and the
 * seconds around it cut into the project.
 */
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { askAgent } from '../agent.mjs';
import { cutShot, download, itemFiles, searchArchive } from './archive.mjs';
import { grab, horizonOf, picture, probe, sceneCuts, sheet, SHEET_LETTERS, tone, writeJpeg } from './sheet.mjs';

/** A few at a time. */
function limit(most) {
  let active = 0;
  const waiting = [];
  const next = () => { if (active < most && waiting.length) { active++; waiting.shift()(); } };
  return async (work) => {
    await new Promise((resolve) => { waiting.push(resolve); next(); });
    try { return await work(); } finally { active--; next(); }
  };
}

/** A frame's print: its brightness on an 8 × 6 grid, to tell two frames of one shot. */
function printOf(tile) {
  const out = new Float32Array(48);
  const cw = tile.w / 8, ch = tile.h / 6;
  for (let gy = 0; gy < 6; gy++) for (let gx = 0; gx < 8; gx++) {
    let sum = 0, n = 0;
    for (let y = Math.floor(gy * ch); y < Math.floor((gy + 1) * ch); y += 3) for (let x = Math.floor(gx * cw); x < Math.floor((gx + 1) * cw); x += 3) {
      const at = (y * tile.w + x) * 3;
      sum += tile.data[at] + tile.data[at + 1] + tile.data[at + 2]; n++;
    }
    out[gy * 8 + gx] = sum / n / 3;
  }
  return out;
}
const alike = (a, b) => a.reduce((sum, v, i) => sum + Math.abs(v - b[i]), 0) / a.length < 10;

/** A copy of a frame with small cyan marks at its sides at height `y` (a fraction): the edge found there. */
function marked(tile, y) {
  const out = picture(tile.w, tile.h);
  tile.data.copy(out.data);
  const row = Math.round(y * tile.h);
  for (let dy = -2; dy <= 2; dy++) {
    const r = row + dy;
    if (r < 0 || r >= tile.h) continue;
    for (const [x0, x1] of [[0, 18 - Math.abs(dy) * 4], [tile.w - 18 + Math.abs(dy) * 4, tile.w]]) {
      for (let x = x0; x < x1; x++) { const at = (r * tile.w + x) * 3; out.data[at] = 0; out.data[at + 1] = 230; out.data[at + 2] = 255; }
    }
  }
  return out;
}

export const ANCHORS = Object.freeze(['horizon', 'circle', 'logo']);
const TILE_W = 256, COLS = 5, PER_SHEET = 25;
/** How far past filling the frame a shot may be zoomed to put its shape in place (the pictures are small and old). */
const MOST_ZOOM = 1.7;
/** A shot's place for its shape may be this far off (a fraction of the frame's height) when the picture runs out. */
const MOST_OFF = 0.05;

/* searched after the plan's own terms, so there are always films enough to look through */
export const FALLBACK_TERMS = Object.freeze({
  /* the planet's curved edge from orbit first: the films that hold the most horizons */
  horizon: ['earth views', 'scenics', 'ocean', 'desert', 'travelogues', 'clouds', 'aerial', 'sunset'],
  circle: ['astronomy', 'moon', 'wheels', 'clocks', 'machines', 'kitchen', 'eye', 'records'],
  logo: ['ocean', 'clouds', 'forests', 'snow', 'agriculture', 'textiles', 'water'],
});

/* what each anchor asks of a shot, said to the agent */
const ASK = {
  horizon: {
    what: 'a HORIZON-LIKE EDGE: one long, nearly level edge running across most of the frame (at least two thirds of its '
      + 'width) that divides it into a part above and a part below — the horizon of a sea, a desert or a plain, the rim of a '
      + 'planet or a hill, the edge of a field or a road, a rooftop line, a table top or counter, a wall meeting a floor, '
      + 'the water line of a pool or a glass. Like the launch film where every shot is a curved horizon at the same height '
      + '(a planet\'s edge, the crust of a loaf, a leaf, a plate), the THINGS can be anything; the EDGE is what rhymes',
    answer: '"y": where that line crosses the middle of the frame, as a fraction of the frame\'s height from its top (0 top, 1 bottom), two decimals',
    example: '[{"f":"A3","y":0.62,"q":3},{"f":"B7","y":0.48,"q":2}]',
    extra: 'Small cyan arrows at a frame\'s sides mark an edge found there by machine: often the horizon, sometimes not. '
      + 'Something may stand in front of the line (a ship, a tree, a person far away) as long as the line reads on both sides of it. '
      + 'Reject frames where the line is tilted more than about 8 degrees or is only a short edge.',
  },
  circle: {
    what: 'one clear ROUND shape, whole and inside the frame, that the eye goes to: a sun, moon or planet, a wheel, a clock face, a plate or bowl seen from above, a lens, an eye, a ball, a dish, a round window',
    answer: '"box": [left, top, right, bottom] of that round shape, each a fraction of the frame (0–1, two decimals; the ticks mark tenths)',
    example: '[{"f":"A3","box":[0.38,0.22,0.66,0.6],"q":3}]',
    extra: 'Reject frames where the round shape is cut off by the frame edge or smaller than a tenth of the frame\'s height.',
  },
  logo: {
    what: 'a CALM, TEXTURED, interesting picture with no strong subject in its middle, where a logo set in the centre would read clearly: grass, water surfaces, sand, clouds, foliage, fabric, tiles, a crowd or a city seen from far away, wood, snow, waves',
    answer: 'nothing more than its name and quality',
    example: '[{"f":"A3","q":3},{"f":"C1","q":2}]',
    extra: 'Reject frames with a face, a person or an object in the middle, busy pictures, and dark ones.',
  },
};

/** The prompt that asks which frames on the sheets work for the anchor. */
export function matchPrompt(anchor, sheets, need = 24) {
  const ask = ASK[anchor];
  return [
    'You are picking shots for a MATCH-CUT MONTAGE in the style of current AI-lab launch films: old archive footage cut',
    'fast (three or four shots a second) while one thing stays fixed in the frame, so the shots rhyme.',
    `Every shot here must have ${ask.what}.`,
    '',
    `Look at every sheet below (use the Read tool on each file). Each sheet holds numbered frames from public-domain films${anchor === 'logo' ? '' : ' with yellow tick'}`,
    anchor === 'logo' ? '' : 'marks every tenth along each frame\'s edges (the longer one at the half) to read places off.',
    ...sheets.map((s) => `- ${s.file}: frames ${s.names[0]}–${s.names.at(-1)}, left to right, top to bottom`),
    '',
    'Answer for each frame that works, best first:',
    `- "f": its name; ${ask.answer}; "q": how well it works, 1 to 3 (3: striking and beautiful, the shape reads at once).`,
    `- ${ask.extra}`,
    '- Reject title cards, credits and any frame with words, black or washed-out frames, blurred frames in the middle of',
    '  a cut or fade, frames whose subject is a person or people (far-away figures are fine), weapons, and anything',
    '  violent, medical or offensive.',
    '- The shape must read at a glance, but the frames need not be beautiful on their own: in a fast montage the rhyme',
    `  carries them. Take every frame where it clearly holds: the film needs about ${need} of them.`,
    '',
    'Answer with a JSON array only, no other text:',
    ask.example,
  ].filter((line, i, all) => line !== '' || all[i - 1] !== '').join('\n');
}

const fraction = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1 ? Math.round(v * 1000) / 1000 : null);

/** The agent's answer: frames named on the sheets once each, with a readable place for the anchor. Null when unreadable. */
export function parseMatches(text, anchor, names) {
  const at = String(text ?? '').indexOf('['), end = String(text ?? '').lastIndexOf(']');
  if (at < 0 || end <= at) return null;
  let items;
  try { items = JSON.parse(text.slice(at, end + 1)); } catch { return null; }
  if (!Array.isArray(items)) return null;
  const known = new Set(names), seen = new Set(), out = [];
  for (const item of items) {
    const f = String(item?.f ?? '').toUpperCase();
    if (!known.has(f) || seen.has(f)) continue;
    const q = Math.max(1, Math.min(3, Math.round(Number(item.q) || 2)));
    if (anchor === 'horizon') {
      const y = fraction(item.y);
      if (y == null || y < 0.08 || y > 0.92) continue;
      out.push({ f, y, q });
    } else if (anchor === 'circle') {
      const box = Array.isArray(item.box) && item.box.length === 4 ? item.box.map(fraction) : null;
      if (!box || box.some((v) => v == null) || box[2] - box[0] < 0.05 || box[3] - box[1] < 0.08) continue;
      out.push({ f, box, q });
    } else out.push({ f, q });
    seen.add(f);
  }
  return out;
}

/**
 * The crop that puts a shot's shape at the anchor's place (`target`), as the clip's box on the stage (stage pixels):
 * the picture zoomed no less than to fill the stage and no more than MOST_ZOOM past that. Null when it cannot be put
 * there. `aspect` is the picture's width over its height (as shown); `target` is { y } for a horizon (its height, a
 * fraction of the stage's), { cx, cy, d } for a circle (its middle, and its diameter as a fraction of the stage's
 * height); a logo's shot is just filled.
 */
export function frameShot(anchor, match, aspect, stage, target = {}) {
  const { w: W, h: H } = stage;
  const cover = Math.max(1, W / H / aspect);
  const most = cover * MOST_ZOOM;
  const place = (k, left, top) => {
    const height = k * H, width = height * aspect;
    return { left: Math.round(left), top: Math.round(top), width: Math.round(width), height: Math.round(height), zoom: Math.round((k / cover) * 1000) / 1000 };
  };
  if (anchor === 'horizon') {
    const { y } = match, ty = target.y ?? 0.6;
    if (!(y > 0 && y < 1)) return null;
    const k = Math.max(cover, ty / y, (1 - ty) / (1 - y));
    if (k > most + 1e-9) return null;
    return place(k, (W - k * H * aspect) / 2, H * (ty - y * k));
  }
  if (anchor === 'circle') {
    const [x0, y0, x1, y1] = match.box;
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, size = ((x1 - x0) * aspect + (y1 - y0)) / 2;
    const { cx: tcx = 0.5, cy: tcy = 0.5, d = 0.42 } = target;
    const wanted = d / size;
    const k = Math.max(cover, wanted);
    if (k > most + 1e-9 || k * size > d * 1.3) return null;
    const width = k * H * aspect, height = k * H;
    const left = W * tcx - cx * width, top = H * tcy - cy * height;
    const cl = Math.min(0, Math.max(W - width, left)), ct = Math.min(0, Math.max(H - height, top));
    if (Math.hypot(cl - left, ct - top) / H > MOST_OFF) return null;
    return place(k, cl, ct);
  }
  const k = cover;
  return place(k, (W - k * H * aspect) / 2, (H - k * H) / 2);
}

/**
 * A horizon's height as the agent read it, made exact: the strongest level edge in the frame within a twentieth of where
 * the agent saw it (the agent reads to a tenth or so; a match cut needs the line to the pixel). Null when the frame
 * shows no such edge there.
 */
export function snapHorizon(y, frame) {
  if (!frame?.plain) return y;
  const near = horizonOf(frame.plain, { from: Math.max(0.05, y - 0.05), to: Math.min(0.95, y + 0.05) });
  return near.strength >= 0.3 && near.agree >= 0.6 ? near.y : null;
}

/** The anchor's place that the most matches can be framed at (nearest the usual place among equals). */
export function bestTarget(anchor, matches, stage) {
  if (anchor === 'horizon') {
    let best = { y: 0.6 }, most = -1;
    for (let y = 0.4; y <= 0.721; y += 0.02) {
      const target = { y: Math.round(y * 100) / 100 };
      const n = matches.filter((m) => frameShot(anchor, m, m.aspect, stage, target)).length;
      if (n > most || (n === most && Math.abs(target.y - 0.6) < Math.abs(best.y - 0.6))) { best = target; most = n; }
    }
    return best;
  }
  if (anchor === 'circle') {
    let best = { cx: 0.5, cy: 0.5, d: 0.42 }, most = -1;
    for (let d = 0.26; d <= 0.621; d += 0.04) {
      const target = { cx: 0.5, cy: 0.5, d: Math.round(d * 100) / 100 };
      const n = matches.filter((m) => frameShot(anchor, m, m.aspect, stage, target)).length;
      if (n > most || (n === most && Math.abs(target.d - 0.42) < Math.abs(best.d - 0.42))) { best = target; most = n; }
    }
    return best;
  }
  return {};
}

/** Shots in montage order: the best first, films taking turns so two shots of one film are seldom side by side. */
export function montageOrder(shots) {
  const byFilm = new Map();
  for (const shot of [...shots].sort((a, b) => b.q - a.q || a.t - b.t)) {
    const list = byFilm.get(shot.identifier) ?? [];
    list.push(shot);
    byFilm.set(shot.identifier, list);
  }
  const lists = [...byFilm.values()].sort((a, b) => b.length - a.length);
  const out = [];
  while (out.length < shots.length) {
    for (const list of lists) if (list.length) out.push(/** @type {any} */ (list.shift()));
  }
  return out;
}

/** The moments of a film to look at: one frame in each of several of its shots, the film's opening and end left out. */
export function momentsOf(cuts, duration, most, skip = duration > 180 ? 25 : duration > 60 ? 8 : 0) {
  const edges = [0, ...cuts.filter((t) => t > 0 && t < duration), duration];
  const scenes = [];
  for (let i = 0; i + 1 < edges.length; i++) {
    const a = Math.max(edges[i], skip), b = Math.min(edges[i + 1], duration - skip);
    if (b - a < 1.0) continue;
    /* a long shot (a slow film, a time-lapse) is looked at every few seconds: it changes as it goes */
    const n = Math.max(1, Math.min(6, Math.floor((b - a) / 4)));
    for (let k = 0; k < n; k++) {
      const lo = a + ((b - a) * k) / n, hi = a + ((b - a) * (k + 1)) / n;
      scenes.push({ a: Math.round(lo * 100) / 100, b: Math.round(hi * 100) / 100, t: Math.round((lo + (hi - lo) * 0.45) * 100) / 100 });
    }
  }
  if (scenes.length <= most) return scenes;
  const step = scenes.length / most;
  return Array.from({ length: most }, (_, i) => scenes[Math.floor(i * step + step / 2)]);
}

/**
 * Films for the anchor and the frames to look at: searched with the terms (each in turn, so the films mix), the small
 * copy of each downloaded, its shots found, a frame of each set out on sheets in `dir`.
 */
export async function candidates(root, anchor, terms, dir, { films = 7, perFilm = 16, fetch, signal, skip, progress = () => {} } = {}) {
  const items = [];
  for (const term of terms) {
    if (items.length >= films) break;
    const found = await searchArchive([term], { want: 4, fetch, signal, skip: new Set([...(skip ?? []), ...items.map((i) => i.identifier)]) }).catch((error) => {
      if (signal?.aborted) throw error;
      return [];
    });
    /* two films a search at most, and one part of a film in several parts */
    const root = (title) => String(title).toLowerCase().replace(/\(part [^)]*\)|part \w+$/g, '').trim();
    for (const item of found.filter((f) => !items.some((i) => root(i.title) === root(f.title))).slice(0, 2)) {
      if (items.length < films) items.push({ ...item, query: term });
    }
  }
  const four = limit(4);
  /** One stretch of a film looked through: its shots found and a frame of each read (those that may work kept). */
  const look = async (item, part) => {
    try {
      const files = item.files ?? await itemFiles(item.identifier, { fetch, signal });
      if (!files) return null;
      const got = await download(root, { ...item, files }, { part, fetch, signal });
      if (!got) return null;
      if (!part) progress(`Looking through “${item.title}”`);
      const info = await probe(got.path, { signal });
      const cuts = await sceneCuts(got.path, { signal });
      /* the moments in the stretch's own seconds (`offset` is where it starts in the film) */
      const stretch = { ...item, files, local: got.path, offset: got.offset, aspect: info.aspect, duration: info.duration };
      const moments = momentsOf(cuts, info.duration, perFilm, got.offset > 0 ? 0 : undefined);
      const frames = [];
      await Promise.all(moments.map((m) => four(async () => {
        signal?.throwIfAborted();
        try {
          /* the picture at its own shape (no bars, which would read as horizons) */
          const tile = await grab(stretch.local, m.t, TILE_W, Math.min(TILE_W, Math.max(64, Math.round(TILE_W / stretch.aspect / 2) * 2)), { signal });
          const { mean, spread } = tone(tile);
          if (mean < 22 || mean > 235 || spread < 14) return;
          /* a horizon's place read off the frame itself: the frames that have one are shown first, and the agent's
             reading is snapped to it */
          const line = anchor === 'horizon' ? horizonOf(tile) : null;
          if (line && (line.strength < 0.35 || line.agree < 0.6)) return;
          frames.push({ item: stretch, ...m, tile, line, print: printOf(tile), rank: line ? line.strength : spread / 64 });
        } catch (error) { if (signal?.aborted) throw error; }
      })));
      return { stretch, frames, looked: moments.length };
    } catch (error) {
      if (signal?.aborted) throw error;
      return null;
    }
  };
  const first = (await Promise.all(items.map((item) => look(item, 0)))).filter((x) => x !== null);
  const ready = first.map((f) => f.stretch);
  const frames = first.flatMap((f) => f.frames);
  /* a film with many frames that may work is looked through further (two more stretches of it) */
  if (anchor !== 'logo') {
    const rich = first.filter((f) => f.frames.length >= 5).sort((a, b) => b.frames.length - a.frames.length).slice(0, 4);
    const more = (await Promise.all(rich.flatMap((f) => [1, 2].map((part) => look(f.stretch, part))))).filter((x) => x !== null);
    for (const m of more) { ready.push(m.stretch); frames.push(...m.frames); }
  }
  /* the likeliest frames, films taking turns on the sheets so no sheet is one film */
  const order = [];
  const queues = ready.map((item) => {
    /* of frames that look alike (one shot seen twice), the likelier one */
    const kept = [];
    for (const f of frames.filter((x) => x.item === item).sort((a, b) => b.rank - a.rank)) {
      if (!kept.some((k) => alike(k.print, f.print))) kept.push(f);
    }
    return kept;
  });
  while (queues.some((q) => q.length)) for (const q of queues) if (q.length) order.push(/** @type {any} */ (q.shift()));
  const most = PER_SHEET * SHEET_LETTERS.length;
  const shown = order.slice(0, most);
  if (anchor === 'horizon') for (const f of shown) { f.plain = f.tile; f.tile = marked(f.tile, f.line.y); }
  const sheets = [];
  await mkdir(dir, { recursive: true });
  for (let s = 0; s * PER_SHEET < shown.length; s++) {
    const part = shown.slice(s * PER_SHEET, (s + 1) * PER_SHEET);
    const names = part.map((_, i) => `${SHEET_LETTERS[s]}${i + 1}`);
    part.forEach((f, i) => { f.name = names[i]; });
    const file = `sheet-${SHEET_LETTERS[s].toLowerCase()}.jpg`;
    await writeJpeg(sheet(part.map((f) => f.tile), COLS, { names }), join(dir, file), { signal });
    sheets.push({ file, path: join(dir, file), names });
  }
  return { items: ready, frames: shown, sheets };
}

/**
 * Shots for one anchor: framed, in montage order, `need` of them at most (fewer when fewer work), each cut into the
 * project: `{ file, from, length, box, anchor, identifier, title, year, license, page }`, `from`/`length` the part of the
 * file around the frame that was looked at (the shot plays from there). Also the anchor's place (`target`).
 */
export async function matchAnchor(root, anchor, terms, { need = 24, stage, dir, ask = askAgent, fetch, signal, progress = () => {}, skip } = {}) {
  if (!ANCHORS.includes(anchor)) throw new Error(`Unknown anchor ${anchor}.`);
  const films = anchor === 'logo' ? 8 : 10;
  const [first, ...rest] = FALLBACK_TERMS[anchor];
  const found = await candidates(root, anchor, [...new Set([first, ...terms, ...rest])], join(dir, anchor),
    { films, perFilm: anchor === 'horizon' ? 40 : Math.ceil((PER_SHEET * SHEET_LETTERS.length) / films), fetch, signal, skip, progress });
  if (!found.sheets.length) return { shots: [], target: {}, films: [], by: null, why: 'No archive films could be read for these searches.' };
  progress(`Asking which of ${found.frames.length} frames hold the ${anchor}`);
  const names = found.frames.map((f) => f.name);
  const answer = await ask(matchPrompt(anchor, found.sheets, need), (text) => {
    const parsed = parseMatches(text, anchor, names);
    return parsed && parsed.length ? parsed : null;
  }, { signal, images: found.sheets.map((s) => s.path) });
  if (!answer.value) return { shots: [], target: {}, films: found.items, by: null, why: answer.why ?? 'No AI agent answered.' };
  const byName = new Map(found.frames.map((f) => [f.name, f]));
  /* a horizon the frame itself does not show where the agent saw it is left out: the line must hold to the pixel */
  const matches = answer.value.map((m) => {
    const frame = byName.get(m.f);
    return { ...m, ...(anchor === 'horizon' ? { y: snapHorizon(m.y, frame) } : {}), frame, aspect: frame.item.aspect };
  }).filter((m) => anchor !== 'horizon' || m.y != null);
  const target = bestTarget(anchor, matches, stage);
  const framed = matches.map((m) => ({ m, box: frameShot(anchor, m, m.aspect, stage, target) })).filter((x) => x.box);
  const ordered = montageOrder(framed.map(({ m, box }) => ({ identifier: m.frame.item.identifier, q: m.q, t: m.frame.t, m, box }))).slice(0, need);
  progress(`Cutting ${ordered.length} shots from the archive`);
  const shots = (await Promise.all(ordered.map(async ({ m, box }) => {
    const { item, t, a, b } = m.frame;
    /* up to eight seconds of its shot around the frame looked at: the montage plays a moment of it, and the rest makes it
       B-roll worth having in the Library */
    const from = Math.round(Math.max(a + 0.15, t - 3) * 1000) / 1000, to = Math.min(b - 0.15, t + 5);
    if (to - from < 0.4) return null;
    try {
      const file = await cutShot(root, item, { from: Math.round((item.offset + from) * 1000) / 1000, length: to - from, query: item.query, signal });
      /* the shot as long as its file came out (a cut may end a frame short of what was asked): a clip never asks past it */
      const made = (await probe(join(root, file), { signal }).catch(() => null))?.duration;
      const length = Math.floor(Math.min(to - from, made > 0 ? made - 0.02 : to - from) * 1000) / 1000;
      if (!(length >= 0.3)) return null;
      return { file, from: 0, length, look: Math.min(length, Math.round((t - from) * 1000) / 1000), box, anchor, q: m.q,
        identifier: item.identifier, title: item.title, year: item.year, license: item.license, page: item.page };
    } catch (error) {
      if (signal?.aborted) throw error;
      return null;
    }
  }))).filter((x) => x !== null);
  return { shots, target, films: found.items.map(({ identifier, title, year, license, page }) => ({ identifier, title, year, license, page })), by: answer.by };
}
