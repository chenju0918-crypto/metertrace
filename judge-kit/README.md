# MeterTrace Judge Kit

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
1. Create a Jira work item with summary `Replace interval meter MTR-9120 at Riverside Feeder 12`.
2. Paste [work-order-description.txt](work-order-description.txt) as the description.
3. Attach [MTR-9120_interval_reads.csv](MTR-9120_interval_reads.csv).
4. At the top of the work item open **View app actions → MeterTrace Verification**.
   If the panel is already on the issue, expand it. Check the source lines and the attachment.
   Choose **Verify Jira evidence**. Use an account with Browse Projects and Edit Issues.

The first revision should show these values.

| Metric | Value |
| --- | --- |
| Intervals | 18 (8,862 Wh) |
| Total ledger delta | 0.000 kWh |
| Energy on wrong register | **2.151 kWh** (4 intervals) |
| Status / gate | FAILED / BLOCKED |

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
   (the MDM timestamp is corrected from `14:20` to `14:00`).
2. Save the edit and choose **Reload work order** in the panel. Look for **Stale verification**.
   Summary, description and attachment edits invalidate a review. Status, priority and assignee
   changes alone leave the evidence intact.
3. Choose **Re-verify against Jira**. Open **History** to compare the two revisions.
   Four readings have moved to the correct register. The result is **PASSED**,
   with 0.000 kWh misassigned and a **CLEAR** gate.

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
(Proposed register effective time, Interval readings CSV attachment). Running it yields **INSUFFICIENT_EVIDENCE**, and the gate stays BLOCKED.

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
