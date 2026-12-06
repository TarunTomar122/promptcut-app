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
  assert.equal(withoutLearnMarkers('Done.\n\n[[learn: captions al', { streaming: true }), 'Done.', 'streaming in');
  assert.equal(withoutLearnMarkers('First.\n[[learn: a]]\n\n\nSecond.'), 'First.\n\nSecond.');
  assert.equal(withoutLearnMarkers('Plain text.'), 'Plain text.');
  assert.equal(withoutLearnMarkers('Inline [[learn: x]] stays as written'), 'Inline [[learn: x]] stays as written');
});

test('only marker lines at the reply\'s top level count: not in a fenced code block, nor a quotation; those stay visible', () => {
  const reply = [
    'Here is how you would write one:',
    '```',
    '[[learn: inside a fence]]',
    '```',
    '~~~~md',
    '[[learn: inside a tilde fence]]',
    '```',
    '[[learn: still inside, a shorter other fence does not close it]]',
    '~~~~',
    '> quoting the agent:',
    '> [[learn: inside a quotation]]',
    '',
    '    [[learn: indented four, code]]',
    '',
    '[[learn: keep the laughs]]',
  ].join('\n');
  assert.deepEqual(learningProposals(reply), [{ index: 0, text: 'keep the laughs' }]);
  const shown = withoutLearnMarkers(reply);
  for (const kept of ['inside a fence', 'inside a tilde fence', 'still inside', 'inside a quotation', 'indented four']) assert.ok(shown.includes(kept), kept);
  assert.ok(!shown.includes('keep the laughs'), 'the top-level one is a card, not words');
});

test('while a reply streams in, a last line that may become a marker is held back until it does or proves not to be one', () => {
  for (const partial of ['[', '[[', '[[lea', '[[LEARN', '[[learn:', '[[learn: captions al', '  [[learn: x']) {
    assert.equal(withoutLearnMarkers(`Done.\n${partial}`, { streaming: true }), 'Done.', partial);
  }
  /* proved not to be one: shown at once */
  assert.equal(withoutLearnMarkers('Done.\n[link](x)', { streaming: true }), 'Done.\n[link](x)');
  assert.equal(withoutLearnMarkers('Done.\n[[note]] here', { streaming: true }), 'Done.\n[[note]] here');
  assert.equal(withoutLearnMarkers('Done.\n[[learn: a]] and more', { streaming: true }), 'Done.\n[[learn: a]] and more');
  /* complete: a card */
  assert.equal(withoutLearnMarkers('Done.\n[[learn: a]]', { streaming: true }), 'Done.');
  /* not the last line, or inside a fence: never held back */
  assert.equal(withoutLearnMarkers('Done.\n[[lea\nmore', { streaming: true }), 'Done.\n[[lea\nmore');
  assert.equal(withoutLearnMarkers('```\n[[lea', { streaming: true }), '```\n[[lea');
  /* the reply finished: a partial line is just words */
  assert.equal(withoutLearnMarkers('Done.\n[[lea'), 'Done.\n[[lea');
});

test('only plain paragraph lines count: not a lazy line carrying a quotation on, nor a list item or its lazy line', () => {
  const reply = [
    '> the person said:',
    '[[learn: lazy line of the quotation]]',
    '',
    '- a list item',
    '[[learn: lazy line of the list item]]',
    '',
    '  * an indented item',
    '1. a numbered item',
    '2) another',
    '[[learn: lazy line of a numbered item]]',
    '',
    '[[learn: keep the laughs]]',
  ].join('\n');
  assert.deepEqual(learningProposals(reply), [{ index: 0, text: 'keep the laughs' }]);
  const shown = withoutLearnMarkers(reply);
  for (const kept of ['lazy line of the quotation', 'lazy line of the list item', 'lazy line of a numbered item']) assert.ok(shown.includes(kept), kept);
  assert.ok(!shown.includes('keep the laughs'));
  /* a paragraph's next line is still the paragraph's: it counts */
  assert.deepEqual(learningProposals('Done: lowercase now.\n[[learn: captions always lowercase]]'), [{ index: 0, text: 'captions always lowercase' }]);
  /* while streaming, a partial line carrying a list on is not held back */
  assert.equal(withoutLearnMarkers('- item\n[[lea', { streaming: true }), '- item\n[[lea');
});
