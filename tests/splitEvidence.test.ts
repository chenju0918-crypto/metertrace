import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { extractWorkOrderContext } from '../src/domain/workOrderExtractor';
import { inputFromWorkOrder } from '../src/domain/workOrderInput';
import { evaluateMeterChange, energyBasis } from '../src/domain/meterReplayEngine';
import { computeReleaseGate } from '../src/domain/releaseGate';

const read = (name: string) => readFileSync('judge-kit/' + name, 'utf8');
function parse(tag?: 'A' | 'B') {
  const filename = tag ? 'MTR-4821_five_min_' + tag + '.csv' : 'MTR-4821_half_hour.csv';
  const descriptionText = read('split-work-order' + (tag ? '-' + tag : '') + '.txt');
  assert.ok(descriptionText.includes(filename));
  const context = extractWorkOrderContext({
    summary: 'Replace interval meter MTR-4821',
    descriptionText,
    intervalsCsv: { attachmentId: 'split', filename, csvText: read(filename) },
  });
  const parsed = inputFromWorkOrder(context, 'counterexample');
  assert.ok(parsed.ok);
  assert.ok(parsed.input.expectedWindow);
  assert.equal(parsed.input.authorizedCutoverIso, '2026-12-11T12:25:00+10:00');
  assert.equal(parsed.input.proposedCutoverIso, '2026-12-11T12:30:00+10:00');
  return parsed.input;
}

test('two different five-minute profiles reproduce each half-hour total and timestamp', () => {
  const half = parse().intervals;
  assert.equal(half.length, 6);
  assert.equal(half[2].wh, 2411);
  for (const tag of ['A', 'B'] as const) {
    const fine = parse(tag).intervals;
    assert.equal(fine.length, 36);
    half.forEach((coarse, index) => {
      const rows = fine.slice(index * 6, index * 6 + 6);
      assert.equal(coarse.intervalStartIso, rows[0].intervalStartIso);
      assert.equal(coarse.durationMinutes, 30);
      assert.ok(rows.every((r) => r.durationMinutes === 5));
      assert.equal(
        rows.reduce((sum, row) => sum + row.wh, 0),
        coarse.wh,
      );
    });
  }
});

test('even identical 12:25 boundaries cannot justify splitting the 12:00 half hour', () => {
  const input = parse();
  for (const proposedCutoverIso of [input.proposedCutoverIso, input.authorizedCutoverIso]) {
    const ev = evaluateMeterChange({ ...input, proposedCutoverIso });
    assert.equal(ev.status, 'INSUFFICIENT_EVIDENCE');
    assert.equal(energyBasis(ev), 'UNKNOWN');
    assert.ok(ev.findings.some((f) => f.code === 'SPLIT_INTERVAL'));
    assert.equal(computeReleaseGate({ status: ev.status, sourceState: 'FRESH' }), 'BLOCKED');
  }
});

test('the two complete files prove different register errors and both pass after correction', () => {
  for (const [tag, wh] of [
    ['A', 411],
    ['B', 911],
  ] as const) {
    const input = parse(tag);
    const ev = evaluateMeterChange(input);
    assert.equal(ev.status, 'FAILED');
    assert.equal(ev.misassignedIntervalCount, 1);
    assert.equal(ev.misassignedWh, wh);
    assert.equal(ev.totalEnergyDeltaWh, 0);
    const fixed = evaluateMeterChange({ ...input, proposedCutoverIso: input.authorizedCutoverIso }, ev);
    assert.equal(fixed.status, 'PASSED');
    assert.equal(fixed.misassignedWh, 0);
    assert.equal(fixed.changedIntervalCount, 1);
  }
});
