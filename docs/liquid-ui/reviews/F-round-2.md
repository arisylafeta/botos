# Area F — review round 2 (first pass of F's redesign, on A's foundation `3100d954`)

Shots: `/tmp/shots-F/r2/{conn,routines}` (fshoot.ts specs: 31 Connections states, 87 Routines states; 1440×900 and
390×844, light and dark), reviewed as contact sheets plus full-size shots of anything doubtful. The
Skills / Memory / Browser set was stopped part-way (A's merge landed mid-run) and is reviewed in round 3.

Context: the run restarted after an out-of-memory kill. The first pass (three sub-workers) survived as uncommitted
work and is committed as `b1506b17`; A's `7edd7033` and `3100d954` are merged on top.

## QA notes addressed to F or to ALL

- [x] QA lead 15:00 #1 "obviously liquid, not clean and default; kit visibly in use (GlassTabs, glass dialogs, glass
  menus, rows with hover/press, glass primary)". **Not met in round 2**: the only kit glass on F's screens was the
  primary button. Items 2, 8, 13, 17, 21 below; work assigned for round 3.
- [x] QA lead 15:00 #2 (remove the Self-host banner): A's file; F does not style around it.
- [x] QA lead 15:00 #3 (dialog scrim, blur, grow from trigger): A's `ui/dialog` and `useConfirm()` landed in
  `3100d954`; F moves every confirm to `useConfirm()` in round 3 (items 9, 17, 22).
- [x] QA lead 15:00 #4 (rows: status not on icon corners, title / one meta line, grouped actions): items 12, 14, 18.
- [x] QA lead 14:50 #5 (screenshots only against a healthy seeded preview): F's preview runs on Bun 1.4.3;
  every shot's `/api/me` is 200; the three blank shots in this round are a tool timing fault (item 5), not a 500.
- [x] QA notes for C (15:00): read; the same three points apply to F's rows and dialogs and are in the list below.

## Found first: two things that distort every screenshot

1. **Card edges and field fills vanish on every page that mounts a kit component.** Add server showed inputs with
   no box at all; Connections tiles showed no hairline. Cause (found by E, confirmed here): the kit hoists a
   `<style>` that starts with `@layer components`, which moves that layer under Tailwind's `base`, so Preflight
   beats `.liquid-card` and `.liquid-field`. The fix is one line in A's `app/index.html`
   (`@layer properties, theme, base, components, utilities;`). Already requested by E; F adds its confirmation
   under "Requests to A". Until it lands, `fshoot.ts`/`fmotion.ts` pin the layer order in the browser, so F's
   screenshots show the intended rendering. F adds no local borders to compensate.
2. Loading-state shots were blank: the machine was at load ~15–40 and the app had not mounted 900ms after load.
   Not an app fault (a probe shows the shell at 3s with `/api/plugins` held for 6s). Loading entries now settle 3s.

## Critique

### Connections `/connections`
3. Tiles are flat white with their own fill while the Vault card has the hairline: two card looks on one page.
4. Tile status is 12px grey text ("✓ Connected", "✓ On", "Team account"); in dark it is the faintest thing on the tile.
5. No visible glass besides Add server. The search field overrides the field tokens (flat grey bar).
6. The Vault card sits 50px under the grid with no heading: a leftover.
7. Hover is a fill only on the tile; no press feedback.

### Connection page `/connections/:key`
8. One small card in an empty panel; the app has no identity (no logo, no vendor, no state near the title).
9. "Your account": 12px description, status as floating grey text; the account menu and Disconnect are plain.
10. GitHub page: two poster-sized empty states for one sentence each; "Add a repository" twice.

### Browse apps
11. Rows of apps already added show nothing at the row end, others show Add: a ragged column with no state.
    The failed read was still a shimmer when shot (retry back-off): confirm the notice appears.

### Add server
12. Label is `text-xs` under a `text-sm` help line; errors render as a red bullet list; fields had no box (item 1).

### Routines `/routines`
13. No visible glass besides New routine; schedules, goals and paused rows are one undifferentiated list.
14. Rows are four or five 12px lines of equal weight: title with "Schedule"/"Goal" as raw grey text glued to it,
    meta, task, "Failed 8 hours ago" in red, "Its conversation was deleted" in red. Paused rows are dimmed.
15. The check-ins switch card floats under the list with no heading.

### New routine
16. Double gap between the page description and the first section; the footer floats under the last card.
17. "It should" (2 options) and "Starts" (3 options) are selects: two taps, and no liquid.
18. Weekday select and time input do not share a height; textarea had no box (item 1).

### Routine page
19. Fine in structure. Delete is a `ui/dialog` confirm; Run is a plain button with no in-flight state.
20. "Hasn't run yet" is dimmer than the other values.

### Mobile
21. Header action sits close to the title at 390px but does not crush it. A's floating tab bar covers the last row
    of long lists until scrolled: checked again in round 3 with A's padding.

## Motion (round 2)

Not re-measured this round: three sub-workers were editing and shooting, and five other areas held the heavy
slots (load 13–40), so numbers would have measured the queue. BEFORE baseline is in round 1; paired
before/after measurements are in the motion round.

## Checks

`bun run --filter app typecheck`: clean after the merge. `biome check` on F's 68 files: clean.
