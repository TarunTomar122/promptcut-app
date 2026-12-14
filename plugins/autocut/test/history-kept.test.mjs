import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { library } from 'promptcut/plugin-server';
import { history } from '../history.mjs';

const A = 'a'.repeat(24), B = 'b'.repeat(24), C = 'c'.repeat(24);

/* what kept read before it skipped films without the attribute: every film parsed */
async function parsedEveryTime(view) {
  const film = await library('film');
  const { value } = film.readFilmFile((await view.text('film.html').catch(() => null)) ?? '');
  const held = new Map();
  for (const track of value?.tracks ?? []) for (const clip of track.clips) {
    const id = clip.attrs?.['data-promptcut-state'];
    if (!id || !/^[a-f0-9]{24}$/.test(id)) continue;
    for (const folder of ['.autocut', '.promptcut/autocut']) {
      const size = await view.size(`${folder}/${id}.json`).catch(() => null);
      if (size != null) { held.set(`${folder}/${id}.json`, size); break; }
    }
  }
  return held;
}

const film = await library('film');
const make = (clips) => film.filmHtml({ stage: { w: 320, h: 180 }, tracks: [{ clips }] });
const take = (attrs) => ({ id: 'take', src: 'take.mp4', time: [0, 2], ...(attrs ? { attrs } : {}) });
const lower = film.filmHtml({ stage: { w: 320, h: 180 }, tracks: [
  { clips: [take({ 'data-promptcut-state': A })] },
  { clips: [{ id: 's', src: 'm.mp3', sound: true, time: [0, 2], attrs: { 'data-promptcut-state': B } }] },
] });
assert.ok(lower.includes(`data-promptcut-state="${A}"`) && film.readFilmFile(lower).value, 'a real film with both');
const FILMS = {
  none: null,
  empty: '',
  plain: make([take()]),
  lower,
  upper: lower.replaceAll('data-promptcut-state', 'DATA-PROMPTCUT-STATE'),
  mixed: make([take({ 'data-promptcut-state': C })]).replace('data-promptcut-state', 'Data-Promptcut-State'),
  encoded: make([take({ 'data-promptcut-state': A })]).replace(`"${A}"`, `"&#97;${'a'.repeat(23)}"`),
  badId: make([take({ 'data-promptcut-state': 'nothex' })]),
  missing: make([take({ 'data-promptcut-state': 'd'.repeat(24) })]),
  mentionOnly: make([take({ title: 'data-promptcut-state' })]),
  broken: lower.slice(0, lower.indexOf(A) + 5),
};

test('kept finds the same state files as parsing every film did, attribute in any case, legacy store too', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'autocut-kept-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, '.autocut'), { recursive: true });
  await mkdir(join(root, '.promptcut/autocut'), { recursive: true });
  await writeFile(join(root, '.autocut', `${A}.json`), '{"a":1}');
  await writeFile(join(root, '.promptcut/autocut', `${B}.json`), '{"bb":2}');
  await writeFile(join(root, '.autocut', `${C}.json`), '{}');
  const view = film.folderView(root);
  for (const [name, text] of Object.entries(FILMS)) {
    await rm(join(root, 'film.html'), { force: true });
    if (text != null) await writeFile(join(root, 'film.html'), text);
    const now = await history.kept(root);
    assert.deepEqual([...now], [...await parsedEveryTime(view)], name);
    assert.deepEqual([...await history.keptIn(view)], [...now], `${name}: keptIn`);
  }
  await writeFile(join(root, 'film.html'), FILMS.lower);
  assert.deepEqual([...await history.kept(root)], [['.autocut/' + A + '.json', 7], ['.promptcut/autocut/' + B + '.json', 8]]);
  await writeFile(join(root, 'film.html'), FILMS.upper);
  assert.equal((await history.kept(root)).size, 2, 'an upper-case attribute is still the clip\'s state');
});

test('kept reuses the film view status already holds for exactly that text, and never evicts it', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'autocut-kept-held-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, '.autocut'));
  await writeFile(join(root, '.autocut', `${A}.json`), '{}');
  assert.equal(typeof film.heldSnapshot, 'function', 'the film library tells what it holds');
  await writeFile(join(root, 'film.html'), FILMS.lower);
  const text = await readFile(join(root, 'film.html'), 'utf8');
  await film.filmClosure(film.folderView(root)); /* what the film's own kept reads first */
  const held = film.heldSnapshot(text);
  assert.ok(held?.doc, 'the folder film is held after the film library read it');
  assert.deepEqual([...await history.kept(root)], [[`.autocut/${A}.json`, 2]]);
  assert.equal(film.heldSnapshot(text), held, 'still the same held view');
  /* a version's other text is read on its own, and the folder's view stays */
  const other = { text: async () => FILMS.mixed, size: async () => { throw new Error('none'); } };
  assert.deepEqual([...await history.keptIn(other)], []);
  assert.equal(film.heldSnapshot(text), held);
  assert.equal(film.heldSnapshot(FILMS.mixed), null);
});
