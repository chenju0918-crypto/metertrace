/**
 * Settlement release gate, enforced in the Jira workflow.
 *
 * The JQL-indexed issue property makes blocked work orders easy to find, but an issue
 * property is only advisory: anyone with edit permission can overwrite it. This Forge
 * workflow validator reads MeterTrace's authoritative record from Forge storage and
 * rejects the transition it is attached to (for example "Release for settlement")
 * unless the latest verification resolves to CLEAR.
 */

import { kvs } from '@forge/kvs';
import { formatKwhFromWh } from './domain/meterReplayEngine';
import { computeReleaseGate } from './domain/releaseGate';
import type { StoredReviewRecord } from './services/reviewStore';

export interface WorkflowValidatorEvent {
  issue?: { id?: string | number; key?: string };
}

export interface WorkflowValidatorResult {
  result: boolean;
  errorMessage?: string;
}

function issueStorageKey(issueId: string): string {
  return `issue:${issueId.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120)}`;
}

function revisionTag(record: StoredReviewRecord): string {
  const rev = record.revisions[0]?.revisionNumber || record.revisions.length || 1;
  return `Rev #${rev}, sha256:${record.latestEvaluation.inputDigest.slice(0, 12)}`;
}

export function createReleaseValidator(deps: {
  getRecord: (issueId: string) => Promise<StoredReviewRecord | undefined>;
}) {
  return async function validate(event: WorkflowValidatorEvent): Promise<WorkflowValidatorResult> {
    const issueId = event?.issue?.id !== undefined ? String(event.issue.id) : '';
    const issueLabel = event?.issue?.key || issueId || 'this work order';
    if (!issueId) {
      return { result: false, errorMessage: 'MeterTrace: the work order could not be identified, so release is blocked.' };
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

    const ev = record.latestEvaluation;
    const gate = computeReleaseGate({ status: ev.status, sourceState: record.sourceState });
    const tag = revisionTag(record);

    if (gate === 'CLEAR') {
      return { result: true };
    }
    if (gate === 'STALE') {
      return {
        result: false,
        errorMessage: `MeterTrace: ${issueLabel} changed after the last verification (${tag}). ${
          record.staleReason || ''
        } Re-verify against Jira before releasing.`.replace(/\s+/g, ' ').trim(),
      };
    }
    if (ev.status === 'FAILED') {
      return {
        result: false,
        errorMessage: `MeterTrace: release blocked for ${issueLabel}. ${ev.misassignedIntervalCount} interval${
          ev.misassignedIntervalCount === 1 ? '' : 's'
        } (${formatKwhFromWh(ev.misassignedWh)}) would settle to the wrong register (${tag}).`,
      };
    }
    return {
      result: false,
      errorMessage: `MeterTrace: release blocked for ${issueLabel}. Verification evidence is insufficient (${tag}). Fix the work order inputs and re-verify.`,
    };
  };
}

export const validate = createReleaseValidator({
  getRecord: (issueId: string) => kvs.get<StoredReviewRecord>(issueStorageKey(issueId)),
});
