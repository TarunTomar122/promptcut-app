import assert from 'node:assert/strict';
import { test } from 'node:test';
import { library } from 'promptcut/plugin-server';
import { BROLL_STYLES, DEFAULT_BROLL_STYLE, brollStyleOf, styledClip, withBrollStyle, withBrollStyleMeta } from '../broll-style.mjs';

const film = await library('film');
const text = '<!doctype html><meta name="viewport" content="width=1920,height=1080"><section><video id="a" src="assets/a.mp4#t=0,4"></video></section>';

test('the style is kept in the film (an undo takes it back with the shots): Punchy until one is picked', () => {
  assert.equal(brollStyleOf(text), DEFAULT_BROLL_STYLE);
  const picked = withBrollStyleMeta(film, text, 'terminal');
  assert.equal(brollStyleOf(picked), 'terminal');
  assert.equal(brollStyleOf(withBrollStyleMeta(film, picked, 'swiss')), 'swiss');
  assert.equal(withBrollStyleMeta(film, withBrollStyleMeta(film, picked, 'swiss'), 'notebook').match(/promptcut-broll-style/g).length, 1);
  assert.ok(film.readFilmFile(picked).doc, 'the film still reads');
  assert.deepEqual(BROLL_STYLES.map((s) => s.id), ['punchy', 'notebook', 'swiss', 'desktop', 'terminal']);
});

test('a shot carries its style on its page root; switching replaces it, Punchy takes it away, other overrides stay', () => {
  const base = [{ at: '#label', text: 'Look here' }, { at: ':root', style: { '--x': '10%' } }];
  const swiss = withBrollStyle(base, 'swiss');
  assert.deepEqual(swiss.at(-1), { at: ':root', style: { '--broll-style': 'swiss' } });
  const terminal = withBrollStyle(swiss, 'terminal');
  assert.equal(terminal.filter((o) => o.style?.['--broll-style']).length, 1);
  assert.equal(terminal.at(-1).style['--broll-style'], 'terminal');
  assert.deepEqual(withBrollStyle(terminal, 'punchy'), base);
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
