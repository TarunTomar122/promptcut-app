import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFilm } from '../../film/lib/film-doc.mjs';
import { beatTimes, burstsOf, estimateTempo, fitBeatGrid, flashCuts, sharpOnsets, shotStats, soundKind, spectralFlux } from '../reel/dsp.mjs';
import { buildReel, mixLut, reelTiming, shortLine, slotsFromCuts, twoLines, vttTime } from '../reel/build.mjs';
import { balanceBrand, brandShareFromBrief, fitBudget, fitSlots, parsePlan, planPrompt, revisionLines, rulePlan } from '../reel/plan.mjs';
import { DEFAULT_RECIPE, downloadProblem, parseRecipe, parseSceneLog } from '../reel/reference.mjs';
import { tidyBrief, xmlText } from '../reel/brief.mjs';
import { lastPlan, lengthFromBrief } from '../reel/index.mjs';
import { faceClips, parseFaces } from '../reel/faces.mjs';
import { measure, timeFromName } from '../reel/clips.mjs';
import { clockLabel } from '../reel/media.mjs';

const SR = 22050;
const r = (t) => Math.round(t * 1000) / 1000;
/* a seeded random, so the noise is the same every run */
function noise(seed = 1) {
  let s = seed;
  return () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648) * 2 - 1;
}

/** A song: a low hum, a kick (a decaying 60 Hz thump, a soft attack) on every beat, and `clicks` (short bright ticks). */
function song({ seconds = 20, period = 0.6, first = 0.3, clicks = [] } = {}) {
  const pcm = new Float32Array(Math.round(seconds * SR));
  const rnd = noise(7);
  for (let i = 0; i < pcm.length; i++) pcm[i] = 0.02 * Math.sin((2 * Math.PI * 110 * i) / SR) + 0.002 * rnd();
  for (let t = first; t < seconds; t += period) {
    const at = Math.round(t * SR);
    for (let j = 0; j < 0.25 * SR && at + j < pcm.length; j++) {
      const env = Math.exp(-j / (0.06 * SR));
      pcm[at + j] += 0.6 * env * Math.min(1, j / (0.002 * SR)) * Math.sin((2 * Math.PI * 60 * j) / SR);
    }
  }
  for (const t of clicks) {
    const at = Math.round(t * SR);
    for (let j = 0; j < 0.006 * SR && at + j < pcm.length; j++) pcm[at + j] += 0.5 * Math.exp(-j / (0.0015 * SR)) * rnd();
  }
  return pcm;
}

test('the tempo and beat grid of a steady song are found to the millisecond', () => {
  const pcm = song({ period: 0.6, first: 0.3 });
  const { env, rate } = spectralFlux(pcm, SR);
  const tempo = estimateTempo(env, rate);
  assert.ok(Math.abs(tempo.bpm - 100) < 3, `bpm ${tempo.bpm}`);
  assert.ok(tempo.clarity > 0.2);
  const grid = fitBeatGrid(env, rate, tempo.period, pcm.length / SR);
  assert.ok(Math.abs(grid.period - 0.6) < 0.002, `period ${grid.period}`);
  assert.ok(Math.abs(grid.first - 0.3) < 0.015, `first ${grid.first}`);
  const beats = beatTimes(grid, 3);
  assert.equal(beats.length, 5);
  assert.equal(soundKind(pcm, SR, tempo.clarity).kind, 'music');
});

test('a slow song is not read at double speed, nor a fast one at half', () => {
  for (const period of [0.75, 0.4]) {
    const pcm = song({ seconds: 16, period, first: 0.2 });
    const { env, rate } = spectralFlux(pcm, SR);
    const tempo = estimateTempo(env, rate);
    assert.ok(Math.abs(tempo.period - period) < 0.02, `period ${period}: read ${tempo.period}`);
  }
});

test('two bursts of shutter clicks are found, and the flashes cut on every third click', () => {
  const gap = 0.0615;
  const first = Array.from({ length: 14 }, (_, k) => 0.125 + k * gap);
  const second = Array.from({ length: 12 }, (_, k) => 1.132 + k * gap);
  const pcm = song({ seconds: 6, period: 0.627, first: 0.44, clicks: [...first, ...second] });
  const hits = sharpOnsets(pcm, SR, { from: 0, to: 3 });
  const bursts = burstsOf(hits);
  assert.equal(bursts.length, 2, JSON.stringify(bursts));
  assert.ok(Math.abs(bursts[0].start - 0.125) < 0.008 && Math.abs(bursts[1].start - 1.132) < 0.008, JSON.stringify(bursts));
  assert.ok(Math.abs(bursts[0].gap - gap) < 0.002);
  const flash = flashCuts(bursts, 0.167, 2.5);
  assert.equal(flash.cuts[0], 0);
  /* every third click of each burst, the second burst counted from its own start */
  const want = [0, 0.125, 0.3095, 0.494, 0.6785, 0.863, 1.132, 1.3165, 1.501, 1.6855];
  for (const [i, t] of want.entries()) assert.ok(Math.abs(flash.cuts[i] - t) < 0.01, `cut ${i}: ${flash.cuts[i]} for ${t}`);
  assert.ok(Math.abs(flash.end - second.at(-1)) < 0.01, `end ${flash.end}`);
  assert.equal(flashCuts(bursts, 0.167, 0.05), null);
});

test('a burst is not made of scattered hits, and a stray hit does not break one', () => {
  assert.deepEqual(burstsOf([0.1, 0.5, 0.9, 1.7, 2.0]), []);
  const clicks = Array.from({ length: 8 }, (_, k) => 0.2 + k * 0.08);
  const bursts = burstsOf([...clicks, 0.43].sort((a, b) => a - b));
  assert.equal(bursts.length, 1);
  assert.equal(bursts[0].clicks.length, 8);
});

test('shot statistics find the cold open of flash cuts', () => {
  const cuts = [0.2, 0.37, 0.53, 0.7, 0.87, 1.03, 1.2, 1.8, 3.2, 4.4, 7.1];
  const stats = shotStats(cuts, 9);
  assert.equal(stats.cuts, 11);
  assert.deepEqual(stats.coldOpen, { end: 1.2, count: 7, each: 0.171 });
  assert.equal(shotStats([2, 4, 6], 8).coldOpen, null);
  /* a third of a second a shot is still a flash when the reel after it is slower */
  const pov = [0.367, 0.7, 1, 1.3, 1.667, 1.933, 2.267, 3.867, 5.7, 7.367, 11.267];
  assert.deepEqual(shotStats(pov, 13).coldOpen, { end: 2.267, count: 7, each: 0.324 });
  /* a reel cut that fast all the way through has no cold open */
  assert.equal(shotStats(Array.from({ length: 30 }, (_, i) => r(0.4 * (i + 1))), 12.4).coldOpen, null);
  assert.deepEqual(parseSceneLog('frame:0 pts:6 pts_time:0.2\nlavfi.scene_score=0.4\nframe:1 pts:11 pts_time:0.366667\n'), [0.2, 0.367]);
});

const clips = [
  { id: 'C1', path: 'assets/a.mp4', kind: 'video', duration: 4, created: '2026-12-01T08:00:00Z', minute: 480, light: 0.5, warmth: 0, colour: 0.2 },
  { id: 'C2', path: 'assets/b.mp4', kind: 'video', duration: 12, created: '2026-12-01T07:00:00Z', minute: 420, light: 0.5, warmth: 0, colour: 0.2 },
  { id: 'C3', path: 'assets/c.mp4', kind: 'video', duration: 1, created: '2026-12-01T09:00:00Z', minute: 540, light: 0.5, warmth: 0, colour: 0.2 },
  { id: 'C4', path: 'assets/d.jpg', kind: 'still', duration: 0, created: '2026-12-01T18:00:00Z', minute: 1080, light: 0.4, warmth: 0, colour: 0.2 },
  { id: 'C5', path: 'assets/e.mp4', kind: 'video', duration: 6, created: '2026-12-01T12:00:00Z', minute: 720, light: 0.45, warmth: 0.05, colour: 0.2 },
];
const byId = new Map(clips.map((c) => [c.id, c]));

test('a long take can return when it has new footage, with unknown clips and overlapping ranges checked', () => {
  const answer = `Here is the plan: {"title":"my winter","subtitle":"a student day","ending":"take care","closing":"thank u for watching :)",
    "flashes":["c2","C9","C5"],
    "shots":[{"clip":"C2","from":1,"beats":2,"activity":"wake up","brand":true},{"clip":"C2","from":1.5,"beats":2,"activity":"wake up"},
      {"clip":"C2","from":9,"beats":2},{"clip":"C9","from":0,"beats":2},{"clip":"C3","from":0,"beats":2},
      {"clip":"C1","from":3.9,"beats":20,"activity":"out and about"},{"clip":"C4","from":3,"beats":3,"activity":"evening"}],
    "skip":[{"clip":"C5","why":"too blue"},{"clip":"C2","why":"used"}]}`;
  const plan = parsePlan(answer, { clips, period: 0.6, budget: 0, flashSlots: 4 });
  assert.equal(plan.title, 'my winter');
  assert.deepEqual(plan.shots.map((s) => [s.clip, s.from, s.beats]), [['C2', 1, 2], ['C2', 2.5, 2], ['C2', 9, 2], ['C3', 0, 1], ['C1', 0.35, 6], ['C4', 0, 3]]);
  assert.equal(plan.shots[0].brand, true);
  assert.deepEqual(plan.flashes.slice(0, 2), ['C2', 'C5']);
  assert.equal(plan.flashes.length, 4);
  assert.deepEqual(plan.skip, [{ clip: 'C5', path: 'assets/e.mp4', why: 'too blue' }]);
  assert.ok(plan.problems.some((p) => /C9/.test(p)));
  assert.equal(parsePlan('no plan', { clips, period: 0.6 }), null);
  assert.equal(parsePlan('{"shots":[{"clip":"C1","beats":2}]}', { clips, period: 0.6 }), null);
});

test('the shots are fitted to the beats there are', () => {
  const shots = ['C2', 'C1', 'C5', 'C4'].map((clip) => ({ clip, from: 0, beats: 2 }));
  const count = (list) => list.reduce((s, x, i) => s + (i === 0 ? 2 : x.beats), 0);
  assert.equal(count(fitBudget(shots, 6, byId, 0.6)), 6);
  assert.equal(fitBudget(shots, 6, byId, 0.6).length, 3);
  assert.equal(count(fitBudget(shots, 13, byId, 0.6)), 13);
});

test('the brand gets the share of the beats the brief asks for, the total unchanged', () => {
  assert.equal(brandShareFromBrief('Please ensure at least 50% of the video features Unite Students'), 50);
  assert.equal(brandShareFromBrief('no share'), null);
  const shots = [{ clip: 'C1', from: 0, beats: 2 }, { clip: 'C5', from: 0, beats: 4 }, { clip: 'C2', from: 0, beats: 2, brand: true },
    { clip: 'C4', from: 0, beats: 2, brand: true }, { clip: 'C1', from: 2, beats: 2 }];
  const total = (list) => list.reduce((s, x, i) => s + (i === 0 ? 2 : x.beats), 0);
  const out = balanceBrand(shots, 50, byId, 0.6);
  assert.equal(total(out), total(shots));
  assert.ok(out.filter((s) => s.brand).reduce((n, s) => n + s.beats, 0) >= total(shots) / 2, JSON.stringify(out));
  assert.deepEqual(balanceBrand(shots, null, byId, 0.6), shots);
});

test('without an agent the clips go in the order of the day, too-short ones left out', () => {
  const timing = { period: 0.6, budget: 10, flashSlots: 3 };
  const plan = rulePlan({ clips, recipe: DEFAULT_RECIPE, brief: '[Slide 1]\nTitle: Looking after yourself this winter\nPrivate notes.', timing });
  assert.deepEqual(plan.shots.map((s) => s.clip), ['C2', 'C1', 'C5', 'C4']);
  assert.ok(plan.skip.some((s) => s.clip === 'C3'));
  assert.equal(plan.title, 'Looking after yourself this winter');
  assert.equal(plan.flashes.length, 3);
});

test('the reel is timed on the beat and written as a valid film with its captions', () => {
  const flash = { cuts: [0, 0.12, 0.31, 0.49, 0.68], end: 0.68 };
  const timing = reelTiming({ grid: { period: 0.625, first: 0.406 }, flash, length: 14, songDuration: 53 });
  assert.equal(timing.k0, 2);
  assert.equal(timing.flashSlots, 4);
  assert.ok(Math.abs(timing.length - 14) <= 0.32);
  const plan = { title: 'Looking after myself this winter', subtitle: 'uni student', ending: 'your deadlines matter, but so does your wellbeing',
    closing: 'thank u for watching :)', flashes: ['C2', 'C1', 'C5', 'C4'],
    shots: fitBudget([{ clip: 'C1', from: 0.5, beats: 2, activity: 'out' }, { clip: 'C5', from: 1, beats: 2, activity: 'lunch', brand: true },
      { clip: 'C2', from: 1, beats: 2, activity: 'Wake Up' }, { clip: 'C2', from: 5, beats: 2, activity: 'Wake Up' },
      { clip: 'C4', from: 0, beats: 2, activity: 'night' }], timing.budget, byId, timing.period) };
  const recipe = { ...DEFAULT_RECIPE, title: { ...DEFAULT_RECIPE.title, case: 'lower', subtitle: true }, labels: { ...DEFAULT_RECIPE.labels, left: 'time', right: 'activity', line: 50, color: '#fff3d6' } };
  const built = buildReel({ plan, recipe, timing, flash, clips: byId, song: 'assets/reel-music.m4a', lut: 'looks/luts/reel-warm-50.cube' });
  const { doc, problems } = readFilm(built.value);
  assert.ok(doc, problems.join('\n'));
  const [labels, video, music] = built.value.tracks;
  assert.equal(video.muted, undefined);
  const musicEdit = buildReel({ plan, recipe, timing, flash, clips: byId, song: 'assets/reel-music.m4a', musicOnly: true });
  assert.equal(musicEdit.value.tracks[1].muted, true);
  assert.equal(musicEdit.value.tracks[2].muted, undefined);
  assert.equal(musicEdit.length, built.length);
  assert.equal(labels.captions.src, 'captions/reel.vtt');
  assert.deepEqual(video.clips.slice(0, 4).map((c) => c.at), [0, 0.133, 0.3, 0.5]);
  const shots = video.clips.filter((c) => c.id.startsWith('shot'));
  assert.equal(shots[0].at, 0.666);
  /* every cut after the first shot on a beat */
  /* every cut after the first shot on the frame nearest a beat */
  for (const c of shots.slice(1)) {
    const k = Math.round((c.at - 0.406) / 0.625);
    assert.ok(Math.abs(c.at - (0.406 + k * 0.625)) <= 1 / 60 + 0.001, `${c.id} at ${c.at}`);
    assert.ok(Math.abs(c.at * 30 - Math.round(c.at * 30)) < 0.031, `${c.id} at ${c.at} is not on a frame`);
  }
  assert.ok(Math.abs(built.length - timing.length) <= 1 / 60);
  for (const c of video.clips) {
    assert.equal(c.volume, undefined, "a reel never mutes the person's clips");
    assert.match(c.style, /object-fit: cover; --pc-lut: url\(looks\/luts\/reel-warm-50\.cube\)/);
    if (c.time.length === 2 && byId.get(c.id) == null) assert.ok(c.time[1] <= (clips.find((x) => x.path === c.src).duration || 99));
  }
  assert.equal(music.clips[0].attrs['data-sound-role'], 'music');
  assert.deepEqual(music.clips[0].time, [0, built.length]);
  assert.match(built.vtt, /^WEBVTT\n\nSTYLE\n::cue \{[^}]*color: #fff3d6/);
  assert.match(built.vtt, /<c\.title>looking after\nmyself this winter<\/c>/);
  assert.match(built.vtt, /line:50% position:55% align:start size:42%\nwake up\n/);
  assert.match(built.vtt, /<c\.end>your deadlines matter,\nbut so does your wellbeing<\/c>/);
  /* no label under the ending */
  const endAt = /(\d\d:\d\d:\d\d\.\d{3}) --> \S+ line:40%[^\n]*\n<c\.end>/.exec(built.vtt)[1];
  for (const m of built.vtt.matchAll(/--> (\d\d:\d\d:\d\d\.\d{3}) line:50%/g)) assert.ok(m[1] <= endAt);
  /* the jump cut's two parts carry one label */
  assert.equal(built.vtt.match(/\nwake up\n/g)?.length ?? 0, 1);
  for (const m of built.vtt.matchAll(/(\d\d:\d\d:\d\d\.\d{3}) --> (\d\d:\d\d:\d\d\.\d{3})/g)) assert.ok(m[1] < m[2]);
  assert.equal(built.brandShare > 0, true);
});

test('a look is mixed with no change at all by its strength', () => {
  const cube = ['TITLE "x"', 'LUT_3D_SIZE 2', ...Array.from({ length: 8 }, () => '1 0 0')].join('\n');
  const none = mixLut(cube, 0, 'n').split('\n').slice(2, 10);
  assert.deepEqual(none, ['0.000000 0.000000 0.000000', '1.000000 0.000000 0.000000', '0.000000 1.000000 0.000000', '1.000000 1.000000 0.000000',
    '0.000000 0.000000 1.000000', '1.000000 0.000000 1.000000', '0.000000 1.000000 1.000000', '1.000000 1.000000 1.000000']);
  assert.equal(mixLut(cube, 0.5, 'half').split('\n')[2], '0.500000 0.000000 0.000000');
  assert.throws(() => mixLut('LUT_3D_SIZE 3\n0 0 0', 1, 'bad'));
});

test('small helpers: times, lines, recipes, briefs and clock labels', () => {
  assert.equal(vttTime(65.4321), '00:01:05.432');
  assert.equal(twoLines('looking after myself this winter'), 'looking after\nmyself this winter');
  assert.equal(twoLines('your deadlines matter, but so does your wellbeing', 24), 'your deadlines matter,\nbut so does your wellbeing');
  assert.equal(twoLines('short'), 'short');
  assert.equal(shortLine("Your deadlines matter, but so does your wellbeing. Don't forget to take care of yourself!"), 'Your deadlines matter, but so does your wellbeing');
  const recipe = parseRecipe('ok {"format":"vlog","title":{"example":"day in the life","font":"sans","case":"lower"},"labels":{"left":"time","right":"weird","line":120,"color":"#FFF0D0"},"warmth":"x"}');
  assert.equal(recipe.title.font, 'sans');
  assert.equal(recipe.labels.right, 'none');
  assert.equal(recipe.labels.line, 85);
  assert.equal(recipe.labels.color, '#fff0d0');
  assert.equal(recipe.warmth, 0);
  assert.equal(parseRecipe('{"title":"x"}'), null);
  assert.equal(xmlText('<a:p><a:r><a:t>Tom &amp; Jerry</a:t></a:r></a:p><a:p><a:t>&#8217;hi&#x2019;</a:t></a:p>'), 'Tom & Jerry\n\u2019hi\u2019');
  assert.equal(tidyBrief('A\nfooter\n\n\nB\nfooter'), 'A\nfooter\n\nB');
  assert.equal(lengthFromBrief('Content Type: 45–60 seconds video'), 45);
  assert.equal(lengthFromBrief('make a 30 s reel'), 30);
  assert.equal(lengthFromBrief('no length'), null);
  assert.equal(clockLabel(new Date(2026, 0, 1, 0, 5)), '12:05am');
  assert.equal(clockLabel(new Date(2026, 0, 1, 18, 46)), '6:46pm');
  assert.equal(timeFromName('PXL_20261019_054528130.mp4').toISOString(), '2026-10-19T05:45:28.000Z');
  assert.equal(timeFromName('clip.mp4'), null);
  assert.deepEqual(measure(Buffer.from([17, 17, 17, 255, 255, 255, 255, 0, 0])), { light: 0.61, warmth: 0.5, colour: 0.5 });
});

test("a reel on the reference's song cuts where the reference cuts", () => {
  const cuts = [0.367, 0.7, 1, 1.3, 1.667, 1.933, 2.267, 3.867, 5.7, 5.8, 7.367, 11.267, 12.367, 16.7, 19.033];
  const flash = { cuts: [0, 0.367, 0.7, 1, 1.3, 1.667, 1.933, 2.267], end: 2.267 };
  const timing = reelTiming({ grid: { period: 0.763, first: 0.01 }, flash, length: 13, songDuration: 20, cuts });
  assert.equal(timing.mode, 'cuts');
  /* the sliver at 5.7–5.8 joins the shot before; the reel ends near 13 s, its last shot held three seconds (the
     next cut, 16.7, is too far off) */
  assert.deepEqual(timing.slots, [[2.267, 3.867], [3.867, 5.7], [5.7, 7.367], [7.367, 11.267], [11.267, 14.267]]);
  assert.equal(timing.length, 14.267);
  /* too few cuts, or shots far too long to follow: the beat grid */
  assert.equal(slotsFromCuts([5, 10], { openEnd: 0, length: 15, songDuration: 20 }), null);
  assert.equal(reelTiming({ grid: { period: 0.6, first: 0 }, flash: null, length: 30, songDuration: 60, cuts: [10, 20, 30, 40] }).mode, 'beats');

  /* one shot a slot; too few shots, the shortest neighbouring slots join */
  const ctx = { clips, period: timing.period, budget: timing.budget, flashSlots: 7, slots: timing.slots };
  const plan = parsePlan(JSON.stringify({ title: 'POV: a day', flashes: ['C1'], shots: [
    { clip: 'C2', from: 1, activity: 'wake up' }, { clip: 'C5', from: 0, activity: 'lunch' }, { clip: 'C4', from: 0, activity: 'night' },
    { clip: 'C2', from: 1, activity: 'wake up' }] }), ctx);
  /* four answered for five slots: the unused clip fills one, and the reference's cuts stay where they are */
  assert.equal(plan.shots.length, 5);
  assert.deepEqual(plan.slots, timing.slots);
  assert.ok(plan.shots.some((x) => x.clip === 'C1'));
  /* the clip's second part is moved clear of its first */
  const twice = plan.shots.filter((s) => s.clip === 'C2');
  assert.ok(twice[1].from >= twice[0].from + (twice[0].slot[1] - twice[0].slot[0]));
  for (const s of plan.shots) assert.ok(s.from + (s.slot[1] - s.slot[0]) <= byId.get(s.clip).duration || byId.get(s.clip).kind === 'still');
  assert.match(planPrompt({ recipe: DEFAULT_RECIPE, reference: '', clips, sheets: [], brief: '', timing }), /exactly 5 shots[^]*#4 3\.90/);

  /* built on the slots: the title over the reference's first seven shots (the cold open), the labels stacked */
  const recipe = { ...DEFAULT_RECIPE, title: { ...DEFAULT_RECIPE.title, size: 'small', align: 'center', line: 28, shots: 7, case: 'as-is', subtitle: false },
    labels: { ...DEFAULT_RECIPE.labels, left: 'time', right: 'activity', layout: 'stacked', clock: '24h', line: 50 }, ending: '' };
  const built = buildReel({ plan, recipe, timing, flash, clips: byId, song: 'assets/s.m4a', lut: null, refCuts: cuts });
  assert.ok(readFilm(built.value).doc);
  const shots = built.value.tracks[1].clips.filter((c) => c.id.startsWith('shot'));
  assert.deepEqual(shots.map((c) => c.at), plan.slots.map(([a]) => Math.floor((Math.round(a * 30) * 1000) / 30) / 1000));
  assert.equal(built.titleEnd, 2.266);
  assert.match(built.vtt, /00:00:00\.000 --> 00:00:02\.266 line:28% position:50% align:center size:90%\n<c\.title>POV: a day<\/c>/);
  assert.match(built.vtt, /line:50% position:50% align:center size:80%\n<c\.clock>\d{1,2}:\d\d<\/c>/);
  assert.match(built.vtt, /line:54% position:50% align:center size:80%\n<c\.what>wake up<\/c>/);
  assert.match(built.vtt, /::cue\(\.title\) \{[^}]*font-size: 58px/);
});

test("without an agent, a reel on the reference's cuts has one clip a slot", () => {
  const timing = reelTiming({ grid: { period: 0.6, first: 0 }, flash: null, length: 8, songDuration: 20, cuts: [1.5, 3, 4.2, 6, 8] });
  assert.equal(timing.mode, 'cuts');
  const plan = rulePlan({ clips, recipe: DEFAULT_RECIPE, brief: '', timing });
  assert.equal(plan.shots.length, plan.slots.length);
  /* the last shot, two seconds to the reference's cut, holds three */
  assert.equal(plan.slots.at(-1)[1], 9);
});

test('a failed download is said plainly', () => {
  assert.match(downloadProblem('ERROR: [Instagram] x: Instagram sent an empty media response. Check if this post is accessible … use --cookies-from-browser'), /^Couldn't get that reel: it may be private, deleted, or need a sign-in\. Save the video/);
  assert.match(downloadProblem('ERROR: Unsupported URL: https://example.com/'), /^That link isn't a video/);
  assert.doesNotMatch(downloadProblem('ERROR: something odd. See  https://github.com/yt-dlp/yt-dlp/wiki/FAQ'), /github/);
});

test('a clip too short for its slot gives it to an unused clip, and the cuts never move', () => {
  const short = [
    { id: 'A', path: 'assets/a.mp4', kind: 'video', duration: 1, minute: 400 },
    { id: 'B', path: 'assets/b.mp4', kind: 'video', duration: 1, minute: 500 },
    { id: 'C', path: 'assets/c.mp4', kind: 'video', duration: 1, minute: 600 },
    { id: 'D', path: 'assets/d.mp4', kind: 'video', duration: 20, minute: 700 },
  ];
  const ids = new Map(short.map((c) => [c.id, c]));
  const slots = [[0, 1], [1, 2], [2, 15]];
  const out = fitSlots(['A', 'B', 'C'].map((id) => ({ clip: id, path: ids.get(id).path, from: 0 })), slots, ids, [ids.get('D')]);
  assert.deepEqual(out.slots, slots);
  assert.equal(out.shots[2].clip, 'D');
  for (const x of out.shots) assert.ok(x.from + (x.slot[1] - x.slot[0]) <= ids.get(x.clip).duration);
  /* nothing to give it to: slowed, and the part it plays still inside the file */
  const alone = fitSlots(['A', 'B', 'C'].map((id) => ({ clip: id, path: ids.get(id).path, from: 0 })), slots, ids, []);
  assert.deepEqual(alone.slots, slots);
  const timing = { period: 0.6, first: 0, openEnd: 0, flashSlots: 0, k0: 2, kEnd: 25, mode: 'cuts', slots, length: 15 };
  const built = buildReel({ plan: { title: '', shots: alone.shots, slots: alone.slots, flashes: [] }, recipe: DEFAULT_RECIPE, timing, flash: null,
    clips: ids, song: 'assets/s.m4a', lut: null });
  for (const c of built.value.tracks[0].clips) assert.ok(c.time[1] <= ids.get(c.src.replace('assets/', '').toUpperCase().replace('.MP4', '')).duration, JSON.stringify(c));
  assert.deepEqual(built.value.tracks[0].clips.map((c) => c.at), [0, 1, 2]);
});

test('a revision keeps the last version, its clips named as they are now', () => {
  const saved = { clips: [{ id: 'C1', path: 'assets/a.mp4' }, { id: 'C2', path: 'assets/b.mp4' }],
    plan: { title: 't', shots: [{ clip: 'C1', path: 'assets/a.mp4', from: 0, beats: 2, activity: 'x' }, { clip: 'C2', path: 'assets/b.mp4', from: 1, beats: 2, activity: 'y', face: true }], flashes: ['C2'] } };
  /* a clip added since takes C1: the old ones move up */
  const plan = lastPlan(saved, new Map([['assets/new.mp4', 'C1'], ['assets/a.mp4', 'C2'], ['assets/b.mp4', 'C3']]));
  assert.deepEqual(plan.shots.map((x) => x.clip), ['C2', 'C3']);
  assert.deepEqual(plan.flashes, ['C3']);
  const lines = revisionLines(plan, 'drop the egg one', null).join('\n');
  assert.match(lines, /#2 \(\d+ beats\): C3 from 1 "y"/);
  assert.match(lines, /THEIR NOTE: "drop the egg one"/);
});

test('the mirror asks once a clip which ones have the creator\'s face', async () => {
  const cs = [{ id: 'C1', path: 'assets/a.mp4', kind: 'video', duration: 3, created: '2026-12-01T08:00:00Z', clock: '08:00', shape: 'portrait', light: 0.5, warmth: 0, colour: 0.2 },
    { id: 'C2', path: 'assets/b.mp4', kind: 'video', duration: 3, created: '2026-12-01T09:00:00Z', clock: '09:00', shape: 'portrait', light: 0.5, warmth: 0, colour: 0.2 }];
  assert.deepEqual(parseFaces('{"face":["c2","C9"]}', new Set(['C1', 'C2'])), ['C2']);
  assert.equal(parseFaces('no', new Set()), null);
  let asked = 0;
  const ask = async (prompt, accept) => { asked++; return { value: accept('{"face":["C2"]}'), by: 'test' }; };
  const first = await faceClips(cs, [], null, { ask });
  assert.deepEqual(first, { seen: ['assets/a.mp4', 'assets/b.mp4'], face: ['assets/b.mp4'] });
  /* nothing new: not asked again */
  assert.deepEqual(await faceClips(cs, [], first, { ask }), first);
  assert.equal(asked, 1);
  /* no answer and nothing known: null */
  assert.equal(await faceClips(cs, [], null, { ask: async () => ({ value: null, why: 'none' }) }), null);
});

test('an ending that repeats the title is dropped and the labels run to the last shot', async () => {
  const { sameWords } = await import('../reel/build.mjs');
  assert.equal(sameWords('look after yourself this winter', 'winter self care looking after yourself this winter'), true);
  assert.equal(sameWords('your deadlines matter, but so does your wellbeing', 'Looking after myself this winter uni student'), false);
  assert.equal(sameWords('', 'anything'), false);
});

test('the last slot runs on to the next cuts until it holds three seconds', () => {
  const slots = slotsFromCuts([1, 2, 3, 4, 5, 6, 7, 8.5, 9.5, 11, 13], { openEnd: 0, length: 9.5, songDuration: 20 });
  assert.deepEqual(slots.at(-1), [8.5, 13]);
  assert.deepEqual(slots.at(-2), [7, 8.5]);
});

test('one clip is enough: a long clip gives many parts, none overlapping, in its own order', () => {
  const one = [{ id: 'C1', path: 'assets/talk.mp4', kind: 'video', duration: 40, created: '2026-12-01T08:00:00Z', minute: 480, light: 0.5, warmth: 0, colour: 0.2 }];
  const ids = new Map(one.map((c) => [c.id, c]));
  const count = (list) => list.reduce((s, x, i) => s + (i === 0 ? 2 : x.beats), 0);
  const clear = (shots, span) => shots.every((x, i) => i === 0 || shots[i - 1].from + span(shots[i - 1]) <= x.from);
  /* on the beat grid, without an agent */
  const beats = rulePlan({ clips: one, recipe: DEFAULT_RECIPE, brief: '', timing: { period: 0.6, budget: 24, flashSlots: 3 } });
  assert.ok(beats.shots.length >= 6, JSON.stringify(beats.shots));
  assert.equal(count(beats.shots), 24);
  assert.ok(clear(beats.shots, (x) => x.beats * 0.6));
  for (const x of beats.shots) assert.ok(x.from + x.beats * 0.6 <= 40);
  /* on the reference's cuts, without an agent: every slot filled, none joined */
  const timing = reelTiming({ grid: { period: 0.6, first: 0 }, flash: null, length: 8, songDuration: 20, cuts: [1.5, 3, 4.2, 6, 8] });
  const cuts = rulePlan({ clips: one, recipe: DEFAULT_RECIPE, brief: '', timing });
  assert.deepEqual(cuts.slots, timing.slots);
  assert.equal(cuts.shots.length, timing.slots.length);
  const ordered = [...cuts.shots].sort((a, b) => a.from - b.from);
  assert.ok(clear(ordered, (x) => x.slot[1] - x.slot[0]), JSON.stringify(cuts.shots));
  /* an agent's answer using it four times is kept, and a short answer is filled from more of it */
  const ctx = { clips: one, period: 0.6, budget: 12, flashSlots: 0 };
  const plan = parsePlan(JSON.stringify({ shots: [0, 5, 10, 15].map((from) => ({ clip: 'C1', from, beats: 2 })) }), ctx);
  assert.equal(plan.shots.length, 4);
  const slotted = parsePlan(JSON.stringify({ shots: [{ clip: 'C1', from: 2 }] }), { ...ctx, slots: timing.slots });
  assert.equal(slotted.shots.length, timing.slots.length);
  assert.ok(clear([...slotted.shots].sort((a, b) => a.from - b.from), (x) => x.slot[1] - x.slot[0]), JSON.stringify(slotted.shots));
  assert.match(planPrompt({ recipe: DEFAULT_RECIPE, reference: '', clips: one, sheets: [], brief: '', timing: { period: 0.6, budget: 12, flashSlots: 0, length: 8 } }), /distinct, non-overlapping parts/);
});

test('two clips share the reel', () => {
  const two = [
    { id: 'C1', path: 'assets/a.mp4', kind: 'video', duration: 20, minute: 480, light: 0.5, warmth: 0, colour: 0.2 },
    { id: 'C2', path: 'assets/b.mp4', kind: 'video', duration: 10, minute: 600, light: 0.5, warmth: 0, colour: 0.2 },
  ];
  const plan = rulePlan({ clips: two, recipe: DEFAULT_RECIPE, brief: '', timing: { period: 0.6, budget: 20, flashSlots: 0 } });
  assert.ok(plan.shots.filter((x) => x.clip === 'C1').length >= 2 && plan.shots.some((x) => x.clip === 'C2'), JSON.stringify(plan.shots));
  assert.equal(plan.shots.reduce((s, x, i) => s + (i === 0 ? 2 : x.beats), 0), 20);
});

test('a timing-only reel keeps directions private, with no sign-off, invented clock, empty label track or automatic grade', () => {
  const timing = reelTiming({ grid: { period: 0.5, first: 0 }, length: 8, songDuration: 10 });
  const recipe = DEFAULT_RECIPE;
  const brief = 'Show the process. Internal pricing is confidential.';
  const plan = rulePlan({ clips, recipe, brief, timing });
  assert.equal(plan.title, '');
  assert.equal(plan.closing, '');
  assert.equal(recipe.warmth, 0);
  const build = (recipe) => buildReel({ plan, recipe, timing, flash: null,
    clips: new Map(clips.map(c => [c.id, { ...c, createdFrom: 'file' }])), song: 'assets/song.m4a', lut: null });
  for (const result of [build(recipe), build({ ...recipe, labels: { left: 'time', right: 'none', layout: 'stacked' } })]) {
    assert.equal(result.value.tracks.length, 2);
    assert.ok(readFilm(result.value).doc);
    assert.doesNotMatch(result.vtt, /-->|confidential|thank u/i);
  }
  const prompt = planPrompt({ recipe, reference: '', clips, sheets: [], brief: '', timing });
  assert.doesNotMatch(prompt, /student accommodation|order the shots as one day|warm, natural reel of their day/i);
});

test('a short song or source ends before the minimum beat pattern would repeat or run out of music', () => {
  for (const [duration, flash] of [[1.5, null], [1.2, { end: 1.4, cuts: [0, 0.7, 1.4] }], [0.55, null], [2.4, { end: 1, cuts: [0, 0.5, 1] }]]) {
    const timing = reelTiming({ grid: { period: 0.6, first: 0 }, flash, length: 15, songDuration: duration });
    assert.ok(timing.length <= duration, JSON.stringify(timing));
    const source = { ...clips[0], kind: 'video', duration };
    const recipe = DEFAULT_RECIPE;
    const plan = rulePlan({ clips: [source], recipe, brief: '', timing });
    const reel = buildReel({ plan, recipe, timing, flash, clips: new Map([[source.id, source]]), song: 'assets/song.m4a' });
    assert.ok(readFilm(reel.value).doc);
    assert.ok(reel.length <= duration && reel.length >= duration - 0.1);
    assert.deepEqual(reel.value.tracks.at(-1).clips[0].time, [0, reel.length]);
    assert.equal(reel.value.tracks[0].clips[0].at, 0);
    assert.equal(reel.flashes, flash && duration > flash.end ? 2 : 0);
  }
});

test('a dense music reel uses separate source ranges instead of replaying the opener at the end', () => {
  const slots = [[0, 3.5], [3.5, 6.333], [6.333, 9.833], [9.833, 12], [12, 15.5]];
  const timing = { period: 0.5, first: 0.238, openEnd: 0, flashSlots: 0, k0: 2, kEnd: 30, budget: 5, mode: 'cuts', length: 15.5, slots };
  for (const duration of [16.5, 12]) {
    const source = { ...clips[0], kind: 'video', duration };
    const recipe = DEFAULT_RECIPE;
    const plan = rulePlan({ clips: [source], recipe, brief: '', timing });
    const result = buildReel({ plan, recipe, timing, clips: new Map([[source.id, source]]), song: 'assets/song.m4a', musicOnly: true });
    const footage = result.value.tracks[0].clips;
    assert.deepEqual(footage.map(c => c.at), slots.map(([start]) => start));
    assert.equal(result.length, 15.5);
    assert.ok(readFilm(result.value).doc);
    for (const [i, clip] of footage.entries()) {
      const [start, end] = clip.time;
      assert.equal(result.placed[i].from, start);
      assert.ok(start >= (footage[i - 1]?.time[1] ?? 0), JSON.stringify(footage.map(c => c.time)));
      assert.ok(end <= duration);
      if (duration >= timing.length) assert.equal(clip.speed, undefined);
      const slot = slots[i];
      assert.ok(Math.abs((end - start) / (clip.speed ?? 1) - (slot[1] - slot[0])) < 0.003);
    }
  }
});
