import { KIT_ORDER, KIT_STREAM, MISSING_STREAM } from './kitProfile';
import { INDUSTRIAL_ORDER, INDUSTRIAL_STREAM } from './industrialProfile';
import { extractWorkOrderContext } from './workOrderExtractor';
import { inputFromWorkOrder } from './workOrderInput';
import { IntervalReadingInput, MeterEvaluationInput, RegisterMappingSegment } from './meterReplayEngine';

export interface SampleScenarioPreset {
  presetId: string;
  label: string;
  description: string;
  input: MeterEvaluationInput;
}

function buildFiveMinuteSeries(
  startUtcIso: string,
  count: number,
  whPerInterval: number,
): IntervalReadingInput[] {
  const startMs = Date.parse(startUtcIso);
  const rows: IntervalReadingInput[] = [];
  for (let i = 0; i < count; i += 1) {
    const t = new Date(startMs + i * 5 * 60 * 1000).toISOString().replace('.000Z', 'Z');
    rows.push({
      intervalStartIso: t,
      durationMinutes: 5,
      wh: whPerInterval,
    });
  }
  return rows;
}

/**
 * Primary Codegeist demonstration scenario:
 * - Authorized work order cutover: 10:00:00Z
 * - Proposed register mapping effective time: 10:30:00Z
 * - 24 five-minute intervals (09:30Z..11:25Z), 500 Wh each = 12,000 Wh (12.000 kWh)
 * - Total kWh difference = 0.000 kWh, yet 6 intervals (10:00Z..10:25Z) = 3.000 kWh
 *   are assigned to the old register REG-A1 instead of new register REG-B2.
 * - Changing proposed cutover to 10:15:00Z narrows the error to 3 intervals (1.500 kWh).
 * - Changing proposed cutover to 10:00:00Z resolves all 6 intervals (0.000 kWh, PASSED).
 */
export const PRIMARY_SAMPLE_INPUT: MeterEvaluationInput = {
  reviewId: 'SAMPLE-NM-402',
  nmiOrMeterId: 'NMI-4102938471 / MTR-8842',
  oldRegisterId: 'REG-A1',
  newRegisterId: 'REG-B2',
  authorizedCutoverIso: '2026-12-10T10:00:00Z',
  proposedCutoverIso: '2026-12-10T10:30:00Z',
  intervals: buildFiveMinuteSeries('2026-12-10T09:30:00Z', 24, 500),
};

const OVERLAP_PROPOSED_SEGMENTS: RegisterMappingSegment[] = [
  {
    segmentId: 'seg-old-extended',
    registerId: 'REG-A1',
    startIso: null,
    endIso: '2026-12-10T10:15:00Z',
  },
  {
    segmentId: 'seg-new-early',
    registerId: 'REG-B2',
    startIso: '2026-12-10T10:00:00Z',
    endIso: null,
  },
];

function importCase(reviewId: string, descriptionText: string, csvText: string): MeterEvaluationInput {
  const raw = extractWorkOrderContext({
    summary: '',
    descriptionText,
    intervalsCsv: { attachmentId: 'demo', filename: 'intervals.csv', csvText },
  });
  const data = inputFromWorkOrder(raw, reviewId);
  if (!data.ok || raw.missingFields.length) throw new Error('Invalid built-in example ' + reviewId);
  return data.input;
}

export const SAMPLE_PRESETS: SampleScenarioPreset[] = [
  {
    presetId: 'cutover-offset-6',
    label: 'Late cutover',
    description:
      'Work order cutover at 10:00Z vs. proposed register effective time at 10:30Z. Total kWh reconciles to 0.000 kWh, while 3.000 kWh (6 intervals) are misassigned.',
    input: PRIMARY_SAMPLE_INPUT,
  },
  {
    presetId: 'field-ticket',
    label: 'Field work order',
    description: 'Replay the MTR-9120 judge kit with 18 uneven interval readings.',
    input: importCase('SAMPLE-MTR-9120', KIT_ORDER, KIT_STREAM),
  },
  {
    presetId: 'missing',
    label: 'Missing readings',
    description:
      'The same export without the four disputed rows. A zero visible discrepancy cannot release it.',
    input: importCase('SAMPLE-GAP-9120', KIT_ORDER, MISSING_STREAM),
  },
  {
    presetId: 'industrial',
    label: 'Industrial load',
    description:
      'A simulated NEM12 market day using UCI steel energy values. Two high-load intervals change registers.',
    input: importCase('SAMPLE-STEEL', INDUSTRIAL_ORDER, INDUSTRIAL_STREAM),
  },
  {
    presetId: 'aemo-offset-1000',
    label: 'Time zones',
    description:
      'Mixed +10:00 Australian Eastern Standard Time timestamps against a UTC work-order cutover (10:00+10:00 = 00:00Z vs. 00:20Z proposed).',
    input: {
      reviewId: 'SAMPLE-NEM-1000',
      nmiOrMeterId: 'NMI-6305190221 / MTR-9104',
      oldRegisterId: 'E1-OLD',
      newRegisterId: 'E1-NEW',
      authorizedCutoverIso: '2026-12-10T00:00:00Z',
      proposedCutoverIso: '2026-12-10T10:20:00+10:00',
      intervals: [
        { intervalStartIso: '2026-12-10T09:50:00+10:00', durationMinutes: 5, wh: 420 },
        { intervalStartIso: '2026-12-10T09:55:00+10:00', durationMinutes: 5, wh: 430 },
        { intervalStartIso: '2026-12-10T10:00:00+10:00', durationMinutes: 5, wh: 450 },
        { intervalStartIso: '2026-12-10T10:05:00+10:00', durationMinutes: 5, wh: 460 },
        { intervalStartIso: '2026-12-10T10:10:00+10:00', durationMinutes: 5, wh: 440 },
        { intervalStartIso: '2026-12-10T10:15:00+10:00', durationMinutes: 5, wh: 470 },
        { intervalStartIso: '2026-12-10T10:20:00+10:00', durationMinutes: 5, wh: 480 },
        { intervalStartIso: '2026-12-10T10:25:00+10:00', durationMinutes: 5, wh: 490 },
      ],
    },
  },
  {
    presetId: 'overlapping-window',
    label: 'Register overlap',
    description:
      'Old register remains active until 10:15Z while new register activates at 10:00Z, double-covering three 5-minute intervals.',
    input: {
      reviewId: 'SAMPLE-OVLP-03',
      nmiOrMeterId: 'NMI-2001884509 / MTR-3310',
      oldRegisterId: 'REG-A1',
      newRegisterId: 'REG-B2',
      authorizedCutoverIso: '2026-12-10T10:00:00Z',
      proposedCutoverIso: '2026-12-10T10:15:00Z',
      proposedSegments: OVERLAP_PROPOSED_SEGMENTS,
      intervals: buildFiveMinuteSeries('2026-12-10T09:50:00Z', 8, 500),
    },
  },
];
