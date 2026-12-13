import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseIntervalCsv } from '../src/domain/csvParser';
import { evaluateMeterChange, MeterEvaluationInput } from '../src/domain/meterReplayEngine';
import { computeReleaseGate, ReleaseGateProperty } from '../src/domain/releaseGate';
import { PRIMARY_SAMPLE_INPUT } from '../src/domain/sampleData';
import { extractWorkOrderContext, WorkOrderExtraction } from '../src/domain/workOrderExtractor';
import { createMeterTraceRuntime } from '../src/index';
import { createReleaseValidator } from '../src/releaseValidator';
import {
  createReviewStore,
  JiraIssueSnapshot,
  ReviewStoreAdapters,
  StoredReviewRecord,
} from '../src/services/reviewStore';

function buildFixture(options?: {
  onBeforeCommentReturn?: (issue: JiraIssueSnapshot, kvsMap: Map<string, unknown>) => void;
}) {
  const kvsMap = new Map<string, unknown>();
  const publishedGates: ReleaseGateProperty[] = [];
  let currentCaller = 'reviewer-1';
  const denied = new Set(['unauthorized-user']);
  let extractionResult: WorkOrderExtraction | null = extractWorkOrderContext({
    summary: 'Replace meter MTR-8842',
    descriptionText:
      'Authorized field cutover for NMI-4102938471 / MTR-8842. Outgoing register: REG-A1. Incoming register: REG-B2.\n' +
      'Authorized work-order cutover timestamp: 2026-12-10T10:00:00Z.\n' +
      'Proposed standing-data register effective timestamp: 2026-12-10T10:00:00Z.',
    intervalsCsv: {
      attachmentId: 'a1',
      filename: 'reads.csv',
      csvText: 'interval_start,wh,duration_minutes\n2026-12-10T09:55:00Z,500,5\n2026-12-10T10:00:00Z,500,5',
    },
  });

  const issue: JiraIssueSnapshot = {
    id: '10099',
    key: 'GRID-99',
    summary: 'Replace meter MTR-8842',
    statusName: 'In Review',
    updated: '2026-12-10T10:00:00.000Z',
    materialFingerprint: 'fp-initial',
  };

  const adapters: ReviewStoreAdapters = {
    get: async <T,>(key: string) => {
      const val = kvsMap.get(key);
      return val === undefined ? undefined : (JSON.parse(JSON.stringify(val)) as T);
    },
    set: async (key: string, value: unknown) => {
      kvsMap.set(key, JSON.parse(JSON.stringify(value)));
    },
    listByPrefix: async <T,>(prefix: string, limit: number) =>
      [...kvsMap.entries()]
        .filter(([k]) => k.startsWith(prefix))
        .slice(0, limit)
        .map(([key, value]) => ({ key, value: JSON.parse(JSON.stringify(value)) as T })),
    fetchJiraIssue: async (idOrKey: string) => {
      if (denied.has(currentCaller)) {
        return { ok: false, status: 403, error: `Access denied reading Jira issue "${idOrKey}".` };
      }
      if (idOrKey === issue.id || idOrKey.toUpperCase() === issue.key) {
        return { ok: true, issue: { ...issue } };
      }
      return { ok: false, status: 404, error: `Not found: ${idOrKey}` };
    },
    postJiraComment: async (issueId: string) => {
      if (denied.has(currentCaller)) {
        return { ok: false, status: 403, error: 'Forbidden' };
      }
      if (issueId !== issue.id) return { ok: false, status: 404, error: 'Not found' };
      issue.updated = '2026-12-10T10:05:00.000Z';
      options?.onBeforeCommentReturn?.(issue, kvsMap);
      return { ok: true, commentId: 'comment-99' };
    },
    publishReleaseGate: async (_issueId, prop) => {
      publishedGates.push(prop);
    },
  };

  const store = createReviewStore(adapters);
  const runtime = createMeterTraceRuntime({
    store,
    inspectDependencies: async () => ({
      availability: 'PARTIAL_PERMISSION_FILTERED',
      note: 'Simulated',
      dependencies: [],
    }),
    readWorkOrderContext: async () => extractionResult,
  });

  return {
    kvsMap,
    issue,
    store,
    runtime,
    publishedGates,
    setCaller: (id: string) => {
      currentCaller = id;
    },
    setExtraction: (next: WorkOrderExtraction | null) => {
      extractionResult = next;
    },
  };
}

// ---------------------------------------------------------------------------
// 1. Gate-bypass prevention in postVerificationCommentAsUser
// ---------------------------------------------------------------------------

test('posting a verification comment on a STALE review is rejected (409) and never clears STALE or overwrites fingerprint', async () => {
  const fx = buildFixture();
  const passingInput: MeterEvaluationInput = {
    ...PRIMARY_SAMPLE_INPUT,
    proposedCutoverIso: '2026-12-10T10:00:00Z',
  };
  const saved = await fx.store.saveAndRecheckIssueReview({
    issueIdOrKey: 'GRID-99',
    accountId: 'reviewer-1',
    input: passingInput,
  });
  assert.equal(saved.ok, true);
  assert.equal(fx.publishedGates.at(-1)?.gate, 'CLEAR');

  // Work order description edited materially -> becomes STALE
  fx.issue.materialFingerprint = 'fp-modified';
  fx.issue.updated = '2026-12-10T10:02:00.000Z';

  const commentRes = await fx.store.postVerificationCommentAsUser('GRID-99');
  assert.equal(commentRes.ok, false);
  if (!commentRes.ok) {
    assert.equal(commentRes.status, 409);
    assert.match(commentRes.error, /stale/i);
  }

  // Authoritative KVS record MUST still be STALE with original fingerprint
  const stored = fx.kvsMap.get('issue:10099') as StoredReviewRecord;
  assert.equal(stored.sourceState, 'STALE_SOURCE_UPDATED');
  assert.equal(stored.sourceMaterialFingerprint, 'fp-initial');
  assert.equal(computeReleaseGate({ status: stored.latestEvaluation.status, sourceState: stored.sourceState }), 'STALE');
});

test('concurrent material edit during comment POST flips record STALE and preserves original fingerprint', async () => {
  const fx = buildFixture({
    onBeforeCommentReturn: (issue) => {
      // Simulate another user editing the description while the comment API call is in flight
      issue.materialFingerprint = 'fp-concurrent-edit';
    },
  });
  await fx.store.saveAndRecheckIssueReview({
    issueIdOrKey: 'GRID-99',
    accountId: 'reviewer-1',
    input: { ...PRIMARY_SAMPLE_INPUT, proposedCutoverIso: '2026-12-10T10:00:00Z' },
  });

  const commentRes = await fx.store.postVerificationCommentAsUser('GRID-99');
  assert.equal(commentRes.ok, true);
  if (commentRes.ok) {
    assert.equal(commentRes.record.sourceState, 'STALE_SOURCE_UPDATED');
    assert.equal(commentRes.record.sourceMaterialFingerprint, 'fp-initial');
  }
  assert.equal(fx.publishedGates.at(-1)?.gate, 'STALE');
});

test('concurrent STALE trigger or newer revision during comment POST is never clobbered (isolated comment key)', async () => {
  const fx = buildFixture({
    onBeforeCommentReturn: (_issue, kvsMap) => {
      // Simulate an async trigger marking STALE and bumping revision while comment POST is in flight
      const cur = kvsMap.get('issue:10099') as StoredReviewRecord;
      kvsMap.set('issue:10099', {
        ...cur,
        sourceState: 'STALE_SOURCE_UPDATED',
        staleReason: 'Concurrent trigger fired mid-comment.',
      });
    },
  });
  await fx.store.saveAndRecheckIssueReview({
    issueIdOrKey: 'GRID-99',
    accountId: 'reviewer-1',
    input: { ...PRIMARY_SAMPLE_INPUT, proposedCutoverIso: '2026-12-10T10:00:00Z' },
  });

  const commentRes = await fx.store.postVerificationCommentAsUser('GRID-99');
  assert.equal(commentRes.ok, true);
  const stored = fx.kvsMap.get('issue:10099') as StoredReviewRecord;
  assert.equal(stored.sourceState, 'STALE_SOURCE_UPDATED');
  assert.equal(stored.staleReason, 'Concurrent trigger fired mid-comment.');
  assert.equal(fx.kvsMap.has('comment:10099'), true);
});

test('deleted record during comment POST is never resurrected into KVS', async () => {
  const fx = buildFixture({
    onBeforeCommentReturn: (_issue, kvsMap) => {
      kvsMap.delete('issue:10099');
    },
  });
  await fx.store.saveAndRecheckIssueReview({
    issueIdOrKey: 'GRID-99',
    accountId: 'reviewer-1',
    input: { ...PRIMARY_SAMPLE_INPUT, proposedCutoverIso: '2026-12-10T10:00:00Z' },
  });

  const commentRes = await fx.store.postVerificationCommentAsUser('GRID-99');
  assert.equal(commentRes.ok, false);
  if (!commentRes.ok) {
    assert.equal(commentRes.status, 404);
  }
  assert.equal(fx.kvsMap.has('issue:10099'), false);
});

test('legacy record without materialFingerprint fails closed to STALE when updated changes after comment POST (no timestamp exemption)', async () => {
  const fx = buildFixture();
  fx.issue.materialFingerprint = undefined;
  await fx.store.saveAndRecheckIssueReview({
    issueIdOrKey: 'GRID-99',
    accountId: 'reviewer-1',
    input: { ...PRIMARY_SAMPLE_INPUT, proposedCutoverIso: '2026-12-10T10:00:00Z' },
  });
  const savedBefore = fx.kvsMap.get('issue:10099') as StoredReviewRecord;
  assert.equal(savedBefore.sourceMaterialFingerprint, null);

  // Comment POST bumps issue.updated; without a cryptographic materialFingerprint,
  // MeterTrace conservatively flags STALE instead of exempting the timestamp change.
  const commentRes = await fx.store.postVerificationCommentAsUser('GRID-99');
  assert.equal(commentRes.ok, true);
  if (commentRes.ok) {
    assert.equal(commentRes.record.sourceState, 'STALE_SOURCE_UPDATED');
  }
  const stored = fx.kvsMap.get('issue:10099') as StoredReviewRecord;
  assert.equal(stored.sourceState, 'STALE_SOURCE_UPDATED');
});

// ---------------------------------------------------------------------------
// 2. Race-free workflow validator (live freshness + non-misassignment failures)
// ---------------------------------------------------------------------------

test('workflow validator blocks release when Jira changed materially before async trigger fired', async () => {
  const fx = buildFixture();
  const saved = await fx.store.saveAndRecheckIssueReview({
    issueIdOrKey: 'GRID-99',
    accountId: 'reviewer-1',
    input: { ...PRIMARY_SAMPLE_INPUT, proposedCutoverIso: '2026-12-10T10:00:00Z' },
  });
  assert.equal(saved.ok, true);

  // KVS still says FRESH + CLEAR (trigger has not fired yet), but live Jira fingerprint changed
  const validator = createReleaseValidator({
    getRecord: async () => fx.kvsMap.get('issue:10099') as StoredReviewRecord,
    getLiveIssueFreshness: async () => ({
      updated: '2026-12-10T10:01:00.000Z',
      materialFingerprint: 'fp-edited-before-trigger',
    }),
  });

  const res = await validator({ issue: { id: '10099', key: 'GRID-99' } });
  assert.equal(res.result, false);
  assert.match(res.errorMessage || '', /changed materially after the last verification/);
});

test('workflow validator fails closed if live Jira freshness check fails or returns null', async () => {
  const fx = buildFixture();
  await fx.store.saveAndRecheckIssueReview({
    issueIdOrKey: 'GRID-99',
    accountId: 'reviewer-1',
    input: { ...PRIMARY_SAMPLE_INPUT, proposedCutoverIso: '2026-12-10T10:00:00Z' },
  });

  const throwingValidator = createReleaseValidator({
    getRecord: async () => fx.kvsMap.get('issue:10099') as StoredReviewRecord,
    getLiveIssueFreshness: async () => {
      throw new Error('Jira 503');
    },
  });
  assert.equal((await throwingValidator({ issue: { id: '10099', key: 'GRID-99' } })).result, false);

  const nullValidator = createReleaseValidator({
    getRecord: async () => fx.kvsMap.get('issue:10099') as StoredReviewRecord,
    getLiveIssueFreshness: async () => null,
  });
  assert.equal((await nullValidator({ issue: { id: '10099', key: 'GRID-99' } })).result, false);

  const matchingValidator = createReleaseValidator({
    getRecord: async () => fx.kvsMap.get('issue:10099') as StoredReviewRecord,
    getLiveIssueFreshness: async () => ({
      updated: fx.issue.updated,
      materialFingerprint: 'fp-initial',
    }),
  });
  assert.deepEqual(await matchingValidator({ issue: { id: '10099', key: 'GRID-99' } }), { result: true });
});

test('workflow validator describes overlap, gap, and duplicate failures accurately (not "0 intervals")', async () => {
  const overlapInput: MeterEvaluationInput = {
    reviewId: 'JIRA-10099',
    nmiOrMeterId: 'MTR-8842',
    oldRegisterId: 'REG-A1',
    newRegisterId: 'REG-B2',
    authorizedCutoverIso: '2026-12-10T10:00:00Z',
    proposedCutoverIso: '2026-12-10T10:00:00Z',
    proposedSegments: [
      { segmentId: 's1', registerId: 'REG-A1', startIso: null, endIso: '2026-12-10T10:15:00Z' },
      { segmentId: 's2', registerId: 'REG-B2', startIso: '2026-12-10T10:00:00Z', endIso: null },
    ],
    intervals: [
      { intervalStartIso: '2026-12-10T10:00:00Z', durationMinutes: 5, wh: 500 },
      { intervalStartIso: '2026-12-10T10:05:00Z', durationMinutes: 5, wh: 500 },
    ],
  };
  const ev = evaluateMeterChange(overlapInput, null);
  assert.equal(ev.status, 'FAILED');
  assert.equal(ev.misassignedIntervalCount, 0);
  assert.equal(ev.overlapCount, 2);

  const rec: StoredReviewRecord = {
    reviewId: 'JIRA-10099',
    kind: 'JIRA_ISSUE',
    ownerAccountId: 'reviewer-1',
    jiraIssueId: '10099',
    jiraIssueKey: 'GRID-99',
    jiraIssueSummary: 'Overlap test',
    jiraIssueStatus: 'Review',
    sourceIssueUpdatedAt: '2026-12-10T10:00:00.000Z',
    sourceMaterialFingerprint: 'fp-1',
    sourceState: 'FRESH',
    staleReason: null,
    staleDetectedAtIso: null,
    input: overlapInput,
    latestEvaluation: ev,
    revisions: [],
    lastCommentId: null,
    lastCommentAtIso: null,
    createdAtIso: '2026-12-10T10:00:00.000Z',
    updatedAtIso: '2026-12-10T10:00:00.000Z',
  };

  const validator = createReleaseValidator({ getRecord: async () => rec });
  const res = await validator({ issue: { id: '10099', key: 'GRID-99' } });
  assert.equal(res.result, false);
  assert.match(res.errorMessage || '', /2 overlapping register windows/);
  assert.doesNotMatch(res.errorMessage || '', /0 intervals/);
});

// ---------------------------------------------------------------------------
// 3. Fail-closed Re-verify on broken CSV, attachment error, or Jira read error
// ---------------------------------------------------------------------------

test('Re-verify fails closed (422) when attached CSV is corrupted and does not clear STALE gate', async () => {
  const fx = buildFixture();
  await fx.store.saveAndRecheckIssueReview({
    issueIdOrKey: 'GRID-99',
    accountId: 'reviewer-1',
    input: { ...PRIMARY_SAMPLE_INPUT, proposedCutoverIso: '2026-12-10T10:00:00Z' },
  });

  // Corrupted CSV uploaded -> triggers STALE
  fx.issue.materialFingerprint = 'fp-bad-csv';
  fx.setExtraction(
    extractWorkOrderContext({
      summary: 'Replace meter MTR-8842',
      descriptionText:
        'Authorized work-order cutover: 2026-12-10T10:00:00Z. Proposed effective time: 2026-12-10T10:00:00Z.',
      intervalsCsv: {
        attachmentId: 'a2',
        filename: 'corrupt.csv',
        csvText: 'interval_start,wh\n2026-12-10T10:00:00Z,not-a-number',
      },
    }),
  );

  const res = (await fx.runtime.recheckIssueReviewAgainstJira('GRID-99', 'reviewer-1')) as {
    ok: boolean;
    status?: number;
    error?: string;
  };
  assert.equal(res.ok, false);
  assert.equal(res.status, 422);
  assert.match(res.error || '', /CSV failed validation/i);

  const stored = fx.kvsMap.get('issue:10099') as StoredReviewRecord;
  assert.equal(stored.sourceState, 'STALE_SOURCE_UPDATED');
  assert.equal(stored.sourceMaterialFingerprint, 'fp-initial');
});

test('Re-verify fails closed (422/502) when attachment cannot be read or context read returns null', async () => {
  const fx = buildFixture();
  await fx.store.saveAndRecheckIssueReview({
    issueIdOrKey: 'GRID-99',
    accountId: 'reviewer-1',
    input: { ...PRIMARY_SAMPLE_INPUT, proposedCutoverIso: '2026-12-10T10:00:00Z' },
  });
  fx.issue.materialFingerprint = 'fp-unreadable';

  fx.setExtraction(
    extractWorkOrderContext({
      summary: 'Replace meter MTR-8842',
      descriptionText: 'Authorized cutover: 2026-12-10T10:00:00Z.',
      attachmentError: 'Attachment huge.csv exceeds 512 KB.',
      attachmentNote: 'Attachment huge.csv exceeds 512 KB.',
    }),
  );
  const oversizeRes = (await fx.runtime.recheckIssueReviewAgainstJira('GRID-99', 'reviewer-1')) as {
    ok: boolean;
    status?: number;
  };
  assert.equal(oversizeRes.ok, false);
  assert.equal(oversizeRes.status, 422);

  fx.setExtraction(null);
  const nullRes = (await fx.runtime.recheckIssueReviewAgainstJira('GRID-99', 'reviewer-1')) as {
    ok: boolean;
    status?: number;
  };
  assert.equal(nullRes.ok, false);
  assert.equal(nullRes.status, 502);

  const stored = fx.kvsMap.get('issue:10099') as StoredReviewRecord;
  assert.equal(stored.sourceState, 'STALE_SOURCE_UPDATED');
});

// ---------------------------------------------------------------------------
// 4. Judge Kit negative case + CSV BOM + impossible UTC offsets + AuthZ
// ---------------------------------------------------------------------------

test('Judge Kit negative case yields INSUFFICIENT_EVIDENCE and BLOCKED gate without guessing', async () => {
  const negText = readFileSync(join(process.cwd(), 'judge-kit', 'negative-case-description.txt'), 'utf8');
  const ctx = extractWorkOrderContext({
    summary: 'Replace interval meter MTR-7731',
    descriptionText: negText,
  });
  assert.equal(ctx.nmiOrMeterId?.value, 'NMI-6203398877 / MTR-7731');
  assert.equal(ctx.oldRegisterId?.value, 'REG-P2');
  assert.equal(ctx.newRegisterId?.value, 'REG-P5');
  assert.equal(ctx.authorizedCutoverIso?.value, '2026-12-12T09:30:00+10:00');
  assert.equal(ctx.proposedCutoverIso, null);
  assert.equal(ctx.intervalsCsv, null);
  assert.deepEqual(ctx.missingFields, [
    'Proposed register effective time',
    'Interval readings CSV attachment',
  ]);

  const ev = evaluateMeterChange(
    {
      reviewId: 'JIRA-NEG',
      nmiOrMeterId: ctx.nmiOrMeterId!.value,
      oldRegisterId: ctx.oldRegisterId!.value,
      newRegisterId: ctx.newRegisterId!.value,
      authorizedCutoverIso: ctx.authorizedCutoverIso!.value,
      proposedCutoverIso: null,
      intervals: [],
    },
    null,
  );
  assert.equal(ev.status, 'INSUFFICIENT_EVIDENCE');
  assert.equal(computeReleaseGate({ status: ev.status, sourceState: 'FRESH' }), 'BLOCKED');
});

test('CSV parser strips UTF-8 BOM (Excel export) and engine rejects impossible +14:30 UTC offset', () => {
  const bomCsv = '\uFEFFinterval_start,wh,duration_minutes\r\n2026-12-10T10:00:00Z,500,5\r\n';
  const parsed = parseIntervalCsv(bomCsv);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.intervals.length, 1);
  assert.equal(parsed.intervals[0].wh, 500);

  const badOffset = evaluateMeterChange(
    {
      ...PRIMARY_SAMPLE_INPUT,
      proposedCutoverIso: '2026-12-10T10:00:00+14:30',
    },
    null,
  );
  assert.equal(badOffset.status, 'INSUFFICIENT_EVIDENCE');
  assert.ok(badOffset.findings.some((f) => f.code === 'INVALID_TIMESTAMP'));
});

test('unauthorized callers are blocked across compare-cutover-boundary and recheckIssueReviewAgainstJira', async () => {
  const fx = buildFixture();
  await fx.store.saveAndRecheckIssueReview({
    issueIdOrKey: 'GRID-99',
    accountId: 'reviewer-1',
    input: PRIMARY_SAMPLE_INPUT,
  });

  fx.setCaller('unauthorized-user');
  const compareBlocked = (await fx.runtime.compareCutoverBoundaryAction(
    { issueKey: 'GRID-99', proposedCutoverIso: '2026-12-10T10:00:00Z' },
    { accountId: 'unauthorized-user' },
  )) as { ok?: boolean; statusCode?: number };
  assert.equal(compareBlocked.ok, false);
  assert.equal(compareBlocked.statusCode, 403);

  const recheckBlocked = (await fx.runtime.recheckIssueReviewAgainstJira(
    'GRID-99',
    'unauthorized-user',
  )) as { ok: boolean; status?: number };
  assert.equal(recheckBlocked.ok, false);
  assert.equal(recheckBlocked.status, 403);
});
