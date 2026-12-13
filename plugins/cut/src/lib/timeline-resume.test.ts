import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  cleanPlace, createPlaceKeeper, decideResume, PROJECTS_KEPT, readPlace, restoreView, sameFilm, writePlace,
  type KeptPlace,
} from './timeline-resume.ts';

const HOUR = 3_600_000;
const place = (over: Partial<KeptPlace> = {}): KeptPlace => ({ ms: 2_400_000, scrollMs: 2_350_000, laneMs: 120_000, filmMs: HOUR, ...over });

function withStorage(run: (store: Map<string, string>) => void, opts: { failWrites?: boolean } = {}) {
  const store = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { if (opts.failWrites) throw new Error('quota'); store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
  };
  try { run(store); } finally { delete (globalThis as { localStorage?: unknown }).localStorage; }
}

test('a kept place is only numbers, and a broken one is not used', () => {
  assert.deepEqual(cleanPlace(place()), place());
  assert.equal(cleanPlace(null), null);
  assert.equal(cleanPlace('x'), null);
  assert.equal(cleanPlace({ ...place(), ms: Number.NaN }), null);
  assert.equal(cleanPlace({ ...place(), ms: -1 }), null);
  assert.equal(cleanPlace({ ...place(), laneMs: 0 }), null);
  assert.equal(cleanPlace({ ...place(), filmMs: 0 }), null);
  assert.equal(cleanPlace({ ...place(), scrollMs: '5' }), null);
  /* nothing else is carried along */
  assert.deepEqual(Object.keys(cleanPlace({ ...place(), name: '/Users/me/secret.mov' })!).sort(), ['filmMs', 'laneMs', 'ms', 'scrollMs']);
});

test('places are kept per project, the latest projects only, and survive a refused write', () => {
  withStorage((store) => {
    assert.equal(readPlace('a'), null);
    writePlace('a', place({ ms: 1000.4 }));
    writePlace('b', place({ ms: 2000 }));
    assert.equal(readPlace('a')!.ms, 1000);
    assert.equal(readPlace('b')!.ms, 2000);
    const raw = [...store.values()].join('');
    assert.doesNotMatch(raw, /Users|\.mov/);
    for (let i = 0; i < PROJECTS_KEPT + 5; i++) writePlace(`p${i}`, place());
    assert.equal(readPlace('a'), null, 'the oldest go');
    assert.ok(readPlace(`p${PROJECTS_KEPT + 4}`));
    /* written again, a project counts as the latest */
    writePlace('p5', place({ ms: 7 }));
    for (let i = 0; i < PROJECTS_KEPT - 1; i++) writePlace(`q${i}`, place());
    assert.equal(readPlace('p5')!.ms, 7);
    store.set('promptcut.timelineResume.v1', '{not json');
    assert.equal(readPlace('p5'), null);
    writePlace('c', place());
    assert.ok(readPlace('c'), 'a broken store is started again');
  });
  withStorage(() => {
    assert.doesNotThrow(() => writePlace('a', place()));
    assert.equal(readPlace('a'), null);
  }, { failWrites: true });
  /* no storage at all (private window, tests) */
  assert.equal(readPlace('a'), null);
  assert.doesNotThrow(() => writePlace('a', place()));
});

test('the same film within a little; changed or shorter is another film', () => {
  assert.equal(sameFilm(HOUR, HOUR), true);
  assert.equal(sameFilm(HOUR, HOUR + 3000), true, 'a draw rounds an hour by a few seconds at most');
  assert.equal(sameFilm(HOUR, HOUR - 60_000), false, 'a minute shorter');
  assert.equal(sameFilm(10_000, 10_200), true);
  assert.equal(sameFilm(10_000, 10_400), false);
  assert.equal(sameFilm(0, 0), false);
  assert.equal(sameFilm(HOUR, 0), false);
});

test('opening takes the place back only for the same film, and never over an explicit seek', () => {
  const kept = place();
  assert.deepEqual(decideResume({ kept, filmMs: HOUR, final: false, explicit: false }), { ms: kept.ms, scrollMs: kept.scrollMs, laneMs: kept.laneMs });
  /* a new project, or nothing kept: the fit at 0 as before */
  assert.equal(decideResume({ kept: null, filmMs: HOUR, final: false, explicit: false }), null);
  assert.equal(decideResume({ kept: null, filmMs: 0, final: false, explicit: false }), null);
  /* a seek or play asked for first (a chat link's moment) wins */
  assert.equal(decideResume({ kept, filmMs: HOUR, final: true, explicit: true }), null);
  /* a length that may still be a guess: wait for the drawn one */
  assert.equal(decideResume({ kept, filmMs: 0, final: false, explicit: false }), 'wait');
  assert.equal(decideResume({ kept, filmMs: HOUR / 2, final: false, explicit: false }), 'wait');
  /* the drawn film is shorter, longer or empty: nothing taken back */
  assert.equal(decideResume({ kept, filmMs: HOUR / 2, final: true, explicit: false }), null);
  assert.equal(decideResume({ kept, filmMs: HOUR * 2, final: true, explicit: false }), null);
  assert.equal(decideResume({ kept, filmMs: 0, final: true, explicit: false }), null);
  /* a playhead kept at the very end stays inside a film rounded a little shorter */
  const atEnd = decideResume({ kept: place({ ms: HOUR }), filmMs: HOUR - 100, final: true, explicit: false });
  assert.ok(atEnd && atEnd !== 'wait');
  assert.equal(atEnd.ms, HOUR - 100);
});

test('a view comes back at the same time across, within the zoom the film allows', () => {
  const same = restoreView({ scrollMs: 600_000, laneMs: 120_000 }, 1200, (px) => px);
  assert.deepEqual(same, { pxPerMs: 0.01, scroll: 6000 });
  /* a narrower window: the same time across, so the same left edge in time */
  const narrow = restoreView({ scrollMs: 600_000, laneMs: 120_000 }, 600, (px) => px)!;
  assert.equal(narrow.scroll / narrow.pxPerMs, 600_000);
  /* clamped to what the timeline allows: the scroll follows the density */
  const clamped = restoreView({ scrollMs: 600_000, laneMs: 120_000 }, 1200, (px) => Math.min(px, 0.005))!;
  assert.deepEqual(clamped, { pxPerMs: 0.005, scroll: 3000 });
  assert.equal(restoreView({ scrollMs: 0, laneMs: 120_000 }, 0, (px) => px), null, 'no width yet');
  assert.equal(restoreView({ scrollMs: 0, laneMs: 120_000 }, 1200, () => 0), null);
});

function fakeTimers() {
  let next = 1;
  const pending = new Map<number, () => void>();
  return {
    timers: { set: (fn: () => void) => { const id = next++; pending.set(id, fn); return id; }, clear: (id: unknown) => { pending.delete(id as number); } },
    run() { const fns = [...pending.values()]; pending.clear(); for (const fn of fns) fn(); },
    get size() { return pending.size; },
  };
}

test('nothing is written before the place is decided: a mount (StrictMode too) keeps what was kept', () => {
  const writes: KeptPlace[] = [];
  const clock = fakeTimers();
  const keeper = createPlaceKeeper((p) => writes.push(p), clock.timers);
  /* the opening view (fitted at 0) is noted, flushed by a strict-mode unmount, noted again */
  keeper.note(place({ ms: 0, scrollMs: 0 }));
  keeper.flush();
  keeper.note(place({ ms: 0, scrollMs: 0 }));
  clock.run();
  keeper.flush();
  assert.equal(writes.length, 0);
  assert.equal(clock.size, 0);
  /* armed: what was noted before it is dropped, only what comes after is written */
  keeper.arm();
  keeper.flush();
  assert.equal(writes.length, 0);
  keeper.note(place({ ms: 5000 }));
  assert.equal(writes.length, 0, 'not on the hot path: once quiet');
  clock.run();
  assert.deepEqual(writes.map((w) => w.ms), [5000]);
});

test('writes wait for a quiet moment, coalesce, skip repeats, and flush at once when asked', () => {
  const writes: KeptPlace[] = [];
  const clock = fakeTimers();
  const keeper = createPlaceKeeper((p) => writes.push(p), clock.timers);
  keeper.arm();
  for (let ms = 0; ms < 100; ms++) keeper.note(place({ ms: 1000 + ms }));
  assert.equal(clock.size, 1, 'one timer, moved');
  clock.run();
  assert.deepEqual(writes.map((w) => w.ms), [1099]);
  keeper.note(place({ ms: 1099.2 }));
  clock.run();
  assert.equal(writes.length, 1, 'the same place is not written again');
  keeper.note(place({ ms: 3000 }));
  keeper.flush();
  assert.deepEqual(writes.map((w) => w.ms), [1099, 3000]);
  assert.equal(clock.size, 0);
  keeper.note({ ...place(), laneMs: Number.NaN });
  assert.equal(clock.size, 0, 'a broken place is not noted');
  keeper.note(place({ ms: 4000 }));
  keeper.dispose();
  assert.equal(clock.size, 0);
  assert.equal(writes.length, 2);
});
