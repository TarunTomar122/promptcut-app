import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchScript, type RecordingLines } from './script-match.ts';

const rec = (file: string, ...texts: string[]): RecordingLines =>
  ({ file, status: 'ok', lines: texts.map((text, i) => ({ text, start: i * 5000, end: i * 5000 + 4000 })) });

test('passages come back in script order, each matched to its take even when recorded out of order', () => {
  const files = [rec('a.mp4', 'And that is why we built it.', 'Welcome back to the channel everyone.'), rec('b.mp4', 'Today we are testing the new camera rig.')];
  const { passages, truncated } = matchScript('Welcome back to the channel, everyone! Today we are testing the new camera rig. And that is why we built it.', files);
  assert.equal(truncated, false);
  assert.deepEqual(passages.map(p => [p.status, p.pick?.file, p.pick?.start]), [
    ['matched', 'a.mp4', 5000], ['matched', 'b.mp4', 0], ['matched', 'a.mp4', 0],
  ]);
  assert.ok(passages.every(p => p.confidence >= 0.85 && p.reason === 'ok'));
  assert.deepEqual(passages[0]!.pick!.parts, [{ text: 'Welcome back to the channel everyone.', start: 5000, end: 9000, file: 'a.mp4' }]);
});

test('paragraphs and single line breaks both split passages; paragraph index is kept', () => {
  const { passages } = matchScript('First line here\nSecond line here.\n\n  Third one, new paragraph.  ', []);
  assert.deepEqual(passages.map(p => [p.text, p.paragraph, p.status]), [
    ['First line here', 0, 'missing'], ['Second line here.', 0, 'missing'], ['Third one, new paragraph.', 1, 'missing'],
  ]);
  assert.ok(passages.every(p => p.pick === null && p.candidates.length === 0 && p.confidence === 0));
});

test('a take with a changed number is never picked silently, but a clean retake is', () => {
  const only = matchScript('It costs 49 dollars a month.', [rec('a.mp4', 'It costs 59 dollars a month.')]).passages[0]!;
  assert.equal(only.status, 'uncertain');
  assert.equal(only.reason, 'changed');
  assert.equal(only.pick, null);
  assert.deepEqual(only.candidates[0]!.changes, [{ kind: 'number', expected: ['49'], heard: ['59'] }]);

  const both = matchScript('It costs 49 dollars a month.', [rec('a.mp4', 'It costs 59 dollars a month.', 'It costs 49 dollars a month.')]).passages[0]!;
  assert.equal(both.status, 'matched');
  assert.equal(both.pick!.start, 5000);
  assert.equal(both.candidates.length, 2, 'the wrong take stays available to audition');
});

test('number words, digits and thousands separators count as the same number', () => {
  const p = matchScript('We shipped 3 updates to 1,000 users.', [rec('a.mp4', 'We shipped three updates to 1000 users.')]).passages[0]!;
  assert.equal(p.status, 'matched');
});

test('negation flips are flagged, contractions are not', () => {
  const flip = matchScript('You should not export it yet.', [rec('a.mp4', 'You should export it yet.')]).passages[0]!;
  assert.equal(flip.status, 'uncertain');
  assert.deepEqual(flip.candidates[0]!.changes, [{ kind: 'negation', expected: ['not'], heard: [] }]);
  const same = matchScript("I don't think it can't work.", [rec('a.mp4', 'I do not think it cannot work.')]).passages[0]!;
  assert.equal(same.status, 'matched');
  assert.deepEqual(same.pick!.changes, []);
});

test('a changed name is flagged even when the rest is word for word', () => {
  const p = matchScript('Then I called Pedro about the deal.', [rec('a.mp4', 'Then I called Peter about the deal.')]).passages[0]!;
  assert.equal(p.status, 'uncertain');
  assert.equal(p.pick, null);
  assert.equal(p.candidates[0]!.changes[0]!.kind, 'name');
});

test('lower-case transcripts do not trip name checks', () => {
  const p = matchScript('Then I called Pedro about the deal.', [rec('a.mp4', 'then i called pedro about the deal')]).passages[0]!;
  assert.equal(p.status, 'matched');
});

test('fillers are ignored and small spelling differences still match', () => {
  const p = matchScript('Okay, the colour grade looks great now.', [rec('a.mp4', 'Um okay the color grade uh looks great now.')]).passages[0]!;
  assert.equal(p.status, 'matched');
});

test('reworded or partial takes are uncertain; unrelated lines are missing', () => {
  const files = [rec('a.mp4', 'The export finished in under a minute.', 'My cat sleeps on the keyboard all day.')];
  const { passages } = matchScript('The export finished in under a minute on my laptop. Nobody expected the rocket launch.', files);
  assert.equal(passages[0]!.status, 'uncertain');
  assert.equal(passages[0]!.reason, 'wording');
  assert.equal(passages[1]!.status, 'missing');
  assert.equal(passages[1]!.pick, null);
});

test('a long script item spoken across adjacent lines comes back as one take with its parts', () => {
  const files = [rec('a.mp4', 'So the first thing you need to do', 'is open the settings panel', 'and turn on the speech model.', 'Unrelated aside.')];
  const p = matchScript('So the first thing you need to do is open the settings panel and turn on the speech model.', files).passages[0]!;
  assert.equal(p.status, 'matched');
  assert.equal(p.pick!.parts.length, 3);
  assert.deepEqual([p.pick!.start, p.pick!.end], [0, 14000]);
});

test('lines too far apart are not joined into one take', () => {
  const files: RecordingLines[] = [{ file: 'a.mp4', lines: [{ text: 'So the first thing you need to do', start: 0, end: 3000 }, { text: 'is open the settings panel.', start: 60000, end: 63000 }] }];
  const p = matchScript('So the first thing you need to do is open the settings panel.', files).passages[0]!;
  assert.notEqual(p.status, 'matched');
  assert.ok(p.candidates.every(c => c.parts.length === 1));
});

test('two script sentences spoken as one line are joined into one passage', () => {
  const files = [rec('a.mp4', 'This is the intro. It sets up the whole video.')];
  const { passages } = matchScript('This is the intro. It sets up the whole video.', files);
  assert.equal(passages.length, 1);
  assert.equal(passages[0]!.status, 'matched');
  assert.equal(passages[0]!.text, 'This is the intro. It sets up the whole video.');
});

test('abbreviations do not split a sentence', () => {
  const { passages } = matchScript('Dr. Smith reviewed the cut. Then we shipped.', []);
  assert.deepEqual(passages.map(p => p.text), ['Dr. Smith reviewed the cut.', 'Then we shipped.']);
});

test('near-equal takes prefer continuing the previous pick in the same recording, else the latest take', () => {
  const files = [rec('a.mp4', 'Hello and welcome.', 'Let me show you the editor.'), rec('b.mp4', 'Let me show you the editor.'), rec('c.mp4', 'Hello and welcome.')];
  const { passages } = matchScript('Hello and welcome. Let me show you the editor.', files);
  assert.equal(passages[0]!.pick!.file, 'c.mp4', 'latest take of the opener');
  assert.deepEqual(passages[0]!.candidates.map(c => c.file), ['c.mp4', 'a.mp4']);
  const again = matchScript('Hello and welcome. Let me show you the editor.', [files[0]!, files[1]!]).passages;
  assert.equal(again[1]!.pick!.file, 'a.mp4', 'continues from the opener in a.mp4');
});

test('unicode scripts: accents, CJK and full-width forms', () => {
  const files = [rec('jp.mp4', '東京に行きました。'), rec('de.mp4', 'Wir gehen über die Brücke.'), rec('fw.mp4', 'Version 2 is out')];
  const { passages } = matchScript('東京に行きました。\nWir gehen über die Brücke.\nVersion ２ is out', files);
  assert.deepEqual(passages.map(p => [p.status, p.pick?.file]), [['matched', 'jp.mp4'], ['matched', 'de.mp4'], ['matched', 'fw.mp4']]);
  const changed = matchScript('大阪に行きました。', [files[0]!]).passages[0]!;
  assert.notEqual(changed.status, 'matched');
});

test('candidates are bounded and overlapping windows of one take are collapsed', () => {
  const lines = Array.from({ length: 12 }, () => 'We keep recording the same line again.');
  const p = matchScript('We keep recording the same line again.', [rec('a.mp4', ...lines)], { candidates: 3 }).passages[0]!;
  assert.equal(p.candidates.length, 3);
  for (const c of p.candidates) assert.equal(c.parts.length, 1);
  assert.equal(p.pick!.start, 55000, 'latest take wins a tie');
});

test('stays bounded on more than an hour of recordings and a long script', () => {
  const vocab = 'alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar papa quebec romeo sierra tango uniform victor whiskey xray yankee zulu the a and of to in'.split(' ');
  let seed = 7;
  const rand = () => { // mulberry32
    let t = (seed = (seed + 0x6d2b79f5) | 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const sentence = () => 'Now ' + Array.from({ length: 6 + Math.floor(rand() * 10) }, () => vocab[Math.floor(rand() * vocab.length)]).join(' ') + '.';
  const files: RecordingLines[] = Array.from({ length: 20 }, (_, f) => ({
    file: 'f' + f + '.mp4', lines: Array.from({ length: 150 }, (_, i) => ({ text: sentence(), start: i * 1500, end: i * 1500 + 1400 })),
  }));
  const picked = files[3]!.lines.slice(10, 60).map(l => l.text);
  const script = picked.join(' ') + ' ' + Array.from({ length: 450 }, sentence).join(' ');
  const t = performance.now();
  const { passages, truncated } = matchScript(script, files);
  const ms = performance.now() - t;
  assert.equal(truncated, true);
  assert.ok(passages.length <= 400);
  assert.ok(passages.every(p => p.candidates.length <= 5));
  assert.ok(ms < 8000, 'took ' + Math.round(ms) + ' ms');
  const hits = passages.slice(0, 50).filter((p, i) => p.pick?.file === 'f3.mp4' && p.pick.start === files[3]!.lines[10 + i]!.start).length;
  assert.ok(hits >= 45, 'only ' + hits + ' of the real takes matched');
  console.log('# 3000 lines × ' + passages.length + ' passages in ' + Math.round(ms) + ' ms');
});

test('empty and punctuation-only input', () => {
  assert.deepEqual(matchScript('', [rec('a.mp4', 'hi')]).passages, []);
  assert.deepEqual(matchScript(' — … \n\n !!', [rec('a.mp4', 'hi')]).passages, []);
  assert.equal(matchScript('Hello.', [{ file: 'x.mp4', lines: [] }]).passages[0]!.status, 'missing');
});

test('a short sentence stands on its own, ordinary programming words cannot crash a match', () => {
  const { passages } = matchScript('Done. Next we wrote a constructor.', []);
  assert.deepEqual(passages.map(p => p.text), ['Done.', 'Next we wrote a constructor.']);
});

// Word times: each whitespace word gets 400 ms, starting 100 ms into its line.
const timed = (file: string, ...texts: string[]): RecordingLines => ({
  file, status: 'ok', lines: texts.map((text, i) => {
    const start = i * 10000;
    const ws = text.split(/\s+/).filter(Boolean).map((w, k) => ({ text: w, start: start + 100 + k * 400, end: start + 100 + k * 400 + 350 }));
    return { text, start, end: ws.at(-1)!.end + 100, words: ws };
  }),
});
const wordAt = (r: RecordingLines, line: number, k: number) => r.lines[line]!.words![k]!;

test('a false start is cut away with word times and the clean words are picked', () => {
  const r = timed('a.mp4', 'We wanted to, we decided to ship it early because users kept asking.');
  const p = matchScript('We decided to ship it early because users kept asking.', [r]).passages[0]!;
  assert.equal(p.status, 'matched');
  assert.equal(p.pick!.start, wordAt(r, 0, 3).start);
  assert.equal(p.pick!.end, wordAt(r, 0, 12).end);
  assert.equal(p.pick!.text, 'we decided to ship it early because users kept asking.');
  assert.equal(p.pick!.parts.length, 1);
  assert.equal(p.pick!.parts[0]!.words!.length, 10);
  assert.deepEqual(p.pick!.wording, { precision: 'word', omitted: [], substituted: [], extra: [], outside: [], stumble: false });
});

test('without word times a false start is never auto-picked; the outside words are reported', () => {
  const p = matchScript('We decided to ship it early because users kept asking.', [rec('a.mp4', 'We wanted to, we decided to ship it early because users kept asking.')]).passages[0]!;
  assert.equal(p.status, 'uncertain');
  assert.equal(p.reason, 'wording');
  assert.equal(p.pick, null);
  assert.equal(p.candidates[0]!.wording!.precision, 'line');
  assert.deepEqual(p.candidates[0]!.wording!.outside, ['we', 'wanted', 'to']);
});

test('unreliable word times fall back to line precision', () => {
  const r = timed('a.mp4', 'We wanted to, we decided to ship it early because users kept asking.');
  const shuffled = structuredClone(r); shuffled.lines[0]!.words!.reverse();
  const misspelt = structuredClone(r); misspelt.lines[0]!.words![4]!.text = 'determined';
  const far = structuredClone(r); far.lines[0]!.words![2]!.end = 999_999;
  for (const bad of [shuffled, misspelt, far]) {
    const p = matchScript('We decided to ship it early because users kept asking.', [bad]).passages[0]!;
    assert.equal(p.status, 'uncertain');
    assert.equal(p.candidates[0]!.wording!.precision, 'line');
    assert.equal(p.candidates[0]!.start, 0);
  }
});

test('one changed content word is flagged as a change, timed or not', () => {
  const script = 'Our revenue increased a lot after the launch.';
  for (const r of [timed('a.mp4', 'Our revenue decreased a lot after the launch.'), rec('a.mp4', 'Our revenue decreased a lot after the launch.')]) {
    const p = matchScript(script, [r]).passages[0]!;
    assert.equal(p.status, 'uncertain');
    assert.equal(p.reason, 'changed');
    assert.deepEqual(p.candidates[0]!.wording!.substituted, [{ expected: 'increased', heard: 'decreased', near: false }]);
  }
  const close = matchScript('We lost the files.', [timed('a.mp4', 'We lose the files.')]).passages[0]!;
  assert.equal(close.status, 'uncertain');
  assert.deepEqual(close.candidates[0]!.wording!.substituted, [{ expected: 'lost', heard: 'lose', near: true }]);
});

test('omitted words and mid-take stumbles need review even with word times', () => {
  const omitted = matchScript('Open the settings panel and turn on the speech model now.', [timed('a.mp4', 'Open the settings panel and turn on the model now.')]).passages[0]!;
  assert.equal(omitted.status, 'uncertain');
  assert.deepEqual(omitted.candidates[0]!.wording!.omitted, ['speech']);
  const stumble = matchScript('We decided to ship it early because users kept asking.', [timed('a.mp4', 'We decided to ship, ship it early because users kept asking.')]).passages[0]!;
  assert.equal(stumble.status, 'uncertain');
  assert.equal(stumble.reason, 'wording');
  assert.equal(stumble.candidates[0]!.wording!.stumble, true);
  assert.deepEqual(stumble.candidates[0]!.wording!.extra, ['ship']);
});

test('a negation or number in the cut-away false start does not count; one in the take does', () => {
  const r = timed('a.mp4', 'We will not, we will ship it today.');
  const p = matchScript('We will ship it today.', [r]).passages[0]!;
  assert.equal(p.status, 'matched');
  assert.deepEqual(p.pick!.changes, []);
  assert.equal(p.pick!.start, wordAt(r, 0, 3).start);
  const retake = timed('b.mp4', 'It costs 59 dollars a month. Sorry. It costs 49 dollars a month.');
  const q = matchScript('It costs 49 dollars a month.', [retake]).passages[0]!;
  assert.equal(q.status, 'matched');
  assert.equal(q.pick!.start, wordAt(retake, 0, 7).start);
  assert.equal(q.pick!.text, 'It costs 49 dollars a month.');
  const wrong = matchScript('It costs 49 dollars a month.', [timed('c.mp4', 'Okay so here it goes. It costs 59 dollars a month. That is all.')]).passages[0]!;
  assert.equal(wrong.status, 'uncertain');
  assert.equal(wrong.reason, 'changed');
  assert.equal(wrong.candidates[0]!.text, 'It costs 59 dollars a month.');
});

test('word times cut the passage out of long lines and multi-sentence takes', () => {
  const long = timed('a.mp4',
    'Right so before we start I want to mention a couple of things and then so the first thing you need',
    'to do is open the settings panel and after that we can talk about something else entirely okay');
  const p = matchScript('So the first thing you need to do is open the settings panel.', [long]).passages[0]!;
  assert.equal(p.status, 'matched');
  assert.equal(p.pick!.parts.length, 2);
  assert.equal(p.pick!.text, 'so the first thing you need to do is open the settings panel');
  assert.equal(p.pick!.start, wordAt(long, 0, 15).start);
  assert.equal(p.pick!.end, wordAt(long, 1, 6).end);

  const two = timed('b.mp4', 'This is the intro. It sets up the whole video.');
  const { passages } = matchScript('This is the intro. It sets up the whole video.', [two]);
  assert.deepEqual(passages.map(x => [x.status, x.pick?.text]), [['matched', 'This is the intro.'], ['matched', 'It sets up the whole video.']]);
  assert.equal(passages[0]!.pick!.end, wordAt(two, 0, 3).end);
  assert.equal(passages[1]!.pick!.start, wordAt(two, 0, 4).start);
});

test('contractions and locale spellings still pick automatically', () => {
  const r = timed('a.mp4', "Um it is the colour we are using and I have analysed it, it's fine.");
  const p = matchScript("It's the color we're using and I've analyzed it, it is fine.", [r]).passages[0]!;
  assert.equal(p.status, 'matched');
  assert.equal(p.pick!.start, wordAt(r, 0, 1).start, 'leading filler is outside the take');
  const centre = matchScript('Meet me at the theater centre.', [rec('b.mp4', 'Meet me at the theatre center.')]).passages[0]!;
  assert.equal(centre.status, 'matched');
});
