# How MeterTrace handles data

MeterTrace has two entry points. This page describes the repository build and the Codegeist test installation. Use the supplied fixtures or other non-sensitive data when evaluating it.

## Standalone sample

The [browser sample](https://chenju0918-crypto.github.io/metertrace/) is a static file hosted by GitHub Pages. Loading a hosted page sends a normal web request to the hosting provider. You can instead download [the same file](judge-kit/MeterTrace-Replay.html) and open it without a connection.

The file includes its fonts, scripts and sample data. Its content security policy sets `connect-src 'none'`. Sample changes live in the current page and reset on reload. There is no Jira session, backend request, account sign-in, app analytics or persistent sample store in this build. Copying or saving output places a copy under the user's control.

## Installed Jira app

- **What it reads.** The app uses Jira issue identifiers, summary, description, status, attachment metadata and the selected interval export. It can read linked work items for context subject to the caller's access. It also uses Jira account IDs for personal examples and review attribution.
- **What it retains.** Forge KVS holds personal sample state and issue reviews. An issue record includes issue metadata, normalized inputs including meter identifiers and readings, the current comparison, source state, fingerprints, comment references and up to 25 revision summaries. A review may contain sensitive operational data. The Jira attachment remains on the issue.
- **Where else a result appears.** Selected results are projected to a Jira issue property for search. Jira users with issue access may see the indexed data. An analyst can explicitly post an evidence comment. A comment is a separate Jira record and may be included in notifications. Updating a review does not recall a comment or a previously downloaded report.
- **Who can act.** The Forge UI reads as the user and checks issue access. Saving a work-order review requires Edit Issues. Commenting also requires Jira permission to add comments. Event handlers and the configured workflow rule use app access to check source changes and enforce the release condition. The app never needs a user's Atlassian password or a third-party API key.
- **Retention.** A new review supersedes the previous detailed result while keeping recent revision summaries. Reviews have no automatic expiry in this version. Issue deletion can mark a stored record `SOURCE_DELETED`. It does not erase that record or copies outside the app. The two-minute expiry applies to a temporary write lock. There is no in-app purge control. Discuss retention and deletion needs with the site administrator and app owner before using actual operational records.

## Network and assistants

The [Forge manifest](manifest.yml) declares Jira read, Jira write and app storage scopes. It declares no external fetch destination. The deployed app does not call an external model, analytics service or billing system. Forge reported Runs on Atlassian eligibility on deployment.

Rovo and the [optional MCP tools](docs/MCP_INTEGRATION.md) let an authorized assistant or client request review details and hypothetical results. Tool outputs can include identifiers, timestamps, register names, quantities, decisions and fingerprints. They go to the invoking client, which may have its own retention, model and sharing policies. Approve clients only for appropriate test data. Neither action saves a Jira review, edits the work order nor authorizes a release.

The example MCP verifier runs on the evaluator's workstation. It requests the mandatory Atlassian identity scopes and read-only Jira work access. It discards refresh tokens and holds access tokens only in the running process. Authorization grants are managed in Atlassian. Never paste credentials, private attachments or identifiable work orders into public issues or the public sample.
