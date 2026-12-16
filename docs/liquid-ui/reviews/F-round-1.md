# Area F — review round 1 (baseline with A's foundation, before F's own work)

Shots: `/tmp/shots-F/r0` (shoot.ts, 1440×900 + 390×844, light + dark), F preview on `liquid-ui-F` @ A's first
foundation commit (`9a9d634a`). Viewed: connections, connections/acme-crm, connections/new, routines, routines/new,
routines/schedules/:id, skills, memory, browser.

Environment note: the first attempt produced blank pages. The preview server's Postgres driver breaks on the
machine's Bun 1.3.14 (`JSON Parse error: Invalid number`, `/api/me` 500). Restarted the F preview on Bun 1.4.3
(`/root/scratch/liquid-F/bun143`), after which every route renders.

## What the foundation already gives

The inset L2 panel over the backdrop, `.liquid-card` rows with inset hairlines, capsule buttons, restyled
empty tile, fields. Dark tiers now separate. These screens inherit that with no change.

## Critique (what F has to fix)

### Connections `/connections`
1. "Add server" is an outline capsule: the page's one verb reads as secondary. → tinted `PrimaryAction`.
2. Tile state is a 12px "✓ On" in an emerald literal; in dark it is the faintest thing on the tile. → token colour, clearer label.
3. Tiles are `bg-card` on top of `.liquid-card` (double fill) and 56px with a 36px mark that has a different radius from the row icons.
4. Search field overrides the field tokens (`bg-muted/60 border-transparent`): flatter than every other field.
5. Notices (`?connected=failed`, link notices, failed read) are bare red paragraphs. → inline notice with Retry.
6. Loading is `Skeleton` pulse boxes with a hand-drawn `rounded-lg border bg-card` tile.
7. The lone Vault card sits 48px under the grid with no heading: reads as a leftover.
8. Mobile: tiles fine, but the header action crowds the title at 390px.

### Connection page `/connections/:key`
9. "No account needed" is a full dot-grid empty poster for one sentence of status; the page is otherwise empty.
10. Emerald literal, four bare destructive paragraphs, `null` while pending in places.

### Add server `/connections/new`
11. Labels are `text-xs` over `text-sm` help: label is the quietest element of each field.
12. Empty Key field shows no placeholder; the three fields look identical to disabled inputs in light.
13. Footer: outline Cancel + solid black submit. Fine in shape, but the submit should be the page's glass primary with a pending label.

### Routines `/routines`
14. "Routines aren't running." is an amber literal sentence floating above the card with no surface or icon.
15. Kind labels ("Schedule", "Goal") are raw grey text glued to the title; paused rows use `opacity-60` (fails contrast).
16. "New routine" in the header is a ghost button (no affordance), and the empty state repeats it.
17. Rows are three text lines at 11–12px with identical weight: no hierarchy between schedule line and task line.
18. Mobile: page description truncated with an ellipsis in BEFORE; must wrap.

### New routine `/routines/new`
19. Labels `text-xs`, 32px gaps inconsistent between label→help→control; selects and textarea have different left insets.
20. "When" row: weekday select + native time input misaligned heights.
21. Two cards with section headings: fine, but the footer buttons float under the last card with no relation to it.

### Routine page `/routines/schedules/:id`
22. "Run now" row has no trailing affordance (looks read-only) while its neighbours have chevrons.
23. "Delete routine" is a red title inside the same card as navigation rows: destructive action not set apart.
24. Details values are right-aligned plain text, fine; "Hasn't run yet" is dimmer than the other values for no reason.

### Skills `/skills`
25. "Who else's Bots use your skills": unselected options are dimmed to ~40% so they read as disabled, not as choices.
26. "Written" kind label is raw text glued to the title (same as routines).
27. "New skill" is a ghost button in a section header.
28. Failed read is drawn inside an empty-state box (BEFORE): error disguised as empty.

### Memory `/memory`
29. Mobile: each row is title + meta + two outline buttons + a switch floating at mid-height; 5 rows fill two screens.
30. Edit / Forget are outline capsules of equal weight; Forget is not marked destructive.
31. Pending state renders nothing (`null`); error is a bare red paragraph; empty copy repeats the button.
32. "Remember a fact" is a ghost button.

### Browser `/browser`
33. "Couldn't load your browser. Reload the page." is bare red text under the title with no retry.
34. "See what your Bots learned" is plain muted text: no link affordance.
35. Empty recordings: fine but centred text only, no icon; inconsistent with other empties.
36. Tool surface (tabs, toolbar, recording and narration strips) is built from 12 full-width `border-b` bands and
    hard-coded `emerald/amber/red/black` literals (from code; not reachable in the preview without mocks).

### Cross-cutting
37. 46 hard-coded palette literals (`emerald-*`, `amber-*`, `red-500`, `bg-black/20`) across F's files.
38. ~70 bare `text-destructive` paragraphs for errors.
39. No press feedback on tiles; hover is the only state.

## Plan
Three parallel sub-workers (Connections · Routines · Skills/Memory/Browser), sharing
`components/connections/liquid-parts.tsx` (`InlineNotice`, `FieldError`, `StatusPill`, `StatusDot`, `PrimaryAction`,
`DelayedShimmer`). Lead: motion QA tooling + BEFORE baseline, cross-area mobile sweep, integration.

## Motion baseline (BEFORE code, commit 875d1484, same data, headless software GL)

Measured with `/root/scratch/liquid-F/out/fmotion.ts` against the BEFORE app served on a spare loopback port.
Machine load average was ~30–40 during the run (five other workers), so p5 and long tasks are inflated; the
re-measurements in later rounds are paired (before and after back to back).

| Scenario | fps median | fps p5 | long tasks (max ms) | CLS |
|---|---|---|---|---|
| connections tiles hover/press | 59.9 | 1.3 | 70 (2185, cold Vite compile) | 0 |
| connections search | 59.9 | 30 | 1 (99) | 0 |
| connection open + back | 59.9 | 30 | 0 | 0 |
| routines rows hover/press | 59.9 | 20 | 1 (55) | 0 |
| routine open + back | 59.9 | 29.9 | 6 (129) | 0 |
| check-ins switch | 59.9 | 10 | 2 (357) | 0 |
| new routine select | 59.9 | 12 | 8 (821) | 0 |
| new routine scroll | 59.9 | 59.5 | 0 | 0 |
| memory dialog | 59.5 | 6.7 | 5 (124) | 0 |
| skills new panel | 59.9 | 15 | 6 (243) | 0 |
| skills scroll | 59.9 | 30 | 0 | 0 |
| mobile new routine scroll | 59.9 | 59.5 | 0 | 0 |
| mobile connection open + back | 59.9 | 59.5 | 0 | 0 |
