# Area B (chat & conversation) — review round 4

Final pass. 62 shots on the seeded preview (the round-3 list again, desktop + mobile, light + dark), every image opened; clips cut to the interaction and read as contact sheets (5 to 6 frames a second); the segment profiler against BEFORE and AFTER back to back, then AFTER with `prefers-reduced-motion: reduce`.

## The one design change of this round: Bot tiles are CSS glass

Round 3 left the Home tiles as still kit glass. Re-measured, typing on Home was still slow (59.9fps median but p5 7.5, 29 long tasks, 26 over 100ms; the phone the same), while typing in a conversation was fine. The cause is in the kit's engine, not in how it was used: it listens for `keydown` / `keyup` on the window and wakes **every** piece of its glass on each one (`engine.ts`, the key-light handlers). Two clear tiles 330×64 beside a text box are redrawn by a software shader twice per character.

So the tiles are `.chat-tile` (`components/channels/chat-liquid.css`): the card's tone at part strength over the tiles' own wash, a bright top edge, a rim of light, a shadow that carries the accent, a light that fades in under the pointer, `liquid-press` under the press. No blur (a blur of a smooth field of colour looks the same) and nothing that redraws.

Kit glass stays where it is small and is the thing touched: the composer's send / stop / call (`GlassAction`), the conversation header's controls (tinted `GlassIconButton`), the approval card's answer (`PrimaryButton`), the Computer's Screen / Terminal lens (`SegmentedTabs`), the Delete pane (`GlassDialog`).

## Findings

| # | Screen | Finding | Severity | Status |
|---|---|---|---|---|
| 1 | Home | Typing at p5 7.5fps with kit tiles beside the box (above). | high | fixed: CSS glass tiles |
| 2 | Home, `@` typed | The menu's 80% fill let "Explore Bots" and a tile's name read through it. | medium | fixed: 96% fill |
| 3 | Home tiles (light) | CSS tiles are whiter than the kit's refraction was; the wash shows at their edges and through the lower half. Read at 1×: still glass, less of a lens. | low | accepted for the frame rate; noted below |
| 4 | Phone scenario | `chat-mobile-thread` could not find the sidebar toggle after A's shell change. | low | fixed in `scenarios-chat.ts`; runs |
| 5 | `chat-group-type` | CLS 0.078 in round 3 did not come back (0 in this round, three runs): it was the first paint of the group's messages landing inside the measured window. | info | closed |
| 6 | Everything else | Same screens as round 3 after its fixes: no new findings. Header controls (white tinted glass), approval card, Computer drawer and strip, Delete pane, People dialog, intro on `/channel/new`, `/bot`, missing conversation, loading shimmer. | info | — |

## Performance (final)

Segment profiler, same run, software GL, shared machine. `fps` = median / p5 of rAF frame times; `LT` = long tasks / of which over 100ms / longest.

| Interaction | BEFORE fps · LT | AFTER fps · LT | AFTER, reduced motion |
|---|---|---|---|
| Home: idle 2s | 59.9 / 59.5 · 0 | 59.9 / 59.9 · 0 | 59.9 / 59.5 · 0 |
| Home: type 40 characters | 59.9 / 59.9 · 0 | 59.9 / 29.9 · 1 / 0 / 51ms | 59.9 / 59.5 · 0 |
| Home: hover the tiles | 59.9 / 59.5 · 0 | 59.9 / 59.5 · 0 | 59.9 / 59.5 · 0 |
| Home: press a tile | 59.9 / 59.5 · 0 | 59.9 / 29.9 · 0 | 59.9 / 59.9 · 0 |
| Thread (light): type 40 characters | 59.9 / 30 · 0 | 59.9 / 59.5 · 0 | 59.9 / 59.5 · 0 |
| Thread (light): scroll | 59.9 / 59.5 · 1 / 0 / 58ms | 59.9 / 59.5 · 0 | 59.9 / 59.5 · 0 |
| Thread (light): hover header controls | 59.9 / 59.5 · 0 | 59.9 / 29.9 · 0 | 59.9 / 59.9 · 0 |
| Thread (light): Bot drawer open + close | 59.9 / 20 · 4 / 2 / 123ms | 59.9 / 20 · 3 / 0 / 75ms | 59.9 / 30 · 1 / 0 / 59ms |
| Thread (light): Computer + tabs | 59.9 / 30 · 2 / 1 / 119ms | 59.9 / 20 · 6 / 1 / 104ms | 59.9 / 59.5 · 2 / 1 / 134ms |
| Thread (dark): type | 59.9 / 59.5 · 0 | 59.9 / 30 · 0 | 59.9 / 59.5 · 0 |
| Thread (dark): scroll | 59.9 / 29.9 · 0 | 59.9 / 59.5 · 0 | 59.9 / 59.5 · 0 |
| Thread (dark): hover header controls | 59.9 / 59.5 · 0 | 59.9 / 29.9 · 0 | 59.9 / 59.9 · 0 |
| Thread (dark): Bot drawer open + close | 59.9 / 29.9 · 3 / 0 / 70ms | 30 / 12 · 12 / 2 / 143ms | 59.9 / 30 · 2 / 0 / 93ms |
| Thread (dark): Computer + tabs | 59.9 / 59.5 · 3 / 0 / 100ms | 59.9 / 29.9 · 3 / 0 / 90ms | 59.9 / 59.5 · 2 / 0 / 84ms |
| Approval: pick each option | 59.9 / 59.9 · 0 | 59.9 / 30 · 0 | 59.9 / 59.5 · 0 |
| Phone Home: type 30 characters | 59.9 / 59.9 · 0 | 59.9 / 59.5 · 0 | 59.9 / 59.9 · 0 |
| Phone Home: scroll | 59.9 / 59.5 · 0 | 59.9 / 59.9 · 0 | 59.9 / 59.9 · 0 |

CLS: 0 in every segment of every run.

Against PLAN §1.7: median ≥ 55 in 16 of 17 segments (the dark Bot drawer ran at 30 in this run and at 59.9 with reduced motion; the drawer's content is C's Bot profile and the two header controls redraw while it slides); p5 ≥ 20 except that segment; no long task over 150ms; none over 100ms from glass on Home or in the transcript. Where the kit animates (header hover, the lens, the answer's label) p5 drops to about 30 on this software renderer and the median holds.

`motion.ts` (video run, heavier because it records): chat-home-type 30fps / 0 LT, chat-home-tiles 30 / 0, chat-group-type 59.9 / 0, chat-route-switch 59.9 / 8 (max 127ms), chat-mobile-thread 59.9 / 4, chat-decision-options 30 / 5, chat-computer-tabs 29.9 / 7 (max 109ms), chat-glass-dialog 30 / 3 (one 450ms task: the pane's first mount pictures the page behind it, once). CLS 0 in all.

GPU caveat: every number is from headless Chromium drawing WebGL in software next to five other previews. BEFORE and AFTER share that handicap, which is why they were measured in the same slot.

## Motion read from frames

- Computer tabs: the lens leaves Screen, crosses, lands on Terminal swollen and settles; the terminal fades in under it. Same on the way back. No frame with both or neither selected.
- Delete: the pane comes up out of a faded, smaller state over the dim; leaves faster than it came. Nothing behind it moves.
- Home tiles: the light and the chevron fade in together under the pointer; under the press the tile gives by 3% and comes back. Neighbouring tile does not move.
- Approval: the picked row's fill moves with the choice and the answer's words change inside the glass.
- Reduced motion: no rise, no stagger, no press scale, the kit's glass frozen, the running-step breath off; every state still reachable (profiler run above completed every segment).

## QA directives, final tick

| # | Directive | Status |
|---|---|---|
| 1 | Glass visibly in use | ✔ kit: send/stop/call, header controls, approval answer, Computer tabs lens, Delete pane. CSS glass: composer lens, Bot tiles on a wash, own-message bubble, waiting approval card, `@` `/` menus. Not kit: the Bot tiles (measured, above) and the form dialogs (A's `ui/dialog`) |
| 2 | No CopilotKit sales copy | ✔ none in this area |
| 3 | Dialogs: scrim, blur, grow from trigger | ✔ Delete (kit pane, dim, rises). Form dialogs inherit A's `ui/dialog`; its scrim has no blur (for A) |
| 4 | Rows | ✔ no corner dot (Computer needs-you is a tinted control), truncation with `title`, grouped actions; on a phone the conversation's actions are in the Bot sheet, not in the header |
| 5 | Healthy seeded preview | ✔ |
| 6 | Press/hover feedback, reduced motion | ✔ measured |
| 7 | Polish checklist | ✔ both themes, 1440 and 390, no horizontal overflow in any shot, one radius scale, no double borders, no stock control left in this area's own markup |

## Checks

- `bun run --filter app typecheck`: green.
- `bun run --filter app build`: green (53.7s).
- `bunx biome check` on this area's files: green.
- Tests, 12 files / 80 tests, all pass: `conversation-actions`, `computer-panel-follow`, `computer-panel-status`, `composer-collapse`, `skin-slots`, `approval-carry-on-running`, `computer-control-button`, `running-step-shimmer`, `composer-attachments-ui`, `composer-paste`, `starter-tour-route`, `gallery-streaming`. The full suite was not run (memory rules).
- Console in the preview: `/api/browser` 404 (shell poll, A/F) and `/api/computers/<id>/control` 404 (no Computer service in the preview). Nothing from this area.

## Known and left

- `/bot` with no messages is an empty canvas above the composer; the packaged chat owns that list.
- The Bot drawer's content ("WHAT IT DOES" eyebrow, its two buttons) is `components/bot-profile` (C).
- A's `ui/dialog` scrim dims without blurring; `ui/bubble` has no `mine` variant; `ui/combobox` popups are dressed from this area (`float-styles.ts`). Requests filed.
- Not looked at in pixels because the preview cannot produce them (no model, no Computer service, no microphone): a streaming answer, dictation and the voice call widget, the live Computer screen and the full-size viewer, attachments in flight, the generative gallery cards (`components/gallery`), the needs-you board and task rows with data. Their markup was moved to the liquid tokens in round 1 and they are covered by their tests, not by a screenshot.
- Other skins: the composer's glass turns itself off under a non-default skin; the screens were shot in the default skin only.
