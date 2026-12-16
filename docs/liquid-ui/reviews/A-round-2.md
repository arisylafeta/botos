# A — review round 2

Shots: `/tmp/shots-A/r2b` (first pass with the new foundation, desktop), `/tmp/shots-A/r2c` (home, bots, settings, admin/people, admin/permissions, routines; desktop 1440×900 and mobile 390×844; light and dark; states: command menu, composer text, sidebar user menu, mobile nav sheet, first dialog, select open), `/tmp/shots-A/lab1` (the new dev lab `/liquid-lab.html`: every primitive, 50 shots: top, buttons, rows, controls, fields, card hover, dialog, confirm, menu, popover, toast, tooltip, select, row menu on a phone, tabs).
Code: `2480710b` → `10b4cd7d` → the commit after it.

This round exists because of the QA lead's directives (14:50, 15:00, 15:30): the first foundation was "clean and default", not "obviously liquid".

## QA directives, ticked

| # | Directive | Done | How |
|---|---|---|---|
| 1 | Glass visibly in use on primary surfaces | yes | Backdrop of four colour fields (all from `--ring`, so skins re-tint it). Sidebar is a glass rail (`.liquid-rail`) standing beside the panel. Panel and cards are translucent, lit from above, with an edge light. Interactive cards brighten, catch a pointer-following light and give on press. `Button` default is tinted glass, `secondary` clear glass. `ui/tabs` has a travelling lens; `SegmentedTabs` is the kit's. Menus, popovers, selects, tooltips, toasts are `.liquid-float`. `ui/switch` has the kit's proportions and the accent; kit canvas controls are `GlassSwitch`/`GlassCheckbox`/`GlassSlider` |
| 2 | Remove the self-host / "Book a call" banner | yes | Component and its test deleted, unmounted from `_app` and all three skin frames (`2480710b`). Open: the "OpenBot for Business" dialog itself (see STATUS, question for Ari) |
| 3 | Dialogs: strong scrim + real blur, grow from trigger | yes | `.liquid-scrim` dims and blurs 10px; `DialogContent` reads the last press and grows from it with the spring, sinks a third of the way back on close. `Sheet` uses the same scrim. `useConfirm()`: dim 0.42, tint 0.84, frost 22px |
| 4 | Rows: no dots on icon corners, truncation, hierarchy, grouped actions, mobile overflow, labelled switches | yes | `ListRow`, `RowActions`/`RowAction`, `SwitchField` in `@/components/liquid` |
| 5 | Healthy seeded preview only | yes | `shoot.sh` waits for `/api/me` and lists shots under 12KB; the blank `bots` frames of r2b were taken while Vite was re-optimising after an edit and are not counted; three duplicate seed conversations (left by the `chat-streaming` motion scenario) deleted |
| 6 | Press/hover feedback everywhere, one easing | yes | `--ease-out` for fills, `--ease-spring` for the lens, the dialog and the switch knob; press is `scale(0.97)` (cards 0.985) |
| 7 | Polish checklist | in progress | see the critique |

QA notes for A (15:45): blank shots (above); sidebar list clipped under the nav (now a mask fade, and the nav sits in its own glass tray); sidebar and canvas flat (rail + backdrop); duplicate seed titles (deleted); avatars (one 32px slot, a fine ring); Bots badge alignment (20px capsule, centred by the row); dark secondary text (dark `--muted-foreground` 0.69 → 0.76, measured in round 3).

## Critique

| # | Where | Issue | Fix |
|---|---|---|---|
| 1 | Backdrop | First pass rendered no washes at all: `radial-gradient(in oklab, ellipse …)` with the colour space before the shape and a comma after it is invalid, and the whole background dropped | Shape first, `in oklab` after it. Fixed |
| 2 | Backdrop, dark | The fourth field (`h + 150`) is orange, which is brown at dark lightness: the foot of the rail looked dirty | All four fields stay within ±62° of the accent (`h + 24` for the fourth). Fixed |
| 3 | Dialog scrim, light | Scrim at 32% with `saturate(140%)` turned the page behind a heavy purple | 24%, no saturation boost. Fixed |
| 4 | `ListRow` on a phone | With a labelled switch and a menu at its end, the title had ~110px and read "Ada Lov…" | New `control` slot: inline before the actions on a desktop, a line of its own under the text on a phone. Meta may take two lines on a phone. Fixed |
| 5 | Lab row as a link | Drew the word "row" only: a `render` element with children of its own replaces the row's content | Lab bug (`render={<a href />}`), not the primitive. Fixed |
| 6 | Kit controls | Kit blue (`#3291FF`) beside the app's periwinkle; the slider collapsed to 70px in an inline wrapper | `--glass-accent` resolved to `rgb()` for the canvas; slider wrapper is a block with a width. Fixed |
| 7 | `ui/checkbox`, dark | White box, black tick: as loud as the old switch | Accent fill, white tick, both themes. Fixed |
| 8 | `useConfirm()` | The page stayed legible through the pane (kit dim 0.3, tint 0.6, 10px), and the confirming button was kit blue | dim 0.42, tint 0.84, blur 22; the solid button is `--primary`. Fixed |
| 9 | Sidebar | Last conversation cut mid-glyph by the navigation | Mask fade over the last 28px of the list; the navigation is a `.liquid-card` tray. Fixed |
| 10 | Sidebar | Bots count pill: `--primary` black, digit off-centre | Centred by the row (the pill is C's `BotsNavBadge`; its colour is C's) |
| 11 | Switch, off | Knob shadow reads as an outline at 1× | Kept: at 2× it is a soft shadow; re-check in round 3 |
| 12 | `SegmentedTabs` in the lab | The shot script's click on "Shared with me" did not move the kit's lens | Script issue (role); motion scenario clicks by text. Re-check in the clips |

## Console

Lab: 0 errors in 50 shots. App: the same preview noise as round 1 (`/api/browser` 404, F's poll).

## Checks

- `bun run --filter app typecheck`: clean (before the row/control changes; re-run in round 3).
- `bunx biome lint app/src`, `biome format`: clean.

## Next (round 3)

Re-shoot everything after these fixes; measure contrast from pixels (dark gate); first full motion run on the lab and the shell, in light, dark and reduced motion; tests and build.
