# From a work order to a release decision

The app answers one question. If the proposed register boundary went live, would each **observed interval** go to the register the crew authorized?

```mermaid
flowchart TD
  J[Jira description and one export] -->|asUser| P[Extract values and source lines]
  P --> F[Validate file, time grid and coverage]
  F --> R[Replay both schedules in integer Wh]
  R -->|Editor verifies| K[(Forge KVS review and history)]
  K --> I[Jira property for search]
  K --> D[Read-only Rovo and MCP actions]
  D -->|What-if only| R2[Replay a copy]
  K --> V[Workflow validator]
  J -->|Current material fingerprint asApp| V
  V -->|Fresh passing replay| A[Allow configured transition]
  V -->|Missing, stale, invalid or failed| B[Explain why it is on hold]
```

## 1. The issue supplies the evidence

The Forge Custom UI runs as a [global page and issue panel](../manifest.yml). A Jira request begins with the trusted Forge context. The [resolver](../src/index.ts) prefers the panel issue ID. In the global workbench a user can enter an issue key. The [store](../src/services/reviewStore.ts) verifies access as that user. The recent list checks visibility before displaying summaries. It scans up to 20 records and is a convenience list, so use Jira search for a queue.

[Work-order context](../src/services/workOrderContext.ts) reads the summary, description and attachments as the caller. The extractor records the line that supplied each field and flags conflicts. It prefers a single recognizable interval export, rejecting ambiguous candidates, read errors and files over 512 KiB. It parses constrained descriptions and attachments. It does not infer an effective time from generic Jira dates or issue comments.

The first save re-reads Jira and checks the displayed fingerprint. An editor can record an incomplete ticket as blocked. A malformed file or contradictory evidence needs correction first. Later rechecks read the live issue and file again. Old readings cannot silently stand in for a removed file. Saving an issue review requires Jira Edit Issues permission. Posting evidence is a separate, confirmed action using the caller's Add Comments permission.

## 2. What the engine computes

[The engine](../src/domain/meterReplayEngine.ts) compares half-open register windows. For an interval [start, end), a unique register must cover the **whole** interval on each schedule. The first interval at the switch belongs to the incoming register. A switch inside a reading needs better evidence. The engine never splits or prorates that reading.

- Measure each valid interval in whole non-negative Wh. Compare UTC instants. Display the work-order offset in the UI.
- For each row with unique assignments, count its Wh once if the assigned registers differ. Record each register's proposed minus authorized Wh separately.
- A zero total difference is compatible with a nonzero disputed quantity. Summing absolute register deltas would double-count simple transfers.
- Identify duplicate timestamps, overlapping assignments, unmapped spans and [reading coverage](../src/domain/readWindow.ts). The checked grid has at most 288 slots. Both switches need surrounding evidence. An optional declared window catches missing first and last rows. With no declaration, the result covers only the observed span.
- A proven error can coexist with missing rows. The app reports the observed part with a partial-data warning. If the dispute is completely hidden it reports insufficient evidence and an unknown amount. Both outcomes prevent release.

The input digest covers normalized replay inputs, the evidence policy, expected window and channel details. Separately, a [material fingerprint](../src/domain/materialChange.ts) covers the trimmed summary, normalized description text and sorted attachment IDs, names and sizes. This distinction matters. A wording change may require a new review even when the energy inputs are identical. Neither digest proves that the original field observation was truthful.

### File contract

Use `interval_start,wh,duration_minutes` in a plain CSV or TSV. A timestamp must name the interval start with `Z` or an explicit UTC offset. Duration must be a consistent positive integer in minutes. A two-column attachment defaults to five minutes. Include duration explicitly for other cadences. No automatic conversion from a CSV kWh column is performed. One [NEM12 subset](INDUSTRIAL.md) is supported separately.

## 3. Save and release are different operations

Issue reviews use an issue ID key. Personal samples use a separate account key. A stored issue review has the latest inputs, row comparisons, source metadata, digests and up to **25 revision summaries**. Each summary includes the status and changes. Older entries are summaries, not an archive of every prior file. Re-verification compares the newest accepted inputs against the previous snapshot.

A short-lived KVS key with `FAIL_IF_EXISTS` serializes issue writers. The lock is released in a finally block and has a two-minute expiry. [Large records](../src/services/recordCodec.ts) are packed as gzip plus base64. The app holds back records above its size budget. Storage is written before publishing the JQL projection. A subsequent source change or policy mismatch causes a hold. An index failure is visible without losing the authoritative save.

Jira update and deletion events can mark reviews stale. The app checks the material fingerprint on reads to tolerate missed events. The [workflow validator](../src/releaseValidator.ts) is the decisive check on **each transition to which an admin attaches it**. It rejects unverified tickets and material edits on the transition screen. For a candidate pass it checks the stored issue identity, freshness, current policy, latest passing revision and matching input digest. It recomputes the result from stored inputs and compares the current Jira fingerprint as the app. If it cannot establish freshness, the transition stays on hold.

Jira and Forge storage do not share an atomic transaction. A final read minimizes the update race, but does not lock Jira or external settlement systems. The validator can only govern the configured Jira transitions.

## 4. Search, agents and permissions

| Surface | Authority and boundaries |
| --- | --- |
| User interface | Can preview locally. An authorized Jira editor can verify the actual ticket. |
| `meterTraceGate` | Index of CLEAR, BLOCKED or STALE. Only tickets with a published property appear. |
| `meterTraceVerdict` | Index of PASSED, FAILED or INSUFFICIENT_EVIDENCE. Check the gate too, since a previous verdict can be stale. |
| `meterTraceMisassignedWh` | Searchable observed Wh. Unknown and stale quantities are omitted on the latest publication. Partial amounts may be lower bounds. |
| Workflow validator | Uses Forge storage and current Jira fields. A changed issue property cannot override it. |
| [Rovo and MCP](MCP_INTEGRATION.md) | Read the saved review with user access or compare a hypothetical boundary against its saved inputs. No approval, write or Jira correction. |

Forge uses `read:jira-work` to read checks and work orders, `write:jira-work` for the issue property and explicitly requested comments, and `storage:app` for the review store. See [data handling](../PRIVACY.md).

## Verification

The [test kit](../judge-kit/README.md) includes a full case, its correction, hidden rows, missing fields and an industrial channel. [Recorded checks](LIVE_TEST.md) are reproducible locally. The [industrial study](INDUSTRIAL.md) compares the application with a Python array calculation. A standalone sample uses the same engine and React UI with tab-local state. The hosted bundle requires the Forge bridge and fails visibly on an authorization or bootstrap error.
