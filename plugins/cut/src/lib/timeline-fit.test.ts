import { test } from 'node:test';
import assert from 'node:assert/strict';

import { FIT_END_ROOM_PX, fitZoomOf, openingFit } from './timeline-fit.ts';

test('the film fills the view, its end a little in from the edge', () => {
  const width = 557;
  const zoom = fitZoomOf(width);
  /* at zoom z the view shows film / z: the film's end is width * z px in */
  assert.equal(Math.round(width * zoom), width - FIT_END_ROOM_PX);
  assert.equal(fitZoomOf(40), 1);
  assert.equal(fitZoomOf(0), 1);
});

test('the opening fit waits for a width, fits a film, and leaves an empty timeline alone', () => {
  assert.equal(openingFit({ pending: true, width: 0, spanMs: 70_000 }), 'wait');
  assert.equal(openingFit({ pending: true, width: 557, spanMs: 70_000 }), 'fit');
  assert.equal(openingFit({ pending: true, width: 557, spanMs: 0 }), 'skip');
  assert.equal(openingFit({ pending: false, width: 557, spanMs: 70_000 }), 'wait');
});
