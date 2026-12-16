# Area C (Bots) — review round 4 (final)

Shots: every state again after round 3's fixes (`/root/scratch/liquid-C/out/r7`: 56 states in desktop dark, 56 in mobile light, 23 in desktop light including the keyboard-focus states, 9 in mobile dark), then the three screens touched last in both themes (`out/r8`). All viewed. Preview healthy and seeded throughout.

## Critique

| # | Screen | Issue | Fix |
|---|---|---|---|
| 1 | Activity tabs, publish audience (light) | Unselected labels at 3.9:1 / 4.3:1 | `TABS_LEGIBLE` on both `SegmentedTabs` (74% of `--foreground`): 5.0:1 and better. Filed to A for the wrapper itself |
| 2 | Kit dialogs | Confirming answer in the kit's blue | `PANE_SOLID` on all six: 6.6:1 light, 9.5:1 dark |
| 3 | Bot profile hero (dark) | After the move to CSS glass: checked that it still separates from the panel and keeps the Bot's colour | It does: edge light, hairline and the wash at 50% in dark; pointer light through `.liquid-sheen` |
| 4 | Focus, light | The kit's own 2px outline on its switch and menu button is fainter on the light panel than the foundation's 3px ring on rows and tiles | Left as the kit draws it (PLAN §1.8: on kit glass the kit's focus stands); visible in dark and light, listed under remaining issues |
| 5 | Mobile light, all states | Checked for overflow, wrapped button rows and unlabelled switches | None: the state script reports no horizontal overflow at 390px on any of the 56 states; row actions fold into "…"; every switch sits beside its row's title |

Nothing else found that is C's to fix. What is left on these pages belongs to other areas and is in STATUS ("Requests between areas").

## Numbers re-measured

- **Contrast** (`out/contrast.ts`, rendered pixels): 0 failures in light and in dark across Bots, profile, Activity, Setup, Skills, Apps, Sharing, the Publish dialog, Reaching you, the goal page and the New Bot sheet. Light minimum 4.74:1 (Setup, secondary text), dark minimum 6.50:1 (Activity meta line). Publish dialog: 6.58:1 light, 9.48:1 dark.
- **Motion** (same caveats as round 3; load average 18 to 21 during this run, so worse conditions than round 3):
  - `c-activity-tabs` (kit lens across three tabs and back): 30fps median, p5 10, CLS 0. One 1.7s long task at first mount of the page's glass, none during the lens travel in the frames viewed.
  - `c-profile-switch` after the hero change: 6.7fps median (was 3.3), longest task 417ms (was 452ms), CLS 0.013. The A/B in round 3 isolates the hero's effect better than this run does under heavier load.
  - `c-publish-dialog` in dark: 2.2fps median while the kit animates on the software renderer; 60 under reduced motion (round 3).
- **Clips** viewed frame by frame: `publish-dialog--dark` (pane over the dimmed, blurred page; lens travels between the audience tabs), `activity-tabs-lens--light`, `rename-dialog-grows-from-row--light`, `notifications-glass-menu--light`.

## QA directives and dark-mode gate: final state

All seven directives and the four C notes stay ticked as in round 2. Dark-mode gate: contrast measured and passing, glass reads on dark, focus rings shot in both themes, dark variants of hover, menus, dialogs, alert, empty, loading and error in the after set; two dark clips' worth of interaction in one dark clip (dialog + tabs) plus 20 dark screenshots.

## Checks

- `bun run --filter app typecheck`: green.
- `bunx biome lint` and `bunx biome format` on the area's folders, `app/tests` and `tools/liquid`: clean.
- `bun run --filter app build`: green (52s).
- Area tests: 251 pass, 0 fail in round 3; the five files touching what changed since: 26 pass, 0 fail.
- Console: only the shell's `/api/browser` 404 (known, not C's).
