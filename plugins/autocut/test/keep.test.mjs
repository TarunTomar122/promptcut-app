import { applyMixGain, withoutMixGain } from '../../film/lib/sound-mix.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkJson } from 'promptcut/kernel/json-schema';
import manifest from '../plugin.json' with { type: 'json' };
import { withKept } from '../edit.mjs';
import { cutPlan, planCuts } from '../planner.mjs';

test('cuts brought back stay in the film and are listed as restored', () => {
  const removed = [{ start: 1, end: 1.5, text: 'um', reason: 'filler' }, { start: 4, end: 5, text: 'so so', reason: 'retake' }, { start: 7, end: 7.4, text: '', reason: 'pause' }];
  const plan = cutPlan(10, removed);
  const { kept, ...summary } = plan;
  const prepared = { plan, report: { ...summary, verify: { checked: 3 } } };
  assert.equal(withKept(prepared, undefined), prepared);
  assert.equal(withKept(prepared, []), prepared);
  const next = withKept(prepared, [4.01]);
  assert.deepEqual(next.plan.removed.map((c) => c.start), [1, 7]);
  assert.deepEqual(next.report.restored_cuts.map((c) => c.start), [4]);
  assert.equal(next.report.duration_after, 10 - 0.5 - 0.4);
  assert.equal(next.report.verify.checked, 3);
  assert.equal(withKept(prepared, [3.5]).report.restored_cuts.length, 0, 'a start that matches no cut brings nothing back');
});

test('the same kept interval survives replanning at a tighter pace', () => {
  const words = [
    { start: 0.2, end: 0.5, text: 'Hello' },
    { start: 2, end: 2.2, text: 'there' },
    { start: 3.5, end: 3.8, text: 'friend' },
  ];
  const loose = planCuts(words, 4, { pace: 'loose' });
  const tight = planCuts(words, 4, { pace: 'tight' });
  const [{ start, end }] = loose.removed;
  assert.equal(tight.removed.length, 2);
  assert.ok(Math.abs(tight.removed[0].start - start) > 0.02);
  const restored = withKept({ plan: tight }, [[start, end]]);
  assert.deepEqual(restored.report.restored_cuts, [tight.removed[0]]);
  assert.deepEqual(restored.plan.removed, [tight.removed[1]]);
});

test('a kept interval needs overlap of at least half the shorter interval', () => {
  const cuts = [{ start: 1, end: 2 }, { start: 3, end: 4 }, { start: 5, end: 6 }, { start: 7, end: 8 }];
  const prepared = { plan: cutPlan(10, cuts) };
  const restored = withKept(prepared, [[1.75, 2.25], [3.8, 4.3], [4.6, 5.8], [8, 9]]);
  assert.deepEqual(restored.report.restored_cuts, [cuts[0], cuts[2]]);
  assert.deepEqual(restored.plan.removed, [cuts[1], cuts[3]]);
});

test('both keep schemas accept interval pairs and legacy starts', () => {
  const { actions } = manifest.extensions['dev.promptcut'];
  for (const { input } of [actions.apply, actions.modules]) {
    const args = (keep) => ({ modules: { cuts: { keep } } });
    assert.deepEqual(checkJson(args([[1, 2], 4]), input), []);
    for (const wrong of [[[1]], [[1, 2, 3]], [[1, '2']], [[-1, 2]]]) {
      assert.ok(checkJson(args(wrong), input).length, JSON.stringify(wrong));
    }
  }
});

test("the film's voice edits on Auto Cut's clips are not edits of the cut", async () => {
  const { voiceNeutralFingerprintCheck } = await import('../edit.mjs').then((m) => ({ voiceNeutralFingerprintCheck: m.__fingerprintForTest }));
  if (!voiceNeutralFingerprintCheck) return;
  const film = { clipTag: (clip) => JSON.stringify(clip), withoutMixGain };
  const track = (clips) => ({ tracks: [{ attrs: { 'data-promptcut-owner': 'v' }, clips }] });
  const plain = track([{ id: 'a1', src: 'x.mp4', sound: true }]);
  const voiced = track([{ id: 'a1', src: 'x.mp4', sound: true, attrs: { 'data-voice-edits': '{}' } }]);
  const mixed = track([applyMixGain(voiced.tracks[0].clips[0], { volume: 0.8, duck: [[0, 0.3]] })]);
  assert.equal(voiceNeutralFingerprintCheck(film, mixed, 'v'), voiceNeutralFingerprintCheck(film, plain, 'v'));
  mixed.tracks[0].clips[0].volume = 0.7;
  assert.notEqual(voiceNeutralFingerprintCheck(film, mixed, 'v'), voiceNeutralFingerprintCheck(film, plain, 'v'));
});
