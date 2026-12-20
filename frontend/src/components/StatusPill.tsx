import { CircleCheck, CircleSlash, History, FlaskConical } from 'lucide-react';
import type { ReleaseGate } from '../../../src/domain/releaseGate';
export function StatusPill({ gate, preview = false }: { gate: ReleaseGate; preview?: boolean }) {
  const Icon = preview
    ? FlaskConical
    : gate === 'BLOCKED'
      ? CircleSlash
      : gate === 'STALE'
        ? History
        : CircleCheck;
  return (
    <span className={'gate ' + gate.toLowerCase()}>
      <Icon size={15} aria-hidden="true" />
      {preview ? 'Preview · ' : ''}
      {gate === 'BLOCKED' ? 'Blocked' : gate === 'STALE' ? 'Stale' : 'Clear'}
    </span>
  );
}
