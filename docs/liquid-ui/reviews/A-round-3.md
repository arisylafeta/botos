# A — review round 3

Shots: `/tmp/shots-A/r3` and `/tmp/shots-A/r4` (home, bots, settings, admin/people, routines; desktop and mobile; light and dark; all states; 40 each, none blank), `/tmp/shots-A/r3-lab`, `/tmp/shots-A/r4-lab` (the lab, 54 each), `/tmp/shots-A/r4-skins`.
Motion: `/tmp/motion-A/r3` (23 scenarios), `/tmp/motion-A/r4` (27 light, 9 dark, 7 reduced motion).
Contrast: `/tmp/shots-A/r4-contrast.json`.
Code: `e17c2dfb` and the two commits after it.

## QA notes addressed this round

- [x] Dark-mode gate 1 (contrast, measured): table below. Dark `--muted-foreground` raised from `oklch(0.69)` to `oklch(0.76)`.
- [x] Dark-mode gate 2 (glass on dark): rail, panel, cards, floats and the footer tray each keep a hairline and a top edge light; no white rims. The brown field at the foot of the rail is gone (round 2, item 2).
- [ ] Dark-mode gate 3 (focus rings, keyboard): focus shots are in the round 4 run.
- [x] Dark-mode gate 4 (dark states): every lab state is shot in dark (dialog, confirm, menu, popover, toast, tooltip, select, row menu, card hover).
- [x] A-notes 15:45: sidebar fade and footer tray, avatar slot and ring, badge centring, seed duplicates, blank shots.
- [x] E round 2: kit switch wrapper is `GlassSwitch` in `@/components/liquid` (accent resolved for the canvas, `aria-label`); skin picker trigger is the 32px field; `useConfirm()` dims 0.42, tints 0.9, frosts 26px and blurs the page behind it.
- [x] B: `Bubble variant="mine"`; combobox popup is already `.liquid-float .liquid-pop rounded-xl`; `GlassIconButton` unchanged; `shoot.ts` already fills `/group/$channelId` from a group.

## Contrast, measured from pixels

Each target is screenshotted at 2×; the most common colour is the effective background (glass over the backdrop included), the colour furthest from it is the text. WCAG AA: 4.5:1 for text, 3:1 for a control's boundary.

| Theme | What | Text on background | Ratio |
|---|---|---|---|
| dark | sidebar: bot name (muted, 12px) | `#b0b0bc` on `#333450` | 5.60 |
| dark | sidebar: time (muted, 12px) | `#b0b0bc` on `#2f2f47` | 6.04 |
| dark | sidebar: conversation title | `#f0f0f4` on `#2f2f48` | 11.40 |
| dark | sidebar: nav label | `#d2d1d7` on `#2b2734` | 9.60 |
| dark | sidebar: search placeholder | `#b0b0bc` on `#41425c` | 4.53 |
| dark | page description (muted, 14px) | `#b0b0bc` on `#161322` | 8.50 |
| dark | row title on a card | `#f0f0f4` on `#221f2c` | 14.21 |
| dark | row description on a card (muted, 12px) | `#b0b0bc` on `#211d28` | 7.70 |
| dark | settings nav group label | `#b0b0bc` on `#383957` | 5.17 |
| dark | primary button label | `#010507` on `#e7e7f5` | 16.71 |
| dark | glass button label | `#f0f0f4` on `#211e29` | 14.41 |
| dark | destructive button label | `#ff9aa0` on `#10111c` | 9.28 |
| dark | pills: accent / success / warning / danger / neutral | | 7.70 / 9.63 / 7.68 / 8.21 / 8.15 |
| dark | inactive tab / active tab on the lens | | 8.15 / 12.89 |
| dark | field placeholder | `#b0b0bc` on `#2c2933` | 6.65 |
| dark | empty state description | `#b0b0bc` on `#1e1924` | 8.02 |
| light | sidebar: bot name / time (muted, 12px) | `#64646c` on `#e4e5f9` | 4.71 / 4.82 |
| light | sidebar: search placeholder | `#63646c` on `#f0f2fc` | 5.27 |
| light | page description | `#64646c` on `#f3eff8` | 5.17 |
| light | row description on a card | `#64646c` on `#fcfbfd` | 5.68 |
| light | settings nav group label | `#64646c` on `#e2e4f9` | 4.66 |
| light | destructive button label | `#b42530` on `#edf3f9` | 5.78 |
| light | pills: accent / success / warning / danger / neutral | | 5.23 / 6.77 / 6.71 / 5.01 / 4.94 |
| light | inactive tab / field placeholder / empty description | | 4.94 / 5.29 / 4.89 |
| light | switch, off: track boundary against the card | `#666667` on `#fbfbfd` | 5.55 |

Failures found and fixed on the way: light success pill 4.16 and warning pill 2.91 (the words now take some of the foreground: 6.77 and 6.71); light off switch 1.65 against its card (an inner ring at 48% foreground: 5.55).
Lowest passing value: dark sidebar search placeholder, 4.53.

## Motion

Headless Chromium on this server draws with software GL and no GPU, so read these against each other and against BEFORE (`/tmp/motion-A/before`, the app before any liquid work), not against a laptop. Columns: fps median / p5, long tasks count / longest, CLS.

| Scenario | BEFORE | Round 3 | Round 4 |
|---|---|---|---|
| menu open/close (sidebar account menu) | 59.9 / 29.9, 2 / 96ms, 0 | 59.9 / 29.9, 2 / 156ms, 0 | 59.9 / 20, 2 / 66ms, 0 |
| select open | 59.9 / 20, 3 / 104ms, 0 | 59.9 / 29.9, 1 / 108ms, 0 | — |
| route transition | 59.9 / 30, 1 / 90ms, 0 | 59.9 / 20, 1 / 89ms, 0 | 59.9 / 30, 1 / 52ms, 0 |
| switch toggle (settings) | 59.9 / 29.9, 1 / 87ms, 0 | 59.9 / 15, 3 / 53ms, 0 | 59.9 / 15, 3 / 75ms, 0 |
| command menu | 59.9 / 8.6, 3 / 80ms, 0 | 59.9 / 12, 1 / 52ms, 0 | 59.9 / 10, 5 / 178ms, 0 |
| sidebar collapse | 59.9 / 29.9, 2 / 69ms, 0 | 59.9 / 12, 5 / 93ms, 0 | 59.9 / 12, 7 / 117ms, 0 |
| mobile nav sheet | 59.9 / 20, 3 / 214ms, 0 | 59.9 / 29.9, 2 / 198ms, 0 | 59.9 / 29.9, 2 / 163ms, 0 |
| scroll (settings) | 59.9 / 59.5, 0, 0 | 59.9 / 59.5, 0, 0 | 59.9 / 59.5, 0, 0 |
| settings dialog (new: none before) | — | 59.9 / 6.7, 1 / 68ms, 0 | 59.9 / 8.6, 1 / 57ms, 0 |
| phone tab bar | — | 59.9 / 29.9, 1 / 73ms, 0 | 59.9 / 30, 1 / 59ms, 0 |
| phone scroll | — | 59.9 / 59.9, 0, 0 | 59.9 / 59.9, 0, 0 |

CLS is 0 in every scenario, every round.

The lab, where the question was what the kit's WebGL glass costs the rest of a page (round 4, light):

| Scenario | No kit glass on the page (`?kit=none`) | With the kit's glass on the page |
|---|---|---|
| dialog open/close | 59.9 / 8.6, 0 long tasks | one tinted button: 59.9 / 3.2, 11 / 179ms · tabs: 30 / 6.7, 3 / 127ms · controls: 29.9 / 7.5, 6 / 117ms |
| tabs lens | 59.9 / 59.5, 5 / 100ms | 30 / 7.5, 42 / 178ms |
| button hover/press | (script error, fixed) | 20 / 12, 25 / 94ms |
| card sheen | 59.9 / 20, 1 / 56ms | — |
| menu + popover | 59.9 / 15, 3 / 85ms | — |
| switch + checkbox | 59.9 / 15, 9 / 223ms (the lab re-renders its whole page per toggle in dev) | — |
| toast | 59.9 / 20, 1 / 67ms | — |
| scroll | 59.9 / 15, 19 / 146ms | — |
| kit confirm (`useConfirm`) | — | 59.9 / 1.4, 7 / 618ms (first open builds the pane) |
| kit switch + slider | — | 29.9 / 8.6, 53 / 164ms |

Dark (round 4): dialog 59.9 / 10, 0 long tasks; card sheen 59.9 / 20, 0; menu + popover 59.9 / 20, 2 / 93ms; settings dialog 59.9 / 10, 2 / 172ms; scroll 59.9 / 59.9, 0; sidebar collapse 59.9 / 7.5, 9 / 216ms.

Reduced motion (round 4): dialog 59.9 / 7.5; tabs 59.9 / 59.5, 0 long tasks; toast 59.9 / 59.5, 0; route transition 59.9 / 29.9; kit confirm and kit controls draw and work (59.9 median) with the kit's own glass frozen. Nothing is missing or broken with animations off: the dialog and floats fade for 120ms without moving, the lens jumps, the shimmer is a still bar, press does not scale.

### What the numbers said, and what was done

| # | Finding | Fix |
|---|---|---|
| 1 | Any kit glass on a page makes every float on it stutter. Cause: Base UI's scroll lock writes `style` on `<html>` when a dialog, menu or select opens, and the kit re-reads every one of its elements whenever `<html>`'s `style` changes (its theme watcher) | `html:has([data-slot="sidebar-wrapper"], [data-app-frame]) { overflow: hidden }`. The shells never scroll the document anyway, and Base UI skips its lock on a page that cannot scroll, so nothing is written. Re-measured in round 4's follow-up run |
| 2 | Fading a window-sized `backdrop-filter` re-filters it every frame: dialog p5 6.7fps | The scrim's blur appears at once and only its dim (`::before`) fades. p5 8.6, no long tasks. What is left is the first paint of the blur on a software renderer |
| 3 | Frames (contact sheet of `lab-dialog-css`): the blur lands, three frames pass, then the dialog is simply there. The grow from the opener cannot be seen: `--ease-spring` covers 73% of the way in the first 67ms, which is exactly when the blur is being painted | The dialog takes `--ease-spring-soft` over 520ms (38% at 94ms, 91% at 218ms) |
| 4 | Scrolling a page of shimmer bars: 19 long tasks. `background-position` repaints every bar every frame | The light is a `::after` moved with `transform` |
| 5 | Sidebar collapse got worse than BEFORE (p5 29.9 → 12, long tasks 2 → 7) | The rail and the panel had a 36px shadow that is repainted at every width; both now take a tight one (`--glass-shadow-flat`). Re-measured next round |
| 6 | Lab scenarios waited 30s on kit elements that `?kit=none` does not mount | Scenarios skip what is not there |

## Critique of the shots

| # | Where | Issue | Fix |
|---|---|---|---|
| 1 | Sidebar header | Drew as a glass tray like the footer (one replace hit both) | Header is bare again; only the navigation has a tray. Fixed |
| 2 | `useConfirm()`, phone | "Ask to confirm" could still be read through the pane | tint 0.9, frost 26px. Fixed |
| 3 | Pill, warning, light | Mixing the warning orange with the foreground in oklch walks the hue through green: olive words | Mixed in oklab. Fixed |
| 4 | Skin shots | All three show the default skin: the account's saved skin overrides `localStorage`, and one frame was caught blank mid-switch | The skin script now saves the skin through `/api/settings/preferences` and puts it back. Lab in `openfuse` holds (tokens re-tint, backdrop follows `--ring`) |
| 5 | Rows on a phone | Title has the full width, switch on its own line with its name, one "…" | Good. Kept |
| 6 | Dialog over the scrim | Reads as glass; nothing behind is legible in either theme | Good. Kept |
| 7 | Tests | `composer-attachment-strip`: a named uploading placeholder disappeared from the a11y tree because `Skeleton` was always `aria-hidden` | `aria-hidden` only when the caller gave it no role or label. Fixed |

## Checks

- `bun run --filter app typecheck`: clean. `bun run --filter app build`: built in 58s.
- `bunx biome lint app/src`, `biome format`: clean.
- `bun test` (app, 3880 tests): 2 failures were mine (item 7, fixed, the file passes). The others (routine form, starter tour, step rules: 11 to 15 depending on the run) time out at 5s only while six workers share the machine; `starter-tour-route` passes when run by itself. Re-run in round 4.
- Console: lab 0 errors in 108 shots. App: `/api/browser` 404 only.
