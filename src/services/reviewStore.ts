import { decisionBrief } from '../domain/decisionBrief';
import { decodeRecord, encodeRecord } from './recordCodec';
import api, { route } from '@forge/api';
import { kvs, WhereConditions } from '@forge/kvs';
import { parseIntervalCsv } from '../domain/csvParser';
import {
  POLICY_VERSION,
  energyBasis,
  energyNote,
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

export type ReviewSourceState = 'SAMPLE_SANDBOX' | 'FRESH' | 'STALE_SOURCE_UPDATED' | 'SOURCE_DELETED';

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
  sourceFile?: string;
  indexWarning?: string;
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
  // Serialize the check of a revision and its write, including stale triggers.
  withIssueWrite?: <T>(issueId: string, persist: () => Promise<T>) => Promise<T>;
  canVerify?: (issueId: string) => Promise<boolean>;
  publishReleaseGate?: (issueId: string, property: ReleaseGateProperty) => Promise<boolean | void>;
}

export function buildReleaseGateProperty(record: StoredReviewRecord): ReleaseGateProperty {
  const ev = record.latestEvaluation;
  const gate = computeReleaseGate({ status: ev.status, sourceState: record.sourceState });
  const basis = gate === 'STALE' ? 'STALE' : energyBasis(ev);
  // Omit the number entirely so an unknown or old value cannot satisfy a
  // numeric JQL filter. A partial observed amount is a lower bound only.
  const quantified = basis !== 'UNKNOWN' && basis !== 'STALE';
  return {
    gate,
    verdict: ev.status,
    sourceState: record.sourceState,
    energyBasis: basis,
    ...(quantified
      ? {
          misassignedWh: ev.misassignedWh,
          misassignedIntervals: ev.misassignedIntervalCount,
        }
      : {}),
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
  async function write<T>(issueId: string, persist: () => Promise<T>): Promise<T> {
    return adapters.withIssueWrite ? adapters.withIssueWrite(issueId, persist) : persist();
  }

  async function publishGate(record: StoredReviewRecord): Promise<void> {
    if (record.kind !== 'JIRA_ISSUE' || !record.jiraIssueId || !adapters.publishReleaseGate) return;
    try {
      if (
        (await adapters.publishReleaseGate(record.jiraIssueId, buildReleaseGateProperty(record))) !==
        false
      )
        return;
    } catch {
      /* KVS remains authoritative even while Jira indexing is unavailable. */
    }
    record.indexWarning = 'Review saved. Jira search could not be updated. Re-verify to retry indexing.';
  }

  async function fetchJiraIssueAsUser(issueIdOrKey: string) {
    const trimmed = issueIdOrKey.trim();
    if (!trimmed) {
      return { ok: false as const, status: 400, error: 'Jira issue key or ID is required.' };
    }
    return adapters.fetchJiraIssue(trimmed);
  }

  function refreshSample(record: StoredReviewRecord) {
    if (record.latestEvaluation.policyVersion === POLICY_VERSION) return record;
    return { ...record, latestEvaluation: evaluateMeterChange(record.input) };
  }

  async function getOrCreateSampleReview(
    accountId: string,
    options?: { reset?: boolean; presetId?: string },
  ): Promise<StoredReviewRecord> {
    const key = sampleKeyForAccount(accountId);
    if (!options?.reset) {
      const existing = await adapters.get<StoredReviewRecord>(key);
      if (existing) {
        return refreshSample(existing);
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
    return existing ? refreshSample(existing) : null;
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
    options?: { readOnly?: boolean },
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

    let nextRecord = { ...existing, jiraIssueStatus: issue.statusName };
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
        staleReason: outdated
          ? 'Evidence rules changed. Re-verify against Jira.'
          : issueUpdatedAfterReview
            ? `Jira issue ${issue.key} was modified (${issue.updated}) after the last saved verification.`
            : existing.staleReason,
        staleDetectedAtIso: issueUpdatedAfterReview
          ? existing.staleDetectedAtIso || new Date().toISOString()
          : existing.staleDetectedAtIso,
      };
      if (!options?.readOnly)
        await write(issue.id, async () => {
          const latest = await adapters.get<StoredReviewRecord>(issueStorageKey(issue.id));
          if (
            latest &&
            latest.updatedAtIso === existing.updatedAtIso &&
            latest.sourceState === existing.sourceState
          ) {
            await adapters.set(issueStorageKey(issue.id), nextRecord);
            if (nextRecord.sourceState !== existing.sourceState) await publishGate(nextRecord);
          }
        });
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
    expectedRevision?: number;
    sourceFile?: string;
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
    return write(
      issue.id,
      async (): Promise<
        | { ok: true; record: StoredReviewRecord; issue: JiraIssueSnapshot }
        | { ok: false; status: number; error: string }
      > => {
        const existing = await adapters.get<StoredReviewRecord>(key);
        const now = new Date().toISOString();

        if (adapters.canVerify && !(await adapters.canVerify(issue.id))) {
          return {
            ok: false,
            status: 403,
            error:
              'Edit Issues permission is required to save a verification. Ask a Jira project editor.',
          };
        }
        const revision = existing?.revisions[0]?.revisionNumber || existing?.revisions.length || 0;
        if (params.expectedRevision !== undefined && params.expectedRevision !== revision) {
          return {
            ok: false,
            status: 409,
            error: 'A newer verification was saved. Reopen this work order.',
          };
        }
        if (params.expectedFingerprint && params.expectedFingerprint !== issue.materialFingerprint) {
          return {
            ok: false,
            status: 409,
            error: 'Work order changed during verification. Reload and retry.',
          };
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
          ...(params.sourceFile ? { sourceFile: params.sourceFile } : {}),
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

        // Store the authoritative review first. A failed write must never publish CLEAR.
        await adapters.set(key, draftRecord);
        let record = draftRecord;
        if (adapters.publishReleaseGate && draftRecord.sourceMaterialFingerprint) {
          const refreshed = await fetchJiraIssueAsUser(issue.id).catch(() => null);
          if (
            !refreshed?.ok ||
            !refreshed.issue.materialFingerprint ||
            workOrderChangedSinceReview(draftRecord, refreshed.issue)
          ) {
            record = {
              ...draftRecord,
              sourceState: 'STALE_SOURCE_UPDATED',
              staleDetectedAtIso: new Date().toISOString(),
              staleReason:
                'The live work order changed or became unavailable while saving. Re-verify against Jira.',
            };
            await adapters.set(key, record);
          }
        }
        await publishGate(record);
        return { ok: true, record, issue };
      },
    );
  }

  async function listAccessibleIssueReviews(): Promise<StoredReviewRecord[]> {
    const results = await adapters.listByPrefix<StoredReviewRecord>('issue:', 20);
    const accessible: StoredReviewRecord[] = [];
    // A bounded fan-out keeps the workbench responsive without bypassing per-user visibility.
    for (let i = 0; i < results.length; i += 4) {
      await Promise.all(
        results.slice(i, i + 4).map(async ({ value: rec }) => {
          if (!rec.jiraIssueId || rec.kind !== 'JIRA_ISSUE' || rec.sourceState === 'SOURCE_DELETED')
            return;
          const lookup = await fetchJiraIssueAsUser(rec.jiraIssueId).catch(() => null);
          if (!lookup?.ok || lookup.issue.id !== rec.jiraIssueId) return;
          const issue = lookup.issue;
          const stale =
            rec.sourceState === 'FRESH' &&
            (rec.latestEvaluation.policyVersion !== POLICY_VERSION ||
              workOrderChangedSinceReview(rec, issue));
          accessible.push({
            ...rec,
            jiraIssueKey: issue.key,
            jiraIssueSummary: issue.summary,
            jiraIssueStatus: issue.statusName,
            sourceState: stale ? 'STALE_SOURCE_UPDATED' : rec.sourceState,
          });
        }),
      );
    }
    return accessible.sort((a, b) => b.updatedAtIso.localeCompare(a.updatedAtIso));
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

    const brief = decisionBrief(record.input, ev);
    const lines = [
      `MeterTrace Verification Evidence (Rev ${revNo})`,
      `Status: ${ev.status} | Policy: ${ev.policyVersion}`,
      `Meter / NMI: ${record.input.nmiOrMeterId} (${record.input.oldRegisterId} -> ${record.input.newRegisterId})`,
      `Authorized Work-Order Cutover: ${record.input.authorizedCutoverIso || 'Not provided'}`,
      `Proposed Register Effective Time: ${record.input.proposedCutoverIso || 'Not provided'}`,
      `Source: ${record.sourceFile || 'Jira work order'} | Evidence: ${energyBasis(ev)}`,
      energyNote(ev),
      brief.nextAction,
      ...(brief.registerChanges || []).map((r) => 'Register ' + r.registerId + ' difference ' + r.change),
      ...brief.missingWindows
        .slice(0, 4)
        .map((g) => 'Request readings from ' + g.fromUtc + ' to ' + g.toUtc + ' (exclusive).'),
      ...(ev.coverage?.expected
        ? [
            `Coverage: ${ev.coverage.present}/${ev.coverage.expected} slots, ${ev.coverage.minutes} minutes each`,
          ]
        : []),
      ...(energyBasis(ev) === 'UNKNOWN'
        ? [`Valid readings: ${ev.totalIntervalCount}. No complete energy estimate.`]
        : [
            `Intervals Checked: ${ev.totalIntervalCount} | Total Authorized: ${formatKwhFromWh(ev.totalAuthorizedWh)} | Total Ledger Delta: ${formatKwhFromWh(ev.totalEnergyDeltaWh)}`,
            `Misassigned Intervals: ${ev.misassignedIntervalCount} (${formatKwhFromWh(ev.misassignedWh)} / ${formatWh(ev.misassignedWh)})`,
          ]),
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
              panelType:
                ev.status === 'PASSED' ? 'success' : ev.status === 'FAILED' ? 'error' : 'warning',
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
    return write(params.issueId, async () => {
      const existing = await adapters.get<StoredReviewRecord>(key);
      if (!existing) {
        return { updated: false };
      }

      // A queued update already included in a later review must not undo it.
      if (
        !params.deleted &&
        (existing.sourceState === 'SOURCE_DELETED' ||
          (params.issueUpdatedAt &&
            existing.sourceIssueUpdatedAt &&
            Date.parse(params.issueUpdatedAt) <= Date.parse(existing.sourceIssueUpdatedAt)))
      )
        return { updated: false };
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
      if (!params.deleted) await publishGate(next);
      return { updated: true };
    });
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
  get: async <T>(key: string) => decodeRecord<T | undefined>(await kvs.get(key)),
  set: (key: string, value: unknown) => kvs.set(key, encodeRecord(value)),
  withIssueWrite: async <T>(issueId: string, persist: () => Promise<T>) => {
    const key = 'write:' + issueId;
    // Longer than an interactive Forge invocation. Expiry also covers a terminated invocation.
    try {
      await kvs.set(key, true, { keyPolicy: 'FAIL_IF_EXISTS', ttl: { unit: 'MINUTES', value: 2 } });
    } catch {
      throw new Error('The review is busy or storage is unavailable. Reopen the issue and retry.');
    }
    try {
      return await persist();
    } finally {
      await kvs.delete(key).catch(() => undefined);
    }
  },
  listByPrefix: async <T>(prefix: string, limit: number) => {
    const res = await kvs
      .query()
      .where('key', WhereConditions.beginsWith(prefix))
      .limit(limit)
      .getMany<unknown>();
    return res.results.map((r) => ({ key: r.key, value: decodeRecord<T>(r.value) }));
  },
  fetchJiraIssue: async (issueIdOrKey: string) => {
    const response = await api
      .asUser()
      .requestJira(
        route`/rest/api/3/issue/${issueIdOrKey}?fields=summary,status,updated,description,attachment`,
        {
          headers: { Accept: 'application/json' },
        },
      );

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

    if (
      !data.id ||
      !data.key ||
      typeof data.fields?.summary !== 'string' ||
      !Array.isArray(data.fields.attachment)
    ) {
      return {
        ok: false,
        status: 502,
        error: 'Jira did not return complete work order fields. Check issue access and attachments.',
      };
    }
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
    const commentRes = await api.asUser().requestJira(route`/rest/api/3/issue/${issueId}/comment`, {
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
  canVerify: async (issueId) => {
    const result = await api
      .asUser()
      .requestJira(route`/rest/api/3/mypermissions?issueId=${issueId}&permissions=EDIT_ISSUES`, {
        headers: { Accept: 'application/json' },
      });
    if (!result.ok) return false;
    const body = (await result.json()) as {
      permissions?: { EDIT_ISSUES?: { havePermission?: boolean } };
    };
    return body.permissions?.EDIT_ISSUES?.havePermission === true;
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
