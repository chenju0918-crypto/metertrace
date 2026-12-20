/**
 * Re-verification against the live Jira work order.
 *
 * When a reviewer clicks "Re-verify against Jira", MeterTrace must not simply replay
 * the inputs it saved last time: the whole point of a stale verification is that the
 * work order changed. This module merges freshly extracted work-order context into the
 * saved input and reports every input that changed, with the sentence it came from.
 *
 * Pure and deterministic: no network, fully unit-testable.
 */

import { parseIntervalCsv } from './csvParser';
import { IntervalReadingInput, MeterEvaluationInput } from './meterReplayEngine';
import { ExtractedField, WorkOrderExtraction } from './workOrderExtractor';

export interface InputChange {
  field:
    | 'nmiOrMeterId'
    | 'oldRegisterId'
    | 'newRegisterId'
    | 'authorizedCutoverIso'
    | 'proposedCutoverIso'
    | 'expectedWindow'
    | 'intervals';
  label: string;
  from: string;
  to: string;
  source: string;
  evidence: string;
}

export interface ReverifyMerge {
  input: MeterEvaluationInput;
  changes: InputChange[];
  /** Values that were in the saved review but can no longer be found in the work order. */
  missingFromWorkOrder: string[];
  /** Problems reading the attached interval CSV (the saved intervals are kept). */
  csvErrors: string[];
}

const TEXT_FIELDS: Array<[Exclude<InputChange['field'], 'intervals' | 'expectedWindow'>, string]> = [
  ['nmiOrMeterId', 'Meter / NMI identifier'],
  ['oldRegisterId', 'Outgoing register'],
  ['newRegisterId', 'Incoming register'],
  ['authorizedCutoverIso', 'Authorized work-order cutover'],
  ['proposedCutoverIso', 'Proposed register effective time'],
];

function summarizeIntervals(intervals: IntervalReadingInput[]): string {
  if (intervals.length === 0) return '0 intervals';
  const totalWh = intervals.reduce((sum, i) => sum + i.wh, 0);
  return `${intervals.length} intervals / ${totalWh.toLocaleString('en-US')} Wh`;
}

function intervalsEqual(a: IntervalReadingInput[], b: IntervalReadingInput[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (
      a[i].intervalStartIso !== b[i].intervalStartIso ||
      a[i].durationMinutes !== b[i].durationMinutes ||
      a[i].wh !== b[i].wh
    ) {
      return false;
    }
  }
  return true;
}

export function mergeWorkOrderIntoInput(
  saved: MeterEvaluationInput,
  extraction: WorkOrderExtraction,
): ReverifyMerge {
  const next: MeterEvaluationInput = { ...saved };
  const changes: InputChange[] = [];
  const missingFromWorkOrder: string[] = [];
  const csvErrors: string[] = [];

  for (const [field, label] of TEXT_FIELDS) {
    const extracted = extraction[field] as ExtractedField | null;
    const savedValue = (saved[field] ?? '') as string;
    if (!extracted) {
      if (savedValue) missingFromWorkOrder.push(label);
      continue;
    }
    if (extracted.value !== savedValue) {
      changes.push({
        field,
        label,
        from: savedValue || '(empty)',
        to: extracted.value,
        source: extracted.source,
        evidence: extracted.evidence,
      });
      (next as unknown as Record<string, unknown>)[field] = extracted.value;
    }
  }

  const describeWindow = (w?: MeterEvaluationInput['expectedWindow']) =>
    w ? w.startIso + ' to ' + w.endIso + ' every ' + w.minutes + ' min' : 'Observed span';
  if (saved.expectedWindow && !extraction.expectedWindow) {
    missingFromWorkOrder.push('Expected window');
  } else if (describeWindow(extraction.expectedWindow) !== describeWindow(saved.expectedWindow)) {
    changes.push({
      field: 'expectedWindow',
      label: 'Expected window',
      source: 'description',
      from: describeWindow(saved.expectedWindow),
      to: describeWindow(extraction.expectedWindow),
      evidence: extraction.windowEvidence || 'Work order',
    });
    next.expectedWindow = extraction.expectedWindow;
  }

  if (extraction.intervalsCsv) {
    const parsed = parseIntervalCsv(extraction.intervalsCsv.csvText);
    if (parsed.ok) {
      if (
        !intervalsEqual(parsed.intervals, saved.intervals) ||
        JSON.stringify(parsed.channel) !== JSON.stringify(saved.channel)
      ) {
        next.channel = parsed.channel;
        changes.push({
          field: 'intervals',
          label: 'Interval readings',
          from: summarizeIntervals(saved.intervals),
          to: summarizeIntervals(parsed.intervals),
          source: 'attachment',
          evidence: `Re-read from attachment ${extraction.intervalsCsv.filename}.`,
        });
        next.intervals = parsed.intervals;
      }
    } else {
      csvErrors.push(...parsed.errors.slice(0, 5));
    }
  } else if (saved.intervals.length > 0) {
    missingFromWorkOrder.push('Interval readings CSV attachment');
  }

  // Explicit mapping schedules are derived from the cutover timestamps; if either
  // timestamp changed, drop stale schedules so the engine rebuilds them.
  if (changes.some((c) => c.field === 'authorizedCutoverIso')) next.authorizedSegments = undefined;
  if (changes.some((c) => c.field === 'proposedCutoverIso')) next.proposedSegments = undefined;

  return { input: next, changes, missingFromWorkOrder, csvErrors };
}

export function describeInputChanges(issueKey: string, merge: ReverifyMerge): string {
  if (merge.changes.length === 0) {
    return `Re-read ${issueKey} from Jira: no verification inputs changed.`;
  }
  const parts = merge.changes.map((c) => `${c.label}: ${c.from} -> ${c.to}`);
  return `Re-read ${issueKey} from Jira. ${merge.changes.length} input${
    merge.changes.length === 1 ? '' : 's'
  } changed: ${parts.join('; ')}.`;
}
