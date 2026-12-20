import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseIntervalCsv, formatIntervalsAsCsv } from '../src/domain/csvParser';
import { extractWorkOrderContext, pickIntervalCsvAttachment } from '../src/domain/workOrderExtractor';
import { inputFromWorkOrder } from '../src/domain/workOrderInput';
import { PRIMARY_SAMPLE_INPUT as sample } from '../src/domain/sampleData';
import {
  evaluateMeterChange,
  energyBasis,
  type MeterEvaluationInput,
} from '../src/domain/meterReplayEngine';
import { computeMaterialFingerprint } from '../src/domain/materialChange';
import { parseStrictIsoWithOffset } from '../src/domain/timestamp';

const input: MeterEvaluationInput = {
  ...sample,
  proposedCutoverIso: sample.authorizedCutoverIso,
  expectedWindow: { startIso: '2026-12-10T09:30:00Z', endIso: '2026-12-10T11:30:00Z', minutes: 5 },
};
const csv = formatIntervalsAsCsv(input.intervals);
const row = '2026-12-10T10:00:00Z';
const header = 'interval_start,wh,duration_minutes\n';

for (const [label, bad] of Object.entries({
  'blank energy': header + row + ',,5',
  'blank duration': header + row + ',120,',
  'blank duration in TSV': 'timestamp\twh\tduration_minutes\n' + row + '\t120\t',
  'inconsistent columns': header + row + ',12',
  'mislabeled kWh': 'timestamp,kWh\n' + row + ',1000',
  'fractional Wh': row + ',10.5',
  'exponent notation': row + ',1e5',
  'negative consumption': row + ',-100',
  'unrepresentable integer': row + ',9007199254740992',
  'bad clock': row.replace('10:00', '24:00') + ',10',
  'date without offset': row.slice(0, -1) + ',55',
  'header only': header,
  'oversized file': 'x'.repeat(512 * 1024 + 1),
  'excess rows': (row + ',12\n').repeat(289),
})) {
  test('CSV rejects ' + label + ' without partially accepting data', () => {
    const result = parseIntervalCsv(bad);
    assert.equal(result.ok, false);
    assert.deepEqual(result.intervals, []);
    assert.ok(result.errors.length);
  });
}

test('zero Wh is a reading, and quoted fields, BOM, comments, CRLF and offsets are retained', () => {
  const parsed = parseIntervalCsv('\uFEFF# note\r\ntimestamp,wh\r\n"2026-12-10T15:30:00+05:30","0"\r\n');
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.intervals, [
    { intervalStartIso: '2026-12-10T15:30:00+05:30', durationMinutes: 5, wh: 0 },
  ]);
});

test('each independently declared slot, including both file edges, is required for release', () => {
  for (let i = 0; i < input.intervals.length; i++) {
    const ev = evaluateMeterChange({ ...input, intervals: input.intervals.filter((_, j) => i !== j) });
    assert.equal(ev.status, 'INSUFFICIENT_EVIDENCE');
    assert.equal(energyBasis(ev), 'UNKNOWN');
    assert.equal(ev.coverage?.missing, 1);
    assert.equal(ev.coverage?.gaps[0].start, Date.parse(input.intervals[i].intervalStartIso));
  }
  const observed = evaluateMeterChange({
    ...input,
    intervals: input.intervals.slice(1),
    expectedWindow: undefined,
  });
  assert.equal(energyBasis(observed), 'OBSERVED_SPAN');
});

test('separate missing spans remain visible alongside proven wrong assignments', () => {
  const ev = evaluateMeterChange({
    ...input,
    proposedCutoverIso: sample.proposedCutoverIso,
    intervals: input.intervals.filter((_, i) => ![0, 6, 7, 8, 23].includes(i)),
  });
  assert.equal(ev.status, 'FAILED');
  assert.equal(energyBasis(ev), 'PARTIAL');
  assert.deepEqual(
    ev.coverage?.gaps.map((r) => r.count),
    [1, 3, 1],
  );
  assert.equal(ev.misassignedWh, 1500);
});

test('a resubmission with changed energy, a removed row and an unchanged assignment shows all differences', () => {
  const first = evaluateMeterChange(input);
  const intervals = structuredClone(input.intervals.slice(0, -1));
  intervals[4].wh++;
  const after = evaluateMeterChange({ ...input, intervals }, first);
  assert.equal(after.removedIntervalCount, 1);
  assert.equal(after.changedIntervalCount, 1);
  assert.equal(after.rows[4].changeSincePreviousRun, 'READING_CHANGED');
  assert.notEqual(first.inputDigest, after.inputDigest);
});

test('inexact totals, missing identities and identical registers never authorize a zero difference', () => {
  for (const values of [
    { oldRegisterId: input.newRegisterId.toLowerCase() },
    { nmiOrMeterId: ' ' },
    { intervals: input.intervals.map((r, i) => (i ? r : { ...r, wh: Number.MAX_SAFE_INTEGER })) },
    { intervals: input.intervals.map((r, i) => (i ? r : { ...r, durationMinutes: 10 })) },
    { expectedWindow: { ...input.expectedWindow!, minutes: 0 } },
    { expectedWindow: { ...input.expectedWindow!, endIso: '2026-12-10T11:31:00Z' } },
    { expectedWindow: { ...input.expectedWindow!, endIso: '2026-12-10T11:25:00Z' } },
  ])
    assert.equal(evaluateMeterChange({ ...input, ...values }).status, 'INSUFFICIENT_EVIDENCE');
});

test('UTC equality works during a repeated local hour, for half-hour offsets, and for equivalent reordered objects', () => {
  const series = ['01:30:00-04:00', '01:45:00-04:00', '01:00:00-05:00', '01:15:00-05:00'];
  const dst = {
    ...input,
    expectedWindow: undefined,
    authorizedCutoverIso: '2026-11-01T01:00:00-05:00',
    proposedCutoverIso: '2026-11-01T11:30:00+05:30',
    intervals: series.map((t) => ({
      intervalStartIso: '2026-11-01T' + t,
      durationMinutes: 15,
      wh: 240,
    })),
  };
  assert.equal(evaluateMeterChange(dst).status, 'PASSED');
  const expectedWindow = {
    minutes: 5,
    endIso: input.expectedWindow!.endIso,
    startIso: input.expectedWindow!.startIso,
  };
  assert.equal(
    evaluateMeterChange({ ...input, expectedWindow, intervals: [...input.intervals].reverse() })
      .inputDigest,
    evaluateMeterChange(input).inputDigest,
  );
  for (const stamp of ['2026-02-29T10:00Z', '2026-12-11T10:00+14:01', '2026-12-11T10:60Z']) {
    assert.equal(parseStrictIsoWithOffset(stamp).ok, false);
  }
});

const desc =
  'NMI 4102938471. Outgoing register: 01. Incoming register: E2.\nAuthorized effective time: ' +
  row +
  '\nProposed mapping: 2026-12-10T10:00:00Z\nExpected window: 2026-12-10T09:30:00Z to 2026-12-10T11:30:00Z every 5 min';
const extract = (extra = '') =>
  extractWorkOrderContext({
    summary: '',
    descriptionText: desc + extra,
    intervalsCsv: { attachmentId: '2', filename: 'intervals.csv', csvText: csv },
  });

test('extract a separately declared export window and numeric register, with identical instants in distinct zones', () => {
  const found = extract('\nProposed mapping: 2026-12-10T20:00:00+10:00');
  assert.deepEqual(found.missingFields, []);
  assert.equal(found.oldRegisterId?.value, '01');
  const result = inputFromWorkOrder(found, 'JIRA-6');
  assert.ok(result.ok);
  assert.equal(energyBasis(evaluateMeterChange(result.input)), 'DECLARED_WINDOW');
});

test('never choose between conflicting registers, meter IDs, timestamps, declared windows or exports', () => {
  for (const extra of [
    'Incoming register: E3',
    'NMI 4202938471',
    'Proposed: 2026-12-10T10:10Z',
    'Authorized cutover: 2026-12-10T10:10Z',
    'Expected window: tomorrow',
    'Authorized and proposed: 2026-12-10T10:10Z',
  ]) {
    assert.equal(inputFromWorkOrder(extract('\n' + extra), 'JIRA-6').ok, false, extra);
  }
  const picked = pickIntervalCsvAttachment([
    { filename: 'readings.csv', id: '1' },
    { filename: 'meter.nem12', id: '2' },
  ]);
  assert.ok(picked && 'skippedReason' in picked);
  const fp = (text: string) =>
    computeMaterialFingerprint({ summary: '', descriptionText: text, attachments: [] });
  assert.notEqual(fp('Field\ncutover'), fp('Field cutover'));
});

function nem(step = 5, unit = 'kWh', amount = '0.375') {
  return [
    '100,NEM12,202612121200,SENDER,RECV',
    '200,4102938471,E1,01,E1,N1,MTR01,' + unit + ',' + step + ',',
    '300,20261210,' +
      Array(1440 / step)
        .fill(amount)
        .join(',') +
      ',A,,,20261212090000,',
    '900',
  ].join('\n');
}

test('one NEM12 actual channel and one market day convert to exact start instants and integer Wh', () => {
  for (const step of [5, 15, 30]) {
    const data = parseIntervalCsv(nem(step));
    assert.equal(data.ok, true);
    assert.equal(data.channel?.quality, 'A');
    assert.equal(data.intervals.length, 1440 / step);
    assert.deepEqual(data.intervals[0], {
      wh: 375,
      durationMinutes: step,
      intervalStartIso: '2026-12-10T00:00:00+10:00',
    });
    assert.equal(
      Date.parse(data.intervals.at(-1)!.intervalStartIso) + step * 60000,
      Date.parse('2026-12-11T00:00:00+10:00'),
    );
    const ev = evaluateMeterChange({
      ...input,
      expectedWindow: undefined,
      intervals: data.intervals,
      channel: data.channel,
    });
    assert.equal(ev.status, 'PASSED');
    assert.equal(ev.totalAuthorizedWh, (375 * 1440) / step);
    const wrong = evaluateMeterChange({
      ...input,
      nmiOrMeterId: 'NMI-4102938472',
      expectedWindow: undefined,
      intervals: data.intervals,
      channel: data.channel,
    });
    assert.equal(wrong.status, 'INSUFFICIENT_EVIDENCE');
    assert.equal(wrong.findings[0].code, 'INVALID_CHANNEL');
  }
  assert.equal(parseIntervalCsv(nem(30, 'Wh', '0')).intervals[0].wh, 0);
});

test('NEM12 rejects estimates, substitutions, event records, incomplete days, invalid clocks and ambiguous units', () => {
  for (const data of [
    nem().replace(',A,', ',E,'),
    nem().replace(',A,', ',S,'),
    nem().replace(',A,', ',V,'),
    nem().replace(',A,,,', ',A,11,reason,'),
    nem().replace('\n900', '\n400,1,5,A,,\n900'),
    nem().replace(',0.375,', ','),
    nem().replace('20261210', '20260230'),
    nem().replace('202612121200', '202612122499'),
    nem().replace('20261212090000', '20260230090000'),
    nem().replace('kWh', 'kW'),
    nem(5, 'kWh', '0.0001'),
    nem(30, 'Wh', '1.1'),
    nem() + '\n900',
  ])
    assert.equal(parseIntervalCsv(data).ok, false);
});

test('a cutover inside a reading never attributes the entire straddling interval to either register', () => {
  const ev = evaluateMeterChange({ ...input, proposedCutoverIso: '2026-12-10T10:01:00Z' });
  assert.equal(ev.status, 'INSUFFICIENT_EVIDENCE');
  assert.equal(ev.misassignedWh, 0);
  assert.equal(ev.rows[6].status, 'INVALID');
  assert.equal(ev.rows[6].proposedRegisterId, null);
  assert.equal(ev.rows[6].authorizedRegisterId, null);
  assert.ok(ev.findings.some((f) => f.code === 'SPLIT_INTERVAL'));
});
