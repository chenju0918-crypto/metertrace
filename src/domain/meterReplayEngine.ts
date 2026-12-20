import { parseStrictIsoWithOffset } from './timestamp';
export { parseStrictIsoWithOffset } from './timestamp';
import { sha256Hex } from './hash';

import { assessWindow, ExpectedWindow, WindowEvidence, MAX_READS } from './readWindow';
import type { ChannelEvidence } from './nem12';

export const POLICY_VERSION = 'metertrace-policy-v3';

export type ReviewStatus = 'PASSED' | 'FAILED' | 'INSUFFICIENT_EVIDENCE';

export type FindingCode =
  | 'SPLIT_INTERVAL'
  | 'INCOMPLETE_READ_WINDOW'
  | 'MISSING_METER_ID'
  | 'IDENTICAL_REGISTERS'
  | 'UNSAFE_ENERGY_TOTAL'
  | 'INVALID_CHANNEL'
  | 'REGISTER_MISASSIGNMENT'
  | 'OVERLAPPING_MAPPING'
  | 'COVERAGE_GAP'
  | 'DUPLICATE_INTERVAL'
  | 'MISSING_WORK_ORDER_CUTOVER'
  | 'MISSING_PROPOSED_MAPPING'
  | 'EMPTY_INTERVAL_SERIES'
  | 'MISSING_TIMEZONE_OFFSET'
  | 'INVALID_TIMESTAMP'
  | 'NON_INTEGER_WH'
  | 'INVALID_REGISTER_WINDOW';

export type RowChangeStatus =
  | 'NONE'
  | 'UNCHANGED'
  | 'RESOLVED_MISMATCH'
  | 'NEW_MISMATCH'
  | 'READING_CHANGED'
  | 'ASSIGNMENT_CHANGED'
  | 'NEW_INTERVAL';

export interface RegisterMappingSegment {
  segmentId: string;
  registerId: string;
  /** Inclusive start ISO timestamp with offset, or null for unbounded past (-infinity). */
  startIso: string | null;
  /** Exclusive end ISO timestamp with offset, or null for unbounded future (+infinity). */
  endIso: string | null;
}

export interface IntervalReadingInput {
  intervalStartIso: string;
  durationMinutes: number;
  wh: number;
}

export interface MeterEvaluationInput {
  reviewId: string;
  nmiOrMeterId: string;
  oldRegisterId: string;
  newRegisterId: string;
  authorizedCutoverIso: string | null;
  proposedCutoverIso: string | null;
  /** Optional explicit schedules for advanced overlap/gap/multi-register scenarios. */
  authorizedSegments?: RegisterMappingSegment[];
  proposedSegments?: RegisterMappingSegment[];
  intervals: IntervalReadingInput[];
  expectedWindow?: ExpectedWindow;
  channel?: ChannelEvidence;
}

export interface IntervalComparisonRow {
  intervalStartIso: string;
  intervalStartUtcIso: string;
  intervalStartUtcMs: number;
  durationMinutes: number;
  wh: number;
  authorizedRegisterId: string | null;
  proposedRegisterId: string | null;
  status: 'MATCHED' | 'MISASSIGNED' | 'OVERLAP' | 'GAP' | 'DUPLICATE' | 'INVALID';
  findingCodes: FindingCode[];
  changeSincePreviousRun: RowChangeStatus;
  previousProposedRegisterId: string | null;
}

export interface RegisterSummaryRow {
  registerId: string;
  authorizedWh: number;
  proposedWh: number;
  deltaWh: number;
  authorizedIntervalCount: number;
  proposedIntervalCount: number;
}

export interface EvaluationFinding {
  code: FindingCode;
  severity: 'ERROR' | 'INSUFFICIENT_EVIDENCE';
  message: string;
  intervalStartIso?: string;
  expectedRegisterId?: string | null;
  actualRegisterId?: string | null;
  wh?: number;
}

export interface MeterEvaluationResult {
  policyVersion: string;
  status: ReviewStatus;
  inputDigest: string;
  totalIntervalCount: number;
  totalAuthorizedWh: number;
  totalProposedWh: number;
  totalEnergyDeltaWh: number;
  misassignedIntervalCount: number;
  misassignedWh: number;
  overlapCount: number;
  gapCount: number;
  duplicateCount: number;
  changedIntervalCount: number;
  registerSummaries: RegisterSummaryRow[];
  findings: EvaluationFinding[];
  rows: IntervalComparisonRow[];
  summaryHeadline: string;
  coverage?: WindowEvidence;
  removedIntervalCount?: number;
}

interface NormalizedSegment {
  segmentId: string;
  registerId: string;
  startMs: number;
  endMs: number;
}

export function formatKwhFromWh(wh: number): string {
  const sign = wh < 0 ? '-' : '';
  const abs = Math.abs(Math.trunc(wh));
  const whole = Math.floor(abs / 1000);
  const frac = String(abs % 1000).padStart(3, '0');
  return `${sign}${whole.toLocaleString('en-US')}.${frac} kWh`;
}

export function formatWh(wh: number): string {
  return `${Math.trunc(wh).toLocaleString('en-US')} Wh`;
}

function buildCutoverSegments(
  prefix: string,
  oldRegisterId: string,
  newRegisterId: string,
  cutoverUtcMs: number,
): NormalizedSegment[] {
  return [
    {
      segmentId: `${prefix}-old`,
      registerId: oldRegisterId,
      startMs: Number.NEGATIVE_INFINITY,
      endMs: cutoverUtcMs,
    },
    {
      segmentId: `${prefix}-new`,
      registerId: newRegisterId,
      startMs: cutoverUtcMs,
      endMs: Number.POSITIVE_INFINITY,
    },
  ];
}

function normalizeExplicitSegments(
  segments: RegisterMappingSegment[],
  findings: EvaluationFinding[],
): NormalizedSegment[] {
  const normalized: NormalizedSegment[] = [];
  for (const seg of segments) {
    const reg = seg.registerId?.trim();
    if (!reg) {
      findings.push({
        code: 'INVALID_REGISTER_WINDOW',
        severity: 'INSUFFICIENT_EVIDENCE',
        message: `Segment "${seg.segmentId}" is missing a register ID.`,
      });
      continue;
    }

    let startMs = Number.NEGATIVE_INFINITY;
    if (seg.startIso !== null && seg.startIso !== undefined && seg.startIso.trim() !== '') {
      const parsedStart = parseStrictIsoWithOffset(seg.startIso);
      if (!parsedStart.ok) {
        findings.push({
          code: parsedStart.code,
          severity: 'INSUFFICIENT_EVIDENCE',
          message: `Segment "${seg.segmentId}" start time invalid: ${parsedStart.reason}`,
        });
        continue;
      }
      startMs = parsedStart.utcMs;
    }

    let endMs = Number.POSITIVE_INFINITY;
    if (seg.endIso !== null && seg.endIso !== undefined && seg.endIso.trim() !== '') {
      const parsedEnd = parseStrictIsoWithOffset(seg.endIso);
      if (!parsedEnd.ok) {
        findings.push({
          code: parsedEnd.code,
          severity: 'INSUFFICIENT_EVIDENCE',
          message: `Segment "${seg.segmentId}" end time invalid: ${parsedEnd.reason}`,
        });
        continue;
      }
      endMs = parsedEnd.utcMs;
    }

    if (startMs >= endMs) {
      findings.push({
        code: 'INVALID_REGISTER_WINDOW',
        severity: 'INSUFFICIENT_EVIDENCE',
        message: `Segment "${seg.segmentId}" (${reg}) has start >= end under half-open [start, end) semantics.`,
      });
      continue;
    }

    normalized.push({
      segmentId: seg.segmentId,
      registerId: reg,
      startMs,
      endMs,
    });
  }
  return normalized;
}

function resolveSegmentsAt(utcMs: number, segments: NormalizedSegment[]): NormalizedSegment[] {
  return segments.filter((seg) => seg.startMs <= utcMs && utcMs < seg.endMs);
}

export function evaluateMeterChange(
  input: MeterEvaluationInput,
  previousResult?: MeterEvaluationResult | null,
): MeterEvaluationResult {
  const findings: EvaluationFinding[] = [];
  const oldReg = input.oldRegisterId?.trim() || '';
  const newReg = input.newRegisterId?.trim() || '';

  if (!input.nmiOrMeterId?.trim()) {
    findings.push({
      code: 'MISSING_METER_ID',
      severity: 'INSUFFICIENT_EVIDENCE',
      message: 'Identify the meter or NMI in the work order.',
    });
  }
  if (oldReg && oldReg.toUpperCase() === newReg.toUpperCase()) {
    findings.push({
      code: 'IDENTICAL_REGISTERS',
      severity: 'INSUFFICIENT_EVIDENCE',
      message: 'Provide distinct outgoing and incoming register identities.',
    });
  }
  if (input.channel) {
    const nmi = /\bNMI[\s:#-]*([A-Z0-9]{10})\b/i.exec(input.nmiOrMeterId || '')?.[1]?.toUpperCase();
    if (!nmi || nmi !== input.channel.nmi || input.channel.quality !== 'A') {
      findings.push({
        code: 'INVALID_CHANNEL',
        severity: 'INSUFFICIENT_EVIDENCE',
        message: 'Confirm the same ten-character NMI on the work order and the actual-read NEM12 file.',
      });
    }
  }
  let authorizedSegments: NormalizedSegment[] = [];
  let proposedSegments: NormalizedSegment[] = [];

  if (input.authorizedSegments && input.authorizedSegments.length > 0) {
    authorizedSegments = normalizeExplicitSegments(input.authorizedSegments, findings);
  } else if (!input.authorizedCutoverIso || !input.authorizedCutoverIso.trim() || !oldReg || !newReg) {
    findings.push({
      code: 'MISSING_WORK_ORDER_CUTOVER',
      severity: 'INSUFFICIENT_EVIDENCE',
      message: 'Authorized work-order cutover timestamp and both register IDs are required.',
    });
  } else {
    const parsedAuth = parseStrictIsoWithOffset(input.authorizedCutoverIso);
    if (!parsedAuth.ok) {
      findings.push({
        code: parsedAuth.code,
        severity: 'INSUFFICIENT_EVIDENCE',
        message: `Authorized work-order cutover invalid: ${parsedAuth.reason}`,
      });
    } else {
      authorizedSegments = buildCutoverSegments('auth', oldReg, newReg, parsedAuth.utcMs);
    }
  }

  if (input.proposedSegments && input.proposedSegments.length > 0) {
    proposedSegments = normalizeExplicitSegments(input.proposedSegments, findings);
  } else if (!input.proposedCutoverIso || !input.proposedCutoverIso.trim() || !oldReg || !newReg) {
    findings.push({
      code: 'MISSING_PROPOSED_MAPPING',
      severity: 'INSUFFICIENT_EVIDENCE',
      message: 'Proposed register mapping effective timestamp and both register IDs are required.',
    });
  } else {
    const parsedProp = parseStrictIsoWithOffset(input.proposedCutoverIso);
    if (!parsedProp.ok) {
      findings.push({
        code: parsedProp.code,
        severity: 'INSUFFICIENT_EVIDENCE',
        message: `Proposed mapping effective time invalid: ${parsedProp.reason}`,
      });
    } else {
      proposedSegments = buildCutoverSegments('prop', oldReg, newReg, parsedProp.utcMs);
    }
  }

  if (!input.intervals || input.intervals.length === 0) {
    findings.push({
      code: 'EMPTY_INTERVAL_SERIES',
      severity: 'INSUFFICIENT_EVIDENCE',
      message: 'At least one interval reading is required to replay the meter change.',
    });
  }

  const parsedIntervals: Array<{
    rawIso: string;
    utcMs: number;
    utcIso: string;
    durationMinutes: number;
    wh: number;
    inputIndex: number;
  }> = [];

  if (input.intervals?.length > MAX_READS) {
    findings.push({
      code: 'INCOMPLETE_READ_WINDOW',
      severity: 'INSUFFICIENT_EVIDENCE',
      message: 'Limit the cutover export to ' + MAX_READS + ' readings.',
    });
  }
  let energySum = 0;
  for (let i = 0; i < Math.min(input.intervals?.length || 0, MAX_READS); i += 1) {
    const item = input.intervals[i];
    const parsedTs = parseStrictIsoWithOffset(item.intervalStartIso);
    if (!parsedTs.ok) {
      findings.push({
        code: parsedTs.code,
        severity: 'INSUFFICIENT_EVIDENCE',
        intervalStartIso: item.intervalStartIso,
        message: `Interval #${i + 1}: ${parsedTs.reason}`,
      });
      continue;
    }

    if (!Number.isSafeInteger(item.wh) || item.wh < 0) {
      findings.push({
        code: 'NON_INTEGER_WH',
        severity: 'INSUFFICIENT_EVIDENCE',
        intervalStartIso: parsedTs.rawTrimmed,
        message: `Interval ${parsedTs.rawTrimmed} has non-integer or negative Watt-hours (${String(item.wh)}).`,
      });
      continue;
    }

    if (!Number.isSafeInteger(energySum + item.wh)) {
      findings.push({
        code: 'UNSAFE_ENERGY_TOTAL',
        severity: 'INSUFFICIENT_EVIDENCE',
        message: 'The total is outside the exact integer Wh range. Check values and units.',
      });
      break;
    }
    energySum += item.wh;
    parsedIntervals.push({
      rawIso: parsedTs.rawTrimmed,
      utcMs: parsedTs.utcMs,
      utcIso: parsedTs.utcIso,
      durationMinutes: item.durationMinutes,
      wh: item.wh,
      inputIndex: i,
    });
  }

  parsedIntervals.sort((a, b) => a.utcMs - b.utcMs || a.inputIndex - b.inputIndex);

  const prevRowMap = new Map<number, IntervalComparisonRow>();
  if (previousResult?.rows) {
    for (const prevRow of previousResult.rows) {
      prevRowMap.set(prevRow.intervalStartUtcMs, prevRow);
    }
  }

  const seenTimestamps = new Set<number>();
  const rows: IntervalComparisonRow[] = [];
  const registerMap = new Map<string, RegisterSummaryRow>();

  const ensureRegister = (registerId: string): RegisterSummaryRow => {
    let entry = registerMap.get(registerId);
    if (!entry) {
      entry = {
        registerId,
        authorizedWh: 0,
        proposedWh: 0,
        deltaWh: 0,
        authorizedIntervalCount: 0,
        proposedIntervalCount: 0,
      };
      registerMap.set(registerId, entry);
    }
    return entry;
  };

  if (oldReg) ensureRegister(oldReg);
  if (newReg) ensureRegister(newReg);

  let totalAuthorizedWh = 0;
  let totalProposedWh = 0;
  let misassignedIntervalCount = 0;
  let misassignedWh = 0;
  let overlapCount = 0;
  let gapCount = 0;
  let duplicateCount = 0;
  let changedIntervalCount = 0;

  const boundaries = [...authorizedSegments, ...proposedSegments].flatMap((s) => [s.startMs, s.endMs]);
  const canEvaluateSchedules = authorizedSegments.length > 0 && proposedSegments.length > 0;

  for (const interval of parsedIntervals) {
    const rowCodes: FindingCode[] = [];
    const isDuplicate = seenTimestamps.has(interval.utcMs);
    seenTimestamps.add(interval.utcMs);

    if (isDuplicate) {
      duplicateCount += 1;
      rowCodes.push('DUPLICATE_INTERVAL');
      findings.push({
        code: 'DUPLICATE_INTERVAL',
        severity: 'ERROR',
        intervalStartIso: interval.rawIso,
        wh: interval.wh,
        message: `Duplicate interval reading at ${interval.rawIso} (${interval.utcIso}).`,
      });
    }

    let authMatches: NormalizedSegment[] = [];
    let propMatches: NormalizedSegment[] = [];
    let authReg: string | null = null;
    let propReg: string | null = null;
    let rowStatus: IntervalComparisonRow['status'] = isDuplicate ? 'DUPLICATE' : 'INVALID';

    const split = boundaries.some(
      (t) => interval.utcMs < t && t < interval.utcMs + interval.durationMinutes * 60000,
    );
    if (split && !isDuplicate) {
      // Interval energy cannot be divided in proportion to time without load-shape data.
      rowCodes.push('SPLIT_INTERVAL');
      findings.push({
        code: 'SPLIT_INTERVAL',
        severity: 'INSUFFICIENT_EVIDENCE',
        intervalStartIso: interval.rawIso,
        message:
          'A boundary falls inside the reading at ' +
          interval.rawIso +
          '. Obtain aligned reads. No Wh allocated for this row.',
      });
    } else if (canEvaluateSchedules && !isDuplicate) {
      authMatches = resolveSegmentsAt(interval.utcMs, authorizedSegments);
      propMatches = resolveSegmentsAt(interval.utcMs, proposedSegments);

      if (authMatches.length === 1) {
        authReg = authMatches[0].registerId;
        totalAuthorizedWh += interval.wh;
        const summary = ensureRegister(authReg);
        summary.authorizedWh += interval.wh;
        summary.authorizedIntervalCount += 1;
      }

      if (propMatches.length === 1) {
        propReg = propMatches[0].registerId;
        totalProposedWh += interval.wh;
        const summary = ensureRegister(propReg);
        summary.proposedWh += interval.wh;
        summary.proposedIntervalCount += 1;
      }

      if (authMatches.length > 1 || propMatches.length > 1) {
        overlapCount += 1;
        rowStatus = 'OVERLAP';
        rowCodes.push('OVERLAPPING_MAPPING');
        findings.push({
          code: 'OVERLAPPING_MAPPING',
          severity: 'ERROR',
          intervalStartIso: interval.rawIso,
          wh: interval.wh,
          message: `Overlapping register mapping windows cover ${interval.rawIso} (authorized=${authMatches.length}, proposed=${propMatches.length}).`,
        });
      } else if (authMatches.length === 0 || propMatches.length === 0) {
        gapCount += 1;
        rowStatus = 'GAP';
        rowCodes.push('COVERAGE_GAP');
        findings.push({
          code: 'COVERAGE_GAP',
          severity: 'ERROR',
          intervalStartIso: interval.rawIso,
          wh: interval.wh,
          message: `Register mapping coverage gap at ${interval.rawIso} (authorized=${authMatches.length}, proposed=${propMatches.length}).`,
        });
      } else if (authReg !== propReg) {
        misassignedIntervalCount += 1;
        misassignedWh += interval.wh;
        rowStatus = 'MISASSIGNED';
        rowCodes.push('REGISTER_MISASSIGNMENT');
        findings.push({
          code: 'REGISTER_MISASSIGNMENT',
          severity: 'ERROR',
          intervalStartIso: interval.rawIso,
          expectedRegisterId: authReg,
          actualRegisterId: propReg,
          wh: interval.wh,
          message: `${interval.rawIso}: ${formatWh(interval.wh)} assigned to ${propReg} instead of authorized ${authReg}.`,
        });
      } else {
        rowStatus = 'MATCHED';
      }
    }

    let changeSincePreviousRun: RowChangeStatus = 'NONE';
    let previousProposedRegisterId: string | null = null;
    if (previousResult) {
      const prevRow = prevRowMap.get(interval.utcMs);
      if (!prevRow) {
        changeSincePreviousRun = 'NEW_INTERVAL';
        changedIntervalCount += 1;
      } else {
        previousProposedRegisterId = prevRow.proposedRegisterId;
        if (prevRow.status !== 'MATCHED' && rowStatus === 'MATCHED') {
          changeSincePreviousRun = 'RESOLVED_MISMATCH';
          changedIntervalCount += 1;
        } else if (prevRow.status === 'MATCHED' && rowStatus !== 'MATCHED') {
          changeSincePreviousRun = 'NEW_MISMATCH';
          changedIntervalCount += 1;
        } else if (
          prevRow.proposedRegisterId !== propReg ||
          prevRow.authorizedRegisterId !== authReg ||
          prevRow.status !== rowStatus
        ) {
          changeSincePreviousRun = 'ASSIGNMENT_CHANGED';
          changedIntervalCount += 1;
        } else {
          if (prevRow.wh !== interval.wh || prevRow.durationMinutes !== interval.durationMinutes) {
            changeSincePreviousRun = 'READING_CHANGED';
            changedIntervalCount += 1;
          } else {
            changeSincePreviousRun = 'UNCHANGED';
          }
        }
      }
    }

    rows.push({
      intervalStartIso: interval.rawIso,
      intervalStartUtcIso: interval.utcIso,
      intervalStartUtcMs: interval.utcMs,
      durationMinutes: interval.durationMinutes,
      wh: interval.wh,
      authorizedRegisterId: authReg,
      proposedRegisterId: propReg,
      status: rowStatus,
      findingCodes: rowCodes,
      changeSincePreviousRun,
      previousProposedRegisterId,
    });
  }

  const registerSummaries = Array.from(registerMap.values()).map((r) => ({
    ...r,
    deltaWh: r.proposedWh - r.authorizedWh,
  }));

  // Keep a proven assignment error visible even if some other readings are missing.
  const coverage = assessWindow(parsedIntervals, boundaries, input.expectedWindow);
  if (coverage.problem && parsedIntervals.length) {
    findings.push({
      code: 'INCOMPLETE_READ_WINDOW',
      severity: findings.some((f) => f.severity === 'ERROR') ? 'ERROR' : 'INSUFFICIENT_EVIDENCE',
      message: coverage.problem,
    });
  }

  const hasInsufficientEvidence =
    findings.some((f) => f.severity === 'INSUFFICIENT_EVIDENCE') ||
    !canEvaluateSchedules ||
    parsedIntervals.length === 0;
  const hasErrors = findings.some((f) => f.severity === 'ERROR');

  let status: ReviewStatus;
  if (hasInsufficientEvidence) {
    status = 'INSUFFICIENT_EVIDENCE';
  } else if (hasErrors) {
    status = 'FAILED';
  } else {
    status = 'PASSED';
  }

  const totalEnergyDeltaWh = totalProposedWh - totalAuthorizedWh;

  const canonicalPayload = JSON.stringify({
    policyVersion: POLICY_VERSION,
    nmiOrMeterId: input.nmiOrMeterId?.trim() || '',
    // Forge may reorder object keys when the record is persisted.
    expectedWindow: input.expectedWindow
      ? [input.expectedWindow.startIso, input.expectedWindow.endIso, input.expectedWindow.minutes]
      : null,
    channel: input.channel
      ? [
          input.channel.format,
          input.channel.nmi,
          input.channel.suffix,
          input.channel.register,
          input.channel.meterSerial,
          input.channel.unit,
          input.channel.date,
          input.channel.minutes,
          input.channel.quality,
        ]
      : null,
    oldRegisterId: oldReg,
    newRegisterId: newReg,
    authorizedCutoverIso: input.authorizedCutoverIso?.trim() || null,
    proposedCutoverIso: input.proposedCutoverIso?.trim() || null,
    authorizedSegments:
      input.authorizedSegments?.map((s) => [s.segmentId, s.registerId, s.startIso, s.endIso]) || null,
    proposedSegments:
      input.proposedSegments?.map((s) => [s.segmentId, s.registerId, s.startIso, s.endIso]) || null,
    invalidReads: parsedIntervals.length === input.intervals?.length ? null : input.intervals,
    intervals: parsedIntervals.map((x) => ({ t: x.utcIso, d: x.durationMinutes, w: x.wh })),
  });

  const inputDigest = sha256Hex(canonicalPayload);

  let summaryHeadline: string;
  if (status === 'INSUFFICIENT_EVIDENCE') {
    summaryHeadline =
      findings.find((f) => f.code === 'INCOMPLETE_READ_WINDOW')?.message ??
      `Insufficient evidence (${findings.length} input check${findings.length === 1 ? '' : 's'} needed before replay).`;
  } else if (status === 'FAILED') {
    const parts: string[] = [];
    if (misassignedIntervalCount > 0) {
      parts.push(
        `${misassignedIntervalCount} misassigned interval${misassignedIntervalCount === 1 ? '' : 's'} (${formatKwhFromWh(misassignedWh)})`,
      );
    }
    if (overlapCount > 0) parts.push(`${overlapCount} overlap${overlapCount === 1 ? '' : 's'}`);
    if (gapCount > 0) parts.push(`${gapCount} coverage gap${gapCount === 1 ? '' : 's'}`);
    if (duplicateCount > 0) parts.push(`${duplicateCount} duplicate${duplicateCount === 1 ? '' : 's'}`);
    summaryHeadline = `Total ledger delta: ${formatKwhFromWh(totalEnergyDeltaWh)}. Detected ${parts.join(', ')}.`;
  } else {
    summaryHeadline = `Verified ${parsedIntervals.length} intervals (${formatKwhFromWh(totalAuthorizedWh)}) with 0 misassigned readings.`;
  }

  return {
    policyVersion: POLICY_VERSION,
    status,
    inputDigest,
    totalIntervalCount: parsedIntervals.length,
    coverage,
    removedIntervalCount: [...prevRowMap.keys()].filter((t) => !seenTimestamps.has(t)).length,
    totalAuthorizedWh,
    totalProposedWh,
    totalEnergyDeltaWh,
    misassignedIntervalCount,
    misassignedWh,
    overlapCount,
    gapCount,
    duplicateCount,
    changedIntervalCount,
    registerSummaries,
    findings,
    rows,
    summaryHeadline,
  };
}

/** Precision of the reported energy. A gap is never a zero Wh reading. */
export function energyBasis(ev: MeterEvaluationResult) {
  if (ev.status === 'INSUFFICIENT_EVIDENCE' || !ev.totalIntervalCount) return 'UNKNOWN';
  if (ev.coverage?.problem || ev.overlapCount || ev.duplicateCount || ev.gapCount) return 'PARTIAL';
  return ev.coverage?.basis === 'declared' ? 'DECLARED_WINDOW' : 'OBSERVED_SPAN';
}

export function energyNote(ev: MeterEvaluationResult) {
  switch (energyBasis(ev)) {
    case 'UNKNOWN':
      return 'Energy at risk is unknown. Supply complete evidence before release.';
    case 'PARTIAL':
      return 'Only observed, unambiguous assignments are quantified. Hold for review.';
    case 'OBSERVED_SPAN':
      return 'Observed span only. Declare an expected window to detect clipped file edges.';
    case 'DECLARED_WINDOW':
      return 'Every slot in the declared export window is present.';
  }
}
