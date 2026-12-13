import { test as it } from 'node:test';
import assert from 'node:assert/strict';
import {
  freshName, pageFields, propOf, propValue, propsAttr, propsOf, renamedProp, withProp, withPropValue, withPropsReset, withoutProp,
  type ComponentProp,
} from './component-props.ts';

const title: ComponentProp = { name: 'Title', type: 'text', at: '#title' };
const photo: ComponentProp = { name: 'Photo', type: 'image', at: '.picture > img', kind: 'img' };
const logo: ComponentProp = { name: 'Show logo', type: 'boolean', at: '#logo' };
const accent: ComponentProp = { name: 'Accent', type: 'var', var: '--accent' };
const bloom: ComponentProp = { name: 'Bloom', type: 'var', var: '--post-bloom', advanced: true };

it('a clip\'s properties are read from its data-props, anything not one left out', () => {
  const attrs = { 'data-props': JSON.stringify([title, photo, { name: 'Bad', type: 'image', at: '#x' }, { name: 'Title', type: 'text', at: '#again' }, logo, accent, bloom, 'no']) };
  assert.deepEqual(propsOf({ attrs }), [title, photo, logo, accent, bloom]);
  assert.deepEqual(propsOf({ attrs: { 'data-props': '{oops' } }), []);
  assert.deepEqual(propsOf({}), []);
  assert.equal(propsAttr([]), null, 'none left: the attribute goes');
  assert.deepEqual(JSON.parse(propsAttr([title])!), [title]);
});

it('a property is made of one thing once: made again it is replaced, its name kept unique; renamed and removed by name', () => {
  let list = withProp([], title);
  list = withProp(list, { name: 'Title', type: 'text', at: '#subtitle' });
  assert.deepEqual(list.map((p) => p.name), ['Title', 'Title 2']);
  list = withProp(list, { name: 'Headline', type: 'text', at: '#title' });
  assert.deepEqual(list.map((p) => p.name), ['Title 2', 'Headline'], 'the same layer\'s words: one property');
  assert.equal(propOf(list, 'text', { at: '#title' })?.name, 'Headline');
  assert.equal(propOf(list, 'boolean', { at: '#title' }), null, 'its showing is another property');
  assert.deepEqual(renamedProp(list, 'Headline', 'Title 2').map((p) => p.name), ['Title 2', 'Headline'], 'a name taken: as it was');
  assert.deepEqual(renamedProp(list, 'Headline', '  Name ').map((p) => p.name), ['Title 2', 'Name']);
  assert.deepEqual(withoutProp(list, 'Title 2').map((p) => p.name), ['Headline']);
  assert.equal(freshName([title], ''), 'Property');
});

it('each property is filled in as an override, and back at its default leaves none', () => {
  let o = withPropValue(undefined, title, 'Hello') ?? undefined;
  o = withPropValue(o, photo, '../assets/new.png') ?? undefined;
  o = withPropValue(o, logo, false) ?? undefined;
  o = withPropValue(o, accent, '#00ff00') ?? undefined;
  assert.deepEqual(o, [
    { at: '#title', text: 'Hello' },
    { at: '.picture > img', style: { content: 'url("../assets/new.png")' } },
    { at: '#logo', style: { visibility: 'hidden' } },
    { at: ':root', style: { '--accent': '#00ff00' } },
  ]);
  assert.equal(propValue(o, title), 'Hello');
  assert.equal(propValue(o, photo), '../assets/new.png');
  assert.equal(propValue(o, logo), false);
  assert.equal(propValue(o, accent), '#00ff00');
  assert.equal(propValue(withPropValue(o, logo, true) ?? undefined, logo), null, 'shown again: its default');
  /* a move made on the picture is not a property: Reset all leaves it */
  const moved = [...o!, { at: '#other', t: [10, 0] as [number, number] }];
  assert.deepEqual(withPropsReset(moved, [title, photo, logo, accent]), [{ at: '#other', t: [10, 0] }]);
  assert.equal(withPropsReset(o, [title, photo, logo, accent]), null);
});

it('an original page offers independent fields without writing component metadata or mutating the source', () => {
  const controls = {
    vars: [],
    texts: [
      { at: '#topTitle', label: '#topTitle', value: 'First line' },
      { at: '.label', n: 1, label: '', value: 'One' },
      { at: '.label', n: 2, label: '', value: 'Two' },
    ],
    images: [{ at: '#print', label: '#print', src: 'photo.jpg', kind: 'img' as const }],
  };
  const fields = pageFields(controls, { text: 'Text', image: 'Image' });
  assert.deepEqual(fields.map(p => p.name), ['Top title', 'Text', 'Text 2', 'Print']);
  const overrides = withPropValue([], fields[2]!, 'Second');
  assert.equal(propValue(overrides ?? [], fields[1]!), null);
  assert.equal(propValue(overrides ?? [], fields[2]!), 'Second');
  assert.equal(controls.texts[2]?.value, 'Two');
  assert.equal(withPropsReset(overrides ?? [], fields), null);
});

it('discovers design values without claiming the clip clock, internal values or arbitrary CSS', () => {
  const vars = Object.entries({
    '--accent': 'tomato', '--title-font': '"Inter", sans-serif', '--fade-time': '450ms',
    '--clip-length': '5s', '--pc-speed': '1', '--_private': '88px', '--shadow': '1px 4px 9px black',
  }).map(([name, value]) => ({ name, value }));
  const fields = pageFields({ vars, texts: [{ at: '#accent', label: '#accent', value: 'Words' }] },
    { text: 'Text', image: 'Image' }, v => v === 'tomato');
  assert.deepEqual(fields.map(p => p.name), ['Accent', 'Accent 2', 'Title font', 'Fade time']);
  const next = withPropValue(withPropValue([], fields[1]!, '#112233')!, fields[3]!, '120ms');
  assert.equal(propValue(next!, fields[1]!), '#112233');
  assert.equal(propValue(next!, fields[3]!), '120ms');
  assert.equal(withPropsReset(next!, fields), null);
  assert.equal(vars[0]!.value, 'tomato');
});
