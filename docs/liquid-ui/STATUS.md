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

- [ ] (D) `components/layout/page-shell.tsx` — on mobile, Admin has only the lone sidebar icon in the bar: show the page title (and Back) in the 56px bar once the header scrolls away, per PLAN §4.2 "Layouts". D cannot do this from the routes — 2026-12-16
- [ ] (D) `liquid.css` — D draws its own cards/insets/rows through `components/manage/liquid-parts.css` (`.mg-card`, `.mg-inset`, `.mg-row`, `.mg-pressable`, `.mg-divider`, `.mg-action-bar`), reading `--glass-hairline`, `--glass-highlight`, `--glass-shadow-1/2`, `--surface-hover/pressed/selected`, `--radius-*`, `--dur-*`, `--ease-out`, `--glass-blur-bar`, `--warning` with fallbacks. When `.liquid-card`/`.liquid-inset`/`.liquid-bar` land, D swaps the strings in `liquid-parts.tsx` (`surface`) and deletes the CSS. Please keep those token names — 2026-12-16
- [ ] (D) `components/liquid` — `useConfirm()` (kit `GlassDialog`) for Admin's destructive confirms (remove a person, delete a skill, a rule, a credential); D keeps `ui/dialog` confirms until it exists — 2026-12-16
- [ ] (D) `components/layout/page-parts.tsx` — `PageEmpty` without the dashed border and dot grid, and a one-line variant for an empty section inside a card — 2026-12-16

## Requests between areas (non-A)

Format: `- [ ] (<from> → <to>) <file> — <what and why>`.

- [ ] (D → E) `components/states/inline-notice.tsx` — D's `InlineNotice` in `components/manage/liquid-parts.tsx` has the same props and drawing as yours (your branch is not in D's tree). After integration, D's becomes a re-export of yours; please keep `action`, `onRetry`, `retryLabel`, `retrying`, `title`, `tone`, and allow a notice with a `title` and no children.
- [ ] (D → E) `components/states/forbidden.tsx` — `admin/route.tsx` still redirects a member to `/` silently; after integration D renders `Forbidden` there (needs your component in the tree).
- [ ] (D → B) `components/approvals/team-settings.tsx` — drawn by `/admin/approvals`: the six identical "Members choose" selects in one card need the row/`SegmentedTabs` treatment from PLAN §4.2; D styles only the page around it.

## Mobile QA findings (from F)

Format: `- [ ] (→ <owner>) <route> — <issue> — <screenshot path>`.

-
