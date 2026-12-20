import assert from 'node:assert/strict';
import test from 'node:test';
import { PRIMARY_SAMPLE_INPUT } from '../src/domain/sampleData';
import { evaluateMeterChange, MeterEvaluationInput } from '../src/domain/meterReplayEngine';
import { createReleaseValidator } from '../src/releaseValidator';
import type { StoredReviewRecord } from '../src/services/reviewStore';

function recordFor(
  input: MeterEvaluationInput,
  sourceState: StoredReviewRecord['sourceState'] = 'FRESH',
  staleReason: string | null = null,
): StoredReviewRecord {
  const evaluation = evaluateMeterChange(input, null);
  return {
    reviewId: 'JIRA-10042',
    kind: 'JIRA_ISSUE',
    ownerAccountId: 'reviewer-1',
    jiraIssueId: '10042',
    jiraIssueKey: 'GRID-42',
    jiraIssueSummary: 'Replace meter',
    jiraIssueStatus: 'Ready for settlement',
    sourceIssueUpdatedAt: '2026-12-10T10:00:00.000Z',
    sourceMaterialFingerprint: 'fp-42',
    sourceState,
    staleReason,
    staleDetectedAtIso: null,
    input,
    latestEvaluation: evaluation,
    revisions: [
      {
        revisionNumber: 3,
        evaluatedAtIso: '2026-12-10T10:00:00.000Z',
        actorAccountId: 'reviewer-1',
        status: evaluation.status,
        authorizedCutoverIso: input.authorizedCutoverIso,
        proposedCutoverIso: input.proposedCutoverIso,
        misassignedIntervalCount: evaluation.misassignedIntervalCount,
        misassignedWh: evaluation.misassignedWh,
        totalEnergyDeltaWh: evaluation.totalEnergyDeltaWh,
        changedIntervalCount: 0,
        inputDigest: evaluation.inputDigest,
        summaryHeadline: evaluation.summaryHeadline,
        sourceIssueUpdatedAt: null,
      },
    ],
    lastCommentId: null,
    lastCommentAtIso: null,
    createdAtIso: '2026-12-10T10:00:00.000Z',
    updatedAtIso: '2026-12-10T10:00:00.000Z',
  };
}

const event = { issue: { id: '10042', key: 'GRID-42' } };

test('release validator blocks a work order with no verification', async () => {
  const validate = createReleaseValidator({ getRecord: async () => undefined });
  const res = await validate(event);
  assert.equal(res.result, false);
  assert.match(res.errorMessage || '', /no verification exists for GRID-42/);
});

test('release validator blocks misassigned settlement energy with interval count and kWh', async () => {
  const validate = createReleaseValidator({ getRecord: async () => recordFor(PRIMARY_SAMPLE_INPUT) });
  const res = await validate(event);
  assert.equal(res.result, false);
  assert.match(res.errorMessage || '', /6 intervals \(3\.000 kWh\) would settle to the wrong register/);
  assert.match(res.errorMessage || '', /Rev #3, sha256:[0-9a-f]{12}/);
});

test('release validator blocks a stale verification and names what changed', async () => {
  const passing = { ...PRIMARY_SAMPLE_INPUT, proposedCutoverIso: '2026-12-10T10:00:00Z' };
  const validate = createReleaseValidator({
    getRecord: async () =>
      recordFor(passing, 'STALE_SOURCE_UPDATED', 'Jira issue GRID-42 updated fields: description.'),
  });
  const res = await validate(event);
  assert.equal(res.result, false);
  assert.match(res.errorMessage || '', /changed after the last verification/);
  assert.match(res.errorMessage || '', /updated fields: description/);
});

test('release validator blocks insufficient evidence separately from misassignment', async () => {
  const noOffset = { ...PRIMARY_SAMPLE_INPUT, proposedCutoverIso: '2026-12-10T10:00:00' };
  const validate = createReleaseValidator({ getRecord: async () => recordFor(noOffset) });
  const res = await validate(event);
  assert.equal(res.result, false);
  assert.match(res.errorMessage || '', /evidence is insufficient/);
});

test('release validator allows only a fresh, passing verification', async () => {
  const passing = { ...PRIMARY_SAMPLE_INPUT, proposedCutoverIso: '2026-12-10T10:00:00Z' };
  const validate = createReleaseValidator({
    getRecord: async () => recordFor(passing),
    getLiveIssueFreshness: live,
  });
  assert.deepEqual(await validate(event), { result: true });
});

test('release validator fails closed when storage cannot be read or the issue is unknown', async () => {
  const broken = createReleaseValidator({
    getRecord: async () => {
      throw new Error('storage unavailable');
    },
  });
  assert.equal((await broken(event)).result, false);
  assert.equal((await broken({})).result, false);
});

test('previous policy cannot authorize release after upgrade', async () => {
  const record = recordFor({
    ...PRIMARY_SAMPLE_INPUT,
    proposedCutoverIso: PRIMARY_SAMPLE_INPUT.authorizedCutoverIso,
  });
  record.latestEvaluation.policyVersion = 'metertrace-policy-v1';
  const result = await createReleaseValidator({ getRecord: async () => record })(event);
  assert.equal(result.result, false);
  assert.match(result.errorMessage || '', /rules changed/);
});

async function live() {
  return { updated: '2026-12-10T10:00:00.000Z', materialFingerprint: 'fp-42' };
}

test('transition edits to evidence require a separate save and review, including cleared description', async () => {
  const passing = recordFor({
    ...PRIMARY_SAMPLE_INPUT,
    proposedCutoverIso: PRIMARY_SAMPLE_INPUT.authorizedCutoverIso,
  });
  const validate = createReleaseValidator({
    getRecord: async () => passing,
    getLiveIssueFreshness: live,
  });
  for (const field of ['description', 'summary', 'attachment', 'attachments']) {
    const result = await validate({ ...event, modifiedFields: { [field]: null } });
    assert.equal(result.result, false);
    assert.match(result.errorMessage!, /separately/);
  }
  assert.equal((await validate({ ...event, modifiedFields: { priority: 'high' } })).result, true);
});

test('a sample, a different ticket, absent live evidence, and inconsistent passing records cannot release', async () => {
  const passing = () =>
    recordFor({ ...PRIMARY_SAMPLE_INPUT, proposedCutoverIso: PRIMARY_SAMPLE_INPUT.authorizedCutoverIso });
  const reject = async (rec: StoredReviewRecord) => {
    const check = createReleaseValidator({ getRecord: async () => rec, getLiveIssueFreshness: live });
    assert.equal((await check(event)).result, false);
  };
  await reject({ ...passing(), kind: 'SAMPLE_SANDBOX' });
  await reject({ ...passing(), jiraIssueId: '10043' });
  await reject({ ...passing(), sourceMaterialFingerprint: null });
  await reject({ ...passing(), revisions: [] });
  await reject({ ...passing(), input: PRIMARY_SAMPLE_INPUT });
  const changed = passing();
  changed.input = { ...changed.input, oldRegisterId: 'ANOTHER' };
  await reject(changed);
  const check = createReleaseValidator({ getRecord: async () => passing() });
  assert.equal((await check(event)).result, false);
});
