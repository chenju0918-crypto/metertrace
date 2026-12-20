import { parseIntervalCsv } from './csvParser';
import type { WorkOrderExtraction } from './workOrderExtractor';
import type { MeterEvaluationInput } from './meterReplayEngine';

/** Use only this Jira snapshot. Neither the browser nor an earlier review supplies missing fields. */
export function inputFromWorkOrder(
  live: WorkOrderExtraction,
  reviewId: string,
): { ok: true; input: MeterEvaluationInput } | { ok: false; error: string } {
  if (live.attachmentError) return { ok: false, error: live.attachmentError };
  if (live.conflicts?.length) return { ok: false, error: live.conflicts.join(' ') };
  const file = live.intervalsCsv ? parseIntervalCsv(live.intervalsCsv.csvText) : null;
  if (file && !file.ok) return { ok: false, error: file.errors.join(' ') };
  return {
    ok: true,
    input: {
      reviewId,
      nmiOrMeterId: live.nmiOrMeterId?.value ?? '',
      oldRegisterId: live.oldRegisterId?.value ?? '',
      newRegisterId: live.newRegisterId?.value ?? '',
      authorizedCutoverIso: live.authorizedCutoverIso?.value ?? null,
      proposedCutoverIso: live.proposedCutoverIso?.value ?? null,
      intervals: file?.intervals ?? [],
      ...(file?.channel ? { channel: file.channel } : {}),
      ...(live.expectedWindow ? { expectedWindow: live.expectedWindow } : {}),
    },
  };
}
