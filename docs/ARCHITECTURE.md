# MeterTrace Technical Architecture (`v2.2.0`)

## 1. System Overview

MeterTrace runs 100% inside **Atlassian Forge** (`nodejs24.x`, **Runs on Atlassian Eligible**) with zero external egress, zero third-party API keys, and zero paid LLM dependencies. A single deterministic TypeScript domain core powers the Custom UI workbench, the Jira workflow validator, Jira event triggers, and Atlassian Rovo / MCP actions.

```text
Jira Cloud UI                     Atlassian Rovo / External MCP       Jira Platform & Workflow
  ├─ jira:globalPage                ├─ rovo:mcp (mcp.atlassian.com)     ├─ jira:workflowValidator
  └─ jira:issuePanel                ├─ rovo:agent (MeterTrace Reviewer) ├─ jira:entityProperty (JQL)
         │                          └─ rovo:skill (SKILL.md)            ├─ avi:jira:updated:issue
         ▼                                     │                        └─ avi:jira:deleted:issue
  Forge Resolver (src/index.ts)                ▼                                    │
         │                        MCP Action Handlers (src/index.ts)                ▼
         │                          ├─ review-meter-change                 Release Validator &
         │                          └─ compare-cutover-boundary            Event Triggers
         │                                     │                         (src/releaseValidator.ts)
         └──────────────────────┬──────────────┴────────────────────────────────────┘
                                ▼
                    Review Store & Context Services
                      ├─ Work-Order Context Extractor (workOrderContext.ts / workOrderExtractor.ts)
                      ├─ Re-verify Merge & Diff Engine (reverify.ts)
                      ├─ Material-Change Fingerprinter (materialChange.ts — SHA-256)
                      ├─ Caller Jira AuthZ Gate (api.asUser() GET /rest/api/3/issue/{id})
                      ├─ Forge KVS (@forge/kvs: sample:<accountId>, issue:<issueId>)
                      └─ Deterministic Replay Engine (meterReplayEngine.ts, csvParser.ts)
```

---

## 2. Work-Order Context Extraction & Zero-Guessing Policy (`src/domain/workOrderExtractor.ts`, `src/services/workOrderContext.ts`)

- Reads the live Jira issue as the authenticated caller (`api.asUser()`): `summary`, Atlassian Document Format (`description`, flattened via `adfToPlainText`), and eligible CSV/TSV attachments (`<= 512 KB`).
- Extracts **meter / NMI ID**, **outgoing register**, **incoming register**, **authorized work-order cutover**, **proposed standing-data effective time**, and the **interval readings CSV**.
- Attaches explicit provenance (`source` + quoted `evidence` sentence) to every extracted value and preserves explicit UTC offsets (`Z`, `+10:00`, `+09:30`, `-05:00`) verbatim.
- **Never guesses:** Missing fields are surfaced explicitly in `missingFields` and left blank in the UI binding form so an incomplete work order evaluates deterministically to `INSUFFICIENT_EVIDENCE` (`BLOCKED`) rather than silently inheriting sample data.

---

## 3. Deterministic Replay Semantics (`src/domain/meterReplayEngine.ts`, `src/domain/csvParser.ts`)

- **Strict timestamp validation:** Rejects naive timestamps without explicit UTC offsets (`MISSING_TIMEZONE_OFFSET`), invalid calendar dates (e.g. Feb 30), and impossible offsets (`> +14:00` or minutes `> 59`).
- **Half-open validity windows:** Every register segment `[start, end)` includes `start` and excludes `end`. A reading at `t === cutoverTime` maps strictly to the incoming register.
- **Exact integer Watt-hour (`Wh`) arithmetic:** Stores, sums, and diffs non-negative safe integer `Wh` values to prevent floating-point rounding drift; formats `kWh` strictly at display boundaries.
- **CSV hardening:** Supports CSV and TSV with optional header rows, `#` comments, CRLF/LF line endings, and strips leading UTF-8 BOM (`\uFEFF`) from spreadsheet exports.
- **Typed verdict & defect taxonomy:**
  - `PASSED`: zero errors and zero sufficiency defects.
  - `FAILED`: `REGISTER_MISASSIGNMENT`, `OVERLAPPING_MAPPING`, `COVERAGE_GAP`, or `DUPLICATE_INTERVAL`.
  - `INSUFFICIENT_EVIDENCE`: missing cutover timestamp, empty series, invalid timestamp/offset, non-integer Wh, or invalid register window.
- **Audit reproducibility:** Computes canonical SHA-256 `inputDigest` over `POLICY_VERSION`, normalized cutovers/segments, and sorted UTC intervals, plus row-level `changeSincePreviousRun` diffs (`RESOLVED_MISMATCH`, `NEW_MISMATCH`, `ASSIGNMENT_CHANGED`, `NEW_INTERVAL`).

---

## 4. Dual-Layer Settlement Release Gate (`src/domain/releaseGate.ts`, `src/releaseValidator.ts`)

MeterTrace separates **portfolio discovery** from **authoritative workflow enforcement**:

1. **Portfolio JQL index (`jira:entityProperty`, advisory search):**
   - Collapses every issue-bound verification to `CLEAR`, `BLOCKED`, or `STALE` and publishes it to the `metertrace` Jira issue property (`meterTraceGate`, `meterTraceVerdict`, `meterTraceMisassignedWh`) using `api.asApp()`.
   - Writing as the app ensures Jira marks the event `selfGenerated` so publishing the gate never triggers false staleness.
   - Enables cross-project queries such as `meterTraceGate = BLOCKED ORDER BY updated DESC`.
2. **Enforced Jira workflow gate (`jira:workflowValidator`, authoritative):**
   - Attach **MeterTrace settlement release gate** to any release transition (for example *Release for settlement*).
   - Reads the authoritative verification record directly from **Forge KVS** (`issue:<issueId>`), never from the user-editable Jira issue property.
   - **Race-free live freshness check:** Even when KVS shows `CLEAR`, the validator queries the live Jira issue (`api.asApp().requestJira`) and compares its live SHA-256 `materialFingerprint` against `record.sourceMaterialFingerprint` before returning `{ result: true }`. This closes the window between a material Jira edit and asynchronous `avi:jira:updated:issue` trigger delivery.
   - **Strictly fail-closed:** Blocks the transition with exact diagnostic counts (misassigned intervals + kWh, overlaps, gaps, duplicates, staleness reason, or insufficient evidence) and revision tag (`Rev #N, sha256:...`) whenever KVS is unreadable, live Jira state is unavailable, or the gate is anything other than fresh `CLEAR`.

---

## 5. Material-Change Staleness & Fail-Closed Re-Verification (`src/domain/materialChange.ts`, `src/domain/reverify.ts`)

- **Zero-noise staleness:** Computes a canonical SHA-256 `materialFingerprint` over `summary`, flattened `description`, and sorted attachment metadata (`id:filename:size`). Non-material Jira updates (`assignee`, `priority`, `labels`, `status`) do not invalidate a passing verification.
- **Live re-read on Re-verify:** Clicking **Re-verify against Jira** calls `readWorkOrderContextAsUser` to re-extract the live ticket and CSV attachment, computes exact field-level `InputChange` diffs (`from -> to` + quoted sentence provenance), persists `inputChangesFromJira` into the new audit revision, and recomputes the gate.
- **Fail-closed error handling:** If Jira context cannot be read (`502`), an attachment exceeds 512 KB / fails HTTP fetch (`422`), or the live attached CSV fails validation (`422`), re-verification aborts without clearing `STALE` or falling back to old passing intervals.
- **Anti-bypass comment writeback (`postVerificationCommentAsUser`):**
  - Refuses (`409 Conflict`) to post verification evidence notes while a review is `STALE_SOURCE_UPDATED` or `SOURCE_DELETED`.
  - On `FRESH` reviews, stores comment timestamps under an isolated Forge KVS key (`comment:<issueId>`) rather than overwriting `issue:<issueId>`, eliminating lost-update races against concurrent staleness triggers, deletions, or new audit revisions.

---

## 6. Forge Storage, Access Control & Atlassian MCP (`src/services/reviewStore.ts`, `src/index.ts`)

- **Key isolation:**
  - `sample:<accountId>`: per-installation, per-caller sandbox state.
  - `issue:<issueId>`: bound to immutable numeric Jira issue ID so issue key renames (`GRID-42` -> `OPS-99`) preserve audit continuity.
- **Per-call caller authorization:** Every issue-bound UI resolver, Global Page list item, comment writeback, and Rovo/MCP invocation validates caller visibility via `api.asUser().requestJira('/rest/api/3/issue/{idOrKey}')` before reading Forge KVS.
- **External MCP & Rovo (`rovo:mcp`, `rovo:agent`, `rovo:skill`):**
  - Exposes `review-meter-change` (`actionVerb: GET`) and `compare-cutover-boundary` (`actionVerb: GET`, `simulationOnly: true`) over Atlassian Rovo MCP (`https://mcp.atlassian.com/v1/mcp`, OAuth 2.1 + PKCE). See [docs/MCP_INTEGRATION.md](MCP_INTEGRATION.md) for site-admin setup and client snippets.
  - Anonymous agent invocations without `accountId` receive an ephemeral in-memory sample record (`ephemeralSampleRecord()`) and never write to Forge KVS.
