import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyOps, planCutRanges, readVtt, editModelOf, planCutRange, withIds, type EditTrack, type TimelineTrack, type Vtt } from '@promptcut/film/page';
import { cueClipId, cueEditOf, cueOf, withCueBlocks } from './caption-blocks.ts';
import { batchDialogueCaptions, finishDialogueCaptions, planDialogueCaptions, wordsOf } from './dialogue-captions.ts';

const A = 'captions/a.vtt', B = 'captions/b.vtt';
const vtt = (body: string) => withIds(readVtt('WEBVTT\n\n' + body));
const cue = (id: string, from: string, to: string, text: string) => `${id}\n00:00:${from} --> 00:00:${to}\n${text}\n`;
const videoOf = (clips: [string, number, number][]): EditTrack =>
  ({ index: 9, role: 'video', clips: clips.map(([id, s, e]) => ({ id, startMs: s, endMs: e, inMs: s, speed: 1, sourceMs: 60000 })) });

function setup(files: Record<string, Vtt>, video: [string, number, number][] = [['v', 0, 20000]], locked: string[] = []) {
  const get = (src: string) => files[src] ?? null;
  const srcs = Object.keys(files);
  const rows = withCueBlocks(srcs.map((src, i) => ({ lane: `doc-${i}`, role: 'mg', index: i, name: null, kind: 'visual', docIndex: i,
    captions: { src }, blocks: [], ...(locked.includes(src) ? { locked: true } : {}) })) as unknown as TimelineTrack[], get);
  const model = editModelOf(rows);
  model.push(videoOf(video));
  const film = { tracks: [...srcs.map(src => ({ clips: [], captions: { src }, ...(locked.includes(src) ? { locked: true } : {}) })),
    { clips: video.map(([id, s, e]) => ({ id, src: 'v.mp4', at: s / 1000, time: [s / 1000, e / 1000] })) }] };
  const textOf = (id: string) => { const c = cueOf(id); return c ? get(c.src)?.cues.find(x => x.id === c.id)?.text : undefined; };
  /** The whole Transcript cut: the helper, the cut, the caption files written. */
  const cut = (startMs: number, endMs: number, text: string) => {
    const before = JSON.stringify(model);
    const dc = planDialogueCaptions(model, { startMs, endMs, text }, textOf);
    assert.equal(JSON.stringify(model), before, 'the model given is never changed');
    if (dc.problem) return { problem: dc.problem, dc };
    const plan = finishDialogueCaptions(planCutRange(dc.model, { startMs, endMs }), dc.plain);
    const edit = cueEditOf(film as never, plan.ops, get)!;
    const out = (src: string) => (edit.files.find(f => f.src === src)?.next ?? files[src]!).cues.map(c => [c.start, c.end, c.text]);
    return { dc, plan, edit, out };
  };
  return { model, cut, textOf };
}

test('a cut across two plain cues takes the cut words from each, keeps the rest word for word, and no timings are written', () => {
  const files = { [A]: vtt(cue('c1', '01.000', '03.000', 'So we went\nto the park.') + '\n' + cue('c2', '03.000', '05.000', 'It was great, really.') + '\n' + cue('c3', '06.000', '07.000', 'Bye.')) };
  const r = setup(files).cut(2000, 4000, 'to the park. It was');
  assert.equal(r.problem, undefined);
  assert.deepEqual(r.out!(A), [[1, 2, 'So we went'], [2, 3, 'great, really.'], [4, 5, 'Bye.']]);
  assert.equal(JSON.stringify(r.edit!.files).includes('<0'), false, 'plain cues stay plain');
  assert.equal(JSON.stringify(r.edit!.ops).includes('timedText'), false, 'film.html never sees caption text');
  assert.deepEqual([...r.dc.plain].sort(), [cueClipId(A, 'c1'), cueClipId(A, 'c2')]);
});

test('kept line breaks and punctuation survive; a word cut inside one cue goes from the middle', () => {
  const files = { [A]: vtt(cue('c1', '01.000', '05.000', 'We went —\nto the big park, OK?')) };
  const { cut } = setup(files);
  assert.deepEqual(cut(2500, 3500, 'big').out!(A), [[1, 4, 'We went —\nto the park, OK?']]);
  assert.deepEqual(cut(4000, 6000, 'park, ok').out!(A), [[1, 4, 'We went —\nto the big']]);
});

test('an inner cue goes whole; an edge cue that only loses silence keeps its words', () => {
  const files = { [A]: vtt(cue('c1', '01.000', '02.000', 'Hello there.') + '\n' + cue('c2', '02.000', '03.000', 'Um, so') + '\n' + cue('c3', '03.000', '04.000', 'anyway friends.')) };
  const r = setup(files).cut(1950, 3500, 'um so anyway');
  assert.deepEqual(r.dc.plain.size, 1, 'the tail cue reaches only a sliver in');
  assert.deepEqual(r.out!(A), [[1, 1.95, 'Hello there.'], [1.95, 2.45, 'friends.']]);
});

test('the same object back when nothing needs help: word-timed cues, slivers, a cut past every caption', () => {
  const timed = { [A]: vtt(cue('c1', '01.000', '04.000', '<00:00:01.000>We <00:00:02.000>actually <00:00:03.000>left.')) };
  const t = setup(timed);
  const dc = planDialogueCaptions(t.model, { startMs: 1900, endMs: 2900, text: 'actually' }, t.textOf);
  assert.equal(dc.model, t.model);
  assert.equal(dc.problem, undefined);
  assert.deepEqual(t.cut(1900, 2900, 'actually').out!(A), [[1, 3, '<00:00:01.000>We <00:00:02.000>left.']]);
  const plain = setup({ [A]: vtt(cue('c1', '01.000', '02.000', 'Hi.')) });
  assert.equal(planDialogueCaptions(plain.model, { startMs: 1900, endMs: 3000, text: 'yes' }, plain.textOf).model, plain.model);
  assert.equal(planDialogueCaptions(plain.model, { startMs: 5000, endMs: 6000, text: 'later' }, plain.textOf).model, plain.model);
  const plan = planCutRange(plain.model, { startMs: 5000, endMs: 6000 });
  assert.equal(finishDialogueCaptions(plan, new Set()), plan);
});

test('styling, a translation, a rephrase: refused with a reason, nothing changed', () => {
  const styledCue = setup({ [A]: vtt(cue('c1', '01.000', '04.000', '<i>Hello there</i> friend')) });
  assert.match(styledCue.cut(3000, 5000, 'friend').problem!, /styling/);
  const voice = setup({ [A]: vtt(cue('c1', '01.000', '04.000', '<v Sam>Hello there friend')) });
  assert.match(voice.cut(3000, 5000, 'friend').problem!, /styling/);
  const spanish = setup({ [A]: vtt(cue('c1', '01.000', '04.000', 'Fuimos al parque.')) });
  assert.match(spanish.cut(2500, 3500, 'the park').problem!, /doesn’t match.*translation/);
  const reworded = setup({ [A]: vtt(cue('c1', '01.000', '04.000', 'We went to the park.')) });
  assert.match(reworded.cut(1500, 4100, 'we drove to the park').problem!, /doesn’t match/);
});

test('a translation track beside a matching one blocks the cut', () => {
  const files = {
    [A]: vtt(cue('c1', '01.000', '04.000', 'We went to the park.')),
    [B]: vtt(cue('c1', '01.000', '04.000', 'Fuimos al parque.')),
  };
  const r = setup(files).cut(2500, 5000, 'the park');
  assert.match(r.problem!, /Fuimos al parque/);
});

test('repeated words that could be either are refused; a unique reading is not', () => {
  const twice = setup({ [A]: vtt(cue('c1', '01.000', '06.000', 'I really really think so')) });
  assert.match(twice.cut(2500, 3500, 'really').problem!, /repeats words/);
  assert.deepEqual(twice.cut(3500, 4500, 'think').out!(A), [[1, 5, 'I really really so']]);
  /* the same word ends one cue and starts the next: which one was said in the cut? */
  const edge = setup({ [A]: vtt(cue('c1', '01.000', '03.000', 'We said go') + '\n' + cue('c2', '03.300', '05.000', 'go now')) });
  assert.match(edge.cut(2500, 3800, 'go').problem!, /repeats words/);
  assert.deepEqual(edge.cut(2500, 3800, 'go go').out!(A), [[1, 2.5, 'We said'], [2.5, 3.7, 'now']]);
});

test('a cut reaching into a caption beside an uncaptioned pause: matched words go, an unmatched edge is refused', () => {
  const files = { [A]: vtt(cue('c1', '01.000', '03.000', 'Hello world') + '\n' + cue('c2', '06.000', '07.000', 'Later.')) };
  const { cut } = setup(files);
  assert.deepEqual(cut(2000, 5000, 'world nice day').out!(A), [[1, 2, 'Hello'], [3, 4, 'Later.']]);
  assert.match(cut(2000, 5000, 'nice day').problem!, /Can’t tell/);
});

test('a cut across two video clips trims both and the captions with them, in one batch (one undo step)', () => {
  const files = { [A]: vtt(cue('c1', '01.000', '03.000', 'First shot ends here') + '\n' + cue('c2', '03.000', '05.000', 'second shot begins now')) };
  const r = setup(files, [['v1', 0, 3000], ['v2', 3000, 8000]]).cut(2000, 4000, 'ends here second shot');
  assert.deepEqual(r.out!(A), [[1, 2, 'First shot'], [2, 3, 'begins now']]);
  const clipsTouched = new Set(r.edit!.ops.flatMap(op => ('clip' in op ? [op.clip] : 'edits' in op ? op.edits.map(e => e.clip) : [])));
  assert.ok(clipsTouched.has('v1') && clipsTouched.has('v2'));
  assert.ok(Array.isArray(r.plan!.ops), 'one plan, sent as one edit');
});

test('undo: the files given are untouched, so the edit before the cut is what an undo restores', () => {
  const files = { [A]: vtt(cue('c1', '01.000', '04.000', 'Keep this bit, cut that.')) };
  const snapshot = structuredClone(files);
  const r = setup(files).cut(2500, 4500, 'cut that');
  assert.deepEqual(r.out!(A), [[1, 2.5, 'Keep this bit,']]);
  assert.deepEqual(files, snapshot);
});

test('a locked caption track and a cue left too short are not touched / refused', () => {
  const locked = setup({ [A]: vtt(cue('c1', '01.000', '04.000', 'Totally different words')) }, undefined, [A]);
  const dc = planDialogueCaptions(locked.model, { startMs: 2000, endMs: 5000, text: 'nope' }, locked.textOf);
  assert.equal(dc.model, locked.model);
  assert.equal(dc.problem, undefined);
  const short = setup({ [A]: vtt(cue('c1', '01.000', '03.000', 'A big word')) });
  assert.match(short.cut(1050, 4000, 'big word').problem!, /too short/);
});

test('the transcript\'s words compare without case or punctuation', () => {
  assert.deepEqual(wordsOf('  Well, it’s FINE — ok?'), ['well', 'its', 'fine', 'ok']);
});

test('two disjoint removals from the same plain caption and source keep just the selected gaps closed', () => {
  const src = vtt(cue('c1', '00.000', '12.000', 'One um two well three.'));
  const { model, textOf } = setup({ [A]: src }, [['v',0,12000]]);
  const ranges = [{ startMs:2000,endMs:3000,text:'um' }, { startMs:6000,endMs:7000,text:'well' }];
  const dc = batchDialogueCaptions(model, ranges, textOf);
  assert.equal(dc.problem, undefined);
  const plan = finishDialogueCaptions(planCutRanges(dc.model, ranges), dc.plain);
  const film = { tracks:[{clips:[],captions:{src:A}},{clips:[{id:'v',src:'v.mp4',time:[0,12],at:0}]}] };
  const result = cueEditOf(film as never,plan.ops,()=>src)!;
  assert.deepEqual(result.files[0]!.next.cues.map(c => [c.start,c.end,c.text]), [[0,10,'One two three.']]);
  const next = applyOps(film as never,result.ops as never) as unknown as typeof film;
  assert.deepEqual(next.tracks[1]!.clips.map(c => [c.at,c.time]),[[0,[0,2]],[2,[3,6]],[5,[7,12]]]);
  assert.equal(planCutRanges(model,[ranges[0]!,ranges[0]!]).ops.length,0);
  assert.ok(batchDialogueCaptions(model,[ranges[0]!,{...ranges[1]!,text:'um'}],textOf).problem);
});

test('a later cut can touch thirty milliseconds of a rewritten cue safely', () => {
  const src = vtt(cue('c2', '02.270', '04.920', 'It took six months. It took three months.')+'\n'+cue('c3','05.170','06.090','Here is what happened.'));
  const { model, textOf } = setup({ [A]: src });
  const ranges = [{startMs:1930,endMs:3430,text:'It took six months.'},{startMs:4890,endMs:6190,text:'Here is what happened.'}];
  const dc = batchDialogueCaptions(model,ranges,textOf);
  assert.equal(dc.problem,undefined);
  const plan = finishDialogueCaptions(planCutRanges(dc.model,ranges),dc.plain);
  const change = plan.ops.find(op=>op.op==='fields');
  assert.equal(change?.op === 'fields' && change.fields.timedText,'It took three months.');
});

test('implicit WebVTT opening stamps, styled lines and a second cut shifting rewritten words', () => {
  const src = vtt(cue('c1','03.000','08.000','One <00:00:04.000>um <00:00:05.000>two.'));
  const { model, textOf } = setup({ [A]: src });
  const ranges = [{startMs:1000,endMs:2000,text:'something'},{startMs:4000,endMs:5000,text:'um'}];
  const dc = batchDialogueCaptions(model,ranges,textOf);
  assert.equal(dc.problem,undefined);
  const change = planCutRanges(dc.model,ranges).ops.find(op=>op.op==='fields');
  assert.equal(change?.op === 'fields' && change.fields.timedText,'<00:00:02.000>One <00:00:03.000>two.');
  const styled = vtt(cue('c1','03.000','08.000','<00:00:03.000>One <00:00:04.000><i>um</i> <00:00:05.000>two.'));
  assert.ok(setup({[A]:styled}).cut(4000,5000,'um').problem);
});

test('a proposed pause cannot silently delete a caption word or duplicate a rewritten cue', () => {
  for (const text of ['Hello there', 'Hello <00:00:02.300>there', '<i>Hello there</i>']) {
    const {cut}=setup({[A]:vtt(cue('one','01.000','04.000',text))});
    assert.match(cut(1800,2700,'').problem!, /caption/i);
    assert.match(cut(500,4500,'').problem!, /caption/i);
  }
  const {cut}=setup({[A]:vtt(cue('one','01.000','04.000','Hello <00:00:03.000>there'))});
  const r=cut(1800,2700,'');
  assert.equal(r.problem,undefined);
  assert.match(r.out!(A)[0]![2] as string,/Hello <00:00:02.100>there/);
});
