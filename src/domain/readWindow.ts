import { parseStrictIsoWithOffset } from './timestamp';

/** One day of five-minute data, or the equivalent at another cadence. */
export const MAX_READS = 288;

export interface ExpectedWindow {
  startIso: string;
  endIso: string;
  minutes: number;
}

export interface WindowEvidence {
  basis: 'declared' | 'observed';
  /** Inclusive start and exclusive end in UTC epoch milliseconds. */
  start: number | null;
  end: number | null;
  minutes: number | null;
  expected: number | null;
  present: number;
  missing: number | null;
  gaps: Array<{ start: number; end: number; count: number }>;
  problem: string | null;
}

type Read = { utcMs: number; durationMinutes: number };

export function assessWindow(
  sorted: readonly Read[],
  boundaries: readonly number[],
  declared?: ExpectedWindow,
): WindowEvidence {
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  const step = declared ? declared.minutes : first?.durationMinutes;
  const report: WindowEvidence = {
    basis: declared ? 'declared' : 'observed',
    start: null,
    end: null,
    minutes: null,
    expected: null,
    present: 0,
    missing: null,
    gaps: [],
    problem: null,
  };
  const fail = (problem: string) => ({ ...report, problem });
  if (!first && !declared) return fail('Attach interval reads spanning the cutover.');
  if (!Number.isSafeInteger(step) || step < 1 || step > 1440) {
    return fail('Supply a positive whole-minute interval of at most one day.');
  }
  const ms = step * 60000;
  report.minutes = step;
  let start = first?.utcMs;
  let end = last?.utcMs + ms;
  if (declared) {
    const from = parseStrictIsoWithOffset(declared.startIso);
    const to = parseStrictIsoWithOffset(declared.endIso);
    if (!from.ok || !to.ok || to.utcMs <= from.utcMs) {
      return fail('Correct the expected window. Use two ordered timestamps with UTC offsets.');
    }
    start = from.utcMs;
    end = to.utcMs;
  }
  const n = (end - start) / ms;
  if (!Number.isInteger(n) || n < 1) return fail('Reading times do not align to the stated cadence.');
  if (n > MAX_READS || sorted.length > MAX_READS) {
    return fail('Use a continuous window of up to ' + MAX_READS + ' readings around the cutover.');
  }
  report.start = start;
  report.end = end;
  report.expected = n;
  const seen = new Set<number>();
  for (const row of sorted) {
    if (row.durationMinutes !== step)
      return fail('Use one consistent interval duration across the export.');
    if (row.utcMs < start || row.utcMs >= end)
      return fail('A reading falls outside the declared work-order window.');
    if ((row.utcMs - start) % ms !== 0)
      return fail('A reading is off the interval grid. Check the time and duration.');
    seen.add(row.utcMs);
  }
  report.present = seen.size;
  report.missing = n - seen.size;
  for (let t = start; t < end; t += ms) {
    if (seen.has(t)) continue;
    const prev = report.gaps[report.gaps.length - 1];
    if (prev && prev.end === t) {
      prev.end += ms;
      prev.count++;
    } else {
      report.gaps.push({ start: t, end: t + ms, count: 1 });
    }
  }
  if (report.missing) {
    const startIso = new Date(report.gaps[0].start).toISOString().replace('.000Z', 'Z');
    return fail(
      report.missing +
        ' missing reading' +
        (report.missing === 1 ? '' : 's') +
        ' from ' +
        startIso +
        '. Attach the complete export.',
    );
  }
  if (seen.size !== sorted.length) return fail('Resolve duplicate reading timestamps.');
  for (const t of boundaries) {
    if (!Number.isFinite(t)) continue;
    if (t <= start || t >= end) {
      return fail('Include reads before and at each cutover. A partial export cannot establish release.');
    }
    if (!seen.has(t))
      return fail('A cutover falls inside a reading. Request data aligned to the change.');
  }
  return report;
}
