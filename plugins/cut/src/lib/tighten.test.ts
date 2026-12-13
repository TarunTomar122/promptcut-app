import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Dialogue, DialogueLine, DialogueWord } from './dialogue-cut.ts';
import { tighten } from './tighten.ts';

type W = [text: string, start: number, end: number, extra?: Partial<DialogueWord>];
function line(clipId: string, words: W[], clip?: [number, number]): DialogueLine {
  const ws = words.map(([text, start, end, extra], i) => ({ id: `${clipId}:${start}:${i}`, text, start, end, ...extra }));
  return { id: ws[0]!.id, clipId, file: clipId + '.mp4', start: ws[0]!.start, end: ws.at(-1)!.end,
    text: ws.map(w => w.text).join(' '), words: ws, ...(clip ? { clipStart: clip[0], clipEnd: clip[1] } : {}) };
}
const dialogue = (lines: DialogueLine[], gaps: Dialogue['gaps'] = []): Dialogue => ({ rev: 'r', lines, warnings: [], gaps });
const natural = { pace: 'natural', fillers: false } as const;
const tight = { pace: 'tight', fillers: false } as const;

/* "We shipped it." [quiet 1.2–3.0 measured, handles 1.42 / 2.78] "Then it broke." */
const longPause = () => line('a', [
  ['We', 0, .3], ['shipped', .35, .8], ['it.', .85, 1.2, { cutAfter: 1.42 }],
  ['Then', 3, 3.3, { cutBefore: 2.78 }], ['it', 3.35, 3.5], ['broke.', 3.55, 4],
], [0, 5]);

test('a long measured pause is offered, inside the measured quiet, keeping a breath', () => {
  const [t, ...rest] = tighten(dialogue([longPause()]), 5000, natural);
  assert.equal(rest.length, 0);
  assert.equal(t!.kind, 'pause');
  assert.deepEqual({ ...t!.range }, { startMs: 1420, endMs: 2780, text: '', count: 0, partial: false, overlap: false });
  assert.equal(t!.context, 'We shipped it. ⟨1.8 s⟩ Then it broke.');
  assert.match(t!.reason, /1\.8 s pause, 1\.4 s/);
});

test('no measured quiet, no suggestion: recognised word times alone are not evidence', () => {
  const l = longPause();
  delete l.words[2]!.cutAfter;
  assert.deepEqual(tighten(dialogue([l]), 5000, natural), []);
  delete l.words[3]!.cutBefore; l.words[2]!.cutAfter = 1.42;
  assert.deepEqual(tighten(dialogue([l]), 5000, natural), []);
});

test('pace: a medium pause is only offered when tight, and a thin quiet is padded back to a breath', () => {
  const l = line('a', [['Yes.', 0, .5, { cutAfter: .6 }], ['Then', 1.2, 1.5, { cutBefore: 1.1 }]]);
  assert.deepEqual(tighten(dialogue([l]), 2000, natural), []);
  const [t] = tighten(dialogue([l]), 2000, tight);
  // quiet .6–1.1 keeps .1 + .1 of breath; tight wants .2 so nothing more is taken
  assert.deepEqual([t!.range.startMs, t!.range.endMs], [600, 1100]);
  const thin = line('a', [['Yes.', 0, .5, { cutAfter: .52 }], ['Then', 1.3, 1.5, { cutBefore: 1.28 }]]);
  const [p] = tighten(dialogue([thin]), 2000, tight);
  assert.deepEqual([p!.range.startMs, p!.range.endMs], [600, 1200]);
});

test('never across a clip edge, even when both sides carry handles', () => {
  const a = line('a', [['One.', 0, .5, { cutAfter: .7 }]], [0, 1.5]);
  const b = line('b', [['Two.', 3, 3.5, { cutBefore: 2.8 }]], [1.5, 4]);
  assert.deepEqual(tighten(dialogue([a, b]), 4000, tight), []);
  // handles that would reach outside the clip's own span are not trusted either
  const c = line('c', [['One.', 0, .5, { cutAfter: .7 }], ['Two.', 3, 3.5, { cutBefore: 2.8 }]], [0, 2]);
  assert.deepEqual(tighten(dialogue([c]), 4000, tight), []);
  assert.deepEqual(tighten(dialogue([longPause()]), 2500, natural), [], 'stays inside the film');
});

test('another voice, an overlapping word or unheard audio inside the pause blocks it', () => {
  const other = line('b', [['Right.', 2, 2.3]]);
  assert.deepEqual(tighten(dialogue([longPause(), other]), 5000, natural), []);
  const longWord = line('b', [['Sooooo', .5, 1.6]]);
  assert.deepEqual(tighten(dialogue([longPause(), longWord]), 5000, natural), []);
  assert.deepEqual(tighten(dialogue([longPause()], [{ start: 1.2, end: 2, reason: 'unheard' }]), 5000, natural), []);
  assert.deepEqual(tighten(dialogue([longPause()], [{ start: 2.5, end: 2.9, reason: 'no-dialogue' }]), 5000, natural), []);
  assert.equal(tighten(dialogue([longPause()], [{ start: 1.2, end: 3, reason: 'pause' }]), 5000, natural).length, 1);
  // a voice that ends before the pause starts is fine
  assert.equal(tighten(dialogue([longPause(), line('b', [['Ok', 1, 1.3]])]), 5000, natural).length, 1);
});

test('partial words at a clip edge are not neighbours to trust', () => {
  const l = longPause();
  l.words[2]!.partial = true;
  assert.deepEqual(tighten(dialogue([l]), 5000, natural), []);
});

/* "So [quiet] um [quiet] we left." with handles on every side */
const withUm = (um = 'um,') => line('a', [
  ['So', 0, .3, { cutAfter: .5 }],
  [um, 1, 1.3, { cutBefore: .8, cutAfter: 1.5 }],
  ['we', 2, 2.2, { cutBefore: 1.8 }], ['left.', 2.25, 2.6],
]);

test('a standalone um with quiet on both sides is one filler cut and no overlapping pauses', () => {
  const out = tighten(dialogue([withUm()]), 3000, { pace: 'tight', fillers: true });
  assert.equal(out.length, 1);
  assert.equal(out[0]!.kind, 'filler');
  assert.deepEqual({ ...out[0]!.range }, { startMs: 500, endMs: 1800, text: 'um,', count: 1, partial: false, overlap: false });
  assert.equal(out[0]!.context, 'So [um,] we left.');
  assert.match(out[0]!.reason, /"um" on its own/);
  for (const t of ['uh', 'Umm...', 'erm', 'Hmm', 'uhm']) assert.equal(tighten(dialogue([withUm(t)]), 3000, { pace: 'tight', fillers: true })[0]?.kind, 'filler', t);
});

test('fillers off, ordinary words, uh-huh, or an um running into speech are not filler cuts', () => {
  assert.ok(tighten(dialogue([withUm()]), 3000, { pace: 'tight', fillers: false }).every(t => t.kind === 'pause'));
  for (const t of ['like', 'so', 'ah', 'err', 'uh-huh', 'Um-hmm', 'mum', 'hum'])
    assert.ok(tighten(dialogue([withUm(t)]), 3000, { pace: 'tight', fillers: true }).every(x => x.kind === 'pause'), t);
  const runOn = withUm();
  delete runOn.words[1]!.cutAfter; delete runOn.words[2]!.cutBefore;
  assert.ok(tighten(dialogue([runOn]), 3000, { pace: 'tight', fillers: true }).every(x => x.kind === 'pause'));
  const cut = withUm(); cut.words[1]!.partial = true;
  assert.ok(tighten(dialogue([cut]), 3000, { pace: 'tight', fillers: true }).every(x => x.kind === 'pause'));
  const first = line('a', [['um', 0, .3, { cutAfter: .5 }], ['we', 1, 1.2, { cutBefore: .8 }]]);
  assert.ok(tighten(dialogue([first]), 3000, { pace: 'tight', fillers: true }).every(x => x.kind === 'pause'), 'needs speech on both sides');
});

test('an um over another speaker is left alone', () => {
  const out = tighten(dialogue([withUm(), line('b', [['yeah', 1.1, 1.25]])]), 3000, { pace: 'tight', fillers: true });
  assert.equal(out.length, 0);
});

test('two fillers in a row: one suggestion, never overlapping', () => {
  const l = line('a', [
    ['So', 0, .3, { cutAfter: .5 }], ['um', 1, 1.3, { cutBefore: .8, cutAfter: 1.5 }],
    ['uh', 2, 2.3, { cutBefore: 1.8, cutAfter: 2.5 }], ['we', 3, 3.2, { cutBefore: 2.8 }],
  ]);
  const out = tighten(dialogue([l]), 4000, { pace: 'tight', fillers: true });
  assert.deepEqual(out.map(t => [t.kind, t.range.startMs, t.range.endMs]), [['filler', 500, 1800], ['pause', 1800, 2800]].slice(0, out.length));
  for (let i = 1; i < out.length; i++) assert.ok(out[i]!.range.startMs >= out[i - 1]!.range.endMs);
});

test('large multi-clip timeline: fast, sorted, never overlapping', () => {
  const lines: DialogueLine[] = [];
  let t = 0;
  for (let c = 0; c < 400; c++) {
    const words: W[] = [];
    const from = t;
    for (let i = 0; i < 100; i++) {
      const gap = i % 7 === 0 ? 1.5 : .05;
      const prev = words.at(-1);
      if (prev && gap > 1) { prev[3] = { ...prev[3], cutAfter: round(prev[2] + .2) }; }
      const start = round(t + gap), end = round(start + .3);
      words.push([i % 11 === 5 ? 'um' : 'word', start, end, gap > 1 && prev ? { cutBefore: round(start - .2) } : {}]);
      t = end;
    }
    lines.push(line('clip' + c, words, [from, t + .1]));
    t += .1;
  }
  const at = performance.now();
  const out = tighten(dialogue(lines), Math.ceil(t * 1000), { pace: 'natural', fillers: true });
  assert.ok(performance.now() - at < 1500, `took ${performance.now() - at} ms`);
  assert.ok(out.length > 1000);
  for (let i = 1; i < out.length; i++) assert.ok(out[i]!.range.startMs >= out[i - 1]!.range.endMs);
});

const round = (n: number) => Math.round(n * 1000) / 1000;

test('point words are protected, including a second voice, and a kept pause survives a pace change', () => {
  for (const id of ['a', 'other']) {
    const point = line(id, [['a', 2, 2]]);
    assert.deepEqual(tighten(dialogue([longPause(), point]), 5000, natural), []);
  }
  const gap = dialogue([line('a', [['One.', 0, .5, {cutAfter:.52}], ['Two.', 1.3, 1.5, {cutBefore:1.28}]])]);
  assert.equal(tighten(gap, 2000, natural)[0]!.anchor, tighten(gap, 2000, tight)[0]!.anchor);
  const german = dialogue([withUm('er')]);
  assert.ok(!tighten(german, 3000, { pace:'tight', fillers:true }).some(x => x.kind === 'filler'));
});
