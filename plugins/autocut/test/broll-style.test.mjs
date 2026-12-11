import assert from 'node:assert/strict';
import { test } from 'node:test';
import { library } from 'promptcut/plugin-server';
import { BROLL_STYLES, DEFAULT_BROLL_STYLE, brollStyleOf, styledClip, withBrollStyle, withBrollStyleMeta } from '../broll-style.mjs';

const film = await library('film');
const text = '<!doctype html><meta name="viewport" content="width=1920,height=1080"><section><video id="a" src="assets/a.mp4#t=0,4"></video></section>';

test('the style is kept in the film (an undo takes it back with the shots): Notebook until one is picked', () => {
  assert.equal(brollStyleOf(text), DEFAULT_BROLL_STYLE);
  const picked = withBrollStyleMeta(film, text, 'terminal');
  assert.equal(brollStyleOf(picked), 'terminal');
  assert.equal(brollStyleOf(withBrollStyleMeta(film, picked, 'swiss')), 'swiss');
  assert.equal(withBrollStyleMeta(film, withBrollStyleMeta(film, picked, 'swiss'), 'notebook').match(/promptcut-broll-style/g).length, 1);
  assert.ok(film.readFilmFile(picked).doc, 'the film still reads');
  assert.deepEqual(BROLL_STYLES.map((s) => s.id), ['notebook', 'swiss', 'desktop', 'terminal', 'explainer']);
  assert.equal(DEFAULT_BROLL_STYLE, 'notebook');
  /* a project that picked the old Punchy look gets the default */
  assert.equal(brollStyleOf(withBrollStyleMeta(film, text, 'punchy')), 'notebook');
});

test('a shot carries its style on its page root; switching replaces it, Notebook (the kit\'s own) takes it away, other overrides stay', () => {
  const base = [{ at: '#label', text: 'Look here' }, { at: ':root', style: { '--x': '10%' } }];
  const swiss = withBrollStyle(base, 'swiss');
  assert.deepEqual(swiss.at(-1), { at: ':root', style: { '--broll-style': 'swiss' } });
  const terminal = withBrollStyle(swiss, 'terminal');
  assert.equal(terminal.filter((o) => o.style?.['--broll-style']).length, 1);
  assert.equal(terminal.at(-1).style['--broll-style'], 'terminal');
  assert.deepEqual(withBrollStyle(terminal, 'notebook'), base);
});

test('only the templates built on the kit are restyled; the library\'s others keep their own look', () => {
  assert.equal(styledClip({ src: 'saved/promptcut/broll-screenshot-zoom/screenshot-zoom-shot.html#t=0,5' }), true);
  assert.equal(styledClip({ src: 'saved/promptcut/broll-bar-chart/bar-chart.html' }), false);
});

test('a style of the person\'s own is checked as it comes and kept as it was made (its colours read back the same)', async (t) => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { customSpec, customCss, readCustomStyle, writeCustomStyle } = await import('../broll-style.mjs');
  const root = await mkdtemp(join(tmpdir(), 'promptcut-custom-style-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const spec = customSpec({ name: 'Clean Blue', page: { background: '#ffffff', ink: '#0b1b4d' }, font: 'sans', accent: '#1d3fd8',
    sticker: { fill: '#1d3fd8', ink: '#ffffff', case: 'upper', tilt: 30 }, arrow: '#1d3fd8' });
  assert.equal(spec.sticker.tilt, 8, 'held to its range');
  assert.equal(customSpec({ page: { background: 'red;} body{display:none' } }).background, '#111111', 'nothing that could close the rule');
  await writeCustomStyle(root, spec);
  assert.deepEqual(await readCustomStyle(root), spec);
  assert.match(customCss(spec), /background: #ffffff/);
});

test('a project\'s B-roll stylesheets from an older Promptcut are brought up to date (its own style kept in them); one the person changed is left', async (t) => {
  const { mkdtemp, mkdir, readFile, rm, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const { customSpec, refreshKits, writeCustomStyle } = await import('../broll-style.mjs');
  const repo = fileURLToPath(new URL('../../../', import.meta.url));
  /* the kit as Promptcut shipped it from 4 December 2026 */
  const shipped = await readFile(new URL('./fixtures/broll-kit-2026-12-04.css', import.meta.url), 'utf8');
  const now = await readFile(join(repo, 'packages/promptcut/library/broll/kit/kit.css'), 'utf8');
  const root = await mkdtemp(join(tmpdir(), 'promptcut-kits-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const kit = (name) => join(root, 'saved', 'promptcut', `broll-${name}`, 'kit.css');
  for (const name of ['stat', 'list', 'versus']) await mkdir(join(root, 'saved', 'promptcut', `broll-${name}`), { recursive: true });
  await writeFile(kit('stat'), shipped);
  await writeFile(kit('list'), shipped.replace('#22c55e', '#123456'));
  await writeCustomStyle(root, customSpec({ name: 'Clean Blue', page: { background: '#ffffff', ink: '#0b1b4d' } }));
  await writeFile(kit('versus'), `${shipped.trimEnd()}\n\n/* custom style: made from the person's example (broll-style.mjs) */\n@container style(--broll-style: custom) {}\n/* end of the custom style */\n`);
  /* the script too: as shipped before, brought up to date; one the person changed, left */
  const oldFrames = await readFile(new URL('./fixtures/broll-kit-2026-12-04.js', import.meta.url), 'utf8');
  const frames = (name) => join(root, 'saved', 'promptcut', `broll-${name}`, 'frames.js');
  await writeFile(frames('stat'), oldFrames);
  await writeFile(frames('versus'), `${oldFrames}\n// mine\n`);
  const { kept } = await refreshKits(root);
  assert.equal(await readFile(frames('stat'), 'utf8'), await readFile(join(repo, 'packages/promptcut/library/broll/kit/kit.js'), 'utf8'));
  assert.match(await readFile(frames('versus'), 'utf8'), /\/\/ mine/);
  assert.deepEqual(kept, ['broll-list']);
  assert.match(await readFile(kit('stat'), 'utf8'), /--broll-style: explainer/);
  assert.match(await readFile(kit('list'), 'utf8'), /#123456/);
  const versus = await readFile(kit('versus'), 'utf8');
  assert.ok(versus.startsWith(now.trimEnd()), 'today\'s kit');
  assert.match(versus, /background: #ffffff/, 'its own style written back in');
});
