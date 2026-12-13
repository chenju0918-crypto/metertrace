# MeterTrace

**Verify interval electricity meter changes against work-order cutovers before settlement.**

Built on **Atlassian Forge** (`nodejs24.x`) for **Codegeist 2026: Build with context. Ship with confidence.** (*Apps for Specialized Industries* + *Best App with Atlassian MCP*).

---

## The Problem

When a field electricity meter is replaced or reconfigured, a settlement ledger can show **zero total kilowatt-hour discrepancy** (`0.000 kWh` net delta) while individual intervals are billed to the wrong register or settlement period.

For example:
- Authorized work-order cutover: `2026-12-10T10:00:00Z` (`REG-A1` -> `REG-B2`)
- Proposed standing-data effective time: `2026-12-10T10:30:00Z`
- Interval series: twenty-four 5-minute intervals (`09:30Z`–`11:25Z`), `500 Wh` each (`12.000 kWh` total)
- Result: **Total energy delta = `0.000 kWh`**, yet **6 readings (`3.000 kWh`) between `10:00Z` and `10:25Z` were assigned to `REG-A1` instead of `REG-B2`.**

MeterTrace surfaces that exact boundary discrepancy inside Jira Cloud and Rovo/MCP in under 30 seconds.

> **The ledger balances perfectly. The settlement is still wrong. MeterTrace catches the error before release.**

- **Judges:** start with the [Judge Kit](judge-kit/README.md) (copy-paste work order, interval CSV, negative case, expected numbers).
- **Why totals are not enough:** [synthetic detection benchmark](docs/BENCHMARK.md): a totals-only check flags 0 of 16 defective cutovers; MeterTrace flags 16 of 16 with no false alarms on the 4 correct ones.

---

## Live Screenshots (Production Jira Cloud v2.1.0 + Rovo MCP)

### 1. Jira Global Page — Cutover Verification & Settlement Release Gate Sidebar
![MeterTrace Global Page running live on Jira Cloud](docs/screenshots/01-metertrace-global-page-live.png)

### 2. Automatic Context Extraction from the Jira Work Order (with Sentence Provenance)
![MeterTrace reading meter, registers, cutover timestamps and CSV attachment straight from GRID-5](docs/screenshots/02-metertrace-work-order-context-extraction.png)

### 3. Settlement Release Gate (`BLOCKED` / `STALE` / `CLEAR`) on Live Jira Issue
![MeterTrace Issue Panel bound to GRID-5 with BLOCKED settlement release gate](docs/screenshots/03-metertrace-settlement-release-gate.png)

### 4. Portfolio-Wide JQL Search (`meterTraceGate = BLOCKED`)
![Native Jira JQL search returning blocked work orders across the site](docs/screenshots/04-metertrace-jql-blocked-gate.png)

### 5. Automatic Stale Verification Trigger (`avi:jira:updated:issue`)
![Automatic stale verification banner triggered when GRID-5 transitions to In Progress](docs/screenshots/05-metertrace-stale-trigger-live.png)

### 6. Live Rovo Chat (`MeterTrace Reviewer`) Invoking Forge MCP Tools on `GRID-5`
![Live Rovo MCP what-if comparison returning FAILED to PASSED on GRID-5](docs/screenshots/06-metertrace-rovo-mcp-live.png)

### 7. Atlassian Studio Tools Registry — `MeterTrace` Forge & MCP Tools Live
![MeterTrace tools registered live inside Atlassian Studio Tools](docs/screenshots/07-metertrace-studio-mcp-tools.png)

---

## Architecture & Atlassian Capabilities

- **Context from the Jira work order (`src/domain/workOrderExtractor.ts`, `src/services/workOrderContext.ts`)**: When a ticket has no review yet, MeterTrace reads the work order as the current user (summary, ADF description and attachments) and proposes every input itself: meter / NMI, outgoing and incoming registers, the authorized field cutover, the proposed standing-data timestamp, and the interval CSV attachment. Each value is shown with its source and the exact sentence it was read from. Values that are not in the ticket are flagged, never guessed, and explicit UTC offsets such as `+10:00` are preserved verbatim.
- **Settlement release gate (`src/domain/releaseGate.ts`)**: Every verification collapses to `CLEAR`, `BLOCKED` or `STALE` and is written to the `metertrace` issue property, which is indexed with `jira:entityProperty`. Operations teams can query the whole portfolio in Jira: `meterTraceGate = BLOCKED`. The gate is written as the app, so it never trips MeterTrace's own staleness trigger.
- **Gate enforced in the workflow (`jira:workflowValidator`, `src/releaseValidator.ts`)**: Attach *MeterTrace settlement release gate* to a transition such as *Release for settlement* and Jira rejects it unless the latest verification is fresh and CLEAR. The validator reads MeterTrace's authoritative record from Forge storage, not the issue property, so editing the property cannot bypass it. It fails closed if the record cannot be read.
- **Re-verify really re-reads the ticket (`src/domain/reverify.ts`)**: *Re-verify against Jira* extracts the work order again, re-reads the interval CSV, reports every input that changed (with the sentence it came from), records the changes in the audit revision, and only then recomputes the gate.
- **Only material edits make a verification stale (`src/domain/materialChange.ts`)**: a SHA-256 fingerprint over summary, description and attachments decides staleness. Re-assigning a ticket, changing priority or moving it across the board no longer flips the gate.
- **Forge Custom UI (`jira:globalPage` + `jira:issuePanel`)**: Shared React + TypeScript interface rendered under **Apps → MeterTrace** (for immediate empty-site evaluation via one-click sample review) and directly on any Jira issue.
- **Deterministic Replay Engine (`src/domain/meterReplayEngine.ts`)**:
  - Strict ISO-8601 timestamp parsing requiring explicit UTC offsets (`Z` or `±HH:MM`).
  - Half-open validity windows `[start, end)` so readings at the cutover instant map strictly to the incoming register.
  - Integer Watt-hour (`Wh`) arithmetic eliminating floating-point drift.
  - Typed status classification: `PASSED`, `FAILED` (`REGISTER_MISASSIGNMENT`, `OVERLAPPING_MAPPING`, `COVERAGE_GAP`, `DUPLICATE_INTERVAL`), or `INSUFFICIENT_EVIDENCE`.
  - Canonical SHA-256 `inputDigest` and row-level diffs (`changedSincePreviousRun`) across revisions.
- **Forge KVS & Event Triggers (`src/services/reviewStore.ts`, `src/index.ts`)**:
  - Caller-scoped sample sandbox records (`sample:<accountId>`) separated visually and logically from issue-bound records (`issue:<issueId>`).
  - Subscribes to `avi:jira:updated:issue` and `avi:jira:deleted:issue` triggers and checks live Jira `fields.updated` on open/recheck so previously passing reviews are flagged **Stale** when the underlying Jira work order changes.
  - Re-validates caller Jira permissions (`api.asUser()`) before reading or modifying any issue-bound review.
  - Posts structured verification evidence comments directly onto Jira issues.
- **Atlassian MCP & Rovo (`rovo:mcp`, `rovo:agent`, `rovo:skill`, `action`)**:
  - Exposes `review-meter-change` and `compare-cutover-boundary` (read-only what-if replay) via `rovo:mcp` and `rovo:agent` (`MeterTrace Reviewer`), packaged with a reusable `SKILL.md` (`skills/meter-change-audit/SKILL.md`).
- **Zero External Egress**: Uses Forge Storage (`@forge/kvs`), Forge product APIs (`@forge/api`), and self-hosted static fonts (`@fontsource/ibm-plex-sans`, `@fontsource/ibm-plex-mono`) with zero external API keys or paid LLM dependencies.

---

## Judge Quick-Start & Testing Instructions

- **Official Forge Installation Link (Jira Cloud, Production `v2.1.0`, Runs on Atlassian Eligible):**  
  [Install MeterTrace on Jira Cloud](https://developer.atlassian.com/console/install/dcd8ed06-0f47-47fb-9cb2-2707461a9d68?signature=AYABeLDvfKPvUjuSxzflQK%2FVJNUAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBqoQCJ3SKyt0Z18phvIVOiQAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDIuio8%2FMzAklzFw6twIBEIA7WDqIszhtQk4L6zq%2BJz7YPJ23HhvdzdqjfJO1FmhiTTLKSRID80xlKBt%2BuHUw7D9KB%2F3hWinrl0W2nbkAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgGMzwowUlz%2Fc%2FzK0xCqK3o9AAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMMGEeLb%2FGE%2FckAZ3zAgEQgDsyAEGt90Xj2pxgvXeTehmuhMcxVsOZQw1WsrIEiyCKe6KZBT73TelDk4eQ9xisBnlNf1T5SIKIDvucdgAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAQrLn6A0o90VX%2FLtuBmjTxQAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAx1tpC%2B7UriED7pAwwCARCAO01ajN5PQN%2FKk0GhwNyLEWNBgTgRfCx5Ai9kM%2FDmJpjUijQw%2FwsF9OU6Q02FkP1eGCdXDahudwTpPGshAgAAAAAMAAAQAAAAAAAAAAAAAAAAAE2r8ebXqXb%2BUdeA5xweOwD%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADJKvPbitN5ouXGRdAmN6ccP%2BmyeYnfGMGuP8zamEvk5uY18Sy0qDbVAgBpUnt0e37dt59ylhdZPsCaVw3%2BblOKtjyM%3D&product=jira)
- **Privacy Policy:** [PRIVACY.md](./PRIVACY.md) (Zero external egress; no personal data stored)

### 1. 30-Second Sample Walkthrough (Works on an Empty Jira Site)
1. Install the app on your Jira Cloud test site using the submitted Forge installation link.
2. In Jira top navigation, open **Apps → MeterTrace**.
3. Click **Create sample review**.
   - Expected initial state: `FAILED` · **Total ledger delta: `0.000 kWh`** · **Energy on wrong register: `3.000 kWh` (`6` misassigned intervals)**.
4. Edit **Proposed mapping effective time** from `2026-12-10T10:30:00Z` to `2026-12-10T10:15:00Z` and click **Recheck**.
   - Expected state: `FAILED` · **`3` misassigned intervals (`1.500 kWh`)** · **Changed since previous run: `3`** (`10:15Z`, `10:20Z`, `10:25Z` marked `Resolved in run`).
5. Edit **Proposed mapping effective time** to `2026-12-10T10:00:00Z` and click **Recheck**.
   - Expected state: `PASSED` · **`0` misassigned intervals (`0.000 kWh`)** · **Revision history** records `Rev #1 -> Rev #2 -> Rev #3` with distinct SHA-256 digests.

### 2. Live Jira Issue Workflow, Context Extraction & Staleness Check
1. Create a Jira issue whose description names the meter, the registers and both timestamps (for example: `Outgoing register: REG-K4. Incoming register: REG-K7. Authorized field cutover recorded by crew lead: 2026-12-11T14:00:00+10:00. Proposed standing-data register effective timestamp from MDM change request CR-8104: 2026-12-11T14:20:00+10:00.`) and attach an interval CSV (`interval_start,wh,duration_minutes`).
2. Open the **MeterTrace Verification** issue panel. The **Read from `<ISSUE-KEY>`** table shows every input extracted from the ticket with its source sentence; the form is prefilled from it.
3. Click **Run & bind review to `<ISSUE-KEY>`**. The **Settlement release gate** shows `BLOCKED` or `CLEAR`; **All blocked work orders (JQL)** opens `meterTraceGate = BLOCKED` in Jira search.
4. Click **Post verification note to Jira issue** to append a structured evidence panel to the ticket comments.
5. Transition or edit the Jira issue, then reopen the panel: the Forge trigger marks the review **Stale** (gate `STALE`, naming the changed field). Click **Re-verify against Jira**.

### 3. Rovo & Atlassian MCP Verification
- **In Rovo Chat / Rovo Studio**: Invoke **MeterTrace Reviewer** (or attach skill `meter-change-audit`) and ask:
  - *"Check SAMPLE meter change review"*
  - *"What if the proposed cutover changes to 2026-12-10T10:15:00Z?"*
- **Via Atlassian MCP (`rovo:mcp`)**: Connect an MCP-compatible client (after enabling Rovo MCP in site admin) and invoke tools `review-meter-change` (`issueKey: "SAMPLE"` or `"<ISSUE-KEY>"`) and `compare-cutover-boundary` (`proposedCutoverIso: "2026-12-10T10:15:00Z"`).

---

## Local Development & Verification

```bash
# Install dependencies and run backend typecheck + deterministic engine tests
npm install
npm run typecheck
npm test

# Install frontend dependencies and build Custom UI bundle
cd frontend
npm install
npm run build
```

Deploy and install to an Atlassian Cloud developer site (after `forge login` and `forge register`):

```bash
npm run build
forge lint
forge deploy
forge install
```

---

## License

MIT License — see [LICENSE](./LICENSE).
