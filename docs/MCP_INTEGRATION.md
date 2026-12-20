# Ask about the saved review. Test a change without applying it.

A metering analyst can ask about an existing Jira verification from Rovo or a compatible MCP client. The two actions use the same TypeScript replay engine and issue access checks as the Jira panel. No model computes the kWh or decides whether a workflow transition is allowed.

## The observed result

The [test receipt](proof/mcp-check.json) comes from a local external client connecting to the production Forge endpoint on 20 December 2026. It discovered both tools. On a synthetic Jira issue with a saved failed review, the client performed three calls in sequence.

| Call | Observed result |
| --- | --- |
| `review-meter-change` | Revision 1, FRESH, FAILED, BLOCKED, 2,151 Wh misassigned |
| `compare-cutover-boundary` at the authorized time | Simulation only, PASSED, 0 Wh. Saved gate still BLOCKED |
| `review-meter-change` again | Same gate, revision, quantity, source state, verdict and full digest, beginning `515fffcf7a32` |

The comparison returned the saved digest as well as the simulated one. The [subsequent Jira correction](LIVE_TEST.md) was a separate action. It invalidated the original review and the issue needed a fresh verification before release.

## Connect to this app

1. A site admin installs MeterTrace in Jira Cloud. The review and workflow features work without any AI client.
2. In Atlassian Administration select the site and find **Connected apps → MeterTrace → Tools**. Check that both app tools are available. Your organization can limit access to external clients or Rovo.
3. Create the [field work order](../judge-kit/README.md) and save its first verification. Leave the 14:20 proposal in place.
4. Add this Streamable HTTP server in an MCP client that supports Atlassian OAuth. Select the same Jira site. Use the **Forge app endpoint**, which includes the app ID.

```text
https://mcp.atlassian.com/forge/dcd8ed06-0f47-47fb-9cb2-2707461a9d68
```

For example, an optional Claude Code connection uses the command below. Open `/mcp` in the client to complete OAuth. Only connect clients you trust with the review data.

```sh
claude mcp add --transport http metertrace https://mcp.atlassian.com/forge/dcd8ed06-0f47-47fb-9cb2-2707461a9d68
```

You can also use **MeterTrace Reviewer** inside Rovo where available. The [open skill](../skills/meter-change-audit/SKILL.md) gives reusable instructions for reporting evidence, handling uncertainty and treating file text as data. The manifest includes `app.rovo` metadata, the agent, `rovo:skill`, both GET actions and `rovo:mcp`. External client support is [a Forge preview feature](https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-mcp/). See [Atlassian's connection guide](https://developer.atlassian.com/platform/forge/build-a-hello-world-rovo-mcp/).

## Test without an external model

[The small Node client](../judge-kit/mcp-check/verify.mjs) uses the official TypeScript MCP SDK. Run this on a workstation you trust with Node 22 or later. Replace `OPS-42` with **your own** test issue key. The example does not require a paid model or an API key.

```sh
cd judge-kit/mcp-check
npm ci --ignore-scripts
npm test
node verify.mjs OPS-42
```

Open the printed local address while the process is running. Review Atlassian's consent screen and choose the test site. The client reads the saved result, simulates its authorized time, then reads again. It checks both tool schemas, the digest, the revision, the saved gate and the simulation flag. A passing comparison is possible only with adequate evidence. If the review changes between calls the script stops. The printed report omits account and site identifiers.

The local callback binds only to `127.0.0.1:5276`, verifies state, uses PKCE and expires after ten minutes. The client requests `read:jira-work` plus Atlassian's [mandatory identity scopes](https://support.atlassian.com/rovo/kb/mcp-v2-oauth-required-base-scopes-for-custom-clients/), including `offline_access`. It discards refresh tokens and keeps access tokens in process memory only. It never opens files from Jira or posts comments. Atlassian controls the grant. Stop the client with Ctrl+C if you decide against connecting.

## Call the tools directly

| Action | Input |
| --- | --- |
| Read the saved verification | `{"issueKey":"OPS-42"}` |
| Try matching the authorized cutover | `{"issueKey":"OPS-42","proposedCutoverIso":"2026-12-11T14:00:00+10:00"}` |

Ask “Which register gains the missing 2.151 kWh on OPS-42? Show the first disputed reading in UTC.” For the uncorrected kit, REG-K4 gains it and the first dispute starts at 04:00 UTC. Then ask “What would change if the proposed time matched the field record? Include the saved gate.” An assistant should identify the **preview** separately from the saved result.

With no issue of your own, explicitly request `SAMPLE`. It may use the calling user's current sample, so the numbers can differ from the field kit. For real work, always give a key. A lookup failure for a supplied Jira key must be reported. The app does not substitute a different issue or a sample.

## Failure cases

- **Tools unavailable**. Check the app endpoint, site, installation, tool toggle and organization policy. An unauthenticated challenge alone proves no call succeeded.
- **Consent rejected**. Check the three base scopes, callback allowlist and site, then initiate a fresh flow. Avoid pasting OAuth codes, links or API tokens into prompts.
- **No saved evidence**. Use the panel to create a review. A real issue is read with the calling user's Jira access.
- **Stale or incomplete**. Old figures describe a previous snapshot. Missing energy is unknown. Partial figures describe only unambiguous observed assignments. Neither state authorizes release.
- **Long results**. The review response caps the affected-row sample at 25. Check the total counts, truncation indicator and the panel. No model needs the raw CSV.

The live report covers the external SDK path on one test site. It makes no claims about another client's generated prose, entitlements or a particular organization's authorization policy.
