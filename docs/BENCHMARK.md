# Detection benchmark (synthetic)

> **Synthetic data.** These 20 cases are generated deterministically by
> `scripts/generateJudgeKit.ts` (seeded PRNG). They are not utility data and make no
> claim about real-world error rates. They show *what kind* of error each method can see.

**Method.** Each case is a meter change with 24-48 five-minute interval reads at a random
load, one of five UTC offsets, and a proposed standing-data timestamp that lags or leads
the authorized field cutover by the listed amount (0 = correct). A totals-only check
compares period energy before and after the change; MeterTrace replays every interval
against both register schedules.

**Result.**

| | Totals-only reconciliation | MeterTrace |
| --- | --- | --- |
| Defective cases flagged | 0 / 16 | **16 / 16** |
| Correct cases passed | 4 / 4 | 4 / 4 |
| Energy on the wrong register found | 0 Wh | **40,031 Wh** |

A totals-only check can never see this class of defect: the same readings are only split
differently between two registers, so the period total is identical by construction.

| Case | Offset | Proposed vs authorized | Intervals | Total Wh | Totals-only | MeterTrace | Misassigned intervals | Misassigned Wh |
| --- | --- | --- | ---: | ---: | --- | --- | ---: | ---: |
| C01 | `Z` | 0 min | 35 | 15,808 | PASS | PASSED | 0 | 0 |
| C02 | `+10:00` | 0 min | 43 | 21,886 | PASS | PASSED | 0 | 0 |
| C03 | `+09:30` | 0 min | 38 | 18,597 | PASS | PASSED | 0 | 0 |
| C04 | `-05:00` | 0 min | 25 | 11,531 | PASS | PASSED | 0 | 0 |
| C05 | `+01:00` | +5 min | 48 | 22,294 | PASS | FAILED | 1 | 419 |
| C06 | `Z` | +10 min | 27 | 12,321 | PASS | FAILED | 2 | 1,000 |
| C07 | `+10:00` | +15 min | 41 | 20,564 | PASS | FAILED | 3 | 1,706 |
| C08 | `+09:30` | +20 min | 44 | 20,943 | PASS | FAILED | 4 | 1,990 |
| C09 | `-05:00` | +30 min | 36 | 17,188 | PASS | FAILED | 6 | 3,399 |
| C10 | `+01:00` | +45 min | 30 | 14,959 | PASS | FAILED | 9 | 4,583 |
| C11 | `Z` | +60 min | 25 | 11,238 | PASS | FAILED | 11 | 5,093 |
| C12 | `+10:00` | +90 min | 42 | 20,499 | PASS | FAILED | 10 | 5,402 |
| C13 | `+09:30` | -5 min | 48 | 22,460 | PASS | FAILED | 1 | 476 |
| C14 | `-05:00` | -10 min | 42 | 20,709 | PASS | FAILED | 2 | 1,012 |
| C15 | `+01:00` | -15 min | 46 | 22,288 | PASS | FAILED | 3 | 1,001 |
| C16 | `Z` | -30 min | 39 | 17,976 | PASS | FAILED | 6 | 3,217 |
| C17 | `+10:00` | +5 min | 39 | 19,442 | PASS | FAILED | 1 | 363 |
| C18 | `+09:30` | +15 min | 28 | 12,707 | PASS | FAILED | 3 | 1,516 |
| C19 | `-05:00` | +30 min | 33 | 16,060 | PASS | FAILED | 6 | 2,999 |
| C20 | `+01:00` | +120 min | 25 | 12,586 | PASS | FAILED | 11 | 5,855 |

Reproduce: `npx tsx scripts/generateJudgeKit.ts`.
