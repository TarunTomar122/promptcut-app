import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import * as film from '../../film/index.mjs';
import { changeTrack, trackSettings } from '../track.mjs';

const source = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=1920, height=1080">
<style>@keyframes mirrored { from { scale: -1 1; } to { scale: -1 1; } }</style>
</head><body>
<section><video id="overlay" src="assets/detail.mp4#t=0,1"></video></section>
<section><track kind="captions" src="captions/subs.vtt" label="Captions"></section>
<section title="Main">
${Array.from({ length: 77 }, (_, i) => '<video id="shot-' + i + '" src="assets/take.mp4#t=0,1" at="' + i +
  '" style="animation: mirrored var(--clip-length) linear both; --pc-lut: url(looks/luts/bundled-clean-natural-36-12345678.cube)"></video>').join('\n')}
</section></body></html>`;
async function fixture(t, html = source) {
  const root = await mkdtemp(join(tmpdir(), 'pc-track-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'film.html'), html);
  const read = () => readFile(join(root, 'film.html'), 'utf8');
  const state = async () => trackSettings(film, await film.readProjectFilm(root));
  const steps = [];
  const apply = async (key, on, revision) => {
    const current = await state();
    return changeTrack(root, { key, revision: revision ?? current.revision, setting: { ...current.modules[key], on } },
      new AbortController().signal, step => steps.push(step));
  };
  return { read, state, apply, steps };
}
test('Auto uses the whole main layer and keeps the overlay and authored motion intact', async t => {
  const { state, apply, steps, read } = await fixture(t);
  const start = await state();
  assert.equal(start.title, 'Main');
  assert.equal(start.modules.look.strength, 36);
  assert.equal(start.modules.mirror.on, true);
  await apply('mirror', false);
  assert.equal(steps.length, 1);
  assert.equal((await read()).match(/--pc-flip-x/g).length, 77);
  assert.equal((await state()).modules.mirror.on, false);
  await assert.rejects(apply('look', false, start.revision), /timeline changed/);
  await apply('captions', false);
  assert.equal((await state()).modules.captions.on, false);
  await apply('look', false);
  assert.doesNotMatch(await read(), /--pc-lut/);
  await apply('look', true);
  assert.equal((await read()).match(/--pc-lut/g).length, 77);
  const { value } = film.readFilmFile(await read());
  assert.deepEqual(value.tracks[0], film.readFilmFile(source).value.tracks[0]);
  assert.equal(value.tracks[2].clips.length, 77);
});
test('locked main layer rejects a bulk write without creating history', async t => {
  const original = source.replace('<section title="Main">','<section title="Main" locked>');
  const { apply, steps, read } = await fixture(t, original);
  await assert.rejects(apply('mirror', false), /Unlock/);
  assert.equal(await read(), original);
  assert.equal(steps.length, 0);
});
