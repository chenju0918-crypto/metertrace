import {
  energyBasis,
  formatKwhFromWh,
  type MeterEvaluationInput,
  type MeterEvaluationResult,
} from './meterReplayEngine';
import { parseStrictIsoWithOffset } from './timestamp';

/** Make the operational consequence explicit without inventing a tariff or a monetary loss. */
export function decisionBrief(input: MeterEvaluationInput, ev: MeterEvaluationResult) {
  const authorized = parseStrictIsoWithOffset(input.authorizedCutoverIso);
  const proposed = parseStrictIsoWithOffset(input.proposedCutoverIso);
  const comparable =
    authorized.ok && proposed.ok && !input.authorizedSegments?.length && !input.proposedSegments?.length;
  const minutes = comparable ? (proposed.utcMs - authorized.utcMs) / 60000 : null;
  const boundary =
    minutes === null || !authorized.ok || !proposed.ok
      ? null
      : {
          authorizedUtc: authorized.utcIso,
          proposedUtc: proposed.utcIso,
          minutes: Number.isInteger(minutes) ? minutes : null,
          direction: minutes === 0 ? 'aligned' : minutes < 0 ? 'early' : 'late',
        };
  const basis = energyBasis(ev);
  const known = basis !== 'UNKNOWN';
  const first = ev.rows.find((row) => row.status === 'MISASSIGNED');
  const transfers = ev.registerSummaries
    .filter((r) => r.deltaWh !== 0)
    .map((r) => ({
      registerId: r.registerId,
      deltaWh: r.deltaWh,
      change: (r.deltaWh > 0 ? '+' : '') + formatKwhFromWh(r.deltaWh),
    }));
  const gaps = (ev.coverage?.gaps || []).map((g) => ({
    fromUtc: new Date(g.start).toISOString(),
    toUtc: new Date(g.end).toISOString(),
    count: g.count,
  }));
  return {
    basis,
    boundary,
    firstDisputeUtc: first?.intervalStartUtcIso || null,
    equalEnergyWrongRegisters: known && ev.totalEnergyDeltaWh === 0 && ev.misassignedIntervalCount > 0,
    registerChanges: known ? transfers : null,
    missingWindows: gaps,
    nextAction: gaps.length
      ? 'Request the original readings for the missing slots, then re-verify.'
      : ev.status === 'INSUFFICIENT_EVIDENCE'
        ? 'Correct the source evidence, then re-verify.'
        : ev.status === 'PASSED'
          ? 'Check the reviewed span and follow the configured release workflow.'
          : comparable && ev.misassignedIntervalCount
            ? 'Confirm the field cutover with metering operations. Correct the proposed mapping in Jira and re-verify.'
            : 'Resolve the register schedule or reading conflicts before release.',
  };
}
