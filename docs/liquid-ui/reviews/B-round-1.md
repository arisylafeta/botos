# Area B (chat & conversation) — review round 1

Shots: `tools/liquid/shoot.ts --area B` (52 shots, desktop 1440×900 + mobile 390×844, light + dark) plus targeted probes of the Atlas, Ledger and group conversations, `/bot` and `/channel/new`. Viewed every image. Reviewed as a hostile senior designer would.

What landed before this round: one borderless `ConversationHeader` for channel / group / start / bot, the composer as a floating card, tinted own-message bubbles, shimmer loading, Home rebuilt, tool cards / gallery / computer / approvals swept onto the liquid tokens.

## Findings

| # | Screen | Finding | Severity | Status |
|---|---|---|---|---|
| 1 | Conversation (light) | My own message bubble is **pink**. `color-mix(in oklch, --ring, --card)` swings the hue through red on its way to a near-white card. | high | fixed: mix in oklab |
| 2 | Conversation | A Bot's markdown table is an unstyled leftover: Streamdown's own `bg-sidebar` box with a 1px border, a filled header row, `rounded-md` inner box, and a second 1px border inside it (double border). Same for fenced code. | high | fixed: `STREAMDOWN_SKIN` in `channels/bubble-styles.ts` (card + one inset body, quiet header, hairlines) |
| 3 | `/bot` | The packaged chat paints an opaque white / `#0a0a0a` slab over the frosted panel and brings a grey `#303030` pill composer with a 28px radius: a different product inside ours. | high | fixed: `PACKAGED_CHAT_SKIN` remaps its tokens to ours, transparent background, composer on the app's card, primary send button |
| 4 | `/bot` | Loading and error states used `h-screen` inside the inset panel and bare red text. | medium | fixed: `BotScreenState` + `InlineNotice` with Try again, `Empty` for "no such Bot" |
| 5 | `/channel/new` | The To capsule is anchored to the panel's left edge while the composer it belongs to is centred: two unrelated alignments on one screen. | medium | fixed: capsule is the column's width, centred |
| 6 | Home (dark) | Composer card barely separates from the panel (card 70% over a dark pane). | medium | fixed: slightly lifted fill for the composer in dark |
| 7 | Home | Explore card descriptions truncate early: an invisible chevron reserves 16px + gap. | low | fixed: negative margin, hidden on phones |
| 8 | Approval card (mobile) | Option descriptions are 12px on a phone; the plan's floor is 13px under 640px. | medium | fixed: `max-sm:text-sm` |
| 9 | Conversation header | Glass icon buttons read slightly heavy at 1× in light theme. Checked at 3×: rim, highlight and icon are right in both themes. | low | kept, no change |
| 10 | Composer row | The routine (clock) button is 36px with a 20px, full-strength icon next to 32px muted controls. It is `components/routines` (area F). | low | request filed to F |
| 11 | Group | Transcript column had no side padding and the composer column was a different width from the transcript's. | medium | fixed before the shots; verified aligned (right edges at 1270px) |
| 12 | Conversation | Hard `border-b` under the header on all four conversation screens. | high | fixed: no rule, transcript fades under the header (mask on the scroller) |
| 13 | Tool lines | "Running" state was an opacity pulse on the whole line including its icon. | low | fixed: `liquid-shimmer-text` on the words only |
| 14 | All | Shots report console errors on every page: `GET /api/browser` 404 from the shell (area A, known noise in PLAN §5). None from area B code. | info | not ours |

## Still open after round 1

- Empty middle of `/channel/new` is a void between the To field and the composer.
- `ui/bubble`, `ui/combobox`, `ui/questionnaire` are A's files; this area dresses them from the call site with important-marked classes. Requests filed (STATUS.md).
- Not yet looked at in pixels: composer with text, attachments strip, dictation, model picker, question drawer, decision card answered state, computer drawer, voice call widget, conversation detail drawer, lightbox. Round 2.
- Motion QA not started (round 2).

## Checks

- `bun run --filter app typecheck`: green.
- `bunx biome check` on every file this area touched: green.
