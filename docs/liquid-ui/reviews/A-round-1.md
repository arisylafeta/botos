# A — review round 1

Shots: `/tmp/shots-A/r0`, `/tmp/shots-A/r1`, `/tmp/shots-A/r1b` (home, bots, routines; desktop 1440×900 and mobile 390×844; light and dark; states: sidebar user menu, mobile nav sheet, command menu, composer text).
State of the code: foundation commit `9a9d634a` plus the sidebar/tab bar work that became `7edd7033`.

## What was looked at

Tokens and surface classes, the app frame (backdrop, sidebar chrome, the L2 panel), banners, sidebar rows and nav, the mobile sheet, the first version of the mobile tab bar, `PageShell`/`PageRows`, button/item/input/switch primitives as they land on real screens.

## Critique

| # | Where | Issue | Fix |
|---|---|---|---|
| 1 | Mobile, every `_app` page | The sidebar toggle sat alone on its own 48px row above the title while the new tab bar already opens the same sheet: two controls for one thing, and the title pushed to ~110px | Toggle stands down wherever the tab bar is drawn (`useMobileTabBarVisible`); the bar row is not drawn, the title sits at 16px. Fixed in `7edd7033` |
| 2 | Sidebar, empty list | A dashed box 40dvh tall pushed the nav to the bottom and read as a failed load | One quiet two-line note where the rows will be. Same for "no search results". Fixed |
| 3 | Sidebar rows | Active row and hover row were the same `foreground/5` fill, invisible in dark | Hover `--surface-hover`, active `--surface-selected` (lilac tint) + medium weight + icon in `--foreground`. Fixed |
| 4 | Sidebar | Hard-coded `text-indigo-600` "working" label, `text-[12px]`, `muted-foreground/70`, typo class `trackint-tight`, `text-[10px]` version | Tokens (`--ring` mix), `text-xs`, full-strength muted colour. Fixed |
| 5 | Unread dot | `bg-primary` (near black) read as a bullet, not a state | `bg-ring`, the one accent. Fixed |
| 6 | Banner | Full-width `border-b` strip, two lines on a phone | A `.liquid-card` capsule inset 12px in the panel, one line with truncation, 28px dismiss. Fixed in `9a9d634a` |
| 7 | Panel, dark | Panel and frame are close in lightness (`--background` 76% over the backdrop) | Kept: the hairline and top highlight carry the edge, and cards on it are a clear step lighter. Re-check after the menus land |
| 8 | Sidebar search field | Slightly heavy: tonal fill plus the input group's own border on the lavender frame | Wait for the input-group re-skin (one surface, one ring), then re-check |
| 9 | Sidebar user menu state | The row shows its open state but no menu was on screen in the shot | The dropdown re-skin was mid-edit; re-shoot in round 2 |
| 10 | Command menu, mobile | Still has a straight rule under the search row | Being rebuilt; re-shoot in round 2 |
| 11 | `PageRows` on a phone | Descriptions at `text-sm` wrap to three lines on long routine rows | Per plan (13px floor on phones). Rows grow, nothing clips. Left |
| 12 | Tab bar | Icon-only tabs are hard to learn | The current tab shows its name beside the icon; the others carry `aria-label`s. Re-judge with the motion clips |
| 13 | Preview | `/api/me` hung every 2–3 minutes and produced blank shots | Not the UI: system Bun 1.3.14 vs the repo's 1.4.3 (C found it). Area A's preview now runs on 1.4.3, with a watchdog that restarts only the server |

## Console

No errors from the UI. Noise from the preview only: `/api/browser` 404 on every page (the sidebar's browser poll on a deployment without the browser feature; belongs to `lib/browser`, F), and 500s while the server was hung.

## Checks

- `bun run --filter app typecheck`: clean.
- `bunx biome lint app/src`: clean. `biome format`: clean.
- Tests touching A's files: 109 pass. One updated on purpose: `tests/page-empty.test.tsx` asserted the old bordered empty box; it now asserts the tonal inset.

## Next

Menus, select, popover, tabs, table, field (re-skin in progress), command menu, detail panel, `useConfirm`, loading rows; then round 2 with every float open in both themes, and the first motion run against a baseline of `liquid-ui`.
