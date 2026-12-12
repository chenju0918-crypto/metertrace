import assert from 'node:assert/strict';
import test from 'node:test';
import { formatIntervalsAsCsv, parseIntervalCsv } from '../src/domain/csvParser';
import {
  evaluateMeterChange,
  formatKwhFromWh,
  parseStrictIsoWithOffset,
} from '../src/domain/meterReplayEngine';
import { PRIMARY_SAMPLE_INPUT, SAMPLE_PRESETS } from '../src/domain/sampleData';

test('primary sample reproduces 0 kWh total delta with 6 misassigned intervals (3.000 kWh)', () => {
  const rev1 = evaluateMeterChange(PRIMARY_SAMPLE_INPUT, null);

  assert.equal(rev1.status, 'FAILED');
  assert.equal(rev1.totalIntervalCount, 24);
  assert.equal(rev1.totalAuthorizedWh, 12000);
  assert.equal(rev1.totalProposedWh, 12000);
  assert.equal(rev1.totalEnergyDeltaWh, 0);
  assert.equal(formatKwhFromWh(rev1.totalEnergyDeltaWh), '0.000 kWh');
  assert.equal(rev1.misassignedIntervalCount, 6);
  assert.equal(rev1.misassignedWh, 3000);
  assert.equal(formatKwhFromWh(rev1.misassignedWh), '3.000 kWh');

  const misassignedTimes = rev1.rows
    .filter((r) => r.status === 'MISASSIGNED')
    .map((r) => r.intervalStartUtcIso);

  assert.deepEqual(misassignedTimes, [
    '2026-12-10T10:00:00.000Z',
    '2026-12-10T10:05:00.000Z',
    '2026-12-10T10:10:00.000Z',
    '2026-12-10T10:15:00.000Z',
    '2026-12-10T10:20:00.000Z',
    '2026-12-10T10:25:00.000Z',
  ]);
});

test('stepwise edit 10:30 -> 10:15 -> 10:00 resolves exact rows and updates inputDigest', () => {
  const rev1 = evaluateMeterChange(PRIMARY_SAMPLE_INPUT, null);

  const rev2 = evaluateMeterChange(
    {
      ...PRIMARY_SAMPLE_INPUT,
      proposedCutoverIso: '2026-12-10T10:15:00Z',
    },
    rev1,
  );
  assert.equal(rev2.status, 'FAILED');
  assert.equal(rev2.misassignedIntervalCount, 3);
  assert.equal(rev2.misassignedWh, 1500);
  assert.equal(rev2.totalEnergyDeltaWh, 0);
  assert.equal(rev2.changedIntervalCount, 3);
  assert.notEqual(rev2.inputDigest, rev1.inputDigest);

  const resolvedInRev2 = rev2.rows
    .filter((r) => r.changeSincePreviousRun === 'RESOLVED_MISMATCH')
    .map((r) => r.intervalStartUtcIso);
  assert.deepEqual(resolvedInRev2, [
    '2026-12-10T10:15:00.000Z',
    '2026-12-10T10:20:00.000Z',
    '2026-12-10T10:25:00.000Z',
  ]);

  const rev3 = evaluateMeterChange(
    {
      ...PRIMARY_SAMPLE_INPUT,
      proposedCutoverIso: '2026-12-10T10:00:00Z',
    },
    rev2,
  );
  assert.equal(rev3.status, 'PASSED');
  assert.equal(rev3.misassignedIntervalCount, 0);
  assert.equal(rev3.misassignedWh, 0);
  assert.equal(rev3.totalEnergyDeltaWh, 0);
  assert.equal(rev3.changedIntervalCount, 3);
  assert.notEqual(rev3.inputDigest, rev2.inputDigest);

  const resolvedInRev3 = rev3.rows
    .filter((r) => r.changeSincePreviousRun === 'RESOLVED_MISMATCH')
    .map((r) => r.intervalStartUtcIso);
  assert.deepEqual(resolvedInRev3, [
    '2026-12-10T10:00:00.000Z',
    '2026-12-10T10:05:00.000Z',
    '2026-12-10T10:10:00.000Z',
  ]);
});

test('half-open boundary [start, end) assigns cutover instant strictly to NEW register', () => {
  const result = evaluateMeterChange({
    reviewId: 'BOUNDARY-TEST',
    nmiOrMeterId: 'NMI-1',
    oldRegisterId: 'OLD',
    newRegisterId: 'NEW',
    authorizedCutoverIso: '2026-12-10T10:00:00Z',
    proposedCutoverIso: '2026-12-10T10:00:00Z',
    intervals: [
      { intervalStartIso: '2026-12-10T09:55:00Z', durationMinutes: 5, wh: 100 },
      { intervalStartIso: '2026-12-10T10:00:00Z', durationMinutes: 5, wh: 200 },
    ],
  });

  assert.equal(result.status, 'PASSED');
  assert.equal(result.rows[0].authorizedRegisterId, 'OLD');
  assert.equal(result.rows[1].authorizedRegisterId, 'NEW');
});

test('mixed +10:00 offset and Z timestamps normalize deterministically', () => {
  const nemPreset = SAMPLE_PRESETS.find((p) => p.presetId === 'aemo-offset-1000');
  assert.ok(nemPreset);
  const res = evaluateMeterChange(nemPreset.input);
  assert.equal(res.status, 'FAILED');
  assert.equal(res.misassignedIntervalCount, 4);
  assert.equal(res.misassignedWh, 450 + 460 + 440 + 470);

  const resolved = evaluateMeterChange({
    ...nemPreset.input,
    proposedCutoverIso: '2026-12-10T10:00:00+10:00',
  });
  assert.equal(resolved.status, 'PASSED');
  assert.equal(resolved.misassignedIntervalCount, 0);
});

test('detects overlapping windows, coverage gaps, and duplicate interval timestamps', () => {
  const overlapPreset = SAMPLE_PRESETS.find((p) => p.presetId === 'overlapping-window');
  assert.ok(overlapPreset);
  const overlapRes = evaluateMeterChange(overlapPreset.input);
  assert.equal(overlapRes.status, 'FAILED');
  assert.equal(overlapRes.overlapCount, 3);

  const gapRes = evaluateMeterChange({
    reviewId: 'GAP-TEST',
    nmiOrMeterId: 'NMI-GAP',
    oldRegisterId: 'OLD',
    newRegisterId: 'NEW',
    authorizedCutoverIso: '2026-12-10T10:00:00Z',
    proposedCutoverIso: '2026-12-10T10:00:00Z',
    proposedSegments: [
      { segmentId: 's1', registerId: 'OLD', startIso: null, endIso: '2026-12-10T10:00:00Z' },
      { segmentId: 's2', registerId: 'NEW', startIso: '2026-12-10T10:10:00Z', endIso: null },
    ],
    intervals: [
      { intervalStartIso: '2026-12-10T09:55:00Z', durationMinutes: 5, wh: 500 },
      { intervalStartIso: '2026-12-10T10:00:00Z', durationMinutes: 5, wh: 500 },
      { intervalStartIso: '2026-12-10T10:05:00Z', durationMinutes: 5, wh: 500 },
      { intervalStartIso: '2026-12-10T10:10:00Z', durationMinutes: 5, wh: 500 },
    ],
  });
  assert.equal(gapRes.status, 'FAILED');
  assert.equal(gapRes.gapCount, 2);

  const dupRes = evaluateMeterChange({
    ...PRIMARY_SAMPLE_INPUT,
    proposedCutoverIso: '2026-12-10T10:00:00Z',
    intervals: [
      { intervalStartIso: '2026-12-10T10:00:00Z', durationMinutes: 5, wh: 500 },
      { intervalStartIso: '2026-12-10T20:00:00+10:00', durationMinutes: 5, wh: 500 },
    ],
  });
  assert.equal(dupRes.status, 'FAILED');
  assert.equal(dupRes.duplicateCount, 1);
});

test('marks INSUFFICIENT_EVIDENCE for missing offset, bad calendar dates, non-integer Wh, or empty inputs', () => {
  const naive = parseStrictIsoWithOffset('2026-12-10T10:00:00');
  assert.equal(naive.ok, false);
  if (!naive.ok) assert.equal(naive.code, 'MISSING_TIMEZONE_OFFSET');

  const badCal = parseStrictIsoWithOffset('2026-02-30T10:00:00Z');
  assert.equal(badCal.ok, false);

  const missingCutover = evaluateMeterChange({
    ...PRIMARY_SAMPLE_INPUT,
    authorizedCutoverIso: null,
  });
  assert.equal(missingCutover.status, 'INSUFFICIENT_EVIDENCE');
  assert.ok(missingCutover.findings.some((f) => f.code === 'MISSING_WORK_ORDER_CUTOVER'));

  const floatWh = evaluateMeterChange({
    ...PRIMARY_SAMPLE_INPUT,
    intervals: [{ intervalStartIso: '2026-12-10T10:00:00Z', durationMinutes: 5, wh: 12.5 }],
  });
  assert.equal(floatWh.status, 'INSUFFICIENT_EVIDENCE');
  assert.ok(floatWh.findings.some((f) => f.code === 'NON_INTEGER_WH'));
});

test('CSV parser round-trips formatted intervals and catches invalid rows', () => {
  const csv = formatIntervalsAsCsv(PRIMARY_SAMPLE_INPUT.intervals);
  const parsed = parseIntervalCsv(csv);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.intervals.length, 24);
  assert.equal(parsed.intervals[0].wh, 500);

  const bad = parseIntervalCsv('interval_start,wh\n2026-12-10T10:00:00Z,50.5\nonlyonecol');
  assert.equal(bad.ok, false);
  assert.equal(bad.errors.length, 2);
});
