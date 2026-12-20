import Resolver from '@forge/resolver';
import { parseIntervalCsv } from './domain/csvParser';
import {
  evaluateMeterChange,
  formatKwhFromWh,
  formatWh,
  MeterEvaluationInput,
} from './domain/meterReplayEngine';
import { SAMPLE_PRESETS, PRIMARY_SAMPLE_INPUT } from './domain/sampleData';
import { isMaterialChange } from './domain/materialChange';
import { describeInputChanges, InputChange, mergeWorkOrderIntoInput } from './domain/reverify';
import { DependencyContextReport, inspectIssueDependencyContext } from './services/issueContext';
import { WorkOrderExtraction } from './domain/workOrderExtractor';
import { computeReleaseGate } from './domain/releaseGate';
import { readWorkOrderContextAsUser } from './services/workOrderContext';
import {
  createReviewStore,
  getIssueReviewAsUser,
  getOrCreateSampleReview,
  getSampleReviewIfExists,
  listAccessibleIssueReviews,
  markIssueReviewStaleFromTrigger,
  postVerificationCommentAsUser,
  saveAndRecheckIssueReview,
  StoredReviewRecord,
  updateAndRecheckSampleReview,
} from './services/reviewStore';

type ReviewStoreApi = ReturnType<typeof createReviewStore>;

export interface JiraEventPayload {
  eventType?: string;
  selfGenerated?: boolean;
  issue?: {
    id?: string;
    key?: string;
    fields?: { updated?: string };
  };
  changelog?: {
    items?: Array<{ field?: string }>;
  };
}

function extractAccountId(context: unknown): string {
  const ctx = context as { accountId?: string } | undefined;
  return ctx?.accountId || 'unknown-account';
}

function extractIssueIdOrKey(context: unknown, payload?: Record<string, unknown>): string | null {
  if (typeof payload?.issueIdOrKey === 'string' && payload.issueIdOrKey.trim()) {
    return payload.issueIdOrKey.trim();
  }
  const ctx = context as {
    extension?: {
      issue?: { id?: string; key?: string };
      issueId?: string;
      issueKey?: string;
    };
  } | undefined;
  return (
    ctx?.extension?.issue?.id ||
    ctx?.extension?.issue?.key ||
    ctx?.extension?.issueId ||
    ctx?.extension?.issueKey ||
    null
  );
}

function unwrapActionArgs(
  rawPayload: unknown,
  rawContext?: unknown,
): { args: Record<string, unknown>; accountId: string | null } {
  const obj = (rawPayload && typeof rawPayload === 'object' ? rawPayload : {}) as Record<
    string,
    unknown
  >;
  const nested =
    obj.payload && typeof obj.payload === 'object'
      ? (obj.payload as Record<string, unknown>)
      : obj;
  const ctx = (rawContext && typeof rawContext === 'object'
    ? rawContext
    : obj.context && typeof obj.context === 'object'
      ? obj.context
      : {}) as { accountId?: string };

  return {
    args: nested,
    accountId: ctx.accountId || null,
  };
}

/**
 * Sample review for an agent call that carries no caller identity. Evaluated in memory
 * and never persisted, so anonymous callers can never share or overwrite sandbox state.
 */
function ephemeralSampleRecord(): StoredReviewRecord {
  const input = JSON.parse(JSON.stringify(PRIMARY_SAMPLE_INPUT)) as MeterEvaluationInput;
  const evaluation = evaluateMeterChange(input, null);
  const now = new Date().toISOString();
  return {
    reviewId: input.reviewId,
    kind: 'SAMPLE_SANDBOX',
    ownerAccountId: 'anonymous',
    jiraIssueId: null,
    jiraIssueKey: null,
    jiraIssueSummary: null,
    jiraIssueStatus: null,
    sourceIssueUpdatedAt: null,
    sourceState: 'SAMPLE_SANDBOX',
    staleReason: null,
    staleDetectedAtIso: null,
    input,
    latestEvaluation: evaluation,
    revisions: [],
    lastCommentId: null,
    lastCommentAtIso: null,
    createdAtIso: now,
    updatedAtIso: now,
  };
}

function formatRecordForAgent(record: StoredReviewRecord) {
  const ev = record.latestEvaluation;
  return {
    reviewId: record.reviewId,
    kind: record.kind,
    jiraIssueKey: record.jiraIssueKey,
    sourceState: record.sourceState,
    staleReason: record.staleReason,
    releaseGate: computeReleaseGate({ status: ev.status, sourceState: record.sourceState }),
    status: ev.status,
    nmiOrMeterId: record.input.nmiOrMeterId,
    oldRegisterId: record.input.oldRegisterId,
    newRegisterId: record.input.newRegisterId,
    authorizedCutoverIso: record.input.authorizedCutoverIso,
    proposedCutoverIso: record.input.proposedCutoverIso,
    totalIntervalsChecked: ev.totalIntervalCount,
    totalAuthorizedKwh: formatKwhFromWh(ev.totalAuthorizedWh),
    totalProposedKwh: formatKwhFromWh(ev.totalProposedWh),
    totalEnergyDeltaWh: ev.totalEnergyDeltaWh,
    totalEnergyDeltaKwh: formatKwhFromWh(ev.totalEnergyDeltaWh),
    misassignedIntervalCount: ev.misassignedIntervalCount,
    misassignedWh: ev.misassignedWh,
    misassignedKwh: formatKwhFromWh(ev.misassignedWh),
    overlapCount: ev.overlapCount,
    gapCount: ev.gapCount,
    duplicateCount: ev.duplicateCount,
    inputDigest: ev.inputDigest,
    summaryHeadline: ev.summaryHeadline,
    affectedIntervals: ev.rows
      .filter((r) => r.status !== 'MATCHED')
      .slice(0, 25)
      .map((r) => ({
        intervalStartIso: r.intervalStartIso,
        intervalStartUtcIso: r.intervalStartUtcIso,
        wh: r.wh,
        expectedRegister: r.authorizedRegisterId,
        proposedRegister: r.proposedRegisterId,
        status: r.status,
      })),
  };
}

export function createMeterTraceRuntime(deps: {
  store: ReviewStoreApi;
  inspectDependencies: (issueIdOrKey: string) => Promise<DependencyContextReport>;
  readWorkOrderContext?: (issueIdOrKey: string) => Promise<WorkOrderExtraction | null>;
}) {
  const resolver = new Resolver();

  async function contextIfUnreviewed(
    lookup: Awaited<ReturnType<ReviewStoreApi['getIssueReviewAsUser']>>,
  ): Promise<WorkOrderExtraction | null> {
    if (!deps.readWorkOrderContext || !lookup.ok || lookup.exists) return null;
    return deps.readWorkOrderContext(lookup.issue.id);
  }

  resolver.define('getContextBootstrap', async (req) => {
    const accountId = extractAccountId(req.context);
    const ctx = req.context as {
      moduleKey?: string;
      cloudId?: string;
      siteUrl?: string;
    } | undefined;

    const issueIdOrKey = extractIssueIdOrKey(req.context, req.payload as Record<string, unknown>);
    const isIssuePanel = Boolean(issueIdOrKey) || ctx?.moduleKey === 'metertrace-issue-panel';

    if (isIssuePanel && issueIdOrKey) {
      const [issueReviewRes, dependencyContext] = await Promise.all([
        deps.store.getIssueReviewAsUser(issueIdOrKey),
        deps.inspectDependencies(issueIdOrKey),
      ]);
      const workOrderContext = await contextIfUnreviewed(issueReviewRes);

      return {
        mode: 'ISSUE_PANEL' as const,
        accountId,
        cloudId: ctx?.cloudId || null,
        siteUrl: ctx?.siteUrl || null,
        issueLookup: issueReviewRes,
        dependencyContext,
        workOrderContext,
        sampleReview: null,
        recentIssueReviews: [] as StoredReviewRecord[],
        presets: SAMPLE_PRESETS.map((p) => ({
          presetId: p.presetId,
          label: p.label,
          description: p.description,
        })),
      };
    }

    const [sampleReview, recentIssueReviews] = await Promise.all([
      deps.store.getSampleReviewIfExists(accountId),
      deps.store.listAccessibleIssueReviews(),
    ]);

    return {
      mode: 'GLOBAL_WORKBENCH' as const,
      accountId,
      cloudId: ctx?.cloudId || null,
      siteUrl: ctx?.siteUrl || null,
      issueLookup: null,
      dependencyContext: null,
      workOrderContext: null,
      sampleReview,
      recentIssueReviews,
      presets: SAMPLE_PRESETS.map((p) => ({
        presetId: p.presetId,
        label: p.label,
        description: p.description,
      })),
    };
  });

  resolver.define('createOrOpenSampleReview', async (req) => {
    const accountId = extractAccountId(req.context);
    const payload = (req.payload || {}) as { reset?: boolean; presetId?: string };
    const record = await deps.store.getOrCreateSampleReview(accountId, {
      reset: Boolean(payload.reset),
      presetId: payload.presetId,
    });
    return { ok: true, record };
  });

  resolver.define('updateSampleReview', async (req) => {
    const accountId = extractAccountId(req.context);
    const payload = (req.payload || {}) as { input?: MeterEvaluationInput };
    if (!payload.input) {
      return { ok: false, error: 'Missing evaluation input payload.' };
    }
    const record = await deps.store.updateAndRecheckSampleReview(accountId, payload.input);
    return { ok: true, record };
  });

  resolver.define('openIssueReview', async (req) => {
    const payload = (req.payload || {}) as { issueIdOrKey?: string };
    if (!payload.issueIdOrKey?.trim()) {
      return { ok: false, status: 400, error: 'Enter a Jira issue key (for example GRID-42).' };
    }
    const [issueLookup, dependencyContext] = await Promise.all([
      deps.store.getIssueReviewAsUser(payload.issueIdOrKey.trim()),
      deps.inspectDependencies(payload.issueIdOrKey.trim()),
    ]);
    const workOrderContext = await contextIfUnreviewed(issueLookup);
    return { ok: issueLookup.ok, issueLookup, dependencyContext, workOrderContext };
  });

  resolver.define('saveIssueReview', async (req) => {
    const accountId = extractAccountId(req.context);
    const payload = (req.payload || {}) as {
      issueIdOrKey?: string;
      input?: Omit<MeterEvaluationInput, 'reviewId'>;
    };
    const issueIdOrKey = extractIssueIdOrKey(req.context, req.payload as Record<string, unknown>);
    if (!issueIdOrKey) {
      return { ok: false, status: 400, error: 'Jira issue key or ID is required.' };
    }
    if (!payload.input) {
      return { ok: false, status: 400, error: 'Meter evaluation input is required.' };
    }

    const candidate = { ...payload.input, reviewId: 'preview' };
    let expectedFingerprint: string | undefined;
    if (evaluateMeterChange(candidate).status === 'PASSED') {
      const live = await deps.readWorkOrderContext?.(issueIdOrKey);
      if (!live || live.attachmentError || live.missingFields.length) {
        return { ok: false, status: 422, error: 'To clear release, complete the Jira description and attach the interval CSV.' };
      }
      const diff = mergeWorkOrderIntoInput(candidate, live);
      if (candidate.authorizedSegments?.length || candidate.proposedSegments?.length ||
          diff.changes.length || diff.csvErrors.length || diff.missingFromWorkOrder.length) {
        return { ok: false, status: 409, error: 'Inputs differ from Jira. Correct the work order, then re-verify against Jira.' };
      }
      expectedFingerprint = live.materialFingerprint;
    }
    const saved = await deps.store.saveAndRecheckIssueReview({
      expectedFingerprint,
      issueIdOrKey,
      accountId,
      input: payload.input,
    });
    if (!saved.ok) {
      return saved;
    }

    const dependencyContext = await deps.inspectDependencies(saved.issue.id);
    return { ok: true, record: saved.record, issue: saved.issue, dependencyContext };
  });

  resolver.define('recheckIssueReview', async (req) => {
    const accountId = extractAccountId(req.context);
    const issueIdOrKey = extractIssueIdOrKey(req.context, req.payload as Record<string, unknown>);
    if (!issueIdOrKey) {
      return { ok: false, status: 400, error: 'Jira issue key or ID is required.' };
    }
    return recheckIssueReviewAgainstJira(issueIdOrKey, accountId);
  });

  async function recheckIssueReviewAgainstJira(issueIdOrKey: string, accountId: string) {
    const found = await deps.store.getIssueReviewAsUser(issueIdOrKey);
    if (!found.ok) {
      return found;
    }
    if (!found.exists) {
      return {
        ok: false,
        status: 404,
        error: `No saved MeterTrace review found for ${found.issue.key}.`,
      };
    }

    // Re-read the live work order: a stale verification exists precisely because the
    // ticket changed, so replaying the previously saved inputs would prove nothing.
    let input = found.record.input;
    let inputChanges: InputChange[] = [];
    let reverifyNote: string | null = null;
    let missingFromWorkOrder: string[] = [];
    let csvErrors: string[] = [];
    let expectedFingerprint: string | undefined;
    let contextReread = false;
    if (deps.readWorkOrderContext) {
      const extraction = await deps.readWorkOrderContext(found.issue.id);
      if (!extraction) {
        return {
          ok: false,
          status: 502,
          error: `Could not re-read live work-order context from ${found.issue.key}. Release gate remains unchanged; try again.`,
        };
      }
      if (extraction.attachmentError) {
        return {
          ok: false,
          status: 422,
          error: `Cannot clear verification on ${found.issue.key}: ${extraction.attachmentError} Fix the attachment and re-verify.`,
          csvErrors: [extraction.attachmentError],
        };
      }
      const merged = mergeWorkOrderIntoInput(found.record.input, extraction);
      if (merged.csvErrors.length > 0) {
        return {
          ok: false,
          status: 422,
          error: `Cannot clear verification on ${found.issue.key}: attached interval CSV failed validation (${merged.csvErrors[0]}). Fix the CSV attachment and re-verify.`,
          csvErrors: merged.csvErrors,
        };
      }
      if (extraction.missingFields.length || merged.missingFromWorkOrder.length) {
        const missing = [...new Set([...extraction.missingFields, ...merged.missingFromWorkOrder])];
        return { ok: false, status: 422, error: 'Restore missing Jira evidence: ' + missing.join(', ') };
      }
      expectedFingerprint = extraction.materialFingerprint;
      input = { ...merged.input, authorizedSegments: undefined, proposedSegments: undefined };
      inputChanges = merged.changes;
      missingFromWorkOrder = merged.missingFromWorkOrder;
      csvErrors = merged.csvErrors;
      reverifyNote = describeInputChanges(found.issue.key, merged);
      contextReread = true;
    }

    const saved = await deps.store.saveAndRecheckIssueReview({
      issueIdOrKey: found.issue.id,
      accountId,
      input,
      expectedFingerprint,
      inputChangesFromJira: inputChanges,
    });
    if (!saved.ok) {
      return saved;
    }

    const dependencyContext = await deps.inspectDependencies(saved.issue.id);
    return {
      ok: true,
      record: saved.record,
      issue: saved.issue,
      dependencyContext,
      contextReread,
      inputChanges,
      missingFromWorkOrder,
      csvErrors,
      reverifyNote,
    };
  }

  resolver.define('postIssueComment', async (req) => {
    const issueIdOrKey = extractIssueIdOrKey(req.context, req.payload as Record<string, unknown>);
    if (!issueIdOrKey) {
      return { ok: false, status: 400, error: 'Jira issue key or ID is required.' };
    }
    return deps.store.postVerificationCommentAsUser(issueIdOrKey);
  });

  resolver.define('parseCsvPreview', async (req) => {
    const payload = (req.payload || {}) as { csvText?: string; defaultDurationMinutes?: number };
    return parseIntervalCsv(payload.csvText || '', payload.defaultDurationMinutes || 5);
  });

  async function onJiraIssueEvent(event: JiraEventPayload): Promise<void> {
    if (event?.selfGenerated) {
      return;
    }
    const issueId = event?.issue?.id;
    if (!issueId) {
      return;
    }

    if (event.eventType === 'avi:jira:deleted:issue') {
      await deps.store.markIssueReviewStaleFromTrigger({
        issueId,
        issueKey: event.issue?.key,
        deleted: true,
      });
      return;
    }

    if (event.eventType === 'avi:jira:updated:issue') {
      const changedFields = (event.changelog?.items || [])
        .map((item) => item.field)
        .filter((f): f is string => Boolean(f));
      // Assignee, priority, status or label edits do not change the energy replay.
      if (!isMaterialChange(changedFields)) {
        return;
      }
      const reason =
        changedFields.length > 0
          ? `Jira issue ${event.issue?.key || issueId} updated fields: ${changedFields.join(', ')}.`
          : `Jira issue ${event.issue?.key || issueId} was updated.`;

      await deps.store.markIssueReviewStaleFromTrigger({
        issueId,
        issueKey: event.issue?.key,
        issueUpdatedAt: event.issue?.fields?.updated,
        deleted: false,
        reason,
      });
    }
  }

  async function reviewMeterChangeAction(rawPayload: unknown, rawContext?: unknown) {
    const { args, accountId } = unwrapActionArgs(rawPayload, rawContext);
    const issueKey = typeof args.issueKey === 'string' ? args.issueKey.trim() : '';

    if (!issueKey || /^sample(-nm-402)?$/i.test(issueKey)) {
      const sample = accountId
        ? await deps.store.getOrCreateSampleReview(accountId)
        : ephemeralSampleRecord();
      return formatRecordForAgent(sample);
    }

    const found = await deps.store.getIssueReviewAsUser(issueKey);
    if (!found.ok) {
      return {
        ok: false,
        error: found.error,
        statusCode: found.status,
      };
    }
    if (!found.exists) {
      const extracted = deps.readWorkOrderContext
        ? await deps.readWorkOrderContext(found.issue.id)
        : null;
      return {
        ok: false,
        jiraIssueKey: found.issue.key,
        jiraIssueSummary: found.issue.summary,
        status: 'INSUFFICIENT_EVIDENCE',
        error: `Jira issue ${found.issue.key} does not have a saved MeterTrace review yet. Open the MeterTrace issue panel on ${found.issue.key} to attach interval readings.`,
        contextReadFromWorkOrder: extracted
          ? {
              nmiOrMeterId: extracted.nmiOrMeterId?.value || null,
              oldRegisterId: extracted.oldRegisterId?.value || null,
              newRegisterId: extracted.newRegisterId?.value || null,
              authorizedCutoverIso: extracted.authorizedCutoverIso?.value || null,
              proposedCutoverIso: extracted.proposedCutoverIso?.value || null,
              intervalAttachment: extracted.intervalsCsv?.filename || null,
              missingFields: extracted.missingFields,
            }
          : null,
      };
    }

    return formatRecordForAgent(found.record);
  }

  async function compareCutoverBoundaryAction(rawPayload: unknown, rawContext?: unknown) {
    const { args, accountId } = unwrapActionArgs(rawPayload, rawContext);
    const issueKey = typeof args.issueKey === 'string' ? args.issueKey.trim() : '';
    const proposedCutoverIso =
      typeof args.proposedCutoverIso === 'string' ? args.proposedCutoverIso.trim() : '';

    if (!proposedCutoverIso) {
      return {
        ok: false,
        error:
          'proposedCutoverIso is required (ISO-8601 timestamp with explicit UTC offset, e.g. 2026-12-10T10:15:00Z).',
      };
    }

    let baseRecord: StoredReviewRecord;
    if (!issueKey || /^sample(-nm-402)?$/i.test(issueKey)) {
      baseRecord = accountId
        ? await deps.store.getOrCreateSampleReview(accountId)
        : ephemeralSampleRecord();
    } else {
      const found = await deps.store.getIssueReviewAsUser(issueKey);
      if (!found.ok) {
        return { ok: false, error: found.error, statusCode: found.status };
      }
      if (!found.exists) {
        return {
          ok: false,
          jiraIssueKey: found.issue.key,
          status: 'INSUFFICIENT_EVIDENCE',
          error: `Jira issue ${found.issue.key} does not have a saved MeterTrace review yet.`,
        };
      }
      baseRecord = found.record;
    }

    const simulated = evaluateMeterChange(
      {
        ...baseRecord.input,
        proposedSegments: undefined,
        proposedCutoverIso,
      },
      baseRecord.latestEvaluation,
    );

    return {
      simulationOnly: true,
      reviewId: baseRecord.reviewId,
      jiraIssueKey: baseRecord.jiraIssueKey,
      authorizedCutoverIso: baseRecord.input.authorizedCutoverIso,
      savedProposedCutoverIso: baseRecord.input.proposedCutoverIso,
      testedProposedCutoverIso: proposedCutoverIso,
      status: simulated.status,
      totalEnergyDeltaWh: simulated.totalEnergyDeltaWh,
      totalEnergyDeltaKwh: formatKwhFromWh(simulated.totalEnergyDeltaWh),
      misassignedIntervalCount: simulated.misassignedIntervalCount,
      misassignedWh: simulated.misassignedWh,
      misassignedKwh: formatKwhFromWh(simulated.misassignedWh),
      changedIntervalCountVsSaved: simulated.changedIntervalCount,
      inputDigest: simulated.inputDigest,
      summaryHeadline: simulated.summaryHeadline,
      resolvedIntervalsSample: simulated.rows
        .filter((r) => r.changeSincePreviousRun === 'RESOLVED_MISMATCH')
        .map((r) => ({
          intervalStartIso: r.intervalStartIso,
          wh: formatWh(r.wh),
          register: r.proposedRegisterId,
        })),
      remainingMisassignedIntervals: simulated.rows
        .filter((r) => r.status !== 'MATCHED')
        .slice(0, 25)
        .map((r) => ({
          intervalStartIso: r.intervalStartIso,
          wh: r.wh,
          expectedRegister: r.authorizedRegisterId,
          proposedRegister: r.proposedRegisterId,
          status: r.status,
        })),
    };
  }

  return {
    handler: resolver.getDefinitions(),
    onJiraIssueEvent,
    recheckIssueReviewAgainstJira,
    reviewMeterChangeAction,
    compareCutoverBoundaryAction,
  };
}

const defaultRuntime = createMeterTraceRuntime({
  store: {
    fetchJiraIssueAsUser: async (k) => getIssueReviewAsUser(k).then((r) => (r.ok ? { ok: true, issue: r.issue } : r)),
    getOrCreateSampleReview,
    getSampleReviewIfExists,
    updateAndRecheckSampleReview,
    getIssueReviewAsUser,
    saveAndRecheckIssueReview,
    listAccessibleIssueReviews,
    postVerificationCommentAsUser,
    markIssueReviewStaleFromTrigger,
  },
  inspectDependencies: inspectIssueDependencyContext,
  readWorkOrderContext: readWorkOrderContextAsUser,
});

export const handler = defaultRuntime.handler;
export const onJiraIssueEvent = defaultRuntime.onJiraIssueEvent;
export const reviewMeterChangeAction = defaultRuntime.reviewMeterChangeAction;
export const compareCutoverBoundaryAction = defaultRuntime.compareCutoverBoundaryAction;
