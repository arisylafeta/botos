# Area C (Bots) — review round 3 (foundation rebase, motion, dark-mode gate)

Foundation merged first: `liquid-ui-A` @ `97d3470f` (lit `.liquid-card` with a pointer light, glass buttons, `RowActions`, `ListRow`, `GlassSwitch`/`GlassCheckbox`/`GlassSlider`, blurred scrim on `ui/dialog`, the four-field backdrop, dark `--muted-foreground` raised).

Shots: all 59 states of the area's script on the seeded Bot Ledger, desktop light and mobile dark (`/root/scratch/liquid-C/out/r5`), then the key screens again on the new foundation in desktop light and dark (`out/r6`). Motion: `tools/liquid/motion.ts`, 11 `c-*` scenarios, normal, reduced motion and dark (`out/motion-r3*`), frames extracted with ffmpeg and viewed. Contrast: `out/contrast.ts`, which reads the rendered pixels behind and inside each text run.

## Critique (r5, r6)

| # | Screen | Issue | Fix |
|---|---|---|---|
| 1 | Whole area | A landed shared versions of three things C had built locally in round 2 | Rebased: the roster tile is the foundation's `a.liquid-card` (its light, its press), C's `useSheen`/`Sheen` and `GLASS_SURFACE` deleted; `components/bots/row-actions.tsx` deleted for `RowActions`/`RowAction` from `@/components/liquid`; C's `GlassSwitch` is now A's plus `pending`, `aria-labelledby` and the return to the true value |
| 2 | Sharing | "Publish" was a quiet secondary button: the page had no main action | `PrimaryAction` (the kit's tinted glass button) |
| 3 | Goal page, phone | A trigger's title column was squeezed to 90px by "Remove" and the switch | Remove goes through `RowActions`: a "…" menu on a phone |
| 4 | Activity | A Bot whose only lined-up work is its routines opened on an empty "In progress" | Opens on Scheduled, where the row to its Routines is |
| 5 | Kit dialogs, both themes | The confirming answer is the kit's blue with white words: 3.5:1 light, 3.2:1 dark at 15px semibold | `PANE_SOLID`: `--primary` / `--primary-foreground`, as the foundation's `useConfirm` does |
| 6 | Activity, light | "Needs you" pill: 3.1:1 (11px amber on its own 12% fill) | C's `Pill` mixes the warning hue 62/38 with the text colour |
| 7 | Activity tabs, publish audience, light | Unselected tab labels 3.9:1 and 4.3:1 (the kit's `neutral-500` on the inset track) | Fixed in round 4 through `className` on `SegmentedTabs`; also filed to A, whose wrapper it is |
| 8 | Bot profile | Flipping Active stuttered | See "Performance" below: the hero is now CSS glass |
| 9 | Bots list empty state | A comment still promised a "create one" sentence that round 1 removed | Comment corrected; the page header's New Bot is on screen in every state and at 390px |

Not C's (in STATUS "Requests between areas"): the Needs you card (B), approvals rules poster (B), computers double error (D), memory duplicate CTA (F), routines warning line (F).

## Motion

Headless Chromium, software GL, on a server at load average 14 to 15 on 8 cores (six previews, six browsers, three `tsc`). Absolute numbers are not the machine a person uses; the comparisons are. No BEFORE baseline exists for these scenarios (the old screens had no glass to measure), so the reference is reduced motion on the same build, where the kit freezes its glass.

| Scenario | fps median / p5 | long tasks (n / max) | CLS | reduced motion: fps median, long max | dark: fps median |
|---|---|---|---|---|---|
| `c-roster-hover-press` (tiles, light follows pointer, press, route) | 30 / 12 | 7 / 328ms | 0 | 30, 220ms | 30 |
| `c-row-hover` (rows light up, press) | 30 / 20 | 3 / 210ms | 0 | 30, 680ms | 30 |
| `c-profile-scroll` | 30 / 3 | 22 / 503ms | 0 | 30, 627ms | 30 |
| `c-profile-to-tab` (route change and back) | 30 / 2 | 8 / 642ms | 0 | 60, 778ms | 20 |
| `c-new-bot-sheet` | 20 / 7 | 8 / 138ms | 0 | 60, 152ms | 12 |
| `c-profile-switch` (kit switch + paused banner) | 3 / 2 | 10 / 452ms | 0.013 | 60, 454ms | 2 |
| `c-profile-notify-select` (kit menu) | 3 / 2 | 8 / 592ms | 0.001 | 60, 578ms | 2 |
| `c-reset-dialog` (kit alert) | 20 / 2 | 14 / 615ms | 0 | 60, 1090ms | 2 |
| `c-publish-dialog` (kit dialog + kit tabs) | 2 / 1 | 14 / 779ms | 0 | 60, 989ms | 2 |
| `c-rename-dialog` (kit dialog + typing) | 3 / 1 | 26 / 719ms | 0 | 60, 1067ms | 2 |
| `c-activity-tabs` | skipped (the scenario looked for `role="tab"`; the kit's tabs are radios; fixed, measured in round 4) | | | | |

Reading: CSS glass (tiles, rows, scroll) holds the renderer's 30fps ceiling under this load. Everything the kit animates on a canvas falls to 2 to 3fps here, and returns to 60 under reduced motion, so the cost is the kit's animation (it pictures the page behind moving glass through the DOM, on the CPU), not layout or React. CLS is at or under 0.013 everywhere (target 0.02). Long tasks over 100ms appear in every scenario, the reduced-motion and CSS-only ones included, at this load.

### Performance: what was changed after measuring

An A/B probe (`out/perf-ab.ts`, three passes each, same session, rAF deltas and `longtask` entries):

| Variant | fps median (pass 2, 3) | long tasks: max, total |
|---|---|---|
| Rename dialog, pane as shipped (opener origin + blurred layer) | 60, 60 | 518ms / 1.3s, 407ms / 1.1s |
| … without the opener origin | 60, 20 | 386ms / 1.1s, 361ms / 1.0s |
| … without the blurred layer | 60, 60 | 465ms / 1.2s, 563ms / 1.5s |
| … without either | 60, 60 | 608ms / 1.7s, 477ms / 1.4s |
| Active switch, hero on the kit's `GlassCard` | 15, 20 | 797ms / 8.7s, 433ms / 2.2s |
| Active switch, hero as CSS glass | 30, 30 | 210ms / 1.0s, 66ms / 0.07s |

- The opener origin and the blurred scrim cost nothing measurable next to the pane itself: kept.
- The hero's canvas pane was the cost on the profile: it takes the page's picture again whenever the page under it changes (the paused banner arriving, a row re-rendering). The hero is now the foundation's CSS glass card over the same colour wash; the glass a person touches on that page (Message, the switches, Notifications) is still the kit's. Long tasks on the switch fell from 430–800ms to 66–210ms.
- First pass of every variant is 3 to 10 times worse (Vite serving modules cold, the kit compiling its shaders): a first-open cost, once per session.

### Frames viewed

- `c-rename-dialog` (light, 10fps over the opening): the scrim dims and blurs in over two frames; the pane appears small at the Name row and travels to the centre while it grows, overshooting slightly (the kit's spring); the field's focus ring arrives after the pane has settled. No frame shows the page sharp behind a full-size pane.
- `c-reset-dialog` (dark): same path from the Reset row at the bottom of the page; the dim is deep enough in dark that only blurred shapes of rows remain.
- `c-profile-notify-select` (light): the 36px button's glass widens and drops into the list, the words blur out of the button and into the items; closing reverses it.
- Reduced motion: dialogs and menus appear in place with a short fade, tiles and rows change fill without scaling, the switch knob jumps. Nothing is missing or misplaced.

## Dark-mode gate

1. **Contrast, measured** (`out/contrast.ts`: every distinct text style inside `main` or the open dialog, foreground = the rendered glyph core, background = the same pixels with the text hidden, so translucency and the backdrop are included). Dark, desktop:

| Screen | samples | min | median |
|---|---|---|---|
| Bots | 18 | 7.33 | 14.85 |
| Bot profile | 20 | 7.45 | 14.60 |
| Activity | 13 | 6.50 | 8.14 |
| Setup | 15 | 7.47 | 8.56 |
| Skills | 13 | 7.72 | 8.91 |
| Apps | 13 | 7.02 | 8.70 |
| Sharing | 8 | 7.99 | 14.57 |
| Publish dialog | 6 | 3.23 → fixed (critique 5), re-measured in round 4 | 17.50 |
| Reaching you | 15 | 6.85 | 8.08 |
| New Bot sheet | 12 | 6.57 | 14.29 |

   Secondary text (subtitles, meta lines, timestamps) is at 6.5:1 or better in dark after A's token change. Light has three more failures (critique 5, 6, 7), all fixed.
2. **Glass on dark**: cards separate from the panel by their top edge light and hairline; tiles carry the orb's colour at 60%; the kit menus are veiled (`GLASS_MENU_VEIL`) so page text does not read through; no white rims, no haze. Viewed: `bots`, `profile`, `activity-data`, `sharing-publish`, `profile-select`, `profile-delete`, `sheet-about` in dark.
3. **Focus rings**: `focus-tile`, `focus-switch`, `focus-choice`, `focus-row`, `focus-dialog` shot in dark and light through the keyboard; the ring is the foundation's 3px `--focus-ring` on tiles and rows and the kit's own 2px outline on its switch, menu button and dialog buttons. All visible on both themes.
4. **Dark states**: hover, open menu, open dialogs, alert, empty, loading and error are in the dark set.

## Checks

- Typecheck green (`bun run --filter app typecheck`).
- Biome clean on the area's files and `tools/liquid/motion.ts`.
- Area tests: 251 pass, 0 fail (`tests/bot-*.test.tsx`, `tests/goal-page-*.test.tsx`, roster, sheet, hand-off, deliveries, nav badge). Ten files were brought up to the redesign (new words, `Try again` instead of "Reload the page.", tiles instead of rows, kit dialogs, tabs).
- Console: no page errors on any scenario; 2 console errors per page, both the shell's `/api/browser` 404 poll (A/F, known).
