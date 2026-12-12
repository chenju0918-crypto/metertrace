# MeterTrace — Design System & Surface Specification

## Surface Mode
- **Mode:** `Operate` (Enterprise Utilities Metering Audit Workbench & Jira Issue Panel)
- **Visual Direction:** Minimalist Swiss Industrial Telemetry (`Minimalism & Swiss Style`, Density 8/10)
- **Design Discipline:**
  - Restraint and precision over decoration: no glow halos, no gradient text, no identical card grids, no emoji icons, no decorative sparklines.
  - Clear visual separation between `Sample review (Installation sandbox)` and `Linked to <ISSUE-KEY>`.
  - Tabular numerals (`font-variant-numeric: tabular-nums`) on all timestamps, interval counts, Watt-hour measurements, and kWh deltas.
  - Self-hosted fonts (`@fontsource/ibm-plex-sans` + `@fontsource/ibm-plex-mono`) bundled locally inside Custom UI static assets so zero external font CDN egress occurs.

## Color Tokens
- `--bg-canvas`: `#F8FAFC` (cool neutral canvas)
- `--bg-surface`: `#FFFFFF` (workbench cards and data table)
- `--bg-subtle`: `#EFF4F9` (secondary toolbar, inspector drawer, sidebar panel)
- `--border-default`: `#CBD5E1` (1px hairline structural borders)
- `--border-strong`: `#94A3B8` (focused inputs and active separators)
- `--text-primary`: `#0F172A` (high-contrast slate ink, >14:1 on white)
- `--text-secondary`: `#475569` (metadata and headers, >7:1 on white)
- `--accent-navy`: `#1E3A5F` (brand header, active navigation, key anchors)
- `--accent-action`: `#2563EB` (primary interactive actions, focus rings)
- `--status-pass-fg`: `#166534` / `--status-pass-bg`: `#DCFCE7` / `--status-pass-border`: `#86EFAC`
- `--status-fail-fg`: `#B91C1C` / `--status-fail-bg`: `#FEE2E2` / `--status-fail-border`: `#FCA5A5`
- `--status-warn-fg`: `#92400E` / `--status-warn-bg`: `#FEF3C7` / `--status-warn-border`: `#FCD34D`

## Typography Scale
- UI Family: `'IBM Plex Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif`
- Data/Timestamp Family: `'IBM Plex Mono', ui-monospace, SFMono-Regular, monospace` (strictly for timestamps, ISO strings, digests, CSV input, and tabular Wh/kWh values)
- Scale: `12px` metadata/table headers, `13px` dense table rows, `14px` body/controls, `18px` section headers, `22px` page title (no fluid `clamp()`).

## Accessibility & States
- Contrast >= 4.5:1 on all body text, pills, and placeholder text.
- Visible 2px `#2563EB` focus ring on keyboard navigation (`:focus-visible`).
- Explicit loading skeletons, empty state onboarding (`Create sample review` / `Attach to Jira issue`), inline validation errors naming problem and recovery, and `prefers-reduced-motion: reduce` respected.
