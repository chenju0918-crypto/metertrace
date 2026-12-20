/**
 * Generates the judge kit (copy-paste work orders + interval CSVs) and the synthetic
 * detection benchmark, using the same replay engine that runs in Forge.
 *
 *   npx tsx scripts/generateJudgeKit.ts
 *
 * Rebuilds the benchmark and work orders. Receipt and split-evidence tests verify the fixtures.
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
import { inputFromWorkOrder } from '../src/domain/workOrderInput';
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
    rows.push({
      intervalStartIso: `${dateIso}T${pad(h)}:${pad(m)}:00${offset}`,
      durationMinutes: 5,
      wh: whFor(i),
    });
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
  'Expected window: 2026-12-11T13:15:00+10:00 to 2026-12-11T14:45:00+10:00 every 5 min',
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

function evaluateFromTicket(
  description: string,
  csv: string | null,
): MeterEvaluationInput & { _missing: string[] } {
  const ctx = extractWorkOrderContext({
    summary: description === DESCRIPTION_NEGATIVE ? 'Replace interval meter MTR-7731' : SUMMARY,
    descriptionText: description,
    intervalsCsv: csv
      ? { attachmentId: 'kit', filename: 'MTR-9120_interval_reads.csv', csvText: csv }
      : null,
  });
  const source = inputFromWorkOrder(ctx, 'JUDGE-KIT');
  if (!source.ok) throw new Error(source.error);
  return { ...source.input, _missing: ctx.missingFields };
}

const wrongInput = evaluateFromTicket(DESCRIPTION_WRONG, kitCsv);
const wrong = evaluateMeterChange(wrongInput, null);
const fixedInput = evaluateFromTicket(DESCRIPTION_FIXED, kitCsv);
const fixed = evaluateMeterChange(fixedInput, wrong);
const negInput = evaluateFromTicket(DESCRIPTION_NEGATIVE, null);
const neg = evaluateMeterChange(negInput, null);

const gap = evaluateMeterChange(evaluateFromTicket(DESCRIPTION_WRONG, missingCsv));
if (
  gap.status !== 'INSUFFICIENT_EVIDENCE' ||
  gap.coverage?.missing !== 4 ||
  fixed.status !== 'PASSED' ||
  wrong.misassignedWh !== 2151
)
  throw new Error('Judge kit regression.');
writeFileSync(
  join(ROOT, 'src', 'domain', 'kitProfile.ts'),
  '// Generated by scripts/generateJudgeKit.ts from the exact Jira exercise.\n' +
    'export const KIT_ORDER = ' +
    JSON.stringify(DESCRIPTION_WRONG) +
    ';\n' +
    'export const KIT_STREAM = ' +
    JSON.stringify(kitCsv) +
    ';\n' +
    'export const MISSING_STREAM = ' +
    JSON.stringify(missingCsv) +
    ';\n',
);

const totalWh = kitIntervals.reduce((s, i) => s + i.wh, 0);

// Counterexample inspired by the timing in AEMO MDFF H.6. All identifiers and Wh are ours.
// The coarser file deliberately hides two possible distributions of exactly the same load.
const coarseValues = [1800, 1920, 2411, 2280, 2220, 2160];
const splitName = 'MTR-4821_half_hour.csv';
const splitText = (minutes: number, filename: string) =>
  [
    'Planned replacement of interval meter MTR-4821 serving NMI 6203394821 (test feeder).',
    'Outgoing register: REG-A1. Incoming register: REG-B2.',
    'Authorized field cutover recorded by crew lead: 2026-12-11T12:25:00+10:00.',
    'Proposed standing-data register effective timestamp from MDM change request CR-4821: 2026-12-11T12:30:00+10:00.',
    'Expected window: 2026-12-11T11:00:00+10:00 to 2026-12-11T14:00:00+10:00 every ' + minutes + ' min',
    'Interval reads exported from the MDM are attached (' + filename + '). Synthetic review exercise.',
    '',
  ].join('\n');
const halfHour = series('2026-12-11', 11, 0, '+10:00', 36, (i) => coarseValues[Math.floor(i / 6)])
  .filter((_, i) => i % 6 === 0)
  .map((r) => ({ ...r, durationMinutes: 30 }));
writeFileSync(join(KIT, splitName), formatIntervalsAsCsv(halfHour));
writeFileSync(join(KIT, 'split-work-order.txt'), splitText(30, splitName));
for (const tag of ['A', 'B']) {
  const filename = 'MTR-4821_five_min_' + tag + '.csv';
  const early = tag === 'A' ? 400 : 300;
  const rows = series('2026-12-11', 11, 0, '+10:00', 36, (i) => {
    const block = Math.floor(i / 6);
    if (block !== 2) return coarseValues[block] / 6;
    return i === 17 ? 2411 - 5 * early : early;
  });
  writeFileSync(join(KIT, filename), formatIntervalsAsCsv(rows));
  writeFileSync(join(KIT, 'split-work-order-' + tag + '.txt'), splitText(5, filename));
}

const kitReadme = `# MeterTrace Judge Kit

[Copy each Jira test case or get the complete ZIP](https://chenju0918-crypto.github.io/metertrace/kit/).

## 1. First minute

[Open the film's work order in a browser](https://chenju0918-crypto.github.io/metertrace/). No sign-in. The built-in test data stays in that tab. You can also [download it for offline use](../README.md#offline-replay).

To try the installed app, use the Devpost installation link as a Jira Cloud site admin.
Allow access when prompted. Open **Apps → MeterTrace** and choose **Field work order** in **Sample cases**.
The core review needs no external API key, live meter or Rovo access.

1. Check the two totals of **8.862 kWh**. Select **Registers**. K4 gains **2.151 kWh** at K7's expense.
2. Preview **14:10**, then **Match 14:00**. The disputed quantity falls from 2.151 to 1.087 to zero kWh.
   The saved sample stays blocked. **Save sample revision** changes only the sample. Open **History**.
3. Select **Missing readings**. Try **Match 14:00**. The gap is still there. **Restore 4 readings** brings the evidence back.
4. Select **Industrial load → Zoom to cutover** to inspect two readings totaling **75.210 kWh**.
   Their energy values come from [UCI](../DATA_NOTICE.md). The switch, NMI and quality labels are simulated.

Only an installation can test Jira permissions, indexing, comments and workflow enforcement.
[See observed results from a Jira test site](../docs/LIVE_TEST.md).

## 2. Build the check from a real work order
1. Create a Jira work item with summary \`${SUMMARY}\`.
2. Paste [work-order-description.txt](work-order-description.txt) as the description.
3. Attach [MTR-9120_interval_reads.csv](MTR-9120_interval_reads.csv).
4. At the top of the work item open **View app actions → MeterTrace Verification**.
   If the panel is already on the issue, expand it. Check the source lines and the attachment.
   Choose **Verify Jira evidence**. Use an account with Browse Projects and Edit Issues.

The first revision should show these values.

| Metric | Value |
| --- | --- |
| Intervals | ${wrong.totalIntervalCount} (${totalWh.toLocaleString('en-US')} Wh) |
| Total ledger delta | ${formatKwhFromWh(wrong.totalEnergyDeltaWh)} |
| Energy on wrong register | **${formatKwhFromWh(wrong.misassignedWh)}** (${wrong.misassignedIntervalCount} intervals) |
| Status / gate | ${wrong.status} / BLOCKED |

Select **Registers**. The old register gains exactly what the new register loses.
Try **14:10** and **Match 14:00**. The preview falls from 2.151 to 1.087 to zero kWh.
The saved Jira gate stays blocked. Return to the saved result with **Discard**.

### Challenge the result with a second ticket

Repeat the same work order on a **new issue**, attaching only [the incomplete CSV](MTR-9120_missing_window.csv).
It omits 14:00, 14:05, 14:10 and 14:15 local time. The remaining 14 rows show zero
misassignments. The expected result is **INSUFFICIENT_EVIDENCE / BLOCKED**.
The missing rows account for 536 + 551 + 537 + 527 = 2,151 Wh in the complete export.
A reviewer should request the missing reads before deciding whether to release.

## 3. Verify a correction
1. Return to the first ticket with all 18 rows. Replace the description with [work-order-description-corrected.txt](work-order-description-corrected.txt)
   (the MDM timestamp is corrected from \`14:20\` to \`14:00\`).
2. Save the edit and choose **Reload work order** in the panel. Look for **Stale verification**.
   Summary, description and attachment edits invalidate a review. Status, priority and assignee
   changes alone leave the evidence intact.
3. Choose **Re-verify against Jira**. Open **History** to compare the two revisions.
   Four readings have moved to the correct register. The result is **${fixed.status}**,
   with ${formatKwhFromWh(fixed.misassignedWh)} misassigned and a **CLEAR** gate.

## 4. Enforce the gate in the workflow (optional, company-managed project)
Use a dedicated test workflow. In **Jira settings → Work items → Workflows** edit the
workflow and select the transition into **Done** or a settlement status. Choose **Rules →
Add rule → Validate details → MeterTrace settlement release gate**. Publish the workflow.
[See the validator on a test transition](../docs/screenshots/09-jira-workflow-validator-rule.png).
Run the test on a new ticket before verification, after a failed check, after editing the
ticket and after re-verifying the corrected export. Only the last transition should succeed.

The validator checks Forge storage against live evidence. Jira search uses an advisory index
that may lag. Search for **meterTraceGate = BLOCKED** to find the second ticket.

## 5. Try an incomplete work order
Create another work item with [negative-case-description.txt](negative-case-description.txt)
and no attachment. The panel lists the missing inputs
(${negInput._missing.join(', ')}). Running it yields **${neg.status}**, and the gate stays BLOCKED.

## 6. Industrial file and optional tools

On a separate issue paste [industrial-work-order.txt](industrial-work-order.txt) and attach
[industrial-actual-profile.csv](industrial-actual-profile.csv). This is one simulated NEM12 stream
with 96 quarter-hour readings. Compare 08:00 and 08:30 at UTC+10. The expected result is **75.210 kWh** at risk out of **3,950.430 kWh**.
See the [independent reference calculation](../docs/INDUSTRIAL.md).

- In Rovo select **MeterTrace Reviewer**. Ask “Review YOUR-KEY” and “What if the proposed cutover for YOUR-KEY is 2026-12-11T14:00:00+10:00?”
- For an external client use the [app-specific MCP endpoint and setup](../docs/MCP_INTEGRATION.md).
  Both tools are read-only. A simulation never releases an issue.

## 7. Can a half-hour file resolve a five-minute dispute?

The crew switched registers at 12:25. The proposal says 12:30. Try each pair on a separate work item titled **Replace interval meter MTR-4821**. Attach only one file to each item.

| Description | CSV | Expected result |
| --- | --- | --- |
| [Half hour](split-work-order.txt) | [6 rows](MTR-4821_half_hour.csv) | Insufficient evidence. The boundary falls inside 12:00–12:30. |
| [Five minutes A](split-work-order-A.txt) | [36 rows](MTR-4821_five_min_A.csv) | 411 Wh assigned to A1 instead of B2 |
| [Five minutes B](split-work-order-B.txt) | [36 rows](MTR-4821_five_min_B.csv) | 911 Wh assigned to A1 instead of B2 |

**All six half-hour totals agree across all three files.** The disputed half hour is 2,411 Wh in every file. In A the first five readings total 2,000 Wh. In B they total 1,500 Wh. Inventing a uniform split would miss both answers. A corrected preview at 12:25 passes in the two detailed cases. Even matching timestamps cannot repair the coarse evidence.

[Industry context and limits](../PRODUCT.md#why-the-time-matters) · [Local test of all six aggregates and review outcomes](../tests/splitEvidence.test.ts). This is a constructed exercise. The [live Jira report](../docs/LIVE_TEST.md) covers the Riverside and steel plant examples.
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
  const intervals = series(
    '2026-12-15',
    8,
    0,
    offset,
    count,
    (i) => 250 + Math.round(400 * b()) + (i % 12 === 0 ? 300 : 0),
  );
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
      kit: {
        status: wrong.status,
        misassignedWh: wrong.misassignedWh,
        misassignedIntervals: wrong.misassignedIntervalCount,
        totalWh,
        intervals: wrong.totalIntervalCount,
        fixedStatus: fixed.status,
        negativeStatus: neg.status,
        negativeMissing: negInput._missing,
      },
      benchmark: {
        defective: defective.length,
        caught: caught.length,
        clean: clean.length,
        falseAlarms: falseAlarms.length,
        misWh,
      },
    },
    null,
    1,
  ),
);
