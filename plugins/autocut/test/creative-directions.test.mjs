import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { changeDirection, directions, examples, validateStyle } from '../directions.mjs';
import { studyDirection } from '../study-direction.mjs';
import { withDirection } from 'promptcut/kernel/broll-direction';
import { ffmpegRun } from '../reel/media.mjs';

test('a local visual brief is reusable, snapshot per project and independent of the timeline', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'direction-'));
  const prior = process.env.PROMPTCUT_SHARED_HOME;
  process.env.PROMPTCUT_SHARED_HOME = dir;
  t.after(async () => {
    if (prior === undefined) delete process.env.PROMPTCUT_SHARED_HOME;
    else process.env.PROMPTCUT_SHARED_HOME = prior;
    await rm(dir, { recursive: true, force: true });
  });
  const a = join(dir, 'A'), b = join(dir, 'B'), alias = join(dir, 'Alias');
  await mkdir(a); await mkdir(b); await symlink(a, alias);
  await writeFile(join(a, 'film.html'), 'untouched');
  assert.deepEqual(examples.map(e => e.id), ['atlas', 'folio', 'byte', 'vector', 'diary']);
  const style = { name: 'Newsprint', notes: 'Reveal the detail in ink.', palette: ['#112233'], images: ['data:image/jpeg;base64,/9j/AA=='] };
  const { id } = await changeDirection(a, { action: 'save', style });
  assert.equal((await directions(b)).styles[0].id, id);
  assert.equal((await directions(a)).current, null);
  await changeDirection(a, { action: 'select', id });
  assert.equal(await withDirection('add B-roll', b), 'add B-roll');
  assert.match(await withDirection('illustrate this part', a), /Newsprint/);
  assert.match(await withDirection('do the next one', a), /Only if the edit calls for new B-roll/);
  assert.equal(await withDirection('trim the intro', a, dir, { style: null, once: false }), 'trim the intro');
  assert.match(await withDirection('do another', a, dir, { style: null, once: true }), /choose the direction freely/);
  const queued = { style: { ...style, id }, once: true };
  const request = await withDirection('illustrate this', b, dir, queued);
  assert.match(request, /Newsprint/);
  assert.doesNotMatch(request, /base64/);
  assert.equal(await withDirection('illustrate this', a, dir, null), 'illustrate this');
  const note = await withDirection('add brolls', alias);
  assert.match(note, /Newsprint/);
  assert.doesNotMatch(note, /base64/);
  await changeDirection(b, { action: 'select', id });
  await changeDirection(a, { action: 'delete', id });
  assert.equal((await directions(a)).styles.length, 0);
  await changeDirection(b, { action: 'select', id: null });
  assert.equal((await directions(b)).current, null);
  assert.equal((await directions(a)).current.name, style.name);
  assert.equal(await readFile(join(a, 'film.html'), 'utf8'), 'untouched');
  await assert.rejects(changeDirection(b, { action: 'delete', id: '../A' }), /Unknown style/);
});

test('directions accept bounded plain data only', () => {
  const style = examples[0];
  for (const patch of [{ name: '' }, { notes: 'A'.repeat(901) }, { palette: ['url(x)'] }, { images: ['file:///etc'] }, { images: Array(5).fill('x') }]) {
    assert.throws(() => validateStyle({ ...style, ...patch }));
  }
  assert.equal(validateStyle({ ...style, script: 'bad' }).script, undefined);
});

test('reference study samples four frames in temporary storage and only asks on a separate action', async () => {
  const link = 'https://youtu.be/abcdefghijk';
  let scratch;
  const fetch = async (dir, url) => {
    assert.equal(url, link);
    scratch = dir;
    const file = join(dir, 'local.mp4');
    await ffmpegRun(['-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=10:d=3', '-c:v', 'libx264', file], {});
    return { file };
  };
  await assert.rejects(studyDirection({ link: 'https://youtu.be.example.org/a' }, { fetch }), /public YouTube/);
  const { images } = await studyDirection({ link }, { fetch, ask: () => assert.fail() });
  assert.equal(new Set(images).size, 4);
  await assert.rejects(stat(scratch), { code: 'ENOENT' });
  const notes = 'Use abstract shapes against dark ink.';
  let files;
  const result = await studyDirection({ images }, { ask: async (_, parse, opts) => {
    files = opts.images;
    assert.equal(files.length, 4);
    assert.equal((await readFile(files[1]))[0], 255);
    return { value: parse(notes) };
  } });
  assert.equal(result.notes, notes);
  await assert.rejects(stat(files[1]), { code: 'ENOENT' });
});

test('a damaged saved look does not hide other choices, and a project can recover to Auto', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'direction-recovery-'));
  const prior = process.env.PROMPTCUT_SHARED_HOME;
  process.env.PROMPTCUT_SHARED_HOME = dir;
  t.after(async () => {
    if (prior === undefined) delete process.env.PROMPTCUT_SHARED_HOME;
    else process.env.PROMPTCUT_SHARED_HOME = prior;
    await rm(dir, { recursive: true, force: true });
  });
  const a = await changeDirection(dir, { action: 'save', style: examples[0] });
  const b = await changeDirection(dir, { action: 'save', style: examples[1] });
  await changeDirection(dir, { action: 'select', id: a.id });
  const broken = join(dir, 'broll-directions', 'library', a.id + '.json');
  await writeFile(broken, '{');
  const data = await directions(dir);
  assert.deepEqual(data.styles.map(s => s.id), [b.id]);
  assert.equal(data.skipped, 1);
  assert.equal(data.current.name, a.name);
  const { directionPath } = await import('promptcut/kernel/broll-direction');
  for (const raw of ['{', '{}']) {
    await writeFile(directionPath(dir), raw);
    assert.equal((await directions(dir)).currentProblem, true);
    assert.equal(await readFile(directionPath(dir), 'utf8'), raw);
  }
  await changeDirection(dir, { action: 'select', id: null });
  const reset = await directions(dir);
  assert.equal(reset.current, null);
  assert.ok(!reset.currentProblem);
  assert.equal(await readFile(broken, 'utf8'), '{');
});
