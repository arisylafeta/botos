# Liquid UI — status

Each area updates **only its own section** (plus "Requests to …" rows it files). Keep it short. Statuses: `not started` · `in progress` · `review round N` · `blocked` · `done`.
Reviews live in `docs/liquid-ui/reviews/<L>-round-N.md`; final screenshots in `docs/screenshots/after/<L>/`.

## Overview

| Area | Owner scope | Worktree / branch | Ports (app/server/intel) | Status | Last screenshot round | Last motion check | Typecheck · lint · build |
|---|---|---|---|---|---|---|---|
| A | Foundation & shell | `/root/liquid-wt/A` · `liquid-ui-A` | 4411 / 4421 / 4431 | review round 2 | 2 | — | green · green · — |
| B | Chat & conversation | `/root/liquid-wt/B` · `liquid-ui-B` | 4412 / 4422 / 4432 | not started | — | — | — |
| C | Bots | `/root/liquid-wt/C` · `liquid-ui-C` | 4413 / 4423 / 4433 | done | 4 | round 4 | green · green · green |
| D | Admin | `/root/liquid-wt/D` · `liquid-ui-D` | 4414 / 4424 / 4434 | not started | — | — | — |
| E | Settings, auth, onboarding, system states | `/root/liquid-wt/E` · `liquid-ui-E` | 4415 / 4425 / 4435 | not started | — | — | — |
| F | Workspace capabilities + mobile QA | `/root/liquid-wt/F` · `liquid-ui-F` | 4416 / 4426 / 4436 | not started | — | — | — |

## A — Foundation & shell

| Item | Status | Notes |
|---|---|---|
| liquid.css tokens + classes (§1.1, §1.3, §1.7) | done | Everything is in Tailwind's `components` layer, so a utility on the same element wins (`liquid-card border-0`). The layer order is declared first in `app/index.html`, so the kit's hoisted style can no longer push `components` under `base` |
| lib/motion.ts + MotionConfig | done | `snappy`, `smooth`, `gentle`, `DURATION`, `EASE_*`; `<MotionConfig reducedMotion="user">` in `__root.tsx` |
| App frame, sidebar, mobile top bar + tab bar | review round 2 | Backdrop of four colour fields; the sidebar is a glass rail (`.liquid-rail`) beside the L2 panel (`.liquid-pane`); `MobileTabBar` is a glass capsule |
| ui/* primitive swap (§1.2) | review round 2 | All done. See the notes below for what changed under you |
| Toaster, useConfirm() | done | `ui/toast` is a liquid float on Base UI (tests read its DOM); `useConfirm()` is the kit's `GlassDialog` |
| QA directives (PLAN "QA directives — mandatory") | review round 2 | Banner removed; dialogs grow from their opener over a blurred scrim; row primitive; glass buttons, tabs lens, switch |

**What every area gets by merging `liquid-ui-A` (QA directives):**
- **Glass cards:** `.liquid-card` is lit from above with an edge light. A `.liquid-card` that is an `<a>` or `<button>` (or carries `.liquid-card-interactive`) brightens under the pointer, a light follows the pointer across it, and it gives on press. Add `.liquid-sheen` to any other surface for the same light. No work needed for `Item variant="outline"` rendered as a link.
- **Buttons:** `Button` default is tinted glass (`.liquid-button-primary`), `secondary` is clear glass. The one CTA of a view is still `PrimaryButton` (= `PrimaryAction`), the kit's refractive `GlassButton`.
- **Tabs:** `ui/tabs` has a travelling lens (spring). 2–5 sibling views: `SegmentedTabs` (kit `GlassTabs`).
- **Dialogs:** `ui/dialog` and `ui/sheet` sit on `.liquid-scrim` (dim + 10px blur) and `DialogContent` grows out of whatever was pressed to open it (no props; it reads the last press). Confirms: `useConfirm()` (kit `GlassDialog`).
- **Rows:** `ListRow` (`media`, `title`, `status`, `meta`, `actions`, `render`, `variant="card"`) from `@/components/liquid`: one-line title with ellipsis and `title` tooltip, status as a `Pill` beside the title (never a dot on the avatar), one-line meta, actions that never shrink. `RowActions` + `RowAction`: quiet buttons on a desktop, one "…" menu below 768px (`collapse="always"` for more than two). `SwitchField label="Active"`: a switch that shows its name on a phone and keeps it for a screen reader on a desktop.
- **Switch / checkbox:** `ui/switch` has the kit's proportions (wide pill knob that swells while held) and the accent (`--glass-accent`) while on, in both themes; it stays CSS because it is controlled by server state at ~50 call sites (the kit's switch flips before the caller agrees, and takes no `id`/`aria-*`). The kit's canvas controls are `GlassSwitch`, `GlassCheckbox`, `GlassSlider` in `@/components/liquid` for hero controls (≤ ~12 kit elements a view).
- **Names:** `InlineNotice` = `Notice`, `StatusPill` = `Pill`, `PrimaryAction` = `PrimaryButton`. `LoadingRows` is on `ShimmerBar`. `SelectTrigger size="sm"` is the 32px field for a row.
- **Sizes:** `Button` `sm` 32px, `icon` 36, `icon-sm` 32, `icon-lg` 40, capsules; `lg` is a 40px `rounded-xl` block. `Item` rows `px-3`, min 48px (56px below `md`). `Input` 36px (40px below `md`). `Switch` 24×52 (`sm` 20×42).
- **Radius utilities:** `rounded-sm/md/lg/xl/2xl` are 8/10/12/14/16px. `rounded-row/card/pane/panel/float`.
- **`Sheet` floats by default** (8px inset, 22px radius). `variant="default"` for a flush one.
- **`PageShell width="wide"`** is 72rem; `prose` 44rem. `PageEmpty inline` is the one-line variant. The bar's copy of the title is drawn only once the heading has scrolled away (one element with the title at a time).
- **Dev lab:** `/liquid-lab.html` on any preview shows every primitive in one page.
- **Preview:** run it on Bun 1.4.3 (the repo's pin), not the system 1.3.14.

Open issues:
- `/api/browser` 404 on every page comes from the sidebar's browser poll (`lib/browser`, F) on a deployment without the browser feature. Not silenced.
- "OpenBot for Business" (the in-app dialog with the Calendly calendar, `components/edition/team-features-dialog.tsx`, its sidebar/menu entry from `lib/navigation.ts`, `BusinessLink` on Home (B) and `BusinessComputerLink` in C's sheets) is still in the app. The banner is gone; whether the dialog and its entries go too is a question for Ari, since removing it changes navigation and two other areas' screens.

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
| Bots list, team bots, agents | done | Roster is a grid of glass tiles (`BotTile`: translucent fill, the orb's colours washed in, pointer light, press). One tinted glass action (New Bot). Tile shimmer, inline error with retry, one quiet empty state. `/agents` and `/team-bots` are redirects |
| New Bot sheet, proposed Bot card, custom agent CTA | done | Fields on `.liquid-field`, choice cards and app rows on insets, one tinted action |
| Bot profile + tabs | done | Hero is CSS glass over the Bot's own colours (a canvas pane there cost 430–800ms long tasks on every change; round 3). Setup, Skills, Apps, Sharing, Reaching you, Activity on the area's glass (`components/bots/liquid.tsx`). Kit glass: activity tabs and publish audience (`SegmentedTabs`), every short dialog and alert (`GlassPane` over `GlassDialog`: 44% dim, blurred page, grows from its opener), Notifications and Visibility (`GlassChoice` over `GlassMenu`), on/off settings (`GlassSwitch` over `controls/Switch`), row actions on phones (`RowActions` over `GlassDropdownMenu`) |
| Goal page, triggers | done | Same parts; long forms (Add trigger, Connect a phone) stay on `ui/dialog` |
| Responsibilities, reachability | done | Redirects only |

Local wrappers over the kit, in `components/bots/` (candidates for `components/liquid` if A wants them): `glass-pane.tsx`, `glass-form-dialog.tsx`, `glass-switch.tsx`, `glass-choice.tsx`, `row-actions.tsx`.

Open issues:
- The kit's canvas animations (switch, menu, dialog) run at 2–3fps on this server's software renderer under load and at 60 with reduced motion; CSS glass holds 30. Needs a look on a real GPU.
- `SegmentedTabs` unselected labels are 3.9:1 in light without C's `TABS_LEGIBLE` class; in dark the travelling lens briefly covers its label in white. Both are the wrapper's (A).
- The kit's own focus outline on its switch and menu button is faint on the light panel.
- Routines, Memory, Approvals and Computer tabs draw other areas' components (`components/routines`, `memory`, `approvals`, `manage`); see "Requests between areas".
- `ui/checkbox` stays CSS in the New Bot form (the kit's takes no `id`; A's note).
- `tools/liquid/motion.ts`: area C scenarios appended (`c-*`), append-only.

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
| Settings layout + pages | not started | |
| Sign-in, sign-in request, desktop return | not started | |
| Onboarding | not started | |
| Route error / not-found / forbidden / offline (components/states) | not started | |

Open issues:
-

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

- [x] (E) `router.tsx` / `routes/__root.tsx` — `RouteError` and `NotFound` wired through `components/layout/system-states.ts` — `7edd7033`.
- [x] (E) `hooks/use-glass-theme.ts` — works with no `ThemeProvider` — `7edd7033`.
- [x] (E) `liquid.css` — every name listed exists and stays — `9a9d634a`.
- [x] (E) `routes/__root.tsx` — offline warning toast — `7edd7033`.
- [x] (E, C, D — urgent) `app/index.html` — cascade layer order declared first in `<head>` with `data-precedence` — `2480710b`. E can delete `components/states/layer-order.ts`; D can drop its local patch.
- [x] (E) `liquid.css` `--glass-frame-gradient` seam in dark — the backdrop is redrawn as four fields interpolated in oklab, each fading to nothing at its own edge — `10b4cd7d` (+ the fix after it).
- [x] (D) `components/layout/page-shell.tsx` — sticky bar shows the title once scrolled — `7edd7033`; and only then, so the title is in the document once (`getByText` finds one) — `2480710b`.
- [x] (D) `liquid.css` — token names kept; `.liquid-card`/`.liquid-inset`/`.liquid-bar` landed — `9a9d634a`.
- [x] (D, C) `components/liquid` — `useConfirm()` on the kit's `GlassDialog` — `3100d954`.
- [x] (D) `components/layout/page-parts.tsx` — `PageEmpty` without the border; `inline` variant — `7edd7033`.
- [x] (D) `ui/switch` — on is the accent (`--glass-accent`), not white, in both themes — `10b4cd7d`.
- [x] (C) `components/layout/page-parts.tsx` — `PageRows`/`PageCard`/`PageEmpty` on `.liquid-card` / `.liquid-inset` — `9a9d634a`.
- [x] (C) `liquid.css` — `.liquid-card`, `.liquid-inset`, `.liquid-focus`, `--warning`, `--surface-hover/pressed` — `9a9d634a`.
- [x] (C, F) `components/liquid` — `Notice` (= `InlineNotice`), `Pill` (= `StatusPill`), `PrimaryButton` (= `PrimaryAction`), `useConfirm()`, `LoadingRows` on `ShimmerBar` — `7edd7033`, `3100d954`, `10b4cd7d`. `Notice` has `tone`, `onRetry`, `retrying`, `action`; there is no `quiet` prop: pass `className="border-0 bg-transparent shadow-none"` for a bare one.
- [x] (C) `ui/select` trigger at 32px inside a row — `SelectTrigger size="sm"` — `3100d954`.
- [x] (C, FYI) Preview on Bun 1.4.3 — area A's preview runs on it. `tools/liquid/preview.sh` is left alone (shared tooling).
- [x] (QA lead 14:50, 15:00, 15:30) — see "What every area gets" above and `reviews/A-round-2.md` for each directive.

- [ ] (C) **URGENT, app-wide** `app/index.html` — the kit's hoisted `<GlassStyles />` style starts with `@layer components{…}` and React 19 prepends it to `<head>`, so `components` becomes the lowest cascade layer and every `.liquid-*` / `.glass-pane` rule loses to Tailwind's preflight whenever kit glass is on the page (`.liquid-field` gets `border:0; border-radius:0`, cards and panes lose their hairline). Fix verified in a probe: `<style data-precedence="layer-order">@layer properties, theme, base, components, utilities;</style>` first in `<head>` (the `data-precedence` makes React insert after it). Details in `/root/liquid-ui-work/requests-to-A.md` — 2026-12-16
- [ ] (C) `components/liquid/segmented-tabs.tsx` — unselected labels measure 3.9:1 (light, 13px on the inset track); C passes a class for 74% `--foreground`. In dark the lens (`highlightClassName`) is white enough to hide the label under it while it travels — 2026-12-16

## Requests between areas (non-A)

Format: `- [ ] (<from> → <to>) <file> — <what and why>`.

- [ ] (C → B) `components/needs-you/board.tsx` (drawn on `/bots` and at the top of every Bot's page) — the "Needs you" card is still a bordered white box with a grey header strip and an edge-to-edge rule; on a 390px phone the approval's target breaks mid-word ("ap@globex.exam / ple") beside Deny / Allow / "…". Wants the glass card, the row primitive and `RowActions`.
- [ ] (C → B) `components/approvals/**` on `/bots/:id/approvals` — "No rules for this Bot" poster above a separate "Add a rule" card: two boxes for one thing (PLAN §4.1 row).
- [ ] (C → D) `components/manage/**` computers on `/bots/:id/computer` — the load error is said twice (a pink alert, then an empty-state poster "Couldn't load the list"); one `Notice` with Retry.
- [ ] (C → F) `components/memory/**` on `/bots/:id/memory` — "Add source" twice (section header and empty state).
- [ ] (C → F) `components/routines/**` on `/bots/:id/routines` — the "Routines aren't running" line is bare coloured text; a `Notice tone="warning"`.

## Mobile QA findings (from F)

Format: `- [ ] (→ <owner>) <route> — <issue> — <screenshot path>`.

-
