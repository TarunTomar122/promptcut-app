import { open, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { ffmpegRun } from './reel/media.mjs';
import { withScratch } from './speech.mjs';

export async function faceTracks(film, batches, signal) {
  if (!batches.length) return [];
  const { withFaceTracking } = await film.drawing();
  return withScratch((dir) => withFaceTracking(dir, async (detect) => {
    const result = [];
    for (const [i, { file, from, to, times }] of batches.entries()) {
      const prefix = `face-${i}-`;
      const size = 'scale=384:384:force_original_aspect_ratio=decrease';
      if (times) {
        for (const [j, time] of times.entries()) {
          await ffmpegRun(['-ss', String(time), '-i', file, '-vf', size, '-frames:v', '1', join(dir, `${prefix}${j}.jpg`)], { signal });
        }
      } else {
        await ffmpegRun(['-ss', String(from), '-i', file, '-an', '-t', String(to - from), '-vf', `fps=2:start_time=0,${size}`,
          '-q:v', '4', join(dir, `${prefix}%06d.jpg`)], { signal });
      }
      const names = (await readdir(dir)).filter((name) => name.startsWith(prefix)).sort();
      const frames = [];
      for (let offset = 0; offset < names.length; offset += 48) {
        signal?.throwIfAborted();
        const found = await detect(names.slice(offset, offset + 48));
        found.forEach((boxes, i) => {
          boxes.sort((a, b) => (b[2] - b[0]) * (b[3] - b[1]) - (a[2] - a[0]) * (a[3] - a[1]));
          const box = boxes[0];
          // Treat a large face as a presenter, not a thumbnail or a video-call tile in a screen capture.
          if (box && box[3] - box[1] >= .12 && box[2] - box[0] >= .065) {
            frames.push({ time: times?.[offset + i] ?? from + (offset + i) / 2,
              x: (box[0] + box[2]) / 2, y: (box[1] + box[3]) / 2 });
          }
        });
      }
      result.push(frames);
    }
    return result;
  }, signal));
}

const WIDTH = 320, HEIGHT = 180, TILE = 20, COLUMNS = WIDTH / TILE;
// Sample right-angle UI edges and flat fills. Motion alone also finds animals and scenery.
function looksLikeInterface(frame) {
  let flat = 0, edges = 0;
  for (let y = 1; y < HEIGHT - 1; y++) {
    for (let x = 1; x < WIDTH - 1; x++) {
      const at = y * WIDTH + x;
      const horizontal = Math.abs(frame[at - 1] - frame[at + 1]);
      const vertical = Math.abs(frame[at - WIDTH] - frame[at + WIDTH]);
      if (horizontal < 5 && vertical < 5) flat++;
      if ((horizontal > 16 && vertical < 5) || (vertical > 16 && horizontal < 5)) edges++;
    }
  }
  const pixels = (WIDTH - 2) * (HEIGHT - 2);
  return flat >= .68 * pixels && edges >= .004 * pixels;
}
export const MOTION_FPS = 8;

/** Compare small luma frames in one decode. Read batches from disk so memory stays bounded on long takes. */
export const scanMotion = (file, from, to, signal) => withScratch(async (dir) => {
  const path = join(dir, 'motion.raw');
  await ffmpegRun(['-ss', String(from), '-i', file, '-an', '-sn', '-t', String(to - from),
    '-vf', `fps=${MOTION_FPS}:start_time=0,scale=${WIDTH}:${HEIGHT}:flags=area,format=gray`,
    '-pix_fmt', 'gray', '-f', 'rawvideo', path], { signal });
  const input = await open(path, 'r');
  const size = WIDTH * HEIGHT, batch = Buffer.alloc(size * 32);
  let previous = Buffer.alloc(size), index = 0;
  const result = [];
  let interfaceFrames = 0, inspected = 0;
  try {
    for (let position = 0; ; ) {
      signal?.throwIfAborted();
      const { bytesRead } = await input.read(batch, 0, batch.length, position);
      const complete = bytesRead - bytesRead % size;
      if (!complete) break;
      for (let off = 0; off < complete; off += size, index++) {
        const frame = batch.subarray(off, off + size);
        if (index % MOTION_FPS === 0) {
          inspected++;
          if (looksLikeInterface(frame)) interfaceFrames++;
        }
        if (index) {
          const tiles = new Uint16Array(COLUMNS * HEIGHT / TILE);
          let changed = 0;
          for (let y = 0, p = 0; y < HEIGHT; y++) {
            const row = Math.floor(y / TILE) * COLUMNS;
            for (let x = 0; x < WIDTH; x++, p++) {
              if (Math.abs(frame[p] - previous[p]) < 12) continue;
              changed++;
              tiles[row + Math.floor(x / TILE)]++;
            }
          }
          const strongest = tiles.indexOf(Math.max(...tiles));
          let weight = 0, sx = 0, sy = 0;
          for (let tile = 0; tile < tiles.length; tile++) {
            const x = tile % COLUMNS, y = Math.floor(tile / COLUMNS);
            if (Math.abs(x - strongest % COLUMNS) > 1 || Math.abs(y - Math.floor(strongest / COLUMNS)) > 1) continue;
            weight += tiles[tile];
            sx += (x + .5) * TILE / WIDTH * tiles[tile];
            sy += (y + .5) * TILE / HEIGHT * tiles[tile];
          }
          result.push({ time: from + index / MOTION_FPS, fraction: changed / size,
            focus: weight >= 4 && weight >= changed * .45 && changed < size * .16
              ? { x: sx / weight, y: sy / weight } : null });
        }
        frame.copy(previous);
      }
      position += complete;
    }
  } finally { await input.close(); }
  return { samples: result, interfaceLike: inspected > 0 && interfaceFrames / inspected >= .4 };
});
