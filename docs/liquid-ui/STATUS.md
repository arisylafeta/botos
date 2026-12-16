# Liquid UI — status

Each area updates **only its own section** (plus "Requests to …" rows it files). Keep it short. Statuses: `not started` · `in progress` · `review round N` · `blocked` · `done`.
Reviews live in `docs/liquid-ui/reviews/<L>-round-N.md`; final screenshots in `docs/screenshots/after/<L>/`.

## Overview

| Area | Owner scope | Worktree / branch | Ports (app/server/intel) | Status | Last screenshot round | Last motion check | Typecheck · lint · build |
|---|---|---|---|---|---|---|---|
| A | Foundation & shell | `/root/liquid-wt/A` · `liquid-ui-A` | 4411 / 4421 / 4431 | done | 5 | 5 (light, dark, reduced) | green · green · green |
| B | Chat & conversation | `/root/liquid-wt/B` · `liquid-ui-B` | 4412 / 4422 / 4432 | done | round 4 | round 4 (before/after/reduced, numbers in `reviews/B-round-4.md`) | typecheck green · biome green (area files) · build green · 80 targeted tests pass |
| C | Bots | `/root/liquid-wt/C` · `liquid-ui-C` | 4413 / 4423 / 4433 | done | 4 | round 4 | green · green · green |
| D | Admin | `/root/liquid-wt/D` · `liquid-ui-D` | 4414 / 4424 / 4434 | done (review round 4) | 4 | round 3–4 (33 runs; light, dark, 390px, reduced motion) | green · green · green |
| E | Settings, auth, onboarding, system states | `/root/liquid-wt/E` · `liquid-ui-E` | 4415 / 4425 / 4435 | done | 4 | round 4 | green · green · green |
| F | Workspace capabilities + mobile QA | `/root/liquid-wt/F` · `liquid-ui-F` | 4416 / 4426 / 4436 | done (wrapped up, known issues in the F section) | wrap-up shoot, 36 shots | BEFORE baseline only | green · green (F's files) · not run |

## A — Foundation & shell

| Item | Status | Notes |
|---|---|---|
| liquid.css tokens + classes (§1.1, §1.3, §1.7) | done | Everything is in Tailwind's `components` layer, so a utility on the same element wins. The layer order is declared first in `app/index.html`, so the kit's hoisted style can no longer push `components` under `base` |
| lib/motion.ts + MotionConfig | done | `snappy`, `smooth`, `gentle`, `DURATION`, `EASE_*`; `<MotionConfig reducedMotion="user">` in `__root.tsx` |
| App frame, sidebar, mobile top bar + tab bar | done (round 5) | Backdrop of four colour fields from `--ring`; the sidebar is a glass rail (`.liquid-rail`) with the navigation in its own glass tray, beside the L2 panel (`.liquid-pane`); `MobileTabBar` is a glass capsule |
| ui/* primitive swap (§1.2) | done (round 5) | See below for what changed under you |
| Toaster, useConfirm() | done | `ui/toast` is a liquid float on Base UI; `useConfirm()` is the same glass as `ui/dialog` |
| QA directives, dark-mode gate, glass rule | done (round 5) | `reviews/A-round-2.md` … `A-round-5.md` tick each one, with contrast and motion numbers |

**What every area gets by merging `liquid-ui-A`:**
- **Glass rule (QA 14): everything pressed, typed into or switched is CSS glass.** `SegmentedTabs`, `PrimaryButton` (= `PrimaryAction`), `GlassIconButton`, `GlassSwitch`, `GlassCheckbox` and `useConfirm()` keep their names and props but no longer mount a kit canvas. Nothing to change at call sites; delete local workarounds (`TABS_LEGIBLE`, `ViewTabs`, flat disabled capsules, local glass switches). The kit stays for decoration and hero surfaces (`GlassCard`, `GlassSlider`, sweeps).
- **Floats no longer wake the kit.** In every shell `<html>` is `overflow: hidden` (CSS, keyed on `[data-slot="sidebar-wrapper"]` / `[data-app-frame]`), so Base UI skips its scroll lock and never writes `style` on `<html>`, which is what made the kit re-read all its glass on every dialog, menu and select. A page outside the shells that draws kit glass can add `data-app-frame` to its fixed-height root for the same effect.
- **Glass cards:** `.liquid-card` is lit from above with an edge light. One that is an `<a>` or `<button>` (or carries `.liquid-card-interactive`) brightens under the pointer, a light follows the pointer across it (`.liquid-sheen` for any other surface), gives on press and shows the focus ring.
- **Buttons:** `Button` default is tinted glass, `secondary` clear glass; a disabled default is a flat quiet capsule. `PrimaryButton` is the same glass a step larger (`sm` 32, `md` 40, `lg` 48) with `asChild`, `icon`, `iconPosition`.
- **Tabs:** `ui/tabs` and `SegmentedTabs` share one travelling lens (`sm` 32 / `md` 40 / `lg` 48 for `SegmentedTabs`; `ui/tabs` is 36). Labels measure 4.9:1 and above.
- **Dialogs:** one design. `ui/dialog`, `ui/sheet` and `useConfirm()` sit on `.liquid-scrim` (blur 10px, appears at once; its dim fades) and the pane grows out of whatever was pressed (no props). Footer: Cancel first, the answer last; `useConfirm({ tone: "destructive" })` draws the answer in red. `.liquid-scrim` now paints its dim in a `::before`: put it on a positioned (fixed/absolute) element.
- **Rows:** `ListRow` (`media`, `title`, `status`, `meta`, `control`, `actions`, `render`, `variant="card"`): one-line title with ellipsis, status as a `Pill` beside it, meta on one line (two on a phone), `control` (a `SwitchField`) inline on a desktop and on its own line on a phone, actions that never shrink. `RowActions` + `RowAction`: quiet buttons on a desktop, one "…" menu below 768px. `ItemTitle` keeps `min-w-0 max-w-full`; put the words in a `truncate` span for the ellipsis.
- **Switch / checkbox:** the kit's proportions, a knob that swells while held, the accent (`--glass-accent`) while on, an inner ring while off (3:1 against the card).
- **Names:** `InlineNotice` = `Notice`, `StatusPill` = `Pill`, `PrimaryAction` = `PrimaryButton`. `LoadingRows` is on `ShimmerBar` (now moved with `transform`). `SelectTrigger size="sm"` is the 32px field for a row. `Bubble variant="mine"`. `Skeleton` is hidden from assistive technology unless you give it a role or a label.
- **Sizes:** `Button` `sm` 32px, `icon` 36, `icon-sm` 32, `icon-lg` 40, capsules; `lg` is a 40px `rounded-xl` block. `Item` rows `px-3`, min 48px (56px below `md`). `Input` 36px (40px below `md`). `Switch` 24×52 (`sm` 20×42).
- **Radius utilities:** `rounded-sm/md/lg/xl/2xl` are 8/10/12/14/16px. `rounded-row/card/pane/panel/float`.
- **Tokens added:** `--glass-accent`, `--glass-shade`, `--glass-card-surface(-hover)`, `--glass-rail-fill`, `--glass-shadow-flat`, `--glass-blur-scrim`, `--ease-spring-soft`, `--wash-a…d`. Dark `--muted-foreground` is `oklch(0.76 …)`; dark `--focus-ring` is 70% of `--ring`.
- **`Sheet` floats by default** (8px inset, 22px radius). `PageShell width="wide"` is 72rem; `prose` 44rem. `PageEmpty inline` is the one-line variant.
- **Dev lab:** `/liquid-lab.html` on any preview shows every primitive on one page (`?kit=none` leaves out the one kit control left, the slider).
- **Preview:** run it on Bun 1.4.3 (the repo's pin), not the system 1.3.14.

Open issues:
- `/api/browser` 404 on every page comes from the sidebar's browser poll (`lib/browser`, F) on a deployment without the browser feature. Not silenced.
- **Not done, for the integrator (QA must-close 15):** "OpenBot for Business" is still in the app: the dialog with the Calendly calendar (`components/edition/team-features-dialog.tsx`, mounted in `routes/_authed.tsx`), its sidebar/menu entry (`lib/navigation.ts`, `navigationRender`/`NavigationTarget` used by the sidebar and the three skins), `BusinessLink` on Home (B's `_app/index.tsx`), `BusinessComputerLink` in C's `bot-profile/setup.tsx` and `agents/new-bot-sheet.tsx`, `lib/openbot-for-business.ts`, `components/onboarding/booking-calendar.tsx` (E). Removing it touches four areas' files and the navigation registry, so it needs the merged branch. The banner itself is removed.
- `BotsNavBadge` (C's, in the sidebar's Bots row) is `bg-primary`: black on the light rail. Its place and centring are fixed in the row; its colour is C's.
- Skins: tokens hold in all three (lab checked in `openfuse`); the skins' own frames (`skins/*/frame.tsx`) keep their upstream layouts and were only checked for breakage, not redesigned.

## B — Chat & conversation

| Screen / component | Status | Notes |
|---|---|---|
| Home / new conversation | done | Wash of colour behind a frosted composer, Bots as CSS glass tiles (`.chat-tile`; the kit's glass redraws on every key press, measured in `reviews/B-round-4.md`), tinted kit glass send. `/channel/new`: To capsule, float picker, the picked Bot introduced in the middle |
| Channel + group thread, composer | done | One borderless `ConversationHeader`, lens composer (`components/channels/chat-liquid.css`), lit own-message bubble, shimmer loading, error `Notice` with Try again |
| Messages, tool-call / computer cards, run states | done | Streamdown tables/code on cards, tool lines with shimmer text, Computer drawer on `SegmentedTabs`, control strip one row |
| Approvals (inline + settings components) | done | Decision card is a lens while it waits with a tinted glass answer. `/approvals` itself is a redirect to E's `/settings/approvals`, which draws this area's `components/approvals` |

Notes for other areas:
- `components/channels/chat-liquid.css` is this area's own stylesheet (the composer lens, Home's wash, the own-message bubble, the packaged chat's composer). It reads A's tokens only.
- `InlineNotice` (`components/channels`) is now a thin name over A's `Notice`.
- `tools/liquid/scenarios-chat.ts` holds the chat motion scenarios (`motion.ts --scenarios-file`).
- **For every area that puts kit glass near a text field:** the kit's engine wakes all of its glass on every `keydown`/`keyup` on the window. Small glass is fine; clear glass the size of a card beside an input took typing to under 8fps on the software renderer.
- `components/channels/glass.tsx` `GlassAction`: the kit's `GlassLayer` on a real `<button>` that keeps `data-slot` (the kit's `GlassButton` overwrites it).

Open issues:
- `/bot` with no messages is an empty canvas above the composer: the packaged chat owns that list.
- `tools/liquid/shoot.ts` fills `/group/$channelId` with a one-to-one channel's id, so its group shots are the "couldn't load" state. Area B shoots the real group with its own probe.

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
| Admin layout + nav | done | Sidebar is the foundation's glass rail; Overview is grouped pressable glass cards |
| People, permissions, approvals policy, boundaries | done | Phone rows are one line with one "…" menu; switches on their title's line; rule and guidance removal ask through `useConfirm()`; "Boundaries need Bot computers" state when the feature is off. The approvals policy card itself is B's `approvals/team-settings` |
| Credentials, computers, providers, identity providers, enterprise | done | Vault revoke asks first (new confirm); Computers has a designed "Bot computers are off" state and one menu per row on a phone. `/admin/enterprise` redirects to Overview |
| Plugins, skills, components, learning, proactive, playground, audit, what-if | done | Glass tabs (`ViewTabs` over `SegmentedTabs`) on Learning, Activity views (from 1280px; a select below), Playground, Identity providers; Activity table is one card with pill decisions on a phone; skill pages save from a floating bar |

Area D kit: `components/manage/liquid-parts.tsx` (`surface.*` names for the foundation's classes, `InlineNotice`, `StatusPill`, `StatTile`, `PrimaryAction` with a flat disabled state, `FormActionBar`, `CodeChip`, `Monogram`). After integration `InlineNotice`/`StatusPill` can become re-exports of `@/components/liquid`'s `Notice`/`Pill` (same props).

Shared tooling touched (append-only): `tools/liquid/motion.ts` gained `admin-route-transition`, `admin-row-menu`, `admin-chip-popover`, `admin-dialog`, `admin-tabs`, `admin-select`, `admin-overview-hover`, `admin-form-typing` (between `scroll` and A's block).

Open issues:
- Performance, software GL only: glass tabs at 1440px in light never reached the 45 fps median target (15–30 across four runs); a dialog's first open and a first visit to a route each cost one long task over 100ms in the dev server; p5 is under 30 on tabs and dialogs. CLS is 0 everywhere, and Activity's scroll is 59.9 fps once the box is quiet. Nothing was measured on a GPU. See `reviews/D-round-3.md` and `D-round-4.md`.
- Still `ui/dialog` and not the kit's alert: Reset/Update computer, Delete skill (tests read `role="dialog"` and the title's slot).
- Turning an app off deletes every grant and does not ask first (a test expects the write at once). A product decision.
- The preview has Bot computers off, so Boundaries, the rule page and the Computers fleet were shot in their "feature off" state and, for the loaded state, with canned reads in the browser.
- No BEFORE motion baseline for Admin (the baseline run was lost with the OOM kill).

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
| Connections (list, detail, browse, tools) | done | shared confirm on Disconnect |
| Routines (list, new, schedule, goal, check-in) | done | goal and check-in page bodies are C's and B's components |
| Skills, memory, capabilities, browser | done | `/skills/new` and `/skills/:slug` bodies are D's `components/manage`; `/skills/new` is personal-edition only and goes to `/skills` on a team preview |
| Mobile 390px sweep (all areas) | done (2 sweeps) | sweep 2 is in the wrap-up report for the integrator; it is not copied into the list below |

Notes:
- The preview needs Bun 1.4.3 on PATH (`/root/scratch/liquid-F/bun143`); on the machine's 1.3.14 the server's database driver fails and every page is blank.
- F's shared parts are in `components/connections/liquid-parts.tsx` (`InlineNotice`, `FieldError`, `StatusPill`, `StatusDot`, `PrimaryAction`, `DelayedShimmer`), with the same props as D's `components/manage/liquid-parts.tsx` so the integrator can fold them into one.

Open issues (wrap-up, 2026-12-16):
- Dark-mode gate not completed: contrast ratios were not measured and focus rings were not tabbed through on F's screens.
- No after-motion measurement; only the BEFORE baseline in `reviews/F-round-1.md`.
- `/memory` at 390px: each fact is still a ~120px block with "Bots use this" on its own row.
- `/memory`, `/routines` (Check-ins): nothing is drawn under the heading while the read is pending (no shimmer), seen in the wrap-up shoot. Sweep 2 saw the same on `/connections/:key` and `/routines/goals/:id`; not re-checked.
- `/routines` at 390px: schedule meta wraps to two lines with a "·" at the line end.
- `/skills`, `/capabilities`, `/memory` filter tabs are smaller (12px in 36px) than Routines' (14px in 40px); their primary action sits beside a section heading, not in the page header.
- `/connections/new`: the empty Key field reads as disabled; Cancel is bare text.
- `/browser`: old phone header and no tab bar (A's shell hides it there); on a preview without `/api/browser` the desktop page stays in shimmer for many seconds before the notice.
- `/connections/:key/bots/:id` and `/connections/:key/tools/:tool` land on the connection page with no sign the deep link was dropped (sweep 2, not re-checked).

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
- [x] (QA lead 15:45 A notes, dark-mode gate, glass rule 14, SegmentedTabs 13, one dialog design 3) — `reviews/A-round-3.md`, `A-round-4.md`, `A-round-5.md`.
- [x] (E) `GlassSwitch` in `components/liquid` — there, as CSS glass under that name (`checked`, `onCheckedChange`, `label`, `aria-label`, `aria-labelledby`, `disabled`, `size`) — `a4deff2a`.
- [x] (E) `skins/skin-picker.tsx` — 32px trigger — `96bb0749`.
- [x] (E, B) `useConfirm()` / `ui/dialog` — blurred scrim behind both; one design — `a4deff2a`.
- [x] (B) `ui/bubble` `mine` variant — done. `ui/combobox` popup — already `.liquid-float .liquid-pop rounded-xl`. `GlassIconButton` — `material="tinted"` + a `bg-*` class still works (now CSS). `shoot.ts` `/group/$channelId` — already filled from a group (line 297).
- [x] (C, D) `SegmentedTabs` contrast and dark lens — CSS lens, label always above it, 4.9:1 and above — `a4deff2a`. Delete `TABS_LEGIBLE` / `ViewTabs`.
- [x] (D) `ItemTitle` — `min-w-0 max-w-full` (ellipsis needs a `truncate` span, or `ListRow`). Disabled primary — flat capsule in `Button`/`PrimaryButton`.
- [ ] (D) `PageEmpty` under stat tiles is heavy — use `PageEmpty inline` there; no change to the primitive.
- [ ] (C) lift `GlassPane`/`GlassChoice` — not taken: the glass rule moved dialogs and choices to CSS glass (`ui/dialog`, `ui/select`, `SegmentedTabs`).
- [ ] (C) `RowActions` on the kit's `GlassDropdownMenu` — not taken, same rule; the folded menu is `ui/dropdown-menu` (`.liquid-float`, grows from its button with `.liquid-pop`).
- [ ] (E) `components/edition/team-features-dialog.tsx` — see "Not done, for the integrator" above.

- [ ] (B) `ui/bubble.tsx` — a `mine` variant (a person's own message): this area fills it from the call site through `.chat-bubble-mine` in `components/channels/chat-liquid.css`, outside the cascade layers, because the variant's fill is set from the parent with a selector no class on the content can beat. Spec: gradient `color-mix(in oklab, var(--ring) 17%→11%, var(--card))` (dark 32%→22%), border `--ring` 24% (dark white 9%), top highlight, `rounded-card` with `rounded-br-xs` — 2026-12-16
- [ ] (B) `ui/combobox.tsx` — draw the popup as `.liquid-float rounded-card` with `.liquid-pop`; this area dresses its two (`/channel/new` To picker, the model picker) through `components/channels/float-styles.ts` meanwhile — 2026-12-16
- [ ] (B) `ui/dialog.tsx` — the scrim dims but does not blur; the page behind a form dialog (group People) stays legible (QA directive 3) — 2026-12-16
- [ ] (B) `components/liquid/icon-button.tsx` — please keep `material="tinted"` + a `bg-*` class working (the composer's send button and the Computer button's needs-you state use it) — 2026-12-16
- [ ] (B) `tools/liquid/shoot.ts` — fill `/group/$channelId` from a channel with more than one Bot (`agentIds.length > 1`); today it uses the first channel, a one-to-one, and shoots the error state — 2026-12-16

- [ ] (C) **URGENT, app-wide** `app/index.html` — the kit's hoisted `<GlassStyles />` style starts with `@layer components{…}` and React 19 prepends it to `<head>`, so `components` becomes the lowest cascade layer and every `.liquid-*` / `.glass-pane` rule loses to Tailwind's preflight whenever kit glass is on the page (`.liquid-field` gets `border:0; border-radius:0`, cards and panes lose their hairline). Fix verified in a probe: `<style data-precedence="layer-order">@layer properties, theme, base, components, utilities;</style>` first in `<head>` (the `data-precedence` makes React insert after it). Details in `/root/liquid-ui-work/requests-to-A.md` — 2026-12-16
- [ ] (C) `components/liquid/segmented-tabs.tsx` — unselected labels measure 3.9:1 (light, 13px on the inset track); C passes a class for 74% `--foreground`. In dark the lens (`highlightClassName`) is white enough to hide the label under it while it travels — 2026-12-16

- [x] (D, every area) `app/index.html` — cascade layer order declared first in `<head>` — fixed by A in `2480710b`; verified on Admin (fields keep fill, hairline and radius beside kit glass).
- [x] (D) `components/layout/page-shell.tsx` — the title is in the document once — `2480710b`; the two tests pass on D.
- [x] (D) `ui/switch` — dark on-state — `10b4cd7d`; verified on Permissions.
- [ ] (D) `components/ui/item.tsx` — `ItemTitle` is `line-clamp-1 flex w-fit`: `display: flex` cancels the clamp, so a long title wraps instead of ending in an ellipsis. D wraps titles in `<span className="truncate">` at its call sites; `min-w-0 max-w-full` plus a truncating child in the primitive would fix every list at once — 2026-12-16
- [ ] (D) `components/liquid/primary-button.tsx`, `icon-button.tsx` — a disabled tinted glass button is only faded by the kit (`disabled:opacity-40`), keeps its rim and reads as a broken grey control. D's `PrimaryAction` (`components/manage/liquid-parts.tsx`) draws a flat `bg-inset text-muted-foreground` capsule of the same size while disabled; the same in the shared wrappers would cover every area — 2026-12-16
- [ ] (D) `components/layout/page-parts.tsx` — `PageEmpty` directly under a row of stat tiles (Routines admin, "No check-ins yet") is the heaviest block on the page; a lighter fill or the `inline` variant's weight at full size would sit better — 2026-12-16
- [ ] (D, **dark-mode defect, every area**) `components/liquid/segmented-tabs.tsx` — in the dark theme with motion on, the travelling lens is a solid white pill and the selected label vanishes into it until the lens settles (not visible in reduced-motion screenshots). The kit takes the lens colour from the highlight's computed background and drops its alpha (`glass-lens.tsx`: `color = [c[0], c[1], c[2]]`); `highlightClassName="bg-(--glass-card-fill)"` is the foreground at 5.5% in dark, so near-white. Give the highlight an opaque colour in dark, e.g. `dark:bg-[color-mix(in_oklch,var(--background),var(--foreground)_9%)]`. D works around it with `ViewTabs` in `components/manage/liquid-parts.tsx` (frames before/after in `reviews/D-round-4.md`) — 2026-12-16
- [ ] (D, FYI) `components/liquid/segmented-tabs.tsx` — the kit's lens measured 15–30 fps median with 24–32 long tasks (up to 197ms) on Automatic learning's four tabs at 1440px in software GL on the loaded box, and 59.9 fps with reduced motion. Worth one check on a real GPU; numbers in `reviews/D-round-3.md` — 2026-12-16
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
- [ ] (F) `components/liquid` — one shared `InlineNotice` (tone error/warning/info/success, `onRetry`, `action`, `quiet`), `StatusPill`/`StatusDot` and `PrimaryAction` (tinted `GlassButton` on `--primary`, keyed on the theme). C, D, E and F each drew their own with the same props (`components/bots/liquid.tsx`, `components/manage/liquid-parts.tsx`, `components/states/inline-notice.tsx`, `components/connections/liquid-parts.tsx`); F re-exports from yours once it exists — 2026-12-16
- [ ] (F, confirms E's report, **every F screen is affected**) `app/index.html` — pin the cascade layer order before anything else in `<head>`: `<style>@layer properties, theme, base, components, utilities;</style>`. Every F page mounts a kit control (the header's tinted glass button), the kit then hoists a sheet starting with `@layer components`, and `.liquid-card` hairlines and `.liquid-field` fills and borders disappear (Add server shows three inputs with no box). F verified the one-line pin in the browser: with it the cards and fields draw as designed. F's screenshot tools inject the pin until it lands; F adds no local borders — 2026-12-16

## Requests between areas (non-A)

Format: `- [ ] (<from> → <to>) <file> — <what and why>`.

- [ ] (B → F) `components/routines/new-routine-button.tsx` `RoutineComposerButton` — 32px (`size="icon-sm"`), `text-muted-foreground hover:text-foreground`, icon `size-4.5` `stroke={1.75}`, to match the composer row it sits in. Area B dresses it from the composer with a wrapper until then.
- [ ] (C → B) `components/needs-you/board.tsx` (drawn on `/bots` and at the top of every Bot's page) — the "Needs you" card is still a bordered white box with a grey header strip and an edge-to-edge rule; on a 390px phone the approval's target breaks mid-word ("ap@globex.exam / ple") beside Deny / Allow / "…". Wants the glass card, the row primitive and `RowActions`.
- [ ] (C → B) `components/approvals/**` on `/bots/:id/approvals` — "No rules for this Bot" poster above a separate "Add a rule" card: two boxes for one thing (PLAN §4.1 row).
- [ ] (C → D) `components/manage/**` computers on `/bots/:id/computer` — the load error is said twice (a pink alert, then an empty-state poster "Couldn't load the list"); one `Notice` with Retry.
- [ ] (C → F) `components/memory/**` on `/bots/:id/memory` — "Add source" twice (section header and empty state).
- [ ] (C → F) `components/routines/**` on `/bots/:id/routines` — the "Routines aren't running" line is bare coloured text; a `Notice tone="warning"`.
- [ ] (D → E) `components/states/inline-notice.tsx` — D's `InlineNotice` in `components/manage/liquid-parts.tsx` has the same props and drawing as yours (your branch is not in D's tree). After integration, D's becomes a re-export of yours; please keep `action`, `onRetry`, `retryLabel`, `retrying`, `title`, `tone`, and allow a notice with a `title` and no children.
- [ ] (D → E) `components/states/forbidden.tsx` — `admin/route.tsx` still redirects a member to `/` silently; after integration D renders `Forbidden` there (needs your component in the tree).
- [ ] (D → B) `components/approvals/team-settings.tsx` — drawn by `/admin/approvals`: the six identical "Members choose" selects in one card need the row/`SegmentedTabs` treatment from PLAN §4.2; D styles only the page around it.
- [ ] (D → B) `components/approvals/team-settings.tsx` — at 390px "Commands on members' computers, at most" is squeezed to three lines by its select and its description is cut; let the select drop under the label there. Same for "Sending to other people".
- [ ] (E → B) `components/approvals/settings.tsx` (drawn on `/settings/approvals`) — the "Team settings … are in Admin → Approvals" sentence floats with no container (make it an info `Notice`); the five-line intro under "Before a Bot acts" reads as legal text (two sentences, rest behind "Read more"); "No rules yet" empty state is followed by a second "Add a rule" row (one action: put it in the empty state); errors as `Notice` with Retry.

## Mobile QA findings (from F)

Format: `- [ ] (→ <owner>) <route> — <issue> — <screenshot path>`.

Sweep 1: every route at 390×844, light and dark, on F's preview (`liquid-ui-F` = A's first foundation commit `9a9d634a` plus F's work, so B–E screens are their BEFORE code on A's primitives). Shots and 8-up contact sheets (`cs-part-NN.png`) are in `/root/liquid-ui-work/screens/mobile-sweep-F/round1/`. An owner who already fixed an item on their branch ticks it; F re-checks each area's own preview in sweep 2.

- [ ] (→ A) every `_app` route — the self-host pill truncates to "Self-host OpenBot for your organi…" at 390px; give it a shorter phone sentence or let it wrap to two lines — `/root/liquid-ui-work/screens/mobile-sweep-F/round1/bots--mobile--light.png`
- [ ] (→ A) every route — the sidebar toggle sits alone on its own 48px row above the title (no title, no new chat, no tab bar yet); on Admin and Settings there is no banner so the row is the first thing on screen — `/root/liquid-ui-work/screens/mobile-sweep-F/round1/settings--mobile--light.png`
- [ ] (→ A) `components/liquid` / `ui/button` — two looks for "the page's primary action" side by side across areas: tinted kit glass with a dark halo (`/skills`, `/routines`, `/connections`, `/bots/:id/routines`) and the flat `ui/button` capsule (`/admin/skills`, `/admin/identity-providers`, `/bots` "New Bot" is a ghost). Please rule which one a page header uses, and tone the tinted glass's outer shadow down in light — `/root/liquid-ui-work/screens/mobile-sweep-F/round1/cs-part-03.png`, `/root/liquid-ui-work/screens/mobile-sweep-F/round1/cs-part-12.png`
- [ ] (→ B) `/channel/:id`, `/bot` — a straight full-width `border-b` under the conversation header (curved-split rule), and the thread shows a centred spinner while loading, not a shimmer — `/root/liquid-ui-work/screens/mobile-sweep-F/round1/bot--mobile--light.png`
- [ ] (→ B) `/channel/new`, `/group/new` — the Bot picker opens flush against the right window edge (starts at x≈60, 0px right margin) and its `To:` bar has a full-width rule — `/root/liquid-ui-work/screens/mobile-sweep-F/round1/channel__new--mobile--light.png`
- [ ] (→ B) `/bots`, `/team-bots` "Needs you" card (`components/needs-you`) — the tool name breaks mid-word ("ap@globex.exam / ple") because Deny / Allow / … take the row; move the buttons to a footer row under the text at <640px — `/root/liquid-ui-work/screens/mobile-sweep-F/round1/bots--mobile--light.png`
- [ ] (→ C) `/bots/:id/computer` — "Its computer" is a seven-line paragraph with bold verbs and no surface; make it rows (Stop / Reset / Update) or an inset note — `/root/liquid-ui-work/screens/mobile-sweep-F/round1/bots__general-assistant__computer--mobile--light.png`
- [ ] (→ C) `/bots/:id/apps` — the row description runs four lines beside a squeezed "16 tools"; clamp to two lines and move the count under the title on phones — `/root/liquid-ui-work/screens/mobile-sweep-F/round1/bots__general-assistant__apps--mobile--light.png`
- [ ] (→ C) `/bots/:id/sharing`, `/bots/:id/reach` — a poster-sized empty state carries the page's only fact ("Not published to the team"); one quiet row would do — `/root/liquid-ui-work/screens/mobile-sweep-F/round1/bots__general-assistant__sharing--mobile--light.png`
- [ ] (→ C) `/bots/:id/routines` — "New routine" twice (page header and the empty state). F's `RoutinesList` now drops its own button when the page already has one; C keeps the header one — `/root/liquid-ui-work/screens/mobile-sweep-F/round1/bots__general-assistant__routines--mobile--light.png`
- [ ] (→ D) `/admin/audit` — the View chips run off the right edge with no scroll hint, the table is three squeezed columns clipped at the edge (PLAN §1.2: stacked rows on mobile), and Refresh / Export sit orphaned on their own right-aligned row — `/root/liquid-ui-work/screens/mobile-sweep-F/round1/admin__audit--mobile--light.png`
- [ ] (→ D) `/admin/playground` — the title sits in the bar row at a larger size than every other page's title, with a full-width rule under the header — `/root/liquid-ui-work/screens/mobile-sweep-F/round1/admin__playground--mobile--light.png`
- [ ] (→ D) `/admin/learning` — a native checkbox and native `<select>`s (browser chrome) in the middle of liquid fields — `/root/liquid-ui-work/screens/mobile-sweep-F/round1/admin__learning--mobile--light.png`
- [ ] (→ D) `/admin/people` — each row wraps "Stop computers / Remove / switch" under the name; the switch has no visible label and the three controls have three different weights — `/root/liquid-ui-work/screens/mobile-sweep-F/round1/admin__people--mobile--light.png`
- [ ] (→ D) `/admin/plugins/composio` — the notice's sentence is squeezed into a ~160px column beside "Try again" (12 lines); stack the button under the text below 640px — `/root/liquid-ui-work/screens/mobile-sweep-F/round1/admin__plugins__composio--mobile--light.png`
- [ ] (→ D) `/admin/approvals` (and → E `/settings/approvals`) — rows with a select ("Commands on members' computers, at most") squeeze the label to four lines; put the select in the row's footer on phones — `/root/liquid-ui-work/screens/mobile-sweep-F/round1/admin__approvals--mobile--light.png`
- [ ] (→ D) `/admin/plugins/:key`, tool rows — "changes things" in an orange literal at 11px beside "No Bots"; use a `StatusPill` on `--warning` — `/root/liquid-ui-work/screens/mobile-sweep-F/round1/admin__plugins__acme-crm--mobile--light.png`
- [ ] (→ D) `/admin/boundaries`, `/admin/approvals/guidance`, `/admin/skills/new` — nothing under the description at capture time (no shimmer while the read is pending) — `/root/liquid-ui-work/screens/mobile-sweep-F/round1/admin__boundaries--mobile--light.png`
- [ ] (→ D) `/admin/credentials/new` — the empty Secret field reads as disabled (flat grey, no placeholder) — `/root/liquid-ui-work/screens/mobile-sweep-F/round1/admin__credentials__new--mobile--light.png`
- [ ] (→ E) `/settings/vault`, `/settings/passwords`, `/settings/credentials` — nothing under the description at capture time (no shimmer, no empty state) — `/root/liquid-ui-work/screens/mobile-sweep-F/round1/settings__vault--mobile--light.png`
- [ ] (→ E) `/settings` Skin and Message list emphasis rows — the select squeezes the description into a truncated two-liner ("looks for you, on every…"); footer placement on phones — `/root/liquid-ui-work/screens/mobile-sweep-F/round1/settings--mobile--light.png`
- [ ] (→ E) `/settings/browsers`, `/settings/computer` — "What the Recorder collects" is a 14-line paragraph before the rows; split or clamp behind "Read more" — `/root/liquid-ui-work/screens/mobile-sweep-F/round1/settings__browsers--mobile--light.png`
- [ ] (→ E) `/settings/notifications` — two poster-sized empty states stacked fill two screens; the second ("No devices yet") can be the one-line form — `/root/liquid-ui-work/screens/mobile-sweep-F/round1/settings__notifications--mobile--light.png`
