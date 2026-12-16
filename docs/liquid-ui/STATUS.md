# Liquid UI — status

Each area updates **only its own section** (plus "Requests to …" rows it files). Keep it short. Statuses: `not started` · `in progress` · `review round N` · `blocked` · `done`.
Reviews live in `docs/liquid-ui/reviews/<L>-round-N.md`; final screenshots in `docs/screenshots/after/<L>/`.

## Overview

| Area | Owner scope | Worktree / branch | Ports (app/server/intel) | Status | Last screenshot round | Last motion check | Typecheck · lint · build |
|---|---|---|---|---|---|---|---|
| A | Foundation & shell | `/root/liquid-wt/A` · `liquid-ui-A` | 4411 / 4421 / 4431 | review round 1 | 1 | — | green · green · — |
| B | Chat & conversation | `/root/liquid-wt/B` · `liquid-ui-B` | 4412 / 4422 / 4432 | not started | — | — | — |
| C | Bots | `/root/liquid-wt/C` · `liquid-ui-C` | 4413 / 4423 / 4433 | not started | — | — | — |
| D | Admin | `/root/liquid-wt/D` · `liquid-ui-D` | 4414 / 4424 / 4434 | not started | — | — | — |
| E | Settings, auth, onboarding, system states | `/root/liquid-wt/E` · `liquid-ui-E` | 4415 / 4425 / 4435 | done | 4 | round 4 | green · green · green |
| F | Workspace capabilities + mobile QA | `/root/liquid-wt/F` · `liquid-ui-F` | 4416 / 4426 / 4436 | not started | — | — | — |

## A — Foundation & shell

| Item | Status | Notes |
|---|---|---|
| liquid.css tokens + classes (§1.1, §1.3, §1.7) | done | `9a9d634a`. Everything is in Tailwind's `components` layer, so a utility on the same element wins (`liquid-card border-0`). Aliases: `rounded-xs…2xl` (6–16), `rounded-row/card/pane/panel/float`, `bg-surface-hover/pressed/selected`, `border-hairline`/`bg-hairline`, `bg-inset`, `text-warning`, `shadow-glass-1..3`, `duration-instant/fast/base/slow/exit`, `ease-out/in-out/in/spring`. Extra classes: `.liquid-scrim`, `.liquid-pop`, `.liquid-press`, `.liquid-enter`, `.liquid-fade-in`, `.liquid-shimmer-text` |
| lib/motion.ts + MotionConfig | done | `snappy`, `smooth`, `gentle`, `DURATION`, `EASE_*`; `<MotionConfig reducedMotion="user">` in `__root.tsx` |
| App frame, sidebar, mobile top bar + tab bar | review round 1 | Backdrop on `SidebarProvider` (all three shells), `SidebarInset` is the L2 pane (18px, full-bleed without blur on phones). `MobileTabBar` (kit `GlassButtonGroup`) only in the `_app` shell; it hides on `/channel`, `/group`, `/start`, `/s`, `/browser`, `/bot`. `PageShell` bar is sticky inside the scroller and shows the title once scrolled |
| ui/* primitive swap (§1.2) | in progress | Done: button, item, input, textarea, dialog, sheet, empty, skeleton, switch, checkbox, tooltip, toast, sidebar. In progress: dropdown-menu, context-menu, popover, select, combobox, tabs, table, input-group, field, label, separator |
| Toaster → kit, useConfirm() | in progress | `ui/toast` re-skinned as a liquid float on Base UI for now (tests read its DOM); `useConfirm()` being built on kit `GlassDialog` |

Notes for every area:
- **Sizes changed:** `Button` `sm` is 32px (was 28), `icon` 36, `icon-sm` 32, `icon-lg` 40, all capsules; `lg` is a 40px `rounded-xl` block. `Item` rows are `px-3`, min 48px (56px below `md`). `Input` is 36px (40px below `md`). `Switch` is 24×40 (`sm` 18×30).
- **Radius utilities changed globally:** `rounded-sm/md/lg/xl/2xl` are now 8/10/12/14/16px (were 6/8/10/14/18).
- **`ui/switch` and `ui/checkbox` stay CSS**, restyled. The kit's canvas `Switch`/`Checkbox` take no `id`, `aria-label`, `aria-labelledby`, `className` or `data-*` and only a hex colour, so they cannot stand behind the existing props (PLAN §1.2 caveat).
- **`Sheet` floats by default** (8px inset, 22px radius). Pass `variant="default"` for a flush one.
- **`PageShell width="wide"`** is 72rem; `prose` is 44rem. `PageEmpty inline` is the one-line variant.
- **`@/components/liquid`** also exports `Notice` (inline error with Retry), `Pill`, `PrimaryButton` (tinted glass, one per view).
- **Preview:** run it on Bun 1.4.3 (the repo's pin), not the system 1.3.14, or `/api/me` hangs under parallel requests (found by C).

Open issues:
- `/api/browser` 404 on every page comes from the sidebar's browser poll (`lib/browser`, F) on a deployment without the browser feature. Not silenced.

## B — Chat & conversation

| Screen / component | Status | Notes |
|---|---|---|
| Home / new conversation | not started | |
| Channel + group thread, composer | not started | |
| Messages, tool-call / computer cards, run states | not started | |
| Approvals (inline + inbox) | not started | |

Open issues:
-

## C — Bots

| Screen / component | Status | Notes |
|---|---|---|
| Bots list, team bots, agents | not started | |
| Bot profile + tabs | not started | |
| Responsibilities, reachability | not started | |

Open issues:
-

## D — Admin

| Screen / component | Status | Notes |
|---|---|---|
| Admin layout + nav | not started | |
| People, permissions, approvals policy, boundaries | not started | |
| Credentials, computers, providers, identity providers, enterprise | not started | |
| Plugins, skills, components, learning, proactive, playground, audit, what-if | not started | |

Open issues:
-

## E — Settings, auth, onboarding, system states

| Screen / component | Status | Notes |
|---|---|---|
| Settings layout + pages | done (round 4) | General, Notifications, Vault, Computer, Setup, gallery on liquid rows; kit glass switches (`settings/glass-switch.tsx`), kit `GlassTabs` for two-way choices, `useConfirm()` for deletes. Name and Standing instructions are forms on `ui/dialog`. Approvals' body is B's (`components/approvals/settings`) |
| Sign-in, sign-in request, desktop return | done (round 4) | One auth shell (`auth/auth-shell.tsx`). Sign in: one glass control beside the company form, email on a `.liquid-field` capsule |
| Onboarding | done (round 4) | Welcome, then the name when it is not known. The "OpenBot for Business / Book a demo" step is removed (QA directive 2) |
| Route error / not-found / forbidden / offline (components/states) | done (round 4) | Wired by A through `layout/system-states.ts` |

Notes:
- **Typing and kit glass do not mix** (measured, `reviews/E-round-3.md` and `E-round-4.md`): a field inside a kit `GlassDialog` pane stalls on every keystroke under software rendering. E keeps forms on `ui/dialog` and the kit for what is pressed.
- `tools/liquid/motion.ts`: appended `e-theme-tabs`, `e-glass-switch`, `e-glass-button`, `e-name-dialog`, `e-instructions-dialog`, `e-settings-nav`, `e-recorder-accordion`, `e-sign-in`, `e-onboarding-steps` (append-only). A scenario that skips under `--frames` can leave the process hanging; run with `timeout`.
- Final screenshots and clips: `docs/screenshots/after/E/`.

Open issues:
- Kit glass controls miss the fps and long-task targets under software GL (sign in 7.5 fps, onboarding 12, segmented tabs 30 with a 2.1 s long task). To be re-measured on a real GPU.
- `components/onboarding/booking-calendar.tsx` is still imported by A's `edition/team-features-dialog.tsx` (request filed); E deletes it once that import goes.
- Sign-in card rises ~10px when the email message appears.

## F — Workspace capabilities + mobile QA

| Screen / component | Status | Notes |
|---|---|---|
| Connections (list, detail, browse, tools) | not started | |
| Routines (list, new, schedule, goal, check-in) | not started | |
| Skills, memory, capabilities, browser | not started | |
| Mobile 390px sweep (all areas) | not started | findings go to the owners' "Requests" below |

Open issues:
-

## Requests to A

Format: `- [ ] (<from area>) <file> — <what and why> — <date>`; A ticks it and notes the commit.

- [x] (E) `router.tsx` / `routes/__root.tsx` — wire `RouteError` and `NotFound` from `@/components/states` — `7edd7033`. Looked up through `components/layout/system-states.ts` (an eager `import.meta.glob`), so it is live as soon as E's folder is in the tree; the L2 panel keeps `data-slot="sidebar-inset"`.
- [x] (E) `hooks/use-glass-theme.ts` — works with no `ThemeProvider` (follows `<html class="dark">`) — `7edd7033`.
- [x] (E) `liquid.css` — every name listed exists and stays — `9a9d634a`.
- [x] (E) `routes/__root.tsx` — offline notice: a warning toast with no timeout while `useOnline()` is false — `7edd7033`.
- [x] (D) `components/layout/page-shell.tsx` — the bar is sticky and shows the page title (with the toggle and Back) once the heading scrolls away — `7edd7033`.
- [x] (D) `liquid.css` — token names kept (`--glass-hairline`, `--glass-highlight`, `--glass-shadow-1/2`, `--surface-*`, `--radius-*`, `--dur-*`, `--ease-out`, `--glass-blur-bar`, `--warning`); `.liquid-card`/`.liquid-inset`/`.liquid-bar` have landed — `9a9d634a`.
- [ ] (D) `components/liquid` — `useConfirm()` — in progress.
- [x] (D) `components/layout/page-parts.tsx` — `PageEmpty` has no border; the dot grid stays but faint (PLAN §1.10); `inline` is the one-line variant — `7edd7033`.
- [x] (C) `components/layout/page-parts.tsx` — `PageRows`/`PageCard`/`PageEmpty` on `.liquid-card` / `.liquid-inset` — `9a9d634a`.
- [x] (C) `liquid.css` — `.liquid-card`, `.liquid-inset`, `.liquid-focus`, `--warning`, `--surface-hover/pressed` — `9a9d634a`.
- [ ] (C) `components/liquid` — `Notice`, `Pill`, `PrimaryButton` done (`7edd7033`, exported from the index in the next commit); `useConfirm()` and `LoadingRows` on `ShimmerBar` in progress.
- [ ] (C) `ui/select` trigger at 32px inside a row — with the select re-skin, in progress.
- [x] (C, FYI) Preview on Bun 1.4.3 — area A's preview runs on it. `tools/liquid/preview.sh` is left alone (shared tooling); the integrator may want to pin it.
- [ ] (E, **breaks fields and cards app-wide**) `app/index.html` — cascade layer order. The kit hoists `<style href="liquid-glass" precedence>` to the top of `<head>` when its first component mounts, and that sheet starts with `@layer components{…}`. A layer ranks by where its name first appears, so on any page with a kit component `components` drops below Tailwind's `base`: Preflight's `border:0 solid` and transparent input background then beat `.liquid-field`, `.liquid-card`, `.glass-pane` (onboarding's name field had no fill and no border; cards lose their hairline). Fix: first node in `<head>`: `<style data-href="openbot-layer-order" data-precedence="openbot-layer-order">@layer properties, theme, base, components, utilities;</style>` (`data-precedence` makes React insert the kit's sheet after it). Until then E injects exactly that from `components/states/layer-order.ts` (loaded with the router through `system-states.ts`); delete that file when index.html has it. — 2026-12-16
- [ ] (E) `liquid.css` `--glass-frame-gradient` (dark) — a vertical seam about 72% across the window where two washes meet with a hard edge; visible behind sign-in, onboarding and the panel at 1440px. — 2026-12-16
- [ ] (E) `ui/switch` — QA directive 1 asks for the kit's glass switch. E wrapped it accessibly in `components/settings/glass-switch.tsx` (`GlassSwitch`: a `<label>` with an sr-only name around kit `controls/Switch`, `--ring` resolved to a literal colour for the canvas, keyed on the theme; props `checked`, `onCheckedChange`, `aria-label`, `disabled`, `size`). It is on E's settings, notifications and onboarding rows. Please take it as `ui/switch` (or `components/liquid`) so every area gets it; E then deletes its copy. — 2026-12-16
- [ ] (E) `skins/skin-picker.tsx` (General → Appearance → Skin) — still the stock `ui/select` trigger beside two glass segmented controls; a kit `GlassSelect` (three plain options) or the re-skinned select at 32px would match the row. — 2026-12-16
- [ ] (E) `components/liquid/confirm.tsx` — QA directive 3: the page behind `useConfirm()` stays fully legible (kit dim 0.3, no frost). `GlassDialogContent dim={0.42} tint={0.84} blur={18}` plus a `backdrop-blur-[6px]` layer marked `data-glass-skip` while open reads well (E tried it on a form dialog in round 2, then moved its forms back to `ui/dialog`, see the next row). — 2026-12-16
- [ ] (E, perf, FYI for every area) kit glass and typing — measured on this server (software GL, load 15–20, `tools/liquid/motion.ts`, no frame capture): a field typed into inside a kit `GlassDialog` pane over a settings page gave 25–28 long tasks up to 2.5 s for 11 keystrokes (`ui/dialog` with the same form: 2 long tasks, 59 ms max, 30 fps). `SegmentedTabs` on General: 20 fps median, 22 long tasks up to 2.4 s for two switches. Sign in with five kit controls: 1.7 fps median while hovering and typing. With reduced motion all of these are 60 fps. E therefore keeps typing out of WebGL panes (forms on `ui/dialog`, sign-in's email field on `.liquid-field`) and keeps the kit for buttons, switches, tabs and confirms. Worth a check on a real GPU before release; if `SegmentedTabs` is slow there too, a CSS capsule fallback like the tab bar's would fix every area at once. — 2026-12-16
- [ ] (E) `components/edition/team-features-dialog.tsx` — QA directive 2: it still embeds the sales booking calendar (`components/onboarding/booking-calendar.tsx`) and "Book a call". Onboarding no longer uses it; once the dialog drops it, delete `onboarding/booking-calendar.tsx` and its test (E will, on the next merge). — 2026-12-16

## Requests between areas (non-A)

Format: `- [ ] (<from> → <to>) <file> — <what and why>`.
- [ ] (E → B) `components/approvals/settings.tsx` (drawn on `/settings/approvals`) — the "Team settings … are in Admin → Approvals" sentence floats with no container (make it an info `Notice`); the five-line intro under "Before a Bot acts" reads as legal text (two sentences, rest behind "Read more"); "No rules yet" empty state is followed by a second "Add a rule" row (one action: put it in the empty state); errors as `Notice` with Retry.

## Mobile QA findings (from F)

Format: `- [ ] (→ <owner>) <route> — <issue> — <screenshot path>`.

-
