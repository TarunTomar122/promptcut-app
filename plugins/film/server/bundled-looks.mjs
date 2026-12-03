// @ts-check
import { access, mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { chainOf, isImportedLut, partsOf, prepareBundledLut, roleOf, SDR_INPUT, withChain } from 'promptcut/color';
import { colorTagsOf } from 'promptcut/kernel/encoders';
import { bundledLook } from 'promptcut/kernel/server/library';
import { inside, writeAtomic } from 'promptcut/plugin-server';
import { changeProjectFilm, fileOf, FILM_FILE, kindOf, readProjectFilm, srcHref } from '../lib/film-core.mjs';

/** @typedef {{ id: string, strength?: number, clipIds?: readonly string[], allVideo?: boolean }} LookRequest */

const SDR_TRANSFER = new Set(['bt709', 'iec61966-2-1', 'smpte170m', 'bt470bg']);
const UNSPECIFIED = new Set([undefined, 'unknown', 'unspecified']);

/**
 * Find the display side of an existing grade. A working-space transform needs both ends of the chain.
 * Unlabelled 8-bit footage is treated as SDR, as it is in ungraded playback.
 * @param {string} root @param {{ id: string, src: string, style?: unknown }} clip
 * @param {Map<string, ReturnType<typeof colorTagsOf>>} probes
 */
async function displayChain(root, clip, probes) {
  const chain = chainOf(typeof clip.style === 'string' ? clip.style : undefined);
  const { input, output, layers, after } = partsOf(chain);
  const convert = () => new Error(`Clip "${clip.id}" needs a complete input-to-Rec.709 color chain before applying a bundled look.`);
  if (input || output) {
    const valid = input && output && /(?:^|\/)out-rec709\.ctf$/i.test(output)
      && layers.every((url) => roleOf(url) === 'layer') && after.every((url) => roleOf(url) === 'screen');
    if (!valid) throw convert();
    await Promise.all([input, ...layers, output, ...after.filter((url) => !isImportedLut(url))]
      .map((url) => access(fileOf(root, FILM_FILE, url)))).catch(() => { throw convert(); });
    // A named camera input supplies the source space. A plain SDR input still requires SDR footage.
    if (input.split('/').at(-1)?.toLowerCase() !== SDR_INPUT.split('/').at(-1)) return chain;
  } else if (layers.length) {
    throw convert();
  }
  const file = fileOf(root, FILM_FILE, srcHref(clip.src));
  const probe = probes.get(file) ?? colorTagsOf(file);
  probes.set(file, probe);
  const tags = await probe;
  if (!tags.pix_fmt) throw new Error(`Cannot read the color metadata for clip "${clip.id}". Check that its video file and ffprobe are available.`);
  const transfer = tags.color_transfer ?? 'unknown';
  const untagged = UNSPECIFIED.has(transfer);
  const highDepth = /(?:p0(?:10|12|16)|p(?:9|10|12|14|16)(?:le|be)|f32|(?:rgb|bgr|gray)(?:48|64|10|12|16))/i.test(tags.pix_fmt);
  if ((!untagged && !SDR_TRANSFER.has(transfer)) || (untagged && highDepth)
      || (!UNSPECIFIED.has(tags.color_primaries) && tags.color_primaries !== 'bt709')
      || /^(?:bt2020|ictcp)/.test(tags.color_space ?? '')) throw convert();
  return chain;
}

/** One validated plan for CLI application, Studio Apply, and Studio's transient draft. @param {string} root @param {LookRequest} ask */
export async function planBundledLook(root, { id, clipIds, allVideo, strength }) {
  const look = bundledLook(id);
  if (!look) throw new Error(`No bundled look called "${id}".`);
  const old = await readProjectFilm(root);
  if (!old.value && old.text.trim()) throw new Error(old.problems.join('\n'));
  const requested = new Set(clipIds);
  const clips = (old.value?.tracks ?? []).flatMap((track) => track.clips)
    .filter((clip) => kindOf(clip) === 'video' && (allVideo || requested.has(clip.id)));
  const seen = new Set(clips.map((clip) => clip.id));
  const missing = [...requested].find((clipId) => !seen.has(clipId));
  if (missing) throw new Error(`No video clip called "${missing}".`);
  if (!clips.length) throw new Error('The film has no video clips.');
  const probes = new Map();
  /** @type {string[][]} */
  const chains = [];
  for (let i = 0; i < clips.length; i += 8) {
    chains.push(...await Promise.all(clips.slice(i, i + 8).map((clip) => displayChain(root, clip, probes))));
  }
  const amount = strength ?? look.strength;
  const lut = await prepareBundledLut(await readFile(look.path, 'utf8'), look.slug, amount);
  const styles = clips.map((clip, i) => ({
    id: clip.id,
    expect: clip.style ?? null,
    expectSrc: clip.src,
    style: withChain(clip.style, [...chains[i].filter((url) => !isImportedLut(url)), lut.path]),
  }));
  return { write: { files: [lut], styles }, strength: amount, rev: old.rev };
}

/** Apply a shipped display LUT to one video or the project's video clips. @param {string} root @param {{ id: string, clip?: string, allVideo?: boolean, strength?: number }} ask */
export async function applyBundledLook(root, { id, clip, allVideo, strength }) {
  if (Boolean(clip) === Boolean(allVideo)) throw new Error('Choose --clip <clip-id> or --all-video.');
  const plan = await planBundledLook(root, { id, clipIds: clip ? [clip] : undefined, allVideo, strength });
  const [lut] = plan.write.files;
  const file = inside(root, lut.path);
  await mkdir(dirname(file), { recursive: true });
  await writeAtomic(file, lut.text);
  const styles = new Map(plan.write.styles.map((entry) => [entry.id, entry.style]));
  await changeProjectFilm(root, (value, latest) => {
    if (latest.rev !== plan.rev) throw new Error('The film changed while preparing the look. Try again.');
    for (const clip of value.tracks.flatMap((track) => track.clips)) {
      if (styles.has(clip.id)) clip.style = styles.get(clip.id) ?? undefined;
    }
    return { value };
  });
  return { clips: [...styles.keys()], path: lut.path, strength: plan.strength };
}
