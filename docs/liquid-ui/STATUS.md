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

-
