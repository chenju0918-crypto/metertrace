import type { CsvParseResult } from './csvParser';
import type { IntervalReadingInput } from './meterReplayEngine';
import { parseStrictIsoWithOffset } from './timestamp';

/** Deliberately narrow import profile. It is not an MDFF conformance validator.
 * One NEM12 actual-energy stream on one market day, no substitutions.
 * See AEMO MDFF v3.0 sections 4.2, 4.3 and 4.4. */
export interface ChannelEvidence {
  format: 'NEM12';
  nmi: string;
  suffix: string;
  register: string;
  meterSerial: string;
  unit: 'Wh' | 'kWh';
  date: string;
  minutes: number;
  quality: 'A';
}

const failure = (reason: string): CsvParseResult => ({
  ok: false,
  intervals: [],
  errors: ['NEM12: ' + reason],
});

function marketIso(day: string, minute: number) {
  const hourPart = String(Math.floor(minute / 60)).padStart(2, '0');
  const minutePart = String(minute % 60).padStart(2, '0');
  return day + 'T' + hourPart + ':' + minutePart + ':00+10:00';
}

// Parse base-10 digits directly so fractional Wh are never silently rounded.
function exactWh(value: string, unit: ChannelEvidence['unit']): number | null {
  if (!/^\d{1,15}(?:\.\d{1,9})?$/.test(value)) return null;
  const [whole, fract = ''] = value.split('.');
  const places = unit === 'kWh' ? 3 : 0;
  if (/[1-9]/.test(fract.slice(places))) return null;
  const wh = Number(whole + fract.padEnd(places, '0').slice(0, places));
  return Number.isSafeInteger(wh) ? wh : null;
}

function validStamp(stamp: string, withSeconds = true) {
  if (!new RegExp('^[0-9]{' + (withSeconds ? 14 : 12) + '}$').test(stamp)) return false;
  const iso =
    stamp.slice(0, 4) +
    '-' +
    stamp.slice(4, 6) +
    '-' +
    stamp.slice(6, 8) +
    'T' +
    stamp.slice(8, 10) +
    ':' +
    stamp.slice(10, 12) +
    ':' +
    (stamp.slice(12) || '00') +
    '+10:00';
  return parseStrictIsoWithOffset(iso).ok;
}

export function parseNem12(lines: string[]): CsvParseResult {
  const records = lines.map((line) => line.split(',').map((c) => c.trim()));
  if (records.some((r) => r[0] === '400' || r[0] === '500')) {
    return failure('Event or B2B records need specialist review. Supply a single actual-read channel.');
  }
  if (records.length !== 4 || records.map((r) => r[0]).join(',') !== '100,200,300,900') {
    return failure(
      'Use exactly one header, one NMI channel, one complete day of readings and a 900 trailer.',
    );
  }
  const [header, detail, day, trailer] = records;
  if (
    header.length !== 5 ||
    header[1] !== 'NEM12' ||
    !validStamp(header[2], false) ||
    !header[3] ||
    !header[4] ||
    trailer.slice(1).some(Boolean)
  ) {
    return failure('Check the file header and trailer.');
  }
  const [, nmi, channels, register, suffix, , meterSerial, unit, cadence] = detail;
  if (
    detail.length < 9 ||
    detail.length > 10 ||
    !/^[A-Z0-9]{10}$/.test(nmi) ||
    !/^[A-Z0-9]{2}$/.test(suffix) ||
    !channels.match(/../g)?.includes(suffix) ||
    !/^[A-Z0-9]{2,240}$/.test(channels) ||
    channels.length % 2 !== 0 ||
    register.length > 10 ||
    meterSerial.length > 12
  ) {
    return failure('Check the ten-character NMI and channel fields in the 200 record.');
  }
  if (unit !== 'Wh' && unit !== 'kWh') return failure('Only active energy in Wh or kWh is supported.');
  if (!['5', '15', '30'].includes(cadence)) return failure('Use 5, 15 or 30 minute intervals.');
  if (!/^\d{8}$/.test(day[1] || '')) return failure('Expected a YYYYMMDD interval date.');
  const date = day[1].replace(/(\d{4})(\d{2})(\d{2})/, '$1-$2-$3');
  if (!parseStrictIsoWithOffset(marketIso(date, 0)).ok) return failure('Invalid interval date.');
  const minutes = Number(cadence);
  const count = 1440 / minutes;
  const q = 2 + count;
  if (day.length < q + 1 || day.length > q + 5 || day[q] !== 'A') {
    return failure(
      'Require ' +
        count +
        ' readings and quality A. Hold estimated, substituted or mixed data for review.',
    );
  }
  if (day[q + 1] || day[q + 2]) return failure('Review the reason code before using this file.');
  for (const stamp of day.slice(q + 3)) {
    if (stamp && !validStamp(stamp)) return failure('Check the 300 record update timestamps.');
  }
  const intervals: IntervalReadingInput[] = [];
  for (let i = 0; i < count; i++) {
    const wh = exactWh(day[2 + i], unit);
    if (wh === null)
      return failure('Reading ' + (i + 1) + ' must convert exactly to non-negative integer Wh.');
    intervals.push({ intervalStartIso: marketIso(date, i * minutes), wh, durationMinutes: minutes });
  }
  return {
    ok: true,
    errors: [],
    intervals,
    channel: {
      format: 'NEM12',
      nmi,
      register,
      suffix,
      meterSerial,
      unit,
      date,
      minutes,
      quality: 'A',
    },
  };
}
