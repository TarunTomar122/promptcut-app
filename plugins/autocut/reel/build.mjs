/**
 * The reel built: a 1080×1920 film.html from the plan, cut on the song's beat grid. The cold open's flashes cut on the
 * song's clicks (or the reference's own cuts) under the title; each shot then lasts its beats; the clips keep their own sound
 * (unless the person chose Music reel) under the selected song (a music track, faded out at the end); every clip is graded by a light look (a bundled
 * LUT mixed with no change at the recipe's warmth) and covers the frame whatever its shape. The words are a WebVTT
 * caption track: the title and subtitle over the opening, two small labels on every shot (by the recipe: the clip's
 * recording time on the left, its activity on the right), the ending and the sign-off over the last beats.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { HttpError, library } from 'promptcut/plugin-server';
import { clockLabel } from './media.mjs';

export const STAGE = Object.freeze({ w: 1080, h: 1920 });
export const REEL = 'data-promptcut-reel';
const r3 = (t) => Math.round(t * 1000) / 1000;
const MUSIC_VOLUME = 0.75;
/** A cut moved to the nearest frame at 30 fps (60 too), written to the millisecond below it, so a render shows the new
    shot on the frame nearest the beat or click rather than the one after it. */
export const onFrame = (t) => Math.floor((Math.round(t * 30) * 1000) / 30) / 1000;

/**
 * Where the reel's parts fall on the beat grid: the opening's end, the beat the first shot ends on (`k0`, at least
 * 0.9 s after the opening), the beat the reel ends on (`kEnd`, the one nearest the length asked, within the song),
 * and so how many beats the shots fill (`budget`, the first shot counted as two).
 */
/** The shortest the reel's last shot holds, in seconds. */
const LAST_HOLD = 3;

/**
 * The reference's own shots after its opening, as the new reel's slots, optionally adjusted to the selected song's grid. Slivers under 0.25 s (a whip or a flash frame the scene detection split) join the shot before;
 * the reel ends on the cut nearest the length asked. Null when there are too few shots to follow or they are too long
 * for clips to hold (the beat grid is used then).
 */
export function slotsFromCuts(cuts, { openEnd = 0, length, songDuration }) {
  const end = Number.isFinite(songDuration) && songDuration > 0 ? songDuration - 0.05 : Infinity;
  const edges = [openEnd];
  for (const t of cuts) {
    if (t <= openEnd + 0.25 || t >= end) continue;
    if (t - edges.at(-1) < 0.25) continue;
    edges.push(r3(t));
  }
  if (Number.isFinite(end) && end - edges.at(-1) >= 0.25) edges.push(r3(end));
  /* the last edge: the one nearest the length asked (at least three shots) */
  let last = 3;
  for (let i = 3; i < edges.length; i++) if (Math.abs(edges[i] - length) < Math.abs(edges[last] - length)) last = i;
  if (edges.length < 4) return null;
  const slots = edges.slice(0, last + 1).slice(1).map((t, i) => [edges[i], t]);
  /* the last shot lingers: a short one runs on to the reference's next cuts until it holds LAST_HOLD seconds */
  const from = slots.at(-1)[0];
  let to = last;
  while (edges[to] - from < LAST_HOLD && to + 1 < edges.length) to++;
  /* the next cut too far off: it holds LAST_HOLD seconds and the song fades under it */
  const close = to > last && edges[to] - from > LAST_HOLD + 2 ? Math.min(r3(from + LAST_HOLD), edges.at(-1)) : edges[to];
  slots[slots.length - 1] = [from, close];
  const lengths = slots.map(([a, b]) => b - a).sort((p, q) => p - q);
  const median = lengths[Math.floor(lengths.length / 2)];
  if (!(median >= 0.3 && median <= 4.5)) return null;
  return slots;
}

export function reelTiming({ grid, flash, length, songDuration, cuts = null }) {
  const period = grid?.period > 0.2 ? grid.period : 0.6;
  const first = grid?.first >= 0 ? grid.first % period : 0;
  const beat = (k) => r3(first + k * period);
  const most = Math.min(Number.isFinite(songDuration) && songDuration > 0 ? songDuration - 0.05 : Infinity, 180);
  // Leave room for a body shot even when the footage is shorter than the reference's opening.
  const openEnd = flash && flash.end + 0.9 <= most ? flash.end : 0;
  const flashSlots = openEnd ? Math.max(0, flash.cuts.length - 1) : 0;
  let k0 = 0;
  while (beat(k0) < openEnd + 0.9) k0++;
  let kEnd = Math.round((Math.min(length, most) - first) / period);
  while (kEnd > k0 && beat(kEnd) > most) kEnd--;
  kEnd = Math.max(kEnd, k0 + 3);
  const beats = { period, first, openEnd, flashSlots, k0, kEnd, budget: 2 + kEnd - k0, length: beat(kEnd) };
  let slots = cuts ? slotsFromCuts(cuts, { openEnd, length, songDuration }) : null;
  // A very short reference may end before even the first full beat phrase.
  // Hold one shot to its end instead of extending the video beyond the song.
  if (!slots && beats.length > most) slots = [[openEnd, r3(most)]];
  if (!slots) return { ...beats, mode: 'beats' };
  return { ...beats, mode: 'cuts', slots, budget: slots.length, length: slots.at(-1)[1] };
}

/** A .cube LUT mixed with no change at all: `strength` 0 (none of it) to 1 (all of it). */
export function mixLut(text, strength, title) {
  const lines = String(text).split(/\r?\n/);
  let size = 0, min = [0, 0, 0], max = [1, 1, 1];
  const head = [], rows = [];
  for (const line of lines) {
    const t = line.trim();
    if (!t) continue;
    const nums = t.split(/\s+/).map(Number);
    if (nums.length === 3 && nums.every(Number.isFinite)) { rows.push(nums); continue; }
    if (/^LUT_3D_SIZE/i.test(t)) size = Number(t.split(/\s+/)[1]);
    else if (/^DOMAIN_MIN/i.test(t)) min = t.split(/\s+/).slice(1).map(Number);
    else if (/^DOMAIN_MAX/i.test(t)) max = t.split(/\s+/).slice(1).map(Number);
    if (/^TITLE/i.test(t)) continue;
    head.push(t);
  }
  if (!size || rows.length !== size ** 3) throw new Error('Not a 3D .cube LUT.');
  const s = Math.max(0, Math.min(1, strength));
  const out = rows.map((row, i) => {
    const idx = [i % size, Math.floor(i / size) % size, Math.floor(i / size ** 2)];
    return row.map((v, c) => {
      const id = min[c] + ((max[c] - min[c]) * idx[c]) / (size - 1);
      return (id + s * (v - id)).toFixed(6);
    }).join(' ');
  });
  return [`TITLE "${String(title).replace(/"/g, '')}"`, ...head, ...out, ''].join('\n');
}

/** Seconds as WebVTT writes them: 00:01:02.345. */
export function vttTime(s) {
  const ms = Math.round(Math.max(0, s) * 1000);
  const h = Math.floor(ms / 3_600_000), m = Math.floor(ms / 60_000) % 60, sec = (ms % 60_000) / 1000;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${sec.toFixed(3).padStart(6, '0')}`;
}

const escapeCue = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** A line short enough for an end card: its first sentence when it runs past `most` characters. */
/** Whether `text`'s words are (nearly) all among `other`'s: an ending that only says the title again. */
export function sameWords(text, other) {
  const words = (t) => String(t ?? '').toLowerCase().match(/[a-z0-9']+/g) ?? [];
  /* a word matches one that begins the same (look, looking) */
  const stem = (w) => w.slice(0, 4);
  const mine = words(text), theirs = new Set(words(other).map(stem));
  return mine.length > 0 && mine.filter((w) => theirs.has(stem(w))).length / mine.length >= 0.8;
}

export function shortLine(text, most = 56) {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (t.length <= most) return t;
  const first = t.split(/(?<=[.!?])\s/)[0].replace(/\.$/, '');
  if (first.length <= most + 10) return first;
  return `${t.slice(0, most).replace(/\s+\S*$/, '')}…`;
}

/** Words on two lines where they read best: after a comma near the middle, else at the space nearest it. */
export function twoLines(text, longer = 16) {
  const t = String(text).trim();
  if (t.length <= longer || t.includes('\n')) return t;
  const comma = t.indexOf(', ');
  if (comma > t.length * 0.25 && comma < t.length * 0.75) return `${t.slice(0, comma + 1)}\n${t.slice(comma + 2)}`;
  const mid = t.length / 2;
  let best = -1;
  for (let i = 0; i < t.length; i++) if (t[i] === ' ' && (best < 0 || Math.abs(i - mid) < Math.abs(best - mid))) best = i;
  return best < 0 ? t : `${t.slice(0, best)}\n${t.slice(best + 1)}`;
}

// Match the number of display lines where the new title allows it. Keep
// whole words together and leave longer copy to the ordinary line wrapper.
function displayTitle(title, rows) {
  const words = title.split(/\s+/);
  if (title.length > 24 || words.some(w => w.length > 10)) return twoLines(title);
  const lines = [];
  for (let n = Math.min(rows || 2, words.length); n > 1; n--) {
    const target = (words.join(' ').length - n + 1) / n;
    let line = words.shift();
    while (words.length >= n && line.length + (1 + words[0].length) / 2 < target) line += ' ' + words.shift();
    lines.push(line);
  }
  return [...lines, words.join(' ')].join('\n');
}

const FONTS = {
  serif: '"New York", "Iowan Old Style", Georgia, serif',
  sans: '"SF Pro Display", "Inter", -apple-system, sans-serif',
};

/** The caption file's STYLE: small white labels with a soft shadow; the title large in the recipe's font. */
export function vttStyle(recipe) {
  const titleInk = recipe.title?.color ?? '#ffffff';
  const colour = recipe.labels?.color ?? '#ffffff';
  return [
    'STYLE',
    `::cue { background: transparent; color: ${colour}; font-family: "SF Pro Text", "Inter", -apple-system, sans-serif;` +
      ' font-size: 34px; font-weight: 500; text-shadow: 0 1px 3px rgba(0,0,0,.7), 0 2px 14px rgba(0,0,0,.55); line-height: 1.2; }',
    recipe.title?.size === 'small'
      ? `::cue(.title) { color: ${titleInk}; font-family: ${FONTS[recipe.title?.font] ?? FONTS.serif}; font-size: 58px; font-weight: 500; line-height: 1.15; }`
      : `::cue(.title) { color: ${titleInk}; font-family: ${FONTS[recipe.title?.font] ?? FONTS.serif}; font-size: ${recipe.title?.stacked ? 138 : 112}px; font-weight: ${recipe.title?.stacked && recipe.title.font === 'sans' ? 750 : 400}; letter-spacing: -1px; line-height: 0.95; }`,
    '::cue(.clock) { font-family: "SF Mono", Menlo, monospace; font-size: 60px; font-weight: 300; letter-spacing: 3px; }',
    '::cue(.what) { font-size: 38px; font-weight: 700; }',
    '::cue(.sub) { color: #ffffff; font-size: 34px; font-weight: 500; }',
    '::cue(.end) { color: #ffffff; font-size: 44px; font-weight: 600; }',
  ].join('\n');
}

/**
 * A sparse plan can exhaust a take and fall back to its beginning. Fit the
 * repeated ranges against the final frame-snapped cuts, including the last
 * hold. Leave distinct choices alone, even when intentionally out of order.
 * Opening flashes are separate excerpts and can preview a later shot.
 */
function separateRepeats(placed, videos) {
  const groups = new Map();
  const firstShot = videos.length - placed.length;
  for (const [i, shot] of placed.entries()) {
    if (shot.clip.kind === 'still') continue;
    const video = videos[firstShot + i];
    shot.from = video.time[0];
    const group = groups.get(video.src) ?? [];
    group.push({ shot, video });
    groups.set(video.src, group);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const ordered = [...group].sort((a, b) => a.video.time[0] - b.video.time[0]);
    if (!ordered.some(({ video }, i) => i && ordered[i - 1].video.time[1] > video.time[0])) continue;
    const span = group.reduce((total, { shot }) => total + shot.end - shot.at, 0);
    const room = group[0].shot.clip.duration - 0.03;
    // Never slow the entire take below half speed just to meet a length target.
    if (room < span * 0.5) continue;
    const speed = Math.min(1, Math.floor(1000 * room / span) / 1000);
    const gap = Math.min(0.3, Math.max(0, (room - span * speed) / (group.length - 1)));
    let from = 0;
    for (const { shot, video } of group) {
      const end = from + (shot.end - shot.at) * speed;
      shot.from = r3(from);
      video.time = [shot.from, r3(end)];
      if (speed < 1) video.speed = speed;
      else delete video.speed;
      from = end + gap;
    }
  }
}

/**
 * The film and its captions from the plan (see the top of this file). `clips`: the studied clips by id. Returns the
 * film's value, the WebVTT text, and what was placed.
 */
export function buildReel({ plan, recipe, timing, flash, clips, song, musicOnly = false, lut, refCuts = null, flip = new Set(), captions = 'captions/reel.vtt' }) {
  const { period, first, k0, kEnd } = timing;
  const beat = (k) => r3(first + k * period);
  const lower = (t, on) => (on ? String(t ?? '').toLowerCase() : String(t ?? ''));
  const baseStyle = `object-fit: cover${lut ? `; --pc-lut: url(${lut})` : ''}`;
  const videos = [];
  const ids = new Set();
  const idOf = (base) => {
    let id = base;
    for (let i = 2; ids.has(id); i++) id = `${base}-${i}`;
    ids.add(id);
    return id;
  };
  /** A clip of `c` from `from` lasting `length` on the film at `at`: within the clip (slowed when it is too short). */
  const place = (id, c, at, from, length) => {
    /* the mirror flips the shots of the creator's own face alone */
    const style = flip.has(c.id) ? `${baseStyle}; --pc-flip-x: -1` : baseStyle;
    if (c.kind === 'still') return { src: c.path, id: idOf(id), at: r3(at), time: [0, r3(length)], style };
    const room = Math.max(0.05, c.duration - 0.03);
    if (length > room) {
      /* slowed to fill its slot: the part it plays never past the file's end */
      const speed = Math.max(0.001, Math.floor((room / length) * 1000) / 1000);
      return { src: c.path, id: idOf(id), at: r3(at), time: [0, Math.min(r3(length * speed), r3(room))], speed, style };
    }
    const a = r3(Math.max(0, Math.min(from, room - length)));
    return { src: c.path, id: idOf(id), at: r3(at), time: [a, r3(a + length)], style };
  };

  /* the cold open: one flash a slot, from the middle of its clip */
  if (flash && plan.flashes.length) {
    for (let i = 0; i + 1 < flash.cuts.length; i++) {
      const c = clips.get(plan.flashes[i % plan.flashes.length]);
      if (!c) continue;
      const a = onFrame(flash.cuts[i]), len = r3(onFrame(flash.cuts[i + 1]) - a);
      videos.push(place(`flash${i + 1}`, c, a, c.kind === 'still' ? 0 : c.duration * 0.5, len));
    }
  }
  /* the shots on the beat: the first ends on beat k0, each after on its own beats, the last on kEnd */
  const placed = [];
  let at = onFrame(timing.openEnd), k = k0 - 2;
  /* on the reference's own cuts: each shot fills its slot */
  if (timing.mode === 'cuts' && plan.slots) {
    for (const [i, shot] of plan.shots.entries()) {
      const c = clips.get(shot.clip), slot = shot.slot ?? plan.slots[i];
      if (!c || !slot) continue;
      const a = onFrame(slot[0]), e = onFrame(slot[1]);
      if (e - a < 0.2) continue;
      videos.push(place(`shot${placed.length + 1}`, c, a, shot.from, r3(e - a)));
      placed.push({ ...shot, at: a, end: e, clip: c });
      at = e;
    }
  }
  for (const [i, shot] of (timing.mode === 'cuts' && plan.slots ? [] : plan.shots).entries()) {
    const c = clips.get(shot.clip);
    if (!c) continue;
    k = i === 0 ? k0 : k + shot.beats;
    if (k > kEnd) k = kEnd;
    let end = onFrame(beat(k));
    if (i === plan.shots.length - 1 && k < kEnd) end = onFrame(beat(kEnd));
    if (end - at < 0.3) break;
    const clip = place(`shot${placed.length + 1}`, c, at, shot.from, r3(end - at));
    videos.push(clip);
    placed.push({ ...shot, at, end, clip: c });
    at = end;
    if (k >= kEnd) break;
  }
  const total = r3(at);
  if (!placed.length) throw new HttpError(422, 'The plan placed no shots.');
  separateRepeats(placed, videos);

  /* the words */
  const cues = [];
  const cue = (a, b, settings, words) => { if (b - a >= 0.2 && String(words).trim()) cues.push({ a: r3(a), b: r3(b), settings, words }); };
  /* the title for as many of the reference's shots as it shows on (to the reel's next cut), else over the first beats */
  // With a continuous reference there is no first cut. Frame zero is
  // the start of the title, never its end.
  const refEdges = refCuts?.length ? [0, ...refCuts] : null;
  const shown = recipe.title?.shots > 0 && refEdges ? refEdges[Math.min(recipe.title.shots, refEdges.length - 1)] : null;
  const reelEdges = [...(flash && plan.flashes.length ? flash.cuts.slice(1).map(onFrame) : []), timing.openEnd, ...placed.map((s) => s.end)].sort((p, q) => p - q);
  const hold = recipe.title?.measured ? Math.min(3, total * .35) : total;
  const edge = shown > 0 ? reelEdges.find(t => t >= Math.max(.2, shown - .05)) : null;
  const titleEnd = r3(Math.min(hold, edge ?? beat(k0 + 3), total - (plan.ending ? 2 : .3)));
  const titleCase = recipe.title?.case !== 'as-is';
  if (plan.title) {
    const small = recipe.title?.size === 'small';
    const tLine = recipe.title?.line ?? 38;
    const where = recipe.title?.align === 'left' ? 'position:8% align:start size:84%' : 'position:50% align:center size:90%';
    const title = lower(plan.title, titleCase);
    const words = recipe.title?.stacked ? displayTitle(title, recipe.title.rows) : small ? title : twoLines(title);
    const margin = 3 + words.split('\n').length * (small ? 2 : 4);
    const anchor = recipe.title?.measured ? `${Math.max(margin,Math.min(100-margin,tLine))}%,center` : `${tLine}%`;
    cue(0, titleEnd, `line:${anchor} ${where}`, `<c.title>${escapeCue(words)}</c>`);
    if (plan.subtitle && recipe.title?.subtitle !== false) cue(0, titleEnd, `line:${Math.min(85, tLine + (small ? 5 : 14))}% ${where}`, `<c.sub>${escapeCue(lower(plan.subtitle, titleCase))}</c>`);
  }
  const labelCase = recipe.labels?.case !== 'as-is';
  const line = recipe.labels?.line ?? 62;
  const clock = recipe.labels?.clock ?? '12h';
  const side = (what, s) => (what === 'time' ? (s.clip.created && s.clip.createdFrom !== 'file' ? clockLabel(new Date(new Date(s.clip.created).getTime() + s.from * 1000), clock)
      : recipe.labels.elapsedIfUnknown ? '+' + Math.floor(s.at / 60) + ':' + String(Math.floor(s.at % 60)).padStart(2, '0') : '')
    : what === 'activity' || what === 'place' ? lower(s.activity, labelCase) : '');
  /* one label for a run of shots that say the same (a jump cut's two parts), none under the title */
  const labels = [];
  for (const s of placed) {
    const left = side(recipe.labels?.left ?? 'none', s), right = side(recipe.labels?.right ?? 'none', s);
    const prev = labels.at(-1);
    if (prev && prev.clipId === s.clip.id && prev.right === right) { prev.b = s.end; continue; }
    labels.push({ a: s.at, b: s.end, left, right, clipId: s.clip.id });
  }
  /* the ending over the last beats, alone: the labels stop for it, and it sits clear of where they were */
  /* an ending that only says the title again is dropped: it would take the last shots' labels for nothing */
  const ending = sameWords(plan.ending, `${plan.title ?? ''} ${plan.subtitle ?? ''}`) ? '' : shortLine(plan.ending);
  const endAt = ending ? r3(Math.max(titleEnd, total - 4 * period)) : total;
  for (const l of labels) {
    const a = Math.max(l.a, plan.title ? titleEnd : 0), b = Math.min(l.b, endAt);
    if (b - a < 0.5) continue;
    if (recipe.labels?.layout === 'stacked') {
      /* centred, one above the other: a time over its activity, the time the larger */
      const top = recipe.labels?.left === 'time' ? l.left : l.right, under = recipe.labels?.left === 'time' ? l.right : l.left;
      const timeTop = (recipe.labels?.left === 'time' || recipe.labels?.right === 'time');
      if (top) cue(a, b, `line:${line}% position:50% align:center size:80%`, timeTop ? `<c.clock>${escapeCue(top)}</c>` : escapeCue(top));
      if (under) cue(a, b, `line:${Math.min(90, line + 4)}% position:50% align:center size:80%`, `<c.what>${escapeCue(under)}</c>`);
      continue;
    }
    /* a pair either side of the middle, a small gap between: close enough to read as one line, not lost at the edges */
    if (recipe.labels.elapsedIfUnknown && (!l.left || !l.right)) {
      cue(a, b, `line:${line}% position:50% align:center size:80%`, escapeCue(l.left || l.right));
      continue;
    }
    cue(a, b, `line:${line}% position:45% align:end size:42%`, escapeCue(l.left));
    cue(a, b, `line:${line}% position:55% align:start size:42%`, escapeCue(l.right));
  }
  if (ending) cue(endAt, total, `line:${line >= 45 ? 40 : 55}% position:50% align:center size:86%`, `<c.end>${escapeCue(twoLines(lower(ending, labelCase), 24))}</c>`);
  if (plan.closing) cue(Math.max(titleEnd, total - Math.max(1.6, 2.5 * period)), total, 'line:80% position:50% align:center size:80%', escapeCue(lower(plan.closing, labelCase)));
  cues.sort((p, q) => p.a - q.a || p.b - q.b);
  const vtt = ['WEBVTT', '', vttStyle(recipe), '', ...cues.flatMap((c, i) => [`c${i + 1}`, `${vttTime(c.a)} --> ${vttTime(c.b)} ${c.settings}`, c.words, ''])].join('\n');

  const music = { src: song, id: 'song', at: 0, time: [0, total], volume: MUSIC_VOLUME, overrides: [{ fade: [0, r3(Math.min(1, period * 1.5, total))] }],
    attrs: { 'data-sound-role': 'music' } };
  const value = {
    stage: { ...STAGE },
    tracks: [
      ...(cues.length ? [{ clips: [], captions: { src: captions, kind: 'captions', label: 'Labels' }, attrs: { title: 'Labels', [REEL]: 'labels' } }] : []),
      { clips: videos, ...(musicOnly ? { muted: true } : {}), attrs: { title: 'Video', [REEL]: 'video' } },
      ...(song ? [{ clips: [music], attrs: { title: 'Music', [REEL]: 'music' } }] : []),
    ],
  };
  const brand = placed.filter((s) => s.brand).reduce((sum, s) => sum + (s.end - s.at), 0);
  return { value, vtt, length: total, shots: placed.length, flashes: videos.length - placed.length, titleEnd,
    brandShare: Math.round((brand / Math.max(0.001, total - timing.openEnd)) * 100) / 100,
    placed: placed.map((s) => ({ clip: s.clip.id, path: s.clip.path, at: r3(s.at), end: r3(s.end), from: s.from, beats: s.beats, activity: s.activity, brand: s.brand })) };
}

/** A file of the project written unless it already holds these bytes; another name (its hash) when it holds others. */
async function writeOwn(root, rel, bytes, overwrite) {
  const file = join(root, rel);
  const kept = await readFile(file).catch(() => null);
  if (kept?.equals(Buffer.from(bytes))) return rel;
  if (kept && !overwrite) {
    const named = rel.replace(/(\.\w+)$/, `-${createHash('sha1').update(bytes).digest('hex').slice(0, 6)}$1`);
    return writeOwn(root, named, bytes, true);
  }
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, bytes);
  return rel;
}

/** The look's file in the project: a bundled LUT mixed at `warmth` % (looks/luts/reel-<look>-<warmth>.cube). */
export async function writeLook(root, lutPath, slug, warmth) {
  const strength = Math.max(0, Math.min(100, Math.round(warmth)));
  if (!strength || !lutPath) return null;
  const text = mixLut(await readFile(lutPath, 'utf8'), strength / 100, `${slug} ${strength}%`);
  return writeOwn(root, `looks/luts/reel-${slug}-${strength}.cube`, text, false);
}

/** Whether a film already has anything on it (clips or captions). */
export const hasClips = (value) => Boolean(value?.tracks?.some((t) => t.clips.length || t.captions));

/**
 * The built reel written to the project: its captions file, then film.html (refused over a film with clips unless
 * `replace`). Returns the change for the history (null when nothing changed).
 */
export async function writeReel(root, built, { replace = false, captions = 'captions/reel.vtt', signal, expectedRev } = {}) {
  signal?.throwIfAborted();
  const film = await library('film');
  const current = await film.readProjectFilm(root);
  if (!current.value && current.text.trim()) throw new HttpError(409, `film.html does not read: ${current.problems.join('; ')}`);
  if (expectedRev !== undefined && current.rev !== expectedRev) throw new HttpError(409, 'The timeline changed. Your edit is safe. Start a new project to copy this style.');
  if (hasClips(current.value) && !replace) throw new HttpError(409, 'This project already has an edit. Make the reel in a new project, or ask to replace the edit.');
  /* a reel replacing another gets captions of its own name, so undoing back to the other finds its own words */
  const labels = built.value.tracks.find((track) => track.captions);
  if (labels) labels.captions.src = await writeOwn(root, captions, built.vtt, !hasClips(current.value));
  const checked = film.readFilm(built.value);
  if (!checked.doc) throw new HttpError(422, `The reel did not make a valid film: ${checked.problems.join('; ')}`);
  return film.changeProjectFilm(root, (_, latest) => {
    signal?.throwIfAborted();
    if (latest.rev !== current.rev) throw new HttpError(409, 'The timeline changed while preparing the reel. Your edit is safe.');
    if (hasClips(latest.value) && !replace) throw new HttpError(409, 'This project already has an edit. Make the reel in a new project, or ask to replace the edit.');
    return { value: built.value };
  });
}
