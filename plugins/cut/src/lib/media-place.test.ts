import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyOps } from '@promptcut/film';
import { filmHtml } from '@promptcut/film';
import type { Op } from '@promptcut/film/page';
import { afterCaption, placeMedia, placeExcerpts } from './media-place.ts';
import { factsOfProbe, mediaListingOf, resourceKindOf } from 'promptcut/studio';
import type { EditTrack } from '@promptcut/film/page';

const clip = (id: string, s: number, e: number, link?: string) => ({ id, startMs: s * 1000, endMs: e * 1000, inMs: 0, speed: 1, sourceMs: 60_000, ...(link ? { link } : {}) });
/** Pictures on top, sounds under them, as film.html has them. */
const model = (): EditTrack[] => [
  { index: 0, role: 'mg', clips: [clip('title', 0, 2)] },
  { index: 1, role: 'video', clips: [clip('v1', 0, 4), clip('v2', 4, 8)] },
  { index: 2, role: 'audio', clips: [clip('vo', 0, 3)] },
];
const filmOf = (m: EditTrack[]) => ({ tracks: m.map((t) => ({ clips: t.clips.map((c) => ({ id: c.id, src: t.role === 'audio' ? `${c.id}.mp3` : `${c.id}.mp4`, ...(c.startMs ? { at: c.startMs / 1000 } : {}), time: [0, (c.endMs - c.startMs) / 1000], ...(c.link ? { attrs: { 'data-link': c.link } } : {}) })) })) });
type Out = { tracks: { clips: { id: string; src: string; at?: number; time?: number[] }[] }[] };
const run = (m: EditTrack[], ops: Op[]) => (applyOps(filmOf(m) as never, ops as never) as Out).tracks
  .map((t) => [...t.clips].sort((a, b) => (a.at ?? 0) - (b.at ?? 0)).map((c) => `${c.src}@${c.at ?? 0}${c.time ? `#${c.time.join(',')}` : ''}`));

const video = { path: 'assets/shot.mp4', kind: 'video' as const, durationMs: 3000 };
const sound = { path: 'assets/music/bed.mp3', kind: 'audio' as const, durationMs: 5000 };

test('with no track targeted, a picture goes at the end of the bottom picture track (V1), a sound at the end of a sound track', () => {
  const m = model();
  const plan = placeMedia(m, { file: video, target: null, at: 'end', mode: 'insert' });
  assert.ok(!('error' in plan));
  assert.deepEqual(run(m, plan.ops)[1], ['v1.mp4@0#0,4', 'v2.mp4@4#0,4', 'assets/shot.mp4@8']);
  const heard = placeMedia(m, { file: sound, target: null, at: 'end', mode: 'insert' });
  assert.ok(!('error' in heard));
  assert.deepEqual(run(m, heard.ops)[2], ['vo.mp3@0#0,3', 'assets/music/bed.mp3@3']);
});

test('a song kept as an .mp4 (a sound, no picture) is a sound in the media pane, and lands on a sound track as one', () => {
  /* as Studio lists it before its probe says (by its ending), and after: a sound, with its length */
  const raw = { files: [{ path: 'assets/song.mp4', kind: 'video', size: 1, mtime: 1 }, { path: 'assets/shot.mp4', kind: 'video', size: 1, mtime: 1 }], folders: [], pages: [] };
  const probes: Record<string, { duration: number; width?: number; height?: number; audio: boolean }> = {
    'assets/song.mp4': { duration: 30, audio: true },
    'assets/shot.mp4': { duration: 3, width: 1920, height: 1080, audio: true },
  };
  assert.deepEqual(mediaListingOf(raw).files.map((f) => f.kind), ['video', 'video'], 'not probed yet: as its ending says');
  const files = mediaListingOf(raw, (path) => factsOfProbe(probes[path])).files;
  assert.deepEqual(files.map((f) => f.kind), ['audio', 'video']);
  assert.equal(resourceKindOf('assets/song.mp4', factsOfProbe(probes['assets/song.mp4'])), 'audio', 'a file dropped from the computer, probed');
  const song = files[0]!;
  const m = model();
  /* the playhead at 4 s, V1 targeted: a sound goes to a sound track with room all the same */
  const plan = placeMedia(m, { file: song, target: 1, at: 4000 });
  assert.ok(!('error' in plan));
  assert.equal(plan.track, 2);
  assert.deepEqual(plan.ops[0], { op: 'insert', clip: { src: 'assets/song.mp4', sound: true }, at: 4, track: 2 });
  /* film.html has it as what it is: the file's sound, an <audio> */
  const film = applyOps({ stage: { w: 1920, h: 1080 }, ...filmOf(m) } as never, plan.ops as never);
  assert.match(filmHtml(film as never), /<audio id="song" src="assets\/song\.mp4" at="4"><\/audio>/);
});

test('at the playhead on the targeted track: an insert pushes what follows, an overwrite covers it', () => {
  const m = model();
  const ins = placeMedia(m, { file: video, range: { inMs: 1000, outMs: 2000 }, target: 1, at: 2000, mode: 'insert' });
  assert.ok(!('error' in ins));
  assert.deepEqual(run(m, ins.ops)[1], ['v1.mp4@0#0,2', 'assets/shot.mp4@2#1,2', 'v1.mp4@3#2,4', 'v2.mp4@5#0,4']);
  const over = placeMedia(m, { file: video, range: { inMs: 1000, outMs: 2000 }, target: 1, at: 2000, mode: 'overwrite' });
  assert.ok(!('error' in over));
  assert.deepEqual(run(m, over.ops)[1], ['v1.mp4@0#0,2', 'assets/shot.mp4@2#1,2', 'v1.mp4@3#3,4', 'v2.mp4@4#0,4']);
});

test('a sound aimed at a picture track goes to a sound track with room; a locked target refuses', () => {
  const m = model();
  const plan = placeMedia(m, { file: sound, target: 1, at: 1000, mode: 'insert' });
  assert.ok(!('error' in plan));
  /* the voice-over's track is taken at 1 s: a new sound track under it, nothing pushed */
  assert.deepEqual(plan.track, { insert: 3 });
  const locked = model();
  locked[1]!.locked = true;
  assert.deepEqual(placeMedia(locked, { file: video, target: 1, at: 0, mode: 'insert' }), { error: 'locked' });
  assert.deepEqual(placeMedia(locked, { file: video, target: null, at: 'end', mode: 'insert' }), { error: 'locked' }, 'the bottom picture track is locked');
  assert.deepEqual(placeMedia(m, { file: { path: 'notes.pdf', kind: 'other' as never }, target: null, at: 0, mode: 'insert' }), { error: 'not-clip' });
});

test('a still keeps its own length; a film with no picture track gets one', () => {
  const m: EditTrack[] = [{ index: 0, role: 'audio', clips: [clip('vo', 0, 3)] }];
  const plan = placeMedia(m, { file: { path: 'assets/p.png', kind: 'image' }, range: { inMs: 0, outMs: 900 }, target: null, at: 1000, mode: 'overwrite' });
  assert.ok(!('error' in plan));
  assert.deepEqual(plan.track, { insert: 0 });
  assert.deepEqual(run(m, plan.ops)[0], ['assets/p.png@1#0,4']);
});

test('a sequence of lines is one ripple insertion with no rounding gaps or copied originals', () => {
  const m = model();
  const items = [3125, 100].map(inMs => ({ file: video, range: { inMs, outMs: inMs + 1551 } }));
  const switches = { magnet: true, linkage: false };
  const plan = placeExcerpts(m, items, 2000, switches);
  assert.ok(!('error' in plan));
  assert.equal(plan.durMs, 3102);
  assert.deepEqual(run(m, plan.ops)[1], [
    'v1.mp4@0#0,2', 'assets/shot.mp4@2#3.125,4.676', 'assets/shot.mp4@3.551#0.1,1.651',
    'v1.mp4@5.102#2,4', 'v2.mp4@7.102#0,4',
  ]);
  const beyond = placeExcerpts(m, items, 11000, switches);
  assert.ok(!('error' in beyond));
  assert.equal(beyond.startMs,8000);
  const blank = placeExcerpts([], items, 0, switches);
  assert.ok(!('error' in blank));
  assert.deepEqual(run([], blank.ops), [['assets/shot.mp4@0#3.125,4.676', 'assets/shot.mp4@1.551#0.1,1.651']]);
  m[1]!.locked = true;
  assert.deepEqual(placeExcerpts(m, items, 0, switches), { error: 'locked' });
  items[1]!.range.outMs = 0;
  assert.deepEqual(placeExcerpts([], items, 0, switches), { error: 'not-clip' });
});

test('voiceover excerpts follow one another on a new audio track and leave the picture untouched', () => {
  const m = model();
  const slices = [1100, 4000].map(inMs => ({ file:{path:'assets/talk.wav',kind:'audio' as const}, range:{inMs,outMs:inMs+1500} }));
  const switches = { magnet:true, linkage:true };
  const plan = placeExcerpts(m,slices,1000,switches);
  assert.ok(!('error' in plan));
  const after = run(m, plan.ops);
  assert.deepEqual(after.slice(0,3),[['title.mp4@0#0,2'],['v1.mp4@0#0,4','v2.mp4@4#0,4'],['vo.mp3@0#0,3']]);
  assert.deepEqual(after[3],['assets/talk.wav@1#1.1,2.6','assets/talk.wav@2.5#4,5.5']);
  assert.equal(plan.soundTrack, undefined, 'all voiceover: not the mixed path');
  const odd = placeExcerpts(m,[...slices,{file:{path:'assets/p.png',kind:'image' as const},range:{inMs:0,outMs:500}}],1000,switches);
  assert.deepEqual(odd,{error:'not-clip'}, 'a still is no excerpt');
});

test('camera and voiceover mixed: one insertion, sound on its own track under a blank, pictures resume after it', () => {
  const m = model();
  const talk = { path: 'assets/talk.wav', kind: 'audio' as const };
  const items = [
    { file: video, range: { inMs: 0, outMs: 1000 } },
    { file: talk, range: { inMs: 1100, outMs: 2600 } },
    { file: video, range: { inMs: 2000, outMs: 2750 } },
  ];
  const plan = placeExcerpts(m, items, 2000, { magnet: true, linkage: false });
  assert.ok(!('error' in plan));
  assert.equal(plan.startMs, 2000);
  assert.equal(plan.durMs, 3250);
  assert.equal(plan.track, 1);
  assert.equal(plan.soundTrack, 3);
  const after = run(m, plan.ops);
  /* V1: the first picture, a blank 1.5 s (the voiceover), the second picture, then the edit pushed by 3.25 s */
  assert.deepEqual(after[1], ['v1.mp4@0#0,2', 'assets/shot.mp4@2#0,1', 'assets/shot.mp4@4.5#2,2.75', 'v1.mp4@5.25#2,4', 'v2.mp4@7.25#0,4']);
  assert.deepEqual(after[3], ['assets/talk.wav@3#1.1,2.6']);
  assert.deepEqual(after[0], ['title.mp4@0#0,2'], 'no linkage: other tracks stay');
  assert.deepEqual(after[2], ['vo.mp3@0#0,3']);
  /* two sound passages share the one new track */
  const two = placeExcerpts(m, [items[1]!, items[0]!, items[1]!], 'end', { magnet: true, linkage: false });
  assert.ok(!('error' in two));
  assert.equal(two.startMs, 8000);
  const out = run(m, two.ops);
  assert.equal(out.length, 4);
  assert.deepEqual(out[1]!.slice(2), ['assets/shot.mp4@9.5#0,1']);
  assert.deepEqual(out[3], ['assets/talk.wav@8#1.1,2.6', 'assets/talk.wav@10.5#1.1,2.6']);
  /* locks */
  const locked = model();
  locked[1]!.locked = true;
  assert.deepEqual(placeExcerpts(locked, items, 2000, { magnet: true, linkage: false }), { error: 'locked' });
  /* no picture track yet: picture track made first, sound track under the existing ones */
  const bare: EditTrack[] = [{ index: 0, role: 'audio', clips: [clip('vo', 0, 3)] }];
  const fresh = placeExcerpts(bare, items, 0, { magnet: true, linkage: false });
  assert.ok(!('error' in fresh));
  assert.equal(fresh.soundTrack, 2);
  assert.deepEqual(run(bare, fresh.ops), [['assets/shot.mp4@0#0,1', 'assets/shot.mp4@2.5#2,2.75'], ['vo.mp3@0#0,3'], ['assets/talk.wav@1#1.1,2.6']]);
  /* a bad range anywhere refuses the whole run */
  assert.deepEqual(placeExcerpts(m, [...items, { file: talk, range: { inMs: 5, outMs: 5 } }], 0, { magnet: true, linkage: false }), { error: 'not-clip' });
});

test('a narration with its own picture inserts at end or ripples video, never covering the original', () => {
  const m=model(), switches={magnet:true,linkage:true};
  const items=[{file:{path:'assets/voice.wav',kind:'audio' as const},range:{inMs:100,outMs:1600},
    picture:{file:'assets/demo.mp4',start:200,end:1700}}];
  const plan=placeExcerpts(m,items,'end',switches);
  assert.ok(!('error' in plan));
  const after=run(m,plan.ops);
  assert.deepEqual(after[1],['v1.mp4@0#0,4','v2.mp4@4#0,4','assets/demo.mp4@8#0.2,1.7']);
  assert.deepEqual(after[3],['assets/voice.wav@8#0.1,1.6']);
  const middle=placeExcerpts(m,items,4000,switches);
  assert.ok(!('error' in middle));
  assert.deepEqual(run(m,middle.ops)[1],['v1.mp4@0#0,4','assets/demo.mp4@4#0.2,1.7','v2.mp4@5.5#0,4']);
  m[1]!.locked=true;
  assert.deepEqual(placeExcerpts(m,items,0,switches),{error:'locked'});
});

test('inserting inside a cue follows the exact caption edge through overlapping translations', () => {
  const m = model();
  m.push({index:3,role:'video',captions:true,clips:[clip('cue1',0,1.93),clip('cue2',1.93,3.39)]});
  assert.equal(afterCaption(m,0),undefined);
  assert.equal(afterCaption(m,792),1930);
  const items = [{file:video,range:{inMs:0,outMs:1000}}];
  const switches={magnet:true,linkage:true};
  const plan=placeExcerpts(m,items,792,switches);
  assert.ok(!('error' in plan));
  assert.equal(plan.startMs,1930);
  m.push({index:4,role:'video',captions:true,clips:[clip('cue3',1.1,2.2)]});
  assert.equal(afterCaption(m,792),3390);
  m[3]!.locked=true;
  assert.deepEqual(placeExcerpts(m,items,0,switches),{error:'locked'});
});
