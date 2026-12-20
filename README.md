# MeterTrace

**Two ledgers agree to the watt-hour. Four readings went to the wrong register.**

MeterTrace is an Atlassian Forge app for electricity metering teams. It compares the handover time recorded by a crew with the effective time proposed in a Jira work order. A reviewer can inspect every affected row, test a correction and hold a configured workflow transition until the ticket passes a fresh check.

**[Try it now](https://chenju0918-crypto.github.io/metertrace/)** · [Watch the Jira demo](https://youtu.be/CL-bmR_OlkQ) · [Install on Jira Cloud](https://developer.atlassian.com/console/install/dcd8ed06-0f47-47fb-9cb2-2707461a9d68?signature=AYABeLDvfKPvUjuSxzflQK%2FVJNUAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBqoQCJ3SKyt0Z18phvIVOiQAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDIuio8%2FMzAklzFw6twIBEIA7WDqIszhtQk4L6zq%2BJz7YPJ23HhvdzdqjfJO1FmhiTTLKSRID80xlKBt%2BuHUw7D9KB%2F3hWinrl0W2nbkAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgGMzwowUlz%2Fc%2FzK0xCqK3o9AAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMMGEeLb%2FGE%2FckAZ3zAgEQgDsyAEGt90Xj2pxgvXeTehmuhMcxVsOZQw1WsrIEiyCKe6KZBT73TelDk4eQ9xisBnlNf1T5SIKIDvucdgAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAQrLn6A0o90VX%2FLtuBmjTxQAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAx1tpC%2B7UriED7pAwwCARCAO01ajN5PQN%2FKk0GhwNyLEWNBgTgRfCx5Ai9kM%2FDmJpjUijQw%2FwsF9OU6Q02FkP1eGCdXDahudwTpPGshAgAAAAAMAAAQAAAAAAAAAAAAAAAAAE2r8ebXqXb%2BUdeA5xweOwD%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADJKvPbitN5ouXGRdAmN6ccP%2BmyeYnfGMGuP8zamEvk5uY18Sy0qDbVAgBpUnt0e37dt59ylhdZPsCaVw3%2BblOKtjyM%3D&product=jira) · [Jira test files](https://chenju0918-crypto.github.io/metertrace/kit/) · [Devpost](https://devpost.com/software/metertrace)

![The MeterTrace issue panel and Jira's refusal to close an uncorrected work order](docs/screenshots/blocked-in-jira.png)

[English captions](docs/MeterTrace.en.srt) · [Jira test report](docs/LIVE_TEST.md)

## Find the error in 30 seconds

1. Open the [interactive work order](https://chenju0918-crypto.github.io/metertrace/). No account needed. In the installed app, open **Apps → MeterTrace → Field work order**.
2. The crew switched at **14:00**. The proposal starts at **14:20**. Inspect the 14:00 reading. Its 536 Wh belong to K7, but the proposal still credits K4. **Registers** shows why the errors cancel.
3. Try **14:10**, then **Match 14:00**. The amount on the wrong register falls from **2.151** to **1.087** to **0.000 kWh**. A preview leaves the saved decision unchanged.
4. Try [Missing readings](https://chenju0918-crypto.github.io/metertrace/#missing). Now the four disputed readings are gone. Even matching the time cannot prove a clean handover. Restore the rows to see why.

| Evidence in the Riverside exercise | Energy on the wrong register | Action |
| --- | ---: | --- |
| Complete file, proposal 20 minutes late | 2.151 kWh | Correct the time |
| Four disputed readings omitted | Unknown | Request the missing 20 minutes |
| Proposal corrected in Jira, review out of date | Awaiting recheck | Re-read the ticket and file |
| All 18 rows verified again | 0.000 kWh | Allow the configured transition |

Both schedules in the complete file total **8.862 kWh**. Counting the gain and the loss would double the error. MeterTrace counts each disputed interval once.

## Test the actual workflow in Jira

A **Jira Cloud site administrator** can install the shared Forge app using the link above. Choose a test site and accept the requested app permissions. No external API key, live meter, paid model or Rovo setup is needed for the review.

[Copy the fields or download the ZIP](https://chenju0918-crypto.github.io/metertrace/kit/). Each example gives you the exact issue description, attachment and expected outcome.

1. Create a test work item. Paste [this description](judge-kit/work-order-description.txt) and attach [the 18-row CSV](judge-kit/MTR-9120_interval_reads.csv). Use an account with Browse Projects and Edit Issues.
2. Choose **View app actions → MeterTrace Verification**. Inspect the source lines and choose **Verify Jira evidence**. The first review is blocked.
3. To enforce the decision, have an admin attach **MeterTrace settlement release gate** to a transition on a dedicated company-managed test workflow. Publish it. Try **Done**. A passing preview alone cannot let the ticket through.
4. Paste [the corrected description](judge-kit/work-order-description-corrected.txt). **Reload work order** shows that the old result is stale. **Re-verify against Jira** and inspect **History**. Try **Done** again.

[Step-by-step judge kit](judge-kit/README.md) · [Jira results and JQL checks](docs/LIVE_TEST.md) · [How the validator works](docs/ARCHITECTURE.md)

Only transitions configured with the validator are protected. JQL is a searchable projection. The validator checks Forge storage and current Jira evidence. Re-verify older records after an upgrade to apply the latest evidence policy and refresh the search index.

## Test what the evidence can prove

| Exercise | Question | Observed result |
| --- | --- | --- |
| [Three Jira work items](docs/LIVE_TEST.md) | Does the rule actually refuse a transition? | Jira rejected unverified, failed, stale and incomplete cases. It accepted the freshly corrected one. |
| [An external MCP client](docs/MCP_INTEGRATION.md) | Does trying the correct time overwrite a failed review? | The preview passed. A second read returned the same blocked revision and digest. |
| [Half-hour challenge](judge-kit/README.md#7-can-a-half-hour-file-resolve-a-five-minute-dispute) | Can the last five minutes be inferred from a total? | Two files match every half-hour total. One proves 411 Wh disputed, the other 911 Wh. |
| [Industrial load](https://chenju0918-crypto.github.io/metertrace/#industrial) | What does a 30-minute change do to a 96-row day? | Two readings move 75.210 kWh out of 3,950.430 kWh. |
| [Independent calculation](docs/INDUSTRIAL.md) | Does the engine agree with an integer-array reference? | 2,190 of 2,190 checks agreed across 35,040 public measurements and six scenarios per day. |

The [steel plant measurements](DATA_NOTICE.md) are real. Handover times, missing data, identifiers and quality labels are simulated. The comparisons test known cases. They do not estimate field accuracy, revenue or customer savings. A [separate synthetic benchmark](docs/BENCHMARK.md) isolates the equal-total error.

## Ask without making changes

**MeterTrace Reviewer** in Rovo, a [reusable skill](skills/meter-change-audit/SKILL.md) and two read-only actions expose the saved review and a hypothetical boundary comparison. A compatible client can use the app-specific [Forge MCP endpoint](docs/MCP_INTEGRATION.md). The [external verifier](judge-kit/mcp-check/verify.mjs) can exercise both tools without a language model. Access depends on the caller's Jira permissions and site configuration. The decision itself is deterministic TypeScript.

## Offline replay

[Open online](https://chenju0918-crypto.github.io/metertrace/) or [download the single HTML file](https://raw.githubusercontent.com/chenju0918-crypto/metertrace/main/judge-kit/MeterTrace-Replay.html) and open it in a current browser. The sample uses the same replay engine and review interface. The file contains its own assets and makes no data requests. Changes disappear on reload. It cannot connect to Jira, change a work order, enforce a transition or call Rovo.

## Reproduce the results

Use Node.js 24, npm and Python 3.10 or later for the optional Python checks. Run these commands from the repository root.

```sh
npm ci
npm ci --prefix frontend
npm run build
npm test
npm run demo
npm run test:ui
npm run kit
python scripts/packageJudgeKit.py
python scripts/buildGuide.py
```

The UI tests run against the generated offline HTML. The build for Forge is separate and requires a working Forge bridge. The [industrial runner](docs/INDUSTRIAL.md) takes the original public ZIP. The [optional MCP check](docs/MCP_INTEGRATION.md) has its own dependency lockfile.

For an independent deployment use your own Forge registration, test site and permissions. The manifest identifies the competition app. Install the Forge CLI, sign in, run `forge register` on a separate copy, then `forge lint`, `forge deploy` and `forge install`. Configure the validator separately. An independent app has its own ID, installation and MCP endpoint.

## Limits and data

This version covers one handover and one stream, with up to 288 slots and a 512 KiB file limit. Use interval start timestamps with an explicit offset, non-negative whole Wh and a consistent cadence, or the documented [NEM12 subset](docs/INDUSTRIAL.md). A declared time window is needed to catch missing outer rows. The app cannot verify the crew's observation, estimate a split reading, write to a settlement system or certify regulatory compliance.

[Product rationale](PRODUCT.md) · [Interface decisions](DESIGN.md) · [Architecture](docs/ARCHITECTURE.md) · [Data handling](PRIVACY.md) · [Attribution](DATA_NOTICE.md) · [MIT license](LICENSE)

Built for **Codegeist 2026** in **Apps for Specialized Industries**. The deployed app uses Jira, Forge Custom UI, Forge KVS, a workflow validator, Rovo and Atlassian MCP. The Forge CLI reported Runs on Atlassian eligibility for the production deployment.
