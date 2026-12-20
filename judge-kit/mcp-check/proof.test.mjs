import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readObject, chooseTool, compareProof } from './proof.mjs';

const key = 'PWR-11';
const baseline = {
  jiraIssueKey: key,
  sourceState: 'FRESH',
  releaseGate: 'BLOCKED',
  inputDigest: 'a'.repeat(64),
  revision: 1,
  status: 'FAILED',
  misassignedWh: 2151,
};
const at = '2026-12-11T14:00:00+10:00';
const trial = {
  jiraIssueKey: key,
  status: 'PASSED',
  inputDigest: 'b'.repeat(64),
  misassignedWh: 0,
  simulationOnly: true,
  savedInputDigest: baseline.inputDigest,
  savedReleaseGate: 'BLOCKED',
  requiresReverification: true,
  testedProposedCutoverIso: at,
};

test('the report is limited to decisions and a digest prefix', () => {
  const out = compareProof(key, baseline, trial, baseline, at);
  assert.equal(out.saved.gate, 'BLOCKED');
  assert.equal(out.whatIf.misassignedWh, 0);
  assert.equal(out.unchangedOnReread, true);
  assert.ok(!JSON.stringify(out).includes(key));
  assert.throws(() => compareProof(key, baseline, { ...trial, simulationOnly: false }, baseline, at));
  assert.throws(() => compareProof(key, baseline, trial, { ...baseline, revision: 2 }, at));
  assert.throws(() =>
    compareProof(key, baseline, trial, { ...baseline, sourceState: 'STALE_SOURCE_UPDATED' }, at),
  );
});
test('JSON, typed content, tool errors and consent text are distinguished', () => {
  assert.deepEqual(readObject({ content: [{ type: 'text', text: JSON.stringify(baseline) }] }), baseline);
  assert.deepEqual(readObject({ structuredContent: { data: baseline } }), baseline);
  assert.throws(() => readObject({ isError: true, content: [{ text: 'invalid' }] }));
  assert.throws(() => readObject({ content: [{ text: 'consent required' }] }));
});
test('ambiguous names and mismatched schemas stop the check', () => {
  const tool = {
    name: 'review-meter-change',
    inputSchema: { properties: { issueKey: { type: 'string' } } },
  };
  assert.equal(chooseTool([tool], tool.name, ['issueKey']), tool.name);
  assert.throws(() => chooseTool([tool, tool], tool.name, ['issueKey']));
  assert.throws(() => chooseTool([tool], tool.name, ['proposedCutoverIso']));
});
