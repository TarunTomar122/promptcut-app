// @ts-check
/**
 * A grade baked for the live preview (plugins/film/lib/video-lut.mjs): the files of a clip's `--pc-lut`, fetched from the film's
 * folder, evaluated as one transform (ctf.mjs, ops.mjs) and baked into a small 3D LUT, off the page's thread. Asked
 * `{ id, files: [url…], size, exact }`, it answers `{ id, size, data, mixed }` (data: size³ RGB, red fastest; `mixed`: its
 * one file mixes the person and the background by a matte first) or `{ id, error }`. One `.cube` with no domain of its
 * own, of at most `exact` points a side, is sent as its own grid, not baked: the page looks it up as ffmpeg's lut3d does
 * (tetrahedrally, on the file's points), so what is drawn is what the copy and the export are.
 */
import { parseColorTransform } from './ctf.mjs';
import { bake } from './ops.mjs';

/* `texts`: files as an editor has them and has not written yet, by their url, read in their place */
self.onmessage = async ({ data: { id, files, size = 33, exact = 0, texts: drafts = {} } }) => {
  try {
    const texts = await Promise.all(files.map((url) => drafts[url] ?? fetch(url, { cache: 'no-store' }).then((r) => { if (!r.ok) throw new Error(`${url}: ${r.status}`); return r.text(); })));
    const ops = texts.flatMap((text, i) => parseColorTransform(text, new URL(files[i], location.href).pathname));
    /* one LUT whose first line grades the person and the background apart (seekable.mjs MIX): its matte is asked for */
    const mixed = texts.length === 1 && texts[0].startsWith('# promptcut-mix ');
    const own = files.length === 1 && /\.cube$/i.test(new URL(files[0], location.href).pathname) && ops.length === 1 && ops[0].type === 'lut3d' && ops[0].size <= exact ? ops[0] : null;
    if (own) {
      /* the file's grid as it is, red fastest again (ctf.mjs keeps it blue fastest, as CLF does) */
      const n = own.size, data = new Float32Array(n ** 3 * 3);
      for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) {
        const to = 3 * (r + n * (g + n * b)), from = 3 * (b + n * (g + n * r));
        data[to] = own.values[from]; data[to + 1] = own.values[from + 1]; data[to + 2] = own.values[from + 2];
      }
      self.postMessage({ id, size: n, data, mixed }, [data.buffer]);
      return;
    }
    const { lut } = bake(ops, { size });
    self.postMessage({ id, size, data: lut, mixed }, [lut.buffer]);
  } catch (error) {
    self.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
};
