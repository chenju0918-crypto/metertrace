# MeterTrace Judge Kit

Everything needed to test MeterTrace on a **fresh Jira Cloud site** in about five minutes.
All expected numbers below are computed by `scripts/generateJudgeKit.ts` with the same
replay engine that runs in Forge.

## 0. Install
Install MeterTrace with the Forge installation link from the Devpost submission. No API
keys, external services or paid AI credits are needed (Runs on Atlassian eligible).

## 1. 30-second check (empty site)
Open **Apps -> MeterTrace** and choose **Create sample review** (or **Open sample review** for a returning user). Expected: total ledger delta
`0.000 kWh`, energy on wrong register `3.000 kWh` (6 intervals).

## 2. Build the check from a real work order
1. Create a Jira work item with summary `Replace interval meter MTR-9120 at Riverside Feeder 12`.
2. Paste [work-order-description.txt](work-order-description.txt) as the description.
3. Attach [MTR-9120_interval_reads.csv](MTR-9120_interval_reads.csv).
4. Open the **MeterTrace Verification** panel. Every input is read from the ticket and
   quoted with the sentence it came from. Click **Run & bind review**.

Expected result:

| Metric | Value |
| --- | --- |
| Intervals | 18 (8,862 Wh) |
| Total ledger delta | 0.000 kWh |
| Energy on wrong register | **2.151 kWh** (4 intervals) |
| Status / gate | FAILED / BLOCKED |

### Challenge the result with a second ticket

Repeat step 2 on a **new issue** with only [the incomplete CSV](MTR-9120_missing_window.csv).
It omits 14:00, 14:05, 14:10 and 14:15 local time. The remaining 14 rows show zero
misassignments. The expected result is **INSUFFICIENT_EVIDENCE / BLOCKED**.
The missing rows account for 536 + 551 + 537 + 527 = 2,151 Wh in the complete export.
A reviewer should request the missing reads before deciding whether to release.

## 3. Fix the work order, then ship with confidence
1. Replace the description with [work-order-description-corrected.txt](work-order-description-corrected.txt)
   (the MDM timestamp is corrected from `14:20` to `14:00`).
2. The panel shows **Stale verification** and the gate turns `STALE`. Re-assigning the
   ticket or changing its priority does *not* do this: only summary, description and
   attachment edits invalidate a verification.
3. Click **Re-verify against Jira**. MeterTrace re-reads the ticket and reports
   `Proposed register effective time: 2026-12-11T14:20:00+10:00 -> 2026-12-11T14:00:00+10:00`.

Expected result: PASSED, energy on wrong register 0.000 kWh, gate **CLEAR**.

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
(Proposed register effective time, Interval readings CSV attachment). Running it yields **INSUFFICIENT_EVIDENCE**, and the gate stays BLOCKED.

## 6. Rovo agent and Atlassian MCP
- **Rovo:** Ask Rovo -> *MeterTrace Reviewer* -> "Review <YOUR-KEY>" or
  "What if the proposed cutover for <YOUR-KEY> is 2026-12-11T14:00:00+10:00?"
- **MCP:** an org admin enables Rovo MCP for external clients; MeterTrace's tools
  `review-meter-change` and `compare-cutover-boundary` are then exposed through the
  Atlassian MCP server alongside Jira and Confluence tools. Both tools check the caller's
  Jira permission on every call, and `compare-cutover-boundary` never writes anything.
