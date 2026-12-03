import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ARRANGE_TRACK, ARRANGED, arrangePrompt, parseArrangement, placeOnFilm, withArrangement } from '../arrange.mjs';
import { sentencesOf } from '../sentences.mjs';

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
  /* the printer still (from "So", 6.85 s) overlaps the foot clip on the same line: the earlier one is kept */
  assert.deepEqual(placed.filter((p) => p.path === 'assets/printer.jpg' || p.path === 'assets/foot.mp4').map((p) => p.path), ['assets/printer.jpg']);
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
