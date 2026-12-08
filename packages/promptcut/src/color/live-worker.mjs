// @ts-check
/**
 * A grade baked for the live preview (plugins/film/lib/video-lut.mjs): the files of a clip's `--pc-lut`, fetched from the film's
 * folder, evaluated as one transform (ctf.mjs, ops.mjs) and baked into a small 3D LUT, off the page's thread. Asked
 * `{ id, files: [url…], size, exact }`, it answers `{ id, size, data }` (data: size³ RGB, red fastest) or `{ id, error }`.
 * `texts`: files as an editor has them, read in place of the folder's; `revs`: each file's revision as the page counts
 * them (it is told of every change), so a file read at that revision is not fetched again for each step of a drag.
 * One `.cube` with no domain of its
 * own, of at most `exact` points a side, is sent as its own grid, not baked: the page looks it up as ffmpeg's lut3d does
 * (tetrahedrally, on the file's points), so what is drawn is what the copy and the export are.
 */
import { parseColorTransform } from './ctf.mjs';
import { bake } from './ops.mjs';

/* each file's operations as last read, by its url: a grade dragged is baked again and again from the same LUT files
   (a big .cube takes far longer to read than to bake), so one whose text is as it was is not read again */
/** @type {Map<string, { text: string, ops: ReturnType<typeof parseColorTransform> }>} */
const parsed = new Map();
function opsOf(url, text) {
  const was = parsed.get(url);
  if (was && was.text === text) return was.ops;
  const ops = parseColorTransform(text, new URL(url, location.href).pathname);
  parsed.set(url, { text, ops });
  if (parsed.size > 64) parsed.delete(parsed.keys().next().value);
  return ops;
}

/* each file's text as last fetched, by its url, with the revision it was fetched at (asked with `revs` only) */
/** @type {Map<string, { rev: number, text: Promise<string> }>} */
const fetched = new Map();
function textOf(url, rev) {
  const was = rev == null ? undefined : fetched.get(url);
  if (was && was.rev === rev) return was.text;
  const text = fetch(url, { cache: 'no-store' }).then((r) => { if (!r.ok) throw new Error(`${url}: ${r.status}`); return r.text(); });
  if (rev != null) {
    fetched.set(url, { rev, text });
    text.catch(() => { if (fetched.get(url)?.text === text) fetched.delete(url); });
    if (fetched.size > 64) fetched.delete(fetched.keys().next().value);
  }
  return text;
}

/* `texts`: files as an editor has them and has not written yet, by their url, read in their place */
self.onmessage = async ({ data: { id, files, size = 33, exact = 0, texts: drafts = {}, revs = null } }) => {
  try {
    const texts = await Promise.all(files.map((url) => drafts[url] ?? textOf(url, revs ? revs[url] ?? 0 : null)));
    const ops = texts.flatMap((text, i) => opsOf(files[i], text));
    const own = files.length === 1 && /\.cube$/i.test(new URL(files[0], location.href).pathname) && ops.length === 1 && ops[0].type === 'lut3d' && ops[0].size <= exact ? ops[0] : null;
    if (own) {
      /* the file's grid as it is, red fastest again (ctf.mjs keeps it blue fastest, as CLF does) */
      const n = own.size, data = new Float32Array(n ** 3 * 3);
      for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) {
        const to = 3 * (r + n * (g + n * b)), from = 3 * (b + n * (g + n * r));
        data[to] = own.values[from]; data[to + 1] = own.values[from + 1]; data[to + 2] = own.values[from + 2];
      }
      self.postMessage({ id, size: n, data }, [data.buffer]);
      return;
    }
    const { lut } = bake(ops, { size });
    self.postMessage({ id, size, data: lut }, [lut.buffer]);
  } catch (error) {
    self.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
};
