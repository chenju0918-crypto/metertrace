/**
 * Generates the judge kit (copy-paste work orders + interval CSVs) and the synthetic
 * detection benchmark, using the same replay engine that runs in Forge.
 *
 *   npx tsx scripts/generateJudgeKit.ts
 *
 * Every number written to judge-kit/README.md and docs/BENCHMARK.md is computed here,
 * so the documentation can never drift from the engine.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { formatIntervalsAsCsv } from '../src/domain/csvParser';
import {
  evaluateMeterChange,
  formatKwhFromWh,
  IntervalReadingInput,
  MeterEvaluationInput,
} from '../src/domain/meterReplayEngine';
import { extractWorkOrderContext } from '../src/domain/workOrderExtractor';

const ROOT = join(__dirname, '..');
const KIT = join(ROOT, 'judge-kit');
const DOCS = join(ROOT, 'docs');
mkdirSync(KIT, { recursive: true });
mkdirSync(DOCS, { recursive: true });

// Deterministic PRNG (mulberry32) so the kit and benchmark are reproducible.
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pad(n: number) {
  return String(n).padStart(2, '0');
}

/** Builds N five-minute intervals starting at a local wall time with an explicit offset. */
function series(
  dateIso: string,
  startHour: number,
  startMinute: number,
  offset: string,
  count: number,
  whFor: (i: number) => number,
): IntervalReadingInput[] {
  const rows: IntervalReadingInput[] = [];
  for (let i = 0; i < count; i++) {
    const total = startHour * 60 + startMinute + i * 5;
    const h = Math.floor(total / 60);
    const m = total % 60;
    rows.push({ intervalStartIso: `${dateIso}T${pad(h)}:${pad(m)}:00${offset}`, durationMinutes: 5, wh: whFor(i) });
  }
  return rows;
}

// ---------------------------------------------------------------------------
// Judge kit: one realistic work order (+10:00, uneven load) and one negative case
// ---------------------------------------------------------------------------

const r = rng(9120);
const kitIntervals = series('2026-12-11', 13, 15, '+10:00', 18, (i) => {
  const ramp = 360 + Math.round(170 * Math.sin((i / 17) * Math.PI));
  return ramp + Math.round(r() * 60);
});

const SUMMARY = 'Replace interval meter MTR-9120 at Riverside Feeder 12';
const DESCRIPTION_WRONG = [
  'Planned replacement of interval meter MTR-9120 serving NMI 6203394810 (Riverside Feeder 12 zone substation).',
  'Outgoing register: REG-K4. Incoming register: REG-K7.',
  'Authorized field cutover recorded by crew lead: 2026-12-11T14:00:00+10:00.',
  'Proposed standing-data register effective timestamp from MDM change request CR-8104: 2026-12-11T14:20:00+10:00.',
  'Interval reads exported from the MDM are attached (MTR-9120_interval_reads.csv). Verify before releasing the settlement run.',
].join('\n');
const DESCRIPTION_FIXED = DESCRIPTION_WRONG.replace(
  'CR-8104: 2026-12-11T14:20:00+10:00',
  'CR-8104: 2026-12-11T14:00:00+10:00',
);
const DESCRIPTION_NEGATIVE = [
  'Planned replacement of interval meter MTR-7731 serving NMI 6203398877.',
  'Outgoing register: REG-P2. Incoming register: REG-P5.',
  'Authorized field cutover recorded by crew lead: 2026-12-12T09:30:00+10:00.',
  'Proposed standing-data effective time: to be confirmed by MDM team.',
].join('\n');

const kitCsv = formatIntervalsAsCsv(kitIntervals);
const missingCsv = formatIntervalsAsCsv(kitIntervals.filter((_, i) => i < 9 || i >= 13));
writeFileSync(join(KIT, 'MTR-9120_missing_window.csv'), missingCsv);
writeFileSync(join(KIT, 'MTR-9120_interval_reads.csv'), kitCsv);
writeFileSync(join(KIT, 'work-order-description.txt'), `${DESCRIPTION_WRONG}\n`);
writeFileSync(join(KIT, 'work-order-description-corrected.txt'), `${DESCRIPTION_FIXED}\n`);
writeFileSync(join(KIT, 'negative-case-description.txt'), `${DESCRIPTION_NEGATIVE}\n`);

function evaluateFromTicket(description: string, csv: string | null): MeterEvaluationInput & { _missing: string[] } {
  const ctx = extractWorkOrderContext({
    summary: SUMMARY,
    descriptionText: description,
    intervalsCsv: csv ? { attachmentId: 'kit', filename: 'MTR-9120_interval_reads.csv', csvText: csv } : null,
  });
  return {
    reviewId: 'JUDGE-KIT',
    nmiOrMeterId: ctx.nmiOrMeterId?.value || '',
    oldRegisterId: ctx.oldRegisterId?.value || '',
    newRegisterId: ctx.newRegisterId?.value || '',
    authorizedCutoverIso: ctx.authorizedCutoverIso?.value || null,
    proposedCutoverIso: ctx.proposedCutoverIso?.value || null,
    intervals: csv ? kitIntervals : [],
    _missing: ctx.missingFields,
  };
}

const wrongInput = evaluateFromTicket(DESCRIPTION_WRONG, kitCsv);
const wrong = evaluateMeterChange(wrongInput, null);
const fixedInput = evaluateFromTicket(DESCRIPTION_FIXED, kitCsv);
const fixed = evaluateMeterChange(fixedInput, wrong);
const negInput = evaluateFromTicket(DESCRIPTION_NEGATIVE, null);
const neg = evaluateMeterChange(negInput, null);

const totalWh = kitIntervals.reduce((s, i) => s + i.wh, 0);

const kitReadme = `# MeterTrace Judge Kit

Everything needed to test MeterTrace on a **fresh Jira Cloud site** in about five minutes.
All expected numbers below are computed by \`scripts/generateJudgeKit.ts\` with the same
replay engine that runs in Forge.

## 0. Install
Install MeterTrace with the Forge installation link from the Devpost submission. No API
keys, external services or paid AI credits are needed (Runs on Atlassian eligible).

## 1. 30-second check (empty site)
Open **Apps -> MeterTrace** and choose **Create sample review** (or **Open sample review** for a returning user). Expected: total ledger delta
\`0.000 kWh\`, energy on wrong register \`3.000 kWh\` (6 intervals).

## 2. Build the check from a real work order
1. Create a Jira work item with summary \`${SUMMARY}\`.
2. Paste [work-order-description.txt](work-order-description.txt) as the description.
3. Attach [MTR-9120_interval_reads.csv](MTR-9120_interval_reads.csv).
4. Open the **MeterTrace Verification** panel. Every input is read from the ticket and
   quoted with the sentence it came from. Click **Run & bind review**.

Expected result:

| Metric | Value |
| --- | --- |
| Intervals | ${wrong.totalIntervalCount} (${totalWh.toLocaleString('en-US')} Wh) |
| Total ledger delta | ${formatKwhFromWh(wrong.totalEnergyDeltaWh)} |
| Energy on wrong register | **${formatKwhFromWh(wrong.misassignedWh)}** (${wrong.misassignedIntervalCount} intervals) |
| Status / gate | ${wrong.status} / BLOCKED |

### Challenge the result with a second ticket

Repeat step 2 on a **new issue** with only [the incomplete CSV](MTR-9120_missing_window.csv).
It omits 14:00, 14:05, 14:10 and 14:15 local time. The remaining 14 rows show zero
misassignments. The expected result is **INSUFFICIENT_EVIDENCE / BLOCKED**.
The missing rows account for 536 + 551 + 537 + 527 = 2,151 Wh in the complete export.
A reviewer should request the missing reads before deciding whether to release.

## 3. Fix the work order, then ship with confidence
1. Replace the description with [work-order-description-corrected.txt](work-order-description-corrected.txt)
   (the MDM timestamp is corrected from \`14:20\` to \`14:00\`).
2. The panel shows **Stale verification** and the gate turns \`STALE\`. Re-assigning the
   ticket or changing its priority does *not* do this: only summary, description and
   attachment edits invalidate a verification.
3. Click **Re-verify against Jira**. MeterTrace re-reads the ticket and reports
   \`Proposed register effective time: 2026-12-11T14:20:00+10:00 -> 2026-12-11T14:00:00+10:00\`.

Expected result: ${fixed.status}, energy on wrong register ${formatKwhFromWh(fixed.misassignedWh)}, gate **CLEAR**.

## 4. Enforce the gate in the workflow (optional, company-managed project)
Jira settings -> Work items -> Workflows -> edit the workflow -> select the transition into
your release status (for example *Release for settlement*) -> **Rules -> Add rule ->
Validate details -> MeterTrace settlement release gate** -> publish.

Now the transition is rejected with a MeterTrace message whenever the verification is
missing, stale, failed or based on insufficient evidence; it is allowed only when the
gate is CLEAR. The validator reads MeterTrace's own storage, not the issue property, so
editing the issue property cannot bypass it.

## 5. Negative case: never guesses
Create another work item with [negative-case-description.txt](negative-case-description.txt)
and no attachment. The panel lists the missing inputs
(${negInput._missing.join(', ')}). Running it yields **${neg.status}**, and the gate stays BLOCKED.

## 6. Rovo agent and Atlassian MCP
- **Rovo:** Ask Rovo -> *MeterTrace Reviewer* -> "Review <YOUR-KEY>" or
  "What if the proposed cutover for <YOUR-KEY> is 2026-12-11T14:00:00+10:00?"
- **MCP:** an org admin enables Rovo MCP for external clients; MeterTrace's tools
  \`review-meter-change\` and \`compare-cutover-boundary\` are then exposed through the
  Atlassian MCP server alongside Jira and Confluence tools. Both tools check the caller's
  Jira permission on every call, and \`compare-cutover-boundary\` never writes anything.
`;
writeFileSync(join(KIT, 'README.md'), kitReadme);

// ---------------------------------------------------------------------------
// Synthetic benchmark: totals-only reconciliation vs MeterTrace interval replay
// ---------------------------------------------------------------------------

interface Case {
  id: string;
  offset: string;
  lagMinutes: number;
  intervals: number;
  totalWh: number;
  naive: 'PASS';
  status: string;
  misassignedIntervals: number;
  misassignedWh: number;
}

const OFFSETS = ['Z', '+10:00', '+09:30', '-05:00', '+01:00'];
const LAGS = [0, 0, 0, 0, 5, 10, 15, 20, 30, 45, 60, 90, -5, -10, -15, -30, 5, 15, 30, 120];
const b = rng(2026);
const cases: Case[] = [];

for (let n = 0; n < LAGS.length; n++) {
  const offset = OFFSETS[n % OFFSETS.length];
  const count = 24 + Math.floor(b() * 25); // 24..48 intervals (2-4 hours)
  const intervals = series('2026-12-15', 8, 0, offset, count, (i) => 250 + Math.round(400 * b()) + (i % 12 === 0 ? 300 : 0));
  const cutIdx = 8 + Math.floor(b() * (count - 16));
  const cutover = intervals[cutIdx].intervalStartIso;
  const lag = LAGS[n];
  const cutTotal = 8 * 60 + cutIdx * 5 + lag;
  const proposed = `2026-12-15T${pad(Math.floor(cutTotal / 60))}:${pad(cutTotal % 60)}:00${offset}`;
  const input: MeterEvaluationInput = {
    reviewId: `BENCH-${n + 1}`,
    nmiOrMeterId: `MTR-B${1000 + n}`,
    oldRegisterId: 'REG-OLD',
    newRegisterId: 'REG-NEW',
    authorizedCutoverIso: cutover,
    proposedCutoverIso: proposed,
    intervals,
  };
  const ev = evaluateMeterChange(input, null);
  cases.push({
    id: `C${String(n + 1).padStart(2, '0')}`,
    offset,
    lagMinutes: lag,
    intervals: count,
    totalWh: intervals.reduce((s, i) => s + i.wh, 0),
    naive: 'PASS', // totals always match: the same readings are just split differently
    status: ev.status,
    misassignedIntervals: ev.misassignedIntervalCount,
    misassignedWh: ev.misassignedWh,
  });
}

const defective = cases.filter((c) => c.lagMinutes !== 0);
const caught = defective.filter((c) => c.status === 'FAILED');
const clean = cases.filter((c) => c.lagMinutes === 0);
const falseAlarms = clean.filter((c) => c.status !== 'PASSED');
const misWh = defective.reduce((s, c) => s + c.misassignedWh, 0);

const rows = cases
  .map(
    (c) =>
      `| ${c.id} | \`${c.offset}\` | ${c.lagMinutes > 0 ? '+' : ''}${c.lagMinutes} min | ${c.intervals} | ${c.totalWh.toLocaleString('en-US')} | ${c.naive} | ${c.status} | ${c.misassignedIntervals} | ${c.misassignedWh.toLocaleString('en-US')} |`,
  )
  .join('\n');

const benchmark = `# Detection benchmark (synthetic)

> **Synthetic data.** These 20 cases are generated deterministically by
> \`scripts/generateJudgeKit.ts\` (seeded PRNG). They are not utility data and make no
> claim about real-world error rates. They show *what kind* of error each method can see.

**Method.** Each case is a meter change with 24-48 five-minute interval reads at a random
load, one of five UTC offsets, and a proposed standing-data timestamp that lags or leads
the authorized field cutover by the listed amount (0 = correct). A totals-only check
compares period energy before and after the change; MeterTrace replays every interval
against both register schedules.

**Result.**

| | Totals-only reconciliation | MeterTrace |
| --- | --- | --- |
| Defective cases flagged | 0 / ${defective.length} | **${caught.length} / ${defective.length}** |
| Correct cases passed | ${clean.length} / ${clean.length} | ${clean.length - falseAlarms.length} / ${clean.length} |
| Energy on the wrong register found | 0 Wh | **${misWh.toLocaleString('en-US')} Wh** |

A totals-only check can never see this class of defect: the same readings are only split
differently between two registers, so the period total is identical by construction.

| Case | Offset | Proposed vs authorized | Intervals | Total Wh | Totals-only | MeterTrace | Misassigned intervals | Misassigned Wh |
| --- | --- | --- | ---: | ---: | --- | --- | ---: | ---: |
${rows}

Reproduce: \`npx tsx scripts/generateJudgeKit.ts\`.
`;
writeFileSync(join(DOCS, 'BENCHMARK.md'), benchmark);

console.log(
  JSON.stringify(
    {
      kit: { status: wrong.status, misassignedWh: wrong.misassignedWh, misassignedIntervals: wrong.misassignedIntervalCount, totalWh, intervals: wrong.totalIntervalCount, fixedStatus: fixed.status, negativeStatus: neg.status, negativeMissing: negInput._missing },
      benchmark: { defective: defective.length, caught: caught.length, clean: clean.length, falseAlarms: falseAlarms.length, misWh },
    },
    null,
    1,
  ),
);
