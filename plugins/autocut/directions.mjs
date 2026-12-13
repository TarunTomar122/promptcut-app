/**
 * An optional art direction for future B-roll. Independent of the old live kit override.
 * Every save creates an immutable entry. Selecting snapshots the brief for one project.
 */
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { HttpError, writeAtomic } from 'promptcut/plugin-server';
import { sharedHome } from 'promptcut/kernel/locations';
import { directionState, directionPath } from 'promptcut/kernel/broll-direction';

export const examples = [
  { id: 'atlas', name: 'Visual Explainer', palette: ['#f4f2ea', '#151515', '#ffda26', '#536879'],
    notes: 'Build the explanation around evidence. Start with a photo, a document, a map or a chart the viewer can read. Isolate the detail that changes the story with a yellow highlight or a precise crop. Reveal the comparison on the spoken beat. Use paper white, black type and restrained motion. Never invent a source or crop through a word.' },
  { id: 'folio', name: 'Sunday Paper', palette: ['#f6f1e6', '#30271f', '#ae4428', '#48542f'],
    notes: 'Tell it like an illustrated magazine feature. Let a tactile cutout, a real photograph or a carefully drawn specimen carry the idea. Use warm ivory, espresso ink and vermilion italics. Pair a slow move into the texture with a generous pause. Leave space around the subject.' },
  { id: 'byte', name: 'Tech Punchline', palette: ['#101218', '#fafafa', '#62e9b0', '#ff6169'],
    notes: 'Cut fast between real screens, tight code or product details, and the surprising result. Time a hard cut or a dry visual joke to the punchline, then hold long enough to read it. Use near-black, crisp white and one bright syntax accent. A relevant reaction clip can land a joke. Keep code correct, skip filler and vary the rhythm.' },
  { id: 'vector', name: 'Model Notes', palette: ['#fafbfc', '#1c2534', '#345ef6', '#007f72'],
    notes: 'Explain one technical idea at a time. Use a real interface, a readable equation or a precise diagram on a near-white field. Keep stable labels as dots regroup, a token moves or a tensor changes shape. Trace cause to effect in cobalt and teal. Use real values or clearly label an illustration. Skip sci-fi decoration and tiny code.' },
  { id: 'diary', name: 'Little Moments', palette: ['#fff2e7', '#884243', '#f0b0b5', '#74574c'],
    notes: 'Use candid details from the day, like a rainy walk or the first bite of lunch. Follow the voice and cut back to the speaker for the reaction. Keep skin tones natural and highlights warm. A handwritten aside, a tiny doodle or two overlapping prints can punctuate a memory. Let simple footage breathe. Never invent a personal event.' },
].map(style => ({ version: 1, ...style }));

const directory = () => join(sharedHome(), 'broll-directions', 'library');
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const invalid = message => { throw new HttpError(400, message); };
const clean = (s, length) => typeof s === 'string' && s.trim().length <= length ? s.trim().replace(/\s+/g, ' ') : '';

export function referenceImages(images = []) {
  if (!Array.isArray(images) || images.length > 4) invalid('Choose up to four still images.');
  for (const image of images) {
    if (typeof image !== 'string' || image.length > 450000 || !/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+=*$/.test(image)) invalid('Choose a smaller JPEG reference.');
  }
  return images;
}

export function validateStyle(input) {
  const name = clean(input?.name, 54), notes = clean(input?.notes, 900);
  if (!name || !notes) invalid('Give the style a name and describe the look.');
  const palette = input.palette ?? [];
  if (!Array.isArray(palette) || palette.length > 5 || palette.some(c => typeof c !== 'string' || !/^#[a-f0-9]{6}$/i.test(c))) invalid('Use up to five hex colours.');
  return { version: 1, name, notes, palette, images: referenceImages(input.images) };
}

async function saved(id) {
  if (!uuid.test(id)) invalid('Unknown style.');
  const raw = JSON.parse(await readFile(join(directory(), id + '.json'), 'utf8').catch(error => {
    if (error.code === 'ENOENT') throw new HttpError(404, 'This style is no longer in your library.');
    throw error;
  }));
  return { ...validateStyle(raw), id, created: Number(raw.created) || 0 };
}

export async function directions(root) {
  const entries = await readdir(directory()).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
  const files = entries.filter(key => key.endsWith('.json') && uuid.test(key.slice(0, -5)));
  const reads = await Promise.allSettled(files.map(async key => {
    const { images, ...style } = await saved(key.slice(0, -5));
    return { ...style, thumbnail: images[0] };
  }));
  const styles = reads.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
  return { examples, styles: styles.sort((a, b) => b.created - a.created), skipped: files.length - styles.length, ...await directionState(root) };
}

export async function changeDirection(root, input) {
  const id = input?.id;
  if (input?.action === 'save') {
    const style = { ...validateStyle(input.style), id: randomUUID(), created: Date.now() };
    await mkdir(directory(), { recursive: true });
    await writeAtomic(join(directory(), style.id + '.json'), JSON.stringify(style));
    return style;
  }
  if (input?.action === 'read') return saved(id);
  if (input?.action === 'delete') {
    if (!uuid.test(id)) invalid('Unknown style.');
    await rm(join(directory(), id + '.json'), { force: true });
    return { removed: true };
  }
  if (input?.action !== 'select') invalid('Choose a style or Auto.');
  const file = directionPath(root);
  if (id === null) { await rm(file, { force: true }); return { current: null }; }
  const { images, ...current } = examples.find(style => style.id === id) ?? await saved(id);
  await mkdir(dirname(file), { recursive: true });
  await writeAtomic(file, JSON.stringify(current));
  return { current };
}
