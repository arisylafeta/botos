# Area D (Admin) — review round 4 (final)

Shots: `tools/liquid/shoot.ts --area D` after round 3's fixes (124 files, `/tmp/shots-D/r5`, 0 errors; console: only the preview's feature-off 404s), plus 85 state shots in both themes at both sizes (`/tmp/shots-D/r5/states`: menus, dialogs, kit confirms, hover, loading, error, dirty forms, lists filled with canned reads). Motion re-run with the box quieter (load 6 instead of 15–25): `/tmp/motion-D/r5`, `/tmp/motion-D/r6`.
The keepers are in `docs/screenshots/after/D/` (41 PNGs) and `docs/screenshots/after/D/clips/` (5 clips).

## Critique

1. **Glass tabs, dark theme, in motion** (Automatic learning, Activity, Playground, Routines, Identity providers). Not visible in any screenshot, because screenshots are taken with reduced motion: when a tab is pressed in dark, the travelling lens is a **solid white pill and the selected label disappears into it**; it stays white until the lens settles. Seen in the frames of the dark tabs clip (`/tmp/motion-D/r5/sheet-dark-tabs.png`). Cause: the kit reads the lens colour from the flat highlight's computed background and keeps only red, green and blue (`glass-lens.tsx`, `color = [c[0], c[1], c[2]]`); the foundation's wrapper gives the highlight `--glass-card-fill`, which in dark is the foreground at 5.5% alpha. Without the alpha that is near-white.
2. Learning, 390px: verified, the Save bar hides what it covers and the master switch is on its title's line.
3. Activity: verified, the idle send button is a plain quiet button in both themes.
4. Computers, dark: verified, notices have even padding.
5. Kit confirm in dark at 390px (Remove the guidance?): verified after A's pane frost, the pane is clean; the page around it is dimmed, the confirming button is the theme's primary.
6. Proposal dialog (Automatic learning), dark: the scrim blurs the page to shapes; nothing is legible behind the float.
7. People, 390px, dark: with the role pill and the menu at the end, an address is cut after about 20 characters ("jonas.weber@acme.test ·…"). The whole line is in `title`, but a phone has no hover. Left: the alternative is a second line per person, which is what round 2 removed.

## Fixed

- 1: `ViewTabs` in `components/manage/liquid-parts.tsx` wraps the foundation's `SegmentedTabs` and gives the highlight, in dark only, the same tone as an opaque colour (`color-mix(in oklch, var(--background), var(--foreground) 9%)`). All eight tab sets in Admin use it. Frames after the fix (`/tmp/motion-D/r6/sheet-dark-tabs.png`): the lens is a tinted pill with its label readable from the first frame to the last; at the brightest point of the kit's settle the pill is a light lavender under a white label, which lasts a few frames. Requested of A for the wrapper itself, so every area gets it; `ViewTabs` goes when that lands.

## Motion, re-measured at load 6

Same tool and caveats as round 3 (headless, software GL, dev server); the machine was at load average about 6 on 8 cores instead of 15–25.

| Scenario | Theme | fps median | fps p5 | Long tasks | Longest | CLS |
|---|---|---|---|---|---|---|
| Row menu (People): open, move over items, close | light | 59.9 | 30 | 1 | 60ms | 0 |
| Row menu | dark | 59.9 | 30 | 1 | 55ms | 0 |
| Row menu, 390px | dark | 59.9 | 59.9 | 1 | 53ms | 0 |
| Glass tabs (Automatic learning) | light | 30 | 15 | 5–7 | 77–108ms | 0 |
| Glass tabs | dark | 59.9 | 15–20 | 5–7 | 64–92ms | 0 |
| Glass tabs, reduced motion | light | 59.9 | 29.9 | 4 | 89ms | 0 |
| Dialog open/close (Routines, Daily limit) | dark | 30 | 8.6 | 1 | 66ms | 0 |
| Scroll, Activity | light | 59.9 | 29.9 | 0 | 0 | 0 |
| Route changes (Overview → People → Permissions → Activity) | light | 59.9 | 29.9 | 3 | 218ms | 0 |
| Overview: move over cards, press one | dark | 59.9 | 30 | 0 | 0 | 0 |

Against PLAN §1.7 (median ≥ 45 on software GL, p5 ≥ 30, no long task over 100ms from an interaction, CLS ≤ 0.02):
- CLS: 0 everywhere, in every run of every round.
- Met at this load: row menu, overview cards, Activity scroll (59.9 and no long task here; round 3's 30 fps and 15 long tasks were on the loaded machine), tabs with reduced motion, and tabs in dark in the three runs at this load (59.9; 30 in both runs at load 15–25).
- Not met: glass tabs in light at 1440px (15, 20, 30 and 30 fps median in its four runs across both rounds; long tasks up to 108ms here and 197ms under load); the dark dialog's median of 30 in this run (59.9 in round 3's second run, so it is noise or the scrim's blur in software, not settled); route changes (one long task of 194–435ms on the first visit to a route, in a dev server that compiles it on demand; not measured on a production build); p5 below 30 on tabs and the dialog.
- None of these was measured on a GPU. The honest summary is "no layout shift, most interactions at the frame rate, the kit's lens and the blurred scrim are the two expensive things in software, and I could not show they are fine on real hardware from here".

Reduced motion: the dialog fades without growing, the lens jumps to its tab, cards do not scale, shimmers stand still, the form bar appears without sliding. Nothing is missing or broken.

Dark clip for the gate: `docs/screenshots/after/D/clips/glass-tabs--dark.webm` and `dialog-open-close--dark.webm`.

## QA directives, final

| # | Directive | Admin |
|---|---|---|
| 1 | Kit glass visibly in use | Tabs and view switches: kit `GlassTabs` through `ViewTabs` (8 sets). Primary action per view: tinted kit glass (`PrimaryAction`). Yes/no confirms: kit `GlassDialog` through `useConfirm()` (rule, guidance, Vault revoke, Playground delete). Cards: the foundation's lit glass; pressable ones brighten, carry the pointer light and press. Menus, selects, popovers, dialogs: the foundation's liquid floats. Switches: the foundation's accent switch (the kit's canvas switch cannot stand behind controlled, server-backed rows; A's note in `ui/switch.tsx`). Not on the kit's alert: Reset/Update computer and Delete skill (`ui/dialog`, because tests read its role and title slot) |
| 2 | No sales/marketing | None in Area D's files |
| 3 | Dialogs | Blurred scrim, grow from their trigger (verified in frames), Cancel first, primary last |
| 4 | Rows | No status dots on icon corners; titles truncate with `title`; one meta line; actions grouped; at 390px one "…" menu per row and every switch on its title's line |
| 5 | Healthy seeded preview | Yes. Feature-off states are designed, and their loaded states were shot with canned reads in the browser |
| 6 | Motion | Hover and press on rows, cards, buttons, tabs, switches; tokens only; reduced motion honoured; numbers above |
| 7 | Polish | Done per screen at 1440 and 390 in both themes. Open: People's cut address on a phone (7), `PageEmpty` weight under stat tiles on Routines (A), Approvals policy card at 390px (B) |

Dark-mode gate: contrast measured in round 3 (lowest drawn text 6.13:1), focus rings shot in round 3 (`state-focus-rings--dark.png`), dark states and two dark clips in this round, and one dark-only motion defect found and fixed (1).

## Checks

All run after the last code change (`ViewTabs`), except where said.

- `bun run --filter app typecheck`: green.
- `bunx biome lint app/src tools/liquid`, `biome format`: green.
- `bun run --filter app build`: green.
- Tests: 181 pass, 0 fail in the 23 files for the screens `ViewTabs` touches (Activity, learning, routines, playground, identity providers, Vault, Admin in the personal edition). Before that change: 511 pass, 0 fail in the 79 files that touch Admin, Activity, Boundaries, Vault, skills, apps, learning, routines, playground and UI components. The whole suite was not run (memory rules).
- Re-shot after `ViewTabs`: Automatic learning, Activity, Playground, Routines (16 shots, 0 console errors).
