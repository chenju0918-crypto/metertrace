import { useState } from 'react';
import { Check, Copy, Download, ExternalLink, History, ListChecks, Rows3, Scale } from 'lucide-react';
import type { StoredReviewRecord, DependencyContextReport } from '../types';
import type {
  MeterEvaluationInput as Input,
  MeterEvaluationResult as Evaluation,
} from '../../../src/domain/meterReplayEngine';
import { energyBasis, energyNote } from '../../../src/domain/meterReplayEngine';
import {
  date,
  kwh,
  offsetOf,
  readable,
  receipt,
  signed,
  time,
  verdict,
  wh,
  zoneLabel,
  zoned,
} from '../display';
import { openJira } from '../api/forgeClient';

export function CopyEvidence({ record }: { record: StoredReviewRecord }) {
  const [state, setState] = useState<'ready' | 'ok' | 'manual'>('ready');
  const content = receipt(record);
  async function copy() {
    try {
      await navigator.clipboard.writeText(content);
      setState('ok');
      window.setTimeout(() => setState('ready'), 2200);
    } catch {
      setState('manual');
    }
  }
  function download() {
    const url = URL.createObjectURL(new Blob([content + '\n'], { type: 'text/plain;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download =
      'MeterTrace-' +
      (record.jiraIssueKey || record.reviewId) +
      '-r' +
      (record.revisions[0]?.revisionNumber || 1) +
      '.txt';
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 3000);
  }
  return (
    <div className="evidence-actions">
      <div className="row">
        <button onClick={copy} aria-live="polite">
          {state === 'ok' ? <Check /> : <Copy />}
          {state === 'ok' ? 'Copied' : 'Copy evidence'}
        </button>
        <button
          onClick={download}
          className="icon-button"
          aria-label="Download saved evidence as text"
          title="Download saved evidence"
        >
          <Download />
        </button>
      </div>
      {state === 'manual' && (
        <div className="manual-copy">
          <label>
            Copy the saved review below
            <textarea rows={5} readOnly value={content} onFocus={(e) => e.target.select()} />
          </label>
          <button onClick={() => setState('ready')}>Close</button>
        </div>
      )}
    </div>
  );
}

interface Props {
  result: Evaluation;
  input: Input;
  record: StoredReviewRecord;
  deps: DependencyContextReport | null;
  preview: boolean;
}

function IntervalTable({ result: ev, input }: Props) {
  const zone = offsetOf(input);
  const all = ev.rows.map((row, i) => ({ row, ms: row.intervalStartUtcMs, key: 'row' + i }));
  const gaps = (ev.coverage?.gaps || []).flatMap((g) =>
    Array.from({ length: g.count }, (_, i) => ({
      row: null,
      ms: g.start + i * (ev.coverage?.minutes || 5) * 60000,
      key: 'gap' + g.start + '-' + i,
    })),
  );
  const ordered = [...all, ...gaps].sort((a, b) => a.ms - b.ms);
  const faults = ordered.filter((s) => s.row?.status !== 'MATCHED');
  const changed = ordered.filter(
    (s) => s.row && !['NONE', 'UNCHANGED'].includes(s.row.changeSincePreviousRun),
  );
  const [filter, setFilter] = useState(faults.length ? 'Exceptions' : changed.length ? 'Changed' : 'All');
  const rows = filter === 'All' ? ordered : filter === 'Changed' ? changed : faults;
  const multiDay =
    zoned(ordered[0]?.ms, zone).slice(0, 10) !== zoned(ordered.at(-1)?.ms || 0, zone).slice(0, 10);
  return (
    <>
      <div className="row head table-options">
        <div className="row group" role="group" aria-label="Filter readings">
          {(
            [
              ['Exceptions', faults.length],
              ['Changed', changed.length],
              ['All', ordered.length],
            ] as const
          ).map(([name, count]) => (
            <button key={name} aria-pressed={filter === name} onClick={() => setFilter(name)}>
              {name} <b>{count}</b>
            </button>
          ))}
        </div>
        <span>
          {ev.removedIntervalCount ? ev.removedIntervalCount + ' removed · ' : ''}Starts in{' '}
          {zoneLabel(zone)}
        </span>
      </div>
      {rows.length ? (
        <div className="table-scroll" tabIndex={0} role="region" aria-label="Interval evidence table">
          <table>
            <thead>
              <tr>
                <th>Start</th>
                <th className="numeric">Energy</th>
                <th>Authorized</th>
                <th>Proposed</th>
                <th>Result</th>
                <th>Since last run</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ row: r, ms, key }) => (
                <tr key={key}>
                  <td className="mono" title={r?.intervalStartIso || zoned(ms, zone)}>
                    {multiDay ? zoned(ms, zone).slice(5, 10) + ' ' : ''}
                    {time(ms, zone)}
                  </td>
                  <td className="numeric mono">{r ? wh(r.wh) : 'Unknown'}</td>
                  <td>{r?.authorizedRegisterId || '—'}</td>
                  <td>{r?.proposedRegisterId || '—'}</td>
                  <td>
                    <span className={'read-status ' + (r?.status.toLowerCase() || 'missing')}>
                      {r ? readable(r.status) : 'Missing'}
                    </span>
                  </td>
                  <td>
                    {!r || r.changeSincePreviousRun === 'NONE' ? '—' : readable(r.changeSincePreviousRun)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="empty">
          {filter === 'All'
            ? 'No interval evidence available.'
            : 'No ' + filter.toLowerCase() + ' readings in this view.'}
        </p>
      )}
    </>
  );
}

function Totals({ result: ev }: Props) {
  return (
    <>
      <p>{energyNote(ev)}</p>
      {energyBasis(ev) !== 'UNKNOWN' && (
        <div className="table-scroll" role="region" aria-label="Register balances" tabIndex={0}>
          <table>
            <thead>
              <tr>
                <th>Register</th>
                <th className="numeric">Authorized</th>
                <th className="numeric">Proposed</th>
                <th className="numeric">Difference</th>
              </tr>
            </thead>
            <tbody>
              {ev.registerSummaries.map((r) => (
                <tr key={r.registerId}>
                  <td>{r.registerId}</td>
                  <td className="numeric mono">{kwh(r.authorizedWh)}</td>
                  <td className="numeric mono">{kwh(r.proposedWh)}</td>
                  <td className={'numeric mono ' + (r.deltaWh ? 'emphasis' : '')}>{signed(r.deltaWh)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th>Total</th>
                <th className="numeric mono">{kwh(ev.totalAuthorizedWh)}</th>
                <th className="numeric mono">{kwh(ev.totalProposedWh)}</th>
                <th className="numeric mono">{signed(ev.totalEnergyDeltaWh)}</th>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
      <p className="subinfo">
        Differences are proposed minus authorized. Each disputed reading counts once, even when the
        register differences cancel.
      </p>
    </>
  );
}

function HistoryList({ record }: Props) {
  return (
    <ol className="revisions">
      {record.revisions.map((r) => (
        <li key={r.revisionNumber}>
          <div className="row">
            <b>Revision {r.revisionNumber}</b>
            <span className="mono">
              {date(r.evaluatedAtIso)} · {time(r.evaluatedAtIso)} UTC
            </span>
            <strong>{verdict(r.status)}</strong>
          </div>
          <p>{r.summaryHeadline}</p>
          {(r.inputChangesFromJira || []).map((c) => (
            <div key={c.field} className="change">
              <b>{c.label}</b>
              <br />
              {c.from} → {c.to}
              <br />
              <small>{c.evidence}</small>
            </div>
          ))}
          <small className="mono">SHA-256 {r.inputDigest}</small>
        </li>
      ))}
    </ol>
  );
}

function Sources({ record, deps, result: ev, input, preview }: Props) {
  const window = input.expectedWindow;
  const c = input.channel;
  const [error, setError] = useState('');
  const entries = [
    ['Meter / NMI', input.nmiOrMeterId],
    ['Registers', input.oldRegisterId + ' → ' + input.newRegisterId],
    ['Authorized', input.authorizedCutoverIso],
    ['Proposed', input.proposedSegments?.length ? 'Explicit schedule' : input.proposedCutoverIso],
    [
      'File',
      record.sourceFile ||
        (c
          ? 'NEM12 sample'
          : record.kind === 'SAMPLE_SANDBOX'
            ? 'Sandbox readings'
            : 'No recorded filename'),
    ],
    [
      'Coverage',
      window
        ? window.startIso + ' to ' + window.endIso + ' every ' + window.minutes + ' min'
        : energyNote(ev),
    ],
    ['Input SHA-256', ev.inputDigest],
    ['Rules', ev.policyVersion],
  ];
  if (record.sourceMaterialFingerprint)
    entries.push(['Jira fingerprint', record.sourceMaterialFingerprint]);
  if (c)
    entries.push([
      'NEM12',
      c.nmi +
        ' · ' +
        c.suffix +
        ' · register ' +
        c.register +
        ' · serial ' +
        c.meterSerial +
        ' · quality ' +
        c.quality +
        ' · ' +
        c.unit,
    ]);
  return (
    <>
      {preview && (
        <p className="notice caution">
          Preview values and digest are local. The Jira fingerprint belongs to the saved record.
        </p>
      )}
      <dl className="facts">
        {entries.map(([key, value]) => (
          <div key={key}>
            <dt>{key}</dt>
            <dd>{value || 'Missing'}</dd>
          </div>
        ))}
      </dl>
      {deps && (
        <section className="deps">
          <h3>Linked work items</h3>
          <p>{deps.note}</p>
          {deps.dependencies.map((d, i) => (
            <p key={i}>
              <button
                className="text-button"
                onClick={() =>
                  openJira('/browse/' + d.issueKey).catch(() =>
                    setError('Open ' + d.issueKey + ' directly in Jira.'),
                  )
                }
              >
                {d.issueKey}
                <ExternalLink />
              </button>{' '}
              {d.relationship} · {d.summary} · {d.statusName}
            </p>
          ))}
          {error && <p role="alert">{error}</p>}
        </section>
      )}
    </>
  );
}

export function Evidence(props: Props) {
  const [tab, setTab] = useState('Readings');
  const sections = [
    { name: 'Readings', Icon: Rows3, Panel: IntervalTable },
    { name: 'Registers', Icon: Scale, Panel: Totals },
    { name: 'History', Icon: History, Panel: HistoryList },
    { name: 'Source', Icon: ListChecks, Panel: Sources },
  ];
  const Panel = sections.find((s) => s.name === tab)!.Panel;
  return (
    <section className="evidence" aria-label="Verification evidence">
      <div role="group" aria-label="Evidence views" className="tabs row">
        {sections.map(({ name, Icon }) => (
          <button key={name} aria-pressed={tab === name} onClick={() => setTab(name)}>
            <Icon />
            {name}
          </button>
        ))}
      </div>
      <Panel key={props.result.inputDigest} {...props} />
    </section>
  );
}
