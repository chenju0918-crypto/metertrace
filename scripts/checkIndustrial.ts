/** Receives only data from the independent Python reference. No Forge access. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { extractWorkOrderContext } from '../src/domain/workOrderExtractor';
import { inputFromWorkOrder } from '../src/domain/workOrderInput';
import { evaluateMeterChange, energyBasis } from '../src/domain/meterReplayEngine';
import { computeReleaseGate } from '../src/domain/releaseGate';

type Trial = {
  name: string;
  day: string;
  description: string;
  csv: string;
  expected: {
    status: string;
    count: number;
    total: number;
    wh: number;
    missing: number;
    oldDelta: number;
    starts: string[];
  };
};

function check(trial: Trial) {
  const { name, day, description, csv, expected } = trial;
  const label = day + ' ' + name;
  const order = extractWorkOrderContext({
    summary: 'Metering change',
    descriptionText: description,
    intervalsCsv: { attachmentId: '1', filename: 'test.csv', csvText: csv },
  });
  assert.deepEqual(order.missingFields, [], label);
  const loaded = inputFromWorkOrder(order, label);
  if (!loaded.ok) throw new Error(label + ' ' + loaded.error);
  const ev = evaluateMeterChange(loaded.input);
  assert.equal(ev.status, expected.status, label);
  assert.equal(ev.totalEnergyDeltaWh, 0, label);
  assert.equal(ev.totalAuthorizedWh, expected.total, label);
  assert.equal(ev.misassignedIntervalCount, expected.count, label);
  assert.equal(ev.misassignedWh, expected.wh, label);
  assert.equal(ev.coverage?.expected, 96, label);
  assert.equal(ev.coverage?.missing, expected.missing, label);
  assert.deepEqual(
    ev.rows.filter((r) => r.status === 'MISASSIGNED').map((r) => r.intervalStartIso),
    expected.starts,
    label,
  );
  const delta = (register: string) =>
    ev.registerSummaries.find((r) => r.registerId === register)!.deltaWh;
  assert.equal(delta('E1-OLD'), expected.oldDelta || 0, label);
  assert.equal(delta('E1-NEW'), -expected.oldDelta || 0, label);
  const gate = computeReleaseGate({ status: ev.status, sourceState: 'FRESH' });
  assert.equal(gate, expected.status === 'PASSED' ? 'CLEAR' : 'BLOCKED', label);
  if (expected.status === 'INSUFFICIENT_EVIDENCE') assert.equal(energyBasis(ev), 'UNKNOWN', label);
  if (name === 'partial-fault') assert.equal(energyBasis(ev), 'PARTIAL', label);
  return { status: ev.status, gate, wh: ev.misassignedWh, total: ev.totalAuthorizedWh };
}

const payload = JSON.parse(readFileSync(0, 'utf8')) as { cases: Trial[]; example: Trial };
const results: Record<string, { trials: number; status: string; gate: string }> = {};
let blocked = 0;
for (const c of payload.cases) {
  const { status, gate } = check(c);
  const bucket = (results[c.name] ??= { trials: 0, status, gate });
  assert.equal(bucket.status, status);
  bucket.trials++;
  if (gate === 'BLOCKED') blocked++;
}
const example = check(payload.example);
console.log(
  JSON.stringify({
    passedChecks: payload.cases.length,
    blocked,
    clear: payload.cases.length - blocked,
    results,
    example,
    exampleVerified: true,
  }),
);
