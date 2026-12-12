# MeterTrace Technical Architecture

## 1. System Overview
MeterTrace runs inside Atlassian Forge (`nodejs24.x`) with zero external egress and zero external API keys:

```text
Jira Cloud UI                     Atlassian Rovo / MCP           Jira Platform Events
  ├─ jira:globalPage                ├─ rovo:agent                  ├─ avi:jira:updated:issue
  └─ jira:issuePanel                ├─ rovo:skill (SKILL.md)       └─ avi:jira:deleted:issue
         │                          └─ rovo:mcp (tools)                   │
         ▼                                  │                             ▼
  Forge Resolver (index.ts)                 ▼                      Trigger Handler
         │                        Action Handlers                  (index.ts)
         └──────────────────┬───────────────┴─────────────────────────────┘
                            ▼
                 Review Store (reviewStore.ts)
                   ├─ Caller Jira AuthZ Gate (api.asUser() GET issue)
                   ├─ Forge KVS (@forge/kvs: sample:<accountId>, issue:<issueId>)
                   └─ Deterministic Replay Engine (meterReplayEngine.ts)
```

## 2. Deterministic Replay Semantics (`src/domain/meterReplayEngine.ts`)
- **Timestamp validation:** Rejects naive timestamps without explicit UTC offsets (`Z` or `±HH:MM`) and invalid calendar components (`MISSING_TIMEZONE_OFFSET`, `INVALID_TIMESTAMP`).
- **Half-open intervals:** Every register window `[start, end)` includes `start` and excludes `end`. At `t === cutoverTime`, the reading maps strictly to the incoming register.
- **Integer Watt-hour math:** Avoids floating-point rounding drift by storing and summing integer `Wh` across intervals and formatting `kWh` at display boundaries.
- **Status & finding taxonomy:**
  - `PASSED`: zero errors and zero input sufficiency defects.
  - `FAILED`: `REGISTER_MISASSIGNMENT`, `OVERLAPPING_MAPPING`, `COVERAGE_GAP`, or `DUPLICATE_INTERVAL`.
  - `INSUFFICIENT_EVIDENCE`: missing cutover timestamp, empty series, invalid timestamp/offset, or non-integer Wh.
- **Reproducible digests:** Computes a SHA-256 `inputDigest` over `POLICY_VERSION`, normalized cutovers/segments, and sorted UTC intervals, plus row-level `changeSincePreviousRun` diffs across runs.

## 3. Forge Storage & Access Control (`src/services/reviewStore.ts`)
- **Key isolation:**
  - `sample:<accountId>`: isolated per installation and per user so concurrent judges can edit `SAMPLE-NM-402` independently.
  - `issue:<issueId>`: bound to immutable numeric Jira issue ID so issue key renames (`GRID-42` -> `OPS-99`) preserve audit continuity.
- **Caller authorization:** Every issue-bound read, list, comment, and Rovo/MCP invocation verifies the caller's Jira visibility via `api.asUser().requestJira('/rest/api/3/issue/{idOrKey}')` before returning Forge KVS data.
- **Staleness consistency:** External edits trigger `STALE_SOURCE_UPDATED`; posting a MeterTrace evidence comment ignores `selfGenerated` events and refreshes `sourceIssueUpdatedAt` immediately so self-authored evidence notes do not mark a review stale.
