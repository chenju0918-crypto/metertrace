# MeterTrace

**Can you make the error disappear by removing four rows?** Try the [judge kit](judge-kit/README.md).

| MTR-9120 evidence | Wrong register | Decision |
| --- | ---: | --- |
| 18 reads, proposed cutover 20 minutes late | 2.151 kWh | Hold and correct the time |
| 14 reads, disputed window omitted | Unknown | Hold and request a complete export |
| 18 reads, corrected time | 0.000 kWh | Clear the configured Jira transition |

A metering analyst can inspect each assignment in Jira before approving a work order.
The control covers the supplied export and checks continuity and cutover alignment.
It cannot detect an omitted outer period without an independent expected range.
It does not write to a billing system or estimate missing readings.

[AEMO's Metrology Procedure Part B](https://www.aemo.com.au/-/media/files/electricity/nem/retail_and_metering/market_settlement_and_transfer_solutions/2026/metrology-procedure-part-b-v8-11.pdf)
describes validation and substitution of metering data. This example uses synthetic data
and demonstrates a review control, without claiming market certification or measured savings.

After upgrading, re-verify existing Jira reviews before release. The workflow checks the
current policy even if the indexed Jira property still reflects a previous review.

**Verify electricity meter cutovers against Jira work orders and interval readings—and enforce the settlement release gate inside Jira workflows.**

Built on **Atlassian Forge** (`nodejs24.x`, **Runs on Atlassian Eligible**) for **Codegeist 2026: Build with context. Ship with confidence.** (*Apps for Specialized Industries* + *Best App with Atlassian MCP*).

> **The ledger balances perfectly. The settlement is still wrong. MeterTrace catches the error—and blocks release—before billing runs.**

- **Judges (5-minute test kit):** [Judge Kit](judge-kit/README.md) (copy-paste work order, interval CSV, corrected description, negative case, expected numbers)
- **Quantified detection proof (synthetic):** [Synthetic Detection Benchmark](docs/BENCHMARK.md) — totals-only reconciliation flags **0 / 16** defective cutovers; MeterTrace flags **16 / 16** (`40,031 Wh`) with **0 false alarms** on the 4 valid cases
- **External MCP setup (`rovo:mcp`):** [MCP Integration Guide](docs/MCP_INTEGRATION.md) (`https://mcp.atlassian.com/v1/mcp`, OAuth 2.1 PKCE, exact tool contracts)
- **Architecture & security invariants:** [Technical Architecture](docs/ARCHITECTURE.md)

---

## The Problem

When a field electricity meter is replaced or reconfigured, a settlement ledger can show **zero total kilowatt-hour discrepancy** (`0.000 kWh` net delta) while individual intervals are billed to the wrong register or settlement period.

For example:
- Authorized work-order cutover: `2026-12-10T10:00:00Z` (`REG-A1` -> `REG-B2`)
- Proposed standing-data effective time: `2026-12-10T10:30:00Z`
- Interval series: twenty-four 5-minute intervals (`09:30Z`–`11:25Z`), `500 Wh` each (`12.000 kWh` total)
- Result: **Total energy delta = `0.000 kWh`**, yet **6 readings (`3.000 kWh`) between `10:00Z` and `10:25Z` were assigned to `REG-A1` instead of `REG-B2`.**

MeterTrace surfaces that exact boundary discrepancy inside Jira Cloud and Rovo/MCP in under 30 seconds, tracks material edits automatically, and enforces a fail-closed Jira workflow validator so defective or stale work orders cannot be released for settlement.

---

## Live Screenshots (Production Jira Cloud + Rovo MCP)

### 1. Jira Global Page — Cutover Verification & Settlement Release Gate Sidebar
![MeterTrace Global Page running live on Jira Cloud](docs/screenshots/01-metertrace-global-page-live.png)

### 2. Automatic Context Extraction from the Jira Work Order (with Sentence Provenance)
![MeterTrace reading meter, registers, cutover timestamps and CSV attachment straight from GRID-5](docs/screenshots/02-metertrace-work-order-context-extraction.png)

### 3. Settlement Release Gate (`BLOCKED` / `STALE` / `CLEAR`) on Live Jira Issue
![MeterTrace Issue Panel bound to GRID-5 with BLOCKED settlement release gate](docs/screenshots/03-metertrace-settlement-release-gate.png)

### 4. Portfolio-Wide JQL Search (`meterTraceGate = BLOCKED`)
![Native Jira JQL search returning blocked work orders across the site](docs/screenshots/04-metertrace-jql-blocked-gate.png)

### 5. Automatic Stale Verification Trigger (`avi:jira:updated:issue`)
![Automatic stale verification banner triggered on Jira work order update](docs/screenshots/05-metertrace-stale-trigger-live.png)

### 6. Live Rovo Chat (`MeterTrace Reviewer`) Invoking Forge MCP Tools on `GRID-5`
![Live Rovo MCP what-if comparison returning FAILED to PASSED on GRID-5](docs/screenshots/06-metertrace-rovo-mcp-live.png)

### 7. Atlassian Studio Tools Registry — `MeterTrace` Forge & MCP Tools Live
![MeterTrace tools registered live inside Atlassian Studio Tools](docs/screenshots/07-metertrace-studio-mcp-tools.png)

### 8. Atlassian Administration — MCP External Tool Exposure Enabled
![Atlassian Administration showing Expose tools to MCP-compatible apps Enabled for MeterTrace](docs/screenshots/08-atlassian-admin-mcp-tools-enabled.png)

### 9. Enforced Workflow Release Gate (`jira:workflowValidator`) Attached in Jira
![MeterTrace settlement release gate attached under Validate details on GRID workflow Done transition](docs/screenshots/09-jira-workflow-validator-rule.png)

### 10. Live Transition Blocked on `GRID-5` (Authoritative Forge KVS Enforcement)
![Jira natively rejecting Done transition on blocked GRID-5 with exact MeterTrace kWh and SHA-256 digest](docs/screenshots/10-jira-workflow-transition-blocked-live.png)

---

## Key Capabilities (`v2.4.0`)

- **Build with context (`src/domain/workOrderExtractor.ts`, `src/services/workOrderContext.ts`)**: Reads the Jira issue as the current user (`summary`, ADF `description`, and CSV/TSV attachments `<= 512 KB`) and proposes meter/NMI, outgoing/incoming registers, authorized cutover, proposed standing-data timestamp, and interval reads with exact quoted source sentences. Missing inputs are flagged and left blank—never guessed or backfilled from sample data.
- **Live-fingerprint workflow-enforced release gate (`jira:workflowValidator`, `src/releaseValidator.ts`)**: Attach *MeterTrace settlement release gate* to a release transition (e.g. *Release for settlement*). The validator reads the authoritative record directly from **Forge KVS** (never the user-editable issue property), verifies the live Jira issue's SHA-256 material fingerprint via `api.asApp().requestJira` to close the async trigger delivery window, and fails closed with exact defect counts (misassigned kWh, overlaps, gaps, duplicates, staleness, or insufficient evidence) and revision digest.
- **Portfolio-wide JQL indexing (`jira:entityProperty`, `src/domain/releaseGate.ts`)**: Publishes `CLEAR`, `BLOCKED`, or `STALE` to the `metertrace` issue property as the app (`meterTraceGate = BLOCKED ORDER BY updated DESC`) without tripping MeterTrace's own staleness trigger.
- **Zero-noise material staleness (`src/domain/materialChange.ts`)**: Computes a canonical SHA-256 fingerprint over `summary`, `description`, and `attachment` metadata. Re-assigning a ticket, changing priority, adding labels, or transitioning status never causes false `STALE` alerts.
- **Fail-closed live Re-verify with audit provenance (`src/domain/reverify.ts`, `src/index.ts`)**: Clicking **Re-verify against Jira** re-reads the live Jira work order and CSV attachment, records exact `from -> to` input diffs (`inputChangesFromJira`) in the Revision History table, and fails closed (`422` / `502`) if an attachment is corrupted, oversized, or unreadable rather than clearing `STALE` with old readings.
- **Anti-bypass evidence comments (`src/services/reviewStore.ts`)**: Refuses (`409 Conflict`) to post verification notes while a review is `STALE` and stores comment metadata under an isolated KVS key (`comment:<issueId>`) so posting a comment can never clobber concurrent triggers/revisions or overwrite `sourceMaterialFingerprint`.
- **Deterministic Replay Engine (`src/domain/meterReplayEngine.ts`, `src/domain/csvParser.ts`)**:
  - Strict ISO-8601 parsing requiring explicit UTC offsets (`Z` or `±HH:MM`, rejecting invalid calendar dates and impossible offsets like `+14:30`).
  - Half-open `[start, end)` validity windows so readings at the exact cutover instant map strictly to the incoming register.
  - Exact integer Watt-hour (`Wh`) math and UTF-8 BOM-safe CSV/TSV parsing.
  - Typed verdicts (`PASSED`, `FAILED`, `INSUFFICIENT_EVIDENCE`), SHA-256 `inputDigest`, and row-level `changeSincePreviousRun` diffs.
- **Atlassian MCP & Rovo (`rovo:mcp`, `rovo:agent`, `rovo:skill`, `action`)**:
  - Exposes read-only `review-meter-change` (`issueKey`) and `compare-cutover-boundary` (`issueKey`, `proposedCutoverIso`) via Atlassian Rovo MCP (`https://mcp.atlassian.com/v1/mcp`, OAuth 2.1 PKCE) and `MeterTrace Reviewer`, with per-call `api.asUser()` Jira permission enforcement and non-persisted anonymous sample handling.
- **Runs on Atlassian Eligible**: Zero external egress, zero external API keys, zero paid LLM dependencies, self-hosted `@fontsource/ibm-plex-sans` and `@fontsource/ibm-plex-mono` fonts.

---

## Automated Verification & Test Matrix (`58 / 58` Passing)

Run locally with `npm run typecheck`, `npm test`, and `npm run build:frontend`:

| Test Suite | Tests | Coverage |
| --- | ---: | --- |
| `tests/meterReplayEngine.test.ts` | 7 | `0.000 kWh` net delta vs `3.000 kWh` misassignment, stepwise `10:30Z -> 10:15Z -> 10:00Z` row diffs & SHA-256 digests, half-open `[start, end)` boundary, mixed `+10:00`/`Z` offsets, overlaps/gaps/duplicates, `INSUFFICIENT_EVIDENCE` validation, CSV round-trip |
| `tests/workOrderContext.test.ts` | 6 | Sentence-provenance extraction from summary/description, zero-guessing on missing fields, verbatim UTC offset preservation, ADF flattening, CSV attachment selection & 512 KB cap, release gate collapse |
| `tests/actionsAndSecurity.test.ts` | 3 | Per-caller `sample:<accountId>` isolation, Jira key rename survival (`GRID-42 -> OPS-99`), `api.asUser()` authorization blocking, `selfGenerated` event filtering, read-only MCP action invariants |
| `tests/releaseValidator.test.ts` | 7 | Blocks unverified issues, misassigned kWh, stale reviews, insufficient evidence; allows only fresh `CLEAR`; fails closed on storage error or missing issue ID |
| `tests/reverifyAndStale.test.ts` | 13 | Live re-read merge & `from -> to` diff provenance, CSV edit detection, material-change field filtering vs non-material edits (status/assignee/priority), SHA-256 material fingerprint stability, ephemeral anonymous agent calls |
| `tests/securityAndEdgeCases.test.ts` | 13 | `409 Conflict` anti-bypass on stale comment posting, concurrent material edit guard, isolated `comment:<issueId>` non-clobbering & non-resurrection guarantees (fingerprinted & legacy), live Jira fingerprint freshness check in `jira:workflowValidator`, fail-closed validator on Jira error, accurate overlap/gap/duplicate validator wording, fail-closed `422`/`502` re-verify on corrupt/oversized/unreadable CSV, Judge Kit negative case (`MTR-7731`), Excel UTF-8 BOM CSV, `+14:30` offset rejection, unauthorized caller blocks across MCP & re-verify |
| `tests/window.test.ts` | 9 | Missing reads, overlap, duration, alignment and controls |
| **Total** | **58** | **58 / 58 pass (`0` failures), `tsc --noEmit` clean, `vite build` clean** |

---

## Judge Quick-Start & Testing Instructions

- **Official Forge Installation Link (Jira Cloud, Runs on Atlassian Eligible):**  
  [Install MeterTrace on Jira Cloud](https://developer.atlassian.com/console/install/dcd8ed06-0f47-47fb-9cb2-2707461a9d68?signature=AYABeLDvfKPvUjuSxzflQK%2FVJNUAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBqoQCJ3SKyt0Z18phvIVOiQAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDIuio8%2FMzAklzFw6twIBEIA7WDqIszhtQk4L6zq%2BJz7YPJ23HhvdzdqjfJO1FmhiTTLKSRID80xlKBt%2BuHUw7D9KB%2F3hWinrl0W2nbkAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgGMzwowUlz%2Fc%2FzK0xCqK3o9AAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMMGEeLb%2FGE%2FckAZ3zAgEQgDsyAEGt90Xj2pxgvXeTehmuhMcxVsOZQw1WsrIEiyCKe6KZBT73TelDk4eQ9xisBnlNf1T5SIKIDvucdgAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAQrLn6A0o90VX%2FLtuBmjTxQAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAx1tpC%2B7UriED7pAwwCARCAO01ajN5PQN%2FKk0GhwNyLEWNBgTgRfCx5Ai9kM%2FDmJpjUijQw%2FwsF9OU6Q02FkP1eGCdXDahudwTpPGshAgAAAAAMAAAQAAAAAAAAAAAAAAAAAE2r8ebXqXb%2BUdeA5xweOwD%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADJKvPbitN5ouXGRdAmN6ccP%2BmyeYnfGMGuP8zamEvk5uY18Sy0qDbVAgBpUnt0e37dt59ylhdZPsCaVw3%2BblOKtjyM%3D&product=jira)
- **Privacy Policy:** [PRIVACY.md](./PRIVACY.md) (Zero external egress; no personal data stored)
- **Step-by-Step Judge Kit (5 min):** See [judge-kit/README.md](judge-kit/README.md) for copy-paste tickets, downloadable CSV (`MTR-9120_interval_reads.csv`), negative case (`MTR-7731`), and workflow validator setup.

### 1. 30-Second Sample Walkthrough (Empty Jira Site)
1. Install MeterTrace on your Jira Cloud test site.
2. Open **Apps → MeterTrace** and click **Create sample review**.
   - Initial state: `FAILED` · **Total ledger delta: `0.000 kWh`** · **Energy on wrong register: `3.000 kWh` (`6` misassigned intervals)**.
3. Change **Proposed mapping effective time** to `2026-12-10T10:15:00Z` -> **Recheck** (`3` misassigned / `1.500 kWh`, `Changed since previous run: 3`).
4. Change to `2026-12-10T10:00:00Z` -> **Recheck** (`PASSED` / `0.000 kWh`, `Rev #1 -> Rev #2 -> Rev #3` with SHA-256 digests).

### 2. Full Work Order, Material Staleness, Re-Verify & Workflow Gate
1. Create a Jira issue using [judge-kit/work-order-description.txt](judge-kit/work-order-description.txt) and attach [judge-kit/MTR-9120_interval_reads.csv](judge-kit/MTR-9120_interval_reads.csv).
2. Open **MeterTrace Verification** -> review quoted source sentences -> click **Run & bind review** (`FAILED`, `2.151 kWh` across `4` intervals, gate `BLOCKED`).
3. Confirm non-material edits (assignee/priority/status) keep the verification `FRESH`.
4. Update the description using [judge-kit/work-order-description-corrected.txt](judge-kit/work-order-description-corrected.txt) (`14:20` -> `14:00+10:00`): the gate flips to `STALE`. Click **Re-verify against Jira**: MeterTrace re-reads the ticket, logs `Proposed register effective time: 2026-12-11T14:20:00+10:00 → 2026-12-11T14:00:00+10:00` in Revision History, and clears the gate to **`CLEAR`**.
5. Optional: Attach **MeterTrace settlement release gate** (`jira:workflowValidator`) to your *Release for settlement* transition in a company-managed project to block any unverified, failed, or stale work order automatically.
6. Negative case: Create an issue with [judge-kit/negative-case-description.txt](judge-kit/negative-case-description.txt) and no attachment -> missing fields remain blank -> **Run & bind review** records `INSUFFICIENT_EVIDENCE` and keeps the gate `BLOCKED`.

### 3. Rovo Agent & External Atlassian MCP Verification
- **Rovo Chat / Studio:** Invoke **MeterTrace Reviewer** (skill `meter-change-audit`) with *"Review `<ISSUE-KEY>`"* or *"What if the proposed cutover for `<ISSUE-KEY>` is `2026-12-11T14:00:00+10:00`?"*.
- **External MCP Client (`rovo:mcp`):** Enable Rovo MCP + *"Expose tools to MCP-compatible apps"* for MeterTrace in Atlassian Admin, then connect via Streamable HTTP + OAuth 2.1 to `https://mcp.atlassian.com/v1/mcp` to invoke `review-meter-change` and `compare-cutover-boundary`. Full configuration and SDK snippet in [docs/MCP_INTEGRATION.md](docs/MCP_INTEGRATION.md).

---

## Local Development & Verification

```bash
# Install dependencies, run backend typecheck, and run all 58 tests
npm install
npm run typecheck
npm test

# Reproduce the judge kit & 20-case synthetic detection benchmark
npx tsx scripts/generateJudgeKit.ts

# Install frontend dependencies and build Custom UI bundle
cd frontend
npm install
npm run build
```

Deploy and install to an Atlassian Cloud developer site (after `forge login`):

```bash
npm run build
forge lint
forge deploy -e production
forge install -e production
```

---

## License

MIT License — see [LICENSE](./LICENSE).
