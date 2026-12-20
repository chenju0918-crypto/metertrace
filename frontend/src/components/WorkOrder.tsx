import { Check, ExternalLink, FileCheck2, RefreshCw, SearchCheck, TriangleAlert } from 'lucide-react';
import type { JiraIssueSnapshot, WorkOrderExtraction } from '../types';
import { inputFromWorkOrder } from '../../../src/domain/workOrderInput';

interface Props {
  issue: JiraIssueSnapshot;
  context: WorkOrderExtraction | null;
  busy: boolean;
  onReload: () => void;
  onVerify: (fp: string) => void;
  onOpen: () => void;
}
export function WorkOrder({ issue, context: c, busy, onReload, onVerify, onOpen }: Props) {
  const preview = c ? inputFromWorkOrder(c, 'JIRA-' + issue.id) : null;
  const fields = c
    ? ([
        ['Meter / NMI', c.nmiOrMeterId],
        ['Outgoing register', c.oldRegisterId],
        ['Incoming register', c.newRegisterId],
        ['Authorized cutover', c.authorizedCutoverIso],
        ['Proposed effective time', c.proposedCutoverIso],
      ] as const)
    : [];
  const changed =
    !!c && !!issue.materialFingerprint && c.materialFingerprint !== issue.materialFingerprint;
  const problem = changed
    ? 'The work order changed while opening. Reload to see the new evidence.'
    : !c?.materialFingerprint
      ? 'The complete work order could not be read. Check Jira access and reload.'
      : preview && !preview.ok
        ? preview.error
        : '';
  return (
    <article className="work-order">
      <div className="row head">
        <button className="text-button" onClick={onOpen}>
          {issue.key}
          <ExternalLink />
        </button>
        <button onClick={onReload} disabled={busy}>
          <RefreshCw />
          Reload evidence
        </button>
      </div>
      <h1>{issue.summary}</h1>
      <p>
        Check the extracted fields below. Correct the source in Jira before verifying. Only Jira editors
        can save this review.
      </p>
      {problem && (
        <p role="alert" className="notice caution">
          {problem}
        </p>
      )}
      {c && (
        <>
          <h2>
            <SearchCheck />
            Work order evidence
          </h2>
          <dl className="facts from-ticket">
            {fields.map(([label, field]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>
                  {field ? (
                    <>
                      <strong>{field.value}</strong>
                      <small>
                        {field.source} · {field.evidence}
                      </small>
                    </>
                  ) : (
                    <span className="unknown">Missing</span>
                  )}
                </dd>
              </div>
            ))}
            <div>
              <dt>Reading window</dt>
              <dd>
                {c.windowEvidence ||
                  'Observed span only. Add an expected window to detect clipped edges.'}
              </dd>
            </div>
            <div>
              <dt>Interval file</dt>
              <dd>
                <b>{c.intervalsCsv?.filename || 'No interval export'}</b>
                <small>
                  {preview?.ok && c.intervalsCsv
                    ? preview.input.intervals.length +
                      ' readings · ' +
                      (preview.input.channel?.format || 'CSV / TSV')
                    : c.attachmentNote}
                </small>
              </dd>
            </div>
          </dl>
          {c.missingFields.length > 0 ? (
            <div className="notice caution">
              <b>
                <TriangleAlert />
                This review will stay blocked
              </b>
              <p>
                Restore {c.missingFields.join(', ')} in Jira. You can save an incomplete review to flag
                the issue.
              </p>
            </div>
          ) : (
            !problem && (
              <p className="ready">
                <Check />
                Fields and interval file found. Verification will re-read the ticket.
              </p>
            )
          )}
        </>
      )}
      <div className="row">
        <button
          disabled={busy || !!problem || !c?.materialFingerprint}
          className="primary"
          onClick={() => c?.materialFingerprint && onVerify(c.materialFingerprint)}
        >
          <FileCheck2 />
          Verify Jira evidence
        </button>
        <button onClick={onOpen}>
          Open in Jira
          <ExternalLink />
        </button>
      </div>
      <details className="template">
        <summary>Work order format</summary>
        <p>
          Use one clear value per field. Attach one CSV with interval_start,wh,duration_minutes or one
          actual-read NEM12 channel.
        </p>
        <pre>
          {'NMI 4102938471\\nOutgoing register: REG-A1\\nIncoming register: REG-B2\\nAuthorized cutover: 2026-12-10T10:00:00Z\\nProposed effective time: 2026-12-10T10:30:00Z\\nExpected window: 2026-12-10T09:30:00Z to 2026-12-10T11:30:00Z every 5 min'.replaceAll(
            '\\n',
            '\n',
          )}
        </pre>
      </details>
    </article>
  );
}
