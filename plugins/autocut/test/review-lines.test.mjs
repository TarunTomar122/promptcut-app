import assert from 'node:assert/strict';
import { test } from 'node:test';
import { passages } from '../review-lines.mjs';

test('excerpts leave consonant room without taking adjacent words or extending the source', () => {
  const report = passages({ files: [
    { file: 'a.mp4', duration: 3, status: 'ok', words: [
      { word: 'Intro.', start: .01, end: .5 },
      { word: 'We', start: .6, end: .72 },
      { word: 'left.', start: .74, end: 1.25 },
      { word: 'Next', start: 2.5, end: 2.96 },
    ] },
    { file: 'b.mp4', duration: 20, status: 'silent', words: [] },
  ], takes: [] });
  assert.deepEqual(report.files[0].lines[1].words.map(w => w.text), ['We', 'left.']);
  assert.deepEqual(report.files[0].lines.map(({words,...line}) => line), [
    { start: 0, end: 550, text: 'Intro.' },
    { start: 550, end: 1400, text: 'We left.' },
    { start: 2380, end: 3000, text: 'Next' },
  ]);
  assert.deepEqual(report.files[1], { file: 'b.mp4', status: 'silent', lines: [] });
  assert.deepEqual(report.groups, []);
});

test('alternates keep their own file, boundaries and uncertain wording, even within a sentence', () => {
  const files = ['a.mp4', 'b.mp4'].map((file, i) => ({
    file, status: 'ok', duration: 4, words: [
      { word: 'From', start: .22, end: .5 },
      { word: i ? 'twelve' : 'two', start: .56 + i, end: .9 + i },
      { word: 'people', start: 1 + i, end: 1.4 + i },
    ],
  }));
  const takes = [{ confidence: 'unsure', alternatives: files.map(({ file }) => ({ file, words: [1, 2] })) }];
  assert.deepEqual(passages({ files, takes }).groups, [{ confidence: 'unsure', lines: [
    { file: 'a.mp4', start: 530, end: 1550, text: 'two people' },
    { file: 'b.mp4', start: 1440, end: 2550, text: 'twelve people' },
  ] }]);
});

import { speechEdges } from '../rushes-speech.mjs';

test('use a nearby real pause for both sides when ASR trails the speech', () => {
  const words = [{ word: 'Done.', start: .45, end: 1 }, { word: 'Again.', start: 1.04, end: 1.6 }];
  speechEdges(words, [[.62, .98]]);
  assert.equal(words[0].end, 1);
  assert.equal(words[1].start, 1.04);
  const {files} = passages({files: [{file:'a.mp4', duration: 2, words}], takes: []});
  assert.deepEqual(files[0].lines.map(x => [x.start, x.end]), [[330, 800], [800, 1750]]);
});
test('no guessed quiet in continuous speech and no swallowing words across a long pause', () => {
  const words = [{ start: 0, end: 1 }, { start: 1, end: 2 }, { start: 5, end: 6 }];
  speechEdges(words, [[.1, .35], [.98, 1.08], [1.9, 5.1]]);
  assert.equal(words[0].cutAfter, undefined);
  assert.equal(words[1].cutBefore, undefined);
  assert.equal(words[1].cutAfter, 2.12);
  assert.equal(words[2].cutBefore, 4.88);
});
