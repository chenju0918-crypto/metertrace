# Connecting External MCP Clients to MeterTrace (`rovo:mcp`)

MeterTrace exposes its deterministic electricity meter cutover verification engine through Atlassian's **Rovo MCP Server** via the Forge `rovo:mcp` module (`metertrace-mcp`). Any standard Model Context Protocol (MCP) client that supports Streamable HTTP and OAuth 2.1 with PKCE can invoke MeterTrace alongside Jira and Confluence tools.

---

## 1. Site Administrator Prerequisites (Atlassian Cloud)

Third-party Forge MCP tools are opt-in per Atlassian organization:

1. Install **MeterTrace** on your Jira Cloud site using the Forge installation link.
2. Open **Atlassian Administration** (`admin.atlassian.com`) -> select your organization -> **Apps** -> **AI settings** -> **Rovo MCP Server** (or **MCP** settings) and ensure external MCP client access is enabled for your site.
3. Under **Apps -> Manage apps -> MeterTrace** (or Atlassian Studio -> **Tools**), enable **"Expose tools to MCP-compatible apps"**.

> **Auth note:** Scoped Atlassian API tokens expose built-in Atlassian tools (Jira/Confluence) only. Third-party Forge `rovo:mcp` tools require standard **OAuth 2.1** authorization against `https://mcp.atlassian.com/v1/mcp` so Atlassian issues a user-scoped token carrying the caller's Jira permissions.

---

## 2. Standard MCP Client Configuration

### Endpoint & Transport
- **Server URL:** `https://mcp.atlassian.com/v1/mcp`
- **Transport:** MCP Streamable HTTP (`StreamableHTTPClientTransport`)
- **Authentication:** OAuth 2.1 Authorization Code + PKCE (dynamic client registration with a `http://localhost:<port>/callback` redirect URI)

### Example Client Config (MCP-compatible IDE / Agent Host)

```json
{
  "mcpServers": {
    "atlassian-rovo-metertrace": {
      "url": "https://mcp.atlassian.com/v1/mcp",
      "transport": "streamable-http",
      "auth": "oauth2.1-pkce"
    }
  }
}
```

### Minimal Node.js Verification Script (`@modelcontextprotocol/sdk`)

```js
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

// Supply an OAuthClientProvider implementing PKCE + localhost callback
const transport = new StreamableHTTPClientTransport(
  new URL('https://mcp.atlassian.com/v1/mcp'),
  { authProvider },
);
const client = new Client({ name: 'metertrace-mcp-client', version: '1.0.0' });
await client.connect(transport);

const { tools } = await client.listTools();
// Discover MeterTrace tools: review-meter-change, compare-cutover-boundary
const reviewTool = tools.find((t) => /review-meter-change/i.test(t.name));
const compareTool = tools.find((t) => /compare-cutover-boundary/i.test(t.name));

// 1) Inspect the saved verification + settlement release gate for a Jira work order
const current = await client.callTool({
  name: reviewTool.name,
  arguments: { issueKey: 'GRID-5' },
});

// 2) Run a read-only what-if boundary simulation with an explicit UTC offset
const whatIf = await client.callTool({
  name: compareTool.name,
  arguments: {
    issueKey: 'GRID-5',
    proposedCutoverIso: '2026-12-11T14:00:00+10:00',
  },
});
```

---

## 3. Exposed Tools & Exact Contracts

### Tool 1: `review-meter-change` (`actionVerb: GET`, read-only)
Inspects the saved MeterTrace verification verdict, settlement release gate (`CLEAR` | `BLOCKED` | `STALE`), total ledger delta, misassigned Watt-hours, affected intervals, and SHA-256 input digest.

- **Inputs:**
  - `issueKey` (`string`, optional): Jira issue key (e.g. `"GRID-5"`) or `"SAMPLE"` to inspect the installation sandbox review.
- **Unreviewed ticket behavior:** If the Jira issue has no saved MeterTrace review yet, the tool reads the ticket as the caller (`api.asUser()`), returns `status: "INSUFFICIENT_EVIDENCE"`, and includes `contextReadFromWorkOrder` listing every extracted parameter and `missingFields` so an agent can tell the operator exactly what is missing.
- **Representative payload:**
  ```json
  {
    "reviewId": "JIRA-10005",
    "kind": "JIRA_ISSUE",
    "jiraIssueKey": "GRID-5",
    "sourceState": "FRESH",
    "releaseGate": "BLOCKED",
    "status": "FAILED",
    "authorizedCutoverIso": "2026-12-11T14:00:00+10:00",
    "proposedCutoverIso": "2026-12-11T14:20:00+10:00",
    "totalEnergyDeltaWh": 0,
    "totalEnergyDeltaKwh": "0.000 kWh",
    "misassignedIntervalCount": 4,
    "misassignedWh": 1918,
    "misassignedKwh": "1.918 kWh",
    "inputDigest": "..."
  }
  ```

### Tool 2: `compare-cutover-boundary` (`actionVerb: GET`, read-only simulation)
Replays the interval readings against an alternative `proposedCutoverIso` without mutating Forge KVS, Jira properties, or revision history.

- **Inputs:**
  - `issueKey` (`string`, optional): Jira issue key (e.g. `"GRID-5"`) or `"SAMPLE"`.
  - `proposedCutoverIso` (`string`, **required**): Strict ISO-8601 timestamp with explicit UTC offset (`Z` or `±HH:MM`, e.g. `"2026-12-11T14:00:00+10:00"`).
- **Representative payload:**
  ```json
  {
    "simulationOnly": true,
    "jiraIssueKey": "GRID-5",
    "authorizedCutoverIso": "2026-12-11T14:00:00+10:00",
    "savedProposedCutoverIso": "2026-12-11T14:20:00+10:00",
    "testedProposedCutoverIso": "2026-12-11T14:00:00+10:00",
    "status": "PASSED",
    "totalEnergyDeltaWh": 0,
    "misassignedIntervalCount": 0,
    "misassignedWh": 0,
    "changedIntervalCountVsSaved": 4,
    "resolvedIntervalsSample": [ ... ]
  }
  ```

---

## 4. Security & Isolation Guarantees

- **Per-call caller authorization (`api.asUser()`):** Every issue-bound MCP call verifies that the authenticated Atlassian user can view the target Jira issue before reading Forge KVS (`403` / `404` otherwise).
- **Zero shared anonymous state:** If an agent call omits `accountId` for `"SAMPLE"`, MeterTrace evaluates an ephemeral in-memory copy (`ephemeralSampleRecord()`) and never persists to Forge KVS.
- **Strict read-only what-if:** `compare-cutover-boundary` never writes to KVS, never updates the `metertrace` Jira issue property, and never posts comments.
- **Zero external egress (`Runs on Atlassian`):** Both MCP tools execute the shared deterministic TypeScript engine completely inside Forge `nodejs24.x` with zero external API keys or LLM calls.
