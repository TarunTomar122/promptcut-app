import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PROPOSALS_PER_REPLY, learningProposals, withoutLearnMarkers } from '../chat/src/lib/learning-markers.ts';

test('a reply proposes rules by lines of their own, `[[learn: …]]`: at most three, each a rule the app can keep, once', () => {
  const reply = [
    'Done: the captions are lowercase now.',
    '',
    '[[learn: captions always lowercase]]',
    '  [[LEARN:   "keep the laughs"  ]]  ',
    '[[learn: Captions always lowercase]]',
    '[[learn: ]]',
    `[[learn: ${'x'.repeat(301)}]]`,
    'Inline [[learn: not on its own line]] is not one.',
    '[[learn: no music under the intro]]',
    '[[learn: a fourth one]]',
  ].join('\n');
  assert.deepEqual(learningProposals(reply), [
    { index: 0, text: 'captions always lowercase' },
    { index: 1, text: 'keep the laughs' },
    { index: 2, text: 'no music under the intro' },
  ]);
  assert.equal(PROPOSALS_PER_REPLY, 3);
  assert.deepEqual(learningProposals('No rules here. [[learn x]]'), []);
  assert.deepEqual(learningProposals(''), []);
});

test('the marker lines are left out of what the reply shows and copies, also one still being written', () => {
  assert.equal(withoutLearnMarkers('Done.\n\n[[learn: captions always lowercase]]'), 'Done.');
  assert.equal(withoutLearnMarkers('Done.\n\n[[learn: captions al'), 'Done.', 'streaming in');
  assert.equal(withoutLearnMarkers('First.\n[[learn: a]]\n\n\nSecond.'), 'First.\n\nSecond.');
  assert.equal(withoutLearnMarkers('Plain text.'), 'Plain text.');
  assert.equal(withoutLearnMarkers('Inline [[learn: x]] stays as written'), 'Inline [[learn: x]] stays as written');
});
