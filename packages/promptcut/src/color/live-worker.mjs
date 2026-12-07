// @ts-check
/**
 * A grade baked for the live preview (plugins/film/lib/video-lut.mjs): the files of a clip's `--pc-lut`, fetched from the film's
 * folder, evaluated as one transform (ctf.mjs, ops.mjs) and baked into a small 3D LUT, off the page's thread. Asked
 * `{ id, files: [url…], size }`, it answers `{ id, size, data, mixed }` (data: size³ RGB, red fastest; `mixed`: its one
 * file mixes the person and the background by a matte first) or `{ id, error }`.
 */
import { parseColorTransform } from './ctf.mjs';
import { bake } from './ops.mjs';

/* `texts`: files as an editor has them and has not written yet, by their url, read in their place */
self.onmessage = async ({ data: { id, files, size = 33, texts: drafts = {} } }) => {
  try {
    const texts = await Promise.all(files.map((url) => drafts[url] ?? fetch(url, { cache: 'no-store' }).then((r) => { if (!r.ok) throw new Error(`${url}: ${r.status}`); return r.text(); })));
    const ops = texts.flatMap((text, i) => parseColorTransform(text, new URL(files[i], location.href).pathname));
    const { lut } = bake(ops, { size });
    /* one LUT whose first line grades the person and the background apart (seekable.mjs MIX): its matte is asked for */
    const mixed = texts.length === 1 && texts[0].startsWith('# promptcut-mix ');
    self.postMessage({ id, size, data: lut, mixed }, [lut.buffer]);
  } catch (error) {
    self.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
};
