// Local reproducibility check only. No Jira request and no credentials.
// Recorded HTTP results are observations from the deployed test, not a server signature.
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { extractWorkOrderContext } from '../src/domain/workOrderExtractor';
import { inputFromWorkOrder } from '../src/domain/workOrderInput';
import { evaluateMeterChange, energyBasis } from '../src/domain/meterReplayEngine';
import { computeReleaseGate } from '../src/domain/releaseGate';
import { decisionBrief } from '../src/domain/decisionBrief';

const read = (p: string) => readFileSync(p, 'utf8');
const workflow = JSON.parse(read('docs/proof/jira-workflow.json'));
const proof = JSON.parse(read('docs/proof/mcp-check.json'));
const find = (name: string) => workflow.attempts.find((row: { step: string }) => row.step === name);
const cases = [
  ['replay-preview', 'work-order-description.txt', 'MTR-9120_interval_reads.csv'],
  ['replay-corrected', 'work-order-description-corrected.txt', 'MTR-9120_interval_reads.csv'],
  ['gap-missing-fixed', 'work-order-description.txt', 'MTR-9120_missing_window.csv'],
  ['steel-nem12', 'industrial-work-order.txt', 'industrial-actual-profile.csv'],
] as const;

for (const [step, description, filename] of cases) {
  test('judge kit reproduces recorded Jira input and decision — ' + step, () => {
    const ticket = extractWorkOrderContext({
      summary: 'Meter change drill',
      descriptionText: read('judge-kit/' + description),
      intervalsCsv: { attachmentId: 'test', filename, csvText: read('judge-kit/' + filename) },
    });
    const parsed = inputFromWorkOrder(ticket, step);
    assert.ok(parsed.ok);
    const ev = evaluateMeterChange(parsed.input);
    const attempt = find(step);
    const gate = attempt.propertyAfter;
    assert.equal(ev.inputDigest, gate.inputDigest);
    assert.equal(ev.status, gate.verdict);
    assert.equal(computeReleaseGate({ status: ev.status, sourceState: 'FRESH' }), gate.gate);
    assert.equal(attempt.http, gate.gate === 'CLEAR' ? 204 : 400);
    assert.equal(attempt.statusAfter, gate.gate === 'CLEAR' ? 'Done' : 'Backlog');
    assert.equal(energyBasis(ev) === 'UNKNOWN' ? undefined : ev.misassignedWh, gate.misassignedWh);
    assert.equal(
      energyBasis(ev) === 'UNKNOWN' ? undefined : ev.misassignedIntervalCount,
      gate.misassignedIntervals,
    );
    if (step === 'replay-preview') {
      const trial = evaluateMeterChange(
        { ...parsed.input, proposedCutoverIso: parsed.input.authorizedCutoverIso },
        ev,
      );
      assert.equal(trial.inputDigest, find('replay-corrected').propertyAfter.inputDigest);
      assert.equal(verifyOppositeDeltas(parsed.input, ev), true);
      assert.equal(proof.saved.digestPrefix, ev.inputDigest.slice(0, 12));
      assert.equal(proof.saved.gate, gate.gate);
      assert.equal(proof.saved.misassignedWh, ev.misassignedWh);
      assert.equal(proof.whatIf.verdict, trial.status);
      assert.equal(proof.whatIf.misassignedWh, trial.misassignedWh);
      assert.equal(proof.whatIf.simulationOnly, true);
      assert.equal(proof.unchangedOnReread, true);
    }
  });
}

function verifyOppositeDeltas(
  input: Parameters<typeof decisionBrief>[0],
  ev: Parameters<typeof decisionBrief>[1],
) {
  const brief = decisionBrief(input, ev);
  assert.deepEqual(
    brief.registerChanges?.map((x) => x.deltaWh).sort((a, b) => a - b),
    [-2151, 2151],
  );
  return brief.equalEnergyWrongRegisters;
}

test('recorded transition and index distinguish no review, stale, missing and proven zero', () => {
  assert.equal(find('replay-unreviewed').http, 400);
  assert.equal(find('replay-unreviewed').propertyAfter, null);
  const stale = find('replay-stale');
  assert.equal(stale.http, 400);
  assert.equal(stale.propertyAfter.gate, 'STALE');
  assert.equal(stale.propertyAfter.inputDigest, find('replay-preview').propertyAfter.inputDigest);
  assert.deepEqual(
    workflow.jqlThree.rows.map((row: { wh: number | null }) => row.wh),
    [0, null, 75210],
  );
  assert.deepEqual(workflow.jqlPair.queries[0].issues, ['GRID-7']);
  assert.deepEqual(workflow.jqlPair.queries[1].issues, ['GRID-8']);
});
