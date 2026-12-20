import type { IntervalReadingInput } from './meterReplayEngine';
import { parseNem12, type ChannelEvidence } from './nem12';
import { MAX_READS } from './readWindow';
import { parseStrictIsoWithOffset } from './timestamp';

export interface CsvParseResult {
  ok: boolean;
  intervals: IntervalReadingInput[];
  errors: string[];
  channel?: ChannelEvidence;
}

/** The timestamp always names the interval START. Never treat kWh as Wh.
 * Blanks in an explicitly supplied column are missing evidence, including zero-like blanks. */
export function parseIntervalCsv(rawText: string, defaultDurationMinutes = 5): CsvParseResult {
  const failure = (message: string): CsvParseResult => ({ ok: false, intervals: [], errors: [message] });
  if (typeof rawText !== 'string' || rawText.length > 512 * 1024) {
    return failure('Provide a text export of up to 512 KB.');
  }
  if (
    !Number.isInteger(defaultDurationMinutes) ||
    defaultDurationMinutes < 1 ||
    defaultDurationMinutes > 1440
  ) {
    return failure('Set a default interval duration of 1 to 1440 whole minutes.');
  }
  const lines = rawText
    .replace(/^\uFEFF/, '')
    .split(/\r\n?|\n/)
    .map((s, i) => ({ text: s.trimStart().replace(/ +$/, ''), n: i + 1 }))
    .filter(({ text }) => text.trim() && !text.startsWith('#'));
  if (!lines.length) return failure('Attach a non-empty interval export.');
  if (/^100\s*,\s*NEM/i.test(lines[0].text)) return parseNem12(lines.map((l) => l.text));
  const delimiter = lines[0].text.includes('\t') ? '\t' : ',';
  const intervals: IntervalReadingInput[] = [];
  const errors: string[] = [];
  let width: number | undefined;
  for (const { text, n } of lines) {
    if (errors.length === 5) break;
    const cells = text.split(delimiter).map((c) =>
      c
        .trim()
        .replace(/^"([^"]*)"$/, '$1')
        .trim(),
    );
    if (!width && /^[a-z]/i.test(cells[0])) {
      if (
        !/^(interval_start|timestamp|start|time)$/i.test(cells[0]) ||
        !/^(wh|energy_wh|watt_hours)$/i.test(cells[1] || '') ||
        (cells.length !== 2 && !(cells.length === 3 && /^duration_minutes$/i.test(cells[2])))
      ) {
        return failure(
          'Line ' + n + ': expected interval_start,wh[,duration_minutes]. Convert units to Wh first.',
        );
      }
      width = cells.length;
      continue;
    }
    width ??= cells.length;
    if (width !== cells.length || width < 2 || width > 3) {
      errors.push('Line ' + n + ': inconsistent columns. Expected timestamp,wh[,duration_minutes].');
      continue;
    }
    const ts = parseStrictIsoWithOffset(cells[0]);
    if (!ts.ok) {
      errors.push('Line ' + n + ': check the interval start and UTC offset (Z or ±HH:MM).');
      continue;
    }
    const wh = Number(cells[1]);
    if (!/^\d+$/.test(cells[1]) || !Number.isSafeInteger(wh)) {
      errors.push('Line ' + n + ': provide whole, non-negative Wh. Blank energy is unknown.');
      continue;
    }
    const duration = width === 2 ? defaultDurationMinutes : Number(cells[2]);
    if (
      (width === 3 && !/^\d+$/.test(cells[2])) ||
      !Number.isInteger(duration) ||
      duration < 1 ||
      duration > 1440
    ) {
      errors.push('Line ' + n + ': duration must be 1 to 1440 whole minutes.');
      continue;
    }
    intervals.push({ intervalStartIso: ts.rawTrimmed, durationMinutes: duration, wh });
    if (intervals.length > MAX_READS)
      return failure('Provide at most ' + MAX_READS + ' interval rows around the cutover.');
  }
  if (!intervals.length && !errors.length) return failure('No interval rows found after the header.');
  return { ok: errors.length === 0, intervals: errors.length ? [] : intervals, errors };
}

export function formatIntervalsAsCsv(intervals: IntervalReadingInput[]): string {
  const header = 'interval_start,wh,duration_minutes';
  const body = intervals.map((r) => [r.intervalStartIso, r.wh, r.durationMinutes].join(','));
  return [header, ...body].join('\n');
}
