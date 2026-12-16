# Area C (Bots) — review round 1

Shots: `tools/liquid/shoot.ts --area C` (all 20 routes, desktop + mobile, light + dark, first Bot = General Assistant) plus the area's own state script on a seeded Bot (Ledger): profile, every tab, dialogs, loading, error, empty, hover. Viewed with the Read tool. State after the restart: foundation merged (`liquid-ui-A` @ 9a9d634a), Bots list + profile done before the OOM kill, tabs half done.

## Critique

| # | Screen | Issue | Fix |
|---|---|---|---|
| 1 | Skills, Apps tabs | Load errors are bare red sentences ("Couldn't load your skills. Reload the page."), twice on one page, no way to retry | `InlineError` with Try again wired to `refetch`; one per failed read |
| 2 | Skills, Apps tabs | Nothing at all while loading (`return null`), then the sections pop in: layout shift | Layout-matched `RowsShimmer` under the section's real heading |
| 3 | Skills tab | "Skill" is faint right-aligned text with no affordance; "16 tools" likewise on Apps | Count/status pill on tokens |
| 4 | Skills, Apps | A section's empty state is a full poster even when the page has two sections | `compact` one-line empty with its one action |
| 5 | Sharing | The only information on the page lives in an empty-state poster, above a second card whose single row opens the same dialog | One row: where it stands + a Publish button; the note about visibility under it |
| 6 | Sharing (admin) | "Not assigned to any group" poster above an "Assign to a group" card: two boxes for one thing | The row says it ("Not assigned to any group yet.") |
| 7 | Bot profile | "All activity" row has no icon tile, so its text starts 44px left of every row above it | Always draws its tile |
| 8 | Bot profile | Hero is a flat white card; nothing on the page is glass | Real `GlassCard` over the Bot's own palette (round 2) |
| 9 | Reset / Delete alerts | Page text behind the pane bleeds through the title ("anage", "Pinned" ghosts) | `tint={0.76}` as A's `useConfirm` does |
| 10 | Sidebar badge (`attention.tsx`) | `text-[10px]` / `text-[11px]` arbitrary sizes | `text-xs`, fixed 20px circle |
| 11 | Goal page, hand-offs | Mutation errors at section level as bare red text | `InlineError` |
| 12 | Everything | Local stand-ins (`LIQUID_CARD` utilities, hand-rolled card) duplicated what A has now landed | `components/bots/liquid.tsx` rebased on `.liquid-card`, `.liquid-inset`, `PageRows`, and later `Notice`, `Pill`, `PrimaryButton` |

Not mine (filed under "Requests between areas" in STATUS.md): Needs-you board card (B), approvals rules empty + add card (B), computers page double error (D), memory sources duplicate CTA (F), routines list duplicate CTA (F).

## Checks

- Typecheck green, biome clean on the area's files.
- Console: no page errors on any area C route; the known `/api/browser` 404 noise only.
