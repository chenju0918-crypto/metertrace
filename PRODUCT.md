# MeterTrace — Product Specification

## Purpose
MeterTrace is an Atlassian Forge application for electricity metering change reviewers working inside Jira Cloud. It solves a common settlement integrity blind spot during field meter replacements and register reconfigurations: **the total kilowatt-hours across a billing period can reconcile to zero net difference while individual intervals are billed to the wrong register or settlement window.**

## Target Track & Theme Alignment
- **Codegeist 2026 Theme:** *Build with context. Ship with confidence.*
- **Main Category:** Apps for Specialized Industries (Energy & Utilities Metering Operations)
- **Bonus Focus:** Best App with Atlassian MCP (`rovo:mcp`), plus native Jira Rovo Agent/Skill interoperability (`rovo:agent`, `rovo:skill`)

## Core Workflow
1. **Context Capture (Jira Work Order + Register Mapping + Interval Series):**
   - Binds a metering change review to an authorized Jira work order (or creates an isolated caller-scoped sample review on a fresh test site in one click).
   - Tracks the authorized cutover timestamp independently from the proposed register mapping effective timestamp (`[start, end)` half-open validity intervals, explicit UTC offsets, integer Watt-hours).
2. **Deterministic Replay Engine:**
   - Resolves every interval reading against both the authorized work-order schedule and the proposed register mapping independently.
   - Detects register misassignments, overlapping mapping windows, coverage gaps, duplicate intervals, missing timezone offsets, and insufficient evidence.
   - Computes exact integer Wh discrepancies (`0 Wh` total ledger delta vs. `3,000 Wh` / `3.000 kWh` misassigned across 6 intervals).
3. **Interactive Verification & Revision Audit Trail:**
   - Changing the proposed effective time (e.g., `10:30Z` -> `10:15Z` -> `10:00Z`) and rechecking immediately updates the affected interval count, misassigned Wh, row-level diff (`changedSincePreviousRun`), and immutable revision history in Forge KVS.
   - Product triggers (`avi:jira:updated:issue`, `avi:jira:deleted:issue`) and live Jira revision checks mark a previously passing review as **Stale** whenever the underlying Jira work order changes.
   - Reviewers can post a deterministic evidence summary comment directly onto the linked Jira issue.
4. **Atlassian MCP & Rovo Integration:**
   - Exposes `review-meter-change` and `compare-cutover-boundary` via `rovo:mcp` and `rovo:agent`, re-checking caller Jira permissions on every invocation.

## Runs on Atlassian Posture
- Zero external API keys required.
- Zero external data egress (`@forge/kvs`, `@forge/api`, Forge Custom UI static bundle with self-hosted typography).
- No dependency on paid Forge LLM billing.
