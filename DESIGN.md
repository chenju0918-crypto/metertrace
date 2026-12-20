# Reading a handover at a glance

An analyst needs to answer three questions in sequence. **Can I close this? Which reading makes the difference? What evidence would change that answer?** The issue panel and full workbench use the same review components so the answer survives a change of context.

![Opening state of the standalone exercise](docs/screenshots/field-sample.jpg)

## See the difference in time

One column represents one interval. The top of each bar shows its load relative to the largest reading in the current view. The two register bands below it share the same time axis. A late proposal shows a longer band for the outgoing register. A reviewer can select a column, read its exact Wh and compare the two assignments without estimating a bar height.

![Two disputed intervals in a 96-reading day, zoomed to the cutover](docs/screenshots/industrial-zoom.jpg)

In the 96-reading example the full day establishes scale. **Zoom to cutover** makes the two relevant rows large enough to inspect. Use the arrow keys on the interval control or the previous and next controls. The table exposes the exact times, quantities, status and register names.

## Preserve the difference between missing and zero

Missing slots remain on the time axis. Showing only the 14 observed rows would place 13:55 next to 14:20, making a 20-minute gap disappear. The headline names the problem, the chart locates it and the request identifies the span to recover. A confirmed zero and an unknown amount must also behave differently in search.

![Missing readings and the evidence request](docs/screenshots/missing.jpg)

## Separate a prediction from a decision

A time change can turn the preview green. The user still needs to know that Jira is blocked. The trial shows the saved state and offers **Discard**. Saving a personal sample and re-verifying real evidence use different actions. In Jira the analyst corrects the ticket first. A fresh replay then shows exactly which assignments changed.

![Row-level changes after correction](docs/screenshots/four-corrections.jpg)

## Design constraints

- The compact issue panel prioritizes the current decision. The global page adds navigation, samples and a route to issue reviews. Narrow-width layouts wrap long identifiers and allow a wide evidence table to scroll.
- IBM Plex Sans carries the main text. IBM Plex Mono keeps timestamps, Wh and digest fragments legible. Fonts are bundled locally.
- Labels, icons, register names and row text accompany the color coding. A keyboard user can inspect the chart without a mouse. An information gap is marked explicitly. Color is never the only source of the numeric result.
- See [CSS tokens](frontend/src/styles/tokens.css), [layout rules](frontend/src/styles/app.css) and the [UI checks](frontend/tests/workbench.test.mjs). The DOM audit runs axe on four representative views. It excludes color contrast because the DOM test environment has no real layout. The text tokens were checked separately against the light surfaces. These checks are limited. They do not establish accessibility conformance or replace a screen-reader study.

## Running the interaction tests

With the root and frontend dependencies installed, run `npm run demo` then `npm run test:ui` from the repository root. The suite executes the compiled single-file sample, including its content policy, selected case, preview, save, correction, chart keyboard handling, zoom, missing rows, custom timestamps and invalid input. The test guide also verifies all seven ticket descriptions, file links and the manual copy fallback.
