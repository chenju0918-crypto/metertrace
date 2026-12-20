import { useState } from 'react';
import { FileUp, Play, X } from 'lucide-react';
import { parseIntervalCsv, formatIntervalsAsCsv } from '../../../src/domain/csvParser';
import type { MeterEvaluationInput } from '../../../src/domain/meterReplayEngine';
import { INDUSTRIAL_STREAM } from '../../../src/domain/industrialProfile';
import { parseStrictIsoWithOffset } from '../../../src/domain/timestamp';

export function SandboxEditor({
  input,
  onPreview,
  close,
}: {
  input: MeterEvaluationInput;
  onPreview: (input: MeterEvaluationInput) => void;
  close: () => void;
}) {
  const [csv, setCsv] = useState(
    input.channel &&
      input.reviewId === 'SAMPLE-STEEL' &&
      formatIntervalsAsCsv(input.intervals) ===
        formatIntervalsAsCsv(parseIntervalCsv(INDUSTRIAL_STREAM).intervals)
      ? INDUSTRIAL_STREAM
      : formatIntervalsAsCsv(input.intervals),
  );
  const [err, setErr] = useState('');
  const fields = [
    { key: 'nmiOrMeterId', label: 'Meter or NMI' },
    { key: 'oldRegisterId', label: 'Outgoing register' },
    { key: 'newRegisterId', label: 'Incoming register' },
    { key: 'authorizedCutoverIso', label: 'Authorized cutover' },
    { key: 'proposedCutoverIso', label: 'Proposed cutover' },
  ] as const;
  return (
    <form
      className="editor"
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        const value = (s: string) => String(data.get(s) || '').trim();
        const parsed = parseIntervalCsv(csv);
        if (!parsed.ok) {
          setErr(parsed.errors.join(' '));
          return;
        }
        const startIso = value('start'),
          endIso = value('end'),
          minutes = Number(value('minutes'));
        const useWindow = Boolean(startIso || endIso || minutes);
        if (
          useWindow &&
          (!parseStrictIsoWithOffset(startIso).ok ||
            !parseStrictIsoWithOffset(endIso).ok ||
            !Number.isInteger(minutes) ||
            minutes < 1)
        ) {
          setErr(
            'Supply both window endpoints with offsets and a whole number of minutes, or leave all three fields empty.',
          );
          return;
        }
        onPreview({
          reviewId: input.reviewId,
          intervals: parsed.intervals,
          channel: parsed.channel,
          nmiOrMeterId: value('nmiOrMeterId'),
          oldRegisterId: value('oldRegisterId'),
          newRegisterId: value('newRegisterId'),
          authorizedCutoverIso: value('authorizedCutoverIso'),
          proposedCutoverIso: value('proposedCutoverIso'),
          expectedWindow: useWindow ? { startIso, endIso, minutes } : undefined,
        });
      }}
    >
      <div className="head row">
        <h2>Try your own readings</h2>
        <button className="icon-button" type="button" aria-label="Close editor" onClick={close}>
          <X />
        </button>
      </div>
      <p className="subinfo">
        Use test data. This builds a two-register sample from the times below. All times need an explicit
        offset, such as 2026-12-10T10:00:00Z.
      </p>
      <div className="fields">
        {fields.map(({ key, label }) => (
          <label key={key}>
            {label}
            <input name={key} type="text" maxLength={100} defaultValue={input[key] || ''} />
          </label>
        ))}
      </div>
      <fieldset>
        <legend>Expected export window · optional</legend>
        <div className="fields">
          <label>
            Start, inclusive
            <input name="start" maxLength={32} defaultValue={input.expectedWindow?.startIso} />
          </label>
          <label>
            End, exclusive
            <input name="end" maxLength={32} defaultValue={input.expectedWindow?.endIso} />
          </label>
          <label>
            Minutes
            <input
              type="number"
              min={1}
              max={1440}
              name="minutes"
              defaultValue={input.expectedWindow?.minutes}
            />
          </label>
        </div>
      </fieldset>
      <label>
        Interval starts, integer Wh, duration in minutes · up to 288 rows
        <textarea value={csv} onChange={(e) => setCsv(e.target.value)} spellCheck={false} rows={6} />
      </label>
      <label className="upload">
        <FileUp /> Load CSV, TSV or a single NEM12 actual channel
        <input
          type="file"
          accept=".csv,.tsv,.txt,.nem12"
          onChange={async (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            if (file.size > 512 * 1024) {
              setErr('Use a file of at most 512 KB.');
              return;
            }
            try {
              setCsv(await file.text());
              setErr('');
            } catch {
              setErr('Could not read this file. Paste the contents above.');
            }
          }}
        />
      </label>
      <small>
        In a two-column file, omitted duration means 5 minutes. NEM12 uses UTC+10 and must carry quality A
        for the full day.
      </small>
      {err && (
        <p role="alert" className="notice caution">
          {err}
        </p>
      )}
      <div className="row">
        <button className="primary" type="submit">
          <Play />
          Preview readings
        </button>
        <button type="button" onClick={close}>
          Cancel
        </button>
      </div>
    </form>
  );
}
