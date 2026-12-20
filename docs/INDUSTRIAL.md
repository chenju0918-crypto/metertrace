# When half an hour moves 75.210 kWh

An analyst has an export of a whole industrial day. The energy value in each row comes from a public steel-plant dataset. We placed a **simulated** handover at 08:00 and a proposed one at 08:30, in UTC+10. In this example each reading represents the quarter hour starting at its label.

| Local start | Reading | Authorized | Proposed |
| --- | ---: | --- | --- |
| 08:00 | 29.020 kWh | E1-NEW | E1-OLD |
| 08:15 | 46.190 kWh | E1-NEW | E1-OLD |

The day adds up to 3,950.430 kWh under either schedule. Exactly 75.210 kWh changes hands. Counting both register differences as losses would double-count those readings.

![Zoomed production panel with the two disputed readings highlighted](screenshots/industrial-zoom.jpg)

## Run this example

- In MeterTrace, choose **Industrial load → Zoom to cutover**. Select each highlighted bar. **Full day** restores the context.
- To test the Jira path, paste [this work order](../judge-kit/industrial-work-order.txt) on a new test issue. Attach [this file](../judge-kit/industrial-actual-profile.csv). Choose **View app actions → MeterTrace Verification → Verify Jira evidence**. The test in [Jira Cloud](LIVE_TEST.md) returned 96/96, FAILED and BLOCKED.
- The NEM12 reader handles a narrow case. One header, one channel, one full day of actual active-energy readings and a trailer. It converts Wh or kWh to exact integer Wh and maps positions to interval starts at UTC+10. It accepts 5, 15 or 30 minutes. It rejects mixed or estimated quality, event records, multiple channels, fractions below one Wh, malformed days and an NMI mismatch. The sample uses simulated identifiers and quality flags. This project has no AEMO certification. See the [AEMO MDFF specification, sections 4.2–4.4](https://www.aemo.com.au/-/media/files/electricity/nem/retail_and_metering/market_settlement_and_transfer_solutions/2026/mdff-specification-nem12-nem13-v3.pdf?rev=d3bab5cf6f2a47e69b12306475111eed&sc_lang=en) for the format.
- The sample tests interpretation of interval positions. No historical market, customer or financial conclusion follows from this exercise.

## A second way to check the arithmetic

We kept the 35,040 source measurements in file order. Each block of 96 values forms one synthetic UTC+10 day. [Python reference](../scripts/industrial.py) uses integer array positions. [The TypeScript runner](../scripts/checkIndustrial.ts) extracts the work order, parses the attachment and replays timestamps against register schedules. Both receive the same inputs, but only the application parses timestamps to decide which readings moved.

For each day, the authorized boundary `a` advances through 80 positions. A shift `k` cycles from one through seven intervals. The reference sums the retained values between the earlier position (inclusive) and later position (exclusive). It also records the specific affected starts, signed register changes and expected coverage. We explicitly define the expected hold policy for each case.

| One generated case per day | Change | Expected result | Matched |
| --- | --- | --- | ---: |
| Aligned | Both boundaries at `a` | Clear | 365 |
| Late | Proposal at `a+k` | Failed, blocked | 365 |
| Early | Proposal at `a−k` | Failed, blocked | 365 |
| Hidden window | Omit every disputed slot | Insufficient evidence, blocked | 365 |
| Clipped edge | Remove the first or last expected slot | Insufficient evidence, blocked | 365 |
| Partial fault | Delay by three slots, omit the middle one | Failed, two observed disputes, partial amount | 365 |

All **2,190** generated cases agreed with these expectations. The runner checks quantities, positions, register changes, total, coverage and gate, including known versus unknown energy. It uses the simple CSV path for the sweep and checks the separate NEM12 fixture once. The 2,190 runs reuse each day six times. They measure agreement on constructed cases, with no estimate of fault prevalence or field accuracy.

## Reproduce the check

Use Node 24 and Python 3.10+ from the repository root. Only the source download in the Python command needs the UCI site.

```sh
npm ci
python scripts/industrial.py
```

If the [original archive](https://archive.ics.uci.edu/static/public/851/steel+industry+energy+consumption.zip) is already local, use `python scripts/industrial.py --zip /path/to/uci-851.zip`. The script checks the source CSV digest, builds the cases, runs the application and compares the generated report and sample files byte for byte against the repository. An assertion or drift exits with an error. Use `--write` only when deliberately regenerating fixtures.

See [machine-readable results](industrial-results.json), [data provenance and license](../DATA_NOTICE.md) and [smaller synthetic controls](BENCHMARK.md).
