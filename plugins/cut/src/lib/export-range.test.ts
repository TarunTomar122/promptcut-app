import { test } from 'node:test';
import assert from 'node:assert/strict';
import { previewTimelineTime, applyRangeDelivery, exportEdgeText, parseExportTime, readExportRange, readExportRanges, requestDurationMs } from './export-range.ts';
import type { ExportRequest } from '@promptcut/film/page';
import { formatTimecode } from '@promptcut/film/page';

test('export points accept precise seconds and clock positions independent of scene boundaries', () => {
  assert.equal(parseExportTime(' 2.525 '), 2525);
  assert.equal(parseExportTime('.5'), 500);
  assert.equal(parseExportTime('00:02.525'), 2525);
  assert.equal(parseExportTime('1:02:03.125'), 3_723_125);
  assert.equal(parseExportTime('90:00'), 5_400_000);
  assert.deepEqual(readExportRange('2.525', '00:18.750', 23_200), { fromMs: 2525, toMs: 18750 });
  assert.deepEqual(readExportRange('0', '23.2', 23_200), { fromMs: 0, toMs: 23_200 });
});

test('generated export edges use readable timecodes without rounding away a frame or an off-grid cut', () => {
  assert.equal(exportEdgeText(1000 / 24, 24), '00:00:00:01');
  assert.equal(exportEdgeText(3000 - 1000 / 24, 24), '00:00:02:23');
  assert.equal(exportEdgeText(2500, 24), '2.5');
  assert.equal(exportEdgeText(1234.56, 24), '1.23456');
  for (const fps of [23.976, 24, 25, 29.97, 30, 59.94, 60]) {
    for (const code of ['00:00:17:12', '01:30:05:01']) {
      const ms = parseExportTime(code, fps)!;
      assert.ok(Math.abs(parseExportTime(exportEdgeText(ms, fps), fps)! - ms) < 1e-6);
    }
  }
});

test('player timecodes select the same frame at integer and NTSC rates', () => {
  for (const fps of [24, 25, 29.97, 30, 59.94, 60]) {
    const ms = parseExportTime('00:00:17:12', fps)!;
    assert.equal(formatTimecode(ms, { fps }), '00:00:17:12');
  }
  assert.equal(parseExportTime('00:00:02:15', 30), 2500);
});

test('malformed times and empty, reversed or out-of-film ranges are rejected', () => {
  for (const raw of ['', 'abc', '-1', 'Infinity', '1e3', '1:60', '1:60:00', '1.5:20', '1::2', '00:00:01:30', '00:00:01:1.5', '0:0:0:0:0']) {
    assert.equal(parseExportTime(raw), null, raw);
  }
  for (const [from, to] of [['', '4'], ['2', '2'], ['4', '2'], ['0', '23.201'], ['24', '25']]) {
    assert.equal(readExportRange(from!, to!, 23_200), null, `${from}–${to}`);
  }
});

test('multiple selections retain order and invalidate the whole request if any range is wrong', () => {
  const parts = [{ id: 'later', from: '12.5', to: '15' }, { id: 'earlier', from: '2', to: '4' }];
  assert.deepEqual(readExportRanges(parts, 23_200, 30), [[12.5, 15], [2, 4]]);
  assert.equal(readExportRanges([...parts, { id: 'bad', from: '20', to: '15' }], 23_200, 30), null);
  assert.equal(readExportRanges([{ id: 'tiny', from: '0', to: '.001' }], 23_200, 30), null);
  assert.equal(readExportRanges([], 23_200, 30), null);
});

test('separate exports queue each range while merged exports queue one ordered selection, with correct estimates', () => {
  const jobs: ExportRequest[] = [{ kind: 'video', codec: 'h264', fps: 30, quality: 'high', audio: true, label: 'H.264', sidecar: 'srt' }];
  const ranges: [number, number][] = [[12.5, 15], [2, 4]];
  const separate = applyRangeDelivery(jobs, ranges, 'separate');
  assert.deepEqual(separate.map((job) => job.range), ranges);
  assert.equal(separate[0]?.sidecar, 'srt');
  assert.equal(separate.reduce((n, job) => n + requestDurationMs(job, 23_200), 0), 4500);
  const merged = applyRangeDelivery(jobs, ranges, 'merged');
  assert.equal(merged.length, 1);
  assert.deepEqual(merged[0]?.ranges, ranges);
  assert.equal(merged[0]?.range, undefined);
  assert.equal(requestDurationMs(merged[0]!, 23_200), 4500);
});

test('Check export uses the displayed frame even at a cut or the end of the preview', () => {
  assert.equal(previewTimelineTime(2.019, 7.019, 0, 30), 61 / 30);
  assert.equal(previewTimelineTime(2.019, 7.019, 0.032, 30), 61 / 30);
  assert.equal(previewTimelineTime(2.019, 7.019, 0.033333, 30), 62 / 30);
  assert.equal(previewTimelineTime(2, 7, 5, 30), 209 / 30);
  assert.equal(previewTimelineTime(11.99, 12.032, 0.04, 24), 12);
  const rate = 30000 / 1001;
  assert.equal(previewTimelineTime(3600, 3605, 0.033366, 29.97), (Math.round(3600 * rate) + 1) / rate);
  assert.equal(previewTimelineTime(3600, 3605, 5.01, 29.97), (Math.round(3605 * rate) - 1) / rate);
});
