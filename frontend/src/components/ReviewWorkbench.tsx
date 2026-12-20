import { useState, useMemo } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  CalendarClock,
  Check,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  FlaskConical,
  FileInput,
  History,
  MessageSquare,
  RotateCcw,
  Undo2,
  TriangleAlert,
} from 'lucide-react';
import {
  energyBasis,
  energyNote,
  evaluateMeterChange,
  type MeterEvaluationInput as Input,
} from '../../../src/domain/meterReplayEngine';
import { SAMPLE_PRESETS } from '../../../src/domain/sampleData';
import { computeReleaseGate } from '../../../src/domain/releaseGate';
import { parseStrictIsoWithOffset } from '../../../src/domain/timestamp';
import type { StoredReviewRecord, DependencyContextReport } from '../types';
import {
  title,
  diagnosis,
  time,
  date,
  offsetOf,
  zoneLabel,
  zoned,
  gateOf,
  kwh,
  verdict,
} from '../display';
import { ReplayTimeline } from './ReplayTimeline';
import { StatusPill } from './StatusPill';
import { CopyEvidence, Evidence } from './Evidence';
import { SandboxEditor } from './SandboxEditor';

interface Props {
  record: StoredReviewRecord;
  deps: DependencyContextReport | null;
  busy: boolean;
  onSave: (i: Input) => void;
  onReset: (id: string) => void;
  onRecheck: () => void;
  onComment: () => void;
  onTicket: (key: string) => void;
}
export function ReviewWorkbench({
  record: r,
  deps,
  busy,
  onSave,
  onReset,
  onRecheck,
  onComment,
  onTicket,
}: Props) {
  const [draft, setDraft] = useState<Input | null>(null);
  const [editor, setEditor] = useState(false);
  const [custom, setCustom] = useState(false);
  const [customError, setCustomError] = useState('');
  const [confirm, setConfirm] = useState(false);
  const sample = r.kind === 'SAMPLE_SANDBOX';
  const stale = gateOf(r) === 'STALE';
  const preset = SAMPLE_PRESETS.find((p) => p.input.reviewId === r.reviewId);
  const input = draft || r.input;
  const zone = offsetOf(input);
  const ev = useMemo(
    () => (draft ? evaluateMeterChange(draft, r.latestEvaluation) : r.latestEvaluation),
    [draft, r],
  );
  const preview = !!draft && ev.inputDigest !== r.latestEvaluation.inputDigest;
  const gate = preview
    ? computeReleaseGate({ status: ev.status, sourceState: 'SAMPLE_SANDBOX' })
    : gateOf(r);
  const basis = energyBasis(ev);
  const a = Date.parse(input.authorizedCutoverIso || '');
  const b = Date.parse(input.proposedCutoverIso || '');
  const base = Date.parse(r.input.proposedCutoverIso || '');
  const minutes = ev.coverage?.minutes || 5;
  const step = minutes * 60000;
  const midpoint = a + Math.round((base - a) / (step * 2)) * step;
  const showMid =
    Number.isFinite(midpoint) && midpoint !== a && midpoint !== base && !r.input.proposedSegments?.length;
  const meter = input.nmiOrMeterId.split(' / ');
  const revision = r.revisions[0]?.revisionNumber || 1;
  const missingPreset =
    sample &&
    r.reviewId === 'SAMPLE-GAP-9120' &&
    input.intervals === r.input.intervals &&
    r.revisions.length === 1;
  const issueLabel = r.jiraIssueKey || r.reviewId;
  function tryAt(stamp: string) {
    const next = { ...input, proposedCutoverIso: stamp, proposedSegments: undefined };
    setDraft(next);
    setCustom(false);
    setConfirm(false);
    setCustomError('');
  }
  const window = ev.coverage;
  const issues = ev.findings.filter((f) => f.code !== 'REGISTER_MISASSIGNMENT');
  return (
    <article className="workbench">
      <div className="row head title-row">
        <div className="row identity">
          {sample ? (
            <span className="eyebrow">{issueLabel}</span>
          ) : (
            <button className="text-button" onClick={() => onTicket(issueLabel)}>
              {issueLabel}
              <ArrowUpRight />
            </button>
          )}
          <span className="revision">Revision {revision}</span>
          {!sample && <span className="revision">{r.jiraIssueStatus}</span>}
        </div>
        {sample ? (
          <div className="row small-actions">
            <button className="text-button" onClick={() => setEditor(!editor)} disabled={busy}>
              <FileInput />
              {editor ? 'Close editor' : 'Edit sample'}
            </button>
            <button
              className="text-button"
              disabled={busy}
              onClick={() => onReset(preset?.presetId || 'cutover-offset-6')}
            >
              <RotateCcw />
              Reset
            </button>
          </div>
        ) : (
          <div className="row small-actions">
            <button className={stale ? 'primary' : ''} disabled={busy} onClick={onRecheck}>
              <History />
              Re-verify against Jira
            </button>
            <button
              className="icon-button"
              aria-label="Post saved evidence to Jira"
              title="Post saved evidence"
              onClick={() => setConfirm(!confirm)}
              disabled={busy || stale || preview}
            >
              <MessageSquare />
            </button>
          </div>
        )}
      </div>
      {!sample && <h2 className="issue-title">{r.jiraIssueSummary}</h2>}
      {confirm && !preview && !stale && (
        <div className="notice">
          <p>
            Post revision {revision} as a Jira comment on {issueLabel}? People who can read the comment
            will see the meter ID, timestamps and findings.
          </p>
          <div className="row">
            <button
              disabled={busy}
              className="primary"
              onClick={() => {
                setConfirm(false);
                onComment();
              }}
            >
              Post evidence
            </button>
            <button onClick={() => setConfirm(false)}>Cancel</button>
          </div>
        </div>
      )}
      {r.indexWarning && (
        <p role="alert" className="notice caution">
          {r.indexWarning}
        </p>
      )}
      {stale && (
        <div className="notice caution">
          <b>Stale verification · release on hold</b>
          <p>
            {r.staleReason || 'The work order has changed.'} The figures below use the prior snapshot.
            Re-verify against Jira.
          </p>
        </div>
      )}
      {editor && sample && (
        <SandboxEditor
          input={input}
          onPreview={(i) => {
            setDraft(i);
            setEditor(false);
          }}
          close={() => setEditor(false)}
        />
      )}
      {preview && (
        <div className="preview-hint row">
          <FlaskConical />
          <span>
            <b>What-if preview</b> · Saved {sample ? 'sample' : 'Jira gate'} remains{' '}
            {gateOf(r).toLowerCase()}.
          </span>
          <button className="text-button" onClick={() => setDraft(null)}>
            <Undo2 />
            Discard
          </button>
        </div>
      )}
      <section className="outcome" aria-label="Review decision" aria-live="polite">
        <div className="headline">
          <div className="row status-line">
            <StatusPill gate={gate} preview={preview} />
            <span>
              {stale && !preview ? 'Previous result · ' : ''}
              {verdict(ev.status)}
            </span>
            {basis === 'PARTIAL' && <strong>Partial data</strong>}
          </div>
          <h1>{title(ev)}</h1>
          <p>{diagnosis(ev)}</p>
        </div>
        <div className="balance">
          <span>
            {basis === 'UNKNOWN'
              ? 'Energy at risk'
              : basis === 'PARTIAL'
                ? 'Observed difference'
                : 'Total difference'}
          </span>
          <b className="mono">{basis === 'UNKNOWN' ? 'Unknown' : kwh(ev.totalEnergyDeltaWh)}</b>
          <small>
            {basis === 'UNKNOWN'
              ? 'Incomplete evidence'
              : ev.totalEnergyDeltaWh === 0
                ? kwh(ev.totalAuthorizedWh) + ' on each side'
                : 'Review register totals'}
          </small>
        </div>
      </section>
      <div className="row metadata">
        <strong>{meter.at(-1) || 'Meter ID missing'}</strong>
        {meter.length > 1 && <span>{meter[0]}</span>}
        <span>
          {date(
            input.expectedWindow?.startIso ||
              input.intervals[0]?.intervalStartIso ||
              input.authorizedCutoverIso,
            zone,
          )}
        </span>
        <span>
          {window?.basis === 'declared' && window.expected && window.missing !== null
            ? window.present + '/' + window.expected
            : ev.totalIntervalCount}{' '}
          readings{window?.basis === 'observed' ? ' · observed span' : ''}
        </span>
        {input.channel && (
          <span>
            NEM12 · {input.channel.suffix} · quality {input.channel.quality}
          </span>
        )}
      </div>
      <ReplayTimeline key={ev.inputDigest} input={input} result={ev} />
      <section className="whatif" aria-label="What-if simulation">
        <div className="row controls">
          <span className="try-label">
            <CalendarClock /> Try a cutover
          </span>
          <div className="row stepper">
            <button
              aria-label={'Move ' + minutes + ' minutes earlier'}
              disabled={!Number.isFinite(b) || busy}
              onClick={() => tryAt(zoned(b - step, zone))}
            >
              <ChevronLeft />
            </button>
            <button
              className="mono clock"
              onClick={() => setCustom(!custom)}
              aria-expanded={custom}
              aria-label="Enter a proposed timestamp"
            >
              {time(b, zone)}
            </button>
            <button
              aria-label={'Move ' + minutes + ' minutes later'}
              disabled={!Number.isFinite(b) || busy}
              onClick={() => tryAt(zoned(b + step, zone))}
            >
              <ChevronRight />
            </button>
          </div>
          {showMid && (
            <button
              className="choice"
              aria-pressed={midpoint === b}
              onClick={() => tryAt(zoned(midpoint, zone))}
            >
              {time(midpoint, zone)}
            </button>
          )}
          {Number.isFinite(a) && (
            <button
              className="choice"
              aria-pressed={b === a && !input.proposedSegments?.length}
              onClick={() => tryAt(input.authorizedCutoverIso!)}
            >
              Match {time(a, zone)}
            </button>
          )}
          {missingPreset && !!window?.missing && (
            <button
              className="choice"
              onClick={() => {
                const full = SAMPLE_PRESETS.find((p) => p.presetId === 'field-ticket')!;
                setDraft({ ...input, intervals: full.input.intervals });
              }}
            >
              Restore 4 readings
            </button>
          )}
          {preview && sample && (
            <button className="primary" disabled={busy} onClick={() => onSave(input)}>
              <Check />
              Save sample revision
            </button>
          )}
        </div>
        {custom && (
          <form
            className="row custom-time"
            onSubmit={(e) => {
              e.preventDefault();
              const text = String(new FormData(e.currentTarget).get('time') || '');
              const parsed = parseStrictIsoWithOffset(text);
              if (!parsed.ok) {
                setCustomError(parsed.reason);
                return;
              }
              tryAt(parsed.rawTrimmed);
            }}
          >
            <label>
              Proposed ISO timestamp
              <input
                type="text"
                name="time"
                maxLength={36}
                defaultValue={input.proposedCutoverIso || ''}
              />
            </label>
            <button>Preview</button>
            {customError && <span role="alert">{customError}</span>}
          </form>
        )}
        {preview ? (
          <small className="trial-result">
            <strong>
              Preview · {title(ev)}
              {basis === 'PARTIAL' ? ' · Partial data' : ''}
            </strong>
            {sample
              ? 'Save to compare revisions.'
              : 'Jira stays ' + gateOf(r).toLowerCase() + '. Edit the work order and re-verify.'}
          </small>
        ) : (
          <small>
            Step by {minutes} minutes or select the time to enter an ISO timestamp. Displayed in{' '}
            {zoneLabel(zone)}.
          </small>
        )}
      </section>
      {issues.length > 0 && (
        <div className="checks">
          {issues.slice(0, 3).map((f, i) => (
            <p key={i}>
              <TriangleAlert />
              {f.code === 'INCOMPLETE_READ_WINDOW' && window?.gaps.length
                ? 'Request ' +
                  window.gaps
                    .slice(0, 3)
                    .map((g) => time(g.start, zone) + '–' + time(g.end, zone))
                    .join(', ') +
                  ' ' +
                  zoneLabel(zone) +
                  (window.gaps.length > 3
                    ? ' and the remaining missing slots.'
                    : '. The end time is exclusive.')
                : f.message}
            </p>
          ))}
          {issues.length > 3 && (
            <small>{issues.length - 3} additional findings. Inspect the interval table below.</small>
          )}
        </div>
      )}
      {r.revisions[0]?.inputChangesFromJira?.map((change) => (
        <div className="change" key={change.field}>
          <b>{change.label}</b>
          <div className="row">
            {change.from}
            <ArrowRight />
            {change.to}
          </div>
        </div>
      ))}
      {!sample && r.sourceFile && (
        <p className="file-ref">
          <ClipboardCheck />
          {r.sourceFile} · saved {date(r.updatedAtIso)} at {time(r.updatedAtIso)} UTC
        </p>
      )}
      <Evidence record={r} result={ev} input={input} deps={deps} preview={preview} />
      <footer className="row head review-footer">
        <div>
          <b>{preview ? 'Saved evidence · revision ' + revision : energyNote(ev)}</b>
          <small>
            {preview
              ? sample
                ? 'Discard or save this preview to return to saved evidence.'
                : 'Discard the preview to return to the saved evidence.'
              : 'Input SHA-256 · ' + ev.inputDigest.slice(0, 16) + '…'}
          </small>
        </div>
        {!preview && <CopyEvidence record={r} />}
      </footer>
      {sample && r.reviewId === 'SAMPLE-STEEL' && (
        <p className="attribution">
          Example energy adapted from V E, S., Shin, C., &amp; Cho, Y. (2021), Steel Industry Energy
          Consumption, UCI, doi:10.24432/C52G8C, CC BY 4.0. Timestamps, NMI, quality labels and faults are
          simulated.
        </p>
      )}
    </article>
  );
}
