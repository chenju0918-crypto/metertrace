import assert from 'node:assert/strict';
import test from 'node:test';
import { PRIMARY_SAMPLE_INPUT } from '../src/domain/sampleData';
import { createMeterTraceRuntime } from '../src/index';
import {
  createReviewStore,
  JiraIssueSnapshot,
  ReviewStoreAdapters,
} from '../src/services/reviewStore';

function createMemoryFixture() {
  const kvsMap = new Map<string, unknown>();
  const issues = new Map<string, JiraIssueSnapshot>([
    [
      '10042',
      {
        id: '10042',
        key: 'GRID-42',
        summary: 'Replace meter MTR-8842',
        statusName: 'In Review',
        updated: '2026-12-10T10:00:00.000Z',
        materialFingerprint: 'fp-10042',
      },
    ],
  ]);
  const deniedAccounts = new Set<string>(['unauthorized-user']);
  let currentCaller = 'reviewer-1';
  let commentSeq = 0;

  const adapters: ReviewStoreAdapters = {
    get: async <T,>(key: string) => kvsMap.get(key) as T | undefined,
    set: async (key: string, value: unknown) => {
      kvsMap.set(key, JSON.parse(JSON.stringify(value)));
    },
    listByPrefix: async <T,>(prefix: string, limit: number) => {
      const out: Array<{ key: string; value: T }> = [];
      for (const [key, value] of kvsMap.entries()) {
        if (key.startsWith(prefix)) {
          out.push({ key, value: JSON.parse(JSON.stringify(value)) as T });
          if (out.length >= limit) break;
        }
      }
      return out;
    },
    fetchJiraIssue: async (issueIdOrKey: string) => {
      if (deniedAccounts.has(currentCaller)) {
        return {
          ok: false,
          status: 403,
          error: `Access denied reading Jira issue "${issueIdOrKey}".`,
        };
      }
      const normalized = issueIdOrKey.toUpperCase();
      for (const issue of issues.values()) {
        if (issue.id === issueIdOrKey || issue.key.toUpperCase() === normalized) {
          return { ok: true, issue: { ...issue } };
        }
      }
      return {
        ok: false,
        status: 404,
        error: `Jira issue "${issueIdOrKey}" was not found.`,
      };
    },
    postJiraComment: async (issueId: string) => {
      if (deniedAccounts.has(currentCaller)) {
        return { ok: false, status: 403, error: 'Forbidden' };
      }
      const issue = issues.get(issueId);
      if (!issue) return { ok: false, status: 404, error: 'Missing issue' };
      commentSeq += 1;
      // Jira advances issue.fields.updated when a comment is added
      issue.updated = `2026-12-10T10:0${commentSeq}:00.000Z`;
      return { ok: true, commentId: `c-${commentSeq}` };
    },
  };

  const store = createReviewStore(adapters);
  const runtime = createMeterTraceRuntime({
    store,
    inspectDependencies: async () => ({
      availability: 'PARTIAL_PERMISSION_FILTERED',
      note: 'Simulated check',
      dependencies: [],
    }),
  });

  return {
    kvsMap,
    issues,
    store,
    runtime,
    setCaller: (accountId: string) => {
      currentCaller = accountId;
    },
  };
}

test('sample reviews are isolated per caller and idempotent on repeat opens', async () => {
  const fx = createMemoryFixture();
  const s1 = await fx.store.getOrCreateSampleReview('caller-a');
  assert.equal(s1.latestEvaluation.misassignedIntervalCount, 6);

  const edited = await fx.store.updateAndRecheckSampleReview('caller-a', {
    ...s1.input,
    proposedCutoverIso: '2026-12-10T10:15:00Z',
  });
  assert.equal(edited.latestEvaluation.misassignedIntervalCount, 3);
  assert.equal(edited.revisions.length, 2);

  // Opening again without reset preserves caller-a edits
  const reopened = await fx.store.getOrCreateSampleReview('caller-a');
  assert.equal(reopened.latestEvaluation.misassignedIntervalCount, 3);

  // Separate caller-b gets independent fresh sample
  const s2 = await fx.store.getOrCreateSampleReview('caller-b');
  assert.equal(s2.latestEvaluation.misassignedIntervalCount, 6);
});

test('issue reviews survive key renames, block unauthorized callers, and detect real staleness', async () => {
  const fx = createMemoryFixture();

  // Save passing review bound to GRID-42 (issue ID 10042)
  const saved = await fx.store.saveAndRecheckIssueReview({
    issueIdOrKey: 'GRID-42',
    accountId: 'reviewer-1',
    input: {
      ...PRIMARY_SAMPLE_INPUT,
      proposedCutoverIso: '2026-12-10T10:00:00Z',
    },
  });
  assert.equal(saved.ok, true);
  if (!saved.ok) return;
  assert.equal(saved.record.latestEvaluation.status, 'PASSED');
  assert.equal(saved.record.sourceState, 'FRESH');

  // Posting evidence comment bumps Jira updated timestamp, yet store stays FRESH
  const commented = await fx.store.postVerificationCommentAsUser('GRID-42');
  assert.equal(commented.ok, true);
  if (!commented.ok) return;
  assert.equal(commented.record.sourceState, 'FRESH');

  // Rename issue key GRID-42 -> OPS-99 while preserving numeric ID 10042
  const issue = fx.issues.get('10042')!;
  issue.key = 'OPS-99';
  const afterRename = await fx.store.getIssueReviewAsUser('OPS-99');
  assert.equal(afterRename.ok, true);
  assert.equal(afterRename.ok && afterRename.exists && afterRename.record.jiraIssueKey, 'OPS-99');
  assert.equal(afterRename.ok && afterRename.exists && afterRename.record.sourceState, 'FRESH');

  // Unauthorized caller cannot read KVS record via store or Rovo/MCP action
  fx.setCaller('unauthorized-user');
  const blockedList = await fx.store.listAccessibleIssueReviews();
  assert.equal(blockedList.length, 0);

  const blockedAction = await fx.runtime.reviewMeterChangeAction(
    { issueKey: 'OPS-99' },
    { accountId: 'unauthorized-user' },
  );
  assert.equal((blockedAction as { ok?: boolean }).ok, false);
  assert.equal((blockedAction as { statusCode?: number }).statusCode, 403);

  // Restore authorized caller and verify selfGenerated triggers are ignored while external updates mark STALE
  fx.setCaller('reviewer-1');
  await fx.runtime.onJiraIssueEvent({
    eventType: 'avi:jira:updated:issue',
    selfGenerated: true,
    issue: { id: '10042', key: 'OPS-99' },
    changelog: { items: [{ field: 'comment' }] },
  });
  const stillFresh = await fx.store.getIssueReviewAsUser('OPS-99');
  assert.equal(stillFresh.ok && stillFresh.exists && stillFresh.record.sourceState, 'FRESH');

  await fx.runtime.onJiraIssueEvent({
    eventType: 'avi:jira:updated:issue',
    selfGenerated: false,
    issue: { id: '10042', key: 'OPS-99' },
    changelog: { items: [{ field: 'description' }] },
  });
  const nowStale = await fx.store.getIssueReviewAsUser('OPS-99');
  assert.equal(nowStale.ok && nowStale.exists && nowStale.record.sourceState, 'STALE_SOURCE_UPDATED');

  // Delete event marks SOURCE_DELETED
  await fx.runtime.onJiraIssueEvent({
    eventType: 'avi:jira:deleted:issue',
    selfGenerated: false,
    issue: { id: '10042', key: 'OPS-99' },
  });
  const rawAfterDelete = fx.kvsMap.get('issue:10042') as { sourceState: string };
  assert.equal(rawAfterDelete.sourceState, 'SOURCE_DELETED');
});

test('Rovo/MCP actions review-meter-change and compare-cutover-boundary stay non-mutating', async () => {
  const fx = createMemoryFixture();
  const inspectSample = (await fx.runtime.reviewMeterChangeAction(
    { issueKey: 'SAMPLE' },
    { accountId: 'mcp-judge' },
  )) as Record<string, unknown>;

  assert.equal(inspectSample.status, 'FAILED');
  assert.equal(inspectSample.totalEnergyDeltaWh, 0);
  assert.equal(inspectSample.misassignedIntervalCount, 6);
  assert.equal(inspectSample.misassignedWh, 3000);

  const sim1015 = (await fx.runtime.compareCutoverBoundaryAction(
    { issueKey: 'SAMPLE', proposedCutoverIso: '2026-12-10T10:15:00Z' },
    { accountId: 'mcp-judge' },
  )) as Record<string, unknown>;

  assert.equal(sim1015.simulationOnly, true);
  assert.equal(sim1015.status, 'FAILED');
  assert.equal(sim1015.misassignedIntervalCount, 3);
  assert.equal(sim1015.misassignedWh, 1500);

  // Saved sample state remains unchanged at 10:30Z after compare-cutover-boundary
  const afterSim = (await fx.runtime.reviewMeterChangeAction(
    { issueKey: 'SAMPLE' },
    { accountId: 'mcp-judge' },
  )) as Record<string, unknown>;
  assert.equal(afterSim.proposedCutoverIso, '2026-12-10T10:30:00Z');
  assert.equal(afterSim.misassignedIntervalCount, 6);
});
