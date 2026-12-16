# Area B (chat & conversation) — review round 2

Started from the QA lead's directives (`/root/liquid-ui-work/qa/ALL-directives.md`, PLAN "QA directives — mandatory") after merging `liquid-ui-A` (`2480710b`). Two passes of shots in this round:

- `tools/liquid/shoot.ts --area B` (48 shots, desktop 1440×900 + mobile 390×844, light + dark) on the merged tree, before any change: the state QA called "clean and default".
- A targeted pass (44 shots) after the glass work below: Home (rest, hover, typed), all six one-to-one conversations, the real group conversation, `/channel/new` (empty and with a Bot picked), `/bot`, the Computer drawer, the tool disclosure, `/settings/approvals` (E's route drawing this area's `components/approvals`).

Every image was opened and read. Details were cropped and enlarged 4× where the question was about the glass itself (tiles, header buttons, send button).

## QA directives

| # | Directive | Where area B stands after this round |
|---|---|---|
| 1 | Glass kit visibly in use on primary surfaces | **Done for the first set, more in round 3.** Home's Bot cards are the kit's clear `GlassButton` (real refraction over a wash of colour, swell on hover, give on press). The composer's send / stop / call button is one kit `GlassIconButton` in tinted glass whose icon blurs from one to the next. The decision / approval card's answer is the kit's tinted `PrimaryButton`. The Computer's Screen / Terminal switch is `SegmentedTabs` (travelling lens) instead of `ui/tabs`. Delete conversation asks through the kit's `GlassDialog`. Header controls were already `GlassIconButton`. Composer, waiting decision card and the person's own bubble moved from flat cards to a lens surface (`chat-liquid.css`). |
| 2 | No CopilotKit sales/marketing | Nothing of it lives in area B's files. A removed the banner; Home no longer reserves room for it. `BusinessLink` on Home's top bar is A's `components/edition` and renders nothing in this edition. |
| 3 | Dialogs: strong scrim, real blur, grow from trigger | Delete conversation is the kit's glass pane with a 32% dim and an 80% frosted tint. Rename, group people and the approval reply dialog stay on A's `ui/dialog` (`.liquid-float` + `.liquid-scrim`) because they hold a form with an async save and an inline error. Checked in round 3 shots. |
| 4 | Rows: no dots on icon corners, truncation, hierarchy, grouped actions | Conversation header: avatar + name, controls grouped right. Explore tiles: name over one truncated line, `title` carries the full text. The one "dot on a corner" in this area is the Computer button's needs-you mark: see finding 15. |
| 5 | Healthy seeded preview | The preview is seeded (7 conversations, tool calls, a pending approval, a group). No 500s. Two shots in the stock tool are not valid and were replaced by probes: `/group/<id>` is filled with a one-to-one channel's id (404 from `/api/groups`, the screen correctly says it could not load), and `/approvals` is a redirect to E's `/settings/approvals`, which the tool caught before its queries settled (blank). |
| 6 | Press/hover feedback, consistent easing | Kit glass brings its own swell and press. CSS surfaces use `--dur-*` / `--ease-out` only. Measured in round 3 (motion). |
| 7 | Polish checklist | See findings. |

## Findings

| # | Screen | Finding | Severity | Status |
|---|---|---|---|---|
| 1 | Home | Flat white composer card and two flat white Bot cards on a grey panel: exactly what the directive rejects. | high | fixed: wash of colour behind the hero (`.chat-aurora`: the accent and the accent turned ±50° round the wheel, tokens only), composer frosted over it (`.chat-glass`, blur only here), Bot cards as kit glass tiles |
| 2 | Home (dark) | First version of the glass tiles read as black slabs with a white rim: the kit's dark tint at 0.5 over a dark panel hides the wash. | high | fixed: dark tint 0.22 |
| 3 | Home | The wash was lopsided: a pink field hanging lower right, past the tiles. | medium | fixed: three fields centred on the composer and the two tile columns, symmetric |
| 4 | Home | Over the wash the composer was 94% card: white, with nothing of the frost showing. | medium | fixed: 84% → 58% over the wash only |
| 5 | Composer (all) | Send was a flat grey disc. | high | fixed: kit tinted glass, one element for stop / call / send so the icon swaps inside the glass |
| 6 | Composer (all) | With focus (always, it is autofocused) the whole card took a 1px periwinkle outline at 55%: reads as a form field's error ring, not as glass. | medium | fixed: the edge takes 36% of the accent and an inner glow fades in through `::after` (opacity only) |
| 7 | Composer row | The routine (clock) button is 36px with a 20px full-strength icon beside 32px muted controls. It is F's component. | medium | fixed from the call site (a wrapper that sizes and mutes it); request to F stays open |
| 8 | Conversation | The person's own bubble was a flat tint. | low | fixed: `.chat-bubble-mine`, a lit drop of the accent with a soft coloured shadow |
| 9 | Decision / approval card | A flat card with a stock solid button: the one thing in a transcript the person must reach for looked like every other card. | high | fixed: lens surface while it waits (plain card once answered), tinted glass answer button |
| 10 | Decision card | The lens' wide shadow was cut in a straight line under the card by the transcript's clip. | medium | fixed: `.chat-glass-inline` keeps the shadow close |
| 11 | Computer drawer | Stock `ui/tabs` for Screen / Terminal. | high | fixed: `SegmentedTabs`; the terminal fades in |
| 12 | Computer drawer | With the Computer unreachable the control strip grew a second, red line under Take control and covered the screen's own "Starting…" words; the left status still said "Checking who has control…". | high | fixed: the problem takes the status line's place (two lines at most, full text on hover), the button stays one row |
| 13 | `/channel/new` with a Bot picked | An empty panel between the To field and the composer. | medium | fixed: the picked Bot is introduced in the middle (`ConversationIntro`), as an open conversation introduces its Bot |
| 14 | `/bot` | The packaged chat's composer was a flat card unlike every other composer. | medium | fixed: same lens (`chat-liquid.css`, by specificity, no `!important`) |
| 15 | Conversation header | The Computer button's needs-you mark is a dot on the icon's corner (directive 4). | medium | open → round 3 |
| 16 | Delete conversation | Stock dialog with a red filled button. | medium | fixed: kit glass pane, Cancel then Delete as the main action (the person chose it) |
| 17 | Errors | The area drew its own error card. | low | fixed: `InlineNotice` is now A's shared `Notice` with this area's words |
| 18 | `/bot` (empty) | A large empty canvas above the composer. | low | open → round 3 |
| 19 | Dark header | Checked the clear glass icon buttons at 4×: a dark lens with a lit rim, icon crisp. | info | kept |
| 20 | All | Console: only `/api/browser` 404 (shell, A/F), `/api/computers/<id>/control` 404 (no Computer service in the preview) and `/api/groups/<one-to-one id>` 404 (the stock shoot's wrong id). None from this area's code. | info | not ours |

## Checks

- `bun run --filter app typecheck` after the merge: green.
- `bunx biome check` on every file touched: green.
- Targeted tests: `conversation-actions` (glass delete dialog) pass; `computer-panel-follow` failed on `[role="tab"]` and was moved to the segmented control's radio roles; re-run in round 3.

## Carried into round 3

Motion QA with numbers; dialogs, drawers and menus in pixels; the `@` and `/` menus; the loading shimmer; a conversation that does not exist; findings 15 and 18.
