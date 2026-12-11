import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { musicProfile, nearestMusic, whyNear, PROFILE_SR } from '../like-video/music-match.mjs';

const SR = PROFILE_SR;
/** a beat (a kick and a tick) at `bpm` over a chord, `seconds` long; `voice` adds a talking-like tone over it */
function music(bpm, { seconds = 50, bright = false, voice = 0, seed = 1 } = {}) {
  const pcm = new Float32Array(seconds * SR);
  const beat = 60 / bpm;
  let r = seed;
  const rnd = () => ((r = (r * 1103515245 + 12345) % 2147483648) / 2147483648) * 2 - 1;
  for (let i = 0; i < pcm.length; i++) {
    const t = i / SR, since = t % beat;
    const kick = since < 0.12 ? Math.sin(2 * Math.PI * 60 * since) * Math.exp(-since * 30) : 0;
    const tick = since < 0.03 ? rnd() * Math.exp(-since * 120) * 0.4 : 0;
    const chord = 0.15 * (Math.sin(2 * Math.PI * (bright ? 880 : 220) * t) + Math.sin(2 * Math.PI * (bright ? 1320 : 330) * t));
    const syll = voice ? voice * Math.max(0, Math.sin(2 * Math.PI * 4 * t)) * Math.sin(2 * Math.PI * 160 * t) * (Math.floor(t / 3) % 2 ? 1 : 0) : 0;
    pcm[i] = 0.3 * (kick + tick + chord) + syll;
  }
  return pcm;
}

test('a profile: tempo and how clear the beat is, the energy from bass to air, nothing for too little sound', () => {
  const p = musicProfile(music(120));
  assert.ok(Math.abs(p.bpm - 120) < 3 || Math.abs(p.bpm - 60) < 2 || Math.abs(p.bpm - 240) < 5, `bpm ${p.bpm}`);
  assert.ok(p.beat > 0.2, `beat ${p.beat}`);
  assert.equal(p.bands.length, 5);
  assert.ok(Math.abs(p.bands.reduce((a, b) => a + b, 0) - 1) < 0.01);
  assert.equal(p.mixed, undefined);
  assert.equal(musicProfile(new Float32Array(SR)), null);
  assert.equal(musicProfile(music(120, { voice: 0.5 }), { mixed: true }).mixed, true);
});

test('the nearest tracks: the one like it first, each said why; under a voice, how busy and how clear the beat count for nothing', () => {
  const tracks = [
    { id: 'slow-warm', profile: musicProfile(music(80)) },
    { id: 'fast-warm', profile: musicProfile(music(128, { seed: 2 })) },
    { id: 'fast-bright', profile: musicProfile(music(128, { bright: true, seed: 3 })) },
    { id: 'none', profile: null },
  ];
  const near = nearestMusic(musicProfile(music(128, { bright: true, seed: 9 })), tracks);
  assert.equal(near[0].id, 'fast-bright');
  assert.equal(near.length, 3);
  assert.ok(near.every((n) => typeof n.why === 'string' && Number.isFinite(n.distance)));
  const under = musicProfile(music(80, { voice: 0.6, seed: 5 }), { mixed: true });
  assert.equal(nearestMusic(under, tracks)[0].id, 'slow-warm');
  assert.doesNotMatch(whyNear(under, tracks[0].profile), /busy|sparse|no strong beat/);
  assert.deepEqual(nearestMusic(null, tracks), []);
});

test('a fetched track: downloaded once into the shared home, checked whole against its sha256; a wrong one is not kept', async () => {
  const home = await mkdtemp(join(tmpdir(), 'music-home-'));
  const before = process.env.PROMPTCUT_SHARED_HOME;
  process.env.PROMPTCUT_SHARED_HOME = home;
  try {
    const { musicCatalogue, musicFile } = await import('../like-video/music-pick.mjs');
    const bytes = Buffer.from('not really an m4a, but bytes');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    musicCatalogue({ base: 'https://releases.example/music', tracks: [
      { id: 'good', bytes: bytes.length, sha256, profile: {} },
      { id: 'bad', bytes: bytes.length, sha256: '0'.repeat(64), profile: {} },
    ] });
    const asked = [];
    const fetch = async (url) => { asked.push(url); return new Response(bytes); };
    const seen = [];
    const file = await musicFile('good', { fetch, progress: (f) => seen.push(f) });
    assert.equal(file, join(home, 'music', 'good.m4a'));
    assert.deepEqual(await readFile(file), bytes);
    assert.equal(seen.at(-1), 1);
    assert.equal(await musicFile('good', { fetch }), file, 'kept: not fetched again');
    assert.deepEqual(asked, ['https://releases.example/music/good.m4a']);
    await assert.rejects(musicFile('bad', { fetch }), /did not download whole/);
    await assert.rejects(musicFile('nope', { fetch }), /not in the catalogue/);
    await assert.rejects(musicFile('good-2', { fetch }), /not in the catalogue/);
    const paused = async () => new Response('Paused', { status: 503 });
    musicCatalogue({ base: 'https://releases.example/music', tracks: [{ id: 'later', bytes: 3, sha256, profile: {} }] });
    await assert.rejects(musicFile('later', { fetch: paused }), /paused/);
    /* two asking for one track at once: one fetch; one giving up waiting does not stop the other's; both hear progress */
    let release;
    const slow = async (url) => { asked.push(url); await new Promise((r) => { release = r; }); return new Response(bytes); };
    musicCatalogue({ base: 'https://releases.example/music', tracks: [{ id: 'shared', bytes: bytes.length, sha256, profile: {} }] });
    const quitter = new AbortController();
    const heard = [];
    const first = musicFile('shared', { fetch: slow, signal: quitter.signal });
    const second = musicFile('shared', { fetch: slow, progress: (f) => heard.push(f) });
    await new Promise((r) => setTimeout(r, 10));
    quitter.abort(new Error('gave up'));
    await assert.rejects(first, /gave up/);
    release();
    assert.equal(await second, join(home, 'music', 'shared.m4a'));
    assert.equal(heard.at(-1), 1, 'the one who joined hears the progress');
    assert.equal(asked.filter((u) => u.endsWith('/shared.m4a')).length, 1, 'fetched once');
    musicCatalogue({ base: 'https://releases.example/music', tracks: [{ id: 'nosum', bytes: 0, profile: {} }] });
    await assert.rejects(musicFile('nosum', { fetch }), /no size or checksum/);
    const { readdir } = await import('node:fs/promises');
    assert.deepEqual((await readdir(join(home, 'music'))).sort(), ['good.m4a', 'shared.m4a'], 'no part files left');
  } finally {
    if (before === undefined) delete process.env.PROMPTCUT_SHARED_HOME; else process.env.PROMPTCUT_SHARED_HOME = before;
    await rm(home, { recursive: true, force: true });
  }
});

test('the shipped catalogue: every track has an id, a credit, a free licence and a profile; fetched ones a size and sha256', async () => {
  const { tracks, base } = JSON.parse(await readFile(new URL('../like-video/music-catalogue.json', import.meta.url), 'utf8'));
  assert.match(base, /^https:\/\/.+\/music$/);
  assert.ok(tracks.length >= 8);
  assert.equal(new Set(tracks.map((t) => t.id)).size, tracks.length);
  for (const t of tracks) {
    assert.match(t.id, /^[a-z0-9][a-z0-9-]{0,79}$/);
    assert.ok(['CC0-1.0', 'CC-BY-4.0', 'CC-BY-3.0'].includes(t.license), `${t.id} ${t.license}`);
    assert.ok(t.credit && t.title && t.profile?.bands?.length === 5, t.id);
    if (!t.local) assert.ok(t.bytes > 0 && /^[0-9a-f]{64}$/.test(t.sha256), t.id);
  }
});
