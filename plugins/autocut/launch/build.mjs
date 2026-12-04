/**
 * The Launch film written into film.html: the plan laid on the cut's time, the montage cut in rhyme from the archive
 * shots, the screen parts, the serif words and the end card, on tracks of their own above the cut (the talking head
 * stays as it is, its voice the film's sound, its picture seen only where nothing covers it: the face sentences).
 *
 * Tracks, top first: the words (a caption track: WebVTT with its STYLE and placed cues), the logo (when there is a logo
 * file), the archive texture (a page of film grain, flicker, dust and a vignette over the montage), and the cover (the
 * archive shots, each framed by its box and graded by a faded LUT; the screen parts; the black end card). Each track is
 * marked (`data-promptcut-launch`), so making the film again replaces them and leaves the rest of the film alone.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { round } from '../planner.mjs';

export const LAUNCH = 'data-promptcut-launch';
export const LUT = 'looks/luts/launch-archive.cube';
export const GRAIN = 'looks/launch-grain.html';
export const BLACK = 'looks/launch-black.html';
export const WORDS = 'captions/launch-words.vtt';
/** The name held in the middle and the end card: a caption track of their own, over the words (a caption track shows
    one line at a time, so words under the name are a second track, drawn as a second row). */
export const NAME = 'captions/launch-name.vtt';
/** Seconds a shot lasts. The reference films flash a third of a second a shot over music alone; under a voice that is
    a strobe, so a shot holds for a phrase: about three seconds, never under two. */
export const PACE = Object.freeze({ fast: 2.6, calm: 3.4 });
/** No shot under a voice shorter than this. */
const SHORTEST = 2;
export const END_LENGTH = 3;
/** A section starts this long before its sentence's first word. */
const LEAD = 0.12;

/**
 * The faded, warm, softly lifted grade of old film stock, as a 3D LUT (.cube): colour pulled toward grey, blacks
 * lifted, whites rolled off, a little warmth.
 */
export function archiveCube(size = 17) {
  const lines = ['TITLE "Launch archive"', `LUT_3D_SIZE ${size}`, 'DOMAIN_MIN 0 0 0', 'DOMAIN_MAX 1 1 1'];
  const f = (v) => Math.min(1, Math.max(0, v)).toFixed(6);
  for (let b = 0; b < size; b++) for (let g = 0; g < size; g++) for (let r = 0; r < size; r++) {
    let [R, G, B] = [r, g, b].map((v) => v / (size - 1));
    const y = 0.2126 * R + 0.7152 * G + 0.0722 * B;
    [R, G, B] = [R, G, B].map((c) => y + (c - y) * 0.55);
    /* a gentle S, then lifted blacks and rolled-off whites */
    [R, G, B] = [R, G, B].map((c) => { const s = c * c * (3 - 2 * c); return 0.065 + (c * 0.6 + s * 0.4) * 0.85; });
    lines.push(`${f(R * 1.025 + 0.01)} ${f(G * 1.0 + 0.004)} ${f(B * 0.9)}`);
  }
  return `${lines.join('\n')}\n`;
}

/** The archive texture: grain, a flicker, now and then a scratch or a speck of dust, and a vignette, all from t. */
export const GRAIN_PAGE = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>Archive texture</title>
<style>html, body { margin: 0; background: transparent; overflow: hidden; } canvas { position: fixed; inset: 0; width: 100vw; height: 100vh; }</style>
</head>
<body>
<canvas></canvas>
<script>
const canvas = document.querySelector('canvas');
const ctx = canvas.getContext('2d');
const TILE = 256, TILES = 6;
let tiles = [];
/* numbers from a seed (xorshift): the same t draws the same picture */
const rng = (seed) => { let s = (seed >>> 0) || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; };
function build() {
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(innerWidth * dpr);
  canvas.height = Math.round(innerHeight * dpr);
  tiles = [];
  for (let k = 0; k < TILES; k++) {
    const c = document.createElement('canvas');
    c.width = c.height = TILE;
    const g = c.getContext('2d');
    const img = g.createImageData(TILE, TILE);
    const r = rng(9871 + k * 7919);
    for (let i = 0; i < TILE * TILE; i++) {
      const n = (r() + r() + r() - 1.5) * 2;
      const v = n > 0 ? 255 : 0;
      img.data[i * 4] = v; img.data[i * 4 + 1] = v; img.data[i * 4 + 2] = v;
      img.data[i * 4 + 3] = Math.min(255, Math.abs(n) * 52);
    }
    g.putImageData(img, 0, 0);
    tiles.push(c);
  }
}
window.film = {
  ready: async () => build(),
  frame(t) {
    const f = Math.floor(t * 24);
    const r = rng(Math.imul(f + 1, 2654435761) ^ 0x5bd1e995);
    const W = canvas.width, H = canvas.height;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(0,0,0,' + (0.015 + r() * 0.05).toFixed(3) + ')';
    ctx.fillRect(0, 0, W, H);
    const scale = Math.max(1.5, H / 640);
    const tile = tiles[f % TILES];
    ctx.save();
    ctx.globalAlpha = 0.24;
    ctx.translate(-r() * TILE * scale, -r() * TILE * scale);
    ctx.scale(scale, scale);
    for (let y = 0; y < H / scale + TILE; y += TILE) for (let x = 0; x < W / scale + TILE; x += TILE) ctx.drawImage(tile, x, y);
    ctx.restore();
    const v = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.32, W / 2, H / 2, Math.hypot(W, H) * 0.55);
    v.addColorStop(0, 'rgba(0,0,0,0)');
    v.addColorStop(1, 'rgba(0,0,0,0.38)');
    ctx.fillStyle = v;
    ctx.fillRect(0, 0, W, H);
    if (r() < 0.05) { ctx.fillStyle = 'rgba(255,255,255,0.1)'; ctx.fillRect(r() * W, 0, Math.max(1, W / 1400), H); }
    for (let i = 0, n = r() < 0.35 ? 1 : 0; i < n; i++) {
      ctx.fillStyle = r() < 0.5 ? 'rgba(0,0,0,0.4)' : 'rgba(255,255,255,0.3)';
      ctx.beginPath();
      ctx.arc(r() * W, r() * H, (1 + r() * 2.5) * H / 1080, 0, Math.PI * 2);
      ctx.fill();
    }
  },
};
if (!window.filmHost) {
  const t0 = performance.now();
  const loop = () => { window.film.frame((performance.now() - t0) / 1000); requestAnimationFrame(loop); };
  Promise.resolve(window.film.ready()).then(loop);
}
</script>
</body>
</html>
`;

/** The end card's ground: black. */
export const BLACK_PAGE = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Black</title><style>html, body { margin: 0; height: 100%; background: #000; }</style></head>
<body>
<script>window.film = { frame() {} };</script>
</body>
</html>
`;

/**
 * The plan on the film's time: sections that cover it from 0 to `duration` without gaps, each a run of sentences shown
 * one way (montage sentences of one anchor and pace together). A sentence's section starts just before its first
 * word. A screen part shorter than its sentence gives the rest of it to the montage.
 */
export function layout(plan, sentences, duration) {
  const starts = sentences.map((s, i) => (i === 0 ? 0 : Math.max(sentences[i - 1].end, s.start - LEAD)));
  const raw = [];
  plan.lines.forEach((line, i) => {
    const from = round(starts[i]), to = round(i + 1 < sentences.length ? starts[i + 1] : duration);
    if (to - from < 0.05) return;
    if (line.show === 'screen') {
      const end = round(Math.min(to, from + line.length));
      raw.push({ from, to: end, show: 'screen', clip: line.clip, clipFrom: line.from, lines: [i] });
      if (to - end >= 0.3) raw.push({ from: end, to, show: 'montage', anchor: null, pace: 'calm', lines: [i] });
      else if (to > end) raw.at(-1).to = to;
      return;
    }
    raw.push(line.show === 'face' ? { from, to, show: 'face', lines: [i] } : { from, to, show: 'montage', anchor: line.anchor, pace: line.pace, lines: [i] });
  });
  /* a screen's leftover takes the anchor of the montage nearest it */
  raw.forEach((seg, i) => {
    if (seg.show !== 'montage' || seg.anchor) return;
    const near = [...raw.slice(0, i).reverse(), ...raw.slice(i + 1)].find((s) => s.show === 'montage' && s.anchor);
    seg.anchor = near?.anchor ?? 'horizon';
  });
  const out = [];
  for (const seg of raw) {
    const last = out.at(-1);
    if (last && last.show === 'montage' && seg.show === 'montage' && last.anchor === seg.anchor && last.pace === seg.pace) {
      last.to = seg.to;
      last.lines = [...new Set([...last.lines, ...seg.lines])];
    } else if (last && last.show === 'face' && seg.show === 'face') {
      last.to = seg.to;
      last.lines.push(...seg.lines);
    } else out.push({ ...seg });
  }
  if (out.length) out.at(-1).to = round(Math.max(out.at(-1).to, duration));
  return out;
}

/**
 * Where a montage section cuts: on a steady beat of its pace, and on each moment a word appears (`onsets`, film
 * seconds), a beat that falls just before or after one moved onto it. Returns the shots' starts and lengths.
 */
export function montageCuts(seg, onsets = [], pace = PACE[seg.pace] ?? PACE.fast) {
  const length = seg.to - seg.from;
  const n = Math.max(1, Math.round(length / pace));
  let cuts = Array.from({ length: n }, (_, i) => round(seg.from + (i * length) / n));
  for (const at of onsets) {
    if (at <= seg.from + 0.12 || at >= seg.to - 0.12) continue;
    cuts = cuts.filter((c) => c === seg.from || Math.abs(c - at) > Math.min(1.2, pace * 0.45));
    cuts.push(round(at));
  }
  cuts = [...new Set(cuts)].sort((a, b) => a - b);
  /* no shot shorter than SHORTEST (a short section is one shot) */
  const least = Math.min(SHORTEST, length);
  const kept = [];
  for (const c of cuts) if (!kept.length || c - kept.at(-1) >= least) kept.push(c);
  while (kept.length > 1 && seg.to - kept.at(-1) < least) kept.pop();
  return kept.map((at, i) => ({ at, length: round((kept[i + 1] ?? seg.to) - at) }));
}

/**
 * The montage's clips: each cut given the next shot of its anchor's pool (the other pool when its own is empty), shots
 * coming round again from another moment of theirs. A shot shorter than its cut is slowed to fill it.
 */
export function placeShots(segments, pools, onsets) {
  const clips = [];
  const next = { horizon: 0, logo: 0 };
  const uses = new Map();
  for (const seg of segments) {
    if (seg.show !== 'montage') continue;
    const anchor = pools[seg.anchor]?.length ? seg.anchor : PLAN_OTHER[seg.anchor];
    const pool = pools[anchor] ?? [];
    if (!pool.length) continue;
    for (const cut of montageCuts(seg, onsets)) {
      let shot = pool[next[anchor] % pool.length];
      /* a long cut takes a long enough shot when there is one */
      for (let k = 0; k < pool.length && shot.length < cut.length; k++) shot = pool[(next[anchor] + k) % pool.length];
      next[anchor]++;
      const use = uses.get(shot.file) ?? 0;
      uses.set(shot.file, use + 1);
      /* never past the shot's file: its length is what came out of the cut */
      const play = Math.min(cut.length, shot.length);
      const speed = play < cut.length ? Math.max(0.25, round(play / cut.length)) : 1;
      const span = round(cut.length * speed);
      /* around the frame that was looked at, a little later each time the shot comes round */
      const look = shot.look ?? shot.length / 2;
      const from = round(Math.max(0, Math.min(shot.length - span, look - span / 2 + (use % 3) * 0.3 * (use % 2 ? 1 : -1))));
      clips.push({ kind: 'archive', at: cut.at, length: cut.length, file: shot.file, from: round(shot.from + from), span, speed, box: shot.box, anchor });
    }
  }
  return clips;
}
const PLAN_OTHER = { horizon: 'logo', logo: 'horizon' };

/** The montage's words as cues: each chunk from its word until the next (or a breath after its sentence), never past its section. */
export function wordCues(plan, sentences, segments) {
  const cues = [];
  const sectionAt = (t) => segments.find((s) => s.show === 'montage' && t >= s.from - 0.001 && t < s.to);
  plan.lines.forEach((line, i) => {
    if (line.show !== 'montage' || !line.words?.length) return;
    const sentence = sentences[i];
    line.words.forEach((chunk, k) => {
      const start = round(Math.max(0, sentence.words[chunk.word].start - 0.04));
      const seg = sectionAt(start + 0.05);
      if (!seg) return;
      const after = line.words[k + 1];
      const until = after ? sentence.words[after.word].start - 0.04 : Math.max(sentence.end + 0.5, start + 1.2);
      const end = round(Math.min(until, seg.to));
      if (end - start >= 0.25) cues.push({ start, end, text: chunk.text, anchor: seg.anchor });
    });
  });
  return cues;
}

const vttTime = (s) => {
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${sec.toFixed(3).padStart(6, '0')}`;
};
const escape = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/-->/g, '→');

/**
 * The caption track's file: the words in a quiet serif, placed by their anchor (above the horizon; under the name held
 * in the middle), the name held in the middle over the logo sections when there is no logo picture, and the end card.
 */
export function launchVtt({ cues, stage, target = {}, marks = [], end = null }) {
  return launchVtts({ cues, stage, target, marks, end, apart: false }).words;
}

/**
 * The words and the name as two caption files, so no two lines of one track overlap: the words (each one until the
 * next starts), and the name held in the middle with the end card (null: there is none).
 */
export function launchVtts({ cues, stage, target = {}, marks = [], end = null, apart = true }) {
  const unit = Math.min(stage.w, stage.h) / 1080;
  const px = (n) => `${Math.round(n * unit)}px`;
  const serif = '"Iowan Old Style", "Baskerville", "Palatino", "Times New Roman", Georgia, serif';
  const out = ['WEBVTT', '', 'NOTE Launch film words, set by Promptcut\'s Launch film template.', '', 'STYLE',
    `::cue { background: transparent; color: #f3efe6; font-family: ${serif}; font-size: ${px(66)}; font-weight: 400; `
      + `letter-spacing: 0.01em; line-height: 1.1; text-shadow: 0 0 ${px(24)} rgba(0,0,0,.45), 0 ${px(2)} ${px(6)} rgba(0,0,0,.35); }`,
    `::cue(.w) { animation: launch-in .28s ease-out both; }`,
    `::cue(.mark) { font-size: ${px(118)}; letter-spacing: -0.01em; }`,
    `::cue(.end) { font-size: ${px(104)}; letter-spacing: -0.01em; animation: launch-in .6s ease-out both; }`,
    '@keyframes launch-in { from { opacity: 0; } to { opacity: 1; } }', ''];
  const y = Math.round(((target.y ?? 0.6) - 0.055) * 1000) / 10;
  const named = [
    ...marks.map((m) => ({ ...m, settings: 'line:50%,center position:50% align:center size:90%', body: `<c.mark>${escape(m.text)}</c>` })),
    ...(end ? [{ start: end.start, end: end.end, settings: `line:${end.logo ? 62 : 50}%,center position:50% align:center size:90%`, body: `<c.end>${escape(end.text)}</c>` }] : []),
  ];
  const words = [...cues].sort((a, b) => a.start - b.start).map((c, i, list) => ({
    ...c,
    /* one word line at a time: each until the next one comes */
    ...(apart && list[i + 1] && list[i + 1].start < c.end ? { end: list[i + 1].start } : {}),
    settings: c.anchor === 'logo' ? 'line:61%,start position:50% align:center size:90%' : `line:${y}%,end position:50% align:center size:90%`,
    body: `<c.w>${escape(c.text)}</c>`,
  })).filter((c) => c.end - c.start >= 0.05);
  const file = (list) => {
    const lines = [...out];
    [...list].sort((a, b) => a.start - b.start).forEach((c, i) => lines.push(`c${i + 1}`, `${vttTime(c.start)} --> ${vttTime(c.end)} ${c.settings}`, c.body, ''));
    return lines.join('\n');
  };
  if (!apart) return { words: file([...words, ...named]), name: null };
  return { words: file(words), name: named.length ? file(named) : null };
}

/** A clip's box as its style: where it sits on the stage, the picture filling it. */
const boxStyle = (box) => `left: ${box.left}px; top: ${box.top}px; width: ${box.width}px; height: ${box.height}px; object-fit: fill`;

/**
 * The film with the Launch film's tracks: those of an earlier run replaced, the rest of the film (the cut, its sound)
 * kept. `parts`: the archive clips (placeShots), the screen parts `{ at, length, file, from }`, the montage sections
 * (for the texture), the logo picture and where it shows, the end card's start.
 */
export function withLaunch(value, { archive = [], screens = [], montage = [], logo = null, logoAt = [], end = null, stage, named = false }) {
  const next = structuredClone(value);
  next.tracks = next.tracks.filter((t) => !t.attrs?.[LAUNCH]);
  const ids = new Set(next.tracks.flatMap((t) => t.clips.map((c) => c.id)));
  const idFor = (base) => {
    let id = base;
    for (let i = 2; ids.has(id); i++) id = `${base}-${i}`;
    ids.add(id);
    return id;
  };
  const cover = [];
  archive.forEach((c, i) => cover.push({ src: c.file, id: idFor(`launch-shot-${i + 1}`), at: c.at, time: [c.from, round(c.from + c.span)],
    ...(c.speed !== 1 ? { speed: c.speed } : {}), style: `${boxStyle(c.box)}; --pc-lut: url(${LUT})`, attrs: { title: `Archive · ${c.anchor}` } }));
  screens.forEach((s, i) => cover.push({ src: s.file, id: idFor(`launch-screen-${i + 1}`), at: s.at, time: [s.from, round(s.from + s.length)],
    style: 'object-fit: cover', attrs: { title: 'Screen recording' } }));
  if (end) cover.push({ src: BLACK, id: idFor('launch-end'), at: end.start, time: [0, round(end.end - end.start)], attrs: { title: 'End card' } });
  cover.sort((a, b) => a.at - b.at);
  const grain = montage.map((m, i) => ({ src: GRAIN, id: idFor(`launch-texture-${i + 1}`), at: m.from, time: [0, round(m.to - m.from)], attrs: { title: 'Archive texture' } }));
  const tracks = [
    ...(named ? [{ clips: [], captions: { src: NAME, kind: 'captions', label: 'Launch name' }, attrs: { [LAUNCH]: 'name', title: 'Name' } }] : []),
    { clips: [], captions: { src: WORDS, kind: 'captions', label: 'Launch words' }, attrs: { [LAUNCH]: 'words', title: 'Words' } },
  ];
  if (logo && (logoAt.length || end)) {
    const w = Math.round(stage.w * 0.24);
    const spots = [...logoAt.map((m) => ({ ...m, top: 0.5 })), ...(end ? [{ from: end.start, to: end.end, top: 0.4 }] : [])];
    tracks.push({ clips: spots.map((m, i) => ({ src: logo.file, id: idFor(`launch-logo-${i + 1}`), at: m.from, time: [0, round(m.to - m.from)],
      style: `left: ${Math.round((stage.w - w) / 2)}px; top: ${Math.round(stage.h * m.top - (w / logo.aspect) / 2)}px; width: ${w}px; object-fit: contain` })),
    attrs: { [LAUNCH]: 'logo', title: 'Logo' } });
  }
  if (grain.length) tracks.push({ clips: grain, attrs: { [LAUNCH]: 'texture', title: 'Archive texture' } });
  tracks.push({ clips: cover, attrs: { [LAUNCH]: 'cover', title: 'Launch film' } });
  next.tracks = [...tracks, ...next.tracks];
  return next;
}

/** The pages, the LUT and the words file the film names, written into the project. */
export async function writeLaunchFiles(root, vtt, nameVtt = null) {
  for (const [rel, text] of [[LUT, archiveCube()], [GRAIN, GRAIN_PAGE], [BLACK, BLACK_PAGE], [WORDS, vtt], ...(nameVtt ? [[NAME, nameVtt]] : [])]) {
    await mkdir(dirname(join(root, rel)), { recursive: true });
    await writeFile(join(root, rel), text);
  }
}
