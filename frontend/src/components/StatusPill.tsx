import React from 'react';
import { AlertTriangle, CheckCircle2, HelpCircle, ShieldAlert, ShieldCheck, XCircle } from 'lucide-react';
import {
  IntervalComparisonRow,
  ReviewStatus,
  RowChangeStatus,
} from '../../../src/domain/meterReplayEngine';

export const ReviewStatusPill: React.FC<{ status: ReviewStatus }> = ({ status }) => {
  if (status === 'PASSED') {
    return (
      <span className="pill pill-pass">
        <ShieldCheck size={14} strokeWidth={1.75} aria-hidden="true" />
        Passed
      </span>
    );
  }
  if (status === 'FAILED') {
    return (
      <span className="pill pill-fail">
        <ShieldAlert size={14} strokeWidth={1.75} aria-hidden="true" />
        Failed
      </span>
    );
  }
  return (
    <span className="pill pill-warn">
      <HelpCircle size={14} strokeWidth={1.75} aria-hidden="true" />
      Insufficient evidence
    </span>
  );
};

export const RowStatusPill: React.FC<{ status: IntervalComparisonRow['status'] }> = ({ status }) => {
  if (status === 'MATCHED') {
    return (
      <span className="pill pill-pass">
        <CheckCircle2 size={13} strokeWidth={1.75} aria-hidden="true" />
        Matched
      </span>
    );
  }
  if (status === 'MISASSIGNED') {
    return (
      <span className="pill pill-fail">
        <XCircle size={13} strokeWidth={1.75} aria-hidden="true" />
        Misassigned
      </span>
    );
  }
  if (status === 'OVERLAP' || status === 'GAP' || status === 'DUPLICATE') {
    return (
      <span className="pill pill-fail">
        <AlertTriangle size={13} strokeWidth={1.75} aria-hidden="true" />
        {status}
      </span>
    );
  }
  return <span className="pill pill-warn">Invalid</span>;
};

export const RowChangePill: React.FC<{ change: RowChangeStatus }> = ({ change }) => {
  if (change === 'NONE' || change === 'UNCHANGED') {
    return <span className="field-hint">—</span>;
  }
  if (change === 'RESOLVED_MISMATCH') {
    return <span className="pill pill-pass">Resolved in run</span>;
  }
  if (change === 'NEW_MISMATCH') {
    return <span className="pill pill-fail">New mismatch</span>;
  }
  return <span className="pill pill-warn">Changed</span>;
};
