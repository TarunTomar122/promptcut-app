// @ts-check
import { readFileSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileOf } from 'promptcut/kernel/media-links';
import { declarations, filmHtml, kindOf, lutsOf, readFilmFile, srcHref } from './film-doc.mjs';
import { outDir } from 'promptcut/kernel/media-tools';

/**
 * An export gets its own markup. The last, neutral LUT routes even an ungraded
 * video through the normal grade service. Only this render recognises its
 * absolute path, and removes it before evaluating the real grade. In particular
 * a cutaway using the same file, times and LUTs still has its own cache key.
 * Video URLs, trims and sound always refer to the originals.
 * @param {string} root @param {string} timeline
 * @param {{track:number, mode:'clean'|'bright'}} finish
 */
export function cameraTimeline(root, timeline, finish) {
  const { doc } = readFilmFile(timeline);
  const track = doc?.tracks[finish.track];
  const clips = track?.clips.filter((/** @type {any} */ c) => !c.disabled && kindOf(c) === 'video');
  if (!doc || !track || track.hidden || !clips?.length) throw new Error('The main video track changed. Reopen Export and check the track.');
  const marker = join(outDir(root, 'seek'), 'camera-neutral-v1.cube');
  const neutral = 'LUT_1D_SIZE 2\n0 0 0\n1 1 1\n';
  try { writeFileSync(marker, neutral, { flag: 'wx' }); } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'EEXIST' || readFileSync(marker, 'utf8') !== neutral) throw error;
  }
  const path = relative(root, marker).split(sep).join('/');
  // The ordinary grade scanner skips paths that cannot be served. When
  // cleanup is requested, never silently render a main clip without it.
  const checked = new Set();
  for (const clip of clips) {
    for (const file of [clip.src, ...lutsOf(clip)]) {
      if (checked.has(file)) continue;
      try { fileOf(root, 'film.html', srcHref(file)); }
      catch { throw new Error('Camera cleanup could not read a video or color file. Reconnect it and try again.'); }
      checked.add(file);
    }
    const style = declarations(clip.style ?? '');
    const previous = style.findLast(([name]) => name === '--pc-lut')?.[1];
    clip.style = [...style.filter(([name]) => name !== '--pc-lut'), ['--pc-lut', [previous, 'url(' + path + ')'].filter(Boolean).join(' ')]]
      .map(([name, value]) => name + ': ' + value).join('; ');
    if (lutsOf(clip).at(-1) !== path) throw new Error('Camera cleanup could not read the color settings on the main track.');
  }
  // Only soften the built-in vignette, leaving custom pages and animated
  // opacity expressions alone. The source effect remains editable.
  if (finish.mode === 'bright') for (const row of doc.tracks) for (const c of row.clips) {
    if (row.hidden || c.disabled || kindOf(c) !== 'page' || !/(^|\/)effects-vignette\/vignette\.html$/.test(c.src)) continue;
    const style = declarations(c.style ?? '');
    const opacity = style.findLast(([name]) => name === 'opacity')?.[1] ?? '1';
    if (!/^(?:0?\.\d+|0|1(?:\.0+)?)$/.test(opacity)) continue;
    c.style = [...style.filter(([name]) => name !== 'opacity'), ['opacity', String(Math.round(Number(opacity) * 58) / 100)]]
      .map(([name, value]) => name + ': ' + value).join('; ');
  }
  return { timeline: filmHtml(doc, timeline), marker, mode: finish.mode };
}

/** @param {string[]} luts @param {{marker:string,mode:'clean'|'bright'}|undefined} finish */
export function cameraGrade(luts, finish) {
  return finish && luts.at(-1) === finish.marker ? { luts: luts.slice(0, -1), camera: finish.mode } : { luts };
}
