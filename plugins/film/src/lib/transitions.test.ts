import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findTransitions, type ClipFacts } from './transitions.ts';

test('a move over a cut goes over the clip its shot carries on against, not a graphic or an old head above it', () => {
  const clip = (id: string, startMs: number, endMs: number, inMs = 0, link?: string) => ({ id, startMs, endMs, inMs, speed: 1, ...(link ? { link } : {}) });
  const model = [
    { index: 0, role: 'mg' as const, clips: [clip('head', 14884, 15484, 1800, 'ask')] },
    { index: 1, role: 'mg' as const, clips: [clip('old-head', 14884, 15484, 1200, 'ask')] },
    { index: 2, role: 'mg' as const, clips: [clip('graphic', 12700, 15484)] },
    { index: 3, role: 'video' as const, clips: [clip('sky', 0, 15484), clip('rest', 15484, 16955, 2400, 'ask')] },
  ] as never;
  const facts: Record<string, ClipFacts> = {
    head: { picture: true, fade: [0, 0], src: 'shots/ask.html', moveIn: { slug: 'push-down', ms: 600 } },
    'old-head': { picture: true, fade: [0, 0], src: 'shots/ask.html', moveIn: { slug: 'flash-dissolve', ms: 600 } },
    graphic: { picture: true, fade: [0, 0], src: 'shots/tour.html' },
    sky: { picture: true, fade: [0, 0], src: 'assets/sky.jpg' },
    rest: { picture: true, fade: [0, 0], src: 'shots/ask.html' },
  };
  const found = findTransitions(model, (id) => facts[id]);
  const push = found.find((x) => x.b === 'head');
  assert.ok(push, 'the move is found');
  assert.equal(push.a, 'sky');
  assert.equal(push.rest, 'rest');
  assert.equal(push.on, 'sky', 'drawn on the row the shot carries on');
  assert.ok(!found.some((x) => x.a === 'old-head' || (x.a === 'head' && x.b === 'old-head')), 'two heads of one shot are no transition');
});
