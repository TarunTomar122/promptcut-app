import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { library } from 'promptcut/plugin-server';
import { ffmpeg } from '../launch/sheet.mjs';
import { speechModelKey } from '../speech.mjs';
import { recording } from '../recordings.mjs';
import { OWNER } from '../state.mjs';
import { placeDialogue, timelineDialogue } from '../timeline-dialogue.mjs';

const film = await library('film');
const hasFfmpeg = (() => {
  try { execFileSync('ffmpeg', ['-version']); return true; }
  catch { return false; }
})();

/** Words of a sentence, each 0.3 s, 0.4 s apart, from `start` source seconds. */
function said(start, sentence) {
  return sentence.split(' ').map((word, i) => ({ word, start: start + i * 0.4, end: start + i * 0.4 + 0.3 }));
}
const source = (duration, ...parts) => ({ status: 'ok', duration, words: parts.flat() });
const heardOf = (entries) => new Map(Object.entries(entries));
const texts = (result) => result.lines.map((line) => line.text);
const codes = (result) => result.warnings.map((w) => w.code);
const talk = source(20, said(0, 'Hello there everyone.'), said(4, 'Today we build a chair.'), said(10, 'First cut the legs.'));

test('trims, speed and placement: timeline seconds with the source seconds they come from', () => {
  const value = { tracks: [{ clips: [{ id: 'a', src: 'talk.mp4', at: 2, time: [4, 6.5], speed: 2 }] }] };
  const result = placeDialogue(film, value, heardOf({ 'talk.mp4': talk }), { rev: 'r1' });
  assert.equal(result.rev, 'r1');
  assert.deepEqual(texts(result), ['Today we build a chair.']);
  const [line] = result.lines;
  assert.equal(line.clipId, 'a');
  assert.equal(line.file, 'talk.mp4');
  assert.equal(line.start, 2);
  assert.equal(line.sourceStart, 4);
  const chair = line.words.at(-1);
  assert.equal(chair.sourceStart, 5.6);
  assert.equal(chair.start, 2 + (5.6 - 4) / 2);
  assert.equal(chair.end, 2 + (5.9 - 4) / 2);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result, 'JSON safe');
});

test('a word cut into by a trim is kept only when most of it is heard, and marked partial', () => {
  const words = [{ word: 'cut', start: 1, end: 1.4 }, { word: 'kept', start: 1.5, end: 1.9 }, { word: 'tail', start: 2.0, end: 2.4 }];
  const value = { tracks: [{ clips: [{ id: 'a', src: 't.mp4', time: [1.3, 2.25] }] }] };
  const result = placeDialogue(film, value, heardOf({ 't.mp4': source(5, words) }));
  const all = result.lines.flatMap((l) => l.words);
  assert.deepEqual(all.map((w) => w.text), ['kept', 'tail']);
  assert.equal(all[1].partial, true);
  assert.equal(all[1].sourceEnd, 2.25);
  assert.ok(!('partial' in all[0]));
});

test('repeats are kept with distinct ids, and ids stay put when clips move, split or change speed', () => {
  const clips = [{ id: 'a', src: 'talk.mp4', at: 0, time: [0, 2] }, { id: 'b', src: 'talk.mp4', at: 3, time: [0, 2] }];
  const first = placeDialogue(film, { tracks: [{ clips }] }, heardOf({ 'talk.mp4': talk }));
  assert.deepEqual(texts(first), ['Hello there everyone.', 'Hello there everyone.']);
  const [a, b] = first.lines;
  assert.ok(b.words[0].id.endsWith('~2') && b.words[0].id.startsWith(a.words[0].id));
  assert.equal(new Set(first.lines.flatMap((l) => l.words.map((w) => w.id))).size, 6);

  const before = placeDialogue(film, { tracks: [{ clips: [{ id: 'x', src: 'talk.mp4', time: [0, 14] }] }] }, heardOf({ 'talk.mp4': talk }));
  // the AI edit: a pause cut out (split in two), moved, the end sped up
  const after = placeDialogue(film, { tracks: [{ clips: [
    { id: 'x', src: 'talk.mp4', at: 1, time: [0, 2] },
    { id: 'x-cut-1', src: 'talk.mp4', at: 3, time: [4, 14], speed: 1.5 },
  ] }] }, heardOf({ 'talk.mp4': talk }));
  const ids = (r) => new Map(r.lines.flatMap((l) => l.words.map((w) => [w.id, w.text])));
  assert.deepEqual([...ids(after)], [...ids(before)], 'the same words keep the same ids');
  assert.deepEqual(after.lines.map((l) => l.clipId), ['x', 'x-cut-1', 'x-cut-1']);
});

test('Auto Cut split sound: heard once, linked to its picture; both on is counted once too', () => {
  const picture = { id: 'v', src: 'talk.mp4', at: 1, time: [4, 9], volume: 0 };
  const sound = { id: 's', src: 'talk.mp4', sound: true, at: 1, time: [4, 9], attrs: { [OWNER]: 'v' } };
  const heard = heardOf({ 'talk.mp4': talk });
  const split = placeDialogue(film, { tracks: [{ clips: [picture] }, { clips: [sound], attrs: { [OWNER]: 'v' } }] }, heard);
  assert.deepEqual(texts(split), ['Today we build a chair.']);
  assert.equal(split.lines[0].clipId, 's');
  assert.equal(split.lines[0].pictureId, 'v');
  assert.deepEqual(codes(split), []);

  const both = placeDialogue(film, { tracks: [{ clips: [{ ...picture, volume: 1 }] }, { clips: [sound] }] }, heard);
  assert.deepEqual(texts(both), ['Today we build a chair.']);
  assert.equal(both.lines[0].clipId, 's');
  assert.deepEqual(codes(both), ['doubled-audio']);

  // the split sound trimmed shorter than its picture: only what is heard
  const shorter = placeDialogue(film, { tracks: [{ clips: [picture] }, { clips: [{ ...sound, time: [4, 5] }] }] }, heard);
  assert.deepEqual(texts(shorter), ['Today we build']);
  assert.equal(shorter.lines[0].pictureId, 'v');
});

test('music, effects and room tone are left out; voice-overs are heard', () => {
  const voice = source(6, said(0, 'This is the narrator.'));
  const song = source(6, said(0, 'la la la love'));
  const value = { tracks: [
    { clips: [{ id: 'vo', src: 'assets/narration.m4a', at: 0 }] },
    { clips: [{ id: 'bed', src: 'assets/background.m4a', at: 0 }], attrs: { 'data-sound-role': 'music' } },
    { clips: [{ id: 'song', src: 'assets/music/track.mp3', at: 0 }] },
    { clips: [{ id: 'hit', src: 'assets/whoosh.wav', at: 0, attrs: { 'data-sfx-id': 'w' } }] },
    { clips: [{ id: 'heard', src: 'assets/unnamed.m4a', at: 0 }] },
  ] };
  const heard = heardOf({ 'assets/narration.m4a': voice, 'assets/background.m4a': song, 'assets/music/track.mp3': song,
    'assets/whoosh.wav': song, 'assets/unnamed.m4a': song });
  const result = placeDialogue(film, value, heard, { roles: new Map([['assets/unnamed.m4a', 'music']]) });
  assert.deepEqual(texts(result), ['This is the narrator.']);
  assert.deepEqual(result.warnings.map((w) => [w.code, w.clipId]),
    [['not-dialogue', 'bed'], ['not-dialogue', 'song'], ['not-dialogue', 'hit'], ['not-dialogue', 'heard']]);
});

test('unsupported and silent cases are skipped and reported, never guessed', () => {
  const value = { tracks: [
    { clips: [
      { id: 'rev', src: 'talk.mp4', at: 0, time: [0, 2], reverse: true },
      { id: 'off', src: 'talk.mp4', at: 0, time: [0, 2], disabled: true },
      { id: 'quiet', src: 'talk.mp4', at: 0, time: [0, 2], volume: 0 },
      { id: 'web', src: 'https://example.com/a.mp4', at: 0, time: [0, 2] },
      { id: 'gone', src: 'gone.mp4', at: 4, time: [0, 2] },
      { id: 'nolength', src: 'broken.mp4', at: 8 },
    ] },
    { clips: [{ id: 'second', src: 'two.m4a', stream: 2, at: 0 }] },
    { clips: [{ id: 'hid', src: 'talk.mp4', at: 0, time: [0, 2] }], hidden: true },
    { clips: [{ id: 'mut', src: 'talk.mp4', at: 0, time: [0, 2] }], muted: true },
    { clips: [{ id: 'nosound', src: 'screen.mp4', at: 10, time: [0, 2] }] },
  ] };
  const heard = heardOf({ 'talk.mp4': talk, 'gone.mp4': { status: 'unavailable', duration: 0, words: [], error: 'missing' },
    'broken.mp4': { status: 'unavailable', duration: 0, words: [] }, 'screen.mp4': { status: 'no-audio', duration: 5, words: [] } });
  const result = placeDialogue(film, value, heard);
  assert.deepEqual(result.lines, []);
  assert.deepEqual(result.warnings.map((w) => [w.code, w.clipId]).sort(),
    [['no-length', 'nolength'], ['not-project-file', 'web'], ['reversed', 'rev'], ['stream', 'second'], ['unheard', 'gone']].sort());
  assert.ok(result.gaps.some((g) => g.reason === 'unheard' && g.start === 4 && g.end === 6), JSON.stringify(result.gaps));
});

test('gaps say whether the quiet is a pause in dialogue, no dialogue at all, or unheard', () => {
  const value = { tracks: [{ clips: [
    { id: 'a', src: 'talk.mp4', at: 0, time: [0, 7] },
    { id: 'b', src: 'talk.mp4', at: 10, time: [10, 12] },
  ] }, { clips: [{ id: 'title', src: 'title.html', at: 0, time: [0, 14] }] }] };
  const result = placeDialogue(film, value, heardOf({ 'talk.mp4': talk }));
  const pauses = result.gaps.map((g) => [g.start, g.end, g.reason]);
  assert.deepEqual(pauses, [[1.1, 4, 'pause'], [5.9, 7, 'pause'], [7, 10, 'no-dialogue'], [11.5, 12, 'pause'], [12, 14, 'no-dialogue']]);
});

test('two cameras of one moment are heard once; other overlapping talk is kept and flagged', () => {
  const camA = source(10, said(1, 'We start right now.'));
  const camB = source(10, said(1.2, 'We start right now.'), said(5, 'Something else entirely.'));
  const value = { tracks: [{ clips: [{ id: 'a', src: 'a.mp4', at: 0, time: [0, 10] }] },
    { clips: [{ id: 'b', src: 'b.mp4', at: 0, time: [0, 10] }] },
    { clips: [{ id: 'c', src: 'c.m4a', at: 4.8, time: [0, 2] }] }] };
  const result = placeDialogue(film, value, heardOf({ 'a.mp4': camA, 'b.mp4': camB, 'c.m4a': source(3, said(0, 'Talking over it.')) }));
  assert.deepEqual(texts(result), ['We start right now.', 'Talking over it.', 'Something else entirely.']);
  assert.deepEqual(codes(result).sort(), ['overlapping-dialogue', 'same-words-twice']);
});

test('a long timeline has no time cap and stays quick', () => {
  const words = [];
  for (let s = 0; s < 3 * 3600; s += 2) words.push({ word: s % 10 === 8 ? 'end.' : 'word', start: s, end: s + 0.4 });
  const clips = [];
  for (let i = 0; i < 400; i++) clips.push({ id: `c${i}`, src: 'long.mp4', at: i * 20, time: [i * 25, i * 25 + 20] });
  const started = performance.now();
  const result = placeDialogue(film, { tracks: [{ clips }] }, heardOf({ 'long.mp4': source(3 * 3600, words) }));
  assert.ok(performance.now() - started < 5000);
  const all = result.lines.flatMap((l) => l.words);
  assert.equal(all.length, 400 * 10);
  assert.equal(result.lines.at(-1).clipId, 'c399');
  assert.equal(all.at(-1).start, 399 * 20 + 19);
  assert.equal(new Set(all.map((w) => w.id)).size, all.length);
});

test('no film is an empty transcript with a reason', async () => {
  const result = await timelineDialogue('/nowhere', { current: { rev: 'x', value: null, doc: null, problems: ['film.html is empty'] } });
  assert.deepEqual(result.lines, []);
  assert.deepEqual(result.warnings, [{ code: 'no-film', message: 'film.html is empty' }]);
});

/* real tiny files: injected transcripts in the shared recording cache stand in for the speech model */
test('from the project: each source heard once through the cache, nothing written to the film', { skip: !hasFfmpeg }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'pc-dialogue-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'assets'));
  const media = (name, seconds, video) => ffmpeg([...(video ? ['-f', 'lavfi', '-i', `color=gray:size=64x36:rate=10:duration=${seconds}`] : []),
    '-f', 'lavfi', '-i', `sine=frequency=220:duration=${seconds}`, ...(video ? ['-map', '0:v', '-map', '1:a', '-c:v', 'libx264', '-preset', 'ultrafast'] : []),
    '-c:a', 'aac', '-ac', '1', '-ar', '16000', '-t', String(seconds), join(root, 'assets', name)]);
  await media('talk.mp4', 6, true);
  await media('vo.m4a', 3, false);
  await media('extra.m4a', 3, false);
  const tracks = [
    { clips: [{ id: 'v1', src: 'assets/talk.mp4', at: 0, time: [0, 2] }, { id: 'v2', src: 'assets/talk.mp4', at: 2, time: [3, 6] }] },
    { clips: [{ id: 'vo', src: 'assets/vo.m4a', at: 5 }, { id: 'bed', src: 'assets/extra.m4a', at: 0 }] },
  ];
  const html = film.filmHtml({ stage: { w: 640, h: 360 }, tracks });
  await writeFile(join(root, 'film.html'), html);
  // talk.mp4: injected into the shared cache, so the model is never asked for it
  const cached = await recording(root, 'assets/talk.mp4');
  await mkdir(cached.dir, { recursive: true });
  await writeFile(join(cached.dir, 'speech.json'), JSON.stringify({ voice: [], model: await speechModelKey(),
    words: [...said(0.2, 'Hi I am Sam.'), ...said(3.1, 'Let us begin [Music] now.')].map(({ word, start, end }) => ({ text: word, start, end })) }));
  const calls = [], steps = [], hears = [];
  const listen = async (pcm) => { calls.push(Math.round(pcm.length / 16_000)); return said(0.1, 'Over to you.').map(({ word, ...w }) => ({ text: word, ...w })); };
  const hear = async (file) => { hears.push(file); return file.includes('extra') ? 'music' : 'voice'; };
  const result = await timelineDialogue(root, { listen, hear, progress: (p) => steps.push(p) });
  assert.deepEqual(texts(result), ['Hi I am Sam.', 'Let us begin now.', 'Over to you.']);
  assert.deepEqual(result.lines.map((l) => [l.clipId, l.start]), [['v1', 0.2], ['v2', 2.1], ['vo', 5.1]]);
  assert.deepEqual(calls, [3], 'only the voice-over is heard; music is never transcribed');
  assert.deepEqual(hears.sort(), ['assets/extra.m4a', 'assets/vo.m4a']);
  assert.deepEqual(codes(result), ['not-dialogue']);
  assert.equal(result.rev, (await film.readProjectFilm(root)).rev);
  assert.ok(steps.some((s) => s.step === 'dialogue'));
  assert.equal(await readFile(join(root, 'film.html'), 'utf8'), html, 'the film is unchanged');
  // asked again: all from cache
  const again = await timelineDialogue(root, { listen, hear });
  assert.deepEqual(calls, [3]);
  assert.deepEqual(again.lines.map((l) => l.words.map((w) => w.id)), result.lines.map((l) => l.words.map((w) => w.id)));
  // only some files
  const some = await timelineDialogue(root, { listen, hear, paths: ['assets/vo.m4a'] });
  assert.deepEqual(texts(some), ['Over to you.']);
  // abort
  const stop = new AbortController();
  stop.abort(new Error('stopped'));
  await assert.rejects(timelineDialogue(root, { signal: stop.signal }), /stopped/);
});

test('a short word at the exact start of the next word is not a duplicate audio track', () => {
  const value = { tracks: [{ clips: [{ id: 'a', src: 'talk.mp4', time: [0, 2] }] }] };
  const words = [{word:'I',start:.1,end:.1}, {word:'had',start:.1,end:.13}, {word:'time.',start:.16,end:.5}];
  const result = placeDialogue(film, value, heardOf({ 'talk.mp4': source(2, words) }));
  assert.deepEqual(texts(result), ['I had time.']);
  assert.deepEqual(codes(result), []);
  assert.equal(new Set(result.lines[0].words.map(w => w.id)).size, 3);
});

test('pause suggestions follow the source clock and stay inside a trimmed clip at double speed', () => {
  const words = said(4, 'Hello world.');
  Object.assign(words[0], {cutBefore: 3.8, cutAfter: 4.33});
  Object.assign(words[1], {cutBefore: 4.33, cutAfter: 5.1});
  const value = {tracks: [{clips: [{id:'a',src:'talk.mp4',at:7,time:[4,5],speed:2}]}]};
  const placed = placeDialogue(film, value, heardOf({'talk.mp4':source(8, words)})).lines[0].words;
  assert.equal(placed[0].cutBefore, undefined);
  assert.equal(placed[0].cutAfter, 7.165);
  assert.equal(placed[1].cutBefore, 7.165);
  assert.equal(placed[1].cutAfter, undefined);
});

test('a zero-duration sentence ending stays with its phrase when the next trim moves away', () => {
  const words = [
    { word: 'working', start: 1.2, end: 1.63 }, { word: 'demo.', start: 2, end: 2 },
    { word: 'We', start: 2, end: 2 }, { word: 'shipped.', start: 2.2, end: 2.7 },
  ];
  const value = { tracks: [{ clips: [
    { id: 'first', src: 'a.mp4', time: [0, 2], at: 0 },
    { id: 'later', src: 'a.mp4', time: [2, 3], at: 22 },
  ] }] };
  const result = placeDialogue(film, value, heardOf({ 'a.mp4': source(3, words) }));
  assert.deepEqual(result.lines.map(l => [l.clipId, l.text]), [['first', 'working demo.'], ['later', 'We shipped.']]);
  assert.equal(result.lines[0].words.at(-1).sourceEnd, 2);
});

test('Transcript reuses current source captions across trims, defers pause analysis and invalidates changed words', { skip: !hasFfmpeg }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'pc-dialogue-vtt-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await ffmpeg(['-f','lavfi','-i','color=gray:size=64x36:rate=10:duration=4',
    '-f','lavfi','-i','sine=frequency=220:duration=4','-af',"volume=0:enable='between(t,0.6,1.8)'",
    '-c:v','libx264','-c:a','aac',join(root,'talk.mp4')]);
  const vtt = 'WEBVTT\n\n00:00:00.100 --> 00:00:02.500\nFirst <00:00:01.850>second.\n\n00:00:03.100 --> 00:00:03.600\nLast.\n';
  await writeFile(join(root,'talk.vtt'), vtt);
  const clips = [{id:'end',src:'talk.mp4',time:[3,4]}, {id:'start',src:'talk.mp4',at:1,time:[0,2.8]}];
  await writeFile(join(root,'film.html'), film.filmHtml({stage:{w:320,h:180},tracks:[{clips}]}));
  let calls = 0;
  const listen = async () => { calls++; return [{text:'Fallback.',start:.2,end:.4}]; };
  const read = (wordsOnly = true) => timelineDialogue(root,{wordsOnly,listen});
  const fast = await read();
  assert.equal(fast.needsPauses,true);
  assert.deepEqual(texts(fast),['Last.', 'First second.']);
  assert.deepEqual(fast.lines.flatMap(l => l.words.map(w=>w.start)),[.1,1.1,2.85]);
  const media = await recording(root,'talk.mp4');
  await assert.rejects(readFile(join(media.dir,'speech.json')), {code:'ENOENT'});
  const measured = await read(false);
  assert.equal(measured.needsPauses,undefined);
  assert.ok(measured.lines[1].words[0].cutAfter < 2);
  assert.deepEqual((await read()).lines, measured.lines);
  await writeFile(join(root,'talk.vtt'),vtt.replace('second.', 'new take.'));
  const changed = await read();
  assert.deepEqual(texts(changed), ['Last.', 'First new take.']);
  assert.equal(changed.needsPauses,true);
  assert.equal(calls,0);
  await writeFile(join(root,'talk.vtt'),vtt.replace('<00:00:01.850>', ''));
  assert.deepEqual(texts(await read()),['Fallback.']);
  assert.equal(calls,1, 'an untimed multiword cue cannot supply safe word edits');
});

test('only sources missing current word timings go to speech recognition', { skip: !hasFfmpeg }, async (t) => {
  const root = await mkdtemp(join(tmpdir(),'pc-dialogue-mixed-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  const vtt = 'WEBVTT\n\n00:00:00.100 --> 00:00:00.800\nSaved <00:00:00.400>words.\n';
  const { utimes } = await import('node:fs/promises');
  const clips = [];
  for (const [i,id] of ['current','stale','missing','outside'].entries()) {
    const src = id+'.mp4';
    await ffmpeg(['-f','lavfi','-i','color=size=64x36:duration=1','-f','lavfi','-i','sine=duration=1','-c:v','libx264','-c:a','aac',join(root,src)]);
    if (id !== 'missing') await writeFile(join(root,id+'.vtt'),id === 'outside' ? vtt.replace('00.800','08.800') : vtt);
    if (id === 'stale') await utimes(join(root,id+'.vtt'),1,1);
    clips.push({id,src,at:i,time:[0,1]});
  }
  await writeFile(join(root,'film.html'),film.filmHtml({stage:{w:320,h:180},tracks:[{clips}]}));
  let calls = 0;
  const report = await timelineDialogue(root,{wordsOnly:true,listen:async()=>{calls++;return [{text:'New.',start:.1,end:.4}];}});
  assert.equal(calls,3);
  assert.deepEqual(texts(report),['Saved words.','New.','New.','New.']);
});
