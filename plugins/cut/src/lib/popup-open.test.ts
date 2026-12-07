import assert from 'node:assert/strict';
import { test } from 'node:test';
import { popupOpen } from './popup-open.ts';

const el = (w: number, h: number) => ({ getBoundingClientRect: () => ({ width: w, height: h }) });
const root = (...els: ReturnType<typeof el>[]) => ({ querySelectorAll: () => els }) as unknown as ParentNode;

test('a menu counts as open only when it is drawn with a size', () => {
  assert.equal(popupOpen('[role="listbox"]', root()), false);
  assert.equal(popupOpen('[role="listbox"]', root(el(0, 0))), false);
  assert.equal(popupOpen('[role="listbox"]', root(el(0, 0), el(220, 140))), true);
});
