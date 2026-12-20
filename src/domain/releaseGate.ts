/**
 * Settlement release gate.
 *
 * Collapses a verification record into a single gate decision that is written to a
 * JQL-indexed Jira issue property, so operations teams can find every work order
 * that must not be released for settlement:  meterTraceGate = BLOCKED
 */

export type ReleaseGate = 'CLEAR' | 'BLOCKED' | 'STALE';

export interface ReleaseGateInputs {
  status: 'PASSED' | 'FAILED' | 'INSUFFICIENT_EVIDENCE' | string;
  sourceState: 'SAMPLE_SANDBOX' | 'FRESH' | 'STALE_SOURCE_UPDATED' | 'SOURCE_DELETED' | string;
}

export function computeReleaseGate(inputs: ReleaseGateInputs): ReleaseGate {
  if (inputs.sourceState === 'STALE_SOURCE_UPDATED' || inputs.sourceState === 'SOURCE_DELETED') {
    return 'STALE';
  }
  return inputs.status === 'PASSED' &&
    (inputs.sourceState === 'FRESH' || inputs.sourceState === 'SAMPLE_SANDBOX')
    ? 'CLEAR'
    : 'BLOCKED';
}

export function describeReleaseGate(gate: ReleaseGate, status?: string): string {
  switch (gate) {
    case 'CLEAR':
      return 'Clear for settlement release: every interval lands on the authorized register.';
    case 'STALE':
      return 'Hold: the Jira work order changed after the last verification. Re-verify before release.';
    default:
      return status === 'INSUFFICIENT_EVIDENCE'
        ? 'Blocked: verification evidence is incomplete or invalid. Fix the work order inputs before release.'
        : 'Blocked: settlement energy would post to the wrong register. Do not release.';
  }
}

export const RELEASE_GATE_PROPERTY_KEY = 'metertrace';

export const RELEASE_GATE_JQL: Record<ReleaseGate, string> = {
  BLOCKED: 'meterTraceGate = BLOCKED ORDER BY updated DESC',
  STALE: 'meterTraceGate = STALE ORDER BY updated DESC',
  CLEAR: 'meterTraceGate = CLEAR ORDER BY updated DESC',
};

export interface ReleaseGateProperty {
  gate: ReleaseGate;
  verdict: string;
  sourceState: string;
  /** JQL must distinguish a proven zero from absent or outdated evidence. */
  energyBasis: 'UNKNOWN' | 'PARTIAL' | 'OBSERVED_SPAN' | 'DECLARED_WINDOW' | 'STALE';
  misassignedWh?: number;
  misassignedIntervals?: number;
  revision: number;
  inputDigest: string;
  reviewedAt: string;
}
