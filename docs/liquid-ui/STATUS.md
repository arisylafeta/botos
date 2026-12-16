# Liquid UI — status

Each area updates **only its own section** (plus "Requests to …" rows it files). Keep it short. Statuses: `not started` · `in progress` · `review round N` · `blocked` · `done`.
Reviews live in `docs/liquid-ui/reviews/<L>-round-N.md`; final screenshots in `docs/screenshots/after/<L>/`.

## Overview

| Area | Owner scope | Worktree / branch | Ports (app/server/intel) | Status | Last screenshot round | Last motion check | Typecheck · lint · build |
|---|---|---|---|---|---|---|---|
| A | Foundation & shell | `/root/liquid-wt/A` · `liquid-ui-A` | 4411 / 4421 / 4431 | not started | — | — | — |
| B | Chat & conversation | `/root/liquid-wt/B` · `liquid-ui-B` | 4412 / 4422 / 4432 | not started | — | — | — |
| C | Bots | `/root/liquid-wt/C` · `liquid-ui-C` | 4413 / 4423 / 4433 | not started | — | — | — |
| D | Admin | `/root/liquid-wt/D` · `liquid-ui-D` | 4414 / 4424 / 4434 | not started | — | — | — |
| E | Settings, auth, onboarding, system states | `/root/liquid-wt/E` · `liquid-ui-E` | 4415 / 4425 / 4435 | not started | — | — | — |
| F | Workspace capabilities + mobile QA | `/root/liquid-wt/F` · `liquid-ui-F` | 4416 / 4426 / 4436 | in progress | round 1 (baseline) | BEFORE baseline recorded | — |

## A — Foundation & shell

| Item | Status | Notes |
|---|---|---|
| liquid.css tokens + classes (§1.1, §1.3, §1.7) | not started | |
| lib/motion.ts + MotionConfig | not started | |
| App frame, sidebar, mobile top bar + tab bar | not started | |
| ui/* primitive swap (§1.2) | not started | |
| Toaster → kit, useConfirm() | not started | |

Open issues:
-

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
| Connections (list, detail, browse, tools) | in progress | |
| Routines (list, new, schedule, goal, check-in) | in progress | goal and check-in page bodies are C's and B's components |
| Skills, memory, capabilities, browser | in progress | `/skills/new` and `/skills/:slug` bodies are D's `components/manage` |
| Mobile 390px sweep (all areas) | in progress | findings go to the owners' "Requests" below |

Notes:
- The preview needs Bun 1.4.3 on PATH (`/root/scratch/liquid-F/bun143`); on the machine's 1.3.14 the server's database driver fails and every page is blank.
- F's shared parts are in `components/connections/liquid-parts.tsx` (`InlineNotice`, `FieldError`, `StatusPill`, `StatusDot`, `PrimaryAction`, `DelayedShimmer`), with the same props as D's `components/manage/liquid-parts.tsx` so the integrator can fold them into one.

Open issues:
-

## Requests to A

Format: `- [ ] (<from area>) <file> — <what and why> — <date>`; A ticks it and notes the commit.

- [ ] (F) `components/liquid` — one shared `InlineNotice` (tone error/warning/info/success, `onRetry`, `action`, `quiet`), `StatusPill`/`StatusDot` and `PrimaryAction` (tinted `GlassButton` on `--primary`, keyed on the theme). C, D, E and F each drew their own with the same props (`components/bots/liquid.tsx`, `components/manage/liquid-parts.tsx`, `components/states/inline-notice.tsx`, `components/connections/liquid-parts.tsx`); F re-exports from yours once it exists — 2026-12-16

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
