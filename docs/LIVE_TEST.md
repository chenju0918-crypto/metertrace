# A work order that failed, went stale, then closed

These are **observed Jira Cloud results** from 20 December 2026 UTC. Three dedicated test issues used synthetic work orders in one company-managed test project. A Jira administrator had attached the MeterTrace validator to its **Done** transition. Forge production advanced from 2.5.0 to 2.6.0 during the exercise. The input policy and Forge app ID stayed the same.

| Test issue | State at the attempt | Jira response | Issue afterwards |
| --- | --- | --- | --- |
| GRID-7 | No saved review | HTTP 400 | Backlog |
| GRID-7 | Rev 1 failed. All 18 rows were present. The corrected preview passed. | HTTP 400 | Backlog |
| GRID-7 | Source time corrected, Rev 1 now stale | HTTP 400 | Backlog |
| GRID-7 | Fresh Rev 2, 18/18 matched | HTTP 204 | Done |
| GRID-8 | Only 14/18 readings. The four disputed rows were missing. | HTTP 400 | Backlog |
| GRID-9 | Single-channel industrial file, 96/96 present, two disputes | HTTP 400 | Backlog |

![A frame from the live workflow capture showing the failed transition](screenshots/blocked-in-jira.png)

The table reports selected REST transition attempts. I also clicked **Done** in the browser on the failed GRID-7 review. Jira displayed the four disputes, 2.151 kWh, revision 1 and the first twelve digest characters. Replaying the same transition through Jira while the preview was green returned the same refusal.

[Redacted records from Jira](proof/jira-workflow.json) · [MCP check](proof/mcp-check.json) · [Repeat with your own issue keys](../judge-kit/README.md)

## What changed on GRID-7

The approved cutover was **14:00**. The proposed time was **14:20**. The work order and all readings use UTC+10. MeterTrace calculated 8.862 kWh on each side.

| Register | Authorized | Proposed | Proposed − authorized |
| --- | ---: | ---: | ---: |
| REG-K4 | 4.429 kWh | 6.580 kWh | +2.151 kWh |
| REG-K7 | 4.433 kWh | 2.282 kWh | −2.151 kWh |
| **Both** | **8.862 kWh** | **8.862 kWh** | **0.000 kWh** |

The disputed interval starts were 14:00, 14:05, 14:10 and 14:15. Their energy adds up to 536 + 551 + 537 + 527 = **2,151 Wh**. The 14:10 what-if left 1,087 Wh disputed. The 14:00 what-if cleared all four in the simulation. The real issue still held revision 1.

An external TypeScript SDK client used the [Forge MCP endpoint](MCP_INTEGRATION.md). It read revision 1, simulated the authorized boundary, and read revision 1 again. The digest, status, gate, source state and quantity were unchanged on reread. No external model interpreted the results.

Changing just the proposed effective time on the Jira description invalidated the old review. After **Re-verify against Jira**, the correct schedule assigned the four readings to REG-K7. Each row is marked *Resolved mismatch*. The changed input also has a new digest.

![Corrected effective time and four resolved rows in the live issue panel](screenshots/four-corrections.jpg)

![Both revisions in the live issue panel](screenshots/review-history.jpg)

![Jira in Done with the corrected review](screenshots/cleared.jpg)

## A zero and a missing value mean different things

An initial run on GRID-8 exposed a defect in the search projection. The interface correctly displayed unknown energy, but the older projection still had numeric zeros. Production 2.6.0 omits the quantity for unknown and stale results. We repeated the review on the **unchanged** 14-row file and checked the updated Jira property. Older sites should re-verify affected records to republish them.

The queries below were restricted to GRID-7 and GRID-8.

| JQL predicate | Returned |
| --- | --- |
| `meterTraceMisassignedWh = 0` | GRID-7 only |
| `meterTraceVerdict = INSUFFICIENT_EVIDENCE` | GRID-8 only |
| `meterTraceGate = BLOCKED` | GRID-8 only |

On GRID-9 the [industrial example](INDUSTRIAL.md) produced 75,210 Wh and a separate refusal. Search can lag or be edited. The transition decision uses Forge storage and live Jira context.

## What a local check proves

Run `npm ci`, then `node --require tsx/cjs --test tests/productionReceipts.test.ts`. The test replays the published fixtures using the current input parser. It checks each recorded input digest and decision, the MCP what-if and the separation of zero from missing evidence.

The files are selected observations with account, site and authentication details excluded. They are neither signed receipts nor independent attestations. The local test does not contact Jira. To test enforcement independently, install the app and add the validator on a dedicated test workflow as described in [the judge kit](../judge-kit/README.md).
