import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMeterTraceRuntime } from '../src';
import {
  buildReleaseGateProperty,
  createReviewStore,
  type ReviewStoreAdapters,
  type StoredReviewRecord,
} from '../src/services/reviewStore';
import { encodeRecord, decodeRecord } from '../src/services/recordCodec';
import { extractWorkOrderContext } from '../src/domain/workOrderExtractor';
import { evaluateMeterChange } from '../src/domain/meterReplayEngine';
import { PRIMARY_SAMPLE_INPUT } from '../src/domain/sampleData';

const read = (file: string) => readFileSync('judge-kit/' + file, 'utf8');
const initialText = read('work-order-description.txt');
const correctedText = read('work-order-description-corrected.txt');

function fixture() {
  const kv = new Map<string, unknown>();
  const writes: string[] = [];
  const issue = {
    id: '123',
    key: 'OPS-7',
    summary: 'MTR-9120',
    statusName: 'Ready',
    updated: '2026-12-11T08:00:00Z',
    materialFingerprint: 'first',
  };
  const state = {
    text: initialText,
    csv: read('MTR-9120_interval_reads.csv'),
    canEdit: true,
    index: true,
    changeOnWrite: false,
  };
  let busy = false;
  const adapters: ReviewStoreAdapters = {
    get: async <T>(key: string) => decodeRecord<T | undefined>(kv.get(key)),
    set: async (key, record) => {
      kv.set(key, structuredClone(encodeRecord(record)));
      writes.push(key);
      if (state.changeOnWrite) issue.materialFingerprint = 'changed-on-write';
    },
    listByPrefix: async () => [],
    fetchJiraIssue: async () => ({ ok: true, issue: { ...issue } }),
    postJiraComment: async () => ({ ok: true, commentId: '1' }),
    canVerify: async () => state.canEdit,
    publishReleaseGate: async (_id, property) => {
      writes.push(property.gate);
      return state.index;
    },
    withIssueWrite: async (_id, persist) => {
      if (busy) throw new Error('busy');
      busy = true;
      try {
        return await persist();
      } finally {
        busy = false;
      }
    },
  };
  const store = createReviewStore(adapters);
  const runtime = createMeterTraceRuntime({
    store,
    inspectDependencies: async () => ({ availability: 'VERIFIED', note: '', dependencies: [] }),
    readWorkOrderContext: async () => ({
      ...extractWorkOrderContext({
        summary: issue.summary,
        descriptionText: state.text,
        intervalsCsv: { attachmentId: '1234', filename: 'interval.csv', csvText: state.csv },
      }),
      materialFingerprint: issue.materialFingerprint,
    }),
  });
  const bind = (fp = 'first') => runtime.bindWorkOrder(issue.key, 'ops', fp);
  const inspect = () => decodeRecord<StoredReviewRecord>(kv.get('issue:123'));
  return { adapters, issue, store, state, runtime, kv, writes, bind, inspect };
}

test('Jira binding reads the actual file, refuses duplicate creation and saves a corrected revision from Jira', async () => {
  const fx = fixture();
  const first = await fx.bind();
  assert.equal(first.ok, true);
  assert.equal(fx.inspect().latestEvaluation.misassignedWh, 2151);
  assert.equal(fx.inspect().sourceFile, 'interval.csv');
  assert.deepEqual(fx.writes, ['issue:123', 'BLOCKED']);
  assert.equal((await fx.bind()).ok, false);
  fx.state.text = correctedText;
  fx.issue.materialFingerprint = 'second';
  const corrected = await fx.runtime.recheckIssueReviewAgainstJira('OPS-7', 'ops');
  assert.equal(corrected.ok, true);
  assert.equal(fx.inspect().latestEvaluation.status, 'PASSED');
  assert.equal(fx.inspect().latestEvaluation.changedIntervalCount, 4);
  assert.equal(fx.inspect().revisions.length, 2);
  assert.equal(fx.inspect().revisions[0].inputChangesFromJira?.[0]?.field, 'proposedCutoverIso');
  assert.equal(fx.writes.at(-1), 'CLEAR');
});

test('reject a changed preview and require Edit Issues before binding or refreshing', async () => {
  const fx = fixture();
  assert.equal((await fx.bind('earlier')).ok, false);
  fx.state.canEdit = false;
  assert.equal((await fx.bind()).ok, false);
  assert.equal(fx.kv.size, 0);
  fx.state.canEdit = true;
  await fx.bind();
  fx.state.canEdit = false;
  assert.equal((await fx.runtime.recheckIssueReviewAgainstJira('OPS-7', 'ops')).ok, false);
  assert.equal(fx.inspect().revisions.length, 1);
});

test('a stale MCP read and a passing what-if never write or claim a current gate', async () => {
  const fx = fixture();
  await fx.bind();
  fx.issue.materialFingerprint = 'different';
  fx.writes.length = 0;
  const lookup = await fx.runtime.reviewMeterChangeAction({ issueKey: 'OPS-7' }, { accountId: 'ops' });
  assert.ok('releaseGate' in lookup && lookup.releaseGate === 'STALE');
  const sim = await fx.runtime.compareCutoverBoundaryAction(
    { issueKey: 'OPS-7', proposedCutoverIso: '2026-12-11T14:00:00+10:00' },
    { accountId: 'ops' },
  );
  assert.ok('simulationOnly' in sim && sim.simulationOnly);
  assert.equal(sim.savedReleaseGate, 'STALE');
  assert.equal(sim.status, 'PASSED');
  assert.ok(sim.basisWarning);
  assert.deepEqual(fx.writes, []);
});

test('new sample reads and what-ifs use no storage writes even with an account', async () => {
  const fx = fixture();
  await fx.runtime.reviewMeterChangeAction({ issueKey: 'sample' }, { accountId: 'judge' });
  await fx.runtime.compareCutoverBoundaryAction(
    { issueKey: 'sample', proposedCutoverIso: '2026-12-10T10:00:00Z' },
    { accountId: 'judge' },
  );
  assert.equal(fx.kv.size, 0);
  const invalid = await fx.runtime.compareCutoverBoundaryAction({
    issueKey: 'sample',
    proposedCutoverIso: '2026-12-10T10:01:00Z',
  });
  assert.ok('energyBasis' in invalid);
  assert.equal(invalid.energyBasis, 'UNKNOWN');
  assert.equal(invalid.misassignedKwh, null);
});

test('concurrent reviewers cannot silently replace revision one', async () => {
  const fx = fixture();
  const results = await Promise.allSettled([fx.bind(), fx.bind()]);
  assert.equal(results.filter((r) => r.status === 'fulfilled' && r.value.ok).length, 1);
  assert.deepEqual(fx.writes, ['issue:123', 'BLOCKED']);
  const conflict = await fx.store.saveAndRecheckIssueReview({
    issueIdOrKey: 'OPS-7',
    accountId: 'ops',
    input: fx.inspect().input,
    expectedRevision: 0,
  });
  assert.ok(!conflict.ok && conflict.status === 409);
  assert.equal(fx.inspect().revisions.length, 1);
});

test('a failed KVS save never publishes a JQL property, and index failure does not lose a verification', async () => {
  const fx = fixture();
  const set = fx.adapters.set;
  fx.adapters.set = async () => {
    throw new Error('KVS unavailable');
  };
  await assert.rejects(fx.bind(), /KVS unavailable/);
  assert.deepEqual(fx.writes, []);
  fx.adapters.set = set;
  fx.state.index = false;
  const result = await fx.bind();
  assert.ok(result.ok && 'record' in result && result.record?.indexWarning);
  assert.equal(fx.inspect().latestEvaluation.status, 'FAILED');
});

test('edits during a save are visible before indexing, delayed events cannot invalidate a newer revision', async () => {
  const fx = fixture();
  fx.state.changeOnWrite = true;
  fx.state.text = correctedText;
  await fx.bind();
  assert.equal(fx.inspect().sourceState, 'STALE_SOURCE_UPDATED');
  assert.equal(fx.writes.at(-1), 'STALE');
  fx.state.changeOnWrite = false;
  await fx.runtime.recheckIssueReviewAgainstJira('OPS-7', 'ops');
  await fx.store.markIssueReviewStaleFromTrigger({
    issueId: '123',
    issueUpdatedAt: '2026-12-11T07:55:00Z',
  });
  assert.equal(fx.inspect().sourceState, 'FRESH');
  await fx.store.markIssueReviewStaleFromTrigger({
    issueId: '123',
    issueUpdatedAt: '2026-12-11T08:06:00Z',
  });
  assert.equal(fx.inspect().sourceState, 'STALE_SOURCE_UPDATED');
});

test('KVS codec retains a full day, 286 mismatches, and 25 revisions within a single value', async () => {
  const input = {
    ...PRIMARY_SAMPLE_INPUT,
    authorizedCutoverIso: '2026-12-10T00:05:00Z',
    proposedCutoverIso: '2026-12-10T23:55:00Z',
    intervals: Array.from({ length: 288 }, (_, i) => ({
      intervalStartIso: new Date(Date.UTC(2026, 11, 10, 0, i * 5)).toISOString(),
      durationMinutes: 5,
      wh: 1000 + i,
    })),
  };
  const fx = fixture();
  await fx.bind();
  const r = fx.inspect();
  const value = {
    ...r,
    input,
    latestEvaluation: evaluateMeterChange(input),
    revisions: Array.from({ length: 25 }, (_, i) => ({ ...r.revisions[0], revisionNumber: 25 - i })),
  };
  assert.equal(value.latestEvaluation.misassignedIntervalCount, 286);
  const packed = encodeRecord(value);
  assert.ok(Buffer.byteLength(JSON.stringify(packed)) < 224 * 1024);
  assert.ok(Buffer.byteLength(JSON.stringify(packed)) < Buffer.byteLength(JSON.stringify(value)) / 2);
  assert.deepEqual(decodeRecord(packed), value);
  assert.deepEqual(decodeRecord(r), r);
  assert.throws(() => decodeRecord({ ...(packed as object), body: 'not-gzip' }));
  assert.throws(() => encodeRecord('a'.repeat(3 * 1024 * 1024)));
});

test('only trusted Forge context selects a personal sandbox even if the payload contains an account', async () => {
  const fx = fixture();
  await fx.store.updateAndRecheckSampleReview('owner', {
    ...PRIMARY_SAMPLE_INPUT,
    proposedCutoverIso: '2026-12-10T10:00:00Z',
  });
  const read = await fx.runtime.reviewMeterChangeAction({
    issueKey: 'sample',
    context: { accountId: 'owner' },
  });
  assert.ok('misassignedWh' in read && read.misassignedWh === 3000);
  const genuine = await fx.runtime.reviewMeterChangeAction(
    { issueKey: 'sample' },
    { accountId: 'owner' },
  );
  assert.ok('misassignedWh' in genuine && genuine.misassignedWh === 0);
});

test('the first agent answer reconciles both register deltas and identifies the precise boundary', async () => {
  const fx = fixture();
  await fx.bind();
  const review = await fx.runtime.reviewMeterChangeAction({ issueKey: 'OPS-7' }, { accountId: 'ops' });
  assert.ok('decision' in review);
  assert.equal(review.decision.boundary?.minutes, 20);
  assert.equal(review.decision.boundary?.direction, 'late');
  assert.equal(review.decision.equalEnergyWrongRegisters, true);
  assert.deepEqual(
    review.decision.registerChanges?.map((r) => r.deltaWh),
    [2151, -2151],
  );
  assert.equal(review.decision.firstDisputeUtc, '2026-12-11T04:00:00.000Z');
});

type Runtime = ReturnType<typeof fixture>['runtime'];
function invoke(
  runtime: Runtime,
  key: string,
  payload: Record<string, unknown> = {},
  principal = 'ops',
  panel = false,
) {
  const context = {
    moduleKey: panel ? 'metertrace-issue-panel' : 'metertrace-workbench',
    accountId: 'untrusted',
    extension: panel ? { issue: { id: '123', key: 'OPS-7' } } : {},
  };
  return runtime.handler(
    { call: { functionKey: key, payload }, context } as Parameters<Runtime['handler']>[0],
    principal ? { principal: { accountId: principal } } : {},
  );
}

test('Forge resolver receives an unreviewed panel, ignores proposed client fields and rechecks from Jira', async () => {
  const fx = fixture();
  const panel = (await invoke(fx.runtime, 'getContextBootstrap', {}, 'ops', true)) as {
    mode: string;
    accountId: string;
    issueLookup: { exists: boolean };
    workOrderContext: { materialFingerprint: string };
  };
  assert.equal(panel.mode, 'ISSUE_PANEL');
  assert.equal(panel.accountId, 'ops');
  assert.equal(panel.issueLookup.exists, false);
  const bound = (await invoke(
    fx.runtime,
    'saveIssueReview',
    {
      displayedFingerprint: panel.workOrderContext.materialFingerprint,
      input: { ...PRIMARY_SAMPLE_INPUT, proposedCutoverIso: PRIMARY_SAMPLE_INPUT.authorizedCutoverIso },
    },
    'ops',
    true,
  )) as { ok: boolean; record: StoredReviewRecord };
  assert.equal(bound.ok, true);
  assert.equal(bound.record.latestEvaluation.status, 'FAILED');
  assert.equal(bound.record.latestEvaluation.misassignedWh, 2151);
  fx.state.text = correctedText;
  fx.issue.materialFingerprint = 'second';
  const saved = (await invoke(fx.runtime, 'recheckIssueReview', {}, 'ops', true)) as {
    record: StoredReviewRecord;
  };
  assert.equal(saved.record.latestEvaluation.status, 'PASSED');
  assert.equal(saved.record.revisions.length, 2);
});

test('Forge resolver refuses an unsigned session even if the UI supplied an account ID', async () => {
  const fx = fixture();
  await assert.rejects(
    invoke(fx.runtime, 'createOrOpenSampleReview', { accountId: 'owner' }, ''),
    /authenticated/,
  );
  assert.equal(fx.kv.size, 0);
});

test('global navigation contains summaries only and fails closed on a denied lookup', async () => {
  const fx = fixture();
  await fx.bind();
  fx.adapters.listByPrefix = async <T>() => [{ key: 'issue:123', value: fx.inspect() as T }];
  const read = async () =>
    (await invoke(fx.runtime, 'getContextBootstrap')) as {
      recentIssueReviews: Array<Record<string, unknown>>;
    };
  const boot = await read();
  assert.equal(boot.recentIssueReviews[0].jiraIssueKey, 'OPS-7');
  assert.ok(!('input' in boot.recentIssueReviews[0]));
  assert.ok(!('ownerAccountId' in boot.recentIssueReviews[0]));
  assert.ok(!('revisions' in boot.recentIssueReviews[0]));
  fx.adapters.fetchJiraIssue = async () => ({ ok: false, status: 403, error: 'denied' });
  assert.deepEqual((await read()).recentIssueReviews, []);
});

test('a negative Jira control saves a blocked review and reports uncertainty to tools', async () => {
  const fx = fixture();
  fx.state.csv = read('MTR-9120_missing_window.csv');
  const stored = await fx.bind();
  assert.equal(stored.ok, true);
  assert.equal(fx.writes.at(-1), 'BLOCKED');
  const review = await fx.runtime.reviewMeterChangeAction({ issueKey: 'OPS-7' }, { accountId: 'ops' });
  assert.ok('decision' in review);
  assert.equal(review.status, 'INSUFFICIENT_EVIDENCE');
  assert.equal(review.misassignedKwh, null);
  assert.equal(review.totalEnergyDeltaWh, null);
  assert.deepEqual(review.decision.missingWindows, [
    { fromUtc: '2026-12-11T04:00:00.000Z', toUtc: '2026-12-11T04:20:00.000Z', count: 4 },
  ]);
});

test('a missing or ambiguous attachment cannot inherit the previous readings', async () => {
  const fx = fixture();
  await fx.bind();
  fx.issue.materialFingerprint = 'changed';
  fx.state.csv = 'interval_start,wh,duration_minutes';
  const failure = await fx.runtime.recheckIssueReviewAgainstJira('OPS-7', 'ops');
  assert.equal(failure.ok, false);
  assert.equal(fx.inspect().sourceState, 'STALE_SOURCE_UPDATED');
  assert.equal(fx.inspect().revisions.length, 1);
});

test('JQL excludes unknown or stale quantities, and preserves a verified zero', async () => {
  const fx = fixture();
  fx.state.csv = read('MTR-9120_missing_window.csv');
  assert.equal((await fx.bind()).ok, true);
  const unknown = buildReleaseGateProperty(fx.inspect());
  assert.equal(unknown.gate, 'BLOCKED');
  assert.equal(unknown.energyBasis, 'UNKNOWN');
  assert.equal('misassignedWh' in unknown, false);
  assert.equal('misassignedIntervals' in unknown, false);

  const full = fixture();
  assert.equal((await full.bind()).ok, true);
  const record = full.inspect();
  const proven = buildReleaseGateProperty(record);
  assert.equal(proven.energyBasis, 'DECLARED_WINDOW');
  assert.equal(proven.misassignedWh, 2151);
  const stale = buildReleaseGateProperty({ ...record, sourceState: 'STALE_SOURCE_UPDATED' });
  assert.equal(stale.energyBasis, 'STALE');
  assert.equal('misassignedWh' in stale, false);
  assert.equal('misassignedIntervals' in stale, false);

  const aligned = fixture();
  aligned.state.text = correctedText;
  assert.equal((await aligned.bind()).ok, true);
  const zero = buildReleaseGateProperty(aligned.inspect());
  assert.equal(zero.gate, 'CLEAR');
  assert.equal(zero.misassignedWh, 0);
  assert.equal(zero.misassignedIntervals, 0);
});
