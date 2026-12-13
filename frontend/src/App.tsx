import React, { useEffect, useRef, useState } from 'react';
import { Activity, FilePlus2, FileText, FolderSearch, PlayCircle, ShieldAlert } from 'lucide-react';
import { formatIntervalsAsCsv, parseIntervalCsv } from '../../src/domain/csvParser';
import { formatKwhFromWh, MeterEvaluationInput } from '../../src/domain/meterReplayEngine';
import { PRIMARY_SAMPLE_INPUT } from '../../src/domain/sampleData';
import {
  bootstrapApp,
  createOrOpenSampleReview,
  openIssueReview,
  openJiraSearch,
  postIssueComment,
  recheckIssueReview,
  saveIssueReview,
  updateSampleReview,
} from './api/forgeClient';
import { ReviewWorkbench } from './components/ReviewWorkbench';
import { computeReleaseGate, RELEASE_GATE_JQL } from '../../src/domain/releaseGate';
import {
  BootstrapResponse,
  DependencyContextReport,
  JiraIssueSnapshot,
  StoredReviewRecord,
  WorkOrderExtraction,
} from './types';

export const App: React.FC = () => {
  const [boot, setBoot] = useState<BootstrapResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [activeRecord, setActiveRecord] = useState<StoredReviewRecord | null>(null);
  const [activeDependencyContext, setActiveDependencyContext] =
    useState<DependencyContextReport | null>(null);
  const [pendingIssue, setPendingIssue] = useState<JiraIssueSnapshot | null>(null);
  const [issueSearchInput, setIssueSearchInput] = useState('');
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<{
    tone: 'pass' | 'fail' | 'warn';
    text: string;
  } | null>(null);

  // New issue-bound review creation form state (used when an issue has no saved review yet).
  // Starts blank so missing fields on a real work order are never silently backfilled with sample data.
  const [newNmi, setNewNmi] = useState('');
  const [newOldReg, setNewOldReg] = useState('');
  const [newNewReg, setNewNewReg] = useState('');
  const [newAuthCutover, setNewAuthCutover] = useState('');
  const [newPropCutover, setNewPropCutover] = useState('');
  const [newCsv, setNewCsv] = useState('');
  const [newFormError, setNewFormError] = useState<string | null>(null);
  const [workOrderContext, setWorkOrderContext] = useState<WorkOrderExtraction | null>(null);
  const openIssueReqSeq = useRef(0);

  // Prefill the binding form strictly from the Jira work order (summary, description, CSV attachment).
  // Missing fields are cleared rather than guessed or inherited from sample data / prior tickets.
  useEffect(() => {
    if (!pendingIssue) return;
    const c = workOrderContext;
    setNewNmi(c?.nmiOrMeterId?.value ?? '');
    setNewOldReg(c?.oldRegisterId?.value ?? '');
    setNewNewReg(c?.newRegisterId?.value ?? '');
    setNewAuthCutover(c?.authorizedCutoverIso?.value ?? '');
    setNewPropCutover(c?.proposedCutoverIso?.value ?? '');
    setNewCsv(c?.intervalsCsv ? c.intervalsCsv.csvText.trim() : '');
    setNewFormError(null);
  }, [pendingIssue, workOrderContext]);

  const loadBootstrap = async () => {
    setLoading(true);
    try {
      const res = await bootstrapApp();
      setBoot(res);
      if (res.mode === 'ISSUE_PANEL' && res.issueLookup) {
        setActiveDependencyContext(res.dependencyContext);
        setWorkOrderContext(res.workOrderContext ?? null);
        if (res.issueLookup.ok && res.issueLookup.exists) {
          setActiveRecord(res.issueLookup.record);
          setPendingIssue(null);
        } else if (res.issueLookup.ok && !res.issueLookup.exists) {
          setActiveRecord(null);
          setPendingIssue(res.issueLookup.issue);
        } else if (!res.issueLookup.ok) {
          setLookupError(res.issueLookup.error);
        }
      } else {
        setActiveRecord(res.sampleReview || res.recentIssueReviews[0] || null);
      }
    } catch (err) {
      setLookupError(err instanceof Error ? err.message : 'Unable to initialize MeterTrace.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadBootstrap();
  }, []);

  const handleCreateSample = async (options?: { reset?: boolean; presetId?: string }) => {
    setBusy(true);
    setActionNotice(null);
    setLookupError(null);
    try {
      const res = await createOrOpenSampleReview(options);
      setActiveRecord(res.record);
      setPendingIssue(null);
      setActiveDependencyContext(null);
      setBoot((prev) => (prev ? { ...prev, sampleReview: res.record } : prev));
      if (options?.reset) {
        setActionNotice({
          tone: 'warn',
          text: 'Sample review reset to baseline 10:30Z offset scenario (6 misassigned readings / 3.000 kWh).',
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleRecheckRecord = async (nextInput: MeterEvaluationInput) => {
    if (!activeRecord) return;
    setBusy(true);
    setActionNotice(null);
    try {
      if (activeRecord.kind === 'SAMPLE_SANDBOX') {
        const res = await updateSampleReview(nextInput);
        if (res.ok) {
          setActiveRecord(res.record);
          setBoot((prev) => (prev ? { ...prev, sampleReview: res.record } : prev));
        } else {
          setActionNotice({ tone: 'fail', text: res.error });
        }
      } else if (activeRecord.jiraIssueId || activeRecord.jiraIssueKey) {
        const res = await saveIssueReview({
          issueIdOrKey: activeRecord.jiraIssueId || activeRecord.jiraIssueKey!,
          input: nextInput,
        });
        if (res.ok) {
          setActiveRecord(res.record);
          setActiveDependencyContext(res.dependencyContext);
          setBoot((prev) => {
            if (!prev) return prev;
            const filtered = prev.recentIssueReviews.filter(
              (r) => r.jiraIssueId !== res.record.jiraIssueId,
            );
            return { ...prev, recentIssueReviews: [res.record, ...filtered] };
          });
        } else {
          setActionNotice({ tone: 'fail', text: res.error });
        }
      }
    } finally {
      setBusy(false);
    }
  };

  const handleOpenIssue = async (issueKey: string) => {
    if (!issueKey.trim()) return;
    const reqId = ++openIssueReqSeq.current;
    setBusy(true);
    setLookupError(null);
    setActionNotice(null);
    try {
      const res = await openIssueReview(issueKey.trim());
      if (reqId !== openIssueReqSeq.current) return;
      setActiveDependencyContext(res.dependencyContext);
      setWorkOrderContext(res.workOrderContext ?? null);
      if (res.issueLookup && res.issueLookup.ok && res.issueLookup.exists) {
        setActiveRecord(res.issueLookup.record);
        setPendingIssue(null);
      } else if (res.issueLookup && res.issueLookup.ok && !res.issueLookup.exists) {
        setActiveRecord(null);
        setPendingIssue(res.issueLookup.issue);
      } else if (res.issueLookup && !res.issueLookup.ok) {
        setLookupError(res.issueLookup.error);
      }
    } finally {
      if (reqId === openIssueReqSeq.current) {
        setBusy(false);
      }
    }
  };

  const handleCreateIssueBoundReview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingIssue) return;
    let intervals: MeterEvaluationInput['intervals'] = [];
    if (newCsv.trim()) {
      const parsed = parseIntervalCsv(newCsv);
      if (!parsed.ok) {
        setNewFormError(parsed.errors.join(' '));
        return;
      }
      intervals = parsed.intervals;
    }
    setNewFormError(null);
    setBusy(true);
    try {
      const res = await saveIssueReview({
        issueIdOrKey: pendingIssue.id,
        input: {
          nmiOrMeterId: newNmi.trim() || pendingIssue.key,
          oldRegisterId: newOldReg.trim(),
          newRegisterId: newNewReg.trim(),
          authorizedCutoverIso: newAuthCutover.trim() || null,
          proposedCutoverIso: newPropCutover.trim() || null,
          intervals,
        },
      });
      if (res.ok) {
        setActiveRecord(res.record);
        setPendingIssue(null);
        setActiveDependencyContext(res.dependencyContext);
        setBoot((prev) => {
          if (!prev) return prev;
          const filtered = prev.recentIssueReviews.filter(
            (r) => r.jiraIssueId !== res.record.jiraIssueId,
          );
          return { ...prev, recentIssueReviews: [res.record, ...filtered] };
        });
      } else {
        setNewFormError(res.error);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleRecheckAgainstJira = async () => {
    if (!activeRecord?.jiraIssueId) return;
    setBusy(true);
    setActionNotice(null);
    try {
      const res = await recheckIssueReview(activeRecord.jiraIssueId);
      if (res.ok && res.record) {
        setActiveRecord(res.record);
        if (res.dependencyContext) setActiveDependencyContext(res.dependencyContext);
        const ev = res.record.latestEvaluation;
        const failParts = [
          ev.misassignedIntervalCount > 0 ? `${ev.misassignedIntervalCount} misassigned` : '',
          ev.overlapCount > 0 ? `${ev.overlapCount} overlap` : '',
          ev.gapCount > 0 ? `${ev.gapCount} gap` : '',
          ev.duplicateCount > 0 ? `${ev.duplicateCount} duplicate` : '',
        ].filter(Boolean);
        const gateSummary =
          ev.status === 'PASSED'
            ? 'Gate: CLEAR.'
            : ev.status === 'FAILED'
              ? `Gate: BLOCKED (${failParts.join(', ') || 'replay failed'}).`
              : 'Gate: BLOCKED (insufficient evidence).';
        const base =
          res.reverifyNote || `Re-verified against live Jira issue ${res.record.jiraIssueKey}.`;
        const extra = [
          res.missingFromWorkOrder && res.missingFromWorkOrder.length > 0
            ? `No longer found in the ticket (kept saved value): ${res.missingFromWorkOrder.join(', ')}.`
            : '',
          res.csvErrors && res.csvErrors.length > 0
            ? `Attachment could not be parsed: ${res.csvErrors[0]}`
            : '',
        ]
          .filter(Boolean)
          .join(' ');
        setActionNotice({
          tone: ev.status === 'PASSED' ? 'pass' : 'fail',
          text: `${base} ${gateSummary}${extra ? ` ${extra}` : ''}`,
        });
      } else if (res.error) {
        setActionNotice({ tone: 'fail', text: res.error });
      }
    } finally {
      setBusy(false);
    }
  };

  const handlePostComment = async () => {
    if (!activeRecord?.jiraIssueId && !activeRecord?.jiraIssueKey) return;
    setBusy(true);
    setActionNotice(null);
    try {
      const res = await postIssueComment(activeRecord.jiraIssueId || activeRecord.jiraIssueKey!);
      if (res.ok) {
        setActiveRecord(res.record);
        setActionNotice({
          tone: 'pass',
          text: `Posted MeterTrace verification evidence note (Comment #${res.commentId}) to ${res.record.jiraIssueKey}.`,
        });
      } else {
        setActionNotice({ tone: 'fail', text: res.error });
      }
    } finally {
      setBusy(false);
    }
  };

  const isIssuePanel = boot?.mode === 'ISSUE_PANEL';

  const gateCounts = (boot?.recentIssueReviews || []).reduce(
    (acc, rec) => {
      const gate = computeReleaseGate({
        status: rec.latestEvaluation.status,
        sourceState: rec.sourceState,
      });
      acc[gate] += 1;
      return acc;
    },
    { BLOCKED: 0, STALE: 0, CLEAR: 0 } as Record<'BLOCKED' | 'STALE' | 'CLEAR', number>,
  );

  const contextRows: Array<{ label: string; field: WorkOrderExtraction['nmiOrMeterId'] }> =
    workOrderContext
      ? [
          { label: 'Meter / NMI', field: workOrderContext.nmiOrMeterId },
          { label: 'Outgoing register', field: workOrderContext.oldRegisterId },
          { label: 'Incoming register', field: workOrderContext.newRegisterId },
          { label: 'Authorized cutover', field: workOrderContext.authorizedCutoverIso },
          { label: 'Proposed effective time', field: workOrderContext.proposedCutoverIso },
        ]
      : [];

  return (
    <div className="app-shell">
      <header className="top-bar">
        <div className="brand-group">
          <div className="brand-mark" aria-hidden="true">
            <Activity size={18} strokeWidth={2} />
          </div>
          <div>
            <h1 className="brand-title">MeterTrace</h1>
            <p className="brand-subtitle">
              Electricity metering cutover &amp; settlement interval verification
            </p>
          </div>
        </div>

        <div className="top-badges">
          {boot?.runtimeOrigin === 'LOCAL_PREVIEW_SIMULATOR' && (
            <span className="pill pill-warn">Local preview simulator (outside Jira)</span>
          )}
          <span className="pill">Half-open [start, end) · Integer Wh</span>
        </div>
      </header>

      <div className={`workspace-body ${isIssuePanel ? 'issue-panel-mode' : ''}`}>
        {!isIssuePanel && boot && (
          <aside className="sidebar" aria-label="MeterTrace Navigation">
            <div>
              <h2 className="sidebar-section-title">Installation sandbox</h2>
              <div className="sidebar-list">
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => void handleCreateSample()}
                  disabled={busy}
                >
                  <PlayCircle size={15} strokeWidth={1.75} aria-hidden="true" />
                  {boot.sampleReview ? 'Open sample review' : 'Create sample review'}
                </button>
              </div>
              {boot.presets.length > 1 && (
                <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span className="field-hint">Load preset scenario</span>
                  {boot.presets.map((preset) => (
                    <button
                      key={preset.presetId}
                      type="button"
                      className={`sidebar-item ${
                        activeRecord?.kind === 'SAMPLE_SANDBOX' &&
                        activeRecord.input.reviewId ===
                          (preset.presetId === 'cutover-offset-6'
                            ? 'SAMPLE-NM-402'
                            : preset.presetId === 'aemo-offset-1000'
                              ? 'SAMPLE-NEM-1000'
                              : 'SAMPLE-OVLP-03')
                          ? 'active'
                          : ''
                      }`}
                      onClick={() => void handleCreateSample({ reset: true, presetId: preset.presetId })}
                      disabled={busy}
                    >
                      <span className="sidebar-item-top">{preset.label}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div>
              <h2 className="sidebar-section-title">Open Jira work order</h2>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleOpenIssue(issueSearchInput);
                }}
                style={{ display: 'flex', gap: 6 }}
              >
                <input
                  type="text"
                  className="input mono-data"
                  placeholder="e.g. GRID-42"
                  value={issueSearchInput}
                  onChange={(e) => setIssueSearchInput(e.target.value)}
                  aria-label="Jira issue key"
                />
                <button type="submit" className="btn" disabled={busy}>
                  <FolderSearch size={14} strokeWidth={1.75} aria-hidden="true" />
                  Open
                </button>
              </form>
              {lookupError && (
                <p className="field-hint" style={{ color: 'var(--status-fail-fg)', marginTop: 6 }}>
                  {lookupError}
                </p>
              )}
            </div>

            <div>
              <h2 className="sidebar-section-title">Settlement release gate</h2>
              <div className="gate-summary">
                {(['BLOCKED', 'STALE', 'CLEAR'] as const).map((gate) => (
                  <button
                    key={gate}
                    type="button"
                    className={`gate-summary-row gate-${gate.toLowerCase()}`}
                    onClick={() => void openJiraSearch(RELEASE_GATE_JQL[gate])}
                    title={`Open Jira search: ${RELEASE_GATE_JQL[gate]}`}
                  >
                    <span className="gate-summary-label">{gate}</span>
                    <span className="mono-data">{gateCounts[gate]}</span>
                  </button>
                ))}
              </div>
              <p className="field-hint" style={{ marginTop: 6 }}>
                Indexed for JQL: <span className="mono-data">meterTraceGate = BLOCKED</span>
              </p>
            </div>

            <div>
              <h2 className="sidebar-section-title">
                Jira issue reviews ({boot.recentIssueReviews.length})
              </h2>
              {boot.recentIssueReviews.length === 0 ? (
                <p className="field-hint">
                  No Jira-bound reviews saved yet. Open an issue key above or use the MeterTrace panel on any Jira issue.
                </p>
              ) : (
                <div className="sidebar-list">
                  {boot.recentIssueReviews.map((rec) => (
                    <button
                      key={rec.reviewId}
                      type="button"
                      className={`sidebar-item ${activeRecord?.reviewId === rec.reviewId ? 'active' : ''}`}
                      onClick={() => {
                        setActiveRecord(rec);
                        setPendingIssue(null);
                      }}
                    >
                      <div className="sidebar-item-top">
                        <span className="mono-data">{rec.jiraIssueKey}</span>
                        <span className="mono-data">
                          {formatKwhFromWh(rec.latestEvaluation.misassignedWh)}
                        </span>
                      </div>
                      <span className="sidebar-item-meta">
                        {rec.latestEvaluation.status}
                        {rec.sourceState === 'STALE_SOURCE_UPDATED' ? ' · STALE' : ''}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </aside>
        )}

        <main className="main-pane">
          {loading ? (
            <div className="panel" aria-busy="true" aria-label="Loading MeterTrace">
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div className="skeleton-block" style={{ width: '42%' }} />
                <div className="skeleton-block" style={{ width: '78%' }} />
                <div className="skeleton-block" style={{ width: '100%', height: 140 }} />
              </div>
            </div>
          ) : pendingIssue ? (
            <section className="panel" aria-label="Create Jira Issue Review">
              <div className="panel-header">
                <div>
                  <h2 className="panel-title">
                    Attach MeterTrace verification to <span className="mono-data">{pendingIssue.key}</span>
                  </h2>
                  <p className="field-hint" style={{ margin: '4px 0 0 0' }}>
                    {pendingIssue.summary} · Status: {pendingIssue.statusName}
                  </p>
                </div>
                <span className="pill pill-jira">Linked target: {pendingIssue.key}</span>
              </div>

              {workOrderContext && (
                <div className="context-read" aria-label="Context read from Jira work order">
                  <div className="context-read-head">
                    <FileText size={14} strokeWidth={1.75} aria-hidden="true" />
                    <span>
                      Read from <span className="mono-data">{pendingIssue.key}</span> — review before running
                    </span>
                  </div>
                  <table className="context-table">
                    <tbody>
                      {contextRows.map(({ label, field }) => (
                        <tr key={label}>
                          <th scope="row">{label}</th>
                          <td className="mono-data">{field ? field.value : '—'}</td>
                          <td>
                            {field ? (
                              <span className="source-tag">{field.source}</span>
                            ) : (
                              <span className="source-tag source-missing">not in ticket</span>
                            )}
                          </td>
                          <td className="context-evidence">{field ? `“${field.evidence}”` : 'Enter manually below.'}</td>
                        </tr>
                      ))}
                      <tr>
                        <th scope="row">Interval readings</th>
                        <td className="mono-data">
                          {workOrderContext.intervalsCsv ? workOrderContext.intervalsCsv.filename : '—'}
                        </td>
                        <td>
                          {workOrderContext.intervalsCsv ? (
                            <span className="source-tag">attachment</span>
                          ) : (
                            <span className="source-tag source-missing">no CSV attached</span>
                          )}
                        </td>
                        <td className="context-evidence">
                          {workOrderContext.attachmentNote ||
                            'No interval CSV attached to this issue. Paste interval readings below, or run now to record INSUFFICIENT_EVIDENCE and keep the release gate BLOCKED.'}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                  {workOrderContext.missingFields.length > 0 && (
                    <p className="field-hint context-missing">
                      <ShieldAlert size={13} strokeWidth={1.75} aria-hidden="true" />
                      Not found in the ticket: {workOrderContext.missingFields.join(', ')}.
                    </p>
                  )}
                </div>
              )}

              <form onSubmit={handleCreateIssueBoundReview} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div className="form-grid">
                  <div className="field">
                    <label className="field-label" htmlFor="new-nmi">Meter / NMI identifier</label>
                    <input
                      id="new-nmi"
                      className="input mono-data"
                      value={newNmi}
                      onChange={(e) => setNewNmi(e.target.value)}
                      placeholder="e.g. NMI-6203394810 / MTR-9120"
                    />
                  </div>
                  <div className="field">
                    <label className="field-label" htmlFor="new-old-reg">Outgoing register ID</label>
                    <input
                      id="new-old-reg"
                      className="input mono-data"
                      value={newOldReg}
                      onChange={(e) => setNewOldReg(e.target.value)}
                      placeholder="e.g. REG-K4"
                    />
                  </div>
                  <div className="field">
                    <label className="field-label" htmlFor="new-new-reg">Incoming register ID</label>
                    <input
                      id="new-new-reg"
                      className="input mono-data"
                      value={newNewReg}
                      onChange={(e) => setNewNewReg(e.target.value)}
                      placeholder="e.g. REG-K7"
                    />
                  </div>
                  <div className="field">
                    <label className="field-label" htmlFor="new-auth">Work-order cutover (ISO-8601 + offset)</label>
                    <input
                      id="new-auth"
                      className="input mono-data"
                      value={newAuthCutover}
                      onChange={(e) => setNewAuthCutover(e.target.value)}
                      placeholder="2026-12-11T14:00:00+10:00"
                    />
                  </div>
                  <div className="field">
                    <label className="field-label" htmlFor="new-prop">Proposed register effective time</label>
                    <input
                      id="new-prop"
                      className="input mono-data"
                      value={newPropCutover}
                      onChange={(e) => setNewPropCutover(e.target.value)}
                      placeholder="2026-12-11T14:20:00+10:00"
                    />
                  </div>
                </div>

                <div className="field">
                  <label className="field-label" htmlFor="new-csv">
                    Interval readings CSV (interval_start,wh,duration_minutes)
                  </label>
                  <textarea
                    id="new-csv"
                    className="textarea mono-data"
                    rows={7}
                    value={newCsv}
                    onChange={(e) => setNewCsv(e.target.value)}
                    placeholder="interval_start,wh,duration_minutes&#10;2026-12-11T13:30:00+10:00,500,5"
                  />
                </div>

                {newFormError && (
                  <p className="field-hint" style={{ color: 'var(--status-fail-fg)' }}>{newFormError}</p>
                )}

                <div className="actions-group">
                  <button type="submit" className="btn btn-primary" disabled={busy}>
                    <FilePlus2 size={14} strokeWidth={1.75} aria-hidden="true" />
                    Run &amp; bind review to {pendingIssue.key}
                  </button>
                  {!newCsv.trim() && (
                    <button
                      type="button"
                      className="btn"
                      disabled={busy}
                      onClick={() => {
                        setNewCsv(formatIntervalsAsCsv(PRIMARY_SAMPLE_INPUT.intervals));
                        setNewFormError(null);
                      }}
                    >
                      Load sample CSV (manual test)
                    </button>
                  )}
                </div>
              </form>
            </section>
          ) : activeRecord ? (
            <ReviewWorkbench
              record={activeRecord}
              dependencyContext={activeDependencyContext}
              busy={busy}
              actionNotice={actionNotice}
              onRecheck={handleRecheckRecord}
              onResetSample={
                activeRecord.kind === 'SAMPLE_SANDBOX'
                  ? () => handleCreateSample({ reset: true })
                  : undefined
              }
              onRecheckAgainstJira={
                activeRecord.kind === 'JIRA_ISSUE' ? handleRecheckAgainstJira : undefined
              }
              onPostJiraComment={
                activeRecord.kind === 'JIRA_ISSUE' ? handlePostComment : undefined
              }
              compact={isIssuePanel}
            />
          ) : (
            <section className="empty-state" aria-label="MeterTrace Onboarding">
              <h2 className="empty-title">
                The total kWh matches. Did the meter change shift readings across the wrong settlement boundary?
              </h2>
              <p className="empty-copy">
                Create an installation sample review in one click to inspect a real 0.000 kWh total reconciliation
                that hides 3.000 kWh (6 intervals) assigned to the wrong register, or open any Jira work order
                by key to attach interval readings and audit evidence directly in Jira.
              </p>
              <div className="actions-group">
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => void handleCreateSample()}
                  disabled={busy}
                >
                  <PlayCircle size={15} strokeWidth={1.75} aria-hidden="true" />
                  Create sample review
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => void handleOpenIssue('GRID-42')}
                  disabled={busy}
                >
                  <FolderSearch size={15} strokeWidth={1.75} aria-hidden="true" />
                  Attach or inspect Jira issue
                </button>
              </div>
              {lookupError && (
                <p className="field-hint" style={{ color: 'var(--status-fail-fg)', marginTop: 12 }}>
                  {lookupError}
                </p>
              )}
            </section>
          )}
        </main>
      </div>
    </div>
  );
};

export default App;
