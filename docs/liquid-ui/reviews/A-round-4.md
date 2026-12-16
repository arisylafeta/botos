# A — review round 4

Shots: `/tmp/shots-A/r5-lab` (the lab, 68 shots: every state of round 3 plus seven keyboard-focus shots in each theme).
Motion: `/tmp/motion-A/r5` (16 scenarios, light). Contrast: `/tmp/shots-A/r5-contrast.json` (unchanged from round 3: all pass).
Code: `58af236f`, then `a4deff2a` and `9902e605` written from this round's findings.

## QA notes addressed this round

- [x] Dark-mode gate 3, focus rings: Tab, then focus on the tinted button, the glass button, an interactive card, a tab, a switch, a row that is a link, and a select trigger; shot in light and dark (`r5-lab/lab-focus-*`). The 3px ring shows on all of them in both themes except the lab's bare card, which had none: `.liquid-card` that is a link or a button now draws it itself. Dark `--focus-ring` raised from 45% to 70% of `--ring`.
- [x] Timebox (16:30): this is the round after "the current one"; round 5 is the closing run.
- [x] Must-close 13 (SegmentedTabs contrast and dark lens) and 14 (glass rule): see "Glass rule" below.
- [x] Must-close 3 (one dialog design): `useConfirm()` is drawn with the same scrim and pane as `ui/dialog`.
- [ ] Must-close 15 (remove the OpenBot for Business dialog and every entry to it): not done in A. It spans the navigation registry and files of B, C and E; listed for the integrator in STATUS and in the report.

## Motion, re-measured after round 3's fixes

Same caveat: software GL, compare runs with each other. fps median / p5, long tasks count / longest.

| Scenario | BEFORE (no liquid) | Round 3–4 | Round 4 follow-up (`r5`) |
|---|---|---|---|
| dialog beside one kit button | — | 59.9 / 3.2, 11 / 179ms | 30 / 8.6, 1 / 51ms |
| dialog beside kit tabs | — | 30 / 6.7, 3 / 127ms | 59.9 / 12, 0 |
| dialog beside kit controls | — | 29.9 / 7.5, 6 / 117ms | 59.9 / 12, 0 |
| dialog, no kit (`lab-dialog-css`) | — | 59.9 / 8.6, 0 | 59.9 / 12, 0 |
| settings dialog | — | 59.9 / 8.6, 1 / 57ms | 59.9 / 12, 0 |
| lab scroll (shimmer bars on the page) | — | 59.9 / 15, 19 / 146ms | 59.9 / 30, 0 |
| `ui/tabs` lens | — | 59.9 / 59.5, 5 / 100ms | 59.9 / 59.5, 0 |
| button hover and press | 59.9 / 59.9, 0 | — | 59.9 / 59.9, 0 |
| menu + popover (lab) | — | 59.9 / 15, 3 / 85ms | 59.9 / 30, 1 / 50ms |
| menu open/close (sidebar) | 59.9 / 29.9, 2 / 96ms | 59.9 / 20, 2 / 66ms | 59.9 / 59.5, 1 / 52ms |
| select open | 59.9 / 20, 3 / 104ms | 59.9 / 29.9, 1 / 108ms | 59.9 / 59.5, 1 / 60ms |
| switch toggle (settings) | 59.9 / 29.9, 1 / 87ms | 59.9 / 15, 3 / 75ms | 59.9 / 29.9, 0 |
| command menu | 59.9 / 8.6, 3 / 80ms | 59.9 / 10, 5 / 178ms | 59.9 / 10, 0 |
| sidebar collapse | 59.9 / 29.9, 2 / 69ms | 59.9 / 12, 7 / 117ms | 59.9 / 20, 2 / 62ms |
| mobile nav sheet | 59.9 / 20, 3 / 214ms | 59.9 / 29.9, 2 / 163ms | 59.9 / 30, 2 / 137ms |

Every shell scenario is now at or better than BEFORE on long tasks, and CLS is 0 throughout. What moved them:

1. **`<html>` cannot scroll in a shell**, so Base UI no longer writes `style` on it when a float opens, so the kit no longer re-reads all of its glass: a dialog beside kit glass went from 11 long tasks to 1, and from 30fps to 60 beside tabs and controls.
2. **Shimmer on the compositor**: scroll over a page of loading bars, 19 long tasks to 0.
3. **Short shadows on the rail and the panel**: sidebar collapse back to 2 long tasks.
4. **Scrim blur that does not fade**: dialog p5 6.7 → 12, no long tasks.

Still slow on this renderer, and why: the first frames of any dialog (p5 12) are the one-off paint of a window-sized 10px blur. It is a single paint, not a stutter that repeats; a GPU does it in a frame. The dialog waits 50ms before it starts to grow so that its movement is not spent behind that paint.

### Frames

`lab-dialog-css` at 25 frames a second (contact sheet): blur lands; two frames later the pane is at about 90% of its size, half faded in and offset toward the button that opened it; next frame it is whole; the frame after it is at rest. Before the softer spring the pane simply appeared, at rest, in one frame. No layout shift under it in any frame.

## Glass rule (QA must-close 14): what changed in A's wrappers

The numbers that decided it, from this round and from C, D, E and B: the kit's canvas controls ran at 2–7fps while touched, its tabs at 15–30fps with long tasks up to 2s, a kit pane with a text field in it at 25 long tasks per 11 keystrokes, and every kit element wakes on every key press anywhere on the page.

| Wrapper | Was | Is |
|---|---|---|
| `SegmentedTabs` | kit `GlassTabs` (canvas lens) | CSS capsule lens moved with `transform`; a radio group as before; arrow keys; `sm` 32 / `md` 40 / `lg` 48; label always above the lens |
| `PrimaryButton` / `PrimaryAction` | kit `GlassButton material="tinted"` | `.liquid-button-primary` at the kit button's sizes; `asChild`, `icon`, `iconPosition` kept; a disabled one is a flat capsule |
| `GlassIconButton` | kit `GlassButton` | `Button` `secondary` (clear) or default (tinted); `tone="danger"` kept |
| `GlassSwitch`, `GlassCheckbox` | kit canvas controls | `ui/switch`, `ui/checkbox` under those names, with an optional visible `label` |
| `useConfirm()` | kit `GlassDialog` (first open: one long task of 600–990ms) | Base UI alert dialog on `.liquid-scrim` + `.liquid-float-solid` + `.liquid-dialog`; Cancel has focus; `tone: "destructive"` draws the answer in red; questions still queue |
| `GlassSlider` | kit | unchanged: the one canvas control left, for a hero |

Call sites do not change. Local workarounds in other areas (`TABS_LEGIBLE`, `ViewTabs`, flat disabled capsules, private glass switches and panes) can be deleted after merging.

## Critique of the shots

| # | Where | Issue | Fix |
|---|---|---|---|
| 1 | Focus, interactive card | No ring on a `button.liquid-card` unless the caller added one | The card draws the ring itself. Fixed |
| 2 | Focus, dark | Ring at 45% of the accent is thin on dark glass | 70% in dark. Fixed |
| 3 | Disabled primary, dark | After the flat capsule landed, its words kept `--primary-foreground` (near black on a dark capsule) | `disabled:text-muted-foreground`. Fixed, re-shot in round 5 |
| 4 | `ItemTitle` | `line-clamp-1` with `display: flex` clips without an ellipsis, and a long title could push the row wide (D) | `min-w-0 max-w-full` on the title; the ellipsis is `ListRow`'s, or a `truncate` span. Fixed in part: the primitive cannot add an ellipsis to bare text in a flex row without changing what every caller put in it |
| 5 | Tests | `new-routine-form`: 9–10 failures | Not A's: the same tests fail on `liquid-ui` (`875d1484`) on this machine (9 there, run by itself). Left for the integrator (must-close 10) |

## Checks

- `biome lint`, `biome format`: clean.
- Typecheck, tests and build run in round 5 on the final code.
