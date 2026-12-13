import { test } from 'node:test';
import assert from 'node:assert/strict';
import { latestAttempts, mergeExportJobs, endedHeadline, formatBytes, formatFilmTime, type ExportJob, type ExportJobStatus } from './export-jobs.ts';

test('the dialog\'s times: tenths only where the time is not a whole second', () => {
  assert.equal(formatFilmTime(7500), '0:07.5');
  assert.equal(formatFilmTime(11_500), '0:11.5');
  assert.equal(formatFilmTime(12_000), '0:12');
  assert.equal(formatFilmTime(4000), '0:04');
  assert.equal(formatFilmTime(3333), '0:03.3');
  assert.equal(formatFilmTime(59_960), '1:00');
  assert.equal(formatFilmTime(3_725_400), '1:02:05.4');
});

const job = (status: ExportJobStatus) => ({ status }) as ExportJob;
const words = (key: string) => key.replace('plugin.film.exportTray.', '');
const headline = (...statuses: ExportJobStatus[]) => endedHeadline(statuses.map(job), words);

test('the tray says how the exports ended: cancelled is not finished, and a mix says each part', () => {
  assert.deepEqual(endedHeadline([{ ...job('done'), colorSkipped: true }], words), { tone: 'warn', text: 'checkColor' });
  assert.deepEqual(headline('done', 'done'), { tone: 'ok', text: 'finished' });
  assert.deepEqual(headline('cancelled'), { tone: 'muted', text: 'cancelledOne' });
  assert.deepEqual(headline('cancelled', 'cancelled'), { tone: 'muted', text: 'cancelledAll' });
  assert.deepEqual(headline('failed'), { tone: 'err', text: 'failedOne' });
  assert.deepEqual(headline('failed', 'failed'), { tone: 'err', text: 'failedAll' });
  assert.deepEqual(headline('done', 'cancelled', 'cancelled'), { tone: 'ok', text: 'countDone, countCancelled' });
  assert.deepEqual(headline('cancelled', 'failed'), { tone: 'err', text: 'countCancelled, countFailed' });
  assert.deepEqual(headline('done', 'cancelled', 'failed'), { tone: 'err', text: 'countDone, countCancelled, countFailed' });
});

test('a size just under a megabyte or a gigabyte is named in the unit it rounds to', () => {
  assert.equal(formatBytes(1024 * 1024 - 1), '1.0 MB');
  assert.equal(formatBytes(1024 ** 3 - 1), '1.00 GB');
  assert.equal(formatBytes(50 * 1024), '50 KB');
});

test('export snapshots cannot roll back live progress, revive a finished job or drop work started during a read', () => {
  const a = { ...job('running'), id: 'a', version: 2, at: 2 };
  const b = { ...job('running'), id: 'b', version: 1, at: 3 };
  const c = { ...job('done'), id: 'c', version: 4, at: 1 };
  const snapshot = { active: new Map([['a', 1], ['c', 3]]), stopped: 'stopped' };
  const after = mergeExportJobs([a, b, c], [{ ...a, version: 1 }, { ...c, status: 'running', version: 3 }], snapshot);
  assert.deepEqual(after, [b, a, c]);
  assert.deepEqual(mergeExportJobs(after, [], snapshot), after);
  const missing = mergeExportJobs(after, [], { ...snapshot, active: new Map([['a', 2]]) });
  assert.equal(missing[1]?.status, 'failed');
  assert.equal(missing[1]?.error, 'stopped');
  const d = { ...a, id: 'd', at: 4 };
  assert.deepEqual(mergeExportJobs(after, [d, c, b, a], snapshot), [d, b, a, c]);
});

test('superseded attempts stay hidden across repeated retries, reloads and late events', () => {
  const a = { ...job('failed'), id: 'a', at: 0 };
  const b = { ...job('cancelled'), id: 'b', retryOf: 'a', at: 1 };
  const c = { ...job('running'), id: 'c', retryOf: 'b', at: 2 };
  assert.deepEqual(latestAttempts(mergeExportJobs([c, b, a], [a])), [c]);
});
