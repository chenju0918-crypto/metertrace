import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  adfToPlainText,
  extractWorkOrderContext,
  pickIntervalCsvAttachment,
} from '../src/domain/workOrderExtractor';
import { computeReleaseGate } from '../src/domain/releaseGate';

const GRID1_DESCRIPTION =
  'Authorized field cutover for NMI-4102938471 / MTR-8842. Outgoing register: REG-A1. Incoming register: REG-B2.\n' +
  'Authorized work-order cutover timestamp: 2026-12-10T10:00:00Z.\n' +
  'Proposed standing-data register effective timestamp (MDM change request CR-7731): 2026-12-10T10:30:00Z.\n' +
  'Verify proposed standing-data effective timestamp against 5-minute interval Wh readings before settlement release.';

test('extracts meter, registers and both cutover timestamps with provenance', () => {
  const ctx = extractWorkOrderContext({
    summary: 'Replace interval meter MTR-8842 at Feeder 7 substation',
    descriptionText: GRID1_DESCRIPTION,
  });
  assert.equal(ctx.nmiOrMeterId?.value, 'NMI-4102938471 / MTR-8842');
  assert.equal(ctx.oldRegisterId?.value, 'REG-A1');
  assert.equal(ctx.newRegisterId?.value, 'REG-B2');
  assert.equal(ctx.authorizedCutoverIso?.value, '2026-12-10T10:00:00Z');
  assert.equal(ctx.proposedCutoverIso?.value, '2026-12-10T10:30:00Z');
  assert.equal(ctx.authorizedCutoverIso?.source, 'description');
  assert.match(ctx.proposedCutoverIso?.evidence || '', /CR-7731/);
  assert.deepEqual(ctx.missingFields, ['Interval readings CSV attachment']);
});

test('never guesses: a ticket without timestamps reports them as missing', () => {
  const ctx = extractWorkOrderContext({
    summary: 'Swap meter MTR-12 at depot',
    descriptionText: 'Outgoing register: R1. Incoming register: R2. Date to be confirmed with field crew.',
  });
  assert.equal(ctx.authorizedCutoverIso, null);
  assert.equal(ctx.proposedCutoverIso, null);
  assert.equal(ctx.nmiOrMeterId?.source, 'summary');
  assert.ok(ctx.missingFields.includes('Authorized work-order cutover'));
  assert.ok(ctx.missingFields.includes('Proposed register effective time'));
});

test('keeps explicit UTC offsets intact (no silent timezone conversion)', () => {
  const ctx = extractWorkOrderContext({
    summary: '',
    descriptionText: 'Field cutover at 2026-12-10T20:00:00+10:00 per crew log.',
  });
  assert.equal(ctx.authorizedCutoverIso?.value, '2026-12-10T20:00:00+10:00');
});

test('flattens ADF description into plain text lines', () => {
  const adf = {
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'Outgoing register: REG-A1.' }] },
      { type: 'paragraph', content: [{ type: 'text', text: 'Incoming register: REG-B2.' }] },
    ],
  };
  assert.equal(adfToPlainText(adf), 'Outgoing register: REG-A1.\nIncoming register: REG-B2.\n');
});

test('prefers an interval CSV attachment and rejects oversized files', () => {
  const picked = pickIntervalCsvAttachment([
    { id: '1', filename: 'photo.jpg', mimeType: 'image/jpeg', size: 1000 },
    { id: '2', filename: 'notes.txt', mimeType: 'text/plain', size: 100 },
    { id: '3', filename: 'MTR-8842_interval_reads.csv', mimeType: 'text/csv', size: 900 },
  ]);
  assert.deepEqual(picked, { id: '3', filename: 'MTR-8842_interval_reads.csv' });

  const tooBig = pickIntervalCsvAttachment([
    { id: '9', filename: 'interval.csv', mimeType: 'text/csv', size: 10 * 1024 * 1024 },
  ]);
  assert.ok(tooBig && 'skippedReason' in tooBig);
  assert.equal(pickIntervalCsvAttachment([]), null);
});

test('release gate: only a fresh PASSED review is clear for settlement', () => {
  assert.equal(computeReleaseGate({ status: 'PASSED', sourceState: 'FRESH' }), 'CLEAR');
  assert.equal(computeReleaseGate({ status: 'FAILED', sourceState: 'FRESH' }), 'BLOCKED');
  assert.equal(computeReleaseGate({ status: 'INSUFFICIENT_EVIDENCE', sourceState: 'FRESH' }), 'BLOCKED');
  assert.equal(computeReleaseGate({ status: 'PASSED', sourceState: 'STALE_SOURCE_UPDATED' }), 'STALE');
  assert.equal(computeReleaseGate({ status: 'PASSED', sourceState: 'SOURCE_DELETED' }), 'STALE');
});
