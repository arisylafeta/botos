# Liquid UI — status

Each area updates **only its own section** (plus "Requests to …" rows it files). Keep it short. Statuses: `not started` · `in progress` · `review round N` · `blocked` · `done`.
Reviews live in `docs/liquid-ui/reviews/<L>-round-N.md`; final screenshots in `docs/screenshots/after/<L>/`.

## Overview

| Area | Owner scope | Worktree / branch | Ports (app/server/intel) | Status | Last screenshot round | Last motion check | Typecheck · lint · build |
|---|---|---|---|---|---|---|---|
| A | Foundation & shell | `/root/liquid-wt/A` · `liquid-ui-A` | 4411 / 4421 / 4431 | review round 1 | 1 | — | green · green · — |
| B | Chat & conversation | `/root/liquid-wt/B` · `liquid-ui-B` | 4412 / 4422 / 4432 | done | round 4 | round 4 (before/after/reduced, numbers in `reviews/B-round-4.md`) | typecheck green · biome green (area files) · build green · 80 targeted tests pass |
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

- [ ] (B) `ui/bubble.tsx` — a `mine` variant (a person's own message): this area fills it from the call site through `.chat-bubble-mine` in `components/channels/chat-liquid.css`, outside the cascade layers, because the variant's fill is set from the parent with a selector no class on the content can beat. Spec: gradient `color-mix(in oklab, var(--ring) 17%→11%, var(--card))` (dark 32%→22%), border `--ring` 24% (dark white 9%), top highlight, `rounded-card` with `rounded-br-xs` — 2026-12-16
- [ ] (B) `ui/combobox.tsx` — draw the popup as `.liquid-float rounded-card` with `.liquid-pop`; this area dresses its two (`/channel/new` To picker, the model picker) through `components/channels/float-styles.ts` meanwhile — 2026-12-16
- [ ] (B) `ui/dialog.tsx` — the scrim dims but does not blur; the page behind a form dialog (group People) stays legible (QA directive 3) — 2026-12-16
- [ ] (B) `components/liquid/icon-button.tsx` — please keep `material="tinted"` + a `bg-*` class working (the composer's send button and the Computer button's needs-you state use it) — 2026-12-16
- [ ] (B) `tools/liquid/shoot.ts` — fill `/group/$channelId` from a channel with more than one Bot (`agentIds.length > 1`); today it uses the first channel, a one-to-one, and shoots the error state — 2026-12-16

## Requests between areas (non-A)

Format: `- [ ] (<from> → <to>) <file> — <what and why>`.

- [ ] (B → F) `components/routines/new-routine-button.tsx` `RoutineComposerButton` — 32px (`size="icon-sm"`), `text-muted-foreground hover:text-foreground`, icon `size-4.5` `stroke={1.75}`, to match the composer row it sits in. Area B dresses it from the composer with a wrapper until then.

## Mobile QA findings (from F)

Format: `- [ ] (→ <owner>) <route> — <issue> — <screenshot path>`.

-
