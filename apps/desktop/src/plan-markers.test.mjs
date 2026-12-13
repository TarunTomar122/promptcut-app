import { test } from 'node:test';
import assert from 'node:assert/strict';
import { learningProposals, withoutLearnMarkers } from '../chat/src/lib/learning-markers.ts';
import { PLAN_STEPS_SHOWN, copiedReply, shownReply, timelinePlan, withoutPlanMarkers, writingPlan } from '../chat/src/lib/plan-markers.ts';

const PLAN = [
  'Here is what I will change:',
  '',
  '[[plan]]',
  '1. Cut the long pause at 0:42',
  '2) Music under the intro, 0:00 to 0:18',
  '- B-roll of the [app](assets/app.png) at 1:05',
  '',
  '[[/plan]]',
  '',
  'Say go ahead and I will start.',
].join('\n');

test('a reply shows its plan as lines between `[[plan]]` and `[[/plan]]`: each step its words, without its own mark', () => {
  assert.deepEqual(timelinePlan(PLAN), { steps: [
    'Cut the long pause at 0:42', 'Music under the intro, 0:00 to 0:18', 'B-roll of the [app](assets/app.png) at 1:05',
  ], closed: true });
  /* any case, up to three spaces in; the first block with a step is the plan */
  assert.deepEqual(timelinePlan('  [[PLAN]]\n1.   Tighten   the cuts\n   [[/Plan]]\n[[plan]]\n1. second\n[[/plan]]'), { steps: ['Tighten the cuts'], closed: true });
  assert.deepEqual(timelinePlan('[[plan]]\n\n[[/plan]]\n[[plan]]\n1. the one with steps\n[[/plan]]'), { steps: ['the one with steps'], closed: true });
  /* none: no block, an empty one, or the marker inside a line */
  for (const reply of ['', 'Done.', '[[plan]]\n[[/plan]]', 'The [[plan]] is inline.', '[[plan]] 1. on its line']) assert.equal(timelinePlan(reply), null, reply);
  /* at most PLAN_STEPS_SHOWN steps on the card */
  const long = `[[plan]]\n${Array.from({ length: 20 }, (_, i) => `${i + 1}. step ${i + 1}`).join('\n')}\n[[/plan]]`;
  assert.equal(timelinePlan(long).steps.length, PLAN_STEPS_SHOWN);
});

test('a plan never closed is read to the reply\'s end once the reply is done, and says it was not closed', () => {
  assert.deepEqual(timelinePlan('Plan:\n\n[[plan]]\n1. Cut at 0:42\n2. Music'), { steps: ['Cut at 0:42', 'Music'], closed: false });
  assert.equal(withoutPlanMarkers('Plan:\n\n[[plan]]\n1. Cut at 0:42\n2. Music'), 'Plan:');
});

test('only an opening line at the reply\'s top level counts: not in a fenced code block, nor a quotation, nor a list item; those stay as written', () => {
  const reply = [
    'How a plan is written:',
    '```',
    '[[plan]]',
    '1. inside a fence',
    '[[/plan]]',
    '```',
    '> [[plan]]',
    '> 1. inside a quotation',
    '> [[/plan]]',
    '',
    '- a list item',
    '[[plan]]',
    '1. lazy line of the list item',
    '[[/plan]]',
    '',
    '    [[plan]]',
    '    1. indented four, code',
  ].join('\n');
  assert.equal(timelinePlan(reply), null);
  assert.equal(withoutPlanMarkers(reply), reply, 'nothing taken out');
  /* and the real one after them still counts */
  const both = `${reply}\n\n[[plan]]\n1. the real step\n[[/plan]]`;
  assert.deepEqual(timelinePlan(both), { steps: ['the real step'], closed: true });
  assert.equal(withoutPlanMarkers(both), reply);
});

test('the block is left out of the words shown, also while it is still being written; copying keeps its steps as a list', () => {
  assert.equal(withoutPlanMarkers(PLAN), 'Here is what I will change:\n\nSay go ahead and I will start.');
  assert.equal(copiedReply(PLAN), [
    'Here is what I will change:', '',
    '1. Cut the long pause at 0:42', '2. Music under the intro, 0:00 to 0:18', '3. B-roll of the [app](assets/app.png) at 1:05', '',
    'Say go ahead and I will start.',
  ].join('\n'));
  /* streaming in: an open block hidden whole, and a last line that may yet open one */
  const lines = PLAN.split('\n');
  for (let n = 3; n <= 7; n += 1) {
    assert.equal(withoutPlanMarkers(lines.slice(0, n).join('\n'), { streaming: true }), 'Here is what I will change:', `${n} lines`);
  }
  for (const partial of ['[', '[[', '[[pl', '[[PLAN', '[[plan]', '  [[plan']) {
    assert.equal(withoutPlanMarkers(`Here.\n${partial}`, { streaming: true }), 'Here.', partial);
  }
  /* proved not to be one: shown at once; done, a partial line is words */
  assert.equal(withoutPlanMarkers('Here.\n[link](x)', { streaming: true }), 'Here.\n[link](x)');
  assert.equal(withoutPlanMarkers('Here.\n[[planned]]', { streaming: true }), 'Here.\n[[planned]]');
  assert.equal(withoutPlanMarkers('Here.\n[[pl'), 'Here.\n[[pl');
  /* while streaming, the copy keeps no steps of an open block */
  assert.equal(withoutPlanMarkers('A\n\n[[plan]]\n1. half', { streaming: true, steps: true }), 'A');
  /* inside a fence never held back */
  assert.equal(withoutPlanMarkers('```\n[[pl', { streaming: true }), '```\n[[pl');
});

test('the words shown leave out both kinds of card: its rules and its plan', () => {
  const reply = `${PLAN}\n\n[[learn: show me a plan for B-roll]]`;
  assert.equal(shownReply(reply), 'Here is what I will change:\n\nSay go ahead and I will start.');
  assert.equal(shownReply('Done.\n\n[[lea', { streaming: true }), 'Done.');
  assert.equal(shownReply('Done.\n\n[[pla', { streaming: true }), 'Done.');
  assert.ok(!copiedReply(reply).includes('[[learn'));
});

test('a reply still writing its plan says so: an opened block not closed yet, at the top level', () => {
  assert.equal(writingPlan('Here is the plan:\n\n[[plan]]'), true);
  assert.equal(writingPlan('Here is the plan:\n\n[[plan]]\n1. Cut the pa'), true);
  assert.equal(writingPlan('Here is the plan:\n\n[[plan]]\n1. Cut\n[[/plan]]'), false, 'closed: the card comes');
  assert.equal(writingPlan('Here is the plan:\n\n[[pl'), false, 'not opened yet');
  assert.equal(writingPlan('```\n[[plan]]\n1. x'), false, 'in a code block');
  assert.equal(writingPlan(''), false);
});

test('a marker indented under a list item after a blank line is the item\'s, not the reply\'s: no plan, no rule', () => {
  const plan = ['Steps:', '', '1. Look at the footage', '', '   [[plan]]', '   1. inside the item', '   [[/plan]]'].join('\n');
  assert.equal(timelinePlan(plan), null);
  assert.equal(withoutPlanMarkers(plan), plan);
  assert.equal(writingPlan('- item\n\n  [[plan]]\n  1. x'), false);
  const learn = ['- keep the laughs', '', '  [[learn: inside the item]]'].join('\n');
  assert.deepEqual(learningProposals(learn), []);
  assert.equal(withoutLearnMarkers(learn), learn);
  /* back at the left edge, the list is over: they count again */
  assert.deepEqual(learningProposals(`${learn}\n\n[[learn: keep the laughs]]`), [{ index: 0, text: 'keep the laughs' }]);
  assert.deepEqual(timelinePlan(`${plan}\n\n[[plan]]\n1. the real one\n[[/plan]]`), { steps: ['the real one'], closed: true });
  /* one space in is not under the item */
  assert.deepEqual(learningProposals('- item\n\n [[learn: one space]]'), [{ index: 0, text: 'one space' }]);
});

test('browser completion messages stay out of streamed, saved and copied replies', () => {
  const status = '::browser-complete{title="Confirmed Studio playback is unmuted"}';
  for (let end = 2; end <= status.length; end++) {
    assert.equal(shownReply('Checking audio.\n' + status.slice(0, end), { streaming: true }), 'Checking audio.');
  }
  assert.equal(shownReply(status), '');
  assert.equal(copiedReply(status + '\nAudio checked.'), 'Audio checked.');
  const example = ['```text', status, '```'].join('\n');
  assert.equal(shownReply(example), example);
});
