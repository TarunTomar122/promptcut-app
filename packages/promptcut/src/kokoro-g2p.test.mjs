import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalize, pieces, spoken } from './kokoro-g2p.mjs';

const dict = {
  gold: { rocket: 'ɹˈɑkət', land: 'lˈænd', space: 'spˈAs', prompt: 'pɹˈɑmpt', cut: 'kˈʌt', the: 'ði', one: 'wˈʌn', million: 'mˈɪljən', read: { DEFAULT: 'ɹˈid', VBD: 'ɹˈɛd' }, apple: 'ˈæpəl', stop: 'stˈɑp' },
  silver: {},
};
const ph = (text) => spoken(text, dict).map((w) => w.ph).join(' ');

test('numbers, money, percents, ordinals and years are written out as they are said', () => {
  assert.equal(normalize('In 2015'), 'In twenty fifteen');
  assert.equal(normalize('$67 million'), 'sixty-seven dollars million');
  assert.equal(normalize('$4.50'), 'four dollars fifty cents');
  assert.equal(normalize('50% off'), 'fifty percent off');
  assert.equal(normalize('the 3rd time'), 'the third time');
  assert.equal(normalize('1,250 people'), 'one thousand two hundred fifty people');
  assert.equal(normalize('2.5x faster'), 'two point five times faster');
  assert.equal(normalize('2007'), 'two thousand seven');
  assert.equal(normalize('the 1990s'), 'the nineteen nineties');
});

test('words are read by the dictionary, with the rules for what it does not list', () => {
  assert.equal(ph('rockets'), 'ɹˈɑkəts');
  assert.equal(ph('landed'), 'lˈændɪd');
  assert.equal(ph('stopped'), 'stˈɑpt');
  assert.equal(ph('landing'), 'lˈændɪŋ');
  assert.equal(ph('read'), 'ɹˈid');
  assert.equal(ph('Promptcut'), 'pɹˈɑmptkˌʌt');
  assert.equal(ph('SpaceX'), 'spˈAsˈɛks');
  assert.equal(ph('FBI'), 'ˈɛf bˈi ˈI');
  assert.equal(ph('APIs'), 'ˈA pˈi ˈIz');
  assert.equal(ph('the rocket'), 'ðə ɹˈɑkət');
  assert.equal(ph('the apple'), 'ði ˈæpəl');
  assert.ok(ph('zorbly').length > 0, 'a word no rule reaches is guessed from its spelling');
});

test('each word said is told which word as written it is of: 2015 is two said, one shown', () => {
  const said = spoken('In 2015, one rocket.', dict);
  assert.deepEqual(pieces('In 2015, one rocket.'), ['In', '2015,', 'one', 'rocket.']);
  assert.deepEqual(said.map((w) => [w.text, w.piece, Boolean(w.mark)]), [
    ['In', 0, false], ['twenty', 1, false], ['fifteen', 1, false], [',', 1, true], ['one', 2, false], ['rocket', 3, false], ['.', 3, true],
  ]);
});
