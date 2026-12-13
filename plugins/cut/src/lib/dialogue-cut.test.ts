import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matches, passage, previewWindow, wordIndex, type DialogueLine } from './dialogue-cut.ts';

function line(clipId: string, start: number, text: string): DialogueLine {
  const words = text.split(' ').map((text, i) => ({ text, start: start + i, end: start + i + .9, id: clipId + i }));
  return { clipId, id: clipId, file: clipId + '.mp4', text, start, end: words.at(-1)!.end, words };
}
test('find a line across an edit and select in either direction', () => {
  const { words } = wordIndex([line('a', 0, 'We made it.'), line('b', 3, 'Then we changed it.')]);
  assert.deepEqual(matches(words, 'IT, then'), [{ first: 2, last: 3 }]);
  assert.deepEqual(matches(words, 'we'), [{ first: 0, last: 0 }, { first: 4, last: 4 }]);
  assert.equal(matches(words, '?').length, 0);
  assert.deepEqual(passage(words, 4, 2, 7000), passage(words, 2, 4, 7000));
  assert.deepEqual(passage(words, 4, 2, 7000), {
    startMs: 1950, endMs: 4950, count: 3, text: 'it. Then we', partial: false, overlap: false,
  });
  assert.equal(passage(words, 1, 9, 7000), null);
});
test('respect measured handles only when the adjacent words belong to this clip', () => {
  const { words } = wordIndex([line('a', 0, 'A B C'), line('b', 3, 'D E')]);
  Object.assign(words[1]!.word, { cutBefore: .77, cutAfter: 1.86, partial: true });
  Object.assign(words[2]!.word, { cutAfter: 3.2 });
  const one = passage(words, 1, 1, 5000)!;
  assert.deepEqual([one.startMs, one.endMs, one.partial], [770, 1860, true]);
  assert.equal(passage(words, 1, 2, 5000)?.endMs, 2950);
  assert.equal(passage(words, 0, 4, 4900)?.endMs, 4900);
});
test('report overlaps, including another voice that started before the previous line', () => {
  const { words } = wordIndex([line('a', 1, 'Hello everyone.'), line('b', 1.4, 'Actually, no.')]);
  assert.equal(passage(words, 2, 2, 5000)?.overlap, true);
});
test('when removing a false start keep a short breath on either side instead of leaving both long pauses', () => {
  const { words } = wordIndex([line('s', 0, 'First.'), line('s', 3, 'Oops.'), line('s', 6, 'Last.')]);
  words[0]!.word.cutAfter = 1.1;
  words[1]!.word.cutBefore = 2.8;
  words[1]!.word.cutAfter = 4.1;
  words[2]!.word.cutBefore = 5.8;
  const p = passage(words, 1, 1, 7000)!;
  assert.deepEqual([p.startMs, p.endMs], [1100, 5800]);
});
test('a cut finishes at a short trailing source edge, without touching another line or crossing a long gap', () => {
  const first = line('a',0,'intro flub');
  first.clipStart = 0; first.clipEnd = 2.185;
  const next = line('b',2.5,'keep');
  const get = () => passage(wordIndex([first,next]).words,1,1,4000)!;
  assert.equal(get().endMs,2185);
  first.clipEnd = 2.45;
  assert.equal(get().endMs,2000);
  first.clipEnd = 2.185;
  next.words[0]!.start = 2.1;
  assert.equal(get().endMs,2000);
});
test('preview skips all selected cuts, even from the start of the film', () => {
  const get = (startMs:number,endMs:number) => ({startMs,endMs,count:1,partial:false,overlap:false,text:'hi'});
  const later = get(4500,5200);
  assert.deepEqual(previewWindow([later,get(0,1000),get(1000,2000)],6100),{from:2000,to:6100,skips:[later]});
});
