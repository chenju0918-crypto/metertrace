import { IntervalReadingInput } from './meterReplayEngine';

export interface CsvParseResult {
  ok: boolean;
  intervals: IntervalReadingInput[];
  errors: string[];
}

/**
 * Parses CSV or TSV interval series text.
 * Supported columns:
 *   interval_start,wh[,duration_minutes]
 * Header row is optional. Blank lines and `#` comment lines are skipped.
 */
export function parseIntervalCsv(rawText: string, defaultDurationMinutes = 5): CsvParseResult {
  const cleaned = rawText.replace(/^\uFEFF/, '');
  const lines = cleaned
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));

  if (lines.length === 0) {
    return {
      ok: false,
      intervals: [],
      errors: ['Interval CSV input is empty. Provide rows formatted as: 2026-12-10T10:00:00Z,500'],
    };
  }

  const intervals: IntervalReadingInput[] = [];
  const errors: string[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const delimiter = line.includes('\t') ? '\t' : ',';
    const cells = line.split(delimiter).map((c) => c.trim());

    // Skip optional header row
    if (
      i === 0 &&
      /^(interval|timestamp|start|time)/i.test(cells[0]) &&
      cells.length >= 2 &&
      /^(wh|energy|watt|value|reading)/i.test(cells[1])
    ) {
      continue;
    }

    if (cells.length < 2) {
      errors.push(`Line ${i + 1}: Expected "timestamp,wh[,duration_minutes]" but found "${line}".`);
      continue;
    }

    const whNum = Number(cells[1]);
    if (!Number.isSafeInteger(whNum) || whNum < 0) {
      errors.push(`Line ${i + 1}: Watt-hours "${cells[1]}" must be a non-negative integer (e.g. 500).`);
      continue;
    }

    let duration = defaultDurationMinutes;
    if (cells.length >= 3 && cells[2] !== '') {
      const parsedDur = Number(cells[2]);
      if (!Number.isSafeInteger(parsedDur) || parsedDur <= 0) {
        errors.push(`Line ${i + 1}: Duration "${cells[2]}" must be a positive integer in minutes.`);
        continue;
      }
      duration = parsedDur;
    }

    intervals.push({
      intervalStartIso: cells[0],
      durationMinutes: duration,
      wh: whNum,
    });
  }

  if (intervals.length === 0 && errors.length === 0) {
    errors.push('No interval rows found after CSV header.');
  }

  return {
    ok: errors.length === 0 && intervals.length > 0,
    intervals,
    errors,
  };
}

export function formatIntervalsAsCsv(intervals: IntervalReadingInput[]): string {
  const header = 'interval_start,wh,duration_minutes';
  const body = intervals.map((r) => `${r.intervalStartIso},${r.wh},${r.durationMinutes}`);
  return [header, ...body].join('\n');
}
