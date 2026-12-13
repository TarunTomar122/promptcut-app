// Sound effects: heard before use (sfx-listen), found online (sfx-online), placed on the edit's moments (sfx-auto),
// each landing on its frame.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { filmHtml, readFilmFile } from '../lib/film-doc.mjs';
import { filmSound, mix, open } from '../lib/shared.mjs';
import { keepHeard, listenSfx, sfxFeatures, sfxKind, sfxProblem, syncPoint } from './sfx-listen.mjs';
import { findOnline, openverseAudioHits } from './sfx-online.mjs';
import { chooseSounds, findMoments, SPARSE, sparseMoments } from './sfx-auto.mjs';
import { denoiseFor, noiseFloor, REUSE, validateCues, voiceFilters } from './sound-dsp.mjs';

const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;
const ffmpeg = (...args) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args]);
const closeTo = (actual, expected, tolerance, what = '') => assert.ok(Math.abs(actual - expected) <= tolerance, `${what} ${actual} should be within ${tolerance} of ${expected}`);
const RATE = 32_000;

/** A seeded noise source, the same every run. */
function noise(seed = 1) {
  let x = seed;
  return () => { x = (Math.imul(x, 1103515245) + 12345) >>> 0; return (x / 2 ** 32) * 2 - 1; };
}
/** Samples from a function of time. */
const pcm = (seconds, f) => Float32Array.from({ length: Math.round(seconds * RATE) }, (_, i) => f(i / RATE));

/** The generated sounds the listening tests use, in a fresh folder. */
function sounds(t) {
  const dir = mkdtempSync(join(tmpdir(), 'promptcut-sfx-sounds-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const make = (name, ...args) => { ffmpeg(...args, '-ar', '48000', join(dir, name)); return join(dir, name); };
  const lavfi = (expr, d) => ['-f', 'lavfi', '-i', `aevalsrc=${expr}:s=48000:d=${d}`];
  return {
    dir,
    hit: make('hit.wav', ...lavfi('if(gte(t\\,0.3)\\,0.8*sin(2*PI*120*t)*exp(-(t-0.3)*6)\\,0)', 1.5)),
    pop: make('pop.wav', ...lavfi('if(between(t\\,0.1\\,0.25)\\,0.6*sin(2*PI*(900-3000*(t-0.1))*t)*pow(1-(t-0.1)/0.15\\,2)\\,0)', 0.5)),
    click: make('click.wav', ...lavfi('if(between(t\\,0.05\\,0.055)\\,0.7*(random(0)*2-1)\\,0)', 0.4)),
    whoosh: make('whoosh.wav', '-f', 'lavfi', '-i', 'anoisesrc=a=0.5:c=pink:d=1.2:r=48000:s=7', '-af',
      'bandpass=f=1500:w=1500,afade=t=in:d=0.7:curve=qsin,afade=t=out:st=0.7:d=0.5:curve=qsin,volume=12dB'),
    riser: make('riser.wav', ...lavfi('0.5*pow(t/1.5\\,3)*sin(2*PI*(200+300*t)*t)', 1.5)),
    clipped: make('clipped.wav', ...lavfi('clip(1.6*sin(2*PI*150*t)\\,-1\\,1)', 0.8)),
    hiss: make('hiss.wav', '-f', 'lavfi', '-i', 'anoisesrc=a=0.3:c=white:d=2:r=48000:s=3'),
  };
}

test('onset: a hit lands by its first transient, a whoosh by its loudest point', () => {
  const hit = sfxFeatures(pcm(1.2, (t) => (t < 0.25 ? 0 : 0.8 * Math.sin(2 * Math.PI * 150 * (t - 0.25) + 0.3) * Math.exp(-(t - 0.25) * 7))), RATE);
  closeTo(hit.lead, 0.25, 0.003, 'lead');
  closeTo(hit.onset, 0.25, 0.002, 'onset');
  assert.ok(hit.attack < 0.02, `attack ${hit.attack}`);
  assert.equal(sfxKind(hit), 'hit');
  closeTo(syncPoint(hit, 'hit'), 0.25, 0.002, 'a hit syncs on its onset');
  const n = noise(5);
  const swell = (t) => (t < 0.6 ? (t / 0.6) ** 2 : Math.max(0, 1 - (t - 0.6) / 0.4) ** 2);
  const whoosh = sfxFeatures(pcm(1.1, (t) => 0.5 * swell(t) * n()), RATE);
  assert.equal(sfxKind(whoosh), 'whoosh');
  closeTo(whoosh.peakAt, 0.6, 0.03, 'whoosh peak');
  closeTo(syncPoint(whoosh, 'whoosh'), 0.6, 0.03, 'a whoosh syncs on its peak');
  const silent = sfxFeatures(new Float32Array(RATE), RATE);
  assert.equal(sfxProblem(silent, sfxKind(silent)), 'silent');
  /* a joke sound is its own thing whatever its shape: a till that swells is never taken for a whoosh */
  assert.equal(sfxKind(whoosh, 'cha-ching-money'), 'other');
  assert.equal(sfxKind(whoosh, 'Kenney sweep whoosh transition'), 'whoosh');
});

test('listen gate: generated sounds are told apart, clipped and hissing ones turned down, and kept in the project cache', { skip: !hasFfmpeg, timeout: 60_000 }, async (t) => {
  const s = sounds(t);
  const root = mkdtempSync(join(tmpdir(), 'promptcut-sfx-cache-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const heard = {};
  for (const name of ['hit', 'pop', 'click', 'whoosh', 'riser', 'clipped', 'hiss']) heard[name] = await listenSfx(s[name], { root, name: 'untitled' });
  assert.deepEqual(Object.fromEntries(['hit', 'pop', 'click', 'whoosh', 'riser'].map((n) => [n, heard[n].kind])),
    { hit: 'hit', pop: 'pop', click: 'click', whoosh: 'whoosh', riser: 'riser' });
  for (const n of ['hit', 'pop', 'click', 'whoosh', 'riser']) assert.equal(heard[n].problem, null, `${n}: ${heard[n].problem}`);
  assert.equal(heard.clipped.problem, 'clipped');
  assert.equal(heard.hiss.problem, 'mostly hiss');
  closeTo(heard.hit.sync, 0.3, 0.002, 'hit onset');
  closeTo(heard.pop.sync, 0.1, 0.002, 'pop onset');
  closeTo(heard.click.sync, 0.05, 0.002, 'click onset');
  closeTo(heard.whoosh.sync, 0.7, 0.06, 'whoosh peak');
  closeTo(heard.riser.sync, 1.5, 0.02, 'riser end');
  /* a name says what it is, unless its sound plainly disagrees */
  assert.equal((await listenSfx(s.hit, { name: 'big whoosh' })).kind, 'hit');
  assert.equal((await listenSfx(s.pop, { name: 'bubble pop' })).kind, 'pop');
  /* a hit limited to touch -0.1 dBFS is not clipped; a bright airy whoosh that swells and dies away is not hiss */
  ffmpeg('-f', 'lavfi', '-i', 'aevalsrc=if(gte(t\\,0.1)\\,0.9886*sin(2*PI*90*t)*exp(-(t-0.1)*5)\\,0):s=48000:d=1.2', '-ar', '48000', join(s.dir, 'limited.wav'));
  const limited = await listenSfx(join(s.dir, 'limited.wav'), { root, name: 'thump' });
  assert.ok(limited.features.peakDb > -0.3, JSON.stringify(limited.features));
  assert.equal(limited.problem, null);
  const airy = { duration: 1.2, peakDb: -6, lead: 0, onset: 0.05, peakAt: 0.6, end: 1.2, attack: 0.55, tail: 0.6, crest: 8, clipped: 0, bright: -3, floor: -24 };
  assert.equal(sfxProblem(airy, 'whoosh'), null, 'bright, but it swells and dies away');
  assert.equal(sfxProblem({ ...airy, floor: -12 }, 'whoosh'), 'mostly hiss', 'bright and flat all through');
  await keepHeard(root);
  const cache = JSON.parse(readFileSync(join(root, '.promptcut', 'cache', 'sfx-listen.json'), 'utf8'));
  assert.equal(cache.version, 1);
  assert.equal(Object.keys(cache.files).length, 8);
});

const OPENVERSE = { result_count: 6, results: [
  { id: 'a', title: 'Swipe Whoosh', creator: 'someone', license: 'cc0', license_version: '1.0', license_url: 'https://creativecommons.org/publicdomain/zero/1.0/',
    url: 'https://cdn.example.org/a.mp3', foreign_landing_url: 'https://freesound.org/s/a', duration: 447 },
  { id: 'b', title: 'Hiss bed', creator: 'other', license: 'by', license_version: '4.0', license_url: 'https://creativecommons.org/licenses/by/4.0/',
    url: 'https://cdn.example.org/b.mp3', foreign_landing_url: 'https://freesound.org/s/b', duration: 2000, attribution: '"Hiss bed" by other is licensed under CC BY 4.0.' },
  { id: 'c', title: 'Not for sale', creator: 'x', license: 'by-nc', license_version: '4.0', url: 'https://cdn.example.org/c.mp3', duration: 300 },
  { id: 'd', title: 'Share alike', creator: 'x', license: 'by-sa', license_version: '4.0', url: 'https://cdn.example.org/d.mp3', duration: 300 },
  { id: 'e', title: 'A whole song', creator: 'x', license: 'cc0', url: 'https://cdn.example.org/e.mp3', duration: 180_000 },
  { id: 'f', title: 'No file', creator: 'x', license: 'cc0', duration: 300 },
] };

test('Openverse audio results: CC0 and CC BY kept with their credit; non-commercial, share-alike, long and file-less ones left out', () => {
  const hits = openverseAudioHits(OPENVERSE);
  assert.deepEqual(hits.map((h) => h.id), ['a', 'b']);
  assert.equal(hits[0].license, 'CC0 1.0');
  assert.equal(hits[0].page_url, 'https://freesound.org/s/a');
  assert.match(hits[0].attribution, /Swipe Whoosh.*someone.*CC0/);
  assert.equal(hits[1].license, 'CC BY 4.0');
  assert.equal(hits[1].attribution, '"Hiss bed" by other is licensed under CC BY 4.0.');
  assert.deepEqual(openverseAudioHits({}), []);
});

test('sound-find keeps the good sounds with their source, turns down the rest, and they place with their credit', { skip: !hasFfmpeg, timeout: 60_000 }, async (t) => {
  const s = sounds(t);
  const root = mkdtempSync(join(tmpdir(), 'promptcut-sfx-find-'));
  const own = mkdtempSync(join(tmpdir(), 'promptcut-sfx-own-'));
  const prior = process.env.PROMPTCUT_LOCAL_SOUNDS;
  process.env.PROMPTCUT_LOCAL_SOUNDS = own;
  t.after(() => {
    if (prior == null) delete process.env.PROMPTCUT_LOCAL_SOUNDS; else process.env.PROMPTCUT_LOCAL_SOUNDS = prior;
    rmSync(root, { recursive: true, force: true }); rmSync(own, { recursive: true, force: true });
  });
  tone(join(root, 'voice.wav'), 6);
  writeFileSync(join(root, 'film.html'), filmHtml({ tracks: [{ clips: [{ id: 'voice', src: 'voice.wav', time: [0, 6], at: 0 }] }] }));
  const asked = [];
  const files = { 'https://cdn.example.org/a.mp3': s.whoosh, 'https://cdn.example.org/b.mp3': s.hiss };
  const found = await findOnline(root, { term: 'whoosh', n: 2,
    json: async (url) => { asked.push(url); return OPENVERSE; },
    download: async (url) => ({ bytes: readFileSync(files[url]), ext: 'wav', type: 'audio/wav', url }) });
  const query = new URL(asked[0]);
  assert.equal(query.origin + query.pathname, 'https://api.openverse.org/v1/audio/');
  assert.equal(query.searchParams.get('license'), 'cc0,by');
  assert.equal(found.kept.length, 1);
  assert.equal(found.kept[0].kind, 'whoosh');
  assert.deepEqual(found.turned, [{ title: 'Hiss bed', why: 'mostly hiss' }]);
  const kept = readdirSync(join(root, 'assets/audio/sfx'));
  assert.equal(kept.length, 2, kept.join(', '));
  const sidecar = JSON.parse(readFileSync(join(root, 'assets/audio/sfx', kept.find((n) => n.endsWith('.source.json'))), 'utf8'));
  assert.equal(sidecar.provider, 'openverse');
  assert.equal(sidecar.license, 'CC0 1.0');
  assert.equal(sidecar.page_url, 'https://freesound.org/s/a');
  const { library, sfx } = await import('./sound-actions.mjs');
  const listed = await library(root, { kind: 'sfx', mood: 'whoosh' });
  const id = found.kept[0].id;
  assert.ok(listed.some((x) => x.id === id && x.kind === 'whoosh' && x.license === 'CC0 1.0'), JSON.stringify(listed));
  const placed = await sfx(root, { id, at: 3 });
  const clip = placed.clips[0];
  assert.equal(clip.at, 3);
  closeTo(clip.start, 3 - 0.7, 0.06, 'the whoosh swells before its cue');
  const credit = JSON.parse(readFileSync(join(root, `assets/audio/sfx/${clip.id}.wav.source.json`), 'utf8'));
  assert.equal(credit.source_url, 'https://cdn.example.org/a.mp3');
  assert.match(credit.attribution, /Swipe Whoosh/);
  /* asked for another kind: the one found before is not taken for it */
  const asHit = await findOnline(root, { term: 'whoosh', n: 1, kind: 'hit', json: async () => ({ results: [OPENVERSE.results[0]] }),
    download: async () => { throw new Error('not again'); } });
  assert.deepEqual([asHit.kept.length, asHit.turned[0]?.why], [0, 'sounds like a whoosh, not a hit']);
  /* asked again: the one found before is not downloaded again */
  let downloads = 0;
  const again = await findOnline(root, { term: 'whoosh', n: 1, json: async () => OPENVERSE,
    download: async (url) => { downloads++; return { bytes: readFileSync(files[url]), ext: 'wav', type: 'audio/wav', url }; } });
  assert.deepEqual([again.kept.length, again.kept[0].id, again.kept[0].already, downloads], [1, id, true, 0]);
  /* asked for one, with four bad results first: the whole page is gone through */
  const bad = [1, 2, 3, 4].map((i) => ({ ...OPENVERSE.results[1], id: `b${i}`, url: `https://cdn.example.org/b${i}.mp3` }));
  const other = { ...OPENVERSE.results[0], url: 'https://cdn.example.org/a2.mp3' };
  const page = await findOnline(root, { term: 'whoosh', n: 1, json: async () => ({ results: [...bad, other] }),
    download: async (url) => ({ bytes: readFileSync(url.endsWith('a2.mp3') ? s.whoosh : s.hiss), ext: 'wav', type: 'audio/wav', url }) });
  assert.deepEqual([page.kept.length, page.turned.length], [1, 4]);
  /* the same new file twice in one page: downloaded once */
  let fetched = 0;
  const twice = { ...OPENVERSE.results[0], title: null, url: 'https://cdn.example.org/a3.mp3' };
  const dup = await findOnline(root, { term: 'whoosh', n: 2, json: async () => ({ results: [twice, { ...twice, id: 'again' }] }),
    download: async (url) => { fetched++; return { bytes: readFileSync(s.whoosh), ext: 'wav', type: 'audio/wav', url }; } });
  assert.deepEqual([fetched, dup.kept.length, dup.kept[1]?.already], [1, 2, true]);
  const reread = await findOnline(root, { term: 'whoosh', n: 1, json: async () => ({ results: [twice] }),
    download: async () => { throw new Error('not again'); } });
  assert.ok(dup.kept[1].title);
  assert.equal(dup.kept[1].title, reread.kept[0].title);
});

test('Openverse live search finds a free whoosh', { skip: process.env.PROMPTCUT_LIVE_OPENVERSE !== '1' || !hasFfmpeg, timeout: 120_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'promptcut-sfx-live-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const found = await findOnline(root, { term: 'whoosh', n: 2 });
  assert.ok(found.kept.length >= 1, JSON.stringify(found));
  for (const kept of found.kept) assert.match(kept.license, /^CC(0| BY)/);
});

test('moments: graphics coming on count; cuts, cutaways, punch-ins, captions and looks over the film do not', () => {
  const W = 'left:-19px;top:-9px;width:358px;height:202px';
  const tracks = [
    { captions: { src: 'c.vtt' }, clips: [] },
    { clips: [{ id: 'grain', src: 'grain.html', at: 0, time: [0, 100] }] },
    { clips: [{ id: 'card', src: 'assets/image/card.png', at: 2.5, time: [0, 2], style: 'left:10px;top:10px;width:120px;height:68px' },
      { id: 'title', src: 'title.html', at: 12, time: [0, 2] }, { id: 'slide', src: 'slide.html', at: 14, time: [0, 2], style: 'animation: slide-in .3s ease-out both' },
      { id: 'full', src: 'assets/image/photo.png', at: 16, time: [0, 2] }, { id: 'framed', src: 'assets/image/shot.png', at: 19, time: [0, 2], style: 'width:320px;height:180px' },
      { id: 'cut', src: 'broll.mp4', at: 9.1, time: [0, 2], style: 'animation: brin .25s ease-out both' }, { id: 'off', src: 'x.png', at: 15, time: [0, 1], disabled: true }] },
    { clips: [{ id: 'a', src: 'talk.mp4', at: 0, time: [0, 4] }, { id: 'b', src: 'talk.mp4', at: 4, time: [4.5, 6.5], style: W },
      { id: 'c', src: 'talk.mp4', at: 6, time: [7, 13] }, { id: 'd', src: 'talk.mp4', at: 12, time: [14, 20], style: 'animation: d--scale 2s linear both' }] },
    { hidden: true, clips: [{ id: 'h', src: 'y.png', at: 5, time: [0, 1], style: 'width:40px' }] },
  ];
  const moments = findMoments(tracks, { stage: { w: 320, h: 180 } });
  assert.deepEqual(moments.map((m) => [m.at, m.type, m.kind]), [[2.5, 'appear', 'pop'], [12, 'card', 'pop'], [14, 'motion', 'whoosh']]);
});

test('cue sheet stays sparse: clusters become one, a gap between cues, few per 30 s, room left for effects already there', () => {
  const dense = Array.from({ length: 240 }, (_, i) => ({ at: i * 0.5, type: 'appear', kind: 'pop', weight: (i % 4) + 1, clip: `c${i}` }));
  const kept = sparseMoments(dense, { duration: 120, taken: [30] });
  assert.ok(kept.length <= 120 / SPARSE.every, `${kept.length} cues`);
  for (let i = 1; i < kept.length; i++) assert.ok(kept[i].at - kept[i - 1].at >= SPARSE.gap, `${kept[i - 1].at} → ${kept[i].at}`);
  for (const k of kept) assert.ok(kept.filter((o) => o.at >= k.at && o.at - k.at < 30).length <= SPARSE.per30);
  assert.ok(kept.every((k) => Math.abs(k.at - 30) >= SPARSE.gap && k.at >= SPARSE.opening));
  /* three moments within half a second: one cue, the strongest */
  const cluster = sparseMoments([{ at: 5, type: 'appear', kind: 'pop', weight: 2, clip: 'a' }, { at: 5.2, type: 'card', kind: 'pop', weight: 4, clip: 'b' },
    { at: 5.5, type: 'motion', kind: 'whoosh', weight: 2, clip: 'c' }], { duration: 30 });
  assert.deepEqual(cluster.map((m) => [m.at, m.type]), [[5.2, 'card']]);
  assert.deepEqual(sparseMoments([], { duration: 30 }), []);
  /* effects already there count in the 30 s window: never more than the cue check allows */
  const busy = sparseMoments([10, 20, 28].map((at) => ({ at, type: 'card', kind: 'pop', weight: 4, clip: String(at) })), { duration: 60, taken: [1, 2] });
  assert.ok(busy.length <= SPARSE.per30 - 2, JSON.stringify(busy));
});

test('sounds for the cues: one sound per kind all through, a second only where the first was just used, never a bad one or a shutter', () => {
  const library = [
    { id: 'pop1', kind: 'pop', problem: null, score: 10, named: true }, { id: 'pop2', kind: 'pop', problem: null, score: 8, local: true },
    { id: 'pop3', kind: 'pop', problem: null, score: 9 },
    { id: 'bad', kind: 'pop', problem: 'clipped', score: 20 }, { id: 'shut', kind: 'click', problem: null, score: 30, shutter: true },
    { id: 'whoosh1', kind: 'whoosh', problem: null, score: 5 }, { id: 'riser1', kind: 'riser', problem: null, score: 5 },
  ];
  const moment = (at, kind) => ({ at, kind, type: 'appear', weight: 1, clip: String(at) });
  const { cues, skipped } = chooseSounds([moment(3, 'pop'), moment(6, 'pop'), moment(9, 'pop'), moment(12, 'whoosh'), moment(15, 'whoosh'),
    moment(20, 'pop'), moment(24, 'hit'), moment(27, 'click'), moment(30, 'pop'), moment(40, 'whoosh')], library);
  /* the one whose name says it is a pop, then the person's own; never a third */
  assert.deepEqual(cues.map((c) => [c.at, c.id]), [[3, 'pop1'], [6, 'pop2'], [12, 'whoosh1'], [20, 'pop1'], [30, 'pop1'], [40, 'whoosh1']]);
  assert.deepEqual(skipped.map((s) => s.at), [9, 15, 24, 27], 'no riser stands in for a whoosh, no pop for a hit');
  /* the film's own pop already: that one all through */
  assert.deepEqual(chooseSounds([moment(20, 'pop'), moment(40, 'pop')], library, [{ id: 'pop3', at: 5 }]).cues.map((c) => c.id), ['pop3', 'pop3']);
  /* the cue check takes the same sound back to back, 8 s apart */
  assert.equal(validateCues([{ id: 'w', at: 12 }, { id: 'w', at: 12 + REUSE }]), null);
  assert.throws(() => validateCues([{ id: 'w', at: 12 }, { id: 'w', at: 17 }]), /vary back-to-back/);
});

test('denoise is as strong as the noise needs', () => {
  assert.deepEqual(denoiseFor(null), { nr: 6, nf: -45 });
  assert.deepEqual(denoiseFor(-75), { nr: 6, nf: -45 });
  const quiet = denoiseFor(-58), noisy = denoiseFor(-38), loud = denoiseFor(-25);
  assert.ok(noisy.nr > quiet.nr && quiet.nr >= 6, JSON.stringify({ quiet, noisy }));
  assert.equal(loud.nr, 12, 'never over 12 dB: more makes a voice robotic');
  assert.equal(noisy.nf, -40, 'the noise taken just under its floor');
  assert.match(voiceFilters(noisy).join(','), /afftdn=nr=12:nf=-40/);
  const n = noise(9);
  const floor = noiseFloor(pcm(3, (t) => 0.01 * n() + (t > 1 && t < 2 ? 0.3 * Math.sin(2 * Math.PI * 200 * t) : 0)), RATE);
  closeTo(floor, -45, 2, 'floor of noise at 0.01 rms-ish');
  /* digital silence (a gap an edit left) is no floor */
  closeTo(noiseFloor(pcm(3, (t) => (t < 1.5 ? 0 : 0.01 * n())), RATE), -45, 2, 'silence left out');
});

function tone(file, seconds) {
  ffmpeg('-f', 'lavfi', '-i', `aevalsrc=0.05*sin(2*PI*180*t):s=48000:d=${seconds}`, file);
}

/** Where a rendered sound is loudest near a second: the middle of its loudest 5 ms. */
function loudestNear(file, at) {
  const from = Math.max(0, at - 0.8);
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-ss', String(from), '-t', '1.6', '-i', file, '-vn', '-ac', '1', '-ar', '48000', '-f', 'f32le', '-'], { maxBuffer: 64 << 20 });
  const samples = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length - (raw.length % 4)));
  const win = 240;
  let best = -1, bestAt = 0;
  for (let i = 0; i + win <= samples.length; i += 48) {
    let sum = 0;
    for (let j = i; j < i + win; j++) sum += samples[j] * samples[j];
    if (sum > best) { best = sum; bestAt = (i + win / 2) / 48000; }
  }
  return from + bestAt;
}

test('effects placed on the edit land on their frame in the film\'s mix, and again replace only their own', { skip: !hasFfmpeg, timeout: 120_000 }, async (t) => {
  const s = sounds(t);
  const root = mkdtempSync(join(tmpdir(), 'promptcut-sfx-render-'));
  const own = join(root, 'own-sounds');
  mkdirSync(own);
  copyFileSync(s.hit, join(own, 'soft impact.wav'));
  copyFileSync(s.whoosh, join(own, 'long whoosh.wav'));
  const prior = process.env.PROMPTCUT_LOCAL_SOUNDS;
  process.env.PROMPTCUT_LOCAL_SOUNDS = own;
  t.after(() => {
    if (prior == null) delete process.env.PROMPTCUT_LOCAL_SOUNDS; else process.env.PROMPTCUT_LOCAL_SOUNDS = prior;
    rmSync(root, { recursive: true, force: true });
  });
  ffmpeg('-f', 'lavfi', '-i', 'color=c=gray:size=320x180:rate=30:duration=34', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', join(root, 'talk.mp4'));
  ffmpeg('-f', 'lavfi', '-i', 'color=c=blue:size=320x180:rate=30:duration=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', join(root, 'broll.mp4'));
  mkdirSync(join(root, 'assets/image'), { recursive: true });
  ffmpeg('-f', 'lavfi', '-i', 'color=c=red:size=160x90', '-frames:v', '1', join(root, 'assets/image/card.png'));
  const W = 'left:-19px;top:-9px;width:358px;height:202px';
  writeFileSync(join(root, 'film.html'), filmHtml({ stage: { w: 320, h: 180 }, tracks: [
    { clips: [{ id: 'card', src: 'assets/image/card.png', at: 2.5, time: [0, 2], style: 'left:10px;top:10px;width:160px;height:90px' },
      { id: 'cut', src: 'broll.mp4', at: 9.1, time: [0, 2] }, { id: 'slide', src: 'assets/image/card.png', at: 12, time: [0, 2], style: 'left:150px;top:80px;width:160px;height:90px;animation: slide-in .3s ease-out both' }] },
    { clips: [{ id: 'a', src: 'talk.mp4', at: 0, time: [0, 4] }, { id: 'b', src: 'talk.mp4', at: 4, time: [4.5, 6.5], style: W }, { id: 'c', src: 'talk.mp4', at: 6, time: [7, 33] }] },
  ] }));
  const { autoSfx, sfx } = await import('./sound-actions.mjs');
  const dry = await autoSfx(root, { dry: true });
  assert.equal(dry.moments, 2, 'the cutaway and the punch-in are cuts: no sound');
  assert.equal(readFilmFile(readFileSync(join(root, 'film.html'), 'utf8')).value.tracks.length, 2, 'dry places nothing');
  const placed = await autoSfx(root, {});
  assert.deepEqual(placed.cues.map((c) => [c.at, c.for]), [[2.5, 'appear'], [12, 'motion']]);
  const whoosh = placed.clips.find((c) => c.kind === 'whoosh');
  assert.ok(whoosh.start < whoosh.at - 0.1, 'the whoosh starts before the slide lands');
  /* one placed by hand stays when the edit's effects are placed again */
  await sfx(root, { id: 'sfx/ding', at: 25 });
  const again = await autoSfx(root, {});
  assert.equal(again.replaced, 2);
  const film = readFilmFile(readFileSync(join(root, 'film.html'), 'utf8')).value;
  const effects = film.tracks.flatMap((track) => track.clips).filter((clip) => clip.attrs?.['data-sfx-id']);
  assert.deepEqual(effects.map((c) => [Number(c.attrs['data-sfx-at']), c.attrs['data-sfx-auto'] ?? 'hand']).sort((a, b) => a[0] - b[0]),
    [[2.5, 'true'], [12, 'true'], [25, 'hand']]);
  /* the film's own mix (what an export plays): the same sounds, the same clock */
  const project = await open(root);
  const out = join(root, 'mix.wav');
  try { await mix(await filmSound(project, 0), project.film.meta.duration, out, ['-c:a', 'pcm_f32le']); } finally { await project.close(); }
  for (const at of [2.5, 12, 25]) {
    const heard = loudestNear(out, at);
    t.diagnostic(`effect at ${at}s is loudest at ${heard.toFixed(4)}s (${((heard - at) * 1000).toFixed(1)} ms off; a frame is 33.3 ms)`);
    closeTo(heard, at, 1 / 30, `the effect at ${at}s`);
  }
  const removed = await autoSfx(root, { remove: true });
  assert.equal(removed.removed, 2);
  assert.ok(existsSync(join(root, 'film.html')));
});

test('a sound used again is varied a little, the same way every time', { skip: !hasFfmpeg, timeout: 60_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'promptcut-sfx-vary-'));
  const own = mkdtempSync(join(tmpdir(), 'promptcut-sfx-own-'));
  const prior = process.env.PROMPTCUT_LOCAL_SOUNDS;
  process.env.PROMPTCUT_LOCAL_SOUNDS = own;
  t.after(() => {
    if (prior == null) delete process.env.PROMPTCUT_LOCAL_SOUNDS; else process.env.PROMPTCUT_LOCAL_SOUNDS = prior;
    rmSync(root, { recursive: true, force: true }); rmSync(own, { recursive: true, force: true });
  });
  tone(join(root, 'voice.wav'), 12);
  writeFileSync(join(root, 'film.html'), filmHtml({ tracks: [{ clips: [{ id: 'voice', src: 'voice.wav', time: [0, 12], at: 0 }] }] }));
  const { sfx } = await import('./sound-actions.mjs');
  const placed = await sfx(root, { cues: [{ id: 'sfx/ding', at: 1 }, { id: 'sfx/pop', at: 4 }, { id: 'sfx/ding', at: 8 }] });
  const film = readFilmFile(readFileSync(join(root, 'film.html'), 'utf8')).value;
  const lengths = Object.fromEntries(film.tracks.flatMap((track) => track.clips).filter((c) => c.attrs?.['data-sfx-at'])
    .map((c) => [c.attrs['data-sfx-at'], c.time[1] - c.time[0]]));
  assert.notEqual(lengths['1'], lengths['8'], 'the second ding is pitched, so its length differs');
  assert.equal(placed.clips.length, 3);
});

/* ── review fixes ─────────────────────────────────────────────────────── */

/** A project with a 14 s voice and no sounds of the person's own. */
function voiceProject(t, prefix) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const own = mkdtempSync(join(tmpdir(), 'promptcut-sfx-own-'));
  const prior = process.env.PROMPTCUT_LOCAL_SOUNDS;
  process.env.PROMPTCUT_LOCAL_SOUNDS = own;
  t.after(() => {
    if (prior == null) delete process.env.PROMPTCUT_LOCAL_SOUNDS; else process.env.PROMPTCUT_LOCAL_SOUNDS = prior;
    rmSync(root, { recursive: true, force: true }); rmSync(own, { recursive: true, force: true });
  });
  tone(join(root, 'voice.wav'), 14);
  writeFileSync(join(root, 'film.html'), filmHtml({ tracks: [{ clips: [{ id: 'voice', src: 'voice.wav', time: [0, 14], at: 0 }] }] }));
  return { root, own, effects: () => readFilmFile(readFileSync(join(root, 'film.html'), 'utf8')).value.tracks.flatMap((track) => track.clips)
    .filter((clip) => clip.attrs?.['data-sfx-at']).map((clip) => [Number(clip.attrs['data-sfx-at']), clip.attrs['data-sfx-owner'] ?? (clip.attrs['data-sfx-auto'] ? 'auto' : 'hand')]).sort((a, b) => a[0] - b[0]) };
}

/** Mark effects on the film as the edit's own (`owner`: an Auto Cut cut's), by their cue second. */
function markAuto(root, marks) {
  const file = join(root, 'film.html');
  const value = readFilmFile(readFileSync(file, 'utf8')).value;
  for (const clip of value.tracks.flatMap((track) => track.clips)) {
    const owner = marks[clip.attrs?.['data-sfx-at']];
    if (owner !== undefined) clip.attrs = { ...clip.attrs, 'data-sfx-auto': 'true', ...(owner ? { 'data-sfx-owner': owner } : {}) };
  }
  writeFileSync(file, filmHtml(value));
  return value;
}

test('taking a cut\'s effects off touches only that cut\'s own, in its stretch, never sound-auto\'s, another cut\'s or a locked track\'s', { skip: !hasFfmpeg, timeout: 60_000 }, async (t) => {
  const { root, effects } = voiceProject(t, 'promptcut-sfx-owner-');
  const { sfx, autoSfx } = await import('./sound-actions.mjs');
  await sfx(root, { cues: [{ id: 'sfx/pop', at: 2 }, { id: 'sfx/ding', at: 6 }, { id: 'sfx/soft', at: 10 }] });
  markAuto(root, { 2: '', 6: 'cut-a', 10: 'cut-b' });
  assert.deepEqual(effects(), [[2, 'auto'], [6, 'cut-a'], [10, 'cut-b']]);
  /* the cut was shortened to end before its effect: the effect is still the cut's, and goes with it */
  assert.equal((await autoSfx(root, { owner: 'cut-c', start: 0, end: 4, remove: true })).removed, 0, 'another cut\'s are not its own');
  /* on a locked track: left alone */
  const file = join(root, 'film.html');
  const locked = readFilmFile(readFileSync(file, 'utf8')).value;
  for (const track of locked.tracks) if (track.clips.some((c) => c.attrs?.['data-sfx-owner'] === 'cut-a')) track.locked = true;
  writeFileSync(file, filmHtml(locked));
  assert.equal((await autoSfx(root, { owner: 'cut-a', remove: true })).removed, 0, 'a locked track is never touched');
  for (const track of locked.tracks) delete track.locked;
  writeFileSync(file, filmHtml(locked));
  assert.equal((await autoSfx(root, { owner: 'cut-a', start: 0, end: 4, remove: true })).removed, 1, 'taken off though its cut now ends at 4 s');
  assert.deepEqual(effects(), [[2, 'auto'], [10, 'cut-b']]);
  assert.equal((await autoSfx(root, { remove: true })).removed, 1, 'sound-auto takes off only its own');
  assert.deepEqual(effects(), [[10, 'cut-b']]);
});

test('Auto Cut\'s effects are planned on its film before it is written: the film comes back with them, nothing is written', { skip: !hasFfmpeg, timeout: 60_000 }, async (t) => {
  const { root } = voiceProject(t, 'promptcut-sfx-value-');
  mkdirSync(join(root, 'assets/image'), { recursive: true });
  ffmpeg('-f', 'lavfi', '-i', 'color=c=red:size=160x90', '-frames:v', '1', join(root, 'assets/image/card.png'));
  const before = readFileSync(join(root, 'film.html'), 'utf8');
  const value = readFilmFile(before).value;
  value.tracks.unshift({ clips: [{ id: 'card', src: 'assets/image/card.png', at: 3, time: [0, 2], style: 'left:40px;top:40px;width:400px;height:225px' }] });
  const { autoSfx } = await import('./sound-actions.mjs');
  const done = await autoSfx(root, { owner: 'cut', value });
  assert.equal(readFileSync(join(root, 'film.html'), 'utf8'), before, 'nothing written');
  const placed = done.value.tracks.flatMap((track) => track.clips).filter((clip) => clip.attrs?.['data-sfx-owner'] === 'cut');
  assert.deepEqual(placed.map((clip) => Number(clip.attrs['data-sfx-at'])), [3]);
  assert.ok(existsSync(join(root, placed[0].src)), 'its sound is in the project');
  /* off again: taken off the same way */
  /* placed by the edit, so the sound balance still sets its level (a gain the renderer set is not a hand-set one) */
  const { handSetGain } = await import('../lib/sound-mix.mjs');
  assert.equal(handSetGain(placed[0]), false);
  const { balanceSound } = await import('./sound-mix.mjs');
  const balanced = await balanceSound(root, done.value, { loudness: -14 });
  const after = (balanced ?? done.value).tracks.flatMap((track) => track.clips).find((clip) => clip.id === placed[0].id);
  assert.notEqual(after.volume, placed[0].volume, 'balanced with the rest');
  const off = await autoSfx(root, { owner: 'cut', value: done.value, remove: true });
  assert.equal(off.value.tracks.flatMap((track) => track.clips).filter((clip) => clip.attrs?.['data-sfx-owner']).length, 0);
});

test('a page over most of the film by its length on it (no trim) is a look, not a graphic coming on', () => {
  const tracks = [{ clips: [{ id: 'talk', src: 'talk.mp4', at: 0 }] }, { clips: [{ id: 'grain', src: 'grain.html', at: 0.5 }, { id: 'card', src: 'card.html', at: 5 }] }];
  const moments = findMoments(tracks, { lengths: new Map([['talk', 90], ['grain', 89.5], ['card', 3]]) });
  assert.deepEqual(moments.map((m) => [m.at, m.type]), [[5, 'card']]);
});

test('a CC BY effect needs its credit wherever it is exported; a CC0 one does not', { skip: !hasFfmpeg, timeout: 60_000 }, async (t) => {
  const s = sounds(t);
  const { root, effects } = voiceProject(t, 'promptcut-sfx-credit-');
  mkdirSync(join(root, 'assets/audio/sfx'), { recursive: true });
  copyFileSync(s.whoosh, join(root, 'assets/audio/sfx/airy-whoosh.wav'));
  writeFileSync(join(root, 'assets/audio/sfx/airy-whoosh.wav.source.json'), JSON.stringify({ provider: 'openverse', kind: 'sfx', query: 'whoosh',
    source_url: 'https://cdn.example.org/w.mp3', page_url: 'https://freesound.org/s/w', title: 'Airy whoosh', author: 'someone',
    license: 'CC BY 4.0', license_url: 'https://creativecommons.org/licenses/by/4.0/', attribution: '"Airy whoosh" by someone, CC BY 4.0' }));
  const { sfx } = await import('./sound-actions.mjs');
  const { audioExportCredits } = await import('../lib/audio-delivery.mjs');
  const { clipSounds, clipSpan } = await import('../lib/film-doc.mjs');
  await sfx(root, { cues: [{ id: 'found/airy-whoosh.wav', at: 4 }, { id: 'sfx/pop', at: 9 }] });
  assert.equal(effects().length, 2);
  const clips = readFilmFile(readFileSync(join(root, 'film.html'), 'utf8')).value.tracks.flatMap((track) => track.clips).filter((c) => c.attrs?.['data-sfx-at']);
  const by = clips.find((c) => c.attrs['data-sfx-id'] === 'found/airy-whoosh.wav'), cc0 = clips.find((c) => c.attrs['data-sfx-id'] === 'sfx/pop');
  assert.equal(by.attrs['data-credit-required'], 'true');
  assert.equal(cc0.attrs['data-credit-required'], undefined);
  const mixClips = clips.map((clip) => ({ ...clipSounds(clip, clipSpan(clip), clip.at ?? 0, 1)[0], file: join(root, clip.src.split('#')[0]) }));
  assert.ok(mixClips.find((c) => c.clip === by.id).creditRequired);
  assert.match(await audioExportCredits(root, mixClips, 14), /Airy whoosh/);
  rmSync(join(root, by.src.split('#')[0] + '.source.json'));
  await assert.rejects(audioExportCredits(root, mixClips, 14), /Credits are missing/);
});

test('Openverse: a result whose licence page says share-alike, non-commercial or something else is left out', () => {
  const base = { id: 'x', title: 'x', creator: 'y', url: 'https://cdn.example.org/x.mp3', duration: 400 };
  const hits = openverseAudioHits({ results: [
    { ...base, id: 'sa', license: 'by', license_version: '4.0', license_url: 'https://creativecommons.org/licenses/by-sa/4.0/' },
    { ...base, id: 'nc', license: 'by', license_version: '4.0', license_url: 'https://creativecommons.org/licenses/by-nc/4.0/' },
    { ...base, id: 'odd', license: 'cc0', license_url: 'https://example.org/my-terms' },
    { ...base, id: 'by', license: 'by', license_version: '3.0', license_url: 'https://creativecommons.org/licenses/by/3.0/' },
    { ...base, id: 'zero', license: 'cc0', license_version: '1.0' },
  ] });
  assert.deepEqual(hits.map((h) => h.id), ['by', 'zero']);
});

test('a found sound is measured: one Openverse says is short but is long is turned down', { skip: !hasFfmpeg, timeout: 60_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'promptcut-sfx-long-'));
  const dir = mkdtempSync(join(tmpdir(), 'promptcut-sfx-long-src-'));
  t.after(() => { rmSync(root, { recursive: true, force: true }); rmSync(dir, { recursive: true, force: true }); });
  const long = join(dir, 'long.wav');
  ffmpeg('-f', 'lavfi', '-i', 'aevalsrc=if(lt(mod(t\\,2)\\,0.1)\\,0.5*sin(2*PI*300*t)\\,0):s=48000:d=12', long);
  const found = await findOnline(root, { term: 'hit', json: async () => ({ results: [{ id: 'l', title: 'Short hit', creator: 'x', license: 'cc0',
    url: 'https://cdn.example.org/l.wav' }] }), download: async (url) => ({ bytes: readFileSync(long), ext: 'wav', type: 'audio/wav', url }) });
  assert.deepEqual(found.turned, [{ title: 'Short hit', why: 'too long for an effect' }]);
  assert.equal(existsSync(join(root, 'assets')), false);
});

test('a riser that peaks four seconds in is kept through its peak, so it ends on the cut', { skip: !hasFfmpeg, timeout: 60_000 }, async (t) => {
  const { root, own } = voiceProject(t, 'promptcut-sfx-riser-');
  ffmpeg('-f', 'lavfi', '-i', 'aevalsrc=0.5*pow(t/4.2\\,3)*sin(2*PI*(200+200*t)*t):s=48000:d=4.2', '-ar', '48000', join(own, 'long riser.wav'));
  const { sfx } = await import('./sound-actions.mjs');
  const [clip] = (await sfx(root, { id: 'local/long riser.wav', at: 8 })).clips;
  assert.equal(clip.kind, 'riser');
  /* its first, inaudible second (40 dB under its peak) is trimmed; the rest of its rise comes before the cut */
  assert.ok(clip.start >= 8 - 4.2 - 0.05 && clip.start <= 8 - 3, `starts ${clip.start}`);
  const placed = readFilmFile(readFileSync(join(root, 'film.html'), 'utf8')).value.tracks.flatMap((track) => track.clips).find((c) => c.id === clip.id);
  assert.ok(placed.at + placed.time[1] >= 8 - 0.02, `it plays through its peak, to the cut: ends ${placed.at + placed.time[1]} s`);
});

test('sound tools that add a bed or effects say they run only when the person asks', () => {
  const actions = JSON.parse(readFileSync(new URL('../plugin.json', import.meta.url), 'utf8')).extensions['dev.promptcut'].actions;
  for (const name of ['sound-room', 'sound-auto']) assert.match(actions[name].description, /^Only when the person asks/);
  assert.doesNotMatch(actions['sound-room'].description, /or when/);
  const skill = readFileSync(new URL('../skills/film/SKILL.md', import.meta.url), 'utf8');
  assert.match(skill, /`film_sound-room` \| `promptcut sound-room` \(only when the person asks for it\)/);
  assert.match(skill, /Never add it unasked/);
});

test('a sound kept under share-alike (by an earlier version) is not offered again', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'promptcut-sfx-sa-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, 'assets/audio/sfx');
  mkdirSync(dir, { recursive: true });
  const keep = (name, license, license_url) => {
    writeFileSync(join(dir, name), 'RIFF');
    writeFileSync(join(dir, name + '.source.json'), JSON.stringify({ provider: 'openverse', kind: 'sfx', query: 'whoosh', title: name,
      source_url: `https://cdn.example.org/${name}`, license, license_url, attribution: `${name} by someone` }));
  };
  keep('sa.mp3', 'CC BY-SA 4.0', 'https://creativecommons.org/licenses/by-sa/4.0/');
  keep('by-sa-page.mp3', 'CC BY 4.0', 'https://creativecommons.org/licenses/by-sa/4.0/');
  keep('by.mp3', 'CC BY 4.0', 'https://creativecommons.org/licenses/by/4.0/');
  keep('zero.mp3', 'CC0 1.0', 'https://creativecommons.org/publicdomain/zero/1.0/');
  const { foundSounds } = await import('./sfx-online.mjs');
  assert.deepEqual((await foundSounds(root)).map((s) => s.id), ['found/by.mp3', 'found/zero.mp3']);
});

test('two saves of a project cache at once both land, and a failed save is tried again', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'promptcut-cache-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { projectCache } = await import('./project-cache.mjs');
  const cache = projectCache('test.json', () => ({ items: {} }));
  const store = await cache.open(root);
  store.items.a = 1; store.dirty = true;
  const first = cache.save(root);
  store.items.b = 2; store.dirty = true;
  await Promise.all([first, cache.save(root)]);
  assert.deepEqual(JSON.parse(readFileSync(join(root, '.promptcut/cache/test.json'), 'utf8')).items, { a: 1, b: 2 });
  assert.deepEqual(readdirSync(join(root, '.promptcut/cache')), ['test.json'], 'no temporary file left');
  /* a save that fails leaves it to be saved again */
  const blocked = mkdtempSync(join(tmpdir(), 'promptcut-cache-blocked-'));
  t.after(() => rmSync(blocked, { recursive: true, force: true }));
  writeFileSync(join(blocked, '.promptcut'), 'a file where the folder goes');
  const other = await cache.open(blocked);
  other.dirty = true;
  await assert.rejects(cache.save(blocked));
  assert.equal(other.dirty, true);
});
