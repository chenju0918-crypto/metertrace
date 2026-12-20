import { useEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  ChartNoAxesColumn,
  CheckCircle2,
  ChevronRight,
  CircleSlash,
  Clock3,
  Factory,
  FileSearch,
  FlaskConical,
  Globe2,
  Layers,
  LoaderCircle,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Search,
  TriangleAlert,
  Unplug,
  X,
} from 'lucide-react';
import type {
  BootstrapResponse,
  DependencyContextReport,
  IssueLookupResponse,
  JiraIssueSnapshot,
  RecentReview,
  StoredReviewRecord,
  WorkOrderExtraction,
} from './types';
import {
  bindIssue,
  bootstrapApp,
  loadPreset,
  openIssueReview,
  openJira,
  postComment,
  recheckIssue,
  sampleSnapshot,
  updateSample,
} from './api/forgeClient';
import { PRIMARY_SAMPLE_INPUT, SAMPLE_PRESETS } from '../../src/domain/sampleData';
import { computeReleaseGate, RELEASE_GATE_JQL } from '../../src/domain/releaseGate';
import { energyBasis } from '../../src/domain/meterReplayEngine';
import { ReviewWorkbench } from './components/ReviewWorkbench';
import { WorkOrder } from './components/WorkOrder';

const icons: Record<string, typeof Clock3> = {
  'cutover-offset-6': Clock3,
  'aemo-offset-1000': Globe2,
  'field-ticket': FileSearch,
  missing: Unplug,
  industrial: Factory,
  'overlapping-window': Layers,
};
type View = {
  record: StoredReviewRecord | null;
  pending: JiraIssueSnapshot | null;
  source: WorkOrderExtraction | null;
  deps: DependencyContextReport | null;
};
type Message = { error?: boolean; text: string };
function fromLookup(
  lookup: IssueLookupResponse,
  source: WorkOrderExtraction | null,
  deps: DependencyContextReport | null,
): View {
  if (!lookup.ok) throw new Error(lookup.error);
  return {
    record: lookup.exists ? lookup.record : null,
    pending: lookup.exists ? null : lookup.issue,
    source,
    deps,
  };
}
const reviewView = (record: StoredReviewRecord, deps: DependencyContextReport | null = null): View => ({
  record,
  pending: null,
  source: null,
  deps,
});
function recent(r: StoredReviewRecord): RecentReview {
  return {
    reviewId: r.reviewId,
    jiraIssueId: r.jiraIssueId,
    jiraIssueKey: r.jiraIssueKey,
    jiraIssueSummary: r.jiraIssueSummary,
    updatedAtIso: r.updatedAtIso,
    sourceState: r.sourceState,
    status: r.latestEvaluation.status,
    misassignedWh:
      energyBasis(r.latestEvaluation) === 'UNKNOWN' ? null : r.latestEvaluation.misassignedWh,
  };
}
function Logo() {
  return (
    <div className="brand">
      <svg viewBox="0 0 34 34" width="31" height="31" aria-hidden="true">
        <rect width="34" height="34" rx="8" fill="#154ab5" />
        <path
          d="M6 21 H12 L16 9 L20 25 L24 14 H28"
          stroke="#fff"
          strokeWidth="2.6"
          strokeLinejoin="round"
          strokeLinecap="round"
          fill="none"
        />
        <circle cx="28" cy="14" r="2.1" fill="#6af0d3" />
      </svg>
      MeterTrace
    </div>
  );
}

export default function App() {
  const [boot, setBoot] = useState<BootstrapResponse | null>(null);
  const [view, setView] = useState<View | null>(null);
  const [fatal, setFatal] = useState('');
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState<Message | null>(null);
  const [search, setSearch] = useState('');
  const [fold, setFold] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const lock = useRef(false);
  const top = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let live = true;
    setFatal('');
    setMessage(null);
    setBoot(null);
    setView(null);
    bootstrapApp()
      .then((data) => {
        if (!live) return;
        const state = data.issueLookup
          ? fromLookup(data.issueLookup, data.workOrderContext, data.dependencyContext)
          : reviewView(data.sampleReview || sampleSnapshot(PRIMARY_SAMPLE_INPUT));
        setBoot(data);
        setView(state);
      })
      .catch((err) => {
        if (live) setFatal(err instanceof Error ? err.message : 'Jira could not be reached.');
      });
    return () => {
      live = false;
    };
  }, [attempt]);

  // A Forge panel can be taller than Jira's viewport. Reveal the decision or
  // error after the new layout commits, including when the old button is gone.
  useEffect(() => {
    if (busy || !view) return;
    if ((boot?.mode === 'ISSUE_PANEL' && message) || window.innerWidth < 820) {
      top.current?.scrollIntoView?.({ block: 'start' });
    }
  }, [view, message, busy, boot?.mode]);

  if (!boot || !view)
    return (
      <div className="initial">
        <Logo />
        {fatal ? (
          <div role="alert">
            <h1>Unable to open verification</h1>
            <p>{fatal}</p>
            <p>Check access to Jira and the app. No sample was substituted.</p>
            <button className="primary" onClick={() => setAttempt((n) => n + 1)}>
              <RefreshCw />
              Retry connection
            </button>
          </div>
        ) : (
          <p className="row" role="status">
            <LoaderCircle className="spin" />
            Opening MeterTrace…
          </p>
        )}
      </div>
    );
  const r = view.record;
  const sample = r?.kind === 'SAMPLE_SANDBOX';
  const offline = boot.runtimeOrigin === 'OFFLINE_SAMPLE';
  const panel = boot.mode === 'ISSUE_PANEL';
  const selected = sample ? SAMPLE_PRESETS.find((p) => p.input.reviewId === r.reviewId)?.presetId : '';
  function show(next: View) {
    setView(next);
    const record = next.record;
    if (record?.jiraIssueId)
      setBoot((prev) =>
        prev
          ? {
              ...prev,
              recentIssueReviews: [
                recent(record),
                ...prev.recentIssueReviews.filter((x) => x.jiraIssueId !== record.jiraIssueId),
              ].slice(0, 20),
            }
          : prev,
      );
  }
  async function run(label: string, fn: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(label);
    setMessage(null);
    try {
      await fn();
    } catch (err) {
      setMessage({
        error: true,
        text: err instanceof Error ? err.message : 'Could not finish the action. Reload and retry.',
      });
    } finally {
      setBusy('');
      lock.current = false;
    }
  }
  function lookup(key: string) {
    void run('Reading Jira', async () => {
      const result = await openIssueReview(key.trim());
      show(fromLookup(result.issueLookup, result.workOrderContext, result.dependencyContext));
      setSearch('');
    });
  }
  function choose(id: string) {
    void run('Opening sample', async () => show(reviewView(await loadPreset(id))));
  }
  const openTicket = (key: string) => void run('Opening Jira', () => openJira('/browse/' + key));
  const current = view.pending?.key || r?.jiraIssueKey;
  return (
    <div className={'frame' + (panel ? ' issue-panel' : '') + (fold ? ' folded' : '')}>
      <header className="masthead">
        <div className="row">
          {!panel && (
            <button
              className="icon-button nav-toggle"
              aria-label="Toggle navigation"
              aria-expanded={!fold}
              onClick={() => setFold(!fold)}
            >
              {fold ? <PanelLeftOpen /> : <PanelLeftClose />}
            </button>
          )}
          <Logo />
          <span className="product-caption">Meter change verification</span>
        </div>
        <div className="row environment">
          {sample ? (
            <span className="mode">
              <FlaskConical />
              {offline ? 'Offline sample' : 'Sample sandbox'} <span>· No Jira changes</span>
            </span>
          ) : (
            <span className="mode jira">
              <CheckCircle2 />
              Jira work order
            </span>
          )}
          {current && (
            <button
              className="icon-button"
              title="Reload work order"
              aria-label="Reload work order"
              disabled={!!busy}
              onClick={() => lookup(current)}
            >
              <RefreshCw />
            </button>
          )}
        </div>
      </header>
      <div className="layout">
        {!panel && !fold && (
          <aside className="rail" aria-label="Navigation">
            {!offline && (
              <section className="lookup">
                <h2>Jira work order</h2>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    lookup(search);
                  }}
                  className="search-form"
                >
                  <Search />
                  <input
                    type="text"
                    aria-label="Jira issue key"
                    placeholder="Issue key or ID"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    maxLength={60}
                  />
                  <button
                    className="icon-button"
                    aria-label="Open Jira issue"
                    type="submit"
                    disabled={!!busy || !search.trim()}
                  >
                    <ChevronRight />
                  </button>
                </form>
                {boot.recentIssueReviews.length > 0 && (
                  <div className="recent">
                    {boot.recentIssueReviews.slice(0, 5).map((x) => {
                      const gate = computeReleaseGate({ status: x.status, sourceState: x.sourceState });
                      return (
                        <button
                          key={x.reviewId}
                          className="nav-item"
                          title={x.jiraIssueSummary || ''}
                          aria-current={current === x.jiraIssueKey ? 'page' : undefined}
                          disabled={!!busy}
                          onClick={() => lookup(x.jiraIssueKey || x.jiraIssueId || '')}
                        >
                          <span>{x.jiraIssueKey}</span>
                          <small className={gate.toLowerCase()}>{gate.toLowerCase()}</small>
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>
            )}
            <section className="samples">
              <h2>Sample cases</h2>
              <div className="cases" role="group" aria-label="Sample cases">
                {boot.presets.map((p) => {
                  const Icon = icons[p.presetId] || ChartNoAxesColumn;
                  return (
                    <button
                      key={p.presetId}
                      className="nav-item"
                      aria-current={selected === p.presetId ? 'page' : undefined}
                      title={p.description + ' Select to start a new sample.'}
                      disabled={!!busy}
                      onClick={() => choose(p.presetId)}
                    >
                      <Icon />
                      {p.label}
                    </button>
                  );
                })}
              </div>
              <p className="subinfo rail-note">Selecting a case starts a new sample history.</p>
            </section>
            {!offline ? (
              <section className="queues">
                <h2>Jira queues</h2>
                {(['BLOCKED', 'STALE', 'CLEAR'] as const).map((gate) => (
                  <button
                    key={gate}
                    disabled={!!busy}
                    className="nav-item"
                    onClick={() =>
                      void run('Opening search', () =>
                        openJira('/issues/?jql=' + encodeURIComponent(RELEASE_GATE_JQL[gate])),
                      )
                    }
                  >
                    {gate === 'BLOCKED' ? (
                      <CircleSlash />
                    ) : gate === 'STALE' ? (
                      <Clock3 />
                    ) : (
                      <CheckCircle2 />
                    )}
                    <span>{gate[0] + gate.slice(1).toLowerCase()}</span>
                    <ArrowUpRight />
                  </button>
                ))}
              </section>
            ) : (
              <section className="offline-note">
                <h2>About this replay</h2>
                <p>Try a different time and inspect the readings. Changes stay in this tab.</p>
                <p>Install in Jira for live tickets, workflow rules and Rovo.</p>
              </section>
            )}
          </aside>
        )}
        <main ref={top} aria-busy={!!busy} className="main">
          {busy && (
            <div className="progress row" role="status">
              <LoaderCircle className="spin" />
              {busy}…
            </div>
          )}
          {message && (
            <div
              className={'notice row banner' + (message.error ? ' caution' : '')}
              role={message.error ? 'alert' : 'status'}
            >
              {message.error ? <TriangleAlert /> : <CheckCircle2 />}
              <span>{message.text}</span>
              <button
                className="icon-button"
                aria-label="Dismiss message"
                onClick={() => setMessage(null)}
              >
                <X />
              </button>
            </div>
          )}
          {view.pending && (
            <WorkOrder
              issue={view.pending}
              context={view.source}
              busy={!!busy}
              onReload={() => lookup(view.pending!.key)}
              onOpen={() => openTicket(view.pending!.key)}
              onVerify={(fp) =>
                void run('Verifying Jira evidence', async () => {
                  const saved = await bindIssue(view.pending!.id, fp);
                  show(reviewView(saved.record, saved.dependencyContext));
                  setMessage({ text: 'Revision 1 saved from Jira evidence.' });
                })
              }
            />
          )}
          {r && (
            <ReviewWorkbench
              key={r.reviewId + r.updatedAtIso + r.sourceState}
              record={r}
              deps={view.deps}
              busy={!!busy}
              onTicket={openTicket}
              onReset={choose}
              onSave={(input) =>
                void run('Saving sample', async () => {
                  const result = await updateSample(input, r);
                  show(reviewView(result));
                  setMessage({
                    text:
                      'Sample revision ' +
                      result.revisions[0].revisionNumber +
                      ' saved. ' +
                      result.latestEvaluation.changedIntervalCount +
                      ' readings changed.',
                  });
                })
              }
              onRecheck={() =>
                void run('Re-reading Jira evidence', async () => {
                  const saved = await recheckIssue(r.jiraIssueId!);
                  show(reviewView(saved.record, saved.dependencyContext));
                  setMessage({ text: saved.reverifyNote || 'Re-verified against Jira.' });
                })
              }
              onComment={() =>
                void run('Posting evidence', async () => {
                  const saved = await postComment(r.jiraIssueId!);
                  show(reviewView(saved.record, view.deps));
                  setMessage({ text: 'Evidence posted to ' + r.jiraIssueKey + '.' });
                })
              }
            />
          )}
        </main>
      </div>
    </div>
  );
}
