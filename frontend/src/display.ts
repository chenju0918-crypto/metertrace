import {
  energyBasis,
  energyNote,
  formatKwhFromWh,
  formatWh,
  type MeterEvaluationInput,
  type MeterEvaluationResult,
} from '../../src/domain/meterReplayEngine';
import type { StoredReviewRecord } from './types';
import { computeReleaseGate } from '../../src/domain/releaseGate';

export const kwh = formatKwhFromWh;
export const wh = formatWh;
export const numberOf = (n: number, unit: string) => n + ' ' + unit + (n === 1 ? '' : 's');
export const signed = (n: number) => (n > 0 ? '+' : '') + kwh(n);
export const gateOf = (r: StoredReviewRecord) =>
  computeReleaseGate({ status: r.latestEvaluation.status, sourceState: r.sourceState });
export const verdict = (status: string) =>
  status === 'PASSED' ? 'Passed' : status === 'FAILED' ? 'Failed' : 'Insufficient evidence';
export const offsetOf = (input: MeterEvaluationInput) => {
  const stamp =
    input.expectedWindow?.startIso ||
    input.intervals[0]?.intervalStartIso ||
    input.authorizedCutoverIso ||
    '';
  return /(Z|[+-]\d\d:\d\d)$/.exec(stamp)?.[1] || 'Z';
};
export const zoneLabel = (zone: string) => (zone === 'Z' || zone === '+00:00' ? 'UTC' : 'UTC' + zone);
export function zoned(ms: number, zone: string) {
  if (!Number.isFinite(ms)) return '';
  const delta =
    zone === 'Z'
      ? 0
      : (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(4))) * (zone.startsWith('-') ? -1 : 1);
  const local = new Date(ms + delta * 60000);
  if (!Number.isFinite(local.valueOf())) return '';
  return (
    local
      .toISOString()
      .slice(0, 23)
      .replace(/\.000$/, '') + zone
  );
}
export function time(value: string | number | null | undefined, zone = 'Z') {
  const iso = zoned(typeof value === 'number' ? value : Date.parse(value || ''), zone);
  if (!iso) return '—';
  return iso.slice(11, iso[19] === '.' ? 23 : iso.slice(17, 19) === '00' ? 16 : 19);
}
export function date(value: string | null | undefined, zone = 'Z') {
  const iso = zoned(Date.parse(value || ''), zone);
  if (!iso) return '';
  return new Date(iso.slice(0, 10) + 'T00:00:00Z').toLocaleDateString('en-GB', {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}
export const readable = (label: string) =>
  label
    .toLowerCase()
    .replaceAll('_', ' ')
    .replace(/^\w/, (m) => m.toUpperCase());
export function title(ev: MeterEvaluationResult) {
  if (ev.status === 'PASSED') return 'Every reading matches';
  if (ev.status === 'INSUFFICIENT_EVIDENCE') {
    if (ev.coverage?.missing) return numberOf(ev.coverage.missing, 'reading') + ' missing';
    if (ev.findings.some((x) => x.code === 'SPLIT_INTERVAL')) return 'Cutover inside a reading';
    return 'More evidence needed';
  }
  if (ev.misassignedIntervalCount) return kwh(ev.misassignedWh) + ' on the wrong register';
  if (ev.overlapCount) return numberOf(ev.overlapCount, 'overlapping interval');
  if (ev.gapCount) return numberOf(ev.gapCount, 'unmapped interval');
  return numberOf(ev.duplicateCount, 'duplicate reading');
}
export function diagnosis(ev: MeterEvaluationResult) {
  if (ev.status === 'PASSED')
    return (
      'Both schedules allocate ' +
      kwh(ev.totalAuthorizedWh) +
      ' across ' +
      numberOf(ev.totalIntervalCount, 'reading') +
      ' in the checked span.'
    );
  if (ev.status === 'INSUFFICIENT_EVIDENCE') {
    if (ev.coverage?.missing)
      return 'The missing energy is unknown. Request a complete export before release.';
    return ev.findings[0]?.message || energyNote(ev);
  }
  if (ev.misassignedIntervalCount) {
    const first = ev.rows.find((r) => r.status === 'MISASSIGNED')!;
    const same = ev.rows
      .filter((r) => r.status === 'MISASSIGNED')
      .every(
        (r) =>
          r.authorizedRegisterId === first.authorizedRegisterId &&
          r.proposedRegisterId === first.proposedRegisterId,
      );
    return (
      numberOf(ev.misassignedIntervalCount, 'reading') +
      (same
        ? ' would post to ' + first.proposedRegisterId + ' instead of ' + first.authorizedRegisterId + '.'
        : ' would post to a different register.') +
      (energyBasis(ev) === 'PARTIAL' ? ' Other readings are unresolved.' : '')
    );
  }
  if (ev.overlapCount)
    return 'Two active mappings cover the same reading. End the outgoing schedule when the incoming one starts.';
  return ev.findings[0]?.message || ev.summaryHeadline;
}
export function receipt(record: StoredReviewRecord) {
  const e = record.latestEvaluation;
  const i = record.input;
  return [
    'MeterTrace • ' +
      (record.jiraIssueKey || 'Sample ' + record.reviewId) +
      ' • revision ' +
      (record.revisions[0]?.revisionNumber || 1),
    (record.kind === 'SAMPLE_SANDBOX' ? 'SAMPLE ONLY • no Jira change' : record.jiraIssueKey) +
      ' • ' +
      record.sourceState +
      ' • ' +
      gateOf(record) +
      ' • ' +
      e.status,
    record.updatedAtIso + ' • ' + e.policyVersion,
    i.nmiOrMeterId + ' • ' + i.oldRegisterId + ' → ' + i.newRegisterId,
    'Authorized ' +
      (i.authorizedCutoverIso || 'missing') +
      ' | Proposed ' +
      (i.proposedCutoverIso || 'missing'),
    'Source ' + (record.sourceFile || (i.channel ? 'NEM12 ' + i.channel.suffix : 'interval readings')),
    title(e),
    diagnosis(e),
    energyNote(e),
    e.coverage?.expected
      ? 'Readings ' +
        e.coverage.present +
        '/' +
        e.coverage.expected +
        ' at ' +
        e.coverage.minutes +
        ' min'
      : '',
    ...(e.coverage?.gaps.map(
      (g) => 'Missing ' + new Date(g.start).toISOString() + ' to ' + new Date(g.end).toISOString(),
    ) || []),
    ...(energyBasis(e) === 'UNKNOWN'
      ? []
      : [
          'Total difference ' + kwh(e.totalEnergyDeltaWh),
          ...e.registerSummaries.map(
            (r) =>
              r.registerId +
              ' • ' +
              kwh(r.authorizedWh) +
              ' authorized • ' +
              kwh(r.proposedWh) +
              ' proposed • ' +
              signed(r.deltaWh),
          ),
        ]),
    'Input SHA-256 ' + e.inputDigest,
    record.sourceMaterialFingerprint ? 'Jira material SHA-256 ' + record.sourceMaterialFingerprint : '',
    'Start | Wh | Authorized | Proposed | Result',
    ...e.rows.map((r) =>
      [
        r.intervalStartIso,
        r.wh,
        r.authorizedRegisterId || '—',
        r.proposedRegisterId || '—',
        r.status,
      ].join(' | '),
    ),
    i.channel && record.reviewId === 'SAMPLE-STEEL'
      ? 'Energy adapted from UCI Steel Industry Energy Consumption (2021), doi:10.24432/C52G8C, CC BY 4.0. Simulated times and changes.'
      : '',
  ]
    .filter(Boolean)
    .join('\n');
}
