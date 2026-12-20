import api, { route } from '@forge/api';
import { kvs, WhereConditions } from '@forge/kvs';
import { parseIntervalCsv } from '../domain/csvParser';
import {
  POLICY_VERSION,
  evaluateMeterChange,
  formatKwhFromWh,
  formatWh,
  MeterEvaluationInput,
  MeterEvaluationResult,
} from '../domain/meterReplayEngine';
import { PRIMARY_SAMPLE_INPUT, SAMPLE_PRESETS } from '../domain/sampleData';
import { computeReleaseGate, ReleaseGateProperty } from '../domain/releaseGate';
import { computeMaterialFingerprint } from '../domain/materialChange';
import { InputChange } from '../domain/reverify';
import { adfToPlainText } from '../domain/workOrderExtractor';
import { publishReleaseGateProperty } from './workOrderContext';

export type ReviewSourceState =
  | 'SAMPLE_SANDBOX'
  | 'FRESH'
  | 'STALE_SOURCE_UPDATED'
  | 'SOURCE_DELETED';

export interface ReviewRevisionEntry {
  revisionNumber: number;
  evaluatedAtIso: string;
  actorAccountId: string;
  status: MeterEvaluationResult['status'];
  authorizedCutoverIso: string | null;
  proposedCutoverIso: string | null;
  misassignedIntervalCount: number;
  misassignedWh: number;
  totalEnergyDeltaWh: number;
  changedIntervalCount: number;
  inputDigest: string;
  summaryHeadline: string;
  sourceIssueUpdatedAt: string | null;
  /** Inputs that changed in the Jira work order and were re-read for this revision. */
  inputChangesFromJira?: InputChange[];
}

export interface StoredReviewRecord {
  reviewId: string;
  kind: 'SAMPLE_SANDBOX' | 'JIRA_ISSUE';
  ownerAccountId: string;
  jiraIssueId: string | null;
  jiraIssueKey: string | null;
  jiraIssueSummary: string | null;
  jiraIssueStatus: string | null;
  sourceIssueUpdatedAt: string | null;
  /** SHA-256 over summary, description and attachments at verification time. */
  sourceMaterialFingerprint?: string | null;
  sourceState: ReviewSourceState;
  staleReason: string | null;
  staleDetectedAtIso: string | null;
  input: MeterEvaluationInput;
  latestEvaluation: MeterEvaluationResult;
  revisions: ReviewRevisionEntry[];
  lastCommentId: string | null;
  lastCommentAtIso: string | null;
  createdAtIso: string;
  updatedAtIso: string;
}

export interface JiraIssueSnapshot {
  id: string;
  key: string;
  summary: string;
  statusName: string;
  updated: string;
  /** SHA-256 over the fields a verification depends on (summary, description, attachments). */
  materialFingerprint?: string;
}

/**
 * True when the work order changed in a way that invalidates a saved verification.
 * Prefers the material fingerprint (ignores assignee/priority/status edits); falls back
 * to the Jira `updated` timestamp for records saved before fingerprints existed.
 */
export function workOrderChangedSinceReview(
  record: Pick<StoredReviewRecord, 'sourceMaterialFingerprint' | 'sourceIssueUpdatedAt'>,
  issue: JiraIssueSnapshot,
): boolean {
  if (record.sourceMaterialFingerprint && issue.materialFingerprint) {
    return record.sourceMaterialFingerprint !== issue.materialFingerprint;
  }
  return (
    Boolean(record.sourceIssueUpdatedAt) &&
    Boolean(issue.updated) &&
    issue.updated !== record.sourceIssueUpdatedAt
  );
}

export interface ReviewStoreAdapters {
  get: <T>(key: string) => Promise<T | undefined>;
  set: (key: string, value: unknown) => Promise<void>;
  listByPrefix: <T>(prefix: string, limit: number) => Promise<Array<{ key: string; value: T }>>;
  fetchJiraIssue: (
    issueIdOrKey: string,
  ) => Promise<{ ok: true; issue: JiraIssueSnapshot } | { ok: false; status: number; error: string }>;
  postJiraComment: (
    issueId: string,
    adfBody: unknown,
  ) => Promise<{ ok: true; commentId: string } | { ok: false; status: number; error: string }>;
  publishReleaseGate?: (issueId: string, property: ReleaseGateProperty) => Promise<void>;
}

export function buildReleaseGateProperty(record: StoredReviewRecord): ReleaseGateProperty {
  const ev = record.latestEvaluation;
  return {
    gate: computeReleaseGate({ status: ev.status, sourceState: record.sourceState }),
    verdict: ev.status,
    sourceState: record.sourceState,
    misassignedWh: ev.misassignedWh,
    misassignedIntervals: ev.misassignedIntervalCount,
    revision: record.revisions[0]?.revisionNumber || record.revisions.length || 1,
    inputDigest: ev.inputDigest,
    reviewedAt: record.updatedAtIso,
  };
}

const MAX_REVISIONS = 25;

function sampleKeyForAccount(accountId: string): string {
  const safe = accountId.replace(/[^a-zA-Z0-9:._-]/g, '_').slice(0, 120);
  return `sample:${safe || 'anonymous'}`;
}

interface CommentMetadata {
  lastCommentId: string;
  lastCommentAtIso: string;
}

function commentMetaStorageKey(issueId: string): string {
  const safe = issueId.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120);
  return `comment:${safe}`;
}

function issueStorageKey(issueId: string): string {
  const safe = issueId.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120);
  return `issue:${safe}`;
}

function makeRevisionEntry(
  revisionNumber: number,
  actorAccountId: string,
  input: MeterEvaluationInput,
  evaluation: MeterEvaluationResult,
  sourceIssueUpdatedAt: string | null,
  evaluatedAtIso: string,
): ReviewRevisionEntry {
  return {
    revisionNumber,
    evaluatedAtIso,
    actorAccountId,
    status: evaluation.status,
    authorizedCutoverIso: input.authorizedCutoverIso,
    proposedCutoverIso: input.proposedCutoverIso,
    misassignedIntervalCount: evaluation.misassignedIntervalCount,
    misassignedWh: evaluation.misassignedWh,
    totalEnergyDeltaWh: evaluation.totalEnergyDeltaWh,
    changedIntervalCount: evaluation.changedIntervalCount,
    inputDigest: evaluation.inputDigest,
    summaryHeadline: evaluation.summaryHeadline,
    sourceIssueUpdatedAt,
  };
}

function clonePresetInput(presetId?: string): MeterEvaluationInput {
  const found = SAMPLE_PRESETS.find((p) => p.presetId === presetId)?.input || PRIMARY_SAMPLE_INPUT;
  return JSON.parse(JSON.stringify(found)) as MeterEvaluationInput;
}

export function createReviewStore(adapters: ReviewStoreAdapters) {
  async function publishGate(record: StoredReviewRecord): Promise<void> {
    if (record.kind !== 'JIRA_ISSUE' || !record.jiraIssueId || !adapters.publishReleaseGate) return;
    await adapters.publishReleaseGate(record.jiraIssueId, buildReleaseGateProperty(record));
  }

  async function fetchJiraIssueAsUser(issueIdOrKey: string) {
    const trimmed = issueIdOrKey.trim();
    if (!trimmed) {
      return { ok: false as const, status: 400, error: 'Jira issue key or ID is required.' };
    }
    return adapters.fetchJiraIssue(trimmed);
  }

  async function getOrCreateSampleReview(
    accountId: string,
    options?: { reset?: boolean; presetId?: string },
  ): Promise<StoredReviewRecord> {
    const key = sampleKeyForAccount(accountId);
    if (!options?.reset) {
      const existing = await adapters.get<StoredReviewRecord>(key);
      if (existing) {
        return existing;
      }
    }

    const now = new Date().toISOString();
    const sampleInput = clonePresetInput(options?.presetId);
    const evaluation = evaluateMeterChange(sampleInput, null);
    const record: StoredReviewRecord = {
      reviewId: sampleInput.reviewId,
      kind: 'SAMPLE_SANDBOX',
      ownerAccountId: accountId,
      jiraIssueId: null,
      jiraIssueKey: null,
      jiraIssueSummary: null,
      jiraIssueStatus: null,
      sourceIssueUpdatedAt: null,
      sourceState: 'SAMPLE_SANDBOX',
      staleReason: null,
      staleDetectedAtIso: null,
      input: sampleInput,
      latestEvaluation: evaluation,
      revisions: [makeRevisionEntry(1, accountId, sampleInput, evaluation, null, now)],
      lastCommentId: null,
      lastCommentAtIso: null,
      createdAtIso: now,
      updatedAtIso: now,
    };

    await adapters.set(key, record);
    return record;
  }

  async function getSampleReviewIfExists(accountId: string): Promise<StoredReviewRecord | null> {
    const existing = await adapters.get<StoredReviewRecord>(sampleKeyForAccount(accountId));
    return existing || null;
  }

  async function updateAndRecheckSampleReview(
    accountId: string,
    nextInput: MeterEvaluationInput,
  ): Promise<StoredReviewRecord> {
    const key = sampleKeyForAccount(accountId);
    const current = await getOrCreateSampleReview(accountId);
    const now = new Date().toISOString();
    const normalizedInput: MeterEvaluationInput = {
      ...nextInput,
      reviewId: current.reviewId,
    };
    const nextEval = evaluateMeterChange(normalizedInput, current.latestEvaluation);
    const nextRevNumber = (current.revisions[0]?.revisionNumber || current.revisions.length) + 1;
    const rev = makeRevisionEntry(nextRevNumber, accountId, normalizedInput, nextEval, null, now);

    const updated: StoredReviewRecord = {
      ...current,
      input: normalizedInput,
      latestEvaluation: nextEval,
      revisions: [rev, ...current.revisions].slice(0, MAX_REVISIONS),
      updatedAtIso: now,
    };

    await adapters.set(key, updated);
    return updated;
  }

  async function getIssueReviewAsUser(
    issueIdOrKey: string,
  ): Promise<
    | { ok: true; exists: true; record: StoredReviewRecord; issue: JiraIssueSnapshot }
    | { ok: true; exists: false; issue: JiraIssueSnapshot }
    | { ok: false; status: number; error: string }
  > {
    const jiraLookup = await fetchJiraIssueAsUser(issueIdOrKey);
    if (!jiraLookup.ok) {
      return jiraLookup;
    }

    const issue = jiraLookup.issue;
    const [existing, commentMeta] = await Promise.all([
      adapters.get<StoredReviewRecord>(issueStorageKey(issue.id)),
      adapters.get<CommentMetadata>(commentMetaStorageKey(issue.id)),
    ]);
    if (!existing) {
      return { ok: true, exists: false, issue };
    }

    let nextRecord = existing;
    const issueMovedOrRenamed =
      existing.jiraIssueKey !== issue.key || existing.jiraIssueSummary !== issue.summary;
    const outdated = existing.latestEvaluation.policyVersion !== POLICY_VERSION;
    const issueUpdatedAfterReview = outdated || workOrderChangedSinceReview(existing, issue);

    if (issueMovedOrRenamed || (issueUpdatedAfterReview && existing.sourceState === 'FRESH')) {
      nextRecord = {
        ...existing,
        jiraIssueKey: issue.key,
        jiraIssueSummary: issue.summary,
        jiraIssueStatus: issue.statusName,
        sourceState: issueUpdatedAfterReview ? 'STALE_SOURCE_UPDATED' : existing.sourceState,
        staleReason: outdated ? "Evidence rules changed. Re-verify against Jira." : issueUpdatedAfterReview
          ? `Jira issue ${issue.key} was modified (${issue.updated}) after the last saved verification.`
          : existing.staleReason,
        staleDetectedAtIso: issueUpdatedAfterReview
          ? existing.staleDetectedAtIso || new Date().toISOString()
          : existing.staleDetectedAtIso,
      };
      await adapters.set(issueStorageKey(issue.id), nextRecord);
      if (nextRecord.sourceState !== existing.sourceState) {
        await publishGate(nextRecord);
      }
    }

    const hydratedRecord: StoredReviewRecord = commentMeta
      ? {
          ...nextRecord,
          lastCommentId: commentMeta.lastCommentId,
          lastCommentAtIso: commentMeta.lastCommentAtIso,
        }
      : nextRecord;

    return { ok: true, exists: true, record: hydratedRecord, issue };
  }

  async function saveAndRecheckIssueReview(params: {
    issueIdOrKey: string;
    accountId: string;
    input: Omit<MeterEvaluationInput, 'reviewId'> & { reviewId?: string };
    expectedFingerprint?: string;
    inputChangesFromJira?: InputChange[];
  }): Promise<
    | { ok: true; record: StoredReviewRecord; issue: JiraIssueSnapshot }
    | { ok: false; status: number; error: string }
  > {
    const jiraLookup = await fetchJiraIssueAsUser(params.issueIdOrKey);
    if (!jiraLookup.ok) {
      return jiraLookup;
    }

    const issue = jiraLookup.issue;
    const key = issueStorageKey(issue.id);
    const existing = await adapters.get<StoredReviewRecord>(key);
    const now = new Date().toISOString();

    if (params.expectedFingerprint && params.expectedFingerprint !== issue.materialFingerprint) {
      return { ok: false, status: 409, error: 'Work order changed during verification. Reload and retry.' };
    }
    const fullInput: MeterEvaluationInput = {
      ...params.input,
      reviewId: `JIRA-${issue.id}`,
    };

    const evaluation = evaluateMeterChange(fullInput, existing?.latestEvaluation || null);
    const nextRevNumber = existing
      ? (existing.revisions[0]?.revisionNumber || existing.revisions.length) + 1
      : 1;
    const rev = makeRevisionEntry(
      nextRevNumber,
      params.accountId,
      fullInput,
      evaluation,
      issue.updated || null,
      now,
    );
    if (params.inputChangesFromJira && params.inputChangesFromJira.length > 0) {
      rev.inputChangesFromJira = params.inputChangesFromJira;
    }

    const draftRecord: StoredReviewRecord = {
      reviewId: `JIRA-${issue.id}`,
      kind: 'JIRA_ISSUE',
      ownerAccountId: existing?.ownerAccountId || params.accountId,
      jiraIssueId: issue.id,
      jiraIssueKey: issue.key,
      jiraIssueSummary: issue.summary,
      jiraIssueStatus: issue.statusName,
      sourceIssueUpdatedAt: issue.updated || null,
      sourceMaterialFingerprint: issue.materialFingerprint || null,
      sourceState: 'FRESH',
      staleReason: null,
      staleDetectedAtIso: null,
      input: fullInput,
      latestEvaluation: evaluation,
      revisions: [rev, ...(existing?.revisions || [])].slice(0, MAX_REVISIONS),
      lastCommentId: existing?.lastCommentId || null,
      lastCommentAtIso: existing?.lastCommentAtIso || null,
      createdAtIso: existing?.createdAtIso || now,
      updatedAtIso: now,
    };

    // Publish the JQL-indexed release gate, then re-read Jira so the property write
    // can never be mistaken for an external work-order change.
    await publishGate(draftRecord);
    let record = draftRecord;
    if (adapters.publishReleaseGate) {
      const refreshed = await fetchJiraIssueAsUser(issue.id);
      if (refreshed.ok && refreshed.issue.updated) {
        record = {
          ...draftRecord,
          sourceIssueUpdatedAt: refreshed.issue.updated,
          // Keep the fingerprint of the evidence actually evaluated.
        };
      }
    }

    await adapters.set(key, record);
    return { ok: true, record, issue };
  }

  async function listAccessibleIssueReviews(): Promise<StoredReviewRecord[]> {
    const results = await adapters.listByPrefix<StoredReviewRecord>('issue:', 20);
    const accessible: StoredReviewRecord[] = [];
    for (const item of results) {
      const rec = item.value;
      if (!rec.jiraIssueId) continue;
      const jiraLookup = await fetchJiraIssueAsUser(rec.jiraIssueId);
      if (!jiraLookup.ok) {
        continue;
      }
      const issue = jiraLookup.issue;
      const isStale = rec.sourceState === 'FRESH' && (rec.latestEvaluation.policyVersion !== POLICY_VERSION || workOrderChangedSinceReview(rec, issue));

      accessible.push({
        ...rec,
        jiraIssueKey: issue.key,
        jiraIssueSummary: issue.summary,
        jiraIssueStatus: issue.statusName,
          sourceState: isStale ? 'STALE_SOURCE_UPDATED' : rec.sourceState,
      });
    }

    accessible.sort((a, b) => b.updatedAtIso.localeCompare(a.updatedAtIso));
    return accessible;
  }

  async function postVerificationCommentAsUser(
    issueIdOrKey: string,
  ): Promise<
    | { ok: true; commentId: string; record: StoredReviewRecord }
    | { ok: false; status: number; error: string }
  > {
    const found = await getIssueReviewAsUser(issueIdOrKey);
    if (!found.ok) {
      return found;
    }
    if (!found.exists) {
      return {
        ok: false,
        status: 404,
        error: `No MeterTrace verification run exists yet for ${found.issue.key}. Save and run a check first.`,
      };
    }

    const { record, issue } = found;
    if (record.sourceState === 'STALE_SOURCE_UPDATED' || record.sourceState === 'SOURCE_DELETED') {
      return {
        ok: false,
        status: 409,
        error: `Cannot post verification evidence for ${issue.key} while the review is stale. Re-verify against Jira first.`,
      };
    }

    const ev = record.latestEvaluation;
    const revNo = record.revisions[0]?.revisionNumber || record.revisions.length;

    const lines = [
      `MeterTrace Verification Evidence (Rev ${revNo})`,
      `Status: ${ev.status} | Policy: ${ev.policyVersion}`,
      `Meter / NMI: ${record.input.nmiOrMeterId} (${record.input.oldRegisterId} -> ${record.input.newRegisterId})`,
      `Authorized Work-Order Cutover: ${record.input.authorizedCutoverIso || 'Not provided'}`,
      `Proposed Register Effective Time: ${record.input.proposedCutoverIso || 'Not provided'}`,
      `Intervals Checked: ${ev.totalIntervalCount} | Total Authorized: ${formatKwhFromWh(ev.totalAuthorizedWh)} | Total Ledger Delta: ${formatKwhFromWh(ev.totalEnergyDeltaWh)}`,
      `Misassigned Intervals: ${ev.misassignedIntervalCount} (${formatKwhFromWh(ev.misassignedWh)} / ${formatWh(ev.misassignedWh)})`,
      `Overlaps: ${ev.overlapCount} | Coverage Gaps: ${ev.gapCount} | Duplicates: ${ev.duplicateCount}`,
      `Input Digest (SHA-256): ${ev.inputDigest}`,
    ];

    if (ev.findings.length > 0) {
      lines.push('Top Findings:');
      for (const f of ev.findings.slice(0, 6)) {
        lines.push(`- [${f.code}] ${f.message}`);
      }
    }

    const adfBody = {
      body: {
        type: 'doc',
        version: 1,
        content: [
          {
            type: 'panel',
            attrs: {
              panelType: ev.status === 'PASSED' ? 'success' : ev.status === 'FAILED' ? 'error' : 'warning',
            },
            content: [
              {
                type: 'paragraph',
                content: [{ type: 'text', text: lines[0], marks: [{ type: 'strong' }] }],
              },
              {
                type: 'codeBlock',
                attrs: { language: 'text' },
                content: [{ type: 'text', text: lines.slice(1).join('\n') }],
              },
            ],
          },
        ],
      },
    };

    const posted = await adapters.postJiraComment(issue.id, adfBody);
    if (!posted.ok) {
      return posted;
    }

    // Store comment metadata strictly under the isolated `comment:<issueId>` key.
    // `postVerificationCommentAsUser` NEVER writes `issue:<issueId>` and NEVER exempts
    // legacy (pre-fingerprint) timestamp updates, eliminating lost-update, resurrection,
    // and concurrent-edit-exemption races across all records.
    const now = new Date().toISOString();
    const commentMeta: CommentMetadata = {
      lastCommentId: posted.commentId,
      lastCommentAtIso: now,
    };
    await adapters.set(commentMetaStorageKey(issue.id), commentMeta);

    const latestStored = await adapters.get<StoredReviewRecord>(issueStorageKey(issue.id));
    if (!latestStored) {
      return {
        ok: false,
        status: 404,
        error: `MeterTrace verification record for ${issue.key} was removed while posting the comment.`,
      };
    }

    // Re-read via getIssueReviewAsUser so any concurrent material edit is surfaced cleanly
    // while preserving concurrent STALE triggers, deletions, or newer revisions untouched.
    const latestView = await getIssueReviewAsUser(issue.id);
    if (latestView.ok && latestView.exists) {
      return { ok: true, commentId: posted.commentId, record: latestView.record };
    }
    return {
      ok: true,
      commentId: posted.commentId,
      record: {
        ...latestStored,
        lastCommentId: commentMeta.lastCommentId,
        lastCommentAtIso: commentMeta.lastCommentAtIso,
      },
    };
  }

  async function markIssueReviewStaleFromTrigger(params: {
    issueId: string;
    issueKey?: string;
    issueUpdatedAt?: string;
    deleted?: boolean;
    reason?: string;
  }): Promise<{ updated: boolean }> {
    const key = issueStorageKey(params.issueId);
    const existing = await adapters.get<StoredReviewRecord>(key);
    if (!existing) {
      return { updated: false };
    }

    const now = new Date().toISOString();
    const next: StoredReviewRecord = {
      ...existing,
      jiraIssueKey: params.issueKey || existing.jiraIssueKey,
      sourceState: params.deleted ? 'SOURCE_DELETED' : 'STALE_SOURCE_UPDATED',
      staleReason: params.deleted
        ? `Linked Jira issue ${params.issueKey || params.issueId} was deleted.`
        : params.reason ||
          `Linked Jira issue ${params.issueKey || existing.jiraIssueKey || params.issueId} changed.`,
      staleDetectedAtIso: now,
    };

    await adapters.set(key, next);
    await publishGate(next);
    return { updated: true };
  }

  return {
    fetchJiraIssueAsUser,
    getOrCreateSampleReview,
    getSampleReviewIfExists,
    updateAndRecheckSampleReview,
    getIssueReviewAsUser,
    saveAndRecheckIssueReview,
    listAccessibleIssueReviews,
    postVerificationCommentAsUser,
    markIssueReviewStaleFromTrigger,
  };
}

const forgeAdapters: ReviewStoreAdapters = {
  get: <T,>(key: string) => kvs.get<T>(key),
  set: (key: string, value: unknown) => kvs.set(key, value),
  listByPrefix: async <T,>(prefix: string, limit: number) => {
    const res = await kvs
      .query()
      .where('key', WhereConditions.beginsWith(prefix))
      .limit(limit)
      .getMany<T>();
    return res.results.map((r) => ({ key: r.key, value: r.value }));
  },
  fetchJiraIssue: async (issueIdOrKey: string) => {
    const response = await api
      .asUser()
      .requestJira(route`/rest/api/3/issue/${issueIdOrKey}?fields=summary,status,updated,description,attachment`, {
        headers: { Accept: 'application/json' },
      });

    if (response.status === 404) {
      return {
        ok: false,
        status: 404,
        error: `Jira issue "${issueIdOrKey}" was not found or is not visible to your account.`,
      };
    }
    if (response.status === 403 || response.status === 401) {
      return {
        ok: false,
        status: response.status,
        error: `Access denied reading Jira issue "${issueIdOrKey}".`,
      };
    }
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        error: `Jira API returned status ${response.status} for "${issueIdOrKey}".`,
      };
    }

    const data = (await response.json()) as {
      id: string;
      key: string;
      fields?: {
        summary?: string;
        status?: { name?: string };
        updated?: string;
        description?: unknown;
        attachment?: Array<{ id?: string; filename?: string; size?: number }>;
      };
    };

    return {
      ok: true,
      issue: {
        id: data.id,
        key: data.key,
        summary: data.fields?.summary || '',
        statusName: data.fields?.status?.name || 'Unknown',
        updated: data.fields?.updated || '',
        materialFingerprint: computeMaterialFingerprint({
          summary: data.fields?.summary || '',
          descriptionText: adfToPlainText(data.fields?.description),
          attachments: data.fields?.attachment || [],
        }),
      },
    };
  },
  postJiraComment: async (issueId: string, adfBody: unknown) => {
    const commentRes = await api
      .asUser()
      .requestJira(route`/rest/api/3/issue/${issueId}/comment`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(adfBody),
      });

    if (!commentRes.ok) {
      return {
        ok: false,
        status: commentRes.status,
        error: `Unable to post verification note (HTTP ${commentRes.status}). Check Add Comments permission.`,
      };
    }
    const commentJson = (await commentRes.json()) as { id: string };
    return { ok: true, commentId: commentJson.id };
  },
  publishReleaseGate: publishReleaseGateProperty,
};

const defaultStore = createReviewStore(forgeAdapters);

export const {
  fetchJiraIssueAsUser,
  getOrCreateSampleReview,
  getSampleReviewIfExists,
  updateAndRecheckSampleReview,
  getIssueReviewAsUser,
  saveAndRecheckIssueReview,
  listAccessibleIssueReviews,
  postVerificationCommentAsUser,
  markIssueReviewStaleFromTrigger,
} = defaultStore;

export function buildReviewInputFromCsv(params: {
  reviewId: string;
  nmiOrMeterId: string;
  oldRegisterId: string;
  newRegisterId: string;
  authorizedCutoverIso: string | null;
  proposedCutoverIso: string | null;
  csvText: string;
}): { ok: true; input: MeterEvaluationInput } | { ok: false; errors: string[] } {
  const parsed = parseIntervalCsv(params.csvText);
  if (!parsed.ok) {
    return { ok: false, errors: parsed.errors };
  }
  return {
    ok: true,
    input: {
      reviewId: params.reviewId,
      nmiOrMeterId: params.nmiOrMeterId,
      oldRegisterId: params.oldRegisterId,
      newRegisterId: params.newRegisterId,
      authorizedCutoverIso: params.authorizedCutoverIso,
      proposedCutoverIso: params.proposedCutoverIso,
      intervals: parsed.intervals,
    },
  };
}
