import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adjustWrite, copyWrite, clipAdjust, clipFilter, clipLut, draftOf, filterWrite, isFilter, lutName, lutWrite, readLut, type ColorText } from './clip-color.ts';
import { chainOf, isImportedLut } from 'promptcut/color';
import { gradeFilter } from '@promptcut/film/page';

const STANDARD = { 'looks/in-rec709.ctf': '<in/>', 'looks/out-rec709.ctf': '<out/>' };
const grade = { mix: [1.05, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0.95, 0], sat: 0.9 };

test('a project LUT preserves other color layers, stays last and can be replaced or removed', async () => {
  const cube = 'LUT_1D_SIZE 2\n0 0 0\n1 0.8 1\n';
  const imported = await readLut(new File([cube], '暖色 Look.cube'));
  assert.equal(lutName(imported.path), '暖色 Look.cube');
  assert.equal((await readLut(new File([cube], '暖色 Look.cube'))).path, imported.path);
  await assert.rejects(readLut(new File(['LUT_1D_SIZE 2\n0 0 0\n1 NaN 1'], 'Broken.cube')));
  const original = { id: 'a', style: 'opacity: 0.8; --pc-lut: url("looks/Existing LUT.cube")' };
  const other = { id: 'b', style: undefined };
  const applied = lutWrite([original, other], imported);
  assert.deepEqual(applied.files, [imported]);
  assert.deepEqual(chainOf(applied.styles[0]!.style), ['looks/Existing LUT.cube', imported.path]);
  assert.deepEqual(chainOf(applied.styles[1]!.style), [imported.path]);
  const withLut = { id: 'a', style: applied.styles[0]!.style! };
  assert.equal(clipLut(withLut), imported.path);
  const text: ColorText = () => null;
  const adjusted = adjustWrite([withLut], text, () => ({ saturation: 20 }), STANDARD);
  assert.deepEqual(chainOf(adjusted.styles[0]!.style).slice(-2), ['looks/out-rec709.ctf', imported.path]);
  const filtered = filterWrite([withLut], text, { id: 'filters/warm-film', title: 'Warm film', grade }, 0.8, STANDARD);
  assert.deepEqual(chainOf(filtered.styles[0]!.style).slice(-2), ['looks/filter-warm-film-80.ctf', imported.path]);
  const replacement = await readLut(new File([cube.replace('0.8', '0.9')], '暖色 Look.cube'));
  assert.notEqual(replacement.path, imported.path);
  const replaced = lutWrite([withLut], replacement);
  assert.deepEqual(chainOf(replaced.styles[0]!.style).filter(isImportedLut), [replacement.path]);
  assert.deepEqual(lutWrite([withLut], null).styles[0], { id: 'a', style: original.style, expect: withLut.style });
});

test('a slider on a clip of ordinary video: its own layer, the parts around it, and back to nothing', () => {
  const files = new Map<string, string>();
  const text: ColorText = (p) => files.get(p) ?? null;
  const clip = { id: 's7', style: 'opacity: 0.9' };
  const w = adjustWrite([clip], text, () => ({ exposure: 0.5 }), STANDARD);
  /* the style written only over the one it was made from; the standard files only where there are none */
  assert.deepEqual(w.styles, [{ id: 's7', style: 'opacity: 0.9; --pc-lut: url(looks/in-rec709.ctf) url(looks/shot-s7.ctf) url(looks/out-rec709.ctf)', expect: 'opacity: 0.9' }]);
  assert.deepEqual(w.files.map((f) => [f.path, f.base]), [['looks/shot-s7.ctf', null], ['looks/in-rec709.ctf', null], ['looks/out-rec709.ctf', null]]);
  for (const f of w.files) files.set(f.path, f.text);
  const graded = { id: 's7', style: w.styles[0]!.style! };
  assert.equal(clipAdjust(graded, text).exposure, 0.5);
  /* relative, as a slider dragged over several clips moves each from its own */
  const more = adjustWrite([graded], text, (now) => ({ exposure: now.exposure + 0.25 }), STANDARD);
  assert.deepEqual(more.files.map((f) => f.path), ['looks/shot-s7.ctf'], 'what is there already is not written again');
  files.set('looks/shot-s7.ctf', more.files[0]!.text);
  assert.equal(clipAdjust(graded, text).exposure, 0.75);
  /* back to 0: no grade at all, so the clip plays exactly as its file */
  const none = adjustWrite([graded], text, () => ({ exposure: 0 }), STANDARD);
  assert.deepEqual(none.styles, [{ id: 's7', style: 'opacity: 0.9', expect: graded.style }]);
  /* the draft the picture shows meanwhile: its chain, with the layer as changed */
  const d = draftOf(more, 's7');
  assert.deepEqual(d?.files, ['looks/in-rec709.ctf', 'looks/shot-s7.ctf', 'looks/out-rec709.ctf']);
  assert.deepEqual(Object.keys(d?.texts ?? {}), ['looks/shot-s7.ctf']);
});

test('a library filter: one file a filter and strength, shared, at the end; the old SVG way taken off', () => {
  /* b's files are there already */
  const files = new Map<string, string>([['looks/in-sony-slog3.ctf', '<in/>'], ['looks/shot-b.ctf', '<b/>'], ['looks/out-rec709.ctf', '<out/>']]);
  const text: ColorText = (p) => files.get(p) ?? null;
  const filter = { id: 'filters/warm-film', title: 'Warm film', grade };
  /* one clip as it was (the filter in its CSS), one with a grade of its own */
  const a = { id: 'a', style: `filter: ${gradeFilter('filters/warm-film', grade, 1)} brightness(1.1)` };
  const b = { id: 'b', style: '--pc-lut: url(looks/in-sony-slog3.ctf) url(looks/shot-b.ctf) url(looks/out-rec709.ctf)' };
  const w = filterWrite([a, b], text, filter, 0.8, STANDARD);
  assert.deepEqual(w.files.map((f) => f.path), ['looks/filter-warm-film-80.ctf']);
  assert.deepEqual(w.styles, [
    { id: 'a', style: 'filter: brightness(1.1); --pc-lut: url(looks/filter-warm-film-80.ctf)', expect: a.style },
    { id: 'b', style: '--pc-lut: url(looks/in-sony-slog3.ctf) url(looks/shot-b.ctf) url(looks/out-rec709.ctf) url(looks/filter-warm-film-80.ctf)', expect: b.style },
  ]);
  const f = clipFilter({ id: 'a', style: w.styles[0]!.style! });
  assert.equal(f?.amount, 0.8);
  assert.ok(f && isFilter(f.slug, 'filters/warm-film'));
  /* a slider on a clip with a filter alone: the filter stays last, after the output */
  files.set('looks/filter-warm-film-80.ctf', w.files[0]!.text);
  const adj = adjustWrite([{ id: 'a', style: w.styles[0]!.style! }], text, () => ({ saturation: 20 }), STANDARD);
  assert.match(adj.styles[0]!.style!, /url\(looks\/in-rec709\.ctf\) url\(looks\/shot-a\.ctf\) url\(looks\/out-rec709\.ctf\) url\(looks\/filter-warm-film-80\.ctf\)/);
  /* taken off */
  assert.deepEqual(filterWrite([{ id: 'a', style: w.styles[0]!.style! }], text, null, 1, STANDARD).styles, [{ id: 'a', style: 'filter: brightness(1.1)', expect: w.styles[0]!.style }]);
});

test('a grade copied to other clips: each of theirs written only over what it was, the source refused when it changed, each style over the one it was made from', () => {
  const files = new Map<string, string>([['looks/shot-a.ctf', '<ProcessList id="shot-a"><x/></ProcessList>'], ['looks/shot-c.ctf', '<ProcessList id="shot-c"/>']]);
  const text: ColorText = (p) => files.get(p) ?? null;
  const from = { id: 'a', style: '--pc-lut: url(looks/in-rec709.ctf) url(looks/shot-a.ctf) url(looks/out-rec709.ctf)' };
  const w = copyWrite(from, [{ id: 'b', style: undefined }, { id: 'c', style: 'opacity: 0.5' }], text, STANDARD);
  const base = Object.fromEntries(w.files.map((f) => [f.path, f.base]));
  assert.deepEqual(base, { 'looks/shot-a.ctf': files.get('looks/shot-a.ctf'), 'looks/shot-b.ctf': null, 'looks/shot-c.ctf': '<ProcessList id="shot-c"/>', 'looks/in-rec709.ctf': null, 'looks/out-rec709.ctf': null });
  assert.equal(w.files[0]!.text, null, 'the source: only checked, nothing written');
  assert.deepEqual(w.styles.map((x) => x.expect), [null, 'opacity: 0.5']);
  /* a source with no layer of its own: checked still, as none */
  files.delete('looks/shot-a.ctf');
  assert.deepEqual(copyWrite(from, [{ id: 'b', style: undefined }], text, STANDARD).files[0], { path: 'looks/shot-a.ctf', text: null, base: null });
});

test('a standard transform still being read is not taken for one not there: written only once known to be missing', () => {
  const clip = { id: 's7', style: undefined };
  const loading: ColorText = (p) => (p in STANDARD ? undefined : null);
  assert.deepEqual(adjustWrite([clip], loading, () => ({ exposure: 0.5 }), STANDARD).files.map((f) => f.path), ['looks/shot-s7.ctf']);
  const filter = { id: 'filters/warm-film', title: 'Warm film', grade };
  assert.deepEqual(filterWrite([clip], loading, filter, 0.5, STANDARD).files.map((f) => f.path), ['looks/filter-warm-film-50.ctf']);
  const absent: ColorText = () => null;
  assert.deepEqual(adjustWrite([clip], absent, () => ({ exposure: 0.5 }), STANDARD).files.map((f) => f.path), ['looks/shot-s7.ctf', 'looks/in-rec709.ctf', 'looks/out-rec709.ctf']);
});
