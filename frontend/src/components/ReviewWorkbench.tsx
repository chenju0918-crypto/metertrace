import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Copy,
  FileSpreadsheet,
  GitCompare,
  History,
  Link2,
  MessageSquarePlus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
} from 'lucide-react';
import { formatIntervalsAsCsv } from '../../../src/domain/csvParser';
import {
  formatKwhFromWh,
  formatWh,
  IntervalComparisonRow,
  MeterEvaluationInput,
} from '../../../src/domain/meterReplayEngine';
import { parseCsvPreview, openJiraSearch } from '../api/forgeClient';
import {
  computeReleaseGate,
  describeReleaseGate,
  RELEASE_GATE_JQL,
} from '../../../src/domain/releaseGate';
import { DependencyContextReport, StoredReviewRecord } from '../types';
import { ReviewStatusPill, RowChangePill, RowStatusPill } from './StatusPill';

type TabKey = 'intervals' | 'registers' | 'history' | 'csv';
type IntervalFilter = 'ALL' | 'EXCEPTIONS' | 'CHANGED';

interface ReviewWorkbenchProps {
  record: StoredReviewRecord;
  dependencyContext: DependencyContextReport | null;
  busy: boolean;
  actionNotice: { tone: 'pass' | 'fail' | 'warn'; text: string } | null;
  onRecheck: (nextInput: MeterEvaluationInput) => Promise<void>;
  onResetSample?: () => Promise<void>;
  onRecheckAgainstJira?: () => Promise<void>;
  onPostJiraComment?: () => Promise<void>;
  compact?: boolean;
}

export const ReviewWorkbench: React.FC<ReviewWorkbenchProps> = ({
  record,
  dependencyContext,
  busy,
  actionNotice,
  onRecheck,
  onResetSample,
  onRecheckAgainstJira,
  onPostJiraComment,
  compact = false,
}) => {
  const [nmiOrMeterId, setNmiOrMeterId] = useState(record.input.nmiOrMeterId);
  const [oldRegisterId, setOldRegisterId] = useState(record.input.oldRegisterId);
  const [newRegisterId, setNewRegisterId] = useState(record.input.newRegisterId);
  const [authorizedCutoverIso, setAuthorizedCutoverIso] = useState(
    record.input.authorizedCutoverIso || '',
  );
  const [proposedCutoverIso, setProposedCutoverIso] = useState(
    record.input.proposedCutoverIso || '',
  );

  const [csvDraft, setCsvDraft] = useState(() => formatIntervalsAsCsv(record.input.intervals));
  const [csvErrors, setCsvErrors] = useState<string[]>([]);
  const [activeTab, setActiveTab] = useState<TabKey>('intervals');
  const [intervalFilter, setIntervalFilter] = useState<IntervalFilter>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedRowMs, setSelectedRowMs] = useState<number | null>(null);
  const [copiedSummary, setCopiedSummary] = useState(false);

  useEffect(() => {
    setNmiOrMeterId(record.input.nmiOrMeterId);
    setOldRegisterId(record.input.oldRegisterId);
    setNewRegisterId(record.input.newRegisterId);
    setAuthorizedCutoverIso(record.input.authorizedCutoverIso || '');
    setProposedCutoverIso(record.input.proposedCutoverIso || '');
    setCsvDraft(formatIntervalsAsCsv(record.input.intervals));
    setCsvErrors([]);
  }, [record]);

  const ev = record.latestEvaluation;
  const latestRev = record.revisions[0];
  const releaseGate = computeReleaseGate({ status: ev.status, sourceState: record.sourceState });

  const exceptionCount = useMemo(
    () => ev.rows.filter((r) => r.status !== 'MATCHED').length,
    [ev.rows],
  );

  const changedCount = useMemo(
    () =>
      ev.rows.filter(
        (r) => r.changeSincePreviousRun !== 'NONE' && r.changeSincePreviousRun !== 'UNCHANGED',
      ).length,
    [ev.rows],
  );

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return ev.rows.filter((row) => {
      if (intervalFilter === 'EXCEPTIONS' && row.status === 'MATCHED') return false;
      if (
        intervalFilter === 'CHANGED' &&
        (row.changeSincePreviousRun === 'NONE' || row.changeSincePreviousRun === 'UNCHANGED')
      ) {
        return false;
      }
      if (!q) return true;
      return (
        row.intervalStartIso.toLowerCase().includes(q) ||
        row.intervalStartUtcIso.toLowerCase().includes(q) ||
        (row.authorizedRegisterId || '').toLowerCase().includes(q) ||
        (row.proposedRegisterId || '').toLowerCase().includes(q) ||
        row.status.toLowerCase().includes(q)
      );
    });
  }, [ev.rows, intervalFilter, searchQuery]);

  const selectedRow: IntervalComparisonRow | null = useMemo(() => {
    if (selectedRowMs !== null) {
      const exact = ev.rows.find((r) => r.intervalStartUtcMs === selectedRowMs);
      if (exact) return exact;
    }
    return ev.rows.find((r) => r.status !== 'MATCHED') || ev.rows[0] || null;
  }, [ev.rows, selectedRowMs]);

  const hasExplicitSegments = Boolean(
    (record.input.authorizedSegments && record.input.authorizedSegments.length > 0) ||
      (record.input.proposedSegments && record.input.proposedSegments.length > 0),
  );

  const handleCopyAuditSummary = async () => {
    const revNo = latestRev?.revisionNumber || record.revisions.length || 1;
    const summaryLines = [
      `MeterTrace Verification Summary (Rev #${revNo})`,
      `Review: ${record.jiraIssueKey || record.reviewId} | State: ${record.sourceState}`,
      `Verdict: ${ev.status} | Policy: ${ev.policyVersion}`,
      `Meter: ${record.input.nmiOrMeterId} (${record.input.oldRegisterId} -> ${record.input.newRegisterId})`,
      `Authorized Cutover: ${record.input.authorizedCutoverIso || 'N/A'}`,
      `Proposed Effective Time: ${record.input.proposedCutoverIso || 'N/A'}`,
      `Total Ledger Delta: ${formatKwhFromWh(ev.totalEnergyDeltaWh)} (${formatWh(ev.totalAuthorizedWh)} across ${ev.totalIntervalCount} intervals)`,
      `Energy on Wrong Register: ${formatKwhFromWh(ev.misassignedWh)} (${ev.misassignedIntervalCount} misassigned, ${ev.overlapCount} overlap, ${ev.gapCount} gap)`,
      `Input Digest (SHA-256): ${ev.inputDigest}`,
    ];
    try {
      await navigator.clipboard.writeText(summaryLines.join('\n'));
      setCopiedSummary(true);
      setTimeout(() => setCopiedSummary(false), 2000);
    } catch {
      // Clipboard API may be restricted inside sandboxed frames
    }
  };

  const handleSubmitForm = async (e: React.FormEvent) => {
    e.preventDefault();
    const keepExplicitProposed =
      hasExplicitSegments && proposedCutoverIso.trim() === (record.input.proposedCutoverIso || '').trim()
        ? record.input.proposedSegments
        : undefined;
    const keepExplicitAuthorized =
      hasExplicitSegments &&
      authorizedCutoverIso.trim() === (record.input.authorizedCutoverIso || '').trim()
        ? record.input.authorizedSegments
        : undefined;

    await onRecheck({
      reviewId: record.reviewId,
      nmiOrMeterId: nmiOrMeterId.trim(),
      oldRegisterId: oldRegisterId.trim(),
      newRegisterId: newRegisterId.trim(),
      authorizedCutoverIso: authorizedCutoverIso.trim() || null,
      proposedCutoverIso: proposedCutoverIso.trim() || null,
      authorizedSegments: keepExplicitAuthorized,
      proposedSegments: keepExplicitProposed,
      intervals: record.input.intervals,
    });
  };

  const handleApplyCsv = async () => {
    const parsed = await parseCsvPreview(csvDraft);
    if (!parsed.ok) {
      setCsvErrors(parsed.errors);
      return;
    }
    setCsvErrors([]);
    await onRecheck({
      reviewId: record.reviewId,
      nmiOrMeterId: nmiOrMeterId.trim(),
      oldRegisterId: oldRegisterId.trim(),
      newRegisterId: newRegisterId.trim(),
      authorizedCutoverIso: authorizedCutoverIso.trim() || null,
      proposedCutoverIso: proposedCutoverIso.trim() || null,
      intervals: parsed.intervals,
    });
    setActiveTab('intervals');
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      {(record.sourceState === 'STALE_SOURCE_UPDATED' || record.sourceState === 'SOURCE_DELETED') && (
        <div className="banner banner-warn" role="alert">
          <div className="banner-body">
            <AlertTriangle size={18} strokeWidth={1.75} aria-hidden="true" style={{ marginTop: 2 }} />
            <div>
              <p className="banner-title">
                {record.sourceState === 'SOURCE_DELETED'
                  ? 'Linked Jira work order was deleted'
                  : 'Stale verification: linked Jira issue changed since last run'}
              </p>
              <p className="banner-desc">
                {record.staleReason ||
                  'The source Jira issue has been updated after the last passing verification. Re-check against Jira before approving settlement.'}
              </p>
            </div>
          </div>
          {onRecheckAgainstJira && record.sourceState !== 'SOURCE_DELETED' && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={onRecheckAgainstJira}
              disabled={busy}
            >
              <RefreshCw size={14} strokeWidth={1.75} aria-hidden="true" />
              Re-verify against Jira
            </button>
          )}
        </div>
      )}

      {actionNotice && (
        <div
          className={`banner ${
            actionNotice.tone === 'pass'
              ? 'banner-pass'
              : actionNotice.tone === 'fail'
                ? 'banner-fail'
                : 'banner-warn'
          }`}
          role="status"
        >
          <div className="banner-body">
            {actionNotice.tone === 'pass' ? (
              <CheckCircle2 size={16} strokeWidth={1.75} aria-hidden="true" style={{ marginTop: 2 }} />
            ) : actionNotice.tone === 'fail' ? (
              <ShieldAlert size={16} strokeWidth={1.75} aria-hidden="true" style={{ marginTop: 2 }} />
            ) : (
              <AlertTriangle size={16} strokeWidth={1.75} aria-hidden="true" style={{ marginTop: 2 }} />
            )}
            <p className="banner-desc">{actionNotice.text}</p>
          </div>
        </div>
      )}

      <section className="verdict-strip" aria-label="Verification Verdict Summary">
        <div className="verdict-header">
          <div className="verdict-headline-group">
            <ReviewStatusPill status={ev.status} />
            <h2 className="verdict-headline">{ev.summaryHeadline}</h2>
          </div>
          <div className="top-badges">
            {record.kind === 'SAMPLE_SANDBOX' ? (
              <span className="pill pill-sample">Sample review (Installation sandbox)</span>
            ) : (
              <span className="pill pill-jira">
                <Link2 size={13} strokeWidth={1.75} aria-hidden="true" />
                Linked to {record.jiraIssueKey}
                {record.jiraIssueStatus ? ` · ${record.jiraIssueStatus}` : ''}
              </span>
            )}
          </div>
        </div>

        <div className="metrics-grid">
          <div className="metric-cell">
            <span className="metric-label">Total ledger delta</span>
            <span className="metric-value mono-data">{formatKwhFromWh(ev.totalEnergyDeltaWh)}</span>
            <span className="metric-note mono-data">
              {formatWh(ev.totalAuthorizedWh)} across {ev.totalIntervalCount} intervals
            </span>
          </div>

          <div className="metric-cell">
            <span className="metric-label">Energy on wrong register</span>
            <span
              className={`metric-value mono-data ${
                ev.misassignedWh > 0 ? 'metric-value-fail' : ev.status === 'PASSED' ? 'metric-value-pass' : ''
              }`}
            >
              {formatKwhFromWh(ev.misassignedWh)}
            </span>
            <span className="metric-note tabular">
              {ev.misassignedIntervalCount} misassigned · {ev.overlapCount} overlap · {ev.gapCount} gap
            </span>
          </div>

          <div className="metric-cell">
            <span className="metric-label">Changed since previous run</span>
            <span className="metric-value mono-data">{ev.changedIntervalCount}</span>
            <span className="metric-note">
              {record.revisions.length > 1
                ? `Compared vs. Rev #${(latestRev?.revisionNumber || 2) - 1}`
                : 'Initial baseline revision'}
            </span>
          </div>

          <div className="metric-cell">
            <span className="metric-label">Audit revision & digest</span>
            <span className="metric-value mono-data">
              Rev #{latestRev?.revisionNumber || 1}
            </span>
            <span className="metric-note mono-data" title={ev.inputDigest}>
              sha256:{ev.inputDigest.slice(0, 12)}
            </span>
          </div>
        </div>
      </section>

      {record.kind === 'JIRA_ISSUE' && (
        <section
          className={`gate-bar gate-bar-${releaseGate.toLowerCase()}`}
          aria-label="Settlement Release Gate"
        >
          <div className="gate-bar-main">
            <span className="gate-bar-label">Settlement release gate</span>
            <span className="gate-bar-value">{releaseGate}</span>
            <span className="gate-bar-desc">{describeReleaseGate(releaseGate, ev.status)}</span>
          </div>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => void openJiraSearch(RELEASE_GATE_JQL[releaseGate])}
            title={RELEASE_GATE_JQL[releaseGate]}
          >
            <Search size={13} strokeWidth={1.75} aria-hidden="true" />
            All {releaseGate.toLowerCase()} work orders (JQL)
          </button>
        </section>
      )}

      <section className="panel" aria-label="Cutover Parameters">
        <div className="panel-header">
          <div>
            <h3 className="panel-title">Work-order cutover vs. proposed register effective time</h3>
            <span className="field-hint">
              Half-open windows [start, end): readings at or after the cutover instant belong to the new register.
            </span>
          </div>
          {record.jiraIssueSummary && (
            <span className="field-hint">{record.jiraIssueSummary}</span>
          )}
        </div>

        <form onSubmit={handleSubmitForm}>
          {hasExplicitSegments && record.input.proposedSegments && (
            <div className="banner banner-warn" style={{ marginBottom: 12 }}>
              <div className="banner-body">
                <AlertTriangle size={16} strokeWidth={1.75} aria-hidden="true" style={{ marginTop: 2 }} />
                <div>
                  <p className="banner-title">Explicit multi-segment register schedule active</p>
                  <p className="banner-desc mono-data">
                    {record.input.proposedSegments
                      .map(
                        (s) =>
                          `${s.registerId}: [${s.startIso || '-infinity'}, ${s.endIso || '+infinity'})`,
                      )
                      .join('  |  ')}
                  </p>
                </div>
              </div>
            </div>
          )}
          <div className={`form-grid ${compact ? 'form-grid-compact' : ''}`}>
            <div className="field">
              <label className="field-label" htmlFor="mt-nmi">
                Meter / NMI identifier
              </label>
              <input
                id="mt-nmi"
                className="input mono-data"
                value={nmiOrMeterId}
                onChange={(e) => setNmiOrMeterId(e.target.value)}
                required
              />
            </div>

            <div className="field">
              <label className="field-label" htmlFor="mt-old-reg">
                Authorized outgoing register
              </label>
              <input
                id="mt-old-reg"
                className="input mono-data"
                value={oldRegisterId}
                onChange={(e) => setOldRegisterId(e.target.value)}
                required
              />
            </div>

            <div className="field">
              <label className="field-label" htmlFor="mt-new-reg">
                Authorized incoming register
              </label>
              <input
                id="mt-new-reg"
                className="input mono-data"
                value={newRegisterId}
                onChange={(e) => setNewRegisterId(e.target.value)}
                required
              />
            </div>

            <div className="field">
              <label className="field-label" htmlFor="mt-auth-cutover">
                Work-order cutover (ISO-8601 + offset)
              </label>
              <input
                id="mt-auth-cutover"
                className="input mono-data"
                value={authorizedCutoverIso}
                onChange={(e) => setAuthorizedCutoverIso(e.target.value)}
                placeholder="2026-12-10T10:00:00Z"
              />
            </div>

            <div className="field">
              <label className="field-label" htmlFor="mt-prop-cutover">
                Proposed mapping effective time
              </label>
              <input
                id="mt-prop-cutover"
                className="input mono-data"
                value={proposedCutoverIso}
                onChange={(e) => setProposedCutoverIso(e.target.value)}
                placeholder="2026-12-10T10:15:00Z"
              />
              {record.kind === 'SAMPLE_SANDBOX' && (
                <span className="field-hint">
                  Inspect step changes with 2026-12-10T10:15:00Z or 2026-12-10T10:00:00Z.
                </span>
              )}
            </div>

            <div className="field" style={{ justifyContent: 'flex-end' }}>
              <span className="field-label">Policy engine</span>
              <span className="input mono-data" style={{ background: 'var(--bg-subtle)' }}>
                {ev.policyVersion}
              </span>
            </div>
          </div>

          <div className="actions-row">
            <div className="actions-group">
              <button type="submit" className="btn btn-primary" disabled={busy}>
                <RefreshCw size={14} strokeWidth={1.75} aria-hidden="true" />
                {busy ? 'Replaying…' : 'Recheck'}
              </button>

              <button
                type="button"
                className="btn"
                onClick={() => void handleCopyAuditSummary()}
              >
                <Copy size={14} strokeWidth={1.75} aria-hidden="true" />
                {copiedSummary ? 'Copied summary' : 'Copy audit summary'}
              </button>

              {onResetSample && record.kind === 'SAMPLE_SANDBOX' && (
                <button
                  type="button"
                  className="btn"
                  onClick={onResetSample}
                  disabled={busy}
                >
                  <RotateCcw size={14} strokeWidth={1.75} aria-hidden="true" />
                  Reset sample
                </button>
              )}

              {onPostJiraComment && record.kind === 'JIRA_ISSUE' && (
                <button
                  type="button"
                  className="btn btn-navy"
                  onClick={onPostJiraComment}
                  disabled={
                    busy ||
                    record.sourceState === 'STALE_SOURCE_UPDATED' ||
                    record.sourceState === 'SOURCE_DELETED'
                  }
                  title={
                    record.sourceState === 'STALE_SOURCE_UPDATED' || record.sourceState === 'SOURCE_DELETED'
                      ? 'Re-verify against Jira before posting a verification note.'
                      : undefined
                  }
                >
                  <MessageSquarePlus size={14} strokeWidth={1.75} aria-hidden="true" />
                  Post verification note to Jira issue
                </button>
              )}
            </div>

            {record.lastCommentAtIso && (
              <span className="field-hint mono-data">
                Last Jira note: {record.lastCommentAtIso}
              </span>
            )}
          </div>
        </form>
      </section>

      {dependencyContext && (
        <section className="panel" aria-label="Linked Jira Context">
          <div className="panel-header" style={{ marginBottom: dependencyContext.dependencies.length ? 10 : 0 }}>
            <div>
              <h3 className="panel-title">Linked Jira work-order context</h3>
              <span className="field-hint">{dependencyContext.note}</span>
            </div>
            <span
              className={`pill ${
                dependencyContext.availability === 'VERIFIED' ? 'pill-pass' : 'pill-warn'
              }`}
            >
              {dependencyContext.availability === 'VERIFIED'
                ? 'Links visible'
                : dependencyContext.availability === 'PARTIAL_PERMISSION_FILTERED'
                  ? 'Permission-filtered / Partial'
                  : 'Unavailable'}
            </span>
          </div>
          {dependencyContext.dependencies.length > 0 && (
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Issue</th>
                    <th>Relationship</th>
                    <th>Status</th>
                    <th>Summary</th>
                  </tr>
                </thead>
                <tbody>
                  {dependencyContext.dependencies.map((dep) => (
                    <tr key={`${dep.issueKey}-${dep.relationship}`}>
                      <td className="mono-data">{dep.issueKey}</td>
                      <td>{dep.relationship}</td>
                      <td>{dep.statusName}</td>
                      <td>{dep.summary}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      <section className="panel" aria-label="Interval Evidence Details">
        <div className="tabs-bar">
          <div className="tabs-list" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'intervals'}
              className={`tab-btn ${activeTab === 'intervals' ? 'active' : ''}`}
              onClick={() => setActiveTab('intervals')}
            >
              <Clock size={14} strokeWidth={1.75} aria-hidden="true" />
              Interval comparison ({ev.rows.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'registers'}
              className={`tab-btn ${activeTab === 'registers' ? 'active' : ''}`}
              onClick={() => setActiveTab('registers')}
            >
              <GitCompare size={14} strokeWidth={1.75} aria-hidden="true" />
              Register totals & findings ({ev.findings.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'history'}
              className={`tab-btn ${activeTab === 'history' ? 'active' : ''}`}
              onClick={() => setActiveTab('history')}
            >
              <History size={14} strokeWidth={1.75} aria-hidden="true" />
              Revision history ({record.revisions.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'csv'}
              className={`tab-btn ${activeTab === 'csv' ? 'active' : ''}`}
              onClick={() => setActiveTab('csv')}
            >
              <FileSpreadsheet size={14} strokeWidth={1.75} aria-hidden="true" />
              Intervals CSV
            </button>
          </div>
        </div>

        {activeTab === 'intervals' && (
          <div>
            <div className="table-toolbar">
              <div className="filter-group">
                <button
                  type="button"
                  className={`filter-pill ${intervalFilter === 'ALL' ? 'active' : ''}`}
                  onClick={() => setIntervalFilter('ALL')}
                >
                  All ({ev.rows.length})
                </button>
                <button
                  type="button"
                  className={`filter-pill ${intervalFilter === 'EXCEPTIONS' ? 'active' : ''}`}
                  onClick={() => setIntervalFilter('EXCEPTIONS')}
                >
                  Exceptions only ({exceptionCount})
                </button>
                <button
                  type="button"
                  className={`filter-pill ${intervalFilter === 'CHANGED' ? 'active' : ''}`}
                  onClick={() => setIntervalFilter('CHANGED')}
                >
                  Changed this run ({changedCount})
                </button>
              </div>

              <div style={{ position: 'relative', minWidth: 220 }}>
                <Search
                  size={14}
                  strokeWidth={1.75}
                  aria-hidden="true"
                  style={{ position: 'absolute', left: 10, top: 10, color: '#475569' }}
                />
                <input
                  type="search"
                  className="input"
                  style={{ paddingLeft: 30 }}
                  placeholder="Filter timestamp or register…"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  aria-label="Filter intervals"
                />
              </div>
            </div>

            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Interval start (UTC)</th>
                    <th>Energy</th>
                    <th>Authorized</th>
                    <th>Proposed</th>
                    <th>Status</th>
                    <th>Since prev run</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredRows.length === 0 ? (
                    <tr>
                      <td colSpan={6} style={{ textAlign: 'center', padding: 20, color: 'var(--text-secondary)' }}>
                        No intervals match the active filter.
                      </td>
                    </tr>
                  ) : (
                    filteredRows.map((row) => {
                      const isSelected = selectedRow?.intervalStartUtcMs === row.intervalStartUtcMs;
                      const isBad = row.status !== 'MATCHED';
                      return (
                        <tr
                          key={`${row.intervalStartUtcMs}-${row.intervalStartIso}`}
                          className={`${isBad ? 'row-misassigned' : ''} ${isSelected ? 'row-selected' : ''}`}
                          onClick={() => setSelectedRowMs(row.intervalStartUtcMs)}
                        >
                          <td className="mono-data">
                            <div>{row.intervalStartUtcIso.replace('.000Z', 'Z')}</div>
                            {row.intervalStartIso !== row.intervalStartUtcIso.replace('.000Z', 'Z') && (
                              <div className="field-hint mono-data">{row.intervalStartIso}</div>
                            )}
                          </td>
                          <td className="mono-data">
                            {formatWh(row.wh)} ({formatKwhFromWh(row.wh)})
                          </td>
                          <td className="mono-data">{row.authorizedRegisterId || '—'}</td>
                          <td className="mono-data">{row.proposedRegisterId || '—'}</td>
                          <td>
                            <RowStatusPill status={row.status} />
                          </td>
                          <td>
                            <RowChangePill change={row.changeSincePreviousRun} />
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {selectedRow && (
              <div className="inspector-box" aria-label="Selected Interval Boundary Proof">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                  <strong style={{ fontSize: 13 }}>
                    Interval boundary inspection · <span className="mono-data">{selectedRow.intervalStartUtcIso}</span>
                  </strong>
                  <RowStatusPill status={selectedRow.status} />
                </div>
                <div className="inspector-grid">
                  <div>
                    <div className="metric-label">Raw input timestamp</div>
                    <div className="mono-data" style={{ fontSize: 13 }}>{selectedRow.intervalStartIso}</div>
                  </div>
                  <div>
                    <div className="metric-label">Interval duration / energy</div>
                    <div className="mono-data" style={{ fontSize: 13 }}>
                      {selectedRow.durationMinutes} min · {formatWh(selectedRow.wh)}
                    </div>
                  </div>
                  <div>
                    <div className="metric-label">Authorized vs. proposed</div>
                    <div className="mono-data" style={{ fontSize: 13 }}>
                      {selectedRow.authorizedRegisterId || 'None'} vs. {selectedRow.proposedRegisterId || 'None'}
                    </div>
                  </div>
                  <div>
                    <div className="metric-label">Previous run register</div>
                    <div className="mono-data" style={{ fontSize: 13 }}>
                      {selectedRow.previousProposedRegisterId || 'No prior run'} ({selectedRow.changeSincePreviousRun})
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {activeTab === 'registers' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16, paddingTop: 12 }}>
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Register ID</th>
                    <th>Authorized intervals</th>
                    <th>Authorized total</th>
                    <th>Proposed intervals</th>
                    <th>Proposed total</th>
                    <th>Register delta</th>
                  </tr>
                </thead>
                <tbody>
                  {ev.registerSummaries.map((reg) => (
                    <tr key={reg.registerId}>
                      <td className="mono-data" style={{ fontWeight: 600 }}>{reg.registerId}</td>
                      <td className="mono-data">{reg.authorizedIntervalCount}</td>
                      <td className="mono-data">{formatKwhFromWh(reg.authorizedWh)} ({formatWh(reg.authorizedWh)})</td>
                      <td className="mono-data">{reg.proposedIntervalCount}</td>
                      <td className="mono-data">{formatKwhFromWh(reg.proposedWh)} ({formatWh(reg.proposedWh)})</td>
                      <td
                        className="mono-data"
                        style={{
                          fontWeight: 600,
                          color: reg.deltaWh === 0 ? 'var(--status-pass-fg)' : 'var(--status-fail-fg)',
                        }}
                      >
                        {reg.deltaWh > 0 ? '+' : ''}
                        {formatKwhFromWh(reg.deltaWh)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div>
              <h4 style={{ margin: '0 0 8px 0', fontSize: 14 }}>Findings ({ev.findings.length})</h4>
              {ev.findings.length === 0 ? (
                <p className="field-hint">No findings detected. All interval readings match authorized registers.</p>
              ) : (
                <div className="table-scroll">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Code</th>
                        <th>Severity</th>
                        <th>Interval</th>
                        <th>Message</th>
                      </tr>
                    </thead>
                    <tbody>
                      {ev.findings.map((f, idx) => (
                        <tr key={`${f.code}-${idx}`}>
                          <td className="mono-data">{f.code}</td>
                          <td>{f.severity}</td>
                          <td className="mono-data">{f.intervalStartIso || '—'}</td>
                          <td>{f.message}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}

        {activeTab === 'history' && (
          <div style={{ paddingTop: 12 }}>
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Rev</th>
                    <th>Evaluated at (UTC)</th>
                    <th>Status</th>
                    <th>Proposed cutover</th>
                    <th>Misassigned</th>
                    <th>Changed rows</th>
                    <th>Jira inputs re-read</th>
                    <th>Input digest</th>
                  </tr>
                </thead>
                <tbody>
                  {record.revisions.map((rev) => (
                    <tr key={rev.revisionNumber}>
                      <td className="mono-data" style={{ fontWeight: 600 }}>#{rev.revisionNumber}</td>
                      <td className="mono-data">{rev.evaluatedAtIso}</td>
                      <td>
                        <ReviewStatusPill status={rev.status} />
                      </td>
                      <td className="mono-data">{rev.proposedCutoverIso || '—'}</td>
                      <td className="mono-data">
                        {rev.misassignedIntervalCount} ({formatKwhFromWh(rev.misassignedWh)})
                      </td>
                      <td className="mono-data">{rev.changedIntervalCount}</td>
                      <td>
                        {rev.inputChangesFromJira && rev.inputChangesFromJira.length > 0 ? (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                            {rev.inputChangesFromJira.map((chg, idx) => (
                              <span
                                key={`${chg.field}-${idx}`}
                                className="mono-data"
                                style={{ fontSize: 12 }}
                                title={chg.evidence}
                              >
                                {chg.label}: {chg.from} → {chg.to}
                              </span>
                            ))}
                          </div>
                        ) : (
                          <span className="field-hint">—</span>
                        )}
                      </td>
                      <td className="mono-data" title={rev.inputDigest}>
                        {rev.inputDigest.slice(0, 12)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {activeTab === 'csv' && (
          <div style={{ paddingTop: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <label className="field-label" htmlFor="mt-csv-editor">
              Interval series CSV (columns: interval_start,wh,duration_minutes)
            </label>
            <textarea
              id="mt-csv-editor"
              className="textarea mono-data"
              rows={11}
              value={csvDraft}
              onChange={(e) => setCsvDraft(e.target.value)}
            />
            {csvErrors.length > 0 && (
              <div className="banner banner-fail" role="alert">
                <div className="banner-body">
                  <AlertTriangle size={16} strokeWidth={1.75} aria-hidden="true" />
                  <div>
                    <p className="banner-title">CSV validation errors</p>
                    {csvErrors.map((err) => (
                      <p key={err} className="banner-desc">{err}</p>
                    ))}
                  </div>
                </div>
              </div>
            )}
            <div className="actions-group">
              <button
                type="button"
                className="btn btn-primary"
                onClick={handleApplyCsv}
                disabled={busy}
              >
                Apply CSV &amp; Recheck
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setCsvDraft(formatIntervalsAsCsv(record.input.intervals));
                  setCsvErrors([]);
                }}
              >
                Revert edits
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
};
