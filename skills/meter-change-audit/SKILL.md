---
name: meter-change-audit
description: Replay electricity meter register cutovers against work-order timestamps and interval Watt-hour readings to detect settlement misassignments even when total kWh reconciles to zero.
allowed-tools: review-meter-change compare-cutover-boundary
---

# Meter Change Cutover Audit Skill

Use this workflow when a user asks whether an electricity meter change, register reconfiguration, or work-order cutover caused interval readings to land on the wrong register or settlement period.

## Workflow
1. Identify whether the user is checking a Jira issue key (e.g., `ENG-42`) or testing a proposed cutover timestamp against the saved sample review (`SAMPLE-NM-402`).
2. Call `review-meter-change` with the `issueKey` (or `"SAMPLE"` when inspecting the installation sample) to retrieve:
   - Overall verdict (`PASSED`, `FAILED`, or `INSUFFICIENT_EVIDENCE`)
   - Total ledger difference (`totalEnergyDeltaWh`) vs. misassigned interval count and misassigned energy (`misassignedWh` / `kWh`)
   - Exact overlap, coverage gap, or duplicate interval counts
   - Source staleness state (`FRESH`, `STALE_SOURCE_UPDATED`, `SOURCE_DELETED`, or `SAMPLE_SANDBOX`)
   - Verification `inputDigest` (SHA-256)
3. If the user asks a "what-if" question (for example: *"What happens if we move the proposed effective time to 10:15Z or 10:00Z?"*), call `compare-cutover-boundary` with `issueKey` and `proposedCutoverIso` (strict ISO-8601 with explicit UTC offset such as `2026-12-10T10:15:00Z`) without mutating saved state.
4. Always report **both** the total energy reconciliation delta and the misassigned Watt-hour/kWh total, plus the exact affected interval timestamps. Never infer a passing status if the record is marked `STALE_SOURCE_UPDATED` or `INSUFFICIENT_EVIDENCE`.
