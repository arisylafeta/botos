# Area B (chat & conversation) — review round 3

Three passes in this round, all on the seeded preview (`http://127.0.0.1:4412`), every image opened:

- 59 shots: Home (rest, typed, `@` menu), the Atlas conversation (rest, loading shimmer, typed, `/` menu, Bot drawer, Delete dialog, Computer drawer), Ledger (approval card, option picked), Sentinel, the group (and its People dialog), `/channel/new` (empty, Bot picked), `/bot`, a conversation that does not exist. Desktop + mobile, light + dark.
- 40 more after the fixes below (the same screens that changed, plus the Terminal tab and a hovered tile).
- Motion: `tools/liquid/motion.ts` with this area's `scenarios-chat.ts` (13 scenarios, video + frames), the same 10 scenarios against the BEFORE build **in the same run** (`http://127.0.0.1:4452`, the tree at `9a9d634a^`), and a segment profiler of this area's own (`out/tools/perf.ts`: rAF frame times, `longtask` and `layout-shift` observers, reset per interaction).

## What the pixels said

| # | Screen | Finding | Severity | Status |
|---|---|---|---|---|
| 1 | Computer drawer | **Crash**: "cn is not defined" (an import missed in round 2; no typecheck had run between the edit and the shot). | blocker | fixed; typecheck now runs first in every batch |
| 2 | Home, `@` typed | The frosted composer broke the `@` menu: `backdrop-filter` on the form made it the containing block of the menu, which is `position: fixed` at the caret. The box drew a second, shrunken frame inside itself. | blocker | fixed: the frost is a `::before` layer under the content, the form only isolates |
| 3 | Home, `@` typed | Once it worked, the menu opened under the Bot tiles (the form's new stacking context trapped it) and was a flat white list. | high | fixed: the hero composer sits above the tiles; `@` and `/` menus are floats (hairline, highlight, float shadow, 8px rows), nearly solid so the tiles' names do not read through |
| 4 | Composer | `data-slot="composer-send"` / `composer-stop` had gone: the kit's `GlassButton` renders through a primitive that writes its own `data-slot`. Three skins and `skin-slots.test.tsx` name the button by it. | high | fixed: `GlassAction` (`components/channels/glass.tsx`) puts the kit's `GlassLayer` on a real `<button>` that keeps its attributes; the glass stays off under a non-default skin, which paints the button itself |
| 5 | Running steps | Round 1 had swapped `tool-line-running` for a sweeping shimmer. The class is a hook (`approval-carry-on-running`, `running-step-shimmer`, a skin) and the original calm breath was a recorded decision (a sweep "seemed to blink"). | high | fixed: restored on all nine lines |
| 6 | `/channel/new` | "To" had lost its colon; `skin-slots` reads "To:". The loading name of a conversation is "Conversation" (glossary), the test said "Channel". | medium | fixed: "To:" restored; the test follows the glossary |
| 7 | Conversation header (light) | Tinted glass controls on a mid-grey fill read as pressed. | medium | fixed: the card's own white, a touch lifted in dark |
| 8 | Conversation that does not exist | An empty 24px avatar slot before "Conversation". | low | fixed: no avatar room when the load failed |
| 9 | Delete dialog | Kit glass pane, Cancel then Delete; scrim dims the page; the pane rises from a faded, slightly smaller state (one intermediate frame at 6fps sampling, no jump, no layout shift). The solid answer is the kit's blue, the same as A's `useConfirm`. | info | kept, consistent with A |
| 10 | Group → People | A's `ui/dialog`: float surface, scrim. The page behind is dimmed but still legible (no blur on the scrim). | low | A's primitive; noted for A (directive 3) |
| 11 | Bot drawer | "WHAT IT DOES" is an uppercase eyebrow. It is `components/bot-profile` (C). | low | → C |
| 12 | Approval card | Lens surface, option rows with hover/selected fills, tinted glass answer whose words change with the pick. Shadow no longer clipped. | info | good |
| 13 | Computer drawer | Lens tabs; the strip says the problem in one row (two lines at most) with Take control beside it; the Terminal tab keeps its own stacked status. | info | good |
| 14 | Needs-you on the Computer button | No dot on the icon's corner any more: the whole control takes the warning tint; the mark keeps its name for screen readers (`computer-control-button.test.tsx`). | medium | fixed (directive 4) |

## Motion and performance

Headless Chromium here draws WebGL in software (SwiftShader) on a machine shared with five other previews, so every number is relative. BEFORE and AFTER were measured back to back in one process slot.

### First measurement (kit glass everywhere it had been put)

Segment profiler, desktop light unless said. fps is the median of rAF frame times; LT is long tasks, `>100` those over 100ms.

| Interaction | BEFORE fps / LT / >100 | AFTER fps / LT / >100 / max |
|---|---|---|
| Home: idle 2s | 59.9 / 0 / 0 | 59.9 / 0 / 0 |
| Home: type 40 characters | 59.9 / 0 / 0 | 59.9 (p5 3.2) / 31 / 31 / 442ms |
| Home: hover the Bot tiles | 59.9 / 0 / 0 | **5** / 53 / 48 / 585ms |
| Home: press a tile | 59.9 / 0 / 0 | **3.2** / 22 / 22 / 670ms |
| Thread: type 40 characters | 59.9 / 0 / 0 | 59.9 / 9 / 0 / 98ms |
| Thread: scroll the transcript | 59.9 / 0 / 0 | 59.9 / 6 / 3 / 146ms |
| Thread: hover the header controls | 59.9 / 0 / 0 | 20 / 33 / 6 / 213ms |
| Thread: open and close the Bot drawer | 59.9 / 0 / 0 | 15 / 41 / 9 / 210ms |
| Thread: open the Computer, switch tabs | 59.9 / 2 / 1 | 20 / 42 / 12 / 176ms |
| Approval: pick each option | 59.9 / 0 / 0 | 59.9 / 2 / 0 / 82ms |
| Phone Home: type 30 characters | 59.9 / 0 / 0 | 59.9 (p5 5) / 31 / 22 / 258ms |

CLS was 0 in every segment, before and after. With `prefers-reduced-motion: reduce` the AFTER build is back at 59.9fps everywhere (worst segment: 3 tasks over 100ms hovering the tiles): the kit freezes its glass.

Reading: idle costs nothing, but any kit glass that animates is drawn again on every frame by a software shader, and **clear glass the size of a card also pictures its backdrop** to do it. The two Home tiles were the bulk of it (hover at 5fps), and typing beside them was slow because the backdrop they pictured (the hero, composer included) changed with every key.

### What changed because of it

- **Bot tiles are still glass.** `GlassTileLayer` draws the kit's clear glass once (`swell={false}`), keeps the real refraction of the wash, and answers the pointer in CSS (a light that fades in, `liquid-press` under the press). They picture a block of their own (`.chat-tiles` with its own two fields of colour) so nothing typed in the composer is in the picture.
- **Header controls are tinted glass**, not clear: the panel behind them is one flat colour (the kit's own rule: nothing to bend), and tinted glass pictures nothing.
- Small glass keeps the kit's motion: the send button, the header controls, the approval answer, the lens of the Computer tabs, the Delete pane.

Re-measured in round 4.

### `motion.ts` scenarios (first measurement, for the record)

| Scenario | BEFORE fps50 / LT / max | AFTER fps50 / LT / max |
|---|---|---|
| chat-home-type | 59.9 / 0 / 0 | 59.5 / 65 / 249 |
| chat-header-drawer | 29.9 / 6 / 464 | 30 / 9 / 277 |
| chat-transcript-scroll | 30 / 2 / 299 | 59.5 / 7 / 226 |
| chat-decision-options | 30 / 3 / 829 | 30 / 13 / 272 |
| chat-tool-disclosure | 29.9 / 4 / 458 | 30 / 4 / 194 |
| chat-recipient-picker | 59.9 / 6 / 353 | 59.9 / 7 / 2252 (a dev-server module load) |
| chat-route-switch | 59.9 / 14 / 390 | 59.9 / 27 / 247 |
| chat-group-type | 59.9 / 0 / 0 | 59.9 / 6 / 146 (CLS 0.078, see round 4) |
| chat-bot-screen | 59.9 / 2 / 72 | 59.9 / 5 / 2152 (a dev-server module load) |
| chat-glass-dialog | new | 29.9 / 3 / 442 |
| chat-computer-tabs | new | 29.9 / 9 / 151 |
| chat-home-tiles | new | 8.6 / 42 / 253 |

## QA directives (delta from round 2)

1. Kit glass in use: tiles (still), send / stop / call, approval answer, Computer tabs lens, Delete pane, header controls (tinted). ✔
2. No sales copy in this area's files. ✔
3. Dialogs: Delete on the kit pane with a dim; form dialogs on A's `ui/dialog`. ✔ (scrim blur is A's)
4. Rows: corner dot removed (finding 14). ✔
5. Healthy seeded preview; one crash of this area's own making found and fixed in this round (finding 1). ✔
6. Motion: measured; the costly glass was changed. → re-measure in round 4
7. Polish: findings above.

## Checks

- Typecheck: green (run inside the batch, before the shots).
- Targeted tests (11 files, 71 tests): all pass. (`conversation-actions`, `computer-panel-follow`, `computer-panel-status`, `composer-collapse`, `skin-slots`, `approval-carry-on-running`, `computer-control-button`, `running-step-shimmer`, `composer-attachments-ui`, `composer-paste`, `starter-tour-route`.)
- Biome on this area's files: green.
- Console: `/api/browser` 404 (shell) and `/api/computers/<id>/control` 404 (no Computer service in the preview). Nothing from this area once finding 1 was fixed.
