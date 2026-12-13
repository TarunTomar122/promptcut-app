import assert from 'node:assert/strict';
import { test } from 'node:test';
import { declarations } from '../../film/lib/film-doc.mjs';
import { punchFraming, punchStyle } from '../edit.mjs';
import { bedUnder, musicLevel, paceFromPauses, pausesOf, soundFacts, SR } from '../like-video/audio.mjs';
import { decideRoles, inRecordingOrder, isOwnSound, parseRoles, talkShare } from '../like-video/clips.mjs';
import { filmLength } from '../like-video/index.mjs';
import { lookStrength, modulesFor, musicChoice, musicClips, wantSpots } from '../like-video/plan.mjs';
import { downloadTrouble, lookByRules, parseStyle, recipeOf, styleByRules, talkingCuts } from '../like-video/reference.mjs';

/* a seeded random, so the noise is the same every run */
function noise(seed = 1) {
  let s = seed;
  return () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648) * 2 - 1;
}

/**
 * Talking: bursts of a voice-like buzz (a 140 Hz tone with harmonics, wobbling in level) separated by pauses of
 * `pause` seconds; under it, `bed` (a chord of steady tones with a bass, at that gain) or the faint hiss of a room.
 */
function talking({ seconds = 30, phrase = 1.2, pause = 0.3, bed = 0 } = {}) {
  const pcm = new Float32Array(seconds * SR);
  const rnd = noise(3);
  for (let i = 0, t = 0; i < pcm.length; i++, t = i / SR) {
    const inPhrase = (t % (phrase + pause)) < phrase;
    const voice = inPhrase ? 0.3 * (0.6 + 0.4 * Math.sin(2 * Math.PI * 4 * t)) * [1, 0.5, 0.3, 0.2].reduce((s, a, k) => s + a * Math.sin(2 * Math.PI * 140 * (k + 1) * t), 0) : 0;
    const music = bed ? bed * (Math.sin(2 * Math.PI * 55 * t) + 0.6 * Math.sin(2 * Math.PI * 220 * t) + 0.5 * Math.sin(2 * Math.PI * 330 * t)) : 0;
    pcm[i] = voice + music + 0.0003 * rnd();
  }
  return pcm;
}

test('the pauses of a talking head: their lengths, and the pace they mean', () => {
  const levels = Float32Array.from([-10, -10, -60, -60, -60, -60, -60, -60, -10, -60, -10, -10]);
  /* six quiet frames between speech are 0.12 s; one quiet frame is too short to be a pause; the start does not count */
  assert.deepEqual(pausesOf(levels, -30), [0.12]);
  assert.deepEqual(pausesOf(Float32Array.from([-60, -60, -60, -60, -60, -60, -60, -10]), -30), []);
  assert.equal(paceFromPauses({ median: 0.2, p75: 0.3, longShare: 0.02 }), 'tight');
  assert.equal(paceFromPauses({ median: 0.36, p75: 0.62, longShare: 0.27 }), 'natural');
  assert.equal(paceFromPauses({ median: 0.6, p75: 0.9, longShare: 0.5 }), 'loose');
  assert.equal(paceFromPauses({ median: 0, p75: 0, longShare: 0 }), 'natural');
});

test('music under the voice is heard by how far under it the pauses sit', () => {
  const dry = soundFacts(talking());
  assert.equal(dry.silent, false);
  assert.equal(dry.music.under, false);
  assert.ok(dry.pause.median >= 0.25 && dry.pause.median <= 0.35, `median ${dry.pause.median}`);
  assert.equal(dry.pace, 'tight');
  const loose = soundFacts(talking({ pause: 1 }));
  assert.equal(loose.pace, 'loose');
  const bed = soundFacts(talking({ bed: 0.02 }));
  assert.equal(bed.music.under, true);
  assert.ok(['low', 'medium', 'high'].includes(bed.music.level));
  /* the measures as decided: a room's tone 30 dB under, a bed 20 dB under, a beat deciding between */
  assert.equal(bedUnder({ depth: 31, bassDepth: 30, beat: 0 }), false);
  assert.equal(bedUnder({ depth: 29, bassDepth: 21.6, beat: 0 }), true);
  assert.equal(bedUnder({ depth: 28, bassDepth: 27, beat: 0.37 }), true);
  assert.equal(bedUnder({ depth: 28, bassDepth: 27, beat: 0.03 }), false);
  assert.deepEqual([musicLevel(31.5), musicLevel(28.9), musicLevel(20)], ['low', 'medium', 'high']);
  assert.deepEqual(soundFacts(new Float32Array(SR * 5)), { silent: true });
});

test('the style the agent answers is read strictly', () => {
  const ok = { frames: 'FFBTF', captions: { style: 'bold', position: 'bottom' }, punchIns: true, look: { preset: 'golden-room', warmth: 140 },
    titleCards: false, broll: ' screen recordings  and memes ', summary: 'tight' };
  const style = parseStyle(`Here it is: ${JSON.stringify(ok)}`, 5);
  assert.equal(style.frames, 'FFBTF');
  assert.equal(style.look.warmth, 100);
  assert.equal(style.broll, 'screen recordings and memes');
  assert.equal(parseStyle(JSON.stringify({ ...ok, frames: 'F F b t f' }), 5).frames, 'FFBTF');
  assert.equal(parseStyle(JSON.stringify(ok), 6), null, 'a frame missing');
  assert.equal(parseStyle(JSON.stringify({ ...ok, frames: 'FFXTF' }), 5), null);
  assert.equal(parseStyle(JSON.stringify({ ...ok, captions: { style: 'huge' } }), 5), null);
  assert.equal(parseStyle(JSON.stringify({ ...ok, punchIns: 'yes' }), 5), null);
  assert.equal(parseStyle(JSON.stringify({ ...ok, look: { preset: 'sepia', warmth: 3 } }), 5), null);
  assert.equal(parseStyle('no json here', 5), null);
  assert.equal(parseStyle('[1,2]', 5), null);
  assert.equal(parseStyle(JSON.stringify({ ...ok, captions: { style: 'quiet', position: 'side' } }), 5).captions.position, 'bottom');
});

test('without an agent the rules give a plain style, the look from the picture', () => {
  assert.equal(lookByRules({ light: 0.4, warmth: 0.1, colour: 0.3 }).preset, 'golden-room');
  assert.equal(lookByRules({ light: 0.6, warmth: 0.01, colour: 0.3 }).preset, 'bright-airy');
  assert.equal(lookByRules({ light: 0.2, warmth: 0.0, colour: 0.3 }).preset, 'moody-night');
  assert.equal(lookByRules({ light: 0.4, warmth: 0.0, colour: 0.03 }).preset, 'classic-chrome');
  const style = styleByRules({ look: { light: 0.4, warmth: 0.1, colour: 0.3 } });
  assert.equal(style.frames, null);
  assert.deepEqual(style.captions, { style: 'quiet', position: 'bottom' });
  assert.equal(style.punchIns, false);
});

const study = (over = {}) => ({
  seconds: 120, cuts: [5.1, 9.2, 30.5, 61], cutsPerMinute: 2, every: 10, times: [], look: { light: 0.4, warmth: 0.05, colour: 0.3 },
  sound: { silent: false, pace: 'tight', pause: { median: 0.2, p75: 0.3, perMinute: 20, longShare: 0 }, music: { under: true, depth: 29, bassDepth: 21, level: 'medium' } },
  ...over,
});

test('the recipe: B-roll share and talking cuts from the frames, music from the sound', () => {
  /* frames at 5, 15, 25…: a cut at 9.2 lies between frames 0 and 1 (both F): a cut in the talking */
  assert.equal(talkingCuts([9.2, 30.5], 'FFFBFFFFFFFF', 10), r2(1 / ((11 * 10) / 60)));
  assert.equal(talkingCuts([9.2], null, 10), null);
  const recipe = recipeOf(study(), { frames: 'FFBBTFFFFFFF', captions: { style: 'bold', position: 'bottom' }, punchIns: true,
    look: { preset: 'golden-room', warmth: 50 }, titleCards: false, broll: '', summary: '' });
  assert.equal(recipe.pace, 'tight');
  assert.equal(recipe.broll.share, 0.25);
  assert.equal(recipe.broll.cards, 0.08);
  assert.deepEqual(recipe.music, { under: true, level: 'medium', depth: 21 });
  const rules = recipeOf(study({ sound: { silent: true } }), styleByRules(study()));
  assert.equal(rules.broll.share, null);
  assert.equal(rules.pace, 'natural');
  assert.equal(rules.music.under, false);
});

const r2 = (v) => Math.round(v * 100) / 100;

test('the recipe made into Auto Cut modules, each with why', () => {
  const recipe = { pace: 'tight', pauses: { median: 0.2, p75: 0.3 }, broll: { share: 0.4 }, captions: { style: 'bold', position: 'bottom' },
    music: { under: true, level: 'low' }, punchIns: true, look: { preset: 'golden-room', warmth: 70 }, titleCards: false };
  const { modules, why } = modulesFor(recipe, { broll: 6 });
  assert.deepEqual(modules.cuts, { on: true, pace: 'tight', retakes: true });
  assert.deepEqual(modules.captions, { on: true, style: 'bold' });
  assert.deepEqual(modules.look, { on: true, preset: 'golden-room', strength: 92 });
  assert.deepEqual(modules.sound, { on: true, music: 'low' });
  assert.deepEqual(modules.arrange, { on: true });
  assert.deepEqual(modules.punch, { on: true, scale: 112 });
  assert.deepEqual(modules.mirror, { on: false });
  assert.match(why.cuts, /tight pace/);
  const plain = modulesFor({ ...recipe, captions: { style: 'none' }, look: { preset: 'none', warmth: 0 }, punchIns: false, music: { under: false } }, { broll: 0, mirror: true });
  assert.equal(plain.modules.captions.on, false);
  assert.deepEqual(plain.modules.look, { on: false });
  assert.equal(plain.modules.arrange.on, false);
  assert.equal(plain.modules.punch.on, false);
  assert.equal(plain.modules.mirror.on, true);
  assert.equal(plain.modules.sound.music, 'medium');
  const still = modulesFor({ ...recipe, broll: { share: 0.03 } }, { broll: 4 });
  assert.equal(still.modules.arrange.on, false);
  assert.match(still.why.arrange, /stays on the face/);
  assert.equal(modulesFor({ ...recipe, broll: { share: null } }, { broll: 4 }).modules.arrange.on, true, 'unknown: the person\'s clips are used');
  assert.equal(lookStrength({ preset: 'golden-room', warmth: 0 }), 60);
  assert.equal(lookStrength({ preset: 'moody-night', warmth: 90 }), 80);
});

test('spots are marked only when the video leans on B-roll and the clips are few', () => {
  const recipe = (share) => ({ broll: { share } });
  assert.equal(wantSpots(recipe(null), { broll: 0, seconds: 60 }).mark, false);
  assert.equal(wantSpots(recipe(0.1), { broll: 0, seconds: 60 }).mark, false);
  assert.equal(wantSpots(recipe(0.5), { broll: 1, seconds: 60 }).mark, true);
  assert.equal(wantSpots(recipe(0.5), { broll: 6, seconds: 60 }).mark, false);
});

test('music: the person\'s song only when the video has music under its voice, laid end to end and faded', () => {
  const files = [{ path: 'assets/song.m4a' }];
  assert.equal(musicChoice({ music: { under: true, level: 'low' } }, files).path, 'assets/song.m4a');
  assert.equal(musicChoice({ music: { under: false } }, files).path, null);
  assert.match(musicChoice({ music: { under: false } }, files).why, /left out/);
  assert.match(musicChoice({ music: { under: true } }, []).why, /add a song/);
  const clips = musicClips('assets/song.m4a', 40, 95);
  assert.deepEqual(clips.map((c) => [c.at, c.time]), [[0, [0, 40]], [40, [0, 40]], [80, [0, 15]]]);
  assert.deepEqual(clips.at(-1).overrides, [{ fade: [0, 2] }]);
  assert.ok(clips.every((c) => c.attrs['data-sound-role'] === 'music'));
  assert.ok(clips.every((c) => c.volume === undefined), 'Sound sets its level and ducks it');
  assert.equal(new Set(clips.map((c) => c.id)).size, 3);
  assert.deepEqual(musicClips('a.m4a', 0.5, 10), []);
});

test('which clip is the talking head: the sound and the eye agree', () => {
  const clips = [
    { id: 'C1', path: 'assets/talk.mp4', kind: 'video', duration: 75, created: '2026-12-01T10:00:00Z' },
    { id: 'C2', path: 'assets/street.mp4', kind: 'video', duration: 9, created: '2026-12-01T09:00:00Z' },
    { id: 'C3', path: 'assets/photo.jpg', kind: 'still', duration: 0, created: '2026-12-01T09:00:00Z' },
    { id: 'C4', path: 'assets/interview.mp4', kind: 'video', duration: 60, created: '2026-12-01T09:00:00Z' },
    { id: 'C5', path: 'assets/selfie.mp4', kind: 'video', duration: 8, created: '2026-12-01T09:00:00Z' },
    { id: 'C6', path: 'assets/mute.mp4', kind: 'video', duration: 40, created: '2026-12-01T09:00:00Z' },
  ];
  const heard = new Map([
    ['assets/talk.mp4', { sound: true, talk: 0.92, role: 'voice' }],
    ['assets/street.mp4', { sound: true, talk: 0.2, role: 'music' }],
    ['assets/interview.mp4', { sound: true, talk: 0.8, role: 'voice' }],
    ['assets/selfie.mp4', { sound: true, talk: 0.9, role: 'voice' }],
    ['assets/mute.mp4', { sound: false, talk: 0, role: null }],
  ]);
  const seen = new Map([['C1', { role: 'talk', why: 'you at a desk' }], ['C4', { role: 'broll', why: 'two people talking' }], ['C5', { role: 'talk', why: 'selfie' }]]);
  const roles = Object.fromEntries(decideRoles(clips, heard, seen).map((r) => [r.id, r]));
  assert.equal(roles.C1.role, 'talk');
  assert.match(roles.C1.why, /92 %/);
  assert.equal(roles.C2.role, 'broll');
  assert.equal(roles.C3.role, 'broll');
  assert.equal(roles.C4.role, 'broll');
  assert.match(roles.C4.why, /not someone talking to the camera/);
  assert.equal(roles.C5.role, 'broll');
  assert.match(roles.C5.why, /only 8 s/);
  assert.equal(roles.C6.role, 'broll');
  assert.match(roles.C6.why, /no sound/);
  /* no agent: the sound alone, so the interview is taken as talking */
  const alone = Object.fromEntries(decideRoles(clips, heard, null).map((r) => [r.id, r.role]));
  assert.deepEqual(alone, { C1: 'talk', C2: 'broll', C3: 'broll', C4: 'talk', C5: 'broll', C6: 'broll' });
  /* a voice in a humming room the film's ear takes for music: the eye decides; without one, it is left out */
  const hum = new Map([['assets/talk.mp4', { sound: true, talk: 0.95, role: 'music' }]]);
  assert.equal(decideRoles([clips[0]], hum, new Map([['C1', { role: 'talk', why: '' }]]))[0].role, 'talk');
  assert.match(decideRoles([clips[0]], hum, null)[0].why, /more like music/);
  assert.deepEqual(inRecordingOrder([{ path: 'b', created: '2026-12-02' }, { path: 'a', created: '2026-12-01' }, { path: 'c', created: '2026-12-01' }]).map((t) => t.path), ['a', 'c', 'b']);
});

test('sounds Promptcut made are never taken for the person\'s music', () => {
  assert.equal(isOwnSound('assets/tech-live.m4a'), true);
  assert.equal(isOwnSound('assets/audio/music/song.m4a'), true);
  assert.equal(isOwnSound('assets/audio/vo/processed/dialogue-2e39d003-21c.wav'), false);
  assert.equal(isOwnSound('assets/audio/sfx/whoosh.wav'), false);
  assert.equal(isOwnSound('assets/reel-music-abc.m4a'), false);
  assert.equal(isOwnSound('assets/.hidden.m4a'), false);
});

test('the agent\'s clip roles are read strictly', () => {
  const ids = new Set(['C1', 'C2']);
  const roles = parseRoles('sure: [{"clip":"c1","role":"talk","why":" desk "},{"clip":"C2","role":"maybe"},{"clip":"C9","role":"broll"},{"clip":"C1","role":"broll"}]', ids);
  assert.deepEqual([...roles], [['C1', { role: 'talk', why: 'desk' }]]);
  assert.equal(parseRoles('[]', ids), null);
  assert.equal(parseRoles('nothing', ids), null);
});

test('how much of a sound is talking', () => {
  assert.ok(talkShare(talking({ pause: 0.25 })).talk > 0.9);
  assert.equal(talkShare(new Float32Array(SR * 10)).talk, 0);
});

test('punch-ins: the framing changes at a cut once it has held, about a point above the middle', () => {
  const kept = [{ start: 0, end: 4 }, { start: 4.5, end: 5 }, { start: 5.2, end: 9 }, { start: 9.5, end: 10.5 }, { start: 11, end: 20 }];
  assert.deepEqual(punchFraming(kept), [false, true, true, false, false]);
  assert.deepEqual(punchFraming([{ start: 0, end: 1 }, { start: 2, end: 3 }]), [false, false]);
  const film = { declarations };
  const style = punchStyle(film, 'object-fit: cover', 112, { w: 1920, h: 1080 });
  assert.equal(style, 'object-fit: cover; left: -115px; top: -52px; width: 2150px; height: 1210px');
  assert.equal(punchStyle(film, 'left: 10px; width: 300px', 112, { w: 1920, h: 1080 }), null, 'a clip placed by hand keeps its box');
  assert.equal(punchStyle(film, '', 100, { w: 1920, h: 1080 }), null);
});

test('a failed download said plainly, and the film\'s length', () => {
  assert.match(downloadTrouble('ERROR: [youtube] abc: Private video. Sign in if you\'ve been granted access'), /private, deleted, or need a sign-in/);
  assert.match(downloadTrouble('ERROR: Unsupported URL: https://example.com'), /isn't a video/);
  assert.match(downloadTrouble('ERROR: unable to download: <urlopen error [Errno 8] nodename nor servname provided> getaddrinfo failed'), /reach the site/);
  assert.equal(filmLength({ tracks: [{ clips: [{ at: 2, time: [0, 10] }, { at: 0, time: [5, 9], speed: 2 }] }, { clips: [{ src: 'x.vtt' }] }] }), 12);
});

test('a short speaking take can lead the edit, but a silent, music or reaction clip cannot', () => {
  const clips = [6, 12, 19, 20, 30].map((duration, i) => ({ kind: 'video', path: 'take-' + i, id: String(i), duration }));
  const heard = new Map(clips.map(({ path }) => [path, { sound: true, talk: .86, role: 'voice' }]));
  for (const clip of clips) assert.equal(decideRoles([clip], heard, null)[0].role, 'talk');
  assert.deepEqual(decideRoles(clips.slice(0, 2), heard, null).map(c => c.role), ['talk', 'talk']);
  assert.deepEqual(decideRoles(clips, heard, null).map(c => c.role), ['broll', 'broll', 'broll', 'talk', 'talk']);
  const short = clips[1];
  assert.equal(decideRoles([short], heard, new Map([[short.id, { role: 'broll' }]]))[0].role, 'broll');
  assert.equal(decideRoles([short], new Map(), null)[0].role, 'broll');
  heard.get(short.path).role = 'music';
  assert.equal(decideRoles([short], heard, null)[0].role, 'broll');
});
