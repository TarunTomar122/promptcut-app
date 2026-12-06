import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bundledLut, builtInRoot, libraryFavorites, libraryFile, libraryIndex, libraryVoices, refreshCommunity, resolveLibraryId, setLibraryFavorites, voiceKey } from './library.mjs';
import { LICENSES } from './community-library.mjs';
import { findInLibrary, previewOf, searchLibrary } from '../../src/library-search.mjs';
import { takeSaved } from './saved.mjs';

const index = /** @type {{ groups: Record<string, { id: string }[]>, items: any[] }} */ (libraryIndex());
const LANGS = ['en'];

test('the library of Promptcut itself is what the editor is made of: the line of words, and an animation\'s "none" for each moment', () => {
  const text = index.items.filter((item) => item.cat === 'text');
  assert.deepEqual(text.map((i) => i.id), ['text/text', 'text/motions/in-none', 'text/motions/loop-none', 'text/motions/out-none']);
  for (const item of text) for (const lang of LANGS) assert.ok(item.name?.[lang], `${item.id} has no ${lang} name`);
  /* the line of words, its page and typefaces there */
  const about = JSON.parse(readFileSync(join(builtInRoot(), 'text/text/saved.json'), 'utf8'));
  assert.ok(existsSync(join(builtInRoot(), 'text/text/files', about.clip.src)));
  assert.ok(libraryFile('text/text/files/fonts/SmileySans.woff2') && libraryFile('text/text/files/fonts/ZCOOLKuaiLe.ttf'));
  /* each "none" says its moment, as an animation of a pack does */
  assert.deepEqual(index.items.filter((i) => i.kind === 'textmotion').map((i) => i.slot), ['in', 'loop', 'out']);
  /* no pack of its own: the packs are the Community's */
  assert.deepEqual(/** @type {any} */ (index).packs, []);
});

test('bundled music, LUTs and B-roll have local files, previews and library groups', async () => {
  const music = index.items.filter((i) => i.cat === 'music');
  const looks = index.items.filter((i) => i.cat === 'filter');
  const broll = index.items.filter((i) => i.cat === 'broll');
  assert.deepEqual([music.length, looks.length, broll.length], [8, 8, 11]);
  for (const item of [...music, ...looks, ...broll]) {
    assert.ok(index.groups[item.cat].some((g) => g.id === item.group));
    assert.equal(item.by, undefined, 'bundled items are already installed');
    assert.ok(LICENSES.includes(item.license));
    assert.ok(previewOf(item));
  }
  for (const item of music) {
    assert.equal(item.kind, 'sound');
    assert.ok(item.bpm > 0 && item.energy >= 1 && item.energy <= 5 && item.durationMs > 0);
    assert.ok(libraryFile(item.id) && item.credit && item.source.url);
    assert.match(previewOf(item), /music[/\\]previews/);
  }
  for (const item of looks) {
    assert.equal(item.kind, 'look');
    assert.equal(bundledLut(item.id), libraryFile(item.lut));
    assert.ok(item.strength >= 0 && item.strength <= 100);
  }
  assert.equal(bundledLut('luts/../warm-film'), null);
  for (const item of broll) {
    assert.equal(item.kind, 'page');
    assert.ok(libraryFile(`${item.id}/files/${item.src}`));
    assert.ok(libraryFile(`${item.id}/poster.jpg`));
    assert.ok(libraryFile(`${item.id}/preview.mp4`));
  }
});

test('bundled library assets match keywords with the catalog and semantic services offline', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('network offline'); });
  const matches = (kind, word) => findInLibrary(kind, word).map((r) => r.item.id);
  assert.ok(matches('music', 'lofi').includes('music/morning-coffee.m4a'));
  assert.deepEqual(new Set(matches('music', 'drums')), new Set(['music/mta.m4a', 'music/funkorama.m4a']));
  assert.equal(matches('broll', 'chart')[0], 'broll/bar-chart');
  assert.equal(matches('broll', 'terminal')[0], 'broll/terminal');
  assert.equal((await searchLibrary('broll', 'tweet')).found[0]?.item.id, 'broll/tweet-highlight');
  assert.equal((await searchLibrary('filter', 'teal')).found[0]?.item.id, 'luts/teal-orange');
  assert.ok((await searchLibrary('music', 'lofi')).found.some((r) => r.item.id === 'music/morning-coffee.m4a'));
});

test('taking bundled music copies the full track and records each required attribution once', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'promptcut-credit-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const id = 'music/mta.m4a';
  const item = index.items.find((i) => i.id === id);
  const first = await takeSaved(root, `promptcut/${id}`);
  assert.ok('path' in first);
  assert.deepEqual(readFileSync(join(root, first.path)), readFileSync(join(builtInRoot(), id)));
  await Promise.all([
    takeSaved(root, `promptcut/${id}`), takeSaved(root, `promptcut/${id}`),
    takeSaved(root, 'promptcut/music/funkorama.m4a'), takeSaved(root, 'promptcut/music/morning-coffee.m4a'),
  ]);
  const credits = readFileSync(join(root, 'CREDITS.md'), 'utf8');
  assert.equal(credits.split(item.credit).length, 2);
  assert.ok(credits.includes(item.source.url));
  assert.ok(credits.includes('Funkorama'));
  assert.ok(!credits.includes('Morning Coffee'));
});

test('independent processes add each bundled music credit once', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'promptcut-credits-processes-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const credits = join(root, 'CREDITS.md');
  writeFileSync(credits, '# Credits\n\n- Existing credit\n');
  const cli = promisify(execFile);
  await Promise.all(['mta', 'mta', 'funkorama', 'mta', 'funkorama', 'clear-air'].map((slug) =>
    cli(process.execPath, ['--input-type=module', '-e',
      `import { takeSaved } from ${JSON.stringify(new URL('./saved.mjs', import.meta.url).href)};
       await takeSaved(process.argv[1], process.argv[2]);`, root, `promptcut/music/${slug}.m4a`],
    { timeout: 10000 })));
  const lines = readFileSync(credits, 'utf8').split('\n').filter((line) => line.startsWith('- '));
  assert.equal(lines.length, 4);
  assert.equal(new Set(lines).size, 4);
  assert.ok(lines.includes('- Existing credit'));
  assert.ok(!existsSync(join(root, '.CREDITS.md.lock')));
});

test('only files inside the library are given out', () => {
  assert.ok(libraryFile('index.json'));
  assert.equal(libraryFile('../package.json'), null);
  assert.equal(libraryFile('effects'), null);
  assert.equal(libraryFile(''), null);
  assert.equal(libraryFile(null), null);
});

/** The Community's things here, read from a Community of the test's own (fake-community.mjs). */
async function community() {
  const { serveCommunity, published, officialPacks, useFakeCommunity } = await import('../fake-community.mjs');
  const served = await serveCommunity({ pub: published(officialPacks()) });
  const restore = useFakeCommunity(served.url);
  await refreshCommunity();
  return { place: (/** @type {string} */ cid) => /** @type {string} */ (resolveLibraryId(cid)), close: async () => { restore(); await served.close(); } };
}

test('a page of the library is taken into a project as a copy under saved/promptcut/, a sound into assets/', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pc-library-project-'));
  const { place, close } = await community();
  try {
    const taken = await takeSaved(root, `promptcut/${place('effect/snow')}`);
    assert.ok('clip' in taken);
    assert.match(taken.clip.src, /^saved\/promptcut\/[\w.-]+\/snow\.html$/);
    assert.ok(existsSync(join(root, taken.clip.src)));
    const sound = /** @type {{ path: string }} */ (await takeSaved(root, `promptcut/${place('sound/whoosh')}`));
    assert.match(sound.path, /^assets\/[^/]+\.m4a$/);
    assert.equal(readFileSync(join(root, sound.path), 'utf8'), 'sound whoosh');
    await assert.rejects(() => takeSaved(root, 'promptcut/../package.json'));
  } finally { await close(); }
});

test('a project\'s copy of the line of words follows the library\'s; another thing\'s copy is kept as it is', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pc-library-text-'));
  await takeSaved(root, 'promptcut/text/text');
  const page = join(root, 'saved/promptcut/text-text/text.html');
  const now = readFileSync(page, 'utf8');
  writeFileSync(page, 'an older text page');
  await takeSaved(root, 'promptcut/text/text');
  assert.equal(readFileSync(page, 'utf8'), now, 'written again as the library has it');
  const { place, close } = await community();
  try {
    const snow = join(root, /** @type {{ clip: { src: string } }} */ (await takeSaved(root, `promptcut/${place('effect/snow')}`)).clip.src);
    writeFileSync(snow, 'changed here');
    await takeSaved(root, `promptcut/${place('effect/snow')}`);
    assert.equal(readFileSync(snow, 'utf8'), 'changed here', 'kept');
  } finally { await close(); }
});

test('the starred things are kept in the shared prefs, those of the library only, each once', () => {
  const before = process.env.PROMPTCUT_SHARED_HOME;
  process.env.PROMPTCUT_SHARED_HOME = mkdtempSync(join(tmpdir(), 'pc-library-home-'));
  try {
    assert.deepEqual(libraryFavorites(), []);
    assert.deepEqual(setLibraryFavorites(['text/text', 'nope/none', 'text/text', 7, 'text/motions/in-none']), ['text/text', 'text/motions/in-none']);
    assert.deepEqual(libraryFavorites(), ['text/text', 'text/motions/in-none']);
    assert.deepEqual(setLibraryFavorites('all'), []);
  } finally {
    if (before === undefined) delete process.env.PROMPTCUT_SHARED_HOME; else process.env.PROMPTCUT_SHARED_HOME = before;
  }
});

test('installed and discoverable skills can both be starred and unstarred in shared preferences', () => {
  const home = mkdtempSync(join(tmpdir(), 'pc-skill-stars-'));
  const was = process.env.PROMPTCUT_SHARED_HOME;
  process.env.PROMPTCUT_SHARED_HOME = home;
  try {
    const installed = 'skill:promptcut/film';
    const discover = 'skill:community/preview';
    assert.deepEqual(setLibraryFavorites([installed, discover, discover, 'skill:../preview']), [installed, discover]);
    assert.deepEqual(libraryFavorites(), [installed, discover]);
    assert.deepEqual(setLibraryFavorites([discover]), [discover]);
    assert.deepEqual(libraryFavorites(), [discover]);
    assert.deepEqual(setLibraryFavorites([]), []);
    assert.deepEqual(libraryFavorites(), []);
  } finally {
    if (was === undefined) delete process.env.PROMPTCUT_SHARED_HOME; else process.env.PROMPTCUT_SHARED_HOME = was;
    rmSync(home, { recursive: true, force: true });
  }
});

test('skill favorites survive saving and reading without a catalog or the project that owns them', () => {
  const before = process.env.PROMPTCUT_SHARED_HOME;
  const home = mkdtempSync(join(tmpdir(), 'pc-skill-favorites-'));
  process.env.PROMPTCUT_SHARED_HOME = home;
  try {
    const ids = ['skill:river/remake', 'skill:promptcut/remake', 'skill:local/my-style', 'skill:project/my-style', 'text/text'];
    const invalid = ['skill:remake', 'skill:../remake', 'skill:river/remake/extra', 'skill:River/remake', 'skill:/remake', `skill:river/${'a'.repeat(65)}`, 'nope/none', null, 7];
    assert.deepEqual(setLibraryFavorites([...ids, ids[0], ...invalid]), ids);
    assert.deepEqual(libraryFavorites(), ids);
    assert.deepEqual(JSON.parse(readFileSync(join(home, 'prefs.json'), 'utf8')).libraryFavorites, ids);
    // Older or edited preferences pass the same validation on read.
    writeFileSync(join(home, 'prefs.json'), JSON.stringify({ libraryFavorites: [...ids, ids[0], ...invalid] }));
    assert.deepEqual(libraryFavorites(), ids);
    assert.deepEqual(setLibraryFavorites(ids.slice(1)), ids.slice(1));
    assert.deepEqual(libraryFavorites(), ids.slice(1), 'removing one owner leaves the other skill of the same name');
  } finally {
    if (before === undefined) delete process.env.PROMPTCUT_SHARED_HOME; else process.env.PROMPTCUT_SHARED_HOME = before;
    rmSync(home, { recursive: true, force: true });
  }
});

test('the voices are the voice-over services\' own, each once, said as `promptcut get tts` takes them; a star can be on one', async () => {
  const { providers, voices } = /** @type {{ providers: any[], voices: any[] }} */ (libraryVoices());
  assert.deepEqual(providers.map((p) => p.id), ['elevenlabs', 'inworld', 'cartesia']);
  assert.ok(providers.every((p) => p.models.length && p.models.every((/** @type {any} */ m) => m.id && m.name)));
  const seen = new Set();
  for (const v of voices) {
    const key = voiceKey(v);
    assert.ok(!seen.has(key), `${key} twice`);
    seen.add(key);
    assert.ok(providers.some((p) => p.id === v.provider), `${key}: no such service`);
    assert.ok(v.id && v.name, `${key}: an id and a name`);
    assert.ok([null, 'm', 'f', 'n'].includes(v.gender) && [null, 'young', 'middle', 'old'].includes(v.age), `${key}: gender, age`);
    assert.ok(Array.isArray(v.tags));
    assert.equal(typeof v.featured, 'boolean', `${key}: featured or not`);
    assert.ok(v.uses === null || v.uses >= 0, `${key}: uses`);
    if (v.sample) assert.match(v.sample, new RegExp(`^voices/${v.provider}/[\\w.-]+\\.${v.provider === 'doubao' ? '(mp3|wav|m4a)' : 'm4a'}$`));
  }
  for (const p of providers) assert.ok(voices.some((v) => v.provider === p.id), `${p.id} has voices`);
  /* ElevenLabs: its own voices and its library's featured ones, picked, first */
  const eleven = voices.filter((v) => v.provider === 'elevenlabs');
  assert.ok(eleven.length > 300 && eleven.filter((v) => v.featured).length >= 50);
  assert.ok(eleven.findIndex((v) => !v.featured) > eleven.findLastIndex((v) => v.featured));
  const home = mkdtempSync(join(tmpdir(), 'pc-voices-'));
  const was = process.env.PROMPTCUT_SHARED_HOME;
  process.env.PROMPTCUT_SHARED_HOME = home;
  try {
    assert.deepEqual(setLibraryFavorites([voiceKey(voices[0]), 'voice:nobody/none']), [voiceKey(voices[0])]);
    assert.deepEqual(libraryFavorites(), [voiceKey(voices[0])]);
  } finally {
    if (was === undefined) delete process.env.PROMPTCUT_SHARED_HOME; else process.env.PROMPTCUT_SHARED_HOME = was;
  }
});
