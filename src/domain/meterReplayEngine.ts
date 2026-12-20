import { sha256Hex } from './hash';

export const POLICY_VERSION = 'metertrace-policy-v2';

export type ReviewStatus = 'PASSED' | 'FAILED' | 'INSUFFICIENT_EVIDENCE';

export type FindingCode =
  | 'INCOMPLETE_READ_WINDOW'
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
}

interface NormalizedSegment {
  segmentId: string;
  registerId: string;
  startMs: number;
  endMs: number;
}

const ISO_WITH_OFFSET_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})$/;

export function parseStrictIsoWithOffset(
  raw: string | null | undefined,
): { ok: true; utcMs: number; utcIso: string; rawTrimmed: string } | { ok: false; code: 'MISSING_TIMEZONE_OFFSET' | 'INVALID_TIMESTAMP'; reason: string } {
  if (!raw || typeof raw !== 'string' || !raw.trim()) {
    return { ok: false, code: 'INVALID_TIMESTAMP', reason: 'Timestamp is empty.' };
  }
  const trimmed = raw.trim();
  const match = ISO_WITH_OFFSET_RE.exec(trimmed);
  if (!match) {
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(trimmed) && !/(Z|[+-]\d{2}:\d{2})$/.test(trimmed)) {
      return {
        ok: false,
        code: 'MISSING_TIMEZONE_OFFSET',
        reason: `Timestamp "${trimmed}" must include an explicit UTC offset (Z or ±HH:MM).`,
      };
    }
    return {
      ok: false,
      code: 'INVALID_TIMESTAMP',
      reason: `Timestamp "${trimmed}" is not a valid ISO-8601 date-time with explicit offset.`,
    };
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] ? Number(match[6]) : 0;
  const tz = match[8];

  // Validate calendar bounds (rejects 2026-02-30 etc.)
  const probe = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day ||
    probe.getUTCHours() !== hour ||
    probe.getUTCMinutes() !== minute ||
    probe.getUTCSeconds() !== second
  ) {
    return {
      ok: false,
      code: 'INVALID_TIMESTAMP',
      reason: `Timestamp "${trimmed}" contains an out-of-range calendar or clock component.`,
    };
  }

  if (tz !== 'Z') {
    const tzHours = Number(tz.slice(1, 3));
    const tzMins = Number(tz.slice(4, 6));
    if (tzHours > 14 || tzMins > 59 || (tzHours === 14 && tzMins > 0)) {
      return {
        ok: false,
        code: 'INVALID_TIMESTAMP',
        reason: `Timestamp "${trimmed}" has an invalid timezone offset "${tz}".`,
      };
    }
  }

  const utcMs = Date.parse(trimmed);
  if (!Number.isFinite(utcMs)) {
    return {
      ok: false,
      code: 'INVALID_TIMESTAMP',
      reason: `Timestamp "${trimmed}" could not be parsed.`,
    };
  }

  return {
    ok: true,
    utcMs,
    utcIso: new Date(utcMs).toISOString(),
    rawTrimmed: trimmed,
  };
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

  for (let i = 0; i < (input.intervals || []).length; i += 1) {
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

    if (canEvaluateSchedules && !isDuplicate) {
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
        } else if (prevRow.proposedRegisterId !== propReg || prevRow.status !== rowStatus) {
          changeSincePreviousRun = 'ASSIGNMENT_CHANGED';
          changedIntervalCount += 1;
        } else {
          changeSincePreviousRun = 'UNCHANGED';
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

  // A clean replay is only meaningful if the export brackets both changes.
  // Preserve a proven failure even if part of the series is also missing.
  if (!findings.some(f => f.severity === 'ERROR') && parsedIntervals.length && canEvaluateSchedules) {
    const starts = new Set(parsedIntervals.map(r => r.utcMs));
    const boundary = [...authorizedSegments, ...proposedSegments]
      .flatMap(s => [s.startMs, s.endMs]).filter(Number.isFinite)
      .find(t => t <= parsedIntervals[0].utcMs || !starts.has(t));
    const broken = parsedIntervals.find((r, i) =>
      !Number.isSafeInteger(r.durationMinutes) || r.durationMinutes <= 0 ||
      (i > 0 && parsedIntervals[i-1].utcMs + parsedIntervals[i-1].durationMinutes * 60000 !== r.utcMs));
    if (broken || boundary !== undefined) {
      findings.push({
        code: 'INCOMPLETE_READ_WINDOW',
        severity: 'INSUFFICIENT_EVIDENCE',
        message: broken
          ? `Readings are missing, overlap or have invalid duration near ${broken.rawIso}. Attach a continuous export.`
          : `Include a reading before and one starting at ${new Date(boundary!).toISOString()}. Check interval alignment.`,
      });
    }
  }

  const hasInsufficientEvidence =
    findings.some((f) => f.severity === 'INSUFFICIENT_EVIDENCE') || !canEvaluateSchedules || parsedIntervals.length === 0;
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
    nmiOrMeterId: input.nmiOrMeterId.trim(),
    oldRegisterId: oldReg,
    newRegisterId: newReg,
    authorizedCutoverIso: input.authorizedCutoverIso?.trim() || null,
    proposedCutoverIso: input.proposedCutoverIso?.trim() || null,
    authorizedSegments: input.authorizedSegments || null,
    proposedSegments: input.proposedSegments || null,
    intervals: parsedIntervals.map((x) => ({ t: x.utcIso, d: x.durationMinutes, w: x.wh })),
  });

  const inputDigest = sha256Hex(canonicalPayload);

  let summaryHeadline: string;
  if (status === 'INSUFFICIENT_EVIDENCE') {
    summaryHeadline = findings.find(f => f.code === 'INCOMPLETE_READ_WINDOW')?.message ?? `Insufficient evidence (${findings.length} input check${findings.length === 1 ? '' : 's'} needed before replay).`;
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
