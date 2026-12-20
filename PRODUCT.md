# The decision behind a meter change

A metering analyst gets a Jira work order, the time the crew actually switched registers and a proposed effective time from a separate system. The analyst needs to know which readings would move if that proposal took effect. The team lead needs a reason to hold or close the ticket. An auditor needs to follow the change from one review to the next.

A daily sum cannot answer that question. Move a reading from one register to another and the daily sum remains exactly the same.

## Why the time matters

[AEMO’s worked example H.6](https://www.aemo.com.au/-/media/files/electricity/nem/retail_and_metering/market_settlement_and_transfer_solutions/2024/mdff-specification-nem12-nem13-v26-clean-final.pdf?rev=f6e21991e148413ebc100ab8b346de7b&sc_lang=en#page=37) describes a meter replacement at 12:25 alongside half-hour readings and changed register configurations. The handover can fall inside one reading. Without additional evidence, the total for 12:00–12:30 tells us nothing exact about the final five minutes.

We used that timing problem to design [a small, synthetic test](judge-kit/split-work-order.txt) with [six original readings](judge-kit/MTR-4821_half_hour.csv). MeterTrace holds it for finer evidence. The example in the specification has multiple channels. The app covers a narrower, single-channel workflow.

![Two profiles totaling 2411 Wh with different amounts disputed](docs/screenshots/half-hour.jpg)

## The Riverside handover

The outgoing register is REG-K4. The crew reports REG-K7 active at 14:00. The proposed change starts at 14:20. Both schedules count 8.862 kWh. Look at the first row where they disagree.

| Start, UTC+10 | Reading | Crew record | Proposal |
| --- | ---: | --- | --- |
| 13:55 | 569 Wh | K4 | K4 |
| 14:00 | 536 Wh | K7 | K4 |
| 14:05 | 551 Wh | K7 | K4 |
| 14:10 | 537 Wh | K7 | K4 |
| 14:15 | 527 Wh | K7 | K4 |
| 14:20 | 495 Wh | K7 | K7 |

The four disputed readings total **2.151 kWh**. The outgoing register gains exactly as much as the incoming one loses. The analyst can show the disputed lines, propose a correction and check that it actually fixes the allocation. If those four rows are missing, the analyst has a different job. Request a complete export.

[Run this case](https://chenju0918-crypto.github.io/metertrace/) · [Inspect all 18 input rows](judge-kit/MTR-9120_interval_reads.csv) · [See the Jira outcome](docs/LIVE_TEST.md)

## What each person does

| Role | In Jira | Evidence left behind |
| --- | --- | --- |
| Analyst | Inspect the values extracted from the description and attached file. Verify the work order. | A saved decision with revision number, row assignments and input digest. |
| Analyst or reviewer | Compare a proposed effective time. Look at the register deltas and individual rows. | A temporary result. The saved decision stays in force. |
| Jira editor | Correct the proposal at its source and re-verify. | A new decision, changed inputs, row differences and recent history. |
| Lead | Find blocked work through JQL. Attempt the configured transition. | A refusal with a reason, or a transition Jira can complete when all its rules allow. |
| Reviewer | Inspect a saved decision from Rovo or an authorized MCP client. | A read-only report or hypothetical comparison. |

The app can post an evidence summary to Jira when a user explicitly chooses to share it. The workflow validator must be attached by an administrator in the target workflow. Search covers indexed reviews only. See the [setup and test instructions](judge-kit/README.md).

## What would justify adoption

A pilot could run in a test workflow alongside the team's current process. An independent metering specialist would adjudicate the cases. Record time to the first defensible decision, incorrect holds, missed misallocations, completeness of the evidence and whether rework was resolved before closure. Count each disputed Wh once. Record cases where the correct outcome is unknown separately.

The [industrial study](docs/INDUSTRIAL.md) tests the calculation under controlled changes. There is no measured reduction in operating cost or time, no customer deployment claim and no extrapolation from the study to an industry error rate.

## Scope

One register handover and one channel per review. The team supplies the authoritative time and evidence window. MeterTrace can detect contradictions and gaps in that evidence. It cannot establish when the technician physically acted, decide which commercial tariff applies, repair an external system or certify a settlement. For split readings, multiple channels and unsupported market-file records, return to the metering system for the correct evidence.
