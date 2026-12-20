import { decisionBrief } from '../../../src/domain/decisionBrief';
import { useState, type CSSProperties, type KeyboardEvent } from 'react';
import { ChevronLeft, ChevronRight, Maximize2, Minimize2 } from 'lucide-react';
import type {
  IntervalComparisonRow as Row,
  MeterEvaluationInput,
  MeterEvaluationResult,
} from '../../../src/domain/meterReplayEngine';
import { offsetOf, time, zoneLabel, wh, readable, zoned } from '../display';

type Slot = { ms: number; row?: Row };
type Props = { input: MeterEvaluationInput; result: MeterEvaluationResult };

function slotsFor(ev: MeterEvaluationResult): Slot[] {
  const c = ev.coverage;
  if (!c?.expected || !c.minutes || c.start === null || c.missing === null || ev.duplicateCount)
    return ev.rows.map((row) => ({ ms: row.intervalStartUtcMs, row }));
  const byTime = new Map(ev.rows.map((r) => [r.intervalStartUtcMs, r]));
  return Array.from({ length: c.expected }, (_, i) => {
    const ms = c.start! + i * c.minutes! * 60000;
    return { ms, row: byTime.get(ms) };
  });
}

function Band({
  slots,
  source,
  oldId,
}: {
  slots: Slot[];
  source: 'authorizedRegisterId' | 'proposedRegisterId';
  oldId: string;
}) {
  const groups: Array<{ id: string; count: number; tone: string }> = [];
  slots.forEach(({ row }) => {
    const register = row?.[source];
    const id = register || (row?.status === 'OVERLAP' ? 'Overlap' : row ? 'Unassigned' : 'Missing');
    const tone = !register ? 'unmapped' : register === oldId ? 'outgoing' : 'incoming';
    const prev = groups.at(-1);
    if (prev && prev.id === id && prev.tone === tone) prev.count++;
    else groups.push({ id, count: 1, tone });
  });
  return (
    <div className="track" aria-hidden="true">
      {groups.map(({ id, count, tone }, i) => (
        <div key={i} className={tone} style={{ width: (count * 100) / slots.length + '%' }} title={id}>
          {count / slots.length >= 0.135 ? <span>{id}</span> : null}
        </div>
      ))}
    </div>
  );
}

export function ReplayTimeline({ input, result: ev }: Props) {
  const all = slotsFor(ev);
  const [selection, setSelection] = useState<number | null>(null);
  const [zoom, setZoom] = useState(false);
  const zone = offsetOf(input);
  const { boundary } = decisionBrief(input, ev);
  if (all.length === 0)
    return <p className="notice caution">No readable intervals. Check the attachment and UTC offsets.</p>;
  const length = all.length;
  const a = Date.parse(input.authorizedCutoverIso || '');
  const b = Date.parse(input.proposedCutoverIso || '');
  const problem = all.findIndex((s) => s.row?.status !== 'MATCHED');
  const focus = Math.max(0, problem === -1 ? all.findIndex((s) => s.ms >= a) : problem);
  const size = Math.min(19, length);
  const start = zoom ? Math.max(0, Math.min(focus - 6, length - size)) : 0;
  const slots = zoom ? all.slice(start, start + size) : all;
  const n = slots.length;
  const index =
    selection !== null && selection >= start && selection < start + n ? selection - start : focus - start;
  const chosen = slots[index] || slots[0];
  const step = (ev.coverage?.minutes || slots[0].row?.durationMinutes || 5) * 60000;
  const stop = slots[n - 1].ms + step;
  const peak = Math.max(1, ...all.map((s) => s.row?.wh || 0));
  const point = (ms: number) => ((ms - slots[0].ms) / (stop - slots[0].ms)) * 100;
  const position = (i: number) => setSelection(Math.max(start, Math.min(start + n - 1, i + start)));
  const nextDay = Math.round(
    (Date.parse(zoned(stop, zone).slice(0, 10)) - Date.parse(zoned(slots[0].ms, zone).slice(0, 10))) /
      86400000,
  );
  const duplicateOrInvalid = Boolean(ev.duplicateCount || ev.coverage?.missing === null);
  function key(e: KeyboardEvent<HTMLDivElement>) {
    const next: Record<string, number> = {
      ArrowRight: index + 1,
      ArrowUp: index + 1,
      ArrowLeft: index - 1,
      ArrowDown: index - 1,
      Home: 0,
      End: n - 1,
      PageDown: index - 5,
      PageUp: index + 5,
    };
    if (Object.hasOwn(next, e.key)) {
      e.preventDefault();
      position(next[e.key]);
    }
  }
  const read = chosen.row;
  const reading = time(chosen.ms, zone) + ' to ' + time(chosen.ms + step, zone) + ' ' + zoneLabel(zone);
  const description = read
    ? wh(read.wh) +
      ', authorized ' +
      (read.authorizedRegisterId || 'unresolved') +
      ', proposed ' +
      (read.proposedRegisterId || 'unresolved') +
      ', ' +
      readable(read.status)
    : 'No reading. Energy unknown.';
  const percent = (i: number) => (100 * i) / n + '%';
  const marker = (stamp: number, css: string) =>
    !duplicateOrInvalid && stamp >= slots[0].ms && stamp < stop ? (
      <span className={'boundary ' + css} style={{ left: point(stamp) + '%' }} />
    ) : null;
  const ticks = [0, Math.floor(n / 4), Math.floor(n / 2), Math.ceil((n * 3) / 4), n].filter(
    (i, k, l) => l.indexOf(i) === k,
  );
  return (
    <section className="replay" aria-label="Interval replay">
      <div className="row head replay-head">
        <div className="row interval-title">
          <h2>Interval replay</h2>
          {boundary && boundary.minutes !== null && boundary.minutes !== 0 && (
            <span className="delay">
              {time(Math.min(a, b), zone)}–{time(Math.max(a, b), zone)} · {Math.abs(boundary.minutes)} min{' '}
              {boundary.direction}
            </span>
          )}
        </div>
        <div className="row subinfo">
          <span>
            {ev.coverage?.minutes ? ev.coverage.minutes + ' min · ' : ''}
            {zoneLabel(zone)}
          </span>
          {length > 30 && (
            <button
              className="text-button"
              onClick={() => {
                setZoom(!zoom);
                setSelection(null);
              }}
            >
              {zoom ? <Minimize2 /> : <Maximize2 />}
              {zoom ? 'Full day' : 'Zoom to cutover'}
            </button>
          )}
        </div>
      </div>
      <div className="plot">
        <div className="ylabels">
          <div>
            <span>Peak read</span>
            <strong>{wh(peak)}</strong>
          </div>
          <div>
            <span>Authorized</span>
            <strong>{time(a, zone)}</strong>
          </div>
          <div>
            <span>Proposed</span>
            <strong>{input.proposedSegments?.length ? 'Schedule' : time(b, zone)}</strong>
          </div>
        </div>
        <div
          className="timeline"
          role="slider"
          aria-label="Inspect interval, use left and right arrows"
          aria-valuemin={1}
          aria-valuemax={n}
          aria-valuenow={index + 1}
          aria-valuetext={reading + ' ' + description}
          tabIndex={0}
          onKeyDown={key}
          onPointerMove={(e) => {
            if (e.pointerType === 'touch' && e.buttons === 0) return;
            const rect = e.currentTarget.getBoundingClientRect();
            position(Math.floor((n * (e.clientX - rect.left)) / rect.width));
          }}
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            position(Math.floor((n * (e.clientX - rect.left)) / rect.width));
          }}
        >
          <div
            className="bars"
            aria-hidden="true"
            style={
              { '--spacing': n > 140 ? '0px' : n > 56 ? '1px' : n > 30 ? '2px' : '4px' } as CSSProperties
            }
          >
            {slots.map(({ row }, i) => (
              <div key={i} className={'slot ' + (row?.status.toLowerCase() || 'missing')}>
                {row && <i style={{ height: (row.wh / peak) * 91 + '%' }} />}
              </div>
            ))}
          </div>
          <Band slots={slots} source="authorizedRegisterId" oldId={input.oldRegisterId} />
          <Band slots={slots} source="proposedRegisterId" oldId={input.oldRegisterId} />
          {marker(a, 'auth-line')}
          {!input.proposedSegments?.length && marker(b, 'prop-line')}
          <span
            aria-hidden="true"
            className="selection"
            style={{ left: percent(index), width: percent(1) }}
          />
          <div className="xaxis" aria-hidden="true">
            {ticks.map((i, k) => (
              <span key={k} style={{ left: percent(i) }}>
                {time(i === n ? stop : slots[i].ms, zone)}
                {i === n && nextDay ? ' +' + nextDay + 'd' : ''}
              </span>
            ))}
          </div>
        </div>
      </div>
      <div className="readout" aria-label="Selected reading">
        <div className="row read-buttons">
          <button
            className="icon-button"
            disabled={index === 0}
            onClick={() => position(index - 1)}
            aria-label="Previous reading"
          >
            <ChevronLeft />
          </button>
          <strong className="mono">
            {time(chosen.ms, zone)}–{time(chosen.ms + step, zone)}
          </strong>
          <button
            className="icon-button"
            disabled={index === n - 1}
            onClick={() => position(index + 1)}
            aria-label="Next reading"
          >
            <ChevronRight />
          </button>
        </div>
        <div className="row read-detail">
          {read ? (
            <>
              <b className="mono">{wh(read.wh)}</b>
              <span>
                Authorized <strong>{read.authorizedRegisterId || '—'}</strong>
              </span>
              <span>
                Proposed <strong>{read.proposedRegisterId || '—'}</strong>
              </span>
              <span className={'read-status ' + read.status.toLowerCase()}>{readable(read.status)}</span>
            </>
          ) : (
            <>
              <b className="unknown">Missing reading</b>
              <span>Energy unknown</span>
            </>
          )}
        </div>
      </div>
      <div className="row legend">
        <span>
          <i className="regular" />
          Matched
        </span>
        <span>
          <i className="wrong" />
          Assignment issue
        </span>
        <span>
          <i className="unmapped" />
          Missing or unresolved
        </span>
        <span className="legend-side">
          {duplicateOrInvalid ? 'Rows shown in file time order' : 'Select any interval to inspect'}
        </span>
      </div>
    </section>
  );
}
