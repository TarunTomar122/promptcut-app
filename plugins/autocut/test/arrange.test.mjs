import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ARRANGE_TRACK, ARRANGED, arrangePrompt, parseArrangement, placeOnFilm, stretches, withArrangement } from '../arrange.mjs';
import { sentencesOf } from '../sentences.mjs';

const round = (n) => Math.round(n * 1000) / 1000;

/* a talk in film seconds: three sentences, a word every 0.4 s */
const words = ['Today I built a robot.', 'So this is the foot.', 'I had issues with 3D printing it.']
  .flatMap((line, i) => line.split(' ').map((text, j) => ({ text, start: 1 + i * 6 + j * 0.4, end: 1.3 + i * 6 + j * 0.4 })));
const sentences = sentencesOf(words);
const sheets = [
  { n: 1, path: 'assets/foot.mp4', kind: 'video', still: false, duration: 10, line: 'c1.jpg — C1: a video 10 s' },
  { n: 2, path: 'assets/printer.jpg', kind: 'image', still: true, duration: 0, line: 'c2.jpg — C2: a still picture' },
  { n: 3, path: 'assets/castle.jpg', kind: 'image', still: true, duration: 0, line: 'c3.jpg — C3: a still picture' },
];

test('the prompt numbers the lines with their times and names every clip picture', () => {
  const prompt = arrangePrompt(sentences, [{ t: 6, end: 12, name: 'The foot' }], sheets);
  assert.match(prompt, /\[1\] 0:07 So this is the foot\./);
  assert.match(prompt, /c2\.jpg — C2/);
  assert.match(prompt, /0:06–0:12 The foot/);
});

test('an answer keeps known clips and lines once each; the rest is skipped with a reason', () => {
  const answer = `Here you go:\n[{"clip":"C1","line":1,"word":"foot","from":2,"length":4,"why":"shows the foot"},
    {"clip":"c2","line":2,"word":"printing","why":"a printer"},{"clip":"C1","line":0},{"clip":"C9","line":0},
    {"clip":"C3","skip":"a castle relates to nothing said"}]`;
  const got = parseArrangement(answer, sheets, sentences.length);
  assert.deepEqual(got.placed.map((p) => [p.path, p.line, p.word]), [['assets/foot.mp4', 1, 'foot'], ['assets/printer.jpg', 2, 'printing']]);
  assert.deepEqual(got.skipped, [{ path: 'assets/castle.jpg', why: 'a castle relates to nothing said' }]);
  assert.equal(parseArrangement('no json here', sheets, 3), null);
});

test('placements land just before their word, within the clip and the film, never overlapping or at the start', () => {
  const placements = [
    { path: 'assets/foot.mp4', still: false, duration: 10, anchor: 'So this is the foot.', word: 'foot', from: 9, length: 4 },
    { path: 'assets/printer.jpg', still: true, duration: 0, anchor: 'So this is the foot.', word: 'So', length: 3 },
    { path: 'assets/robot.jpg', still: true, duration: 0, anchor: 'Today I built a robot.', word: 'Today', length: 3 },
    { path: 'assets/gone.jpg', still: true, duration: 0, anchor: 'A line the cut removed.', word: 'line', length: 3 },
  ];
  const placed = placeOnFilm(placements, sentences, 20);
  const foot = placeOnFilm([placements[0]], sentences, 20)[0];
  /* "foot" starts at 7 + 4×0.4 = 8.6 s: the clip 0.15 s before it, the clip's last 4 s (from 6) */
  assert.equal(foot.at, 8.45);
  assert.equal(foot.from, 6);
  assert.equal(foot.length, 4);
  /* the robot still: not before 1.5 s */
  assert.equal(placed.find((p) => p.path === 'assets/robot.jpg').at, 1.5);
  /* the printer still (from "So", 6.85 s) and the foot clip on the same line: one after the other, the foot starting as
     the printer ends (moved a little), never on top of it */
  const [printer, after] = placed.filter((p) => p.path === 'assets/printer.jpg' || p.path === 'assets/foot.mp4');
  assert.equal(printer.path, 'assets/printer.jpg');
  assert.equal(after.path, 'assets/foot.mp4');
  assert.equal(after.at, round(printer.at + printer.length));
  /* a line the cut removed: its clip not placed */
  assert.ok(!placed.some((p) => p.path === 'assets/gone.jpg'));
});

test('the B-roll track sits above the talking head; placed again it replaces its own clips and keeps one moved by hand', () => {
  const film = { tracks: [
    { clips: [{ src: 'assets/talk.mp4#t=0,20', id: 'talk', at: 0, time: [0, 20] }] },
    { clips: [{ src: 'assets/talk.mp4', id: 'talk-a', sound: true, at: 0, time: [0, 20] }] },
  ] };
  const first = withArrangement(film, [{ path: 'assets/foot.mp4', still: false, at: 8.45, from: 6, length: 4, why: 'shows the foot' }]);
  assert.equal(first.tracks.length, 3);
  const track = first.tracks[0];
  assert.equal(track.attrs[ARRANGE_TRACK], '1');
  const clip = track.clips[0];
  assert.deepEqual([clip.src, clip.at, clip.time, clip.attrs.title, clip.attrs['data-sound-role']], ['assets/foot.mp4', 8.45, [6, 10], 'shows the foot', 'music']);
  /* the person moves it: theirs from then on */
  const moved = structuredClone(first);
  moved.tracks[0].clips[0].at = 12;
  const again = withArrangement(moved, [{ path: 'assets/printer.jpg', still: true, at: 3, from: 0, length: 3, why: '' }]);
  const clips = again.tracks[0].clips;
  assert.deepEqual(clips.map((c) => c.src), ['assets/printer.jpg', 'assets/foot.mp4']);
  assert.equal(clips[1].attrs[ARRANGED], undefined);
  assert.ok(clips[0].attrs[ARRANGED]);
  /* nothing to place and nothing of the person's: no B-roll track */
  assert.equal(withArrangement(first, []).tracks.length, 2);
});

test('B-roll comes in stretches: clips close together play back to back, a clip alone is held long enough to see', () => {
  const placed = stretches([
    { path: 'a.mp4', still: false, duration: 30, at: 10, from: 2, length: 3 },
    { path: 'b.mp4', still: false, duration: 6, at: 16, from: 4, length: 2 },
    { path: 'c.jpg', still: true, duration: 0, at: 40, from: 0, length: 2.5 },
  ], 60);
  /* a plays until b starts (no talking head between them), b runs out of its own clip: it plays from earlier in it */
  assert.equal(placed[0].length, 6);
  assert.equal(placed[1].at + placed[1].length <= 22.001, true);
  assert.ok(placed[1].from + placed[1].length <= 6.001);
  /* c, alone: held for 4 s */
  assert.equal(placed[2].length, 4);
});

test('new proposals keep the chosen openings, gaps, source offsets and short holds', () => {
  const prompt = arrangePrompt(sentences, [], sheets, 'Frame 1080×1920. Captions are visible');
  assert.match(prompt, /Frame 1080×1920/);
  assert.doesNotMatch(prompt, /3 to 8|first 2 seconds|back to back/);
  const answer = parseArrangement(JSON.stringify([
    { clip: 'C1', line: 0, word: 'Today', from: 1, length: .75 },
    { clip: 'C1', line: 0, word: 'robot', from: 1.4, length: 1 },
    { clip: 'C2', line: 0, word: 'robot', length: 1.25, fit: 'contain' },
    { clip: 'C1', line: 1, word: 'foot', from: 8, length: 3 },
  ]), sheets, sentences.length);
  const anchored = answer.placed.map(p => ({ ...p, anchor: sentences[p.line].text }));
  const placed = placeOnFilm(anchored, sentences, 20);
  assert.deepEqual(placed.map(p => [p.at, p.from, p.length]), [[1, 1, .75], [2.6, 0, 1.25], [8.6, 8, 2]]);
  const value = withArrangement({ tracks: [] }, placed);
  assert.deepEqual(value.tracks[0].clips.map(c => c.volume), [0, undefined, 0]);
  assert.match(value.tracks[0].clips[1].style, /contain/);
  assert.deepEqual(withArrangement(value, placed), value);
  value.tracks[0].clips[0].volume = .4;
  const kept = withArrangement(value, placed);
  assert.equal(kept.tracks[0].clips[0].volume, .4);
  assert.equal(kept.tracks[0].clips.length, 3);
  assert.equal(kept.tracks[0].clips[2].at, 8.6);
  assert.equal(kept.tracks[0].clips[2].volume, 0);
  const accepted = [];
  const overlapping = withArrangement(kept, [{ ...placed[1], at: 8.9 }], accepted);
  assert.deepEqual(accepted, []);
  assert.deepEqual(overlapping.tracks[0].clips.map(c => c.at), [1, 8.6]);
});
