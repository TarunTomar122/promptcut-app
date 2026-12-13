import test from 'node:test';
import assert from 'node:assert/strict';
import { sequenceWarnings, MAX_WARNINGS } from './sequence-warnings.mjs';

const codes = (w) => w.map((x) => x.code);

test('bad input is safe', () => {
  assert.deepEqual(sequenceWarnings(undefined), []);
  assert.deepEqual(sequenceWarnings([null, 3, { file: 'a' }, { file: 'a', start: 5, end: 1 }]), []);
});

test('continuous clips are quiet', () => {
  const w = sequenceWarnings([
    { file: 'a.mp4', start: 0, end: 2000, text: 'hello there everyone and welcome' },
    { file: 'a.mp4', start: 2020, end: 4000, text: 'today we build a thing' },
    { file: 'b.mp4', start: 0, end: 1000 },
  ]);
  assert.deepEqual(w, []);
});

test('duplicate footage is flagged with 1-based lines', () => {
  const w = sequenceWarnings([
    { file: 'a.mp4', start: 0, end: 2000 },
    { file: 'b.mp4', start: 0, end: 1000 },
    { file: 'a.mp4', start: 500, end: 2000 },
  ]);
  assert.deepEqual(codes(w), ['duplicate-footage']);
  assert.match(w[0].message, /Lines 1 and 3/);
  assert.match(w[0].message, /a\.mp4/);
});

test('deliberate repeats are not called repeats', () => {
  const w = sequenceWarnings([
    { file: 'a.mp4', start: 0, end: 2000, intentionalRepeat: true },
    { file: 'b.mp4', start: 0, end: 1000 },
    { file: 'a.mp4', start: 0, end: 2000 },
  ]);
  assert.deepEqual(w, []);
});

test('same sentence from two takes', () => {
  const w = sequenceWarnings([
    { file: 'a.mp4', start: 0, end: 2000, text: 'This app saves you hours every week.' },
    { file: 'b.mp4', start: 0, end: 1000 },
    { file: 'a.mp4', start: 9000, end: 11000, text: 'this app saves you hours every week' },
  ]);
  assert.deepEqual(codes(w), ['repeated-quote']);
  assert.match(w[0].message, /Lines 1 and 3/);
});

test('number change is called out without picking a side', () => {
  const w = sequenceWarnings([
    { file: 'a.mp4', start: 0, end: 2000, text: 'it costs 49 dollars a month for the pro plan' },
    { file: 'b.mp4', start: 0, end: 1000 },
    { file: 'a.mp4', start: 9000, end: 11000, text: 'it costs 19 dollars a month for the pro plan' },
  ]);
  assert.deepEqual(codes(w), ['near-repeated-quote']);
  assert.match(w[0].message, /numbers/);
  assert.doesNotMatch(w[0].message, /correct|should use|better/i);
});

test('negation change is called out', () => {
  const w = sequenceWarnings([
    { file: 'a.mp4', start: 0, end: 2000, text: 'you do need an account to start using it today' },
    { file: 'b.mp4', start: 0, end: 1000 },
    { file: 'c.mp4', start: 0, end: 2000, text: "you don't need an account to start using it today" },
  ]);
  assert.deepEqual(codes(w), ['near-repeated-quote']);
  assert.match(w[0].message, /negation/);
});

test('different sentences and filenames are not quotes', () => {
  const w = sequenceWarnings([
    { file: 'clips/intro_take_01.mov', start: 0, end: 2000, text: 'intro_take_01.mov' },
    { file: 'b.mp4', start: 0, end: 1000, text: 'clips/intro_take_01.mov' },
    { file: 'c.mp4', start: 0, end: 2000, text: 'the weather was lovely in the park' },
    { file: 'd.mp4', start: 0, end: 2000, text: 'my code finally compiled after three days' },
  ]);
  assert.deepEqual(w, []);
});

test('jump cut flagged; full shot covering 100ms both sides hides it', () => {
  const base = [
    { file: 'a.mp4', start: 0, end: 2000 },
    { file: 'a.mp4', start: 5000, end: 7000 },
  ];
  const w = sequenceWarnings(base);
  assert.deepEqual(codes(w), ['jump-cut']);
  assert.match(w[0].message, /line 1 to line 2/);
  assert.match(w[0].message, /skips 3\.0 s/);

  // cutaway on line 1 starting 300ms before its end, 600ms long -> covers -300..+300
  const hidden = sequenceWarnings([{ ...base[0], cutaway: { start: 0, end: 600, offset: 1700 } }, base[1]]);
  assert.deepEqual(hidden, []);

  // bridge: cutaway on line 2 with negative offset
  const bridge = sequenceWarnings([base[0], { ...base[1], cutaway: { start: 0, end: 400, offset: -200 } }]);
  assert.deepEqual(bridge, []);

  // only 50ms before the cut: not enough
  const thin = sequenceWarnings([base[0], { ...base[1], cutaway: { start: 0, end: 400, offset: -50 } }]);
  assert.deepEqual(codes(thin), ['jump-cut']);

  // inset does not hide
  const inset = sequenceWarnings([{ ...base[0], cutaway: { start: 0, end: 600, offset: 1700, inset: true } }, base[1]]);
  assert.deepEqual(codes(inset), ['jump-cut']);

  // two shots meeting at the cut together cover it
  const joined = sequenceWarnings([
    { ...base[0], cutaway: { start: 0, end: 300, offset: 1700 } },
    { ...base[1], cutaway: { start: 0, end: 300, offset: 0 } },
  ]);
  assert.deepEqual(joined, []);
});

test('backward jump and audio-only lines', () => {
  const back = sequenceWarnings([
    { file: 'a.mp4', start: 3000, end: 4000 },
    { file: 'a.mp4', start: 1000, end: 2000 },
  ]);
  assert.deepEqual(codes(back), ['jump-cut']);
  assert.match(back[0].message, /goes back/);
  const audio = sequenceWarnings([
    { file: 'a.mp4', start: 0, end: 1000, picture: false },
    { file: 'a.mp4', start: 5000, end: 6000 },
  ]);
  assert.deepEqual(audio, []);
});

test('capped and deterministic', () => {
  const lines = [];
  for (let i = 0; i < 60; i++) lines.push({ file: 'a.mp4', start: i * 10000, end: i * 10000 + 1000 });
  const w = sequenceWarnings(lines);
  assert.equal(w.length, MAX_WARNINGS);
  assert.deepEqual(w, sequenceWarnings(lines));
  for (const x of w) assert.equal(typeof x.message, 'string');
});

test('actual quoted takes are checked even on short number corrections', () => {
  const w = sequenceWarnings(['six', 'three'].map((n,i) => ({
    file:i+'.wav', start:0,end:1500,quoted:true,picture:false,text:'It took '+n+' months.'
  })));
  assert.deepEqual(codes(w), ['near-repeated-quote']);
  assert.match(w[0].message,/numbers/);
});

test('different lists and numbered product names are not a single correction', () => {
  const lines = ['item1 item2 item3 item4','item5 item6 item7 item8','1 2 3 4','5 6 7 8']
    .map((text,i) => ({file:i+'.mp4',start:0,end:1000,text}));
  assert.deepEqual(sequenceWarnings(lines),[]);
});

test('flag stray beginnings of sentences only when a continuous phrase was separated in the edit', () => {
  const a = { file:'talk.mp4', start:0, end:6000, text:'By the evening we had a working demo. The' };
  const b = { file:'talk.mp4', start:6000, end:11000, text:'first thing I noticed was the colour.' };
  const between = { file:'other.mp4', start:0, end:5000, text:'The designers were there.' };
  assert.deepEqual(sequenceWarnings([a,b,between]), []);
  assert.deepEqual(sequenceWarnings([{...a, text:'We had a working demo.'},between,b]), []);
  assert.deepEqual(sequenceWarnings([a,between,{...b, start:6200}]), []);
  const [check] = sequenceWarnings([a,between,b]);
  assert.equal(check.code,'sentence-edge');
  assert.deepEqual(check.lines, [1,3]);
  assert.match(check.message, /“The”/);
});
