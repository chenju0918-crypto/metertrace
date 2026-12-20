/**
 * Settlement release gate, enforced in the Jira workflow.
 *
 * The JQL-indexed issue property makes blocked work orders easy to find, but an issue
 * property is only advisory: anyone with edit permission can overwrite it. This Forge
 * workflow validator reads MeterTrace's authoritative record from Forge storage and
 * rejects the transition it is attached to (for example "Release for settlement")
 * unless the latest verification resolves to CLEAR.
 */

import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { decodeRecord } from './services/recordCodec';
import { computeMaterialFingerprint, isMaterialChange } from './domain/materialChange';
import { POLICY_VERSION, evaluateMeterChange, formatKwhFromWh } from './domain/meterReplayEngine';
import { computeReleaseGate } from './domain/releaseGate';
import { adfToPlainText } from './domain/workOrderExtractor';
import { workOrderChangedSinceReview, type StoredReviewRecord } from './services/reviewStore';

export interface WorkflowValidatorEvent {
  issue?: { id?: string | number; key?: string };
  modifiedFields?: Record<string, unknown>;
}

export interface WorkflowValidatorResult {
  result: boolean;
  errorMessage?: string;
}

export interface LiveIssueFreshness {
  updated: string;
  materialFingerprint: string;
}

function issueStorageKey(issueId: string): string {
  return `issue:${issueId.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120)}`;
}

function revisionTag(record: StoredReviewRecord): string {
  const rev = record.revisions[0]?.revisionNumber || record.revisions.length || 1;
  return `Rev #${rev}, sha256:${record.latestEvaluation.inputDigest.slice(0, 12)}`;
}

function describeFailureDefects(record: StoredReviewRecord): string {
  const ev = record.latestEvaluation;
  const parts: string[] = [];
  if (ev.misassignedIntervalCount > 0) {
    parts.push(
      `${ev.misassignedIntervalCount} interval${
        ev.misassignedIntervalCount === 1 ? '' : 's'
      } (${formatKwhFromWh(ev.misassignedWh)}) would settle to the wrong register`,
    );
  }
  if (ev.overlapCount > 0) {
    parts.push(`${ev.overlapCount} overlapping register window${ev.overlapCount === 1 ? '' : 's'}`);
  }
  if (ev.gapCount > 0) {
    parts.push(`${ev.gapCount} register coverage gap${ev.gapCount === 1 ? '' : 's'}`);
  }
  if (ev.duplicateCount > 0) {
    parts.push(`${ev.duplicateCount} duplicate interval reading${ev.duplicateCount === 1 ? '' : 's'}`);
  }
  return parts.length > 0 ? parts.join('; ') : ev.summaryHeadline;
}

async function fetchLiveIssueFreshnessAsApp(issueId: string): Promise<LiveIssueFreshness | null> {
  const response = await api
    .asApp()
    .requestJira(route`/rest/api/3/issue/${issueId}?fields=summary,description,attachment,updated`, {
      headers: { Accept: 'application/json' },
    });
  if (!response.ok) return null;
  const data = (await response.json()) as {
    fields?: {
      summary?: string;
      description?: unknown;
      attachment?: Array<{ id?: string; filename?: string; size?: number }>;
      updated?: string;
    };
  };
  if (typeof data.fields?.summary !== 'string' || !Array.isArray(data.fields.attachment)) return null;
  return {
    updated: data.fields?.updated || '',
    materialFingerprint: computeMaterialFingerprint({
      summary: data.fields?.summary || '',
      descriptionText: adfToPlainText(data.fields?.description),
      attachments: data.fields?.attachment || [],
    }),
  };
}

export function createReleaseValidator(deps: {
  getRecord: (issueId: string) => Promise<StoredReviewRecord | undefined>;
  getLiveIssueFreshness?: (issueId: string) => Promise<LiveIssueFreshness | null>;
}) {
  return async function validate(event: WorkflowValidatorEvent): Promise<WorkflowValidatorResult> {
    const issueId = event?.issue?.id !== undefined ? String(event.issue.id) : '';
    const issueLabel = event?.issue?.key || issueId || 'this work order';
    if (!issueId) {
      return {
        result: false,
        errorMessage: 'MeterTrace: the work order could not be identified, so release is blocked.',
      };
    }

    // The Jira REST read below sees the persisted issue. A transition screen
    // may also have unsaved changes. Never approve evidence being edited.
    const fields = Object.keys(event.modifiedFields || {});
    if (fields.length && isMaterialChange(fields)) {
      return {
        result: false,
        errorMessage: 'MeterTrace: save work-order edits separately, then re-verify before release.',
      };
    }

    let record: StoredReviewRecord | undefined;
    try {
      record = await deps.getRecord(issueId);
    } catch {
      return {
        result: false,
        errorMessage: `MeterTrace: the verification for ${issueLabel} could not be read. Release is blocked; try again.`,
      };
    }

    if (!record) {
      return {
        result: false,
        errorMessage: `MeterTrace: no verification exists for ${issueLabel}. Open the MeterTrace panel and run a verification before releasing for settlement.`,
      };
    }

    if (
      record.kind !== 'JIRA_ISSUE' ||
      record.jiraIssueId !== issueId ||
      !record.latestEvaluation?.inputDigest ||
      typeof record.latestEvaluation.inputDigest !== 'string' ||
      !Array.isArray(record.revisions)
    ) {
      return {
        result: false,
        errorMessage: 'MeterTrace: this work order needs a valid Jira verification before release.',
      };
    }
    const ev = record.latestEvaluation;
    const gate = computeReleaseGate({ status: ev.status, sourceState: record.sourceState });
    const tag = revisionTag(record);

    if (gate === 'CLEAR') {
      if (ev.policyVersion !== POLICY_VERSION) {
        return {
          result: false,
          errorMessage: 'MeterTrace: evidence rules changed. Re-verify against Jira before release.',
        };
      }
      const last = record.revisions[0];
      if (
        record.sourceState !== 'FRESH' ||
        !record.sourceMaterialFingerprint ||
        !deps.getLiveIssueFreshness ||
        !last ||
        last.status !== 'PASSED' ||
        last.inputDigest !== ev.inputDigest
      ) {
        return {
          result: false,
          errorMessage: 'MeterTrace: the evidence is incomplete. Re-verify against Jira before release.',
        };
      }
      try {
        const replay = evaluateMeterChange(record.input);
        if (replay.status !== 'PASSED' || replay.inputDigest !== ev.inputDigest) {
          return {
            result: false,
            errorMessage: 'MeterTrace: the stored readings and verdict differ. Re-verify before release.',
          };
        }
      } catch {
        return {
          result: false,
          errorMessage: 'MeterTrace: verification data could not be replayed. Release is blocked.',
        };
      }
      {
        let live: LiveIssueFreshness | null = null;
        try {
          live = await deps.getLiveIssueFreshness(issueId);
        } catch {
          return {
            result: false,
            errorMessage: `MeterTrace: live Jira state for ${issueLabel} could not be checked (${tag}). Release is blocked; try again.`,
          };
        }
        if (!live?.materialFingerprint) {
          return {
            result: false,
            errorMessage: `MeterTrace: live Jira state for ${issueLabel} was unavailable (${tag}). Release is blocked; try again.`,
          };
        }
        const changed = workOrderChangedSinceReview(record, {
          id: issueId,
          key: issueLabel,
          summary: '',
          statusName: '',
          updated: live.updated,
          materialFingerprint: live.materialFingerprint,
        });
        if (changed) {
          return {
            result: false,
            errorMessage: `MeterTrace: ${issueLabel} changed materially after the last verification (${tag}). Re-verify against Jira before releasing.`,
          };
        }
      }
      return { result: true };
    }
    if (gate === 'STALE') {
      return {
        result: false,
        errorMessage: `MeterTrace: ${issueLabel} changed after the last verification (${tag}). ${
          record.staleReason || ''
        } Re-verify against Jira before releasing.`
          .replace(/\s+/g, ' ')
          .trim(),
      };
    }
    if (ev.status === 'FAILED') {
      return {
        result: false,
        errorMessage: `MeterTrace: release blocked for ${issueLabel}. ${describeFailureDefects(record)} (${tag}).`,
      };
    }
    return {
      result: false,
      errorMessage: `MeterTrace: release blocked for ${issueLabel}. Verification evidence is insufficient (${tag}). Fix the work order inputs and re-verify.`,
    };
  };
}

export const validate = createReleaseValidator({
  getRecord: async (issueId: string) =>
    decodeRecord<StoredReviewRecord | undefined>(await kvs.get(issueStorageKey(issueId))),
  getLiveIssueFreshness: fetchLiveIssueFreshnessAsApp,
});
