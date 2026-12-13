/**
 * The creator's clips for a reel: every video and picture of the project's Media but the reference and its song (and
 * files fetched from a service or the library). Each is probed (length, shape as shown, rotation, when it was
 * recorded: its metadata in the computer's own time zone, else its name, else the file's date), looked at in four
 * frames (one for a picture), and measured from them: how light it is, how warm (red against blue) and how colourful.
 * The frames go to the agent as sheets of six clips a sheet, each row numbered C1, C2… Kept per file in the project's
 * cache, so asking again is quick.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { readable } from 'promptcut/plugin-server';
import { listAssetSources } from 'promptcut/kernel/server/asset-sources';
import { CACHE } from './reference.mjs';
import { clockLabel, ffmpegBytes, label, mediaFacts, paste, picture, writeJpeg } from './media.mjs';

const MOST = 60;
const BOX = 200;
const FRAMES = [0.1, 0.37, 0.63, 0.9];
const ROWS = 6;
const VERSION = 3;
const r2 = (v) => Math.round(v * 100) / 100;
const r3 = (v) => Math.round(v * 1000) / 1000;
const isStill = (kind) => kind === 'image' || kind === 'still';

/** The project's own clips to make the reel of: videos and pictures in Media but `exclude`, by name. */
export async function reelClips(root, exclude = []) {
  // Copy Style may have imported several references across retries. None of
  // them is source footage, even when the current reference has changed.
  const skip = new Set(exclude.filter(Boolean));
  const files = await listAssetSources(root);
  return files.filter(({ path, kind, source }) => !source && (kind === 'video' || isStill(kind)) && !skip.has(path)
    && !/^assets\/(?:audio|broll|captions|inspiration\/|brief\/|\.)/i.test(path) && !/\/\./.test(path) && !/\.source\.json$/i.test(path))
    .sort((a, b) => a.path.localeCompare(b.path)).slice(0, MOST);
}

/** When a file was recorded, from its name: Pixel's `PXL_YYYYMMDD_HHMMSS` (UTC), or `IMG_/VID_YYYYMMDD_HHMMSS` (local). */
export function timeFromName(name) {
  const m = /(PXL|IMG|VID|MVIMG)?[_-]?(20\d{2})(\d{2})(\d{2})[_-](\d{2})(\d{2})(\d{2})/.exec(name);
  if (!m) return null;
  const [, brand, y, mo, d, h, mi, s] = m;
  const date = brand === 'PXL' ? new Date(Date.UTC(+y, +mo - 1, +d, +h, +mi, +s)) : new Date(+y, +mo - 1, +d, +h, +mi, +s);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Light (0–1), warmth (red less blue, −1–1) and colour (saturation 0–1) of raw RGB pixels, padding (#111) left out. */
export function measure(data) {
  let n = 0, luma = 0, warm = 0, sat = 0;
  for (let i = 0; i + 2 < data.length; i += 3) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    if (r === 17 && g === 17 && b === 17) continue;
    n++;
    luma += (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    warm += (r - b) / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    sat += max ? (max - min) / max : 0;
  }
  return n ? { light: r2(luma / n), warmth: r2(warm / n), colour: r2(sat / n) } : { light: 0, warmth: 0, colour: 0 };
}

/** Four frames of a video (or a picture once) as one raw row, each fitted in a BOX square. */
async function rowOf(file, facts, still, signal) {
  const fit = `scale=${BOX}:${BOX}:force_original_aspect_ratio=decrease,pad=${BOX}:${BOX}:(ow-iw)/2:(oh-ih)/2:color=0x111111,setsar=1`;
  if (still || !(facts.duration > 0.3)) {
    const one = await ffmpegBytes(['-i', file, '-frames:v', '1', '-vf', fit, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { signal });
    return { w: BOX, h: BOX, data: one, times: [0] };
  }
  const times = FRAMES.map((f) => r3(facts.duration * f));
  /* each frame the key frame at or before its time: no decoding up to it (a 4K clip's frames are slow to decode) */
  const inputs = times.flatMap((t) => ['-noaccurate_seek', '-ss', String(t), '-i', file]);
  const graph = `${times.map((_, i) => `[${i}:v]${fit},trim=end_frame=1,setpts=0[v${i}]`).join(';')};${times.map((_, i) => `[v${i}]`).join('')}hstack=inputs=${times.length}`;
  const data = await ffmpegBytes([...inputs, '-filter_complex', graph, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { signal });
  if (data.length !== BOX * times.length * BOX * 3) throw new Error(`No frames could be read from ${basename(file)}.`);
  return { w: BOX * times.length, h: BOX, data, times };
}

/** A clip studied: its facts and its row of frames (from the cache when the file has not changed). */
async function study(root, item, cacheDir, signal) {
  const file = readable(root, item.path);
  const info = await stat(file);
  const key = createHash('sha1').update(JSON.stringify([VERSION, item.path, info.size, info.mtimeMs])).digest('hex').slice(0, 16);
  const factsFile = join(cacheDir, `${key}.json`), rowFile = join(cacheDir, `${key}.rgb`);
  try {
    const kept = JSON.parse(await readFile(factsFile, 'utf8'));
    const data = await readFile(rowFile);
    return { ...kept, row: { w: kept.rowW, h: BOX, data, times: kept.frameTimes } };
  } catch { /* not kept yet */ }
  const still = isStill(item.kind);
  const facts = await mediaFacts(file, signal);
  const row = await rowOf(file, facts, still, signal);
  let created = facts.created ? new Date(facts.created) : null, from = 'metadata';
  /* a creation time of 0 (1970, 1904) is a camera that never set it */
  if (!created || Number.isNaN(created.getTime()) || created.getFullYear() < 2000) {
    created = timeFromName(basename(item.path));
    from = 'name';
  }
  if (!created) { created = new Date(info.mtimeMs); from = 'file'; }
  const kept = {
    path: item.path, kind: still ? 'still' : 'video', duration: still ? 0 : r3(facts.duration), w: facts.w, h: facts.h, shape: facts.shape,
    rotation: facts.rotation, created: created.toISOString(), createdFrom: from, ...measure(row.data), rowW: row.w, frameTimes: row.times,
  };
  await writeFile(rowFile, row.data);
  await writeFile(factsFile, JSON.stringify(kept));
  return { ...kept, row };
}

/** Minutes after midnight of a date, in the computer's own time zone. */
const minuteOfDay = (date) => date.getHours() * 60 + date.getMinutes() + date.getSeconds() / 60;

/**
 * Study the project's clips (see the top of this file). `exclude`: project paths left out (the reference). `dir`: a
 * scratch folder for the sheets. Returns the clips, each with its id (C1…), facts and clock label, and the sheets.
 */
export async function studyClips(root, { exclude = [], dir, signal, onClip = () => {} } = {}) {
  const items = await reelClips(root, exclude);
  const cacheDir = join(root, CACHE, 'clips');
  await mkdir(cacheDir, { recursive: true });
  const studied = new Array(items.length);
  let next = 0, done = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      signal?.throwIfAborted();
      try { studied[i] = await study(root, items[i], cacheDir, signal); }
      catch (error) { if (signal?.aborted) throw error; studied[i] = null; /* unreadable: left out */ }
      onClip(++done, items.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, items.length) }, worker));
  const clips = studied.filter(Boolean).map((c, i) => {
    const created = new Date(c.created);
    return { ...c, id: `C${i + 1}`, n: i + 1, clock: clockLabel(created), minute: r2(minuteOfDay(created)),
      day: `${created.getFullYear()}-${String(created.getMonth() + 1).padStart(2, '0')}-${String(created.getDate()).padStart(2, '0')}` };
  });
  const sheets = [];
  if (dir) {
    await mkdir(dir, { recursive: true });
    for (let s = 0; s * ROWS < clips.length; s++) {
      const rows = clips.slice(s * ROWS, (s + 1) * ROWS);
      const w = BOX * FRAMES.length, gap = 6;
      const sheet = picture(w, rows.length * (BOX + gap) - gap, 40);
      rows.forEach((c, i) => {
        paste(sheet, c.row, 0, i * (BOX + gap));
        label(sheet, c.id, 0, i * (BOX + gap), 4);
      });
      const file = join(dir, `clips-${s + 1}.jpg`);
      await writeJpeg(sheet, file, signal);
      sheets.push({ file, ids: rows.map((c) => c.id) });
    }
  }
  return { clips: clips.map(({ row: _row, rowW: _w, ...c }) => c), sheets, found: items.length };
}

/** One line a clip, for the agent: its id, file, length, shape, when it was recorded and how it looks. */
export function clipLine(c) {
  const when = new Date(c.created);
  const day = when.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  const kind = c.kind === 'still' ? 'a picture' : `video ${c.duration} s`;
  return `${c.id} ${basename(c.path)} — ${kind}, ${c.shape}; recorded ${day} at ${c.clock}${c.createdFrom === 'file' ? ' (file date: unsure)' : ''};` +
    ` light ${c.light}, warmth ${c.warmth >= 0 ? '+' : ''}${c.warmth}, colour ${c.colour}`;
}
