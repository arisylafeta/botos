# Liquify the front end — plan

Goal (Ari): *"liquify the frontend of this app, just modernizing every point … until everything feels smooth and clean."*
Every screen and shared component, desktop (1440×900) and mobile (390×844), light and dark, every skin, loading / empty / error states, and motion.

Design law, in this order: `.claude/skills/openbot-liquid-design` (taste), `.claude/skills/liquid-glass` (which kit component, exact props), `.claude/skills/openbot-screen-layout` (page structure), `.claude/skills/openbot-copy` (words), `.claude/skills/openbot-data-access` (data). This plan makes those concrete for the whole app. Where this plan and a skill disagree, the skill wins for the kit's own behaviour, this plan wins for OpenBot tokens and ownership.

Reference: BEFORE screenshots in `/root/liquid-ui-work/screens/before/` (`<slug>--desktop|mobile--light|dark.png`). Tooling: `tools/liquid/` (see its README).

---

## 1. Design language

The target is Apple visionOS / macOS Tahoe glass done with restraint: a calm tinted backdrop, a few frosted planes that float over it, real refraction only on the things you touch, generous but disciplined space, one strong action per view. **Not** the generic AI template: no purple-to-blue gradient hero, no glowing borders, no emoji headings, no card-in-card-in-card, no drop shadows on every element, no centred marketing layouts inside the app, no uppercase eyebrow labels, no random accent colours per section.

### 1.1 Surfaces and layering

Five layers, back to front. Each has one class. Do not invent others; ask A.

| Layer | What | Class / component (owner A, in `app/src/liquid.css` / `components/liquid`) | Cost |
|---|---|---|---|
| L0 backdrop | The window. Calm tinted washes from `--ring`, fixed, never scrolls | `.glass-backdrop` on the app frame (`_app.tsx` / `sidebar-shell`), `background-attachment: fixed` | 1 paint |
| L1 chrome | Sidebar, mobile top bar. Transparent over L0, no blur of its own (L0 is already soft) | `.liquid-chrome` (= `bg-sidebar/55`, no border on the content side) | free |
| L2 panel | The page's content panel that sits inset in the window (8px gap to window edge on desktop, radius `--radius-panel`), and drawers | `.glass-pane` / `SurfacePane` (blur 24px). Exactly **one** L2 per view on desktop; on mobile the panel is full-bleed with no radius | 1 blur layer |
| L3 card | Groups of rows, cards in grids, composer, tool-call cards, message bubbles of the other party | `.liquid-card` — translucent `--card` (88% light / 70% dark), hairline `--glass-hairline`, top highlight `--glass-highlight`, **no backdrop-filter** | cheap |
| L4 float | Popovers, menus, selects, dialogs, toasts, tooltips, command menu, mobile sheet | Kit `Glass*` components (refractive). CSS fallback for non-kit floats: `.liquid-float` (blur 32px, `--popover` 78%, `--glass-shadow-3`) | WebGL / 1 blur |

Rules:
- `backdrop-filter` is allowed only in `.glass-pane`, `.liquid-float`, `.liquid-tooltip`, `.liquid-bar` (sticky headers/mobile tab bar). Never on list rows, never on cards in a grid, never on anything rendered more than ~3 times per view.
- Never nest the same layer (no `.liquid-card` inside `.liquid-card`; inner groups are `.liquid-inset` = `bg-foreground/[0.035]` dark `bg-foreground/[0.05]`, no border).
- Curved splits only: no full-width `border-b`/`border-t`/`divide-y` between regions (see openbot-liquid-design §1). Rows inside a card are separated by 2px gap + hover fill, or by an inset hairline that stops 12px short of both edges (`.liquid-divider-inset`), never edge to edge.
- Self-host / update banners become an `L3` pill inside the panel top (`.liquid-card rounded-full`), not a full-width strip.

New tokens A adds to `liquid.css` (both themes, all skins derive from shadcn tokens via `color-mix`, no hex):

```
--glass-hairline      light: color-mix(in oklch, var(--foreground) 8%, transparent)   dark: rgb(255 255 255 / .07)
--glass-highlight     light: inset 0 1px 0 rgb(255 255 255 / .9)                     dark: inset 0 1px 0 rgb(255 255 255 / .06)
--glass-shadow-1      0 1px 2px rgb(15 23 42 / .04)                                   (cards)
--glass-shadow-2      0 8px 28px rgb(15 23 42 / .07)        dark: 0 12px 36px rgb(0 0 0 / .28)   (panel)
--glass-shadow-3      0 18px 48px rgb(15 23 42 / .14)       dark: 0 24px 60px rgb(0 0 0 / .45)   (floats)
--glass-blur-pane 24px; --glass-blur-float 32px; --glass-blur-bar 20px
--surface-hover       color-mix(in oklch, var(--foreground) 4%, transparent)   (dark 6%)
--surface-pressed     color-mix(in oklch, var(--foreground) 7%, transparent)   (dark 9%)
--surface-selected    var(--sidebar-accent)
```

### 1.2 Which glass replaces which primitive

| `components/ui` primitive | Target | Notes |
|---|---|---|
| `button.tsx` | Keep the API; A restyles variants on tokens: `default` = solid `bg-primary` capsule; `secondary` = `.liquid-card`-like fill; `ghost` = `--surface-hover` on hover; `outline` = hairline only; `destructive` = `text-destructive` + tinted hover, **not** a red fill. All `rounded-full` at sm/md, `rounded-xl` for `lg` block buttons | The **one** primary CTA of a page header, hero or empty state uses kit `GlassButton material="tinted" className="bg-primary text-primary-foreground"` (≤1 per view). Icon-only: `GlassIconButton` (`components/liquid`) in top bars/toolbars only |
| `dialog.tsx` | A restyles to `.liquid-float` surface, `rounded-[var(--radius-float)]` (22px), 24px padding, title `text-lg font-semibold`, footer right-aligned Cancel-then-primary | Confirms, deletes and short questions → kit `GlassDialog` via A's `useConfirm()` wrapper (`components/liquid/confirm.tsx`) per the liquid-glass skill's alert rules. Large form dialogs (settings rows) keep `ui/dialog` |
| `sheet.tsx` | `.liquid-float`, inset 8px from the edge, radius 22px; mobile bottom sheet with grabber | Mobile sidebar = sheet from left |
| `dropdown-menu.tsx`, `context-menu.tsx` | A re-skins to `.liquid-float` (radius 14, item radius 8, item h-8, `text-sm`) | High-visibility menus (sidebar account menu, row "…" menus, channel header menu) migrate to kit `GlassDropdownMenu` (plain actions) or `GlassMenu` (checkable/radio/submenus) |
| `popover.tsx` | `.liquid-float` re-skin | Small anchored content owned by one button → kit `GlassPopover` |
| `select.tsx` | Re-skin trigger as `.liquid-field`; list as `.liquid-float` | ≤12 plain string options, standalone → kit `GlassSelect` |
| `combobox.tsx` | Re-skin only (`.liquid-field` + `.liquid-float`) | — |
| `switch.tsx` | A swaps implementation to kit `controls/Switch` (size 28 in rows) behind the **same** props (`checked`, `onCheckedChange`, `disabled`, `aria-*`), keyed on `useGlassTheme()` | If the kit lacks `disabled`/a11y parity, keep the CSS switch restyled and note it in STATUS |
| `checkbox.tsx` | Same approach with kit `controls/Checkbox` (22) | Same caveat |
| `tabs.tsx` | 2–5 sibling views → `SegmentedTabs` (kit `GlassTabs`, `md` = 40px, `sm` in 32px top bars is not available: use md). `ui/tabs` restyled (underline removed, capsule active fill) for >5 or vertical | — |
| `input.tsx`, `textarea.tsx`, `input-group.tsx`, `field.tsx` | Re-skin to `.liquid-field`: `bg-foreground/[0.04]` (dark `/[0.06]`), hairline, `rounded-[10px]`, h-9 (36px) default / h-10 in forms on mobile, focus = ring below, label `text-sm font-medium`, help `text-xs text-muted-foreground`, error `text-xs text-destructive` | Hero single fields (sign-in email, search on empty states) may use kit `GlassInput` |
| `toast.tsx` | Kit `GlassToaster` mounted once in `__root.tsx` (`side="bottom" align="end"`, mobile `align="center"`), and `ui/toast.tsx` keeps its exported `toast` API as a shim onto the kit's `toast()` (errors still never time out) | No call-site changes needed in other areas |
| `tooltip.tsx` | `.liquid-tooltip`: capsule, `text-xs`, `--popover` 85% + blur 12, 120ms fade, 500ms delay | — |
| `skeleton.tsx` | Re-implemented as `ShimmerBar` | Prefer layout-matched shimmers (§1.10) |
| `empty.tsx` | Re-skin (§1.10) | — |
| `item.tsx` | Rows: `rounded-[10px]`, `min-h-12` (48px) desktop / `min-h-14` mobile, `px-3`, hover `--surface-hover`, pressed `--surface-pressed`, selected `--surface-selected`; media slot 32px rounded-[8px] `.liquid-inset`; no borders | `variant="outline"` becomes `.liquid-card` |
| `table.tsx` | Container `.liquid-card` radius 14 with `overflow-hidden`; header `text-xs font-medium text-muted-foreground`, no fill; rows h-11, hover fill, inset dividers | Mobile: tables become stacked `Item` rows |
| `separator.tsx` | Only inside menus and as `.liquid-divider-inset` | — |
| `sidebar.tsx` | A: L1 chrome, rows per `item.tsx`, active row `--surface-selected` + `font-medium` | — |
| `bubble.tsx`, `message.tsx`, `message-scroller.tsx`, `live-waveform.tsx`, `questionnaire.tsx`, `carousel.tsx` | Chat primitives: A owns the files, **B designs them** and sends the diff as a "Request to A" or A applies B's spec | — |

### 1.3 Radius scale (tokens in `liquid.css`, Tailwind via `@theme inline`)

| Token | px | Use |
|---|---|---|
| `--radius-xs` | 6 | badges, kbd, tiny chips |
| `--radius-sm` | 8 | menu items, inputs inside a 12px card, media thumbnails |
| `--radius-md` | 10 | rows (`Item`), inputs, small buttons that are not capsules |
| `--radius-lg` | 12 | inset cards inside a pane |
| `--radius-xl` | 14 | `.glass-pane`, `.liquid-card`, composer, tables, menus |
| `--radius-2xl` | 16 | outer card that holds inner cards |
| `--radius-panel` | 18 | the L2 content panel on desktop |
| `--radius-float` | 22 | dialogs, sheets, command menu |
| `full` | — | capsule buttons, segmented tabs, avatars, pills, status dots |

Concentric rule: inner = outer − padding. Never `rounded-md`/`rounded-lg` raw literals from shadcn defaults in new code — use `rounded-[var(--radius-*)]` or the Tailwind aliases A registers (`rounded-pane`, `rounded-card`, `rounded-row`, `rounded-float`).

### 1.4 Spacing scale

4px grid. Allowed steps (Tailwind units): `0.5 1 1.5 2 2.5 3 4 5 6 8 10 12 16`. No `7`, `9`, `11`, arbitrary px.
- Page padding: desktop `px-8 pt-8 pb-12` inside the L2 panel; mobile `px-4 pt-4 pb-24` (room for the tab bar / composer).
- Between page sections: `gap-10` desktop, `gap-8` mobile. Between a section heading and its card: `gap-3`. Between cards in a grid: `gap-3`. Between rows inside a card: `gap-0.5` (rows carry their own padding `p-3`). Card padding: `p-1.5` when it holds rows (rows supply the rest), `p-4`/`p-5` when it holds content.
- Controls in a row: `gap-2` (8px — two glass buttons closer than 6px melt). Groups: `gap-4`.
- Widths: PageShell `prose` = `max-w-[44rem]`, `wide` = `max-w-[72rem]` (openbot-screen-layout keeps the vocabulary; A sets the values).

### 1.5 Type scale (15px base, already in `theme.css`; Inter Variable)

| Role | Classes |
|---|---|
| Page title | `text-2xl font-semibold tracking-[-0.018em] leading-tight` (mobile `text-xl`) |
| Page description | `text-sm text-muted-foreground leading-relaxed max-w-[60ch]` |
| Section heading | `text-base font-semibold tracking-[-0.01em]` (no uppercase, no eyebrow) |
| Row title | `text-sm font-medium` |
| Row description / meta | `text-xs text-muted-foreground` (13px floor on mobile: `text-sm` for descriptions at <640px) |
| Body / chat | `text-base leading-[1.6]` |
| Numbers | `tabular-nums` everywhere numbers align (counts, times, tables) |
| Code | `font-mono text-[0.8125rem]` in `.liquid-inset rounded-[8px]` |

Weights: 400, 500, 600 only. No 700+ in the app UI. Truncate with `truncate` + `title` attribute; never clip mid-glyph.

### 1.6 Colour and contrast

- Tokens only (`--primary`, `--foreground`, `--muted-foreground`, `--destructive`, `--success`, `--ring`, `--border`, `--sidebar-*`, and the `--glass-*` / `--surface-*` above). No hex, no `zinc-*`/`slate-*` literals, no per-feature hues. Bot identity colours come from the Bot's own avatar data, used only on the avatar.
- One accent: `--ring` (periwinkle in the default skin) for focus, selection tint and the backdrop washes. `--primary` (near-black light / near-white dark) for the primary action. Status: `--success`, `--destructive`; warning = `color-mix(in oklch, var(--destructive) 55%, orange)` exposed by A as `--warning`.
- Contrast (WCAG AA): body text ≥ 4.5:1 and large text / icons ≥ 3:1 **measured against the effective background** (pane over backdrop). Hence L2/L3 opacities in §1.1 are minimums. `text-muted-foreground` is never used below `text-xs`, never on clear refractive glass, never at reduced opacity. Placeholder text ≥ 4.5:1 too (A checks `--muted-foreground` on `.liquid-field`).
- Dark theme: surfaces get lighter as they come forward (L0 darkest). Hairlines are white-alpha, never the light-theme `--border`. No pure black (`#000`) surfaces, no pure white text on large areas (use `--foreground`).
- Every screen must hold in all three skins (`skins/skins.css`); A verifies tokens, areas verify their screens in the default skin plus one other.

### 1.7 Motion

Tokens (A adds to `liquid.css`, plus `app/src/lib/motion.ts` for `motion/react`):

| Token | Value | Use |
|---|---|---|
| `--dur-instant` | 90ms | press feedback, colour/fill on hover-out |
| `--dur-fast` | 140ms | hover in, tooltip, focus ring, small fades |
| `--dur-base` | 220ms | popover/menu (CSS ones), row expand, tab content cross-fade |
| `--dur-slow` | 320ms | dialog/sheet enter, page panel enter |
| `--dur-exit` | 160ms | every exit is ~70% of its enter |
| `--ease-out` | `cubic-bezier(0.22, 1, 0.36, 1)` | enters, hovers (default) |
| `--ease-in-out` | `cubic-bezier(0.65, 0, 0.35, 1)` | moving things that stay on screen (indicators, reorders) |
| `--ease-in` | `cubic-bezier(0.4, 0, 1, 1)` | exits |
| `--ease-spring` | `linear(0, 0.29 7%, 0.73 16%, 0.97 25%, 1.06 32%, 1.04 41%, 1, 0.99 62%, 1)` | CSS approximation of `spring.snappy` |

`lib/motion.ts` springs for `motion/react`: `snappy = { type: "spring", stiffness: 520, damping: 38, mass: 0.8 }` (presses, toggles, small layout), `smooth = { type: "spring", stiffness: 300, damping: 34, mass: 1 }` (panels, sheets, list reorders), `gentle = { type: "spring", stiffness: 180, damping: 26 }` (hero/empty-state entrances only). The kit's own springs (lens travel, popup grow/morph, dialog rise) are not touched and set the reference feel; our CSS must not fight them (no CSS transitions on kit elements).

What animates:
- Press: `scale(0.97)` at `--dur-instant` on buttons/rows that navigate (not on text fields). Hover: fill only, never translate/lift.
- Route change: content panel cross-fades `opacity 0→1` + `translateY(4px→0)` at `--dur-base --ease-out`; the sidebar and panel frame never re-animate. No exit animation on route change (instant swap avoids double-render jank).
- Lists: first render stagger (existing `layout/stagger.tsx`) ≤ 8 items × 24ms, only on first mount, never on refetch.
- Chat: streamed tokens appear without per-token animation; new message enters `opacity + translateY(6px)` `smooth`; tool-call cards expand with height via `motion` layout, `smooth`; the "working" indicator is a shimmer text (`ShimmerText`), not a spinner.
- Loading → content: shimmer fades out `--dur-fast`, content fades in `--dur-base`; same box size (no layout shift).
- Only `transform` and `opacity` animate (plus `background-color`/`color` for hover). Never animate `width/height/top/left/filter/backdrop-filter/box-shadow`; height changes go through `motion` layout or `grid-template-rows: 0fr→1fr`.

Reduced motion (`prefers-reduced-motion: reduce`): durations → 0.01ms for transforms, keep ≤120ms opacity fades; no stagger, no translate, no scale; shimmer static (already in `liquid.css`); kit freezes its own glass (do not add guards around kit components). `motion/react`: wrap the app in `<MotionConfig reducedMotion="user">` (A, `__root.tsx`).

Perf targets (measured with `tools/liquid/motion.ts`, headless software GL so compare against BEFORE and against each other; note the caveat in reviews): interaction fps median ≥ 55 (≥ 45 on software GL), p5 ≥ 30; no long task > 100ms caused by an interaction (glass init on first mount may take one ≤ 150ms task, once per page); CLS ≤ 0.02 per interaction and per route load; scroll fps median ≥ 55.

### 1.8 Focus

One ring everywhere: `outline-none focus-visible:ring-[3px] focus-visible:ring-[color-mix(in_oklch,var(--ring)_45%,transparent)]` plus `focus-visible:ring-offset-0`; A exposes it as `.liquid-focus` and bakes it into every `ui/` primitive. On kit glass components, the kit's own focus treatment stands. Never remove focus without a replacement; never show focus on mouse click (`:focus-visible` only). Keyboard order follows visual order; dialogs trap and restore focus.

### 1.9 Density, iconography

- Density: rows 48px desktop / 56px mobile; top bar 56px with 32px controls; action rows 40px; tap targets ≥ 44×44 on mobile (pad invisible hit areas if the visual is smaller).
- Icons: `@tabler/icons-react` only, `stroke={1.75}`. Sizes: 16px (`size-4`) in rows, menus and `sm` buttons; 18px in `md` buttons and the composer; 20px in the sidebar and mobile tab bar. Icon colour `text-muted-foreground`, becoming `text-foreground` on hover/selected. Icon-only buttons always carry `aria-label`. No filled/duotone mixes, no emoji as icons.
- Avatars: Bots keep their existing gradient orbs (`rounded-full`), 24 (rows), 32 (lists), 48 (headers), 72 (profile hero). People: initials on `.liquid-inset`.

### 1.10 Empty, loading, error patterns

- **Loading:** a layout-matched shimmer per screen (`ShimmerBar`/`ShimmerText`/`Loading` from `@/components/liquid`, placed in the screen's own folder), the same box sizes as the content so nothing shifts. Never a centred spinner for a page. Buttons in flight: kit `GlassActionButton` for the page's main action, or `ui/button` with `aria-busy` + inline `ShimmerText` label. Delay showing any loading UI by 150ms (avoid flashes).
- **Empty:** `ui/empty.tsx` restyled by A: centred in its card (not the page), 40px icon in a 56px `.liquid-inset` rounded-[16px] tile, title `text-base font-semibold`, one-line description `text-sm text-muted-foreground max-w-[42ch]`, **one** action (`GlassButton` tinted if it is the page's main action, else `ui/button secondary`). Keep the dot-matrix `--empty-pattern` faint (it is already tokenised). Copy per openbot-copy.
- **Error:** inline `.liquid-card` notice with `IconAlertTriangle` in `--destructive`, a plain sentence (openbot-copy) and a Retry button (`refetch`). Mutations: error toast (never auto-dismissed). Route-level: `components/states/route-error.tsx` (E) as the router's `defaultErrorComponent`, `not-found.tsx` (E) replacing today's silent redirect to `/` (A wires both in `__root.tsx`/`router.tsx`). Forbidden/offline variants share the same layout.
- **Success:** toast for background outcomes; inline state change for direct ones. No success dialogs.

---

## 2. Performance budget

WebGL glass is heavy (a canvas per control in a shared GL context, DOM snapshots for refraction). Spend it on what the hand touches.

**Real refractive glass (kit) — allowed:**
- Navigation: the mobile tab bar (`GlassButtonGroup`, A), segmented view switches (`SegmentedTabs`).
- Primary action per view: ≤ 1 `GlassButton tinted`/`GlassActionButton`; plus ≤ 3 `GlassIconButton` in the top bar/composer.
- Floats: `GlassDialog` (confirms, short forms), `GlassDropdownMenu`/`GlassMenu`/`GlassPopover`/`GlassSelect` for the high-visibility menus listed in §1.2, `GlassToaster`.
- Controls: `Switch`/`Checkbox` via `ui/switch`/`ui/checkbox` (canvas). Budget: if a view would mount > 16 canvas controls at once (long settings/permission lists), A's wrapper falls back to the CSS switch above that count or the area uses CSS — measure first.
- Hero: sign-in / onboarding may use `GlassCard` over the backdrop and one `sweepPage` (one per app: completing onboarding).

**Cheap CSS only:** sidebar, lists and rows, cards and grids, tables, the composer body, message bubbles, tool-call cards, banners, page headers, settings sections, everything inside a scroller, anything repeated > 3 times.

**Hard limits per view:** ≤ 1 `.glass-pane` (+1 when a drawer is open), ≤ 2 simultaneous `backdrop-filter` layers stacked over each other, ≤ ~12 mounted kit glass elements outside open floats. No glass inside virtualised or infinitely scrolling lists. No `position: fixed` blurred element over a scroller except the mobile tab bar / sticky header (`.liquid-bar`), which must be `will-change: transform` free and promoted only while scrolling.

**No jank, no shift:** reserve space for async content (fixed avatar/media boxes, shimmer of the same height), `font-display` already handled by fontsource, images with width/height, no layout-affecting hover. Every area records motion.ts numbers for its key interactions + scroll in its review file. Contrast checked per §1.6.

---

## 3. Areas, ownership and ports

Every file has exactly one owner. Shared files (`styles.css`, `theme.css`, `liquid.css`, `skins/**`, `components/ui/**`, `components/liquid/**`, `lib/motion.ts`) are owned **only by A**. Others ask through **"Requests to A"** in `docs/liquid-ui/STATUS.md` (and append to `/root/liquid-ui-work/requests-to-A.md`); meanwhile build a local wrapper in their own folder and delete it when A lands the real thing. `components/liquid-glass/**` (the vendored kit) is edited by **nobody**. `lib/**`: no visual work expected; edit only `lib/<entity>` for entities your area owns; A owns `lib/utils.ts`, `lib/theme*`, `lib/motion.ts`. `routeTree.gen.ts` is generated — never hand-edit; adding a route file is allowed only inside your area.

Paths are under `app/src/` unless noted.

| Area | Scope | Owns |
|---|---|---|
| **A — Foundation & shell** | Tokens, theme, skins, primitives swap, app shell (window frame, L2 panel), sidebar, mobile top bar + mobile tab bar, command menu, banners, toaster mount, motion config, page parts (`PageShell`, `PageSection`, `PageRows`), loading rows, stagger | `styles.css`, `theme.css`, `liquid.css`, `skins/**`, `components/ui/**`, `components/liquid/**`, `components/layout/**`, `components/app-sidebar/**`, `components/navigation/**`, `components/icons/**`, `components/edition/**`, `components/theme-provider.tsx`, `components/component-preview.tsx`, `hooks/use-glass-theme.ts`, `lib/motion.ts` (new), `lib/utils.ts`, `main.tsx`, `router.tsx`, `app/index.html`, `routes/__root.tsx`, `routes/_authed.tsx`, `routes/_authed/_app.tsx` |
| **B — Chat & conversation** | Home (new conversation), channel & group threads, composer, message rendering, tool-call/computer cards, approvals inline + approvals inbox, run states (streaming, thinking, error, stopped), suggestions, starter tour, generative gallery | `routes/_authed/_app/index.tsx`, `_app/channel/**`, `_app/group/**`, `_app/start.$startId.tsx`, `_app/s/$screen.tsx`, `_app/bot.tsx`, `_app/approvals.tsx`; `components/channels/**`, `gallery/**`, `computer/**`, `approvals/**`, `suggestions/**`, `needs-you/**`, `decisions/**`, `tasks/**`, `recorder/**`, `starter-tour/**`. Designs the chat primitives in `ui/bubble|message|message-scroller|live-waveform|questionnaire|carousel` (A merges) |
| **C — Bots** | Bots list, Bot profile and every Bot tab (setup, skills, apps, memory, routines, reach, access, sharing, approvals, computer, activity, responsibilities), team bots, agents index, responsibilities, reachability | `_app/agents/**`, `_app/bots.index.tsx`, `_app/bots.$agentId.*.tsx`, `_app/team-bots.tsx`, `_app/responsibilities.tsx`, `_app/reachability.tsx`; `components/agents/**`, `bots/**`, `bot-profile/**`, `delivery/**`, `responsibilities/**` |
| **D — Admin** | Admin layout and nav, people, permissions, approvals policy, boundaries, credentials, computers, providers, identity providers, enterprise, learning, proactive, playground, plugins, skills, components, audit, what-if | `routes/_authed/admin/**`; `components/admin/**`, `components/manage/**` (shared management building blocks also used by C, E, F — they file requests; E reviews the personal-settings variants), `audit/**`, `boundaries/**`, `learning/**`, `what-if/**` |
| **E — Settings, auth, onboarding, system states** | Settings layout and every settings page, sign-in, sign-in request, onboarding, desktop return, route error / not-found / forbidden / offline pages, dialog & toast **usage patterns** (writing the examples A's primitives must support) | `routes/_authed/settings/**`, `routes/sign.tsx`, `routes/_authed/sign-in/**`, `routes/_authed/onboarding.tsx`, `routes/_authed/desktop-return.tsx`; `components/settings/**`, `setup/**`, `vault/**`, `passwords/**`, `notifications/**`, `onboarding/**`, `auth/**`, `desktop/**`, `components/states/**` (new) |
| **F — Workspace capabilities + mobile QA** | Connections (list, detail, browse, tools), browser, routines (list, new, schedule, goal, check-in), skills, memory, capabilities pages; plus the cross-area 390px mobile sweep (findings filed to owners in STATUS.md, F does not edit others' files) | `_app/connections.*.tsx`, `_app/browser.tsx`, `_app/routines*.tsx`, `_app/skills*.tsx`, `_app/memory.tsx`, `_app/capabilities.*.tsx`; `components/connections/**`, `plugins/**`, `routines/**`, `skills/**`, `memory/**`, `browser/**` |

Cross-area components: when a route you own renders a component another area owns (e.g. C's `bots.$agentId.routines` renders F's `components/routines`), the component's owner styles it; you style the page around it and file requests.

### Ports and worktrees

All previews are loopback-only, use `OPENBOT_SINGLE_USER=true` (local-only sign-in bypass that refuses to boot on a public URL), and share the `liquid-preview` Postgres container on `127.0.0.1:4320` with one database per area. **Never** port 3200, the `bots` compose project, or `/root/openbot`.

| Area | Worktree | Branch | App | Server | intelligence-lite | Database |
|---|---|---|---|---|---|---|
| A | `/root/liquid-wt/A` | `liquid-ui-A` | 4411 | 4421 | 4431 | `openbot_a` |
| B | `/root/liquid-wt/B` | `liquid-ui-B` | 4412 | 4422 | 4432 | `openbot_b` |
| C | `/root/liquid-wt/C` | `liquid-ui-C` | 4413 | 4423 | 4433 | `openbot_c` |
| D | `/root/liquid-wt/D` | `liquid-ui-D` | 4414 | 4424 | 4434 | `openbot_d` |
| E | `/root/liquid-wt/E` | `liquid-ui-E` | 4415 | 4425 | 4435 | `openbot_e` |
| F | `/root/liquid-wt/F` | `liquid-ui-F` | 4416 | 4426 | 4436 | `openbot_f` |

```sh
tools/liquid/preview.sh B            # start (migrate + seed on first run), prints URLs
tools/liquid/preview.sh B stop|status|restart|logs
bun tools/liquid/shoot.ts --base http://127.0.0.1:4412 --out /tmp/shots-B --area B
bun tools/liquid/motion.ts --base http://127.0.0.1:4412 --scenario dialog-open-close --out /tmp/motion-B
```

Workflow per area: at the start of every round `git merge --no-edit liquid-ui-A` (B–F), build on A's primitives, shoot → review (`docs/liquid-ui/reviews/<L>-round-N.md`) → fix; keep `bun run --filter app typecheck`, `bunx biome lint`, `bunx biome format`, `bun run --filter app build` green. A lands foundation in small commits early (tokens and `liquid.css` classes first, within its first round) so others can build on them.

### Order of A's first deliverables (others depend on these)

1. `liquid.css` tokens + classes of §1.1/§1.3/§1.7 (`.liquid-card`, `.liquid-inset`, `.liquid-float`, `.liquid-field`, `.liquid-bar`, `.liquid-chrome`, `.liquid-tooltip`, `.liquid-focus`, `.liquid-divider-inset`, radius/motion tokens + Tailwind aliases), `lib/motion.ts`, `MotionConfig`.
2. App frame: backdrop + inset L2 panel + sidebar chrome; banners as pills.
3. `ui/button`, `ui/item`, `ui/input|textarea|field`, `ui/dialog`, `ui/dropdown-menu`, `ui/empty`, `ui/toast` shim → kit toaster, `ui/switch`/`ui/checkbox` → kit.
4. `useConfirm()` (kit `GlassDialog`), page parts (`PageShell` widths, `PageSection`), mobile tab bar.

---

## 4. Inventory

See §4.1 (shell, shared components, `_app` routes) and §4.2 (admin, settings, auth, onboarding, system states). Each row: current issues seen in BEFORE, target, owner.

**Precedence:** these rows were written by auditors from the BEFORE screenshots and code. Where a "target" cell conflicts with §1–§2, §1–§2 win. In particular: "Pane"/"frosted" on repeated cards or grids means `.liquid-card` (no blur), since only one `.glass-pane` is allowed per view. `GlassInput` in long forms means `.liquid-field`, and kit `GlassInput` is only for hero single fields. "Tonal" means `.liquid-card`/`.liquid-inset`. Screens drawn by `components/manage/**` are owned by **D** for that folder; the route file's owner styles the page around it. 15 route files are pure redirects and need no design work.

### 4.1 Shell, shared components and `_app` routes

### Audit 1: app shell, shared components, `_authed/_app/**` routes (BEFORE state)

Sources: screenshots in `screens/before/` (1440x900 desktop, 390x844 mobile, light and dark), the code on `liquid-ui` @ 44479c50, and the design laws in `liquid-glass`, `openbot-screen-layout` and `openbot-liquid-design`. Paths are relative to `app/src`. The DB was empty, so dynamic-id routes (`channel/$channelId`, `group/$channelId`, `start.$startId`, `connections.$key*`, `routines_.*.$id`, `skills_.$slug`, `s/$screen`) are described from their code.

**Baseline seen on every `_app` screen** (the rows below don't repeat it):
- Desktop: a 240px sidebar tinted `#ededf5`, with the content in an inset `rounded-xl` panel (`#f9f9fb`). Cards are plain `bg-card` white `rounded-lg` boxes with a 1px border.
- Dark: three tiers 3-4% apart in lightness: sidebar `#0d0b13`, panel `#13101b`, card `#1a1624`. In dark, cards set `dark:border-transparent`, so a card is separated from the panel by about 3% lightness and nothing else.
- Self-host banner: a full-width `border-b` strip at the top. On mobile it wraps to 2 lines (about 45px).
- Mobile: the only navigation is a lone sidebar-toggle icon on its own 56px bar row. The sidebar opens as a Sheet. There is no tab bar and no new-chat button in reach.
- Glass: none of the liquid wrappers or the kit is imported anywhere outside `components/liquid*` (0 consumers).

#### Shell and shared layout

| Route / component (file) | URL | Owner area | Current issues seen | Target liquid design |
|---|---|---|---|---|
| `routes/__root.tsx` | all | A | Plain `min-h-dvh` div. `notFoundComponent` silently `Navigate`s to `/`, so a bad URL gives no feedback. The `Toaster` is the shadcn-style `ui/toast`. | Paint `.glass-backdrop` on the root (or on `_app`) so every glass control has something to bend. Swap `Toaster` for `GlassToaster` (one instance). Wire E's `components/states/*` not-found and error boundary here. |
| `routes/_authed.tsx` | all authed | A | Providers plus `CommandMenu` only. No visual issues. | Keep. Key glass controls on `useGlassTheme()` here if a theme context is needed. |
| `routes/_authed/_app.tsx` | all `_app` | A | `SidebarShell` > `AppSidebar` + `SidebarInset` (inset `m-2 rounded-xl border shadow-xs`). Banners are `border-b` strips inside the panel. In dark the panel is barely distinguishable from the sidebar (`#13101b` vs `#0d0b13`). | The inset becomes a `SurfacePane` (`.glass-pane`, 14px radius) floating over `.glass-backdrop`. The sidebar stays plain over the backdrop. Banners become inset rounded notices (12px, `mx-3 mt-3`) instead of `border-b` strips. Mobile: compact top bar (32px glass controls: toggle, title, new chat) and no separate toggle row. |
| `components/layout/sidebar-shell.tsx` | shell | A | No visuals. `--sidebar-width-mobile` is set but unread (the mobile Sheet is hard-coded to 18rem). | Keep. Have the mobile sheet read the var, full-bleed over the backdrop on mobile. |
| `components/layout/page-shell.tsx` | ~88 call sites | A | Bar row `h-14` holds the toggle and a ghost "< Back" button. The title is `text-2xl`. On mobile the bar row plus `pt-8` pushes the title to about 120px down, under the 2-line banner. | Bar row: compact 32px glass. `GlassIconButton` for the toggle, `GlassButton size="sm"` with `asChild` Link for Back. Keep widths and rhythm. Fold the toggle and back into one 48px row on mobile. |
| `components/layout/page-parts.tsx` (`PageSection`/`PageRows`/`PageCard`/`PageEmpty`) | all config screens | A | `PageRows` is `rounded-lg border bg-card` with inset separators: flat white card with a 1px border, and invisible in dark. `PageEmpty` is a bordered box with a dot-grid `.empty-pattern` and a 16px icon: the same weight as real data, so empty, error and loading all read alike. `PageCard` duplicates the `PageRows` look. | `PageRows` becomes a 12px inset card on `bg-card/80` with a hairline (`--foreground` 9%) and a top highlight in dark (restyle via tokens, not `GlassCard`, because rows are layout). Separators stay inset (curved-split rule OK). `PageEmpty`: borderless, tonal `bg-muted/40`, 12px radius, larger icon tile, and one action as a `GlassButton size="sm"`. `PageCard` takes the same tokens. |
| `components/layout/loading-rows.tsx` | 5 sites | A | `Skeleton` rows pulsing grey (`animate-pulse`). | Rebuild on `ShimmerBar`/`ShimmerText` inside `PageRows` geometry (32px tile, 2 bars). Make it the default pending state for every `PageRows` screen. |
| `components/layout/detail-panel.tsx` | channel/bot side panels | A | Desktop side panel is `bg-sidebar border-l` (a straight full-height rule) with an `h-12` header. Mobile is a Sheet. | Resizable drawer 380–820px (default 520) as a `.glass-pane` inset 8px from the panel edge, 14px radius, no `border-l`. The header switches with `SegmentedTabs`. Full-bleed on mobile. |
| `components/layout/self-host-banner.tsx` | top of every `_app` page | A | `border-b bg-muted/60 text-sm` full-width strip. Wraps to 2 lines on 390px. The "Book a call" link and x float. | Dismissible inset pill or notice (`rounded-full` on desktop, 12px card on mobile) on the backdrop, one line with truncation. Or move it into the sidebar footer on mobile. |
| `components/layout/update-banner.tsx` | top | A | Same `border-b` strip as above. The error is inline `text-destructive`. | Same inset notice. Restart action as a `GlassActionButton` (Restarting… → Updated). |
| `components/layout/sidebar-toggle.tsx` | page bars | A | Ghost `size-8` icon button. On mobile it sits alone on its own 56px row. | `GlassIconButton size="sm"`. On mobile it shares the top bar with title and new chat. |
| `components/layout/stagger.tsx`, `row-mark.tsx`, `openbot-version.tsx` | various | A | No visual issues (motion helper, row badge, 10px version text). | Keep. `row-mark`: pill on tokens. Version text to `text-xs` (drop `text-[10px]`). |
| `components/app-sidebar/app-sidebar.tsx` | sidebar | A | The empty conversation list is a dashed `Empty` with `min-h-[40dvh]`. It takes about 40% of the sidebar and pushes nav (Bots…Connections) to the bottom, so it reads as a broken box. Search is `InputGroup bg-background h-9`. Typo `trackint-tight` (line 579). Nav rows `h-10` with `hover:bg-foreground/5`. Dark: the active nav row `bg-sidebar-accent` is barely visible. | Sidebar stays plain (per kit: panels are not glass) over the backdrop. Empty list becomes one quiet `text-xs` line with no box. Search uses `GlassSearch` (conversations + Bots layers), or a plain input restyled. Active nav pill gets `bg-foreground/8` with `rounded-[10px]`, visible in dark. New chat `+` becomes a `GlassIconButton`. User menu uses `GlassMenu`. |
| `components/app-sidebar/channel.tsx`, `channel-item-content.tsx`, `channel-pagination.tsx` | sidebar rows | A | `h-10` rows with avatar and text-sm. Pagination is a plain `text-xs` button. Context menu is `ui/context-menu`. | Rows keep 10px radius pills. Pagination is a ghost `GlassButton size="sm"`. Row overflow menu is `GlassDropdownMenu`. |
| `components/app-sidebar/use-sign-out.ts` | — | A | n/a (logic). | Keep. |
| `components/navigation/command-menu.tsx` | Cmd/Ctrl-K | A | `ui/dialog` at `top-[12svh] sm:max-w-xl`, a plain list, `text-[10px]` keycaps. Dim overlay `bg-black/10` with `backdrop-blur-xs`. | `GlassSearch` (layers: Conversations, Bots, Pages) inside a `GlassDialogContent dim`. Keycaps as `GlassBadge`-sized pills on tokens. |
| `components/liquid/*` (`icon-button`, `segmented-tabs`, `shimmer`, `surface-pane`, `index`) | — | A | Built, with 0 consumers. `segmented-tabs` hard-codes `bg-white/90`, `rgba(15,23,42,…)` and `bg-black/[0.06]`, which breaks the tokens-only rule and skins. | Swap the literals for `--card`/`--foreground` mixes. Add wrappers for the shared needs found below: `GlassConfirm` (destructive confirm), `GlassSelectField`, `GlassRowSwitch` (Switch keyed on theme). |

#### Routes `_authed/_app/**`

| Route / component (file) | URL | Owner area | Current issues seen | Target liquid design |
|---|---|---|---|---|
| `index.tsx` | `/` | B | Centered `text-2xl` "Start a conversation" over a 2xl composer card (`rounded-xl border`, `+`, mic and send as tiny 24px grey circles). "Explore Bots" is a 2-col grid of flat bordered cards with gradient orbs and truncated descriptions. The loading state is one `Skeleton h-[140px]`. The error is a dashed box with a red border. Mobile: the composer card is fine, but the hint text wraps and the page starts at about 200px under the banner and toggle row. Dark: the composer and cards blend into the panel. | Hero over `.glass-backdrop` (visible here: the one place for ambient colour). Composer becomes a floating 14px `.glass-pane` card. Send is a tinted `GlassIconButton md` (the one bold action). `+` and mic are clear `GlassIconButton`s. Explore Bots become small `GlassCard`s (orb behind the glass bends nicely), 12px radius. Loading: 2 shimmer cards. Error: inline notice with Retry. |
| `channel/$channelId.tsx` | `/channel/:id` | B | (code) Sticky `min-h-12 border-b` header with avatar, `text-sm` title, settings and computer icon buttons. Error is `p-8 text-destructive` text. Computer side panel through `DetailPanel` (`border-l`). Transcript and composer come from `channels/*`. | Header becomes a borderless 48px row with 32px glass icon buttons (`GlassButtonGroup` for computer/settings/actions). Content scrolls under a soft fade, not a rule. Composer is a floating `.glass-pane` 14px inset `mx-4 mb-4`. Settings and computer open in the glass drawer. Error is an inline notice with Retry. |
| `channel/new.tsx` | `/channel/new` | B | Full-width "To: Choose a Bot..." row with a `border-b`. The Bot picker drops as an edge-to-edge flat list. On mobile dark the list overflows the right edge. Composer pinned at the bottom. Large empty void between. | "To" becomes a `GlassSelect`-style picker (popup grows from the control), 48px, inset in the padding. Empty middle shows starter suggestions as glass chips. Composer as on home. |
| `group/$channelId.tsx` | `/group/:id` | B | (code) Sticky `border-b` header. People panel. `group-chat` draws its composer tray as `rounded-t-2xl border border-b-0 bg-muted`: a docked tab shape. | Same header as channel. Composer becomes a floating glass card (no docked `border-b-0` tab). People panel in the glass drawer. |
| `group/new.tsx` | `/group/new` → `/channel/new` | B | Redirect only. | n/a (follows `channel/new`). |
| `start.$startId.tsx` | `/start/:id` | B | (code) Same sticky `border-b` header plus `conversation-intro` transcript. | Same header and composer treatment as channel. The intro gets a `GlassCard` hero. |
| `s/$screen.tsx` | `/s/:screen` | B | (code) Renders a skin-provided screen, else redirects home. No own UI. | n/a. Skins must consume the same `.glass-pane`/tokens (check that `skins/**` Frames don't bypass the backdrop). |
| `bot.tsx` | `/bot` | B | Header `border-b px-6 py-3` with `text-lg` title, a computer icon and a "+ New chat" ghost button. A huge empty canvas. Composer is a pill input with a small send. Loading and error states use `h-screen` inside the inset panel, which overflows the rounded frame. Dark header band differs in tone from the body. | Borderless header with a `GlassButtonGroup` (computer, new chat). Computer view in a glass drawer (520px default). Floating glass composer. Replace `h-screen` with `h-full`. Shimmer loading. |
| `approvals.tsx` | `/approvals` → `/settings/approvals` | B (redirect) / E (target) | Redirect. The target renders in the settings shell ("Back to app" sidebar): a long prose paragraph, switches, and a dot-grid "No rules yet" box. | n/a here. Area E owns the target. |
| `agents/index.tsx` | `/agents` → `/bots` | C | Redirect only. | n/a. |
| `bots.index.tsx` | `/bots` | C | `PageShell` with "+ New Bot" as a ghost text button. "Shared with you" `PageRows` with orb avatars. "Create a Bot for a specific job. New Bot" is a loose underlined sentence: a second, competing CTA. "What your Bots learn" rows. Dark: the cards are invisible against the panel. Mobile OK but tall. | Title action becomes a tinted `GlassButton size="sm"` "New Bot" (the one bold action). Remove the duplicate inline link. Roster rows as restyled `PageRows`. Optional: the Bot roster as a `GlassCard` grid (orbs give the glass something to bend). Shimmer rows while pending. |
| `team-bots.tsx` | `/team-bots` → `/bots` | C | Redirect only. | n/a. |
| `bots.$agentId.index.tsx` | `/bots/:id` | C | Back bar, then `text-2xl` name, then orb + title + description, then "For you" rows (Switch, a `Select` "Everything", chevrons) and "Settings for this Bot" rows. Rows read fine but are flat. The `Select` trigger is a bordered box out of scale with the 32px tile. Mobile: descriptions wrap to 3 lines, rows about 90px. | Profile hero: orb behind a small `GlassCard` holding name and title. Rows: restyled `PageRows`. The Switch becomes the kit `Switch` (keyed on theme). Notifications become a `GlassSelect` (or a `GlassMenu` radio). Chevron rows unchanged. |
| `bots.$agentId.access.tsx` | `/bots/:id/access` → `/apps` | C | Redirect only. | n/a. |
| `bots.$agentId.activity.tsx` | `/bots/:id/activity` | C | Three dot-grid `PageEmpty` boxes (In progress / Completed) plus a single-row card. The page is mostly empty-state chrome, the same weight as data. | Collapse the empties into one quiet line each (tonal, no pattern). If there is data, `SegmentedTabs` (In progress / Scheduled / Completed) over one list. |
| `bots.$agentId.apps.tsx` | `/bots/:id/apps` | C | One `PageRows` row: "Routines … 16 tools >" with a long description that truncates, and the count as plain text. | Count as a `GlassBadge`-style pill on tokens. Rows restyled. Fine otherwise. |
| `bots.$agentId.approvals.tsx` | `/bots/:id/approvals` | C | Dot-grid "No rules for this Bot" box, then a separate "Add a rule" card: two boxes for one thing. | One `PageRows` with "Add a rule" as the first row and the empty line inside. Add-rule dialog becomes `GlassDialog`. |
| `bots.$agentId.computer.tsx` | `/bots/:id/computer` | C | The error is shown twice: a pink `bg-destructive/10` alert box "Couldn't load the computers", then a dot-grid empty "Couldn't load the list". There is a long bold-keyword paragraph under it. | One inline error notice with Retry (restyled tokens, 12px). Stop/Reset/Update as a `GlassButtonGroup`, with Reset as `tone=danger` behind a `GlassDialog` confirm. |
| `bots.$agentId.memory.tsx` | `/bots/:id/memory` | C | Conditional redirect. Otherwise: description, a link line, an "App sources" heading with "+ Add source" plus a dot-grid empty with a second "+ Add source" button (duplicate CTA). | One CTA (keep it in the empty state when empty, in the header otherwise). Rows restyled. Shimmer. |
| `bots.$agentId.reach.tsx` | `/bots/:id/reach` | C | Dot-grid "No destinations connected", then 3 disabled-looking rows (Link Slack/Teams/phone) with "Not set up yet" text but no disabled styling. | Rows that can't act get muted media and a `GlassBadge`-style "Admin needed" pill. Empty becomes one quiet line. |
| `bots.$agentId.responsibilities.tsx` | → `/bots/:id/routines` | C | Redirect only. | n/a. |
| `bots.$agentId.routines.tsx` | `/bots/:id/routines` | C | Header "+ New routine" plus a dot-grid empty with another "+ New routine" (duplicate). | Single tinted `GlassButton sm` in the header. Empty state without a second button (or vice versa). |
| `bots.$agentId.setup.tsx` | `/bots/:id/setup` | C | Identity rows (Name/Title/What it does/Visibility/Isolated/System owned) with values as faint right-aligned text. Separators run nearly full-width. "Built in" single card. Mobile: 3-line rows. | Settings-row pattern kept. Values as muted text plus chevron. Edit dialogs become `GlassDialog` with `GlassInput`. Handoff panel in a glass drawer. |
| `bots.$agentId.sharing.tsx` | `/bots/:id/sharing` | C | One dot-grid box "Not published to the team / It's public…": the empty state carries the only information. | A one-row `PageRows` stating visibility with a `GlassButton sm` "Publish". No empty box. |
| `bots.$agentId.skills.tsx` | `/bots/:id/skills` | C | Rows with a faint "Skill" label on the right (no affordance). | Label as a pill, or a kit `Checkbox`/`Switch` if it's a toggle. Rows restyled. |
| `responsibilities.tsx` | `/responsibilities` → `/routines` | C | Redirect only. | n/a. |
| `reachability.tsx` | `/reachability` → `/settings/notifications` | C | Redirect only. | n/a. |
| `connections.index.tsx` | `/connections` | F | "+ Add server" as an outline button. A large dot-grid "No apps yet" box. "Vault" row in a separate card. `Skeleton` for loading. 832 lines with several `border-b` uses. Mobile: the empty box is 130px tall. | Tinted `GlassButton sm` for Add server. App grid or rows with plugin logos on 32px tiles. `GlassSearch` once there are more than 8 apps. Shimmer rows. Quiet empty state. |
| `connections.new.tsx` | `/connections/new` | F | `PageCard` form: three label/description/input stacks, small `h-8` inputs, Cancel + solid "Add server". Dark: the inputs nearly vanish (`bg-input` close to the card). | `GlassInput` (with `clearable` and `GlassInputError` for URL validation). Footer: ghost Cancel plus a `GlassActionButton` "Add server" (Adding… → Added) passing the real promise. |
| `connections.$key.tsx` | `/connections/:key` | F | (code) 767 lines over `manage/plugin-page` (1829 lines), `identity-connection-page` and `routines-connection-page`. `PageShell`/`PageRows`/`PageEmpty`, `Switch`, `Select`, `Dialog` for grants. | Restyled rows. Grants use kit `Switch`/`Checkbox`. Grant editors become `GlassDialog`. Account rows' overflow becomes `GlassDropdownMenu`. Disconnect becomes a `tone=danger` + `GlassDialog` confirm. |
| `connections.$key_.bots.$agentId.tsx`, `connections.$key_.tools.$tool.tsx` | legacy deep links | F | Redirects only. | n/a. |
| `connections.browse.arcade.tsx`, `connections.browse.composio.tsx` | `/connections/browse/*` | F | `broker-directory-page` redirected to `/connections` in capture (broker off). (code) Directory list. | Directory as a `GlassSearch` plus a logo-tile grid. Connect is a `GlassButton sm` per tile. |
| `browser.tsx` | `/browser` | F | "Teach a Bot". The error is bare red text under the title (no notice). "Your recordings" with a right-aligned "See what your Bots learned" as plain text with no link affordance. Single-line dot-grid empty. | Error becomes an inline notice with Retry. Record becomes a tinted `GlassButton` (the bold action). Recordings in rows. Link becomes a ghost `GlassButton sm` with a chevron. |
| `routines.tsx` | `/routines` | F | Header "+ New routine" plus a dot-grid empty with a duplicate "+ New routine". A separate "Check-ins from all your Bots" Switch card. Mobile: the description truncates with "…". | One CTA. Routines list rows. `SegmentedTabs` (Schedules / Goals / Check-ins) if all three list here. Check-ins Switch becomes the kit `Switch`. |
| `routines_.new.tsx` | `/routines/new` | F | Long form in two `PageCard`s. `Select`s with bordered `h-8` triggers. Textarea. Weekday select plus a native-looking time input "09:00 AM". Small labels with grey help text. | `GlassSelect` for Bot / It should / Starts. `GlassDateReel mode="time"` for the time. `GlassInput` and a plain textarea restyled. Submit as `GlassActionButton`. |
| `routines_.schedules.$routineId.tsx` | `/routines/schedules/:id` | F | (code) `routine-page.tsx` 559 lines: `PageShell`, rows, `LoadingRows`, `Dialog`, `Switch`. | Rows restyled. Pause is a kit `Switch`. Run now is a `GlassActionButton`. Delete is a danger confirm in `GlassDialog`. Shimmer. |
| `routines_.goals.$goalId.tsx` | `/routines/goals/:id` | F (route) / C (`responsibilities/goal-page`) | (code) `goal-page.tsx` 698 lines: `PageCard`, `LoadingRows`, `Dialog`, `Textarea`. | Same as above. Progress or history as a 12px inset card. |
| `routines_.check-ins.$checkInId.tsx` | `/routines/check-ins/:id` | F (route) / B (`suggestions/check-in-page`) | (code) 344 lines: `PageRows`, `Select`, `Switch`, `Dialog`. | `GlassSelect` for frequency. Kit `Switch`. |
| `skills.tsx` | `/skills` | F | "Your skills" shows a dot-grid box containing an error sentence ("Couldn't read your Skills from the backend…"): an error disguised as an empty state. "Who else's Bots use your skills" is a single-choice list built as rows with a check and dimmed icons. Workspace skills rows. | Error becomes an inline notice. Single choice becomes a `GlassMenu` radio, or `SegmentedTabs` (Only mine / Everyone / Chosen). "+ New skill" as a tinted `GlassButton sm`. |
| `skills_.new.tsx` | `/skills/new` (personal only) | F | Redirected in capture (team edition). (code) `new-skill-page` 60 lines, `PageShell` form. | `PageCard` restyled. `GlassInput` for the name. Textarea restyled. `GlassActionButton` "Save skill". |
| `skills_.$slug.tsx` | `/skills/:slug` | F | (code) `manage/skill-page` 275 lines: rows, `PageEmpty`, `Switch`, `Dialog`, `toast`. | Restyled rows. Kit `Switch`. `GlassDialog` for edit and delete. `GlassToaster` toasts. |
| `memory.tsx` | `/memory` | F | Description, a "Your memories" heading with "+ Remember a fact", and a dot-grid "No memories yet / Add one with Remember a fact." (copy repeats the CTA, against the screen-layout rule). | Remember-a-fact as a `GlassDialog` with `GlassInput`. Memories rows with an overflow `GlassDropdownMenu`. Empty copy without the CTA echo. |
| `capabilities.index.tsx`, `capabilities.memory.tsx`, `capabilities.skills.tsx` | `/capabilities*` → `/skills`, `/memory` | F | Redirects only. | n/a. |

#### Cross-cutting findings

- **The glass doesn't exist yet.** `components/liquid/*` and `components/liquid-glass` have 0 importers. `liquid.css` utilities (`.glass-pane`, `.glass-backdrop`, `.glass-shimmer-bar`) are unused. `backdrop-blur*` appears in only 10 places, all dialog and sheet overlays.
- **Nothing for glass to bend.** Every surface is flat: `#ededf5` / `#f9f9fb` / `#fff` light, `#0d0b13` / `#13101b` / `#1a1624` dark. `.glass-backdrop` must land on the shell (A) before any clear glass control goes in. Otherwise clear glass reads as grey pills (kit's "give clear glass something to bend").
- **Dark mode tiers are too close.** The sidebar, panel and card are about 3% lightness apart, and `PageRows`/`PageCard` set `dark:border-transparent`, so cards are almost invisible (bots, setup, connections). The active sidebar row is also nearly invisible in dark. Glass panes need the dark top highlight and hairline from `.dark .glass-pane`.
- **Empty is the dominant visual and is overloaded.** `<PageEmpty>` appears 79 times, plus 14 raw `<Empty>`. Each is a bordered box with a dot-grid pattern and the same weight as data. It is also used for errors (`skills.tsx` "Couldn't read…", `bots.$agentId.computer` "Couldn't load the list") and for plain status (`sharing`). The sidebar's empty list is `min-h-[40dvh]` dashed.
- **Duplicate CTAs.** The header action and the empty-state action repeat on routines, bot routines, bot memory and bots ("New Bot" link in prose). Kill one per view to satisfy "one bold action".
- **Error patterns vary.** `role="alert"` appears 313 times and `text-destructive` 362 times. Errors show up as bare red text (browser, home, `bot.tsx`, channel `p-8`), as pink alert boxes (computer), as dashed red-border boxes (home Explore Bots), or as `PageEmpty`. There are only 3 `toast.` calls in the app. One inline-notice component with Retry is needed (A or E `components/states`).
- **Loading patterns vary.** 29 `<Skeleton>` (grey `animate-pulse`), 5 `<LoadingRows>`, 9 `animate-spin`. Many routes render nothing while pending. Target: layout-matched `ShimmerBar` rows inside the restyled `PageRows`, as a default.
- **Typography is dominated by `text-sm`** (720) and `text-xs` (333), with `text-base` at 17 and `text-2xl` at 10. There are 13 arbitrary sizes (`text-[10px]` ×18, `[11px]` ×14, `[13px]` ×14, `[12px]` ×12, plus 23/25/30/34px one-offs) and `text-[0.8rem]` in Button `sm`. Desktop page body is 12–13px and descriptions look tiny at 1440. Consider bumping row descriptions to `text-sm` and titles to `text-[15px]`.
- **Radii are not on one scale.** `rounded-full` ×146, `rounded-lg` ×75, `rounded-md` ×71, `rounded-xl` ×36, bare `rounded` ×28, `rounded-2xl` ×13, `rounded-sm` ×12, `rounded-[3px]` ×7, `rounded-[min(var(--radius-md),12px)]`. The liquid scale wants 14 (pane), 16 (outer), 12 (inset card), 8–10 (rows and inputs), full (pills). Map `--radius` tokens to it instead of per-call literals.
- **Straight dividers break the "curved splits" law.** `border-b` ×55, `border-t` ×24, `border-l` ×12, `divide-y` ×3. The worst offenders: the conversation headers (`channel/$channelId`, `group/$channelId`, `start.$startId`, `bot.tsx`), both banners, the `DetailPanel` `border-l`, and `channel/new`'s "To:" row.
- **Shadows are ad hoc.** `shadow-lg` ×15, `shadow-sm` ×10, `shadow-md` ×6, `shadow-xs` ×5, plus a skin's `shadow-openduet` and `shadow-black`. Replace them with the two `.glass-pane` elevations.
- **Palette literals.** 229 raw palette classes (`text-amber-600` ×43, `text-amber-500` ×35, `text-emerald-*` ×36+, `bg-emerald-500` ×15, `text-blue-*`) and 20 hex literals in tsx. Status colours need `--warning`/`--success` tokens (only `--success` exists per the design skill) so skins and dark stay right. `segmented-tabs.tsx` itself uses `bg-white/90` and `rgba(...)`.
- **Spacing is mostly on-scale.** Dominated by `gap-2` (220) and `gap-3` (116). `gap-1.5` (79) and `gap-0.5` (24) are fine. `space-y-*` is rare. Widths drift from the `prose`/`wide` rule: `max-w-2xl` ×20, `max-w-xl` ×9, `max-w-md` ×10, `max-w-[760px]` ×3 (chat and home use `max-w-2xl`, config uses `max-w-3xl`).
- **Mobile navigation is weak.** Below 768px the sidebar becomes an 18rem Sheet behind one icon, with no tab bar and no visible new-chat button. The toggle takes a whole 56px row. The self-host banner wraps to 2 lines. Content starts at about 120–200px. `useIsMobile` has only 4 uses. There are no `md:hidden`/`max-md:` variants: mobile is just the desktop layout narrowed. The channel/new Bot picker overflows at 390px dark.
- **Control sizes are below the glass rhythm.** Button `default` is h-8, `sm` h-7, `xs` h-6. Selects and inputs are about h-8 with `text-[0.8rem]`. The kit wants 32px (top bars), 40px (action rows) and 48px (select and search rows). Expect row heights to grow where `GlassSelect`/`GlassSearch` land (48px), so `PageRows` `min-h-14` holds.
- **Toggles are plain.** `<Switch>` has 37 importers (primitive). The kit `Switch` is canvas-drawn and must be keyed on `useGlassTheme()`, so a `components/liquid` wrapper (`RowSwitch`) is needed to avoid 37 keyed call sites.
- **Bug found in passing:** `app-sidebar.tsx:579` has the class `trackint-tight` (a typo for `tracking-tight`). `bot.tsx` loading and error use `h-screen` inside the inset panel, so they overflow the rounded frame. `__root` notFound silently redirects home.

#### shadcn primitive inventory (`components/ui/*`)

Importer counts are files importing `@/components/ui/<name>` across `src` (excluding the file itself).

| Primitive | Importers | Replace / restyle with |
|---|---|---|
| `button` | 165 | Keep as the base and restyle via tokens (radius 10, h-8/h-10). Primary page actions become `GlassButton material="tinted"` (one per view). Icon-only buttons become `GlassIconButton`. Async submits become `GlassActionButton`. |
| `item` | 107 | Keep, restyle via tokens (row radius 8–10 inside a 12px `PageRows`, media tile 32px `rounded-[10px]`). |
| `separator` | 85 | Keep inside `PageRows` (inset, allowed). Ban full-width uses between sections; replace them with spacing. |
| `dialog` | 51 | `GlassDialog` (`glass-dialog`) for confirms, renames and short forms. Keep `ui/dialog` restyled (`.glass-pane` content, 16px radius) for large forms. Add a `components/liquid` `ConfirmDialog` wrapper. |
| `input` | 44 | `GlassInput` for short single fields (name, URL, code). Otherwise keep, restyle via tokens (h-10, radius 10). |
| `switch` | 37 | Kit `controls/Switch` through a theme-keyed wrapper in `components/liquid`. |
| `field` | 30 | Keep (layout and labels). Pair with UI SDK `Field` when the inner control is `GlassInput`. |
| `select` | 18 | `GlassSelect` (`glass-select`, 48px). Keep `ui/select` restyled only inside dense tables. |
| `textarea` | 18 | Keep, restyle via tokens (radius 12, `bg-card/80`). The kit has no textarea. |
| `dropdown-menu` | 10 | `GlassDropdownMenu` for short action menus. `GlassMenu` where there are checkable, radio or sub items (user menu). |
| `input-group` | 10 | Search uses become `GlassSearch`. Other uses keep, restyled via tokens. |
| `sidebar` | 8 | Keep (structure). Restyle: plain over the backdrop, inset becomes `.glass-pane`, mobile Sheet reads `--sidebar-width-mobile`. |
| `tooltip` | 8 | Keep, restyle via tokens (`bg-popover/90` + blur, radius 8). |
| `skeleton` | 9 | Replace with `ShimmerBar` (`components/liquid/shimmer`), then delete. |
| `toast` | 6 | `GlassToaster` + `toast()` from `glass-toast`. Delete `ui/toast` in the same change. |
| `checkbox` | 5 | Kit `controls/Checkbox` (theme-keyed wrapper). |
| `empty` | 5 | Keep, restyle via tokens: borderless, tonal `bg-muted/40`, 12px radius, no dot pattern on errors. |
| `label` | 5 | Keep. |
| `sheet` | 5 | Keep for the mobile sidebar and drawers. Restyle content as `.glass-pane` with 14px radius, full-bleed on mobile. |
| `popover` | 4 | `GlassPopover` (`glass-popover`) for small "more about this control" popovers. Keep the restyled primitive for complex content. |
| `context-menu` | 3 | `GlassMenu` (right-click has no kit equivalent; keep the primitive restyled if a true context menu is required). |
| `bubble` | 2 | Keep, restyle via tokens (chat; B). User bubble `bg-muted` at 16px radius. |
| `combobox` | 2 | `GlassSearch` (single layer) or keep restyled. |
| `live-waveform` | 2 | Keep (canvas). Colour from tokens. |
| `message`, `message-scroller` | 2, 2 | Keep (chat structure). Replace the scroller's edge rule with a fade mask. |
| `questionnaire` | 1 | Keep. Options become kit `Checkbox`, or `GlassAccordion variant="tiles"` for step-through. |
| `table` | 1 | Keep, restyle via tokens (plain, per kit: tables are not glass). |
| `tabs` | 1 | `SegmentedTabs` (`components/liquid`, travelling lens). Delete `ui/tabs` once its one importer moves. |
| `carousel` | 0 | Dead: delete. (`GlassCarousel` is not installed.) |

### 4.2 Admin, settings, auth, onboarding and system states

### Audit 2: Admin, Settings, auth, onboarding, system states

Scope: `app/src/routes/_authed/admin/**` (area D), `app/src/routes/_authed/settings/**`, `routes/sign.tsx`, `_authed/sign-in/**`, `_authed/onboarding.tsx`, `_authed/desktop-return.tsx` (area E), and the app-wide system states (E builds `components/states/**`; A wires them).
Sources: BEFORE screenshots in `/root/liquid-ui-work/screens/before/` (desktop 1440x900 + mobile 390x844, light/dark), route and component code on branch `liquid-ui`. Paths are relative to `app/src` unless noted.

Legend for target surface:
- **Kit**: refractive WebGL control from `components/liquid-glass` (GlassButton, Switch, GlassSelect, GlassInput, GlassDialog, GlassToaster, ...) or an OpenBot wrapper in `components/liquid` (SegmentedTabs, GlassIconButton, SurfacePane, Shimmer*).
- **Pane**: `.glass-pane` / `SurfacePane` (CSS frosted, 24px blur, 14px radius) over `.glass-backdrop`.
- **Tonal**: plain `--card`/`--muted` surface, no hard border (per "glass is not for everything").

Baseline observed on every PageShell screen (do not repeat per row): PageRows = `rounded-lg border bg-card` with 1px border + inset hairline separators; section heading `text-base font-medium` only slightly heavier than row title; PageEmpty = dashed border + dot-grid pattern; primary verb a solid black (light) / white (dark) button; dark mode inset panel edge nearly invisible, cards differ from page by ~3% luminance; mobile = sidebar hidden behind a top-left `SidebarTrigger` icon, content full width, row descriptions truncated with `…`. Nothing in scope uses `components/liquid` or the kit yet (0 imports).

#### Admin routes (area D)

| Route (file) | URL | Owner area | Current issues seen | Target liquid design |
|---|---|---|---|---|
| `admin/route.tsx` | `/admin/*` (layout) | D | See "Layouts". Role guard redirects non-admins to `/` silently (no forbidden state). | See "Layouts". Non-admin: render `states/forbidden` instead of silent redirect (or toast on redirect). |
| `admin/index.tsx` | `/admin` | D | Overview is a 9-section list of PageRows that duplicates the sidebar 1:1; single-row sections (Routines, Computer, Activity, Vault) waste 48px gaps + a heading each; long scroll (~1800px) for 15 links. Mobile dark: same list, ~6 screens tall. | Grid of small **Pane** tiles (2-col desktop, 1-col mobile), grouped under 4 headings (Bots & skills, Apps, Safety, Team) with GlassIconButton-style 32px icon tiles; tile = title + one-line status (e.g. "3 rules", "Needs setup"). Keep one tonal backdrop `.glass-backdrop` behind. |
| `admin/enterprise.tsx` | `/admin/enterprise` → `/admin` | D | Redirect only. | None (keep redirect). |
| `admin/proactive.tsx` (555 lines) | `/admin/proactive` ("Routines") | D | Switch + chevron row + Select ("Last 7 days") floated on section heading; metric row "Pings sent 0" looks like a setting row; dashed empty box with dot pattern below; dark: switch is white-on-black thumb, high-contrast vs muted page; 13 Dialog parts for daily-limit editor. | Settings card as **Tonal** PageRows (no border, 14px radius); kit `Switch` (theme-keyed); range picker → `SegmentedTabs` (7d/30d/90d) instead of Select; metrics as small **Pane** stat tiles in a row; limit editor → `GlassDialog` (short form) with `GlassInput`; empty → quiet PageEmpty (no dashed border). |
| `admin/skills.tsx` → `manage/skills-page` | `/admin/skills` | D | Plain list of rows title+desc+"1 of 2 Bots"+chevron, no icons (breaks ItemMedia rule, reads as paragraphs); mobile: "New skill" white pill fights title; descriptions wrap to 2 lines. | **Pane** list (main list pane, the one frosted surface on the page); row = 32px icon tile + title + count chip (pill, full radius); primary "New skill" = tinted `GlassButton size="sm"`; loading = layout-matched shimmer rows. |
| `admin/skills_.new.tsx` → `manage/new-skill-page` | `/admin/skills/new` | D | Form split into PageSections each in a bordered card; labels 12px bold above inputs; huge empty Instructions textarea with bordered box; save buttons below fold. | Fields in one **Tonal** card; Title/Command/One-liner → `GlassInput` (Field+FieldLabel, `GlassInputError` for command pattern); Instructions = plain `Textarea` in a 12px inset card; sticky bottom action bar (**Pane**, floating 14px) with Cancel (clear) + Save (tinted). |
| `admin/skills_.$slug.tsx` → `manage/skill-page` (not captured) | `/admin/skills/:slug` | D | Code: PageShell + backButton, PageSections with PageRows, Switch per Bot, delete Dialog, one of only 3 `toast.add` callers; errors as `text-destructive` paragraphs. | Same as list detail: header with GlassIconButton back; per-Bot toggles = kit `Switch`; delete → `GlassDialog` `createConfirm()` destructive; save feedback via GlassToaster. |
| `admin/learning.tsx` (851 lines) | `/admin/learning` | D | Only page with **native `<select>`** (2) and **native `type="checkbox"`** (OS-blue tick); "Loading Learning settings…" text; long helper paragraphs between fields; each Bot's participation is its own bordered card with a full-width select; black "Save Learning settings" floating right; 11 sections, 13 PageEmpty; very long scroll. | Split into `SegmentedTabs` (Participation / Review / Published); checkbox → kit `Switch` row; selects → `GlassSelect`; per-Bot rows inside one **Tonal** PageRows (Bot avatar + GlassSelect in ItemActions); container IDs → `GlassInput`; save → sticky **Pane** action bar; loading → shimmer. |
| `admin/plugins/index.tsx` → `manage/plugins-list-page` | `/admin/plugins` ("Apps") | D | Long directory list, letter-avatar tiles ("P", "E", "F") look unfinished; "Not added" status in grey text every row; Connected vs Explore sections same weight. | Connected = **Pane** list (primary); Explore = grid of small **Pane** cards (logo, name, one line, `GlassBadge`-free status pill) with search `GlassInput` on top; real logos or tonal monogram. |
| `admin/plugins/arcade.tsx` | `/admin/plugins/arcade` → `/admin/plugins` (when not configured) | D | Redirects when broker off; otherwise same broker-directory page as composio. | As composio. |
| `admin/plugins/composio.tsx` → `manage/broker-directory-page` | `/admin/plugins/composio` | D | Search input then a raw red paragraph error ("Connecting apps isn't set up... Set COMPOSIO_API_KEY") — env var in red, no icon, no action; search shown though disabled. | Not-configured → `states` inline notice (tonal card, warning icon, monospace env chip, "Setup guide" link) and hide search; configured → `GlassSearch`-style field + **Pane** grid. |
| `admin/plugins/$key.tsx` → `manage/plugin-page` (1829 lines; not captured) | `/admin/plugins/:key` | D | Code: 9 PageSections, 11 PageRows, 3 native-ish `Checkbox`, 4 Input, 2 Switch, Dialogs; densest screen in Admin; errors inline `text-destructive`. | Header **Pane** (logo, status, primary action); body split by `SegmentedTabs` (Setup / Tools / Bots / Activity); tool lists in **Tonal** PageRows with kit `Checkbox`/`Switch`; credentials → `GlassInput`. |
| `admin/plugins/$key_.bots.$agentId.tsx` → `manage/plugin-bot-page` (not captured) | `/admin/plugins/:key/bots/:agentId` | D | Code: 11 PageEmpty branches, Switch per tool, Dialog; back bar. | Tonal rows + kit `Switch`; empties merged into one quiet PageEmpty; back = GlassIconButton. |
| `admin/plugins/$key_.tools.$tool.tsx` → `manage/plugin-tool-page` (not captured) | `/admin/plugins/:key/tools/:tool` | D | Code: read-mostly detail, 5 PageEmpty, one Switch. | Single **Pane** detail card (schema/description in 12px inset code card); kit `Switch`. |
| `admin/components/index.tsx` | `/admin/components` ("UI components") | D | 2-col cards with noisy multicolour grain gradient previews (`components/settings/background`), tiny 6px illegible preview content, descriptions truncated with `…`; card border + inner preview border = double edges; status dot green tiny. Mobile: 1-col, very tall. | Cards become **Pane** cards (16px outer, 12px inner preview, concentric); preview background → `.glass-backdrop` wash (token-driven, not hex grain); status → pill; clamp to 2 lines; GlassCard only if motion behind. |
| `admin/components/$name.tsx` (574 lines; not captured) | `/admin/components/:name` | D | Code: 21 Dialog parts, Sheet, 4 Empty, 3 Switch, Textarea; per-Bot toggles in PageRows. | Preview on `.glass-backdrop` in a **Pane**; per-Bot → kit `Switch`; edit dialogs → `GlassDialog` (short) / Sheet drawer as **Pane** drawer (380–820px, full-bleed mobile). |
| `admin/playground.tsx` (493 lines) | `/admin/playground` | D | Own non-PageShell layout with full-width `border-b` header (straight rule); 5 stacked monospace textareas; preview card pure white in dark mode (glaring); "Saved here" box uses border-b/border-t dividers; Publish/Save draft disabled-grey; mobile: columns stack, preview below 1500px of editors. | Editor left in a **Tonal** card with `SegmentedTabs` (HTML / CSS / JS / Schema) instead of 4 stacked textareas; preview right as **Pane** over `.glass-backdrop` (dark-aware); top bar 32px kit controls, Publish = `GlassActionButton` (Publishing → Published); mobile: SegmentedTabs Edit / Preview. |
| `admin/computers.tsx` → `manage/computers-page` | `/admin/computers` | D | Error shown **twice**: pink banner "Couldn't load the computers" + dashed empty-box "Couldn't load the list"; "Needs OpenBot Desktop" also a dashed empty box; legend paragraph with bold verbs; hard-coded palette classes in computers-page. | One inline error notice (states) with Retry; lists as **Tonal** rows with status pill + `GlassButtonGroup` (Stop / Reset / Update) per row; tokens only. |
| `admin/approvals.tsx` → `approvals/team-settings` | `/admin/approvals` | D | Toggle rows mixed with chevron rows and Selects ("Members choose" x6 identical buttons) in one card; rows without description are 56px but look sparse; dark/light fine. | Team settings **Tonal** card with kit `Switch`; per-action policy → `GlassSelect` (3 options) or `SegmentedTabs size=sm` if ≤3 options; guidance row stays chevron → page. |
| `admin/approvals_.describe.tsx` | `/admin/approvals/describe` | D | Single card with label, long helper, small textarea, ghost "Write rules" button that looks disabled, Cancel/Save (disabled grey) bottom-right; mobile dark OK but cramped. | One **Pane** composer card (14px) styled like the chat composer: Textarea + `GlassActionButton` "Write rules" (pending → done); results as 12px inset cards; Save tinted. |
| `admin/approvals_.guidance.tsx` | `/admin/approvals/guidance` | D | Same form shell as describe; safety note with shield icon in same grey; "Check guidance" ghost; 6 Dialog parts for backtest. | As describe; safety note as tonal info inset; backtest result in `GlassDialog` or inline inset cards. |
| `admin/boundaries.tsx` | `/admin/boundaries` | D | Captured state is an error: lone red sentence "The boundary could not be read." under the header, no retry, no icon (mobile + desktop). Normal: PageRows of rules with Switch. | Error → states inline notice + Retry; list → **Pane** with kit `Switch` per rule, "Add rule" tinted GlassButton; empty → quiet PageEmpty with one action. |
| `admin/boundaries_.new.tsx` (426 lines) | `/admin/boundaries/new` | D | "Start from" template list of 5 rows, 4 share the same icon; after choice, 9 Field + Input/Textarea form. | Templates as 2-col **Pane** tiles (distinct icons); form inputs → `GlassInput`, CEL editor plain Textarea in inset card; save = `GlassSlideToConfirm`? No — reversible; use tinted GlassButton. |
| `admin/boundaries_.$index.tsx` (331 lines; not captured) | `/admin/boundaries/:index` | D | Code: 7 PageSections, rule preview + dry-run changes, 6 Dialog parts, Textarea. | Rule reading in **Pane**; dry-run diff as inset cards; delete via `GlassDialog` `createConfirm` destructive. |
| `admin/what-if.tsx` | `/admin/what-if` ("What would happen") | D | Ask bar = filled muted input with greyed "Ask" button (disabled look); chips row "Bot: Choose ▾" ×6 wraps to 2 lines; "Choose a Bot." helper floats; Check button grey-disabled; card has lots of empty space. | Ask bar → **Pane** composer (14px) with tinted send GlassIconButton; chips → `GlassButtonGroup` of popover triggers (`GlassPopover`/`GlassMenu` per dimension); result timeline as inset cards; Check = tinted GlassButton. |
| `admin/audit.tsx` → `manage/audit-page` | `/admin/audit` ("Activity") | D | Only `wide` page. Dense table with full-width hairline rows + `border-b` header (straight rules), checkbox column, monospace timestamps, "-" placeholders; filter chips row and search/filter/Refresh/Export on separate lines; mobile: chip row and table both scroll horizontally, columns cut ("Bot" truncated), Refresh/Export wrap to own line; "Recording and export" section below a long table. | Toolbar on one row: `GlassInput` search + `SegmentedTabs` (Everything / Computer / Blocked / Didn't happen / Nobody watching = 5) + `GlassButtonGroup` (Refresh, Export). Table stays **plain** (per rules) but rows separated by tonal zebra/hover, no hard rules; mobile → stacked event cards (When · What · Decision) instead of table. Recording settings → own `SegmentedTabs` tab. |
| `admin/credentials.tsx` → `manage/credentials-page` | `/admin/credentials` ("Vault") | D | "Add credential" text-link button in header vs black solid button on Identity providers (inconsistent primary); empty dashed box with duplicate Add button. | Primary = tinted `GlassButton size=sm` in header; list **Pane**; empty quiet with the one action (drop header duplicate when empty). |
| `admin/credentials_.new.tsx` → `manage/new-credential-page` | `/admin/credentials/new` | D | 2 full-width Selects + secret Input in a card; dark mode: white Save button is the brightest thing on screen. | Type/Provider → `GlassSelect`; Secret → `GlassInput` (password, clearable); card **Tonal**; Save tinted (token `--primary`), not inverted white. |
| `admin/people.tsx` | `/admin/people` | D | Search input full width; row has "Stop computers" outline + "Remove" pink ghost + **unlabelled Switch** (admin role) jammed in ItemActions; "Show more" text button. | Row actions → `GlassDropdownMenu` (Stop computers, Remove destructive) + labelled role `Switch` or `GlassSelect` (Member/Admin); list **Pane**; search `GlassInput`; pagination shimmer rows. |
| `admin/permissions.tsx` → `admin/controls/capabilities-section` | `/admin/permissions` | D | 11+ identical toggle rows all with the same toggle icon (no scannability); all-on black switches form a heavy right column; no grouping. | Group into 3 **Tonal** cards (Computers, Sharing, Bots) with distinct icons; kit `Switch` (theme-keyed); role overrides via `GlassPopover` from row. |
| `admin/permissions_.describe.tsx` | `/admin/permissions/describe` | D | Same describe-form shell as approvals describe. | Same **Pane** composer pattern as approvals describe. |
| `admin/identity-providers.tsx` (351 lines) | `/admin/identity-providers` | D | Black solid "Add a provider" header button + duplicate outline one in empty box; SCIM row shows "Off" as plain text next to a Switch row (mixed metaphors); env-var names inline in grey prose; add form in Dialog with 6 Inputs + Textarea (XML metadata). | Header tinted GlassButton; SSO/SCIM rows with kit `Switch` / status pill; add flow → **Pane** drawer (form too long for GlassDialog) with `GlassInput` and `SegmentedTabs` (SAML / OIDC). |
| `admin/providers.tsx` → `admin/controls/model-sections` | `/admin/providers` | D | Read-only info rows look like settings rows (no chevron, no control); "1 models" copy bug; usage empty as dashed box. Dark: fine. | Provider = **Pane** hero card (provider, default model, health pill); model list **Tonal** rows; usage → small chart in **Pane** or quiet empty. |

#### Settings, auth, onboarding (area E)

| Route (file) | URL | Owner area | Current issues seen | Target liquid design |
|---|---|---|---|---|
| `settings/route.tsx` | `/settings/*` (layout) | E | See "Layouts". | See "Layouts". |
| `settings/_personal.tsx` | (pathless guard) | E | Guard only; team edition redirects personal pages to `/settings` (captures of `/settings/activity`, `/settings/vault/new`, `/settings/skills/new` all landed on General). | No UI. Keep; ensure redirect target shows a toast or nothing (currently silent). |
| `settings/index.tsx` | `/settings` ("General") | E | Row chevrons open dialogs for Name/Standing instructions; Appearance card mixes Switch + Select ("OpenBot" skin) + a separate card for message-list emphasis with an inline preview bubble; keyboard shortcuts as kbd chips; mobile: Skin description truncated "Every…", label "Message list emphasis" wraps 2 lines beside a wide Select. Dark: switch thumb white on black, very loud. | Appearance → **Pane** card: Dark theme → `SegmentedTabs` (Light / Dark / System) instead of a switch; Skin → `GlassSelect` (or visual swatch tiles); preview bubble on `.glass-backdrop`. Name/instructions → `GlassDialog` with `GlassInput` / Textarea. Shortcuts plain Tonal rows. Mobile: put controls in ItemFooter (own line) to stop truncation. |
| `settings/notifications.tsx` | `/settings/notifications` | E | Three stacked dashed empty boxes (Where updates go / devices / deliveries) — page is 100% empty states with dot patterns, heavy and noisy. | One quiet **Tonal** card per section, empties as one-line rows ("No devices yet" + secondary text), not big boxes; channel routing rows with kit `Switch`; "How to set them up" = clear GlassButton. |
| `settings/vault.tsx` → `vault/vault-page` | `/settings/vault` | E | Captured error: red sentence "Couldn't load your saved logins. Reload the page." alone (mobile dark), no retry button. | states inline notice + Retry; list **Pane**; add = tinted GlassButton; reveal/delete via `GlassDropdownMenu`. |
| `settings/_personal/vault_.new.tsx` → `manage/new-credential-page` | `/settings/vault/new` (personal only) | E | Same as admin credentials new (team edition redirects). | Same as `admin/credentials_.new`. |
| `settings/passwords.tsx` | `/settings/passwords` → `/settings/vault` | E | Redirect only. | None. |
| `settings/credentials.tsx` | `/settings/credentials` → `/settings/vault` | E | Redirect only. | None. |
| `settings/credentials_.new.tsx` | `/settings/credentials/new` → vault/new or vault | E | Redirect only. | None. |
| `settings/computer.tsx` → `settings/this-computer-sections`, `manage/computers-page` | `/settings/computer` | E | "What the Recorder collects": 120-word grey paragraph + 6 descriptive rows with 3–4-line descriptions (dense, reads as legal text); sections anchored by hash. | Recorder disclosure → `GlassAccordion` (`variant="tiles"`) so each item opens on demand; This browser / computers rows **Tonal** with kit `Switch`; anchor nav via `SegmentedTabs` (This computer / Browsers / Recorder). |
| `settings/browsers.tsx` | `/settings/browsers` → `/settings/computer#browsers` | E | Redirect only. | None. |
| `settings/this-computer.tsx` | `/settings/this-computer` → `/settings/computer#…` | E | Redirect only. | None. |
| `settings/approvals.tsx` → `approvals/settings`, `settings/team-bot-consents` | `/settings/approvals` | E | Floating link sentence "Team settings ... are in Admin → Approvals" with no container; long paragraph intro; dashed empty "No rules yet" box immediately followed by an "Add a rule" chevron row (duplicate CTA, two shapes); Select "Ask every time". | Admin link → tonal info inset; toggles kit `Switch`; commands policy `GlassSelect`; rules list **Pane** with "Add rule" as the empty state's single action (remove the extra row). |
| `settings/setup.tsx` → `setup/setup-checklist` | `/settings/setup` (personal; team redirects to `/settings`) | E | Status pills ("Ready" green, "Needs setup" red/amber) use hard-coded palette classes; env vars as code chips inline in prose; "Check again" bare text button below card; dark OK. | **Pane** checklist with progress `ShimmerBar`-style meter on top; status pills on `--success`/`--destructive` tokens; per item `GlassAccordion` for instructions; "Check again" = `GlassActionButton` (Checking → Up to date). |
| `settings/components-gallery/index.tsx` | `/settings/components-gallery` | E | Same grain-gradient preview cards as admin components (shared `settings/background`); 4 Empty usages. | As `admin/components/index` (shared Pane card). |
| `settings/components-gallery/$name.tsx` (not captured) | `/settings/components-gallery/:name` | E | Code: PageShell + preview + PageRows. | Preview **Pane** on `.glass-backdrop`; rows Tonal. |
| `settings/learning.tsx` | `/settings/learning` → `/skills` | E | Redirect only. | None. |
| `settings/memory.tsx` | `/settings/memory` → `/memory` | E | Redirect only. | None. |
| `settings/skills.tsx` | `/settings/skills` → `/skills` | E | Redirect only. | None. |
| `settings/_personal/skills_.new.tsx` | `/settings/skills/new` → `/skills/new` | E | Redirect only. | None. |
| `settings/_personal/skills_.$slug.tsx` | `/settings/skills/:slug` → `/skills/:slug` | E | Redirect only. | None. |
| `settings/_personal/plugins.$.tsx` | `/settings/plugins/*` → personal apps address | E | Redirect only. | None. |
| `settings/_personal/activity.tsx` → `manage/audit-page` | `/settings/activity` (personal) | E | Same audit table as admin (team edition redirects). | Same as `admin/audit` target (shared component, D owns audit-page in `components/manage`; coordinate). |
| `settings/connected-accounts/index.tsx` | `/settings/connected-accounts` → `/connections` | E | Redirect only. | None. |
| `settings/connected-accounts/$key.tsx` | `/settings/connected-accounts/:key` → `/connections/:key` | E | Redirect only. | None. |
| `sign.tsx` | `/sign` | E | Not captured (dev session redirects to `/`). Code: centered `max-w-82` column, AgentOrb 56px, h1, outline provider buttons `h-10` stacked, SSO email form commented out, errors as plain text; motion stagger entrance; `-mt-12` hack; flat `--background`, no backdrop. | Full-screen `.glass-backdrop`; centered **Pane** card (16px) with orb above; provider buttons → clear `GlassButton` (logo + label, 40px) stacked; SSO email → `GlassInput` + tinted GlassButton; errors inline notice; successful sign-in may use `sweepPage` (the app's one sweep). |
| `sign-in/$requestId.tsx` → `passwords/sign-in-form` | `/sign-in/:requestId` | E | Not captured. Code: PageShell (outside sidebar shell), 11 PageSections, 3 Inputs + Checkbox ("remember"), errors `text-destructive` x5. Bot asks the person to hand over a website login. | Focused **Pane** card on backdrop (like sign); fields `GlassInput` (password with reveal); remember → kit `Checkbox`; hand-over is deliberate → `GlassSlideToConfirm` "Slide to sign in" with the real promise. |
| `onboarding.tsx` (450 lines) → `onboarding/*` | `/onboarding` | E | Desktop: split 50/50, left form on flat `--background`, right preview with grey bordered card and orb; "Step 1 of 3 ▾" popover stepper; black Continue bottom-right far from content. Mobile dark: progress bars top, preview card stacked below switch (pushes Continue off flow), white pill Continue full width. Uses `border-b` in frame; hard-coded colours in illustration/organization flow. | Left = **Pane** content column over a full-bleed `.glass-backdrop`; right preview on the same backdrop with `GlassCard` (`live`) around the orb/composer; stepper → `SegmentedTabs`-like dots or GlassTabs; "Extra vigilant" kit `Switch`; Continue tinted `GlassButton`; final step "Open OpenBot" may use `GlassActionButton sweep`. Mobile: hide preview behind "See an example" accordion. |
| `desktop-return.tsx` → `desktop/desktop-return` | `/desktop-return` | E | Bare centred text + small black button on flat page; no brand, no orb; looks like an error page. | Centred **Pane** card on `.glass-backdrop` with AgentOrb, title, one tinted GlassButton; same shell as sign. |

#### Layouts

| Layout | Current desktop | Current mobile | Target |
|---|---|---|---|
| `admin/route.tsx` (D) + `components/admin/admin-sidebar.tsx`, `admin-sections.ts` | `SidebarShell` + 320px plain sidebar ("Back to app", Overview, 9 groups) + `SidebarInset` rounded panel with 1px border. 4 groups are a heading repeating its only item (Routines›Routines, Skills›Skills, Activity›Activity, Vault›Vault). At 900px tall the Team group (People, Permissions, Identity providers, **Providers**) is below the fold; sidebar scrolls. Active item = grey pill. Dark: inset panel border ~invisible. | Sidebar is an offcanvas `Sheet` behind a lone top-left icon (no title bar, no "Admin" label, no Back); content starts at 100px. | Sidebar plain (per rules: sidebars not glass) but regroup to 5 groups, drop single-item headings; active item = `--muted` pill 10px radius; inset panel → **Pane** (`.glass-pane`, 14px) over `.glass-backdrop`. Mobile: compact 32px top bar (GlassIconButton menu + page title + back), sheet = **Pane** drawer full-bleed; or a `GlassMenu` "Admin ▾" section switcher. A owns `layout/sidebar-shell`; D owns admin-sidebar. |
| `settings/route.tsx` (E) + `components/settings/settings-sidebar.tsx` | Same shell; 3 groups (You / Every Bot / OpenBot) — 7 items team edition; "Setup 4" count is bare right-aligned number. Fits fine. | Same lone icon trigger; no page context. | Same as admin; Setup count → pill badge (`--destructive` token if required item missing). Personal edition adds 5 items — check fold. |
| `settings/_personal.tsx` (E) | Pathless guard, renders `<Outlet/>`; no UI. Team edition silently redirects to `/settings`. | — | No layout change; consider toast "That page is under Admin" on redirect. |
| (context) `_authed.tsx`, `_app.tsx` (A) | Admin/Settings re-create the same SidebarShell as `_app`. | — | A provides one `.glass-backdrop` root + Pane inset to all three shells. |

#### System states (app-wide)

| State | Current pattern (file refs) | Target pattern |
|---|---|---|
| Route error | **No** `errorComponent` / `defaultErrorComponent` anywhere (`router.tsx` sets only `parseSearch`; `routes/__root.tsx` has none). A thrown loader/render error shows TanStack's default dev error box. Query errors are handled per screen: ~105 hand-written "Couldn't load …" strings, rendered as red `text-destructive` paragraphs (`admin/boundaries`, `settings/vault` screenshots), pink banners (`manage/computers-page`) or dashed PageEmpty with warning icon — sometimes two at once. | `components/states/route-error.tsx` (E) wired by A as `defaultErrorComponent` in `router.tsx`: **Pane** card centred in the inset, icon, openbot-copy title, Retry (`router.invalidate()`) + Back. Per-section query errors: one `states/inline-error` (tonal inset, icon, sentence, Retry GlassButton sm) replacing raw red text. |
| Not found | `__root.tsx:21` `notFoundComponent: () => <Navigate replace to="/" />` — silently bounces to home; per-entity misses handled ad hoc (`routines/routine-detail-missing.tsx`). | `states/not-found.tsx`: Pane card "This page doesn't exist" + "Go to OpenBot" GlassButton; route-level `notFound()` for missing ids uses the same component with entity wording. |
| Forbidden / offline | Admin guard `admin/route.tsx` redirects non-admins to `/` silently; no offline state. | `states/forbidden.tsx` and `states/offline.tsx` (Pane card, one action); offline banner as GlassToaster `warning` that persists. |
| Loading | No `pendingComponent`/`defaultPendingComponent`. Mixed: `components/layout/loading-rows.tsx` (Skeleton rows in PageRows, 6 users), `ui/skeleton` in 10 files, text "Loading Learning settings…" (`admin/learning.tsx:255`), "Loading…" (`admin/people.tsx:230`), "Loading this OpenBot's Bots and apps." (`admin/what-if.tsx:112`). `components/liquid/shimmer.tsx` (ShimmerBar/Text/Loading) unused in scope. | `LoadingRows` rebuilt on `ShimmerBar`/`ShimmerText` (A, layout-matched); each screen uses it instead of "Loading…" text; router `defaultPendingComponent` = PageShell-shaped shimmer with `defaultPendingMs` ~300. |
| Empty | `PageEmpty` (layout/page-parts, 123 uses / 29 files in scope): dashed border + dot-grid pattern, icon tile, title, sentence, optional action. `ui/empty` direct in 4 files (components index/gallery). Notifications page is three stacked empties. | Quiet empty: no dashed border/pattern; tonal inset 12px, small icon, one line + one action (openbot-liquid-design §4). Single-line variant for in-card "No devices yet". |
| Toast | `ui/toast.tsx` (Base UI toast, errors persist, WCAG note) mounted once in `__root.tsx:130`; only **5** call sites app-wide (`browser-bar`, `browser-nav-item`, `manage/skill-page`, `lib/models/run-model.ts`, `app-sidebar/use-sign-out.ts`). Saves elsewhere give no feedback or inline text. | Swap `<Toaster/>` for kit `GlassToaster` behind a wrapper in `components/liquid` (keep `lasting()` error rule, keep `toast` API shape so callers don't change); use for save confirmations + mutation errors app-wide. |
| Dialog | `ui/dialog` in 51 files (33 `<Dialog>` in scope / 27 files); settings-row pattern opens dialog for edits; `ui/sheet` (sidebar mobile, components/$name); destructive confirms are hand-built Dialogs; no AlertDialog primitive. | Short forms / renames / delete confirms → `GlassDialog` (`createConfirm()` for destructive); long forms → **Pane** drawer (Sheet restyled, 380–820px, full-bleed mobile). Delete ui/dialog usages per screen as replaced. |

#### Forms

Counts in scope (routes above + `components/{admin,audit,boundaries,learning,what-if,settings,setup,vault,passwords,notifications,onboarding,auth,desktop,manage,approvals}`):

| Control | Occurrences / files | Where notable | Target glass mapping |
|---|---|---|---|
| `Input` (ui/input) | 38 / 22 | people search, identity-providers (6), skills new, sign-in-form, plugin-page | `GlassInput` in `Field`/`FieldLabel`, `GlassInputError` per message; search fields → `GlassInput` with search icon `start` (or `GlassSearch` for audit ask bar). |
| `InputGroup` | 3 / 3 | what-if ask bar, audit ask bar | **Pane** composer (14px) + tinted GlassIconButton send. |
| `Textarea` | 10 / 10 | describe/guidance, boundaries, playground (5 code fields), identity metadata, skill instructions | No kit textarea: plain Textarea restyled (tonal fill, 10px radius, no hard border) inside a 12px inset card. |
| `Select` (ui/select) | 9 / 6 | approvals policies, proactive range, credentials type/provider, settings skin/emphasis | `GlassSelect` (clear glass; needs backdrop); 2–3 options in a row → `SegmentedTabs`. |
| Native `<select>` | 2 / 1 | `admin/learning.tsx` | `GlassSelect` (fixes the one OS-styled control). |
| `Switch` (ui/switch) | 30 / 24 | permissions (11+), approvals, boundaries, plugin pages, settings dark theme | Kit `controls/Switch` keyed on `useGlassTheme()`, via a `components/liquid` wrapper with `aria-label` support. Dark theme → `SegmentedTabs`. |
| `Checkbox` (ui/checkbox) | 5 / 3 | plugin-page tool lists, sign-in-form remember | Kit `controls/Checkbox`. |
| Native `type="checkbox"` | 1 / 1 | `admin/learning.tsx` | Kit `Switch` (it's an on/off setting). |
| `Combobox` | 0 in scope (2 app-wide: channel/new, model-picker) | — | n/a here; `GlassMenu`/`GlassSearch` if added. |
| Radio | 0 | — | — |
| `Field` | 37 / 15 | form pages | Keep UI SDK `Field`/`FieldLabel` around GlassInput. |
| `Popover` / `DropdownMenu` | 3 / 3, 5 / 4 | what-if chips, onboarding stepper, row menus | `GlassPopover` / `GlassDropdownMenu`. |
| Buttons | ui/button everywhere; primary = solid black/white | — | One tinted `GlassButton` per view; others clear glass or plain ghost; icon-only → `GlassIconButton`. |

#### Cross-cutting findings

- **Zero glass in scope today**: no route under admin/settings/auth imports `components/liquid` or `components/liquid-glass`; `.glass-backdrop` is not applied anywhere, so any clear glass dropped in will read as grey (A must land the backdrop on the inset first).
- **No error/not-found/pending infrastructure**: no `errorComponent`, `pendingComponent` or `defaultErrorComponent`; `notFoundComponent` is a silent `<Navigate to="/">`. All states are per-screen and inconsistent (red text, pink banner, dashed empty, sometimes two for one failure — `admin/computers`).
- **Errors lack recovery**: "Reload the page." copy with no Retry button (vault, computers, boundaries). Target: inline notice with Retry wired to `refetch()`.
- **Toast is nearly unused** (5 callers): most saves have no confirmation; migrating to GlassToaster is cheap but adoption needs a per-area sweep.
- **PageEmpty is overweight**: dashed border + dot grid on 123 call sites; pages like Notifications are all-empty and look like wireframes. Restyle once in `layout/page-parts` (A) and every screen benefits.
- **Primary action inconsistency**: header actions are text-link (Vault), solid black (Identity providers), white pill (Skills mobile), grey-disabled-looking (What-if Check, describe Save). Rule: one tinted GlassButton per view, disabled state visibly different from enabled.
- **Dark mode**: inset panel and PageRows borders nearly vanish; switches render white thumb on black (loudest element); white primary buttons and the white playground preview glare. Glass panes with tokenised tint fix the separation; switch must be the kit's.
- **Straight rules**: full-width `border-b` in playground header, audit table header, onboarding frame (9 occurrences / 4 files) and PageRows' hairline separators; replace with spacing/tonal splits (inset separators acceptable only inside a Pane).
- **Hard-coded palette**: 36 hex/`bg-zinc|red|green|amber-*` uses (audit-cells, what-if-result, setup-checklist, computers-page, onboarding illustration/organization-flow) — must move to tokens before skins/dark glass.
- **Icons don't carry meaning**: Permissions (all toggle icon), Boundaries templates (4 identical), Skills/Apps lists (no icon or letter monogram). Distinct icons are what makes glass rows scannable.
- **Mobile**: no top bar context (only a sidebar icon), descriptions truncated by inline controls (Skin, Message list emphasis), audit table/chips scroll sideways, onboarding preview pushes CTA down. Target: 32px top bar with title/back, controls to ItemFooter under 640px, cards instead of tables.
- **Long single pages**: learning (851 lines, 11 sections), plugin-page (1829 lines, 9 sections), proactive, computer — split with `SegmentedTabs` (2–5 siblings) rather than scrolling.
- **Admin overview duplicates the sidebar** and the sidebar has 4 single-item groups; Providers is below the fold at 900px. Regroup before adding glass.
- **Redirect stubs**: 15 route files in scope are pure redirects (no UI work) — 6 of the 22 settings captures landed on another page; plan should not assign visual work to them.
- **Shared components cross areas**: `components/manage/**` is A-owned per areas.md yet renders D's admin pages (skills, plugins, credentials, computers, audit) and E's personal pages — needs an explicit owner for the glass pass (suggest D for manage/*, with E reviewing personal variants).


---

## QA directives — mandatory

From the QA lead (15:00 and 15:30, 2026-12-16). These override anything softer above, including the earlier "keep the self-host banner" note. Every area ticks each one off in its round review file.

Bar: "obviously liquid, smooth and premium", not "clean and default".
1. Flat white cards on grey are NOT acceptable. The glass kit must be visibly in use on primary surfaces: GlassTabs (travelling lens) for every segmented/tab control, glass dialogs, glass popovers/menus/selects, glass cards and list rows with glass hover/press response, glass primary buttons, glass switches/checkboxes/sliders from the kit controls. Use A's primitives; if A hasn't shipped one yet, request it and build a thin local wrapper over the kit.
2. Remove ALL upstream CopilotKit sales/marketing: the "Self-host OpenBot for your organization. Book a call" banner (A), and any "Book a call"/sales-calendar flows in onboarding or elsewhere (E: onboarding.tsx has a Book a call calendar step — remove that step/CTA cleanly, keep onboarding working). This is Ari's fork.
3. Dialogs: strong scrim + real backdrop blur so content behind never bleeds through legibly; dialogs grow out of their trigger.
4. Rows: no status dots perched on icon corners; graceful truncation; title/meta hierarchy; grouped actions that don't crowd titles; on mobile, actions collapse into an overflow menu/action sheet, switches are labelled.
5. Screenshots must be of a healthy seeded preview. A 500/error screen or empty seed where data should exist is not a valid round.
6. Motion: every interactive element has press/hover feedback with consistent spring/easing from PLAN.md; no stutter; reduced-motion respected.
7. Polish checklist per screen: aligned baselines, consistent radii, 4/8 spacing rhythm, AA contrast on glass in both themes, no double borders, no orphan stock shadcn controls, mobile at 390px has no overflow or wrapped button soup.

### Dark mode gate (QA lead, 15:40)

Dark mode is an explicit pass/fail gate. For every screen in your area, in dark:
1. Contrast: WCAG AA (4.5:1 for body/secondary text, 3:1 for large text and UI component boundaries) — measure it, don't eyeball. Secondary text is currently too dim (e.g. bot role subtitles like "Research analyst", timestamps, meta lines, placeholders, sidebar section labels). Raise the muted-foreground tokens in dark (A owns tokens) and verify with a script (compute contrast of computed colours vs the effective background, accounting for glass translucency — sample the rendered pixels behind text in the screenshot if needed). Record measured ratios in your review file.
2. Glass on dark: edges, specular highlights and inner light must read correctly — no grey haze, no muddy blur, no glowing white rims, no invisible boundaries. Glass must still separate from the backdrop.
3. Focus rings: visible on every interactive element in dark and light (keyboard Tab through each screen in Playwright and screenshot focused states).
4. Include dark variants of states: hover, pressed, open menus/dialogs, empty/loading/error.
Final deliverables need at least two dark after-shots and one dark animation clip (e.g. dialog open or tab switch in dark) under docs/screenshots/after/.

A raised dark `--muted-foreground` to `oklch(0.76 …)`; measured ratios are in `reviews/A-round-3.md`.

A's side of these (what every area inherits by merging `liquid-ui-A`): see "A — Foundation & shell" in STATUS.md.

---

## 5. Tooling notes

- `tools/liquid/preview.sh <L>`: per-area loopback preview from `/root/liquid-wt/<L>` (override `LIQUID_WT`), env + pids + logs in `/root/liquid-ui-work/preview/areas/<L>/`. It starts the shared `liquid-preview` Postgres if down, creates `openbot_<l>`, migrates, starts intelligence-lite + server + Vite, and seeds on first run (`LIQUID_NO_SEED=1` skips). Area `stop` never stops the shared database. If a screen is blank on a fresh start (`/api/me` 500, Bun Postgres `ERR_POSTGRES_UNSUPPORTED_INTEGER_SIZE`), run `preview.sh <L> restart`.
- `tools/liquid/seed.ts`: preview-only (refuses anything but `127.0.0.1:4320` `openbot`/`openbot_*` and a loopback base URL), idempotent. Seeds 6 Bots (Atlas, Ledger, Nova, Sentinel, Harbor, Pulse), 6 one-to-one channels with 27 messages incl. tool calls/results, one group channel, memory, skills, routines, goals, 5 extra people, 4 approvals (1 pending), 3 connections on `.invalid` hosts, audit entries. Not seeded: tasks, real model replies (no model in the preview).
- `tools/liquid/shoot.ts`: see `tools/liquid/README.md`. Fills dynamic routes from live data; screenshots run with reduced motion for stable pixels (`--motion` turns it off). `--area <L>` shoots exactly that area's routes. Known noise: repeated `/api/browser` 404 console errors from the shell (A to fix or silence).
- `tools/liquid/motion.ts`: `--list` shows scenarios. Headless Chromium draws in software and paints only on change: compare runs before/after rather than against 60fps. No slider exists in the app yet (`slider-drag` skips); `chat-streaming` writes a real message into your area's DB.
- Add states/scenarios by appending to `STATES` (shoot.ts) / `SCENARIOS` (motion.ts); tooling files are shared — append-only edits, note them in STATUS.md.
