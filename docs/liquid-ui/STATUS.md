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
| E | Settings, auth, onboarding, system states | `/root/liquid-wt/E` · `liquid-ui-E` | 4415 / 4425 / 4435 | not started | — | — | — |
| F | Workspace capabilities + mobile QA | `/root/liquid-wt/F` · `liquid-ui-F` | 4416 / 4426 / 4436 | done (wrapped up, known issues in the F section) | wrap-up shoot, 36 shots | BEFORE baseline only | green · green (F's files) · not run |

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
| Settings layout + pages | not started | |
| Sign-in, sign-in request, desktop return | not started | |
| Onboarding | not started | |
| Route error / not-found / forbidden / offline (components/states) | not started | |

Open issues:
-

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
- [ ] (F) `components/liquid` — one shared `InlineNotice` (tone error/warning/info/success, `onRetry`, `action`, `quiet`), `StatusPill`/`StatusDot` and `PrimaryAction` (tinted `GlassButton` on `--primary`, keyed on the theme). C, D, E and F each drew their own with the same props (`components/bots/liquid.tsx`, `components/manage/liquid-parts.tsx`, `components/states/inline-notice.tsx`, `components/connections/liquid-parts.tsx`); F re-exports from yours once it exists — 2026-12-16
- [ ] (F, confirms E's report, **every F screen is affected**) `app/index.html` — pin the cascade layer order before anything else in `<head>`: `<style>@layer properties, theme, base, components, utilities;</style>`. Every F page mounts a kit control (the header's tinted glass button), the kit then hoists a sheet starting with `@layer components`, and `.liquid-card` hairlines and `.liquid-field` fills and borders disappear (Add server shows three inputs with no box). F verified the one-line pin in the browser: with it the cards and fields draw as designed. F's screenshot tools inject the pin until it lands; F adds no local borders — 2026-12-16

## Requests between areas (non-A)

Format: `- [ ] (<from> → <to>) <file> — <what and why>`.

-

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
