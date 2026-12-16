# A — review round 5 (closing)

Shots: `/tmp/shots-A/r6` (home, bots, settings, admin/people, admin/permissions, routines, connections; desktop and mobile; light and dark; all states: 48 shots, none blank), `/tmp/shots-A/r6-lab` (68), then `/tmp/shots-A/r7`, `/tmp/shots-A/r7-lab` after the last three edits.
Motion: `/tmp/motion-A/r6` (28 light), `/tmp/motion-A/r6-dark` (9), `/tmp/motion-A/r6-reduced` (7), `/tmp/motion-A/r7` (the tabs and dialogs again after the last edits).
Contrast: `/tmp/shots-A/r6-contrast.json`, `/tmp/shots-A/r7-contrast.json`.
Code: `9902e605` → `0f630c10`.
Kept in the repo: `docs/screenshots/after/A/` (31 shots) and `docs/screenshots/after/A/clips/` (8 clips, 45–300KB each).

## QA notes, final state

| Note | State |
|---|---|
| ALL-directives 1 (glass visibly in use) | Done with CSS glass on everything pressed (glass rule 14 supersedes "kit everywhere"): rail, panel, cards with sheen, tinted and clear glass buttons, lens tabs, glass floats, dialog over a blurred scrim |
| ALL-directives 2 / must-close 15 (CopilotKit sales) | Banner removed. **Open:** the OpenBot for Business dialog and its entries (four areas' files and the navigation registry): for the integrator |
| ALL-directives 3 / must-close 3 (dialogs) | One design: `ui/dialog`, `ui/sheet`, `useConfirm()`. Scrim blur, grows from the opener, Cancel then the answer, destructive in red |
| ALL-directives 4 (rows) | `ListRow`, `RowActions`, `SwitchField` |
| ALL-directives 5 (healthy seeded preview) | 48 + 68 shots, none blank, no error screens; duplicates removed from the seed |
| ALL-directives 6 (motion) | Table below; reduced motion checked |
| ALL-directives 7 (polish checklist) | Critique below |
| Dark-mode gate 1 (contrast, measured) | All targets pass in both themes (round 3 table; new rows below) |
| Dark-mode gate 2 (glass on dark) | Rail, panel, cards, tray, floats: hairline + top edge light, no white rims, no haze |
| Dark-mode gate 3 (focus rings) | `docs/screenshots/after/A/lab-focus-rings--light-and-dark.png`: seven kinds of control, both themes |
| Dark-mode gate 4 (dark states) | Every lab state and every app state is shot in dark |
| Must-close 13 (SegmentedTabs) | CSS lens; unselected labels measured below; the label is above the lens in every frame |
| Must-close 14 (glass rule) | Round 4 table; only `GlassSlider` still mounts a canvas |
| A notes 15:45 | All closed in round 3 |

## Motion, final

fps median / p5, long tasks count / longest, CLS. Software GL; BEFORE is the app before any liquid work, same machine and script.

| Scenario | BEFORE | Final (light) | Final (dark) |
|---|---|---|---|
| button hover and press | 59.9 / 59.9, 0, 0 | 59.9 / 59.5, 0, 0 | — |
| menu open/close (sidebar) | 59.9 / 29.9, 2 / 96ms, 0 | 59.9 / 29.9, 1 / 65ms, 0 | — |
| select open | 59.9 / 20, 3 / 104ms, 0 | 59.9 / 30, 1 / 83ms, 0 | — |
| route transition | 59.9 / 30, 1 / 90ms, 0 | 59.9 / 30, 0, 0 | — |
| switch toggle (settings) | 59.9 / 29.9, 1 / 87ms, 0 | 59.9 / 30, 0, 0 | — |
| command menu | 59.9 / 8.6, 3 / 80ms, 0 | 59.9 / 12, 0, 0 | — |
| sidebar collapse | 59.9 / 29.9, 2 / 69ms, 0 | 59.9 / 29.9, 0, 0 | 59.9 / 29.9, 0, 0 |
| mobile nav sheet | 59.9 / 20, 3 / 214ms, 0 | 59.9 / 30, 1 / 134ms, 0 | — |
| scroll (settings) | 59.9 / 59.5, 0, 0 | 59.9 / 59.9, 0, 0 | 59.9 / 59.9, 0, 0 |
| settings dialog | (no dialog scenario ran) | 59.5 / 12, 0, 0 | 59.9 / 10, 0, 0 |
| phone tab bar | — | 59.9 / 59.5, 1 / 58ms, 0 | — |
| phone scroll | — | 59.9 / 59.5, 0, 0 | — |
| sidebar row hover | — | 59.9 / 29.9, 1 / 56ms, 0 | — |
| lab: dialog | — | 59.9 / 10, 0, 0 | 59.9 / 12, 0, 0 |
| lab: confirm (`useConfirm`) | — | 59.9 / 12, 3 / 83ms, 0 (kit pane: 1.4 p5, 618–991ms) | 59.9 / 10, 3 / 85ms, 0 |
| lab: `ui/tabs` lens | — | 59.9 / 30, 0, 0 | 59.9 / 30.1, 0, 0 |
| lab: `SegmentedTabs` + `ui/tabs` | — | 59.9 / 29.9, 3 / 77ms, 0 (kit tabs: 20–30 median, 42–59 long tasks) | — |
| lab: card sheen and press | — | 59.9 / 59.5, 0, 0 | 59.9 / 59.9, 0, 0 |
| lab: menu + popover | — | 59.9 / 30, 1 / 61ms, 0 | 59.9 / 30, 1 / 60ms, 0 |
| lab: switch + checkbox | — | 59.9 / 29.9, 3 / 77ms, 0 | 59.9 / 29.9, 3 / 79ms, 0 |
| lab: toast | — | 59.9 / 30, 0, 0 | — |
| lab: scroll | — | 59.9 / 59.5, 0, 0 | — |
| lab: row menu on a phone | — | 59.9 / 59.9, 3 / 83ms, 0 | — |
| lab: kit slider (the one canvas left) | — | 59.9 / 15, 14 / 84ms, 0 | — |

Against the targets in PLAN §1.7: median ≥ 55 everywhere (59.5–59.9); no long task over 100ms caused by an interaction except the phone nav sheet's single 134ms task (BEFORE: 214ms); CLS 0 in every scenario; scroll 59.9 / 59.5 and above. p5 of 10–12 on the two dialog scenarios is the first paint of the scrim's window-sized blur on a renderer with no GPU (one paint, no long task).

Reduced motion (`prefers-reduced-motion: reduce`): dialog 59.9 / 12, 0 long tasks; tabs 59.9 / 59.5, 0; switch + checkbox 59.9 / 59.5; confirm 59.9 / 15; toast 59.9 / 59.5, 0; route transition 59.9 / 59.5, 0; kit slider 59.9 / 29.9. In the frames: the dialog and the confirm fade for 120ms and do not move; the lens is at its new tab on the next frame; a press does not scale; the shimmer is a still bar; the sheen does not animate in; the kit's slider draws frozen glass and still drags.

### Frames reviewed

- `clips/dialog-grows-from-trigger--dark.webm` at 25 frames a second: frames 1–3 the page; 4–8 the blur and dim arrive; 9–12 the pane fades in a little smaller and offset toward the button that opened it; 13 on, at rest. No frame shows the pane before the blur, no content under it moves.
- `clips/tabs-lens--light.webm`: `ui/tabs` Setup → Skills → Activity log → Setup → Memory, then `SegmentedTabs` All → Shared with me → Mine. The lens is on the pressed tab in each sampled frame and the label is never hidden.
- `clips/sidebar-collapse--dark.webm`, `clips/mobile-nav-sheet--light.webm`, `clips/card-sheen-and-press--light.webm`, `clips/switch-checkbox--light.webm`, `clips/confirm--dark.webm`, `clips/dialog--reduced-motion.webm`: no layout shift, no flash of unstyled glass.

## Critique of the final shots

| # | Where | Issue | Fix |
|---|---|---|---|
| 1 | Home, composer | The disabled send button was a faint capsule with a white arrow: the flat disabled capsule had landed but its words still took `--primary-foreground` (shot taken mid-edit) | `disabled:text-muted-foreground`, capsule fill 8%. Re-shot in `r7` |
| 2 | Tabs, light | The lens (white on a 3.5% track on a near-white panel) was hard to see | `.liquid-track`: 6% fill with an inner shadow, for `ui/tabs` and `SegmentedTabs`. Unselected labels take 18% of the foreground to hold their ratio on the darker track. Re-measured in `r7` |
| 3 | Dialog shot, desktop light (lab) | Console errors (createRoot twice, hook order) | Hot reload of the lab entry while I edited `confirm.tsx` during the run; not in the app. Re-shot in `r7` with 0 errors |
| 4 | Skins | The skin step wrote no shots in `r6` | Re-run in `r7` with its output kept |
| 5 | Sidebar | Reads as glass in both themes; the list fades into the tray; one avatar slot | Good |
| 6 | Permissions (12 switches) | Calm in both themes; the accent is the only colour | Good |
| 7 | Phone | Sheet, tab bar, rows with a control line: nothing wraps or overflows at 390px | Good |
| 8 | Bots count pill in the sidebar | Black on the light rail | C's component; noted in STATUS |

## Checks (final code)

- `bun run --filter app typecheck`: see the `r7` line below.
- `bun run --filter app build`: built in 39s.
- `bunx biome lint app/src tools`, `biome format`: clean.
- `bun test` (app, 3880 tests): 3795 pass, 11 fail, none in A's files: `new-routine-form` (10; the same tests fail on `liquid-ui` `875d1484` on this machine, 9 of them when the file runs by itself) and `starter-tour-route` (1; passes by itself). Must-close 10 has them with the integrator.
- Console: lab 0 errors; app `/api/browser` 404 only (F's poll, no browser feature in the preview).

## Closing run (`r7`)

After the last three edits (track for the lens, disabled capsule, `xl` size):

- Typecheck: clean.
- Lab re-shot (top, buttons, tabs, controls, dialog, confirm, focus; both themes, desktop and phone): 0 console errors. The lens reads against its track in light; the disabled primary is a quiet capsule with readable words in both themes.
- App re-shot (home, settings with states): 28 shots, none blank.
- Contrast, new rows: unselected tab label 6.31 (light) / 8.74 (dark); `SegmentedTabs` unselected label 6.26 / 8.67 (QA measured 3.9 on the kit's); selected label on the lens 20.13 / 11.91; a disabled primary button, which WCAG exempts, 4.3 / 7.08.
- Motion: `SegmentedTabs` + `ui/tabs` 59.9 / 30, 2 long tasks / 55ms (light), 59.9 / 30, 2 / 64ms (dark); `ui/tabs` alone 59.9 / 59.5, 0; dialog 59.9 / 10 (light), 59.9 / 12 (dark), 0 long tasks; confirm 59.9 / 12, 3 / 87ms. CLS 0.
- Skins (the account's skin set through the API, then put back): `openduet`, `opendots`, `openfuse` at desktop and phone, light and dark, 24 shots. Each draws its own upstream frame, unbroken, with the liquid primitives inside it (buttons, cards, rows, tabs, dialogs follow each skin's tokens). The frames themselves (`skins/*/frame.tsx`: Dots' flat sidebar with a straight rule, Fuse's phone column) were not redesigned.
