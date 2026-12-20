import assert from 'node:assert/strict';
import test from 'node:test';
import { PRIMARY_SAMPLE_INPUT } from '../src/domain/sampleData';
import { formatIntervalsAsCsv } from '../src/domain/csvParser';
import { computeMaterialFingerprint, isMaterialChange } from '../src/domain/materialChange';
import { describeInputChanges, mergeWorkOrderIntoInput } from '../src/domain/reverify';
import { describeReleaseGate } from '../src/domain/releaseGate';
import { extractWorkOrderContext, WorkOrderExtraction } from '../src/domain/workOrderExtractor';
import { createMeterTraceRuntime } from '../src/index';
import {
  createReviewStore,
  JiraIssueSnapshot,
  ReviewStoreAdapters,
} from '../src/services/reviewStore';

const DESCRIPTION_1030 =
  'Authorized field cutover for NMI-4102938471 / MTR-8842. Outgoing register: REG-A1. Incoming register: REG-B2.\n' +
  'Authorized work-order cutover timestamp: 2026-12-10T10:00:00Z.\n' +
  'Proposed standing-data register effective timestamp (MDM change request CR-7731): 2026-12-10T10:30:00Z.\n';

const DESCRIPTION_1000 = DESCRIPTION_1030.replace('2026-12-10T10:30:00Z', '2026-12-10T10:00:00Z');

function extractionFrom(description: string, csvText?: string): WorkOrderExtraction {
  return extractWorkOrderContext({
    summary: 'Replace interval meter MTR-8842',
    descriptionText: description,
    intervalsCsv: csvText
      ? { attachmentId: 'a1', filename: 'MTR-8842_interval_reads.csv', csvText }
      : null,
  });
}

// ---------------------------------------------------------------------------
// Pure domain: re-verification merge
// ---------------------------------------------------------------------------

test('re-verify merge picks up a corrected cutover from the work order, with provenance', () => {
  const csv = formatIntervalsAsCsv(PRIMARY_SAMPLE_INPUT.intervals);
  const merged = mergeWorkOrderIntoInput(PRIMARY_SAMPLE_INPUT, extractionFrom(DESCRIPTION_1000, csv));

  assert.equal(merged.changes.length, 1);
  const [change] = merged.changes;
  assert.equal(change.field, 'proposedCutoverIso');
  assert.equal(change.from, '2026-12-10T10:30:00Z');
  assert.equal(change.to, '2026-12-10T10:00:00Z');
  assert.match(change.evidence, /CR-7731/);
  assert.equal(merged.input.proposedCutoverIso, '2026-12-10T10:00:00Z');
  assert.equal(merged.input.proposedSegments, undefined);
  assert.match(describeInputChanges('GRID-42', merged), /Proposed register effective time: 2026-12-10T10:30:00Z -> 2026-12-10T10:00:00Z/);
});

test('re-verify merge reports no change when the work order still matches the saved inputs', () => {
  const csv = formatIntervalsAsCsv(PRIMARY_SAMPLE_INPUT.intervals);
  const merged = mergeWorkOrderIntoInput(PRIMARY_SAMPLE_INPUT, extractionFrom(DESCRIPTION_1030, csv));
  assert.equal(merged.changes.length, 0);
  assert.deepEqual(merged.missingFromWorkOrder, []);
  assert.equal(describeInputChanges('GRID-42', merged), 'Re-read GRID-42 from Jira: no verification inputs changed.');
});

test('re-verify merge detects edited interval readings and keeps saved readings when the CSV is invalid', () => {
  const edited = PRIMARY_SAMPLE_INPUT.intervals.map((i, idx) => (idx === 0 ? { ...i, wh: i.wh + 25 } : i));
  const changed = mergeWorkOrderIntoInput(
    PRIMARY_SAMPLE_INPUT,
    extractionFrom(DESCRIPTION_1030, formatIntervalsAsCsv(edited)),
  );
  assert.equal(changed.changes.length, 1);
  assert.equal(changed.changes[0].field, 'intervals');
  assert.equal(changed.input.intervals[0].wh, PRIMARY_SAMPLE_INPUT.intervals[0].wh + 25);

  const broken = mergeWorkOrderIntoInput(
    PRIMARY_SAMPLE_INPUT,
    extractionFrom(DESCRIPTION_1030, 'interval_start,wh\nnot-a-time,abc'),
  );
  assert.ok(broken.csvErrors.length > 0);
  assert.deepEqual(broken.input.intervals, PRIMARY_SAMPLE_INPUT.intervals);
});

test('re-verify merge never blanks a saved value that disappeared from the ticket', () => {
  const merged = mergeWorkOrderIntoInput(
    PRIMARY_SAMPLE_INPUT,
    extractionFrom('Outgoing register: REG-A1. Incoming register: REG-B2.'),
  );
  assert.equal(merged.input.proposedCutoverIso, PRIMARY_SAMPLE_INPUT.proposedCutoverIso);
  assert.ok(merged.missingFromWorkOrder.includes('Proposed register effective time'));
  assert.ok(merged.missingFromWorkOrder.includes('Interval readings CSV attachment'));
});

// ---------------------------------------------------------------------------
// Pure domain: material change + gate wording
// ---------------------------------------------------------------------------

test('only summary, description and attachment edits are material', () => {
  assert.equal(isMaterialChange(['status']), false);
  assert.equal(isMaterialChange(['assignee', 'priority', 'labels']), false);
  assert.equal(isMaterialChange(['description']), true);
  assert.equal(isMaterialChange(['Attachment']), true);
  assert.equal(isMaterialChange(['assignee', 'summary']), true);
  assert.equal(isMaterialChange([]), true, 'unknown changes fail safe to material');
});

test('material fingerprint ignores whitespace and attachment order but not content', () => {
  const base = {
    summary: 'Replace meter',
    descriptionText: 'Cutover 2026-12-10T10:00:00Z.',
    attachments: [
      { id: '1', filename: 'a.csv', size: 10 },
      { id: '2', filename: 'b.csv', size: 20 },
    ],
  };
  const reordered = {
    ...base,
    descriptionText: '  Cutover   2026-12-10T10:00:00Z. ',
    attachments: [...base.attachments].reverse(),
  };
  assert.equal(computeMaterialFingerprint(base), computeMaterialFingerprint(reordered));
  assert.notEqual(
    computeMaterialFingerprint(base),
    computeMaterialFingerprint({ ...base, descriptionText: 'Cutover 2026-12-10T10:15:00Z.' }),
  );
});

test('blocked gate explains insufficient evidence separately from misassignment', () => {
  assert.match(describeReleaseGate('BLOCKED', 'INSUFFICIENT_EVIDENCE'), /evidence is incomplete/);
  assert.match(describeReleaseGate('BLOCKED', 'FAILED'), /wrong register/);
});

// ---------------------------------------------------------------------------
// Runtime: live re-verify, stale filtering, anonymous agent calls
// ---------------------------------------------------------------------------

function createFixture(withCsv = true) {
  const kvsMap = new Map<string, unknown>();
  let description = DESCRIPTION_1030;
  const csvText = formatIntervalsAsCsv(PRIMARY_SAMPLE_INPUT.intervals);
  const issue: JiraIssueSnapshot = {
    id: '10042',
    key: 'GRID-42',
    summary: 'Replace interval meter MTR-8842',
    statusName: 'Backlog',
    updated: '2026-12-10T10:00:00.000Z',
    materialFingerprint: 'fp-1',
  };

  const adapters: ReviewStoreAdapters = {
    get: async <T,>(key: string) => kvsMap.get(key) as T | undefined,
    set: async (key: string, value: unknown) => {
      kvsMap.set(key, JSON.parse(JSON.stringify(value)));
    },
    listByPrefix: async <T,>(prefix: string, limit: number) =>
      [...kvsMap.entries()]
        .filter(([k]) => k.startsWith(prefix))
        .slice(0, limit)
        .map(([key, value]) => ({ key, value: value as T })),
    fetchJiraIssue: async (idOrKey: string) =>
      idOrKey === issue.id || idOrKey.toUpperCase() === issue.key
        ? { ok: true, issue: { ...issue } }
        : { ok: false, status: 404, error: 'not found' },
    postJiraComment: async () => ({ ok: true, commentId: 'c-1' }),
  };

  const store = createReviewStore(adapters);
  const runtime = createMeterTraceRuntime({
    store,
    inspectDependencies: async () => ({
      availability: 'PARTIAL_PERMISSION_FILTERED',
      note: 'Simulated',
      dependencies: [],
    }),
    readWorkOrderContext: async () => extractionFrom(description, withCsv ? csvText : undefined),
  });

  return {
    kvsMap,
    issue,
    store,
    runtime,
    editDescription: (next: string, fingerprint: string) => {
      description = next;
      issue.materialFingerprint = fingerprint;
      issue.updated = '2026-12-10T11:00:00.000Z';
    },
  };
}

test('Re-verify against Jira re-reads the corrected work order and clears the gate only on fresh inputs', async () => {
  const fx = createFixture();
  const saved = await fx.store.saveAndRecheckIssueReview({
    issueIdOrKey: 'GRID-42',
    accountId: 'reviewer-1',
    input: PRIMARY_SAMPLE_INPUT,
  });
  assert.ok(saved.ok);
  assert.equal(saved.ok && saved.record.latestEvaluation.status, 'FAILED');

  // Field crew corrects the proposed timestamp in the ticket description.
  fx.editDescription(DESCRIPTION_1000, 'fp-2');
  await fx.runtime.onJiraIssueEvent({
    eventType: 'avi:jira:updated:issue',
    issue: { id: '10042', key: 'GRID-42' },
    changelog: { items: [{ field: 'description' }] },
  });
  const stale = await fx.store.getIssueReviewAsUser('GRID-42');
  assert.equal(stale.ok && stale.exists && stale.record.sourceState, 'STALE_SOURCE_UPDATED');

  const res = (await fx.runtime.recheckIssueReviewAgainstJira('GRID-42', 'reviewer-1')) as {
    ok: boolean;
    contextReread: boolean;
    inputChanges: Array<{ field: string; to: string }>;
    record: { sourceState: string; input: { proposedCutoverIso: string }; latestEvaluation: { status: string }; revisions: Array<{ inputChangesFromJira?: unknown[] }> };
  };
  assert.equal(res.ok, true);
  assert.equal(res.contextReread, true);
  assert.deepEqual(res.inputChanges.map((c) => c.field), ['proposedCutoverIso']);
  assert.equal(res.record.input.proposedCutoverIso, '2026-12-10T10:00:00Z');
  assert.equal(res.record.latestEvaluation.status, 'PASSED');
  assert.equal(res.record.sourceState, 'FRESH');
  assert.equal(res.record.revisions[0].inputChangesFromJira?.length, 1);
});

test('assignee, priority and status edits do not make a verification stale', async () => {
  const fx = createFixture();
  await fx.store.saveAndRecheckIssueReview({
    issueIdOrKey: 'GRID-42',
    accountId: 'reviewer-1',
    input: PRIMARY_SAMPLE_INPUT,
  });

  // Status transition: trigger ignored, and read-time check uses the unchanged fingerprint.
  fx.issue.updated = '2026-12-10T12:00:00.000Z';
  fx.issue.statusName = 'In Progress';
  await fx.runtime.onJiraIssueEvent({
    eventType: 'avi:jira:updated:issue',
    issue: { id: '10042', key: 'GRID-42' },
    changelog: { items: [{ field: 'status' }, { field: 'assignee' }] },
  });
  const after = await fx.store.getIssueReviewAsUser('GRID-42');
  assert.equal(after.ok && after.exists && after.record.sourceState, 'FRESH');

  // A description edit does make it stale, even without a trigger (read-time fingerprint).
  fx.issue.materialFingerprint = 'fp-3';
  const later = await fx.store.getIssueReviewAsUser('GRID-42');
  assert.equal(later.ok && later.exists && later.record.sourceState, 'STALE_SOURCE_UPDATED');
});

test('agent calls without a caller identity get an in-memory sample and never write storage', async () => {
  const fx = createFixture();
  const res = (await fx.runtime.reviewMeterChangeAction({ issueKey: 'SAMPLE' }, {})) as Record<string, unknown>;
  assert.equal(res.status, 'FAILED');
  assert.equal(res.misassignedIntervalCount, 6);
  const sim = (await fx.runtime.compareCutoverBoundaryAction(
    { issueKey: 'SAMPLE', proposedCutoverIso: '2026-12-10T10:00:00Z' },
    {},
  )) as Record<string, unknown>;
  assert.equal(sim.status, 'PASSED');
  assert.equal([...fx.kvsMap.keys()].some((k) => k.startsWith('sample:')), false);
});


for (const kind of ['removed CSV', 'removed timestamp']) {
  test('live recheck refuses cached evidence after ' + kind, async () => {
    const fx = createFixture(kind !== 'removed CSV');
    await fx.store.saveAndRecheckIssueReview({issueIdOrKey:'GRID-42',accountId:'reviewer-1',input:PRIMARY_SAMPLE_INPUT});
    fx.editDescription(kind === 'removed CSV' ? DESCRIPTION_1000 : DESCRIPTION_1000.replace('2026-12-10T10:00:00Z',''), 'fp-2');
    const result = await fx.runtime.recheckIssueReviewAgainstJira('GRID-42','reviewer-1');
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.status, 422);
    const found = await fx.store.getIssueReviewAsUser('GRID-42');
    assert.ok(found.ok && found.exists && found.record.revisions.length === 1);
  });
}
test('concurrent edit between extraction and save invalidates the snapshot', async () => {
  const fx = createFixture();
  const result = await fx.store.saveAndRecheckIssueReview({issueIdOrKey:'GRID-42',accountId:'reviewer-1',
    input:PRIMARY_SAMPLE_INPUT,expectedFingerprint:'obsolete'});
  assert.ok(!result.ok && result.status === 409);
});
