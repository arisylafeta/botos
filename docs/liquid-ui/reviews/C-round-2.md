# Area C (Bots) — review round 2 (QA directives)

Trigger: the QA lead's notes for C (15:00) and the directives for every area (15:30, PLAN "QA directives — mandatory"). Foundation merged first: `liquid-ui-A` @ `2480710b` (cascade layer order in `index.html`, self-host banner removed).

Shots: the area's state script (`/root/scratch/liquid-C/out/cshots.ts`, 50 states) on the seeded Bot Ledger, desktop light first (`out/r3`), then the changed states again in desktop light and mobile dark (`out/r4`). All viewed with the Read tool. The preview was healthy and seeded for every shot (8 Bots, 1 pending approval, routines, goals); no 500 screen.

## Critique of the state after round 1 (`out/r3`)

| # | Screen | Issue | Fix |
|---|---|---|---|
| 1 | Bots list | A white card of identical rows on a pale panel: a table, not a roster. Nothing says "glass" but the New Bot button | The roster is a grid of glass tiles (`BotTile`): translucent fill, bright rim, the Bot's orb colours washed into the corner, a light that follows the pointer, a press that gives. Two columns on a phone, three from 640px. Shimmer of the same tiles |
| 2 | Every card of rows | `.liquid-card` at 88% white reads as white paper | `GLASS_SURFACE` in `components/bots/liquid.tsx`: 56% of `--card` under a `--card` rim, hairline and top highlight, for `BotRows`, `BotCard`, `BotEmpty`, shimmers. One string for the area |
| 3 | Rows | Hover is a 4% grey fill, the same as every stock list | A linked row lights up as a lens of its own (92% `--card`, top highlight, a hair of shadow) and gives 0.8% under the finger; pressed is the tonal fill |
| 4 | Publish, rename, delete, reset, disconnect, remove-trigger dialogs | Kit glass panes, but the scrim was the kit's 30% and the page was sharp behind: card text read through the pane's top edge and around it | `GlassPane` (`components/bots/glass-pane.tsx`) wraps the kit's `GlassDialogContent` everywhere in the area: 44% dim, a 6px blurred layer under it that fades with the pane, pane frost 22px at 84% tint |
| 5 | Same dialogs | They rose from the middle of the window whatever opened them | The pane's transform origin is the press (or the focused control from the keyboard) and it starts at 72%, so it grows out of its row or button on the kit's own spring. Reduced motion: no scale (the kit's rule stands) |
| 6 | Bot profile: Active, Pinned, Hidden; Setup: Isolated; goal page: Active; triggers; hand-offs; app and skill grants | Stock CSS switches | `GlassSwitch` (`components/bots/glass-switch.tsx`), a thin wrapper over the kit's canvas `Switch`: named for assistive technology, track in the app's accent (`--ring`, resolved per theme), `pending` without greying, returns to what is true if a change is refused. A list longer than eight rows keeps the CSS switch (PLAN §2, 16 canvases) |
| 7 | Bot profile: Notifications; Setup: Visibility | `ui/select` with a list laid over the row | `GlassChoice` (`components/bots/glass-choice.tsx`): the kit's `GlassMenu` with radio items that close on choice; the 36px button's own glass grows into the list |
| 8 | Activity rows | "Open" and "Stop" as two loose buttons beside a two-line title; on a phone they dropped to a line of their own | `RowActions` (`components/bots/row-actions.tsx`): one quiet capsule holding both on a wide screen; on a phone a single "more" button whose glass opens into the list (kit `GlassDropdownMenu`). The row never wraps |
| 9 | Glass menus, dark | The words of the page read through the menu's words | `GLASS_MENU_VEIL`: 58% of `--popover` over the list only, the rim stays clear glass |
| 10 | Setup → Name dialog | Input square with a blue border | The layer-order bug filed in round 1; fixed by A in `index.html` (`2480710b`), verified here after the merge |
| 11 | Top of every page | "Self-host OpenBot… Book a call" | Removed by A (`2480710b`); nothing in the area styled around it |

## QA directives, ticked

- [x] **1. Not flat white cards; kit visibly in use.** Kit glass now on: the Bot hero (`GlassCard`), the page's one action (`PrimaryButton`), activity tabs and the publish audience (`SegmentedTabs` = `GlassTabs`), every short dialog and alert (`GlassDialog`), Notifications and Visibility (`GlassMenu`), row overflow on phones (`GlassDropdownMenu`), every on/off setting (`controls/Switch`). Cards and rows are CSS glass with a hover and press response (a roster or a settings list repeats too often for a canvas each, PLAN §2). Checkboxes stay `ui/checkbox`: the kit's takes no `id`, and the New Bot form labels them by `htmlFor` (A's note in STATUS).
- [x] **2. No CopilotKit marketing in the area.** `grep -ri "book a call\|self-host" app/src/components/{agents,bots,bot-profile,delivery,responsibilities}` is empty.
- [x] **3. Dialogs.** Critique 4 and 5. The two long forms that stay on `ui/dialog` (Connect a phone, Add trigger) take A's scrim.
- [x] **4. Rows.** Status is a pill on the meta line (round 1), never a dot on the icon. Titles clamp to two lines with the whole title on hover. Actions are one group (critique 8), an overflow menu on phones. Every switch sits in a row whose title is its visible label.
- [x] **5. Healthy seeded preview.** Yes; error and empty states are forced per scenario by intercepting one request, never by a broken preview.
- [x] **6. Motion.** Press and hover on tiles, rows, buttons, tabs, switches, menus and dialogs; numbers in round 3.
- [x] **7. Polish checklist.** Carried into round 3 for the screens not re-shot here.

## QA notes for C (15:00), ticked

- [x] 1. "Clean but not liquid": critique 1–3, 6, 7.
- [x] 2. Publish dialog scrim and blur, growing from its trigger: critique 4, 5.
- [x] 3. Activity rows: dots off the icon corner (done in round 1), hierarchy, grouped actions, truncation: critique 8.
- [x] 4. Banner: not styled around; gone after the merge.

## Checks

- Typecheck green. Biome clean on the area's files.
- Area tests: 22 assertions still described the pre-redesign markup and words (rows, "Reload the page.", `ui/dialog`); being brought up to the redesign in round 3.
