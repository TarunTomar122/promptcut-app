import test from 'node:test';
import assert from 'node:assert/strict';
import { readVtt, writeVtt, vttSeconds, vttTime, cuePlain } from './webvtt.mjs';
import { balanceCaptions } from './balance-captions.mjs';

const REAL36 = `WEBVTT

c1
00:00:00.020 --> 00:00:00.330
By

c2
00:00:00.630 --> 00:00:03.450
positioning <00:00:01.490>my <00:00:01.820>app <00:00:02.340>as <00:00:02.590>something <00:00:03.350>that <00:00:03.400>is

c3
00:00:03.450 --> 00:00:03.940
fitting

c4
00:00:04.060 --> 00:00:06.970
everyone, <00:00:04.560>it <00:00:05.060>stopped <00:00:05.680>fitting <00:00:06.350>anyone <00:00:06.770>at

c5
00:00:06.970 --> 00:00:07.330
all.
`;

const PROPOSAL = `WEBVTT

c1
00:00:00.000 --> 00:00:01.930
I <00:00:00.220>thought <00:00:00.650>this <00:00:00.900>would <00:00:01.280>take <00:00:01.580>a <00:00:01.650>week.

c2
00:00:02.050 --> 00:00:04.110
Then <00:00:02.140>we <00:00:02.290>rebuilt <00:00:02.830>the <00:00:03.130>entire <00:00:03.520>app <00:00:03.750>in <00:00:03.900>one

c3
00:00:04.210 --> 00:00:04.740
weekend.

c4
00:00:04.960 --> 00:00:06.200
It <00:00:05.100>took <00:00:05.410>three <00:00:05.630>months.
`;

/** Every word of plain word-timed cues with its instant, in order. */
function timedWords(cues) {
  return cues.flatMap((c) => {
    const parts = c.text.split(/(<[^<>]*>)/);
    const out = [{ word: parts[0].trim(), t: c.start }];
    for (let i = 1; i < parts.length; i += 2) out.push({ word: parts[i + 1].trim(), t: vttSeconds(parts[i].slice(1, -1)) });
    return out;
  });
}

/** Strict WebVTT, in order, unique ids, words and instants unchanged. */
function assertSound(before, after) {
  assert.deepEqual(timedWords(after), timedWords(before), 'same words, same order, same instants');
  const chars = (cues) => cues.map((c) => cuePlain(c.text)).join('').replace(/\s+/g, '');
  assert.equal(chars(after), chars(before), 'every character and mark kept');
  const ids = after.map((c) => c.id).filter(Boolean);
  assert.equal(new Set(ids).size, ids.length, 'ids unique');
  for (let k = 0; k < after.length; k++) {
    const c = after[k];
    assert.ok(c.end > c.start, `cue ${k} ends after it starts`);
    if (k) assert.ok(c.start >= after[k - 1].end - 1e-9, `cue ${k} does not overlap the one before`);
    for (const m of c.text.matchAll(/<([^<>]*)>/g)) {
      const t = vttSeconds(m[1]);
      assert.ok(t > c.start && t < c.end, `timestamp ${m[1]} inside cue ${vttTime(c.start)}–${vttTime(c.end)}`);
    }
    assert.ok(!/\n/.test(c.text));
  }
  /* written and read back: the same cues */
  const again = readVtt(writeVtt({ header: 'WEBVTT', notes: [], regions: [], styles: [], cues: after })).cues;
  assert.deepEqual(again.map((c) => [c.id, vttTime(c.start), vttTime(c.end), c.text]), after.map((c) => [c.id, vttTime(c.start), vttTime(c.end), c.text]));
}

const plainLines = (cues) => cues.map((c) => cuePlain(c.text));

/** Word-timed cue text from [word, seconds] pairs. */
const cue = (id, words, end, sep = ' ') => ({
  id, start: words[0][1], end, settings: '',
  text: words.map(([w, t], k) => (k ? `${sep}<${vttTime(t)}>${w}` : w)).join(''),
});

test('real cut: no lone By, fitting or all.', () => {
  const before = readVtt(REAL36).cues;
  const after = balanceCaptions(before);
  assert.deepEqual(plainLines(after), [
    'By positioning my app as something',
    'that is fitting everyone,',
    'it stopped fitting anyone at all.',
  ]);
  assertSound(before, after);
  assert.equal(after[0].start, 0.02);
  assert.equal(after[2].end, 7.33);
  /* a new start is the word's own instant */
  assert.equal(vttTime(after[1].start), '00:00:03.350');
  assert.equal(vttTime(after[2].start), '00:00:04.560');
  assert.deepEqual(after.map((c) => c.id), ['c1', 'c2', 'c4']);
});

test('real proposal: weekend. is not alone, good cues kept as they were', () => {
  const before = readVtt(PROPOSAL).cues;
  const after = balanceCaptions(before);
  assert.deepEqual(plainLines(after), [
    'I thought this would take a week.',
    'Then we rebuilt the entire app',
    'in one weekend.',
    'It took three months.',
  ]);
  assertSound(before, after);
  assert.equal(after[0], before[0], 'an unchanged cue is the same object');
  assert.equal(after[3], before[3]);
  assert.equal(after[2].end, 4.74);
  assert.deepEqual(after.map((c) => c.id), ['c1', 'c2', 'c3', 'c4']);
});

test('the input is not changed, and a second pass changes nothing', () => {
  for (const file of [REAL36, PROPOSAL]) {
    const before = readVtt(file).cues;
    const copy = structuredClone(before);
    const once = balanceCaptions(before);
    assert.deepEqual(before, copy);
    assert.deepEqual(balanceCaptions(once), once);
  }
});

test('a long pause is never bridged, even to save a lone word', () => {
  const before = [
    cue('a', [['So', 1], ['we', 1.2], ['shipped', 1.4], ['it.', 1.8]], 2.2),
    cue('b', [['Done.', 3.4]], 3.9), /* 1.2 s of silence before it */
    cue('c', [['Next', 5.5], ['we', 5.7], ['tested', 5.9], ['everything', 6.3]], 7),
  ];
  const after = balanceCaptions(before);
  assert.deepEqual(plainLines(after), ['So we shipped it.', 'Done.', 'Next we tested everything']);
  assertSound(before, after);
});

test('a short pause is a phrase boundary, and a word left alone at a seam joins its phrase', () => {
  const before = [
    cue('a', [['After', 0], ['the', 0.3], ['launch', 0.5]], 0.9),
    cue('b', [['we', 1.3], ['grew', 1.5], ['fast', 1.8], ['and', 2.1]], 2.3),
    cue('c', [['hired.', 2.3]], 2.8),
  ];
  const after = balanceCaptions(before);
  assert.deepEqual(plainLines(after), ['After the launch', 'we grew fast and hired.']);
  assertSound(before, after);
});

test('a single word, or single-word cues only, are left alone', () => {
  const one = [{ id: '1', start: 0, end: 0.4, settings: '', text: 'Hi.' }];
  assert.deepEqual(balanceCaptions(one), one);
  const imported = [
    { id: '1', start: 0, end: 0.4, settings: '', text: 'Yes.' },
    { id: '2', start: 0.5, end: 0.9, settings: '', text: 'No.' },
  ];
  assert.deepEqual(balanceCaptions(imported), imported);
  assert.deepEqual(balanceCaptions([]), []);
});

test('styled, positioned, multi-line and plain imported cues are kept and never joined across', () => {
  const before = [
    cue('w1', [['We', 0], ['made', 0.2], ['it', 0.4]], 0.6),
    { id: 's', start: 0.6, end: 1, settings: '', text: '<i>really</i>' },
    cue('w2', [['work', 1], ['in', 1.2], ['the', 1.3]], 1.5),
    { id: 'p', start: 1.5, end: 2, settings: 'line:10%', text: 'end' },
    { id: 'm', start: 2, end: 3, settings: '', text: 'two\nlines' },
    { id: 'i', start: 3, end: 4, settings: '', text: 'an imported subtitle' },
    { id: 'v', start: 4, end: 5, settings: '', text: '<v Ann>Hello <00:00:04.500>there' },
  ];
  const after = balanceCaptions(before);
  assert.deepEqual(after, before);
});

test('Chinese: no spaces added, particles stay with their word, cells within a phone line', () => {
  const chars = ['我们', '昨天', '终于', '把', '整个', '应用', '重新', '做', '了', '一遍', '，', '然后', '马上', '发布', '了', '。'];
  /* cut by a clip as greedy cues: the last one is a lone 了。 */
  const w = chars.map((c, k) => [c, 10 + k * 0.25]);
  const before = [cue('z1', w.slice(0, 8), 10 + 8 * 0.25, ''), cue('z2', w.slice(8, 14), 10 + 14 * 0.25, ''), cue('z3', w.slice(14), 10 + 16 * 0.25, '')];
  const after = balanceCaptions(before);
  assertSound(before, after);
  for (const c of after) assert.ok(!/\s/.test(cuePlain(c.text)), 'no space put between CJK words');
  for (const c of after) assert.ok(!/^[了，。]/.test(cuePlain(c.text)), `${cuePlain(c.text)} does not start with a particle or mark`);
  assert.ok(after.every((c) => [...cuePlain(c.text)].length <= 16));
  assert.equal(after.map((c) => cuePlain(c.text)).join(''), chars.join(''));
});

test('Spanish, Hindi and Arabic marks end phrases; accents and scripts kept', () => {
  const es = [['Construimos', 0], ['la', 0.5], ['aplicación', 0.7], ['entera', 1.3], ['en', 1.7], ['un', 1.8], ['fin', 1.9], ['de', 2.1], ['semana.', 2.2],
    ['Tardó', 3], ['tres', 3.3], ['meses.', 3.6]];
  const before = [cue('e1', es.slice(0, 8), 2.2), cue('e2', es.slice(8, 9), 2.8), cue('e3', es.slice(9), 4.2)];
  const after = balanceCaptions(before);
  assert.deepEqual(plainLines(after), ['Construimos la aplicación entera', 'en un fin de semana.', 'Tardó tres meses.']);
  assertSound(before, after);

  const hi = [['मैंने', 0], ['सोचा', 0.4], ['एक', 0.8], ['हफ़्ता', 1], ['लगेगा।', 1.4], ['तीन', 2.3], ['महीने', 2.6], ['लगे।', 3]];
  const hiBefore = [cue('h1', hi.slice(0, 4), 1.4), cue('h2', hi.slice(4, 6), 2.6), cue('h3', hi.slice(6), 3.5)];
  const hiAfter = balanceCaptions(hiBefore);
  assert.deepEqual(plainLines(hiAfter), ['मैंने सोचा एक हफ़्ता लगेगा।', 'तीन महीने लगे।']);
  assertSound(hiBefore, hiAfter);

  const ar = [['ظننت', 0], ['أنه', 0.4], ['سيأخذ', 0.7], ['أسبوعا،', 1.1], ['لكنه', 1.8], ['أخذ', 2.1], ['ثلاثة', 2.4], ['أشهر.', 2.8]];
  const arBefore = [cue('a1', ar.slice(0, 3), 1.1), cue('a2', ar.slice(3, 7), 2.8), cue('a3', ar.slice(7), 3.4)];
  const arAfter = balanceCaptions(arBefore);
  assert.deepEqual(plainLines(arAfter), ['ظننت أنه سيأخذ أسبوعا،', 'لكنه أخذ ثلاثة أشهر.']);
  assertSound(arBefore, arAfter);
});

test('many words: every cue fits one line, no lone words, ids unique when cues split', () => {
  const vocab = ['we', 'built', 'the', 'editor', 'so', 'that', 'anyone', 'could', 'cut', 'a', 'video', 'fast,', 'and', 'it', 'worked.'];
  const words = Array.from({ length: 600 }, (_, k) => [vocab[k % vocab.length], (k * 300) / 1000]);
  /* one huge cue (as a bad import of a long clip would be) and greedy 7-word cues after it */
  const before = [cue('big', words.slice(0, 120), 36)];
  for (let k = 120, n = 0; k < words.length; k += 7, n++) before.push(cue(`g${n}`, words.slice(k, k + 7), (Math.min(k + 7, words.length) * 300) / 1000));
  const after = balanceCaptions(before);
  assertSound(before, after);
  for (const c of after) {
    assert.ok(cuePlain(c.text).length <= 42, cuePlain(c.text));
    assert.ok(c.text.includes('<'), `lone word: ${c.text}`);
    assert.ok(c.end - c.start <= 7);
  }
  assert.ok(after.filter((c) => c.id.startsWith('big')).length > 1, 'the big cue split into several, each with its own id');
});

test('times with no hours and equal instants stay valid WebVTT', () => {
  const vtt = `WEBVTT

1
00:01.000 --> 00:01.400
Well

2
00:01.400 --> 00:03.000
it <00:01.900>was <00:01.900>fine <00:02.400>in <00:02.600>the

3
00:03.000 --> 00:03.300
end.
`;
  const before = readVtt(vtt).cues;
  const after = balanceCaptions(before);
  assertSound(before, after);
  assert.deepEqual(plainLines(after), ['Well it was fine in the end.']);
});

test('the next speaker never completes the previous speaker’s caption', () => {
  const cues = readVtt(REAL36).cues;
  const split = balanceCaptions(cues, undefined, [510]);
  assert.equal(split[0].text, 'By');
  assert.ok(!split[1].text.includes('By'));
});
