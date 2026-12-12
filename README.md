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

---

## Architecture & Atlassian Capabilities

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

### 1. 30-Second Sample Walkthrough (Works on an Empty Jira Site)
1. Install the app on your Jira Cloud test site using the submitted Forge installation link.
2. In Jira top navigation, open **Apps → MeterTrace**.
3. Click **Create sample review**.
   - Expected initial state: `FAILED` · **Total ledger delta: `0.000 kWh`** · **Energy on wrong register: `3.000 kWh` (`6` misassigned intervals)**.
4. Edit **Proposed mapping effective time** from `2026-12-10T10:30:00Z` to `2026-12-10T10:15:00Z` and click **Recheck**.
   - Expected state: `FAILED` · **`3` misassigned intervals (`1.500 kWh`)** · **Changed since previous run: `3`** (`10:15Z`, `10:20Z`, `10:25Z` marked `Resolved in run`).
5. Edit **Proposed mapping effective time** to `2026-12-10T10:00:00Z` and click **Recheck**.
   - Expected state: `PASSED` · **`0` misassigned intervals (`0.000 kWh`)** · **Revision history** records `Rev #1 -> Rev #2 -> Rev #3` with distinct SHA-256 digests.

### 2. Live Jira Issue Workflow & Staleness Check
1. Open any Jira issue in your test project and open the **MeterTrace Verification** issue panel.
2. Click **Run & bind review to `<ISSUE-KEY>`** (prefilled CSV can be edited freely).
3. Click **Post verification note to Jira issue** to append an immutable verification evidence panel to the ticket comments.
4. Edit the Jira issue summary or description outside the app and reload/reopen the panel to observe automatic **Stale verification** detection and **Re-verify against Jira**.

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
