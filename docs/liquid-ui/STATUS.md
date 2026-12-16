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
| F | Workspace capabilities + mobile QA | `/root/liquid-wt/F` · `liquid-ui-F` | 4416 / 4426 / 4436 | not started | — | — | — |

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
| Connections (list, detail, browse, tools) | not started | |
| Routines (list, new, schedule, goal, check-in) | not started | |
| Skills, memory, capabilities, browser | not started | |
| Mobile 390px sweep (all areas) | not started | findings go to the owners' "Requests" below |

Open issues:
-

## Requests to A

Format: `- [ ] (<from area>) <file> — <what and why> — <date>`; A ticks it and notes the commit.

- [ ] (E) `router.tsx` / `routes/__root.tsx` — wire `RouteError` from `@/components/states` as `defaultErrorComponent`, and `NotFound` as the root `notFoundComponent` in place of the silent `<Navigate to="/">` (keep the redirect for signed-out visitors if you want; `NotFound` draws its own backdrop when no shell is around it). Both pick their layout themselves (`embedded` under `[data-slot="sidebar-inset"]` or any `[data-state-host]`, else full page), so keep one of those attributes on the L2 panel. — 2026-12-16
- [ ] (E) `hooks/use-glass-theme.ts` — make it work with no `ThemeProvider` above it (fall back to `<html class="dark">`). Sign in, system states above the providers and component tests draw glass without one. Meanwhile E uses its own `components/states/use-theme-key.ts`. — 2026-12-16
- [ ] (E) `liquid.css` — E builds on these names from PLAN §1 / your draft, please keep them: `.liquid-card`, `.liquid-inset`, `.liquid-field`, `.liquid-enter`, `.liquid-fade-in`, `.liquid-focus`, `.liquid-press`, `rounded-card|row|float|panel`, `bg-hairline`, `bg-inset`, `text-warning`, `bg-surface-hover|pressed|selected`, `duration-instant|fast|base|slow`, `shadow-glass-1..3`. — 2026-12-16
- [ ] (E) `routes/__root.tsx` — optional: a persistent warning toast while `useOnline()` (from `@/components/states`) is false, cleared when it comes back (PLAN §1.10 offline). — 2026-12-16

## Requests between areas (non-A)

Format: `- [ ] (<from> → <to>) <file> — <what and why>`.

-

## Mobile QA findings (from F)

Format: `- [ ] (→ <owner>) <route> — <issue> — <screenshot path>`.

-
