import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyOps, type Film, type Op } from '@promptcut/film/page';
import { copyFilm, sameJson } from './film-json.ts';

const film = (n = 40): Film => ({
  stage: { w: 1920, h: 1080 },
  tracks: [
    { clips: Array.from({ length: n }, (_, i) => ({ id: `v${i}`, src: `media/a${i % 3}.mp4`, at: i * 2, time: [0, 2], box: { x: 0, y: 0, w: 1920, h: 1080 }, volume: 0.5, overrides: [{ at: 'video', style: { filter: 'contrast(1.1)' } }] })) },
    { clips: [{ id: 't', src: 'text.html', time: [0, 3], attrs: { 'data-props': '[]' }, overrides: [{ fade: [0.2, 0.2] }] }] },
  ],
} as unknown as Film);

test('copyFilm: an equal, unshared copy; the film it came from untouched by an edit of the copy', () => {
  const a = film();
  const before = JSON.stringify(a);
  const b = copyFilm(a);
  assert.deepEqual(b, structuredClone(a));
  assert.notEqual(b.tracks, a.tracks);
  assert.notEqual(b.tracks[0]!.clips[0], a.tracks[0]!.clips[0]);
  const ops = [
    { op: 'set', clip: 'v1', field: 'volume', value: 0.9 },
    { op: 'move', clip: 'v2', at: 50 },
    { op: 'split', clip: 'v3', at: 7, time: [0, 1], restTime: [1, 2] },
    { op: 'remove', clip: 'v4' },
  ] as unknown as Op[];
  const viaCopy = applyOps(copyFilm(a), ops);
  const viaClone = applyOps(structuredClone(a), ops);
  assert.equal(JSON.stringify(viaCopy), JSON.stringify(viaClone));
  assert.equal(JSON.stringify(a), before);
});

test('copyFilm: frozen films copy unfrozen; what is not plain data copies with structuredClone', () => {
  const frozen = Object.freeze({ stage: Object.freeze({ w: 1, h: 1 }), tracks: Object.freeze([]) });
  const c = copyFilm(frozen);
  assert.equal(Object.isFrozen(c) || Object.isFrozen(c.stage) || Object.isFrozen(c.tracks), false);
  const d = new Date(5);
  const odd = copyFilm({ at: d, m: new Map([[1, 2]]) });
  assert.ok(odd.at instanceof Date && odd.at !== d && odd.at.getTime() === 5);
  assert.ok(odd.m instanceof Map && odd.m.get(1) === 2);
  const cyc: Record<string, unknown> = { a: 1 };
  cyc.self = cyc;
  const cc = copyFilm(cyc);
  assert.equal(cc.self, cc);
  const proto = JSON.parse('{"__proto__": {"x": 1}, "y": 2}');
  const pc = copyFilm(proto);
  assert.equal(JSON.stringify(pc), JSON.stringify(proto));
  assert.equal(Object.getPrototypeOf(pc), Object.prototype);
});

test('sameJson agrees with comparing JSON.stringify', () => {
  const cases: Array<[unknown, unknown]> = [
    [{ a: 1, b: 2 }, { b: 2, a: 1 }],
    [{ a: 1, b: undefined }, { a: 1 }],
    [{ a: undefined }, {}],
    [{ a: 1 }, { a: 1, b: undefined, c: () => 1 }],
    [[undefined], [null]],
    [[() => 1], [null]],
    [[NaN], [null]],
    [[Infinity], [-Infinity]],
    [{ x: NaN }, { x: null }],
    [-0, 0],
    [1, '1'],
    [null, undefined],
    [undefined, undefined],
    [[], {}],
    [{}, []],
    [[1, 2], [1, 2, 3]],
    [{ a: [1, { b: 'x' }] }, { a: [1, { b: 'x' }] }],
    [{ a: [1, { b: 'x' }] }, { a: [1, { b: 'y' }] }],
    [{ d: new Date(1) }, { d: '1970-01-01T00:00:00.001Z' }],
    [{ d: new Date(1) }, { d: new Date(1) }],
    [{ t: { toJSON: () => 3 } }, { t: 3 }],
    [true, 'true'],
    [false, 0],
    ['', null],
    [Object.create(null), {}],
  ];
  for (const [a, b] of cases) {
    assert.equal(sameJson(a, b), JSON.stringify(a) === JSON.stringify(b), `${String(JSON.stringify(a))} vs ${String(JSON.stringify(b))}`);
    assert.equal(sameJson(b, a), JSON.stringify(a) === JSON.stringify(b));
  }
});

test('sameJson agrees with JSON.stringify on random changes to a film', () => {
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const pick = <T,>(xs: T[]) => xs[Math.floor(rnd() * xs.length)]!;
  const values = [0, -0, 1, 0.1 + 0.2, NaN, Infinity, null, undefined, '', 'x', true, false, [], {}, [1], { a: 1 }];
  for (let n = 0; n < 400; n++) {
    const a = film(12);
    const b = copyFilm(a) as unknown as Record<string, unknown>;
    /* walk to a random place in b and change it, or nothing */
    if (rnd() < 0.85) {
      let at: any = b;
      for (let d = 0; d < 6; d++) {
        const keys = Object.keys(at);
        if (!keys.length) break;
        const k = pick(keys);
        if (typeof at[k] !== 'object' || at[k] === null || rnd() < 0.25) {
          const r = rnd();
          if (r < 0.6) at[k] = pick(values);
          else if (r < 0.8 && !Array.isArray(at)) delete at[k];
          else if (!Array.isArray(at)) { const v = at[k]; delete at[k]; at[k] = v; }
          else at[k] = pick(values);
          break;
        }
        at = at[k];
      }
    }
    assert.equal(sameJson(a, b), JSON.stringify(a) === JSON.stringify(b));
  }
});
