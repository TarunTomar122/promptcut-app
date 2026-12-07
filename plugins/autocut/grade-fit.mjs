/**
 * A look fitted to its footage. A bundled look is one table for every clip; a warm room shot warm, made warmer, reads
 * orange, and a face lit by a cooler screen than the wall behind it goes grey when the wall is cooled. So each take is
 * measured once (clipProbe: a few frames, the face found in them): the skin of the face, the brightest near-greys away
 * from the person (walls, ceilings, paper), and whether it is a screen recording. fittedCube then puts a white balance
 * before the look that keeps the face on the skin-tone line and as colourful as it was, cools or warms the room as far
 * as that allows, and lets a warm look add only the warmth the room does not have already. The result is the same
 * kind of file a look always was (a 3D LUT made for the screen), so the preview, its graded copy and the export are
 * unchanged. Nothing is fitted to a screen recording or slides (their colours are not a room's): the look is as chosen.
 * A take with a face also gets where its person is (takeMatte) and a look for the background alone (backgroundCube):
 * the room balanced as the face would not let it be, and set back a little; the clip's graded copy mixes the two by
 * the matte (seekable.mjs), and anywhere else the person's look is the whole picture's, as before.
 */
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { compile, cubeText } from 'promptcut/color';
import { looksLikeInterface } from './edit-vision.mjs';
import { ffmpegBytes, ffmpegRun, probeJson } from './reel/media.mjs';
import { withScratch } from './speech.mjs';

const VERSION = 3;
const MATTE_VERSION = 2;
export const W = 320, H = 180;
const SAMPLES = 6;
const LUMA = [0.2126, 0.7152, 0.0722];
/** Where the skin-tone line is on a vectorscope (Rec.709 Cb/Cr, degrees from +Cb toward +Cr). */
export const SKIN_LINE = 123;

const luma = (c) => c[0] * LUMA[0] + c[1] * LUMA[1] + c[2] * LUMA[2];
const quantile = (values, q) => { const s = Float64Array.from(values).sort(); return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : NaN; };
const medianRgb = (px) => [0, 1, 2].map((c) => quantile(px.map((p) => p[c]), 0.5));

/** A colour's hue on a vectorscope (degrees) and its distance from grey there. */
export function scope(c) {
  const y = luma(c), cb = (c[2] - y) / 1.8556, cr = (c[0] - y) / 1.5748;
  return { hue: ((Math.atan2(cr, cb) * 180) / Math.PI + 360) % 360, size: Math.hypot(cb, cr) };
}

/** CIE L*a*b* of a screen colour (sRGB primaries, D65). */
export function lab(c) {
  const [r, g, b] = c.map((v) => (v <= 0.04045 ? v / 12.92 : ((Math.max(0, v) + 0.055) / 1.055) ** 2.4));
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const x = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047), y = f(0.2126 * r + 0.7152 * g + 0.0722 * b), z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

/**
 * One frame's colours (`rgb`: W×H RGB bytes; `box`: the face, [x1, y1, x2, y2] of the frame, or none): pixels of the
 * face's skin (its cheeks, the middle of their brightness), the background's neutral (the least coloured third of
 * the bright pixels away from the person) and how bright the brightest 2% of the picture is, each 0–1.
 */
export function frameColours(rgb, box) {
  const n = W * H, y = new Float32Array(n), spread = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const r = rgb[i * 3], g = rgb[i * 3 + 1], b = rgb[i * 3 + 2];
    y[i] = (r * LUMA[0] + g * LUMA[1] + b * LUMA[2]) / 255;
    spread[i] = (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
  }
  const median = (indices) => [0, 1, 2].map((c) => quantile(indices.map((i) => rgb[i * 3 + c] / 255), 0.5));
  const rows = (y0, y1, x0, x1, keep) => {
    const out = [];
    for (let row = Math.max(0, Math.floor(y0 * H)); row < Math.min(H, Math.ceil(y1 * H)); row++) {
      for (let x = Math.max(0, Math.floor(x0 * W)); x < Math.min(W, Math.ceil(x1 * W)); x++) if (keep(row * W + x)) out.push(row * W + x);
    }
    return out;
  };
  let skin = null, bright;
  if (box) {
    const [x1, y1, x2, y2] = box, w = x2 - x1, h = y2 - y1;
    /* the cheeks: below glasses and eyes, beside the nose, above the mouth (lips are redder than skin) */
    const face = [x1 + 0.12 * w, x2 - 0.35 * w].flatMap((x) => rows(y1 + 0.48 * h, y1 + 0.66 * h, x, x + 0.23 * w, () => true));
    if (face.length >= 12) {
      const ys = face.map((i) => y[i]), lo = quantile(ys, 0.15), hi = quantile(ys, 0.9);
      const kept = face.filter((i) => y[i] >= lo && y[i] <= hi);
      /* twenty of them as they are: a look is judged on the face by its pixels, not by their average */
      skin = Array.from({ length: Math.min(20, kept.length) }, (_, k) => kept[Math.floor((k * kept.length) / Math.min(20, kept.length))])
        .map((i) => [rgb[i * 3] / 255, rgb[i * 3 + 1] / 255, rgb[i * 3 + 2] / 255]);
    }
    /* away from the person: not beside the head, nor below it (the body) */
    const person = (i) => { const fx = (i % W) / W, fy = Math.floor(i / W) / H; return fx > x1 - w && fx < x2 + w && fy > y1 - 0.4 * h; };
    bright = rows(0, 1, 0, 1, (i) => y[i] > 0.45 && y[i] < 0.94 && !person(i));
  } else bright = rows(0, 1, 0, 1, (i) => y[i] > 0.45 && y[i] < 0.94);
  let neutral = null;
  if (bright.length >= 50) {
    const most = quantile(bright.map((i) => spread[i]), 0.35);
    neutral = median(bright.filter((i) => spread[i] <= most));
    /* a coloured set has no grey to balance by (a third of its brightest is still this coloured) */
    if ((Math.max(...neutral) - Math.min(...neutral)) / Math.max(...neutral) > 0.4) neutral = null;
  }
  return { skin, neutral, p98: quantile(y, 0.98) };
}

/** The colours of a take from its frames' (frameColours): the skin pixels of all, the median neutral and p98. */
export function takeColours(frames) {
  const skin = frames.flatMap((f) => f.skin ?? []), neutrals = frames.map((f) => f.neutral).filter(Boolean);
  return { skin: skin.length ? skin : null, neutral: neutrals.length ? medianRgb(neutrals) : null, p98: quantile(frames.map((f) => f.p98), 0.5) };
}

const gray = (rgb) => Uint8Array.from({ length: W * H }, (_, i) => Math.round(rgb[i * 3] * 0.299 + rgb[i * 3 + 1] * 0.587 + rgb[i * 3 + 2] * 0.114));

/**
 * What `file` looks like (frames at even times across it): `{ interface: true }` for a screen recording or slides,
 * `{ hdr: true }` for HDR (graded through its own transforms, not fitted here), else takeColours'. `faces(dir, names)`:
 * the faces in those JPEGs of the frames in `dir` (a list of [x1, y1, x2, y2] for each, as film's withFaceTracking
 * finds them); none: the background alone is gone by.
 */
export async function measureTake(file, { signal, faces = async () => [] } = {}) {
  const info = await probeJson(file, signal);
  const video = (info.streams ?? []).find((s) => s.codec_type === 'video' && s.disposition?.attached_pic !== 1);
  if (!video) return null;
  if (/arib-std-b67|smpte2084/.test(String(video.color_transfer))) return { hdr: true };
  const duration = Number(video.duration ?? info.format?.duration) || 0;
  const matrix = !video.color_space || video.color_space === 'unknown' ? 'bt709' : 'auto';
  return withScratch(async (dir) => {
    const frames = [];
    for (let i = 0; i < SAMPLES; i++) {
      /* one seek a frame: its colours read here, and a picture of it for the face finder */
      const rgb = await ffmpegBytes(['-threads', '4', '-ss', String(Math.round(duration * ((i + 0.5) / SAMPLES) * 1000) / 1000), '-i', file, '-an',
        '-filter_complex', `[0:v]split[a][b];[a]scale=${W}:${H}:flags=area:in_color_matrix=${matrix},format=rgb24[c];[b]scale=384:384:force_original_aspect_ratio=decrease[f]`,
        '-map', '[c]', '-frames:v', '1', '-f', 'rawvideo', 'pipe:1', '-map', '[f]', '-frames:v', '1', '-y', join(dir, `${i}.jpg`)], { signal });
      if (rgb.length === W * H * 3) frames.push({ rgb, name: `${i}.jpg` });
    }
    if (!frames.length) return null;
    if (frames.filter((f) => looksLikeInterface(gray(f.rgb))).length >= frames.length * 0.4) return { interface: true };
    /* the face in each frame, the largest; none found (or the finder failing) leaves the background alone to go by */
    const found = await faces(dir, frames.map((f) => f.name)).catch(() => []);
    const size = ([x1, y1, x2, y2]) => (x2 - x1) * (y2 - y1);
    return takeColours(frames.map((f, i) => frameColours(f.rgb, (found?.[i] ?? []).filter((b) => b[3] - b[1] >= 0.12)
      .reduce((a, b) => (!a || size(b) > size(a) ? b : a), null))));
  });
}

/** @type {Map<string, Promise<object | null>>} */
const measured = new Map();
/**
 * The take in `file` measured (measureTake, its faces found by `film`'s face finder), kept in the project's cache by
 * the file's version: a take is measured once. Null when it can't be (its look is then used as it is).
 */
export async function takeLook(film, root, file, signal) {
  let info;
  try { info = await stat(file); } catch { return null; }
  const key = createHash('sha256').update(JSON.stringify([VERSION, file, info.size, info.mtimeMs])).digest('hex').slice(0, 24);
  const kept = join(root, '.promptcut', 'cache', 'grade-fit', `${key}.json`);
  if (!measured.has(key)) {
    measured.set(key, (async () => {
      const there = await readFile(kept, 'utf8').then(JSON.parse, () => undefined);
      if (there !== undefined) return there;
      const { withFaceTracking } = await film.drawing();
      const result = await measureTake(file, { signal, faces: (dir, names) => withFaceTracking(dir, (detect) => detect(names), signal) });
      await mkdir(join(root, '.promptcut', 'cache', 'grade-fit'), { recursive: true });
      await writeFile(kept, JSON.stringify(result));
      return result;
    })().catch(() => { measured.delete(key); return null; }));
  }
  return measured.get(key);
}

/** Pictures of the person's matte a second, and the most a take gets (a long one fewer a second). */
const MATTE_FPS = 4, MATTE_FRAMES = 1200;
/** @type {Map<string, Promise<string | null>>} */
const matted = new Map();
/**
 * Where the person of the take in `file` is in each moment: a small video (256 wide, a few pictures a second, white
 * where the person is) made by `film`'s person finder, kept in the project's cache by the file's version. Its path in
 * the project, or null when it can't be made. A graded copy of the take grades the person and the background apart
 * by it (seekable.mjs), blending between its pictures. Each picture is the person only where its neighbours say so
 * too: a person who moves is never ahead of where the blend puts the matte, so the person's grade (warmer, for a face
 * lit warm) is never left on the wall behind them; a quick hand may be graded as the background for a moment.
 */
export async function takeMatte(film, root, file, signal) {
  let info;
  try { info = await stat(file); } catch { return null; }
  const key = createHash('sha256').update(JSON.stringify([MATTE_VERSION, file, info.size, info.mtimeMs])).digest('hex').slice(0, 24);
  const path = `.promptcut/cache/matte/${key}.mp4`, out = join(root, path);
  if (!matted.has(key)) {
    matted.set(key, (async () => {
      if (await stat(out).then(() => true, () => false)) return path;
      const duration = Number((await probeJson(file, signal)).format?.duration) || 0;
      const fps = Math.min(MATTE_FPS, Math.max(0.2, MATTE_FRAMES / Math.max(1, duration)));
      return withScratch(async (dir) => {
        await ffmpegRun(['-threads', '4', '-hwaccel', 'auto', '-i', file, '-an', '-sn', '-vf', `fps=${fps},scale=256:-2:flags=area`, '-q:v', '3', join(dir, '%06d.jpg')], { signal });
        const names = (await readdir(dir)).filter((n) => n.endsWith('.jpg')).sort();
        if (!names.length) return null;
        const { withFaceTracking } = await film.drawing();
        const mattes = await withFaceTracking(dir, async (_faces, people) => {
          const found = [];
          for (let i = 0; i < names.length; i += 48) { signal?.throwIfAborted(); found.push(...await people(names.slice(i, i + 48))); }
          return found;
        }, signal);
        const { w, h } = mattes[0];
        if (!(w > 0 && h > 0) || mattes.some((m) => m.w !== w || m.h !== h)) return null;
        const bytes = mattes.map((m) => Buffer.from(m.data, 'base64'));
        const kept = bytes.map((now, i) => {
          const before = bytes[Math.max(0, i - 1)], after = bytes[Math.min(bytes.length - 1, i + 1)], out = Buffer.alloc(now.length);
          for (let p = 0; p < now.length; p++) out[p] = Math.min(before[p], now[p], after[p]);
          return out;
        });
        await writeFile(join(dir, 'matte.raw'), Buffer.concat(kept));
        /* every picture a key frame, so a copy of a part of the take seeks straight to its own */
        const part = join(dir, 'matte.mp4');
        await ffmpegRun(['-f', 'rawvideo', '-pix_fmt', 'gray', '-s', `${w}x${h}`, '-framerate', String(fps), '-i', join(dir, 'matte.raw'),
          '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '10', '-g', '1', '-pix_fmt', 'yuvj420p', '-threads', '4', part], { signal });
        await mkdir(join(root, '.promptcut', 'cache', 'matte'), { recursive: true });
        /* whole or not there: the scratch folder may be on another disk */
        await writeFile(`${out}.part`, await readFile(part));
        await rename(`${out}.part`, out);
        return path;
      });
    })().catch(() => { matted.delete(key); return null; }));
  }
  return matted.get(key);
}

/**
 * What is put before the look: a white balance (`temp`, `tint`: stops, as make-luts.py's) in linear light, each
 * colour's brightness kept as the looks' own do, then the mids lifted (`lift`: y + lift·y·(1−y)^1.5 on brightness, the
 * colour scaled with it, so a lifted face keeps its colour and the highlights stay where they were). `ev`: stops of
 * exposure, `sat`: saturation (1 as it is), each for a background graded apart from its subject (backgroundCube).
 */
export function prepare(c, { temp = 0, tint = 0, lift = 0, ev = 0, sat = 1 }, out) {
  const r = Math.max(0, c[0]) ** 2.2, g = Math.max(0, c[1]) ** 2.2, b = Math.max(0, c[2]) ** 2.2;
  const r2 = r * 2 ** temp, g2 = g * 2 ** -tint, b2 = b * 2 ** -temp;
  const k = (luma([r, g, b]) / Math.max(1e-9, luma([r2, g2, b2]))) * 2 ** ev;
  out[0] = (r2 * k) ** (1 / 2.2); out[1] = (g2 * k) ** (1 / 2.2); out[2] = (b2 * k) ** (1 / 2.2);
  const y = luma(out), up = y > 1e-6 && lift ? 1 + lift * (1 - Math.min(1, y)) ** 1.5 : 1;
  for (let i = 0; i < 3; i++) out[i] = Math.min(1, Math.max(0, (y + (out[i] - y) * sat) * up));
  return out;
}

/** The faces' brightness (Y′) to lift toward, by how light the skin is (ITA°): never one brightness for every face. */
const FACE_LIGHT = [[41, 0.63], [10, 0.56], [-30, 0.5], [-Infinity, 0.37]];
/**
 * How much to lift the mids (prepare's `lift`) for the face to be about as bright as faces of its skin type are best
 * seen, never more than half a stop, never down; 0 without a face.
 */
export function faceLift(take) {
  if (!take?.skin) return 0;
  const skin = medianRgb(take.skin), [L, , b] = lab(skin), y = luma(skin);
  const ita = (Math.atan2(L - 50, b) * 180) / Math.PI;
  const aim = FACE_LIGHT.find(([from]) => ita > from)[1];
  if (!(y > 0.02) || y >= aim) return 0;
  /* half a stop in linear light is ×1.17 on the screen */
  return Math.round(Math.min((aim - y) / (y * (1 - y) ** 1.5), 0.17 / (1 - y) ** 1.5) * 1000) / 1000;
}

const chroma = (c) => { const l = lab(c); return Math.hypot(l[1], l[2]); };

/**
 * The white balance (`temp`, `tint`) that fits a look to a take measured by measureTake, through `grade` (the look as
 * a function of 0–1 RGB, at its strength), with the mids lifted by `lift`. The face comes first: of the balances that
 * leave it as near the skin-tone line (within 2.5°) and as colourful (never paler than the footage, nor than the look
 * alone makes it; nor much richer than either) as any can, the one that brings the room's neutral nearest its aim, by the least change. The aim:
 * the look's own rendering of a grey plus a third of the room's cast (a warm room stays a little warm), a cast the
 * look adds as well not added twice (the warmer of the two is kept), never warmer than b* 16. Also says how the face
 * (`face`: its graded median) and the room (`wall`) come out.
 */
export function fitBalance(grade, take, lift = 0) {
  const out = [0, 0, 0], tmp = [0, 0, 0];
  const through = (c, temp, tint) => grade(prepare(c, { temp, tint, lift }, tmp), out);
  /* the face as the look would show it: the median of its pixels graded */
  const face = (temp, tint) => take.skin && medianRgb(take.skin.map((c) => [...through(c, temp, tint)]));
  const wall = (temp, tint) => take.neutral && [...through(take.neutral, temp, tint)];
  let aim = null;
  if (take.neutral) {
    const room = lab(take.neutral), y = luma(take.neutral);
    const looked = lab(grade([y, y, y], [0, 0, 0]));
    const merge = (l, r) => (Math.sign(l) === Math.sign(r) ? Math.sign(l) * Math.max(Math.abs(l), Math.abs(r)) : l + r);
    aim = [merge(looked[1], room[1] / 3), Math.min(16, merge(looked[2], room[2] / 3))];
  }
  /* the face's colourfulness (C*): never paler than the footage or the look alone makes it (a face already richer than
     a healthy 18 may lose some), nor much richer than either */
  const raw = take.skin && chroma(medianRgb(take.skin)), looked = take.skin && chroma(face(0, 0));
  const pale = Math.min(18, 0.97 * Math.min(raw, looked)), rich = Math.max(24, 1.15 * Math.max(raw, looked));
  const tried = [];
  for (let temp = -0.45; temp <= 0.4501; temp += 0.03) for (let tint = -0.06; tint <= 0.0601; tint += 0.02) {
    let off = 0, room = 30 * (temp * temp + tint * tint);
    if (take.skin) {
      const skin = face(temp, tint);
      off = Math.max(0, Math.abs(scope(skin).hue - SKIN_LINE) - 2.5) + 0.5 * Math.max(0, pale - chroma(skin), chroma(skin) - rich);
    }
    if (aim) {
      const w = lab(wall(temp, tint));
      room += (w[1] - aim[0]) ** 2 + (w[2] - aim[1]) ** 2;
    }
    tried.push({ off, room, temp, tint });
  }
  const best = Math.min(...tried.map((t) => t.off));
  const pick = tried.filter((t) => t.off <= best + 0.25).reduce((a, b) => (b.room < a.room ? b : a));
  const temp = Math.round(pick.temp * 1000) / 1000, tint = Math.round(pick.tint * 1000) / 1000;
  return { temp, tint, face: face(temp, tint), wall: wall(temp, tint) };
}

/**
 * Whether a look's result is within what reads as a healthy face in a natural room: skin within 5° of the skin-tone
 * line and no more colourful than C* 30, the room no warmer than b* 16 (or than it is balanced without the look).
 */
const healthy = (fit, plain) => (!fit.face || (Math.abs(scope(fit.face).hue - SKIN_LINE) <= 5 && chroma(fit.face) <= 30))
  && (!fit.wall || lab(fit.wall)[2] <= Math.max(16, plain?.wall ? lab(plain.wall)[2] + 0.5 : -Infinity));

/** The look `ops` (one 3D LUT) put on at `s` (0–1) as a function of 0–1 RGB. */
const lookAt = (ops) => {
  const look = compile(ops);
  return (s) => (c, out) => {
    look(c[0], c[1], c[2], out);
    for (let i = 0; i < 3; i++) out[i] = c[i] + (out[i] - c[i]) * s;
    return out;
  };
};
const fits = (ops, take) => ops.length === 1 && ops[0].type === 'lut3d' && Boolean(take?.skin || take?.neutral);

/** `grade` with `before` (prepare's) put before it, as a 33-point `.cube` titled `title`. */
function bakeCube(grade, before, title) {
  const size = 33, lut = new Float32Array(size ** 3 * 3), c = [0, 0, 0], out = [0, 0, 0];
  let i = 0;
  for (let b = 0; b < size; b++) for (let g = 0; g < size; g++) for (let r = 0; r < size; r++) {
    grade(prepare([r / (size - 1), g / (size - 1), b / (size - 1)], before, c), out);
    lut[i++] = out[0]; lut[i++] = out[1]; lut[i++] = out[2];
  }
  return cubeText({ size, lut, shaper: null }, title);
}

/**
 * The fit of the look (`ops`, a screen LUT's) at `strength` (0–1) to `take` (measureTake): the strength asked for is
 * the most it is put on at, lowered (5% at a time, to a fifth at least) until the face and the room stay healthy;
 * fitBalance's white balance and faceLift's lift before it. Null when the look is not one this fits.
 */
function fitLook(ops, strength, take) {
  if (!fits(ops, take)) return null;
  const at = lookAt(ops), lift = faceLift(take);
  const plain = fitBalance(at(0), take, lift);
  let s = strength, fit = fitBalance(at(s), take, lift);
  while (s > 0.2 + 1e-9 && !healthy(fit, plain)) fit = fitBalance(at((s = Math.max(0.2, s - 0.05))), take, lift);
  return { at, s, temp: fit.temp, tint: fit.tint, lift };
}

/**
 * The look (`ops`, a screen LUT's) at `strength` (0–1), fitted to `take` (measureTake, fitLook): a 33-point `.cube`.
 * Null when there is nothing to fit, or the look is not one this fits (one with its own domain or shaper): then it is
 * mixed as ever.
 */
export function fittedCube(ops, strength, take) {
  const fit = fitLook(ops, strength, take);
  if (!fit) return null;
  const { at, s, temp, tint, lift } = fit;
  if (!temp && !tint && !lift && s === strength) return null;
  return bakeCube(at(s), { temp, tint, lift }, `Promptcut Look (fitted: strength ${Math.round(s * 100)}%, temp ${temp}, tint ${tint}, lift ${lift})`);
}

/** How the background is set back from the person in front of it: a little darker, a little less colourful. */
const BACKGROUND = { ev: -0.12, sat: 0.9 };
/** The most the background's white balance strays from the person's (stops): more shows as a coloured edge. */
const APART = 0.3;
/**
 * The look for the background behind the person of `take` (one with a face): fittedCube's, at its strength, balanced
 * for the room alone, as a grade is that need not keep a face: about 70% of the room's cast taken out (a warm look's own
 * warmth kept, never warmer than b* 16), the white balance within APART of the person's, then set back (BACKGROUND).
 * Null when there is no face to set it apart from, or the look is not one this fits.
 */
export function backgroundCube(ops, strength, take) {
  const fit = take?.skin ? fitLook(ops, strength, take) : null;
  if (!fit) return null;
  const { at, s, temp, tint } = fit, grade = at(s), out = [0, 0, 0], tmp = [0, 0, 0];
  let best = { temp, tint };
  if (take.neutral) {
    const room = lab(take.neutral), y = luma(take.neutral), looked = lab(grade(prepare([y, y, y], BACKGROUND, tmp), [0, 0, 0]));
    const merge = (l, r) => (Math.sign(l) === Math.sign(r) ? Math.sign(l) * Math.max(Math.abs(l), Math.abs(r)) : l + r);
    const aim = [merge(looked[1], room[1] * 0.3), Math.min(16, merge(looked[2], room[2] * 0.3))];
    let cost = Infinity;
    for (let t = Math.max(-0.45, temp - APART); t <= Math.min(0.45, temp + APART) + 1e-4; t += 0.03) {
      for (let ti = Math.max(-0.06, tint - 0.04); ti <= Math.min(0.06, tint + 0.04) + 1e-4; ti += 0.02) {
        const w = lab(grade(prepare(take.neutral, { temp: t, tint: ti, ...BACKGROUND }, tmp), out));
        const c = (w[1] - aim[0]) ** 2 + (w[2] - aim[1]) ** 2 + 10 * ((t - temp) ** 2 + (ti - tint) ** 2);
        if (c < cost) { cost = c; best = { temp: Math.round(t * 1000) / 1000, tint: Math.round(ti * 1000) / 1000 }; }
      }
    }
  }
  return bakeCube(grade, { ...best, ...BACKGROUND }, `Promptcut Look (background: strength ${Math.round(s * 100)}%, temp ${best.temp}, tint ${best.tint}, ev ${BACKGROUND.ev}, sat ${BACKGROUND.sat})`);
}
