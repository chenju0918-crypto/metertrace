
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseIntervalCsv } from '../src/domain/csvParser';
import { evaluateMeterChange } from '../src/domain/meterReplayEngine';
import { computeReleaseGate } from '../src/domain/releaseGate';

function load(name: string) {
  const parsed = parseIntervalCsv(readFileSync('judge-kit/MTR-9120_' + name + '.csv','utf8'));
  assert.ok(parsed.ok);
  return parsed.intervals;
}
const full = load('interval_reads');
const cut = (m: string) => '2026-12-11T14:' + m + ':00+10:00';
const run = (intervals: typeof full, minute: string) => evaluateMeterChange({
  reviewId:'kit', nmiOrMeterId:'MTR-9120', oldRegisterId:'REG-K4', newRegisterId:'REG-K7',
  authorizedCutoverIso:cut(minute === '02' ? '02' : '00'), proposedCutoverIso:cut(minute), intervals,
});
test('judge kit controls: independently sum the four disputed readings', () => {
  assert.equal(run(full,'20').misassignedWh,536+551+537+527);
  assert.equal(run(full,'00').status,'PASSED');
  assert.equal(run([...full].reverse(),'00').status,'PASSED');
});
for (const [name, rows, minute] of [
  ['all four disputed rows absent', load('missing_window'), '20'],
  ['only pre-cutover data',full.slice(0,9),'20'],
  ['only post-cutover data',full.slice(9),'00'],
  ['one disputed row absent',full.filter((_,i)=>i!==9),'05'],
  ['gap outside the cutover',full.filter((_,i)=>i!==2),'00'],
  ['overlapping reads',full.map((r,i)=>i===2?{...r,durationMinutes:6}:r),'00'],
  ['zero duration',full.map((r,i)=>i===2?{...r,durationMinutes:0}:r),'00'],
  ['cutover inside an interval',full,'02'],
] as const) {
  test('block incomplete evidence: ' + name, () => {
    const ev = run(rows,minute);
    assert.equal(ev.status,'INSUFFICIENT_EVIDENCE');
    assert.equal(computeReleaseGate({status:ev.status,sourceState:'FRESH'}),'BLOCKED');
  });
}
