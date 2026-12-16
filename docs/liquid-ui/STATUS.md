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

- [ ] (D, URGENT, every area) `app/index.html` — **every `.liquid-field` (inputs, textareas, select triggers) loses its fill, hairline and radius on any page that mounts a kit glass control.** The kit's `<GlassStyles>` is a React 19 hoisted `<style precedence="default">` that React inserts at the very start of `<head>`, before the app stylesheet, and it contains `@layer components{…}`. That makes `components` the first declared and so the weakest layer, below `base`, and Tailwind's reset (`input{background:transparent;border:0 solid;border-radius:0}`) outranks every layered `.liquid-*` rule that competes with it. Seen on `/admin/credentials/new` (the Secret field is invisible), Learning, New skill, Activity search. Verified fix (computed style goes from `0px`/transparent to `1px`/4% fill/10px): put this first in `<head>` of `app/index.html`: `<style data-precedence="layer-order" data-href="layer-order">@layer theme, base, components, utilities;</style>`. The `data-precedence` attribute matters: React inserts its hoisted styles after the last node that has one, so the order statement stays first. A plain `<style>` does not work (React prepends before it). D runs its preview with this line applied locally (uncommitted, `skip-worktree`) — 2026-12-16
- [ ] (D) `components/layout/page-shell.tsx` — the sticky bar's copy of the page title is a second element with the same text (`<span aria-hidden>`), so `getByText("<title>")` now finds two and `tests/arcade-directory-screen.test.tsx` ("Browse apps") and `tests/personal-app-page.test.tsx` ("Not an app") fail on this branch. Either render it only once the heading has scrolled away, or change those two tests to query the heading by role — 2026-12-16
- [ ] (D) `ui/switch` — dark theme: the on state is a white track with a black thumb, the loudest element on Permissions (16 of them). PLAN §1.2 asks for the kit `Switch` or a quieter on-colour — 2026-12-16

## Requests between areas (non-A)

Format: `- [ ] (<from> → <to>) <file> — <what and why>`.

- [ ] (D → E) `components/states/inline-notice.tsx` — D's `InlineNotice` in `components/manage/liquid-parts.tsx` has the same props and drawing as yours (your branch is not in D's tree). After integration, D's becomes a re-export of yours; please keep `action`, `onRetry`, `retryLabel`, `retrying`, `title`, `tone`, and allow a notice with a `title` and no children.
- [ ] (D → E) `components/states/forbidden.tsx` — `admin/route.tsx` still redirects a member to `/` silently; after integration D renders `Forbidden` there (needs your component in the tree).
- [ ] (D → B) `components/approvals/team-settings.tsx` — drawn by `/admin/approvals`: the six identical "Members choose" selects in one card need the row/`SegmentedTabs` treatment from PLAN §4.2; D styles only the page around it.

## Mobile QA findings (from F)

Format: `- [ ] (→ <owner>) <route> — <issue> — <screenshot path>`.

-
