# MeterTrace Privacy & Data Handling Policy

Last updated: December 12, 2026

## Runs on Atlassian Zero-Egress Posture
MeterTrace is built exclusively on Atlassian Forge (`nodejs24.x`). All application compute, interval cutover replay logic, and review persistence run strictly inside Atlassian's hosted infrastructure (`@forge/kvs` and `@forge/api`).

- **No External Data Egress:** MeterTrace does not transmit Jira issues, metering interval series, or user data to any external server, third-party API, or external LLM provider.
- **No External Analytics or Tracking:** All frontend assets and typography (`IBM Plex Sans`, `IBM Plex Mono`) are self-hosted inside the Forge Custom UI bundle.
- **Data Stored:** MeterTrace stores only metering review inputs, deterministic evaluation results, revision history, and SHA-256 input digests inside your site's isolated Forge Key-Value Store (`storage:app`).
- **Permissions & Access Control:** Issue-bound reviews are checked against the invoking user's live Jira permissions (`api.asUser()`) before data is read or modified.
- **Support Contact:** For questions or data deletion requests, contact `w1911920080@gmail.com`. Uninstalling MeterTrace from your Atlassian site removes access to stored app data per Atlassian Forge platform retention policies.
