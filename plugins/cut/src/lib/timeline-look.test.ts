import { test } from 'node:test';
import assert from 'node:assert/strict';

import { autoCutJoins, autoCutJoinTitle, brollBandLabel, repeatedNameLanes, soundElsewhere, trackNames } from './timeline-look.ts';

type Row = Parameters<typeof trackNames>[0][number] & Parameters<typeof autoCutJoins>[0][number];
const row = (lane: string, over: Partial<Row>): Row => ({ lane, role: 'video', kind: 'visual', blocks: [], ...over } as Row);
const clip = (id: string, over: Record<string, unknown>) => ({ id, title: 'sample.mp4', kind: 'video', startMs: 0, endMs: 1000, ...over });

test('tracks are named by what they hold, a second of a kind numbered, an unknown one by its badge', () => {
  const tracks = [
    row('c', { captions: { src: 'captions/a.vtt' }, badge: 'V4', docIndex: 0 }),
    row('b', { badge: 'V3', docIndex: 1, blocks: [clip('x', {})] as never }),
    row('e', { badge: 'V2', docIndex: 2 }),
    row('v', { badge: 'V1', docIndex: 3, main: true }),
    row('a1', { role: 'audio', kind: 'audio', badge: 'A1', docIndex: 4, blocks: [clip('s', { kind: 'voice' })] as never }),
    row('a2', { role: 'audio', kind: 'audio', badge: 'A2', docIndex: 5, blocks: [clip('m', { kind: 'music' })] as never }),
    row('a3', { role: 'audio', kind: 'audio', badge: 'A3', docIndex: 6, blocks: [clip('t', { kind: 'voice' })] as never }),
  ];
  const names = trackNames(tracks);
  assert.deepEqual([...names.entries()].sort(), [
    ['a1', 'Voice'], ['a2', 'Music'], ['a3', 'Voice 2'], ['b', 'B-roll'], ['c', 'Captions'], ['e', 'V2'], ['v', 'Video'],
  ]);
});

test('Auto Cut joins: each later piece of a take where it meets the one before, with what was taken out', () => {
  const H = 'a'.repeat(24);
  const track = row('v', {
    main: true,
    blocks: [
      clip('take', { clipId: 'take', src: 'a.mp4', startMs: 0, endMs: 2000, inMs: 0 }),
      clip('p2', { clipId: `autocut-${H}-v2`, src: 'a.mp4', startMs: 2000, endMs: 3000, inMs: 2400 }),
      clip('other', { clipId: 'other', src: 'b.mp4', startMs: 3000, endMs: 4000, inMs: 0 }),
      clip('p3', { clipId: `autocut-${H}-v3`, src: 'a.mp4', startMs: 4000, endMs: 5000, inMs: 4000 }),
    ] as never,
  });
  const joins = autoCutJoins([track]);
  assert.deepEqual(joins, [{ lane: 'v', ms: 2000, removedMs: 400 }]);
  assert.equal(autoCutJoinTitle(joins[0]!), 'Auto Cut removed 0.4s here');
  assert.equal(autoCutJoinTitle({ lane: 'v', ms: 0, removedMs: null }), 'Auto Cut joined two pieces here');
});

test('a video whose sound plays on a sound track loses its muted mark; one muted on its own keeps it', () => {
  const tracks = [
    row('v', { blocks: [clip('split', { src: 'a.mp4', silent: true }), clip('quiet', { src: 'b.mp4', silent: true, startMs: 1000, endMs: 2000 })] as never }),
    row('s', { role: 'audio', kind: 'audio', blocks: [clip('sound', { kind: 'voice', src: 'a.mp4#track=1' })] as never }),
  ];
  assert.deepEqual([...soundElsewhere(tracks)], ['split']);
});

test('a name every clip of a track repeats is left out; clips that differ keep theirs', () => {
  const same = row('v', { blocks: [clip('1', { src: 'a.mp4#t=0,1' }), clip('2', { src: 'a.mp4#t=2,3' })] as never });
  const mixed = row('w', { blocks: [clip('3', { src: 'a.mp4' }), clip('4', { src: 'b.mp4', title: 'b.mp4' })] as never });
  const alone = row('x', { blocks: [clip('5', { src: 'a.mp4' })] as never });
  assert.deepEqual([...repeatedNameLanes([same, mixed, alone], (b) => b.title)], ['v']);
});

test('a B-roll band says what it is when wide, its name alone when narrow, nothing when it has no room', () => {
  assert.equal(brollBandLabel('Monument Valley drone shot', 400), 'B-roll · Monument Valley drone shot');
  assert.equal(brollBandLabel('Monument Valley drone shot', 120), 'Monument Valley drone shot');
  assert.equal(brollBandLabel('Monument Valley drone shot', 40), null);
  assert.equal(brollBandLabel(undefined, 120), 'B-roll');
  assert.equal(brollBandLabel('', 30), null);
});

test('the editor’s names survive overlapping rows without renumbering the unnamed tracks', () => {
  const tracks = [
    row('plate', { sectionTitle: 'Details', docIndex: 0, role: 'mg' }),
    row('plate#2', { sectionTitle: 'Details', docIndex: 0, role: 'mg' }),
    row('shot', { docIndex: 1, role: 'mg' }),
    row('a1', { sectionTitle: 'Score', docIndex: 2, kind: 'audio' }),
  ];
  const names = trackNames(tracks);
  assert.deepEqual(tracks.map(tr => names.get(tr.lane)), ['Details', 'Details', 'Graphics', 'Score']);
});
