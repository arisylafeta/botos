# Area D (Admin) — review round 3

Shots: `tools/liquid/shoot.ts --area D` on the tree merged with `liquid-ui-A` @ `97d3470f` (the foundation's glass pass: colour-field backdrop, glass rail, lit translucent cards, pointer light, accent switch, blurred dialog scrim). 124 files, `/tmp/shots-D/r4`, 0 errors. Console: only the preview's own 404s (`/api/computers/policy`, `/api/computers/fleet`: Bot computers are off there).
Plus the dark-mode gate (`out/d-gate.ts`: contrast from rendered pixels, keyboard focus crops) and the first full motion run (`tools/liquid/motion.ts`: 22 runs, then 11 more after the scripts were fixed; logs in the job's `out/motion-r3.log` and `out/motion-r4.log`).

Verdict: the screens now read as glass. The rail and the panel stand on colour, cards are lit and answer the pointer, tabs carry the kit's lens, switches are the accent in both themes. What was left is small.

## Critique

1. **Floating form bar** (Learning, New skill, Skill detail), 390px light: "Changes apply to new conv…" still reads through the bar beside the Save button. A float over a form must hide what it covers.
2. **Activity**, both themes: the Ask field's send button, disabled until there is a question, is a muddy grey disc (faded tinted glass keeps its rim).
3. **Automatic learning**, 390px: the master switch sits at the middle of a three-line row, off its title's line; every other switch row in Admin was moved to the title line in round 2.
4. **Notices** (Computers "Bot computers are off", "Needs OpenBot Desktop"), dark: 16px of padding at the start, 12px at the end; the sentence runs closer to the right edge than to the left.
5. **Vault**: round 1 renamed a key's row to the provider's display name with a sparkles icon. The Vault's own test (and the personal edition's Logins rows above it) expect the stored name and the key icon: two tests failed.
6. **Disabled primary** (What would happen "Check", Playground "Publish", describe pages): verified fixed by round 2's flat capsule; "Save draft" and "Publish" now agree with each other.
7. Permissions, dark: verified. The switch is the accent with a white knob (Area A, `10b4cd7d`).
8. `useConfirm()` panes in dark: verified after A's `ef0eff22` (dim 0.42, tint 0.84, 22px frost): the page behind is no longer legible.
9. Routines: the "No check-ins yet" empty block sits 12px under four stat tiles and is the heaviest thing on the page. It is the foundation's `PageEmpty`; left as is, noted for A.
10. Motion scripts: `admin-row-menu` hovered a disabled item (the first person is yourself, and "Remove access" is off for yourself), `tab-switch` clicked the phone-only tab set, `select-open` opened a disabled select. Script faults, not screen faults.

## Fixed

- 1: the bar is `bg-popover`, opaque, with the float's hairline and shadow.
- 2: the Ask field draws the plain 32px button until there is something to send, then the tinted glass one.
- 3: `max-sm:self-start` on the row's actions.
- 4: 16px on both sides.
- 5: the stored name and the key icon are back; 8 of 8 Vault tests pass.
- 10: `admin-row-menu` skips disabled and hidden items; new scenarios `admin-tabs` (visible radios only) and `admin-select` (first enabled select).

## Dark-mode gate

Measured, not eyeballed: each sample is an element screenshot; the background is the most common pixel colour, the ink is the pixel furthest from it; WCAG ratio between the two. 161 samples on 10 dark screens at 1440×900.

| Text | Samples | Lowest | Median | Lowest sample |
|---|---|---|---|---|
| Page description | 10 | 8.55:1 | 8.59:1 | Overview, 13.1px/400 |
| Section heading | 13 | 7.24:1 | 16.22:1 | "Approvals" group label on Overview, 11.25px/500 |
| Row title | 17 | 13.83:1 | 14.35:1 | "Use Bots" on Permissions |
| Row meta | 15 | 7.43:1 | 7.71:1 | Automatic learning, 11.25px/400 |
| Other muted text | 29 | 6.13:1 | 8.55:1 | — |
| Table header | 2 | 8.28:1 | 8.28:1 | Activity |
| Table cell (muted) | 3 | 7.6:1 | 7.6:1 | "Started by this deployment" on Activity |
| Status pill | 6 | 6.55:1 | 7.6:1 | "No Bots" on Skills |
| Field help | 4 | 7.6:1 | 8.05:1 | Add credential |
| Sidebar group label | 30 | 6.13:1 | 6.89:1 | "Skills" |
| Sidebar link | 30 | 7.94:1 | 10.23:1 | "Overview" (selected) |

Everything drawn is at or above 6.1:1 (AA needs 4.5:1). The script's two readings of 1.21:1 are Activity's "Outcome" column header, which is `sr-only` (not drawn).

Glass on dark: card edges read (1px white-alpha hairline plus a top light), no grey haze over the backdrop, no white rims; the rail separates from the panel by its own edge and the 8px of backdrop between them.

Focus: tabbed through People, Permissions, Activity, Automatic learning and Overview in dark; crops in `/tmp/shots-D/gate/focus-*--dark.png` (sheet: `focus-sheet--dark.png`). A 3px ring shows on sidebar links, pressable cards, row menus, selects, the search field, switches and buttons (the app's periwinkle), and on the kit's tabs (the kit's own blue ring; PLAN §1.8 leaves the kit's focus alone).

## Motion and performance

`tools/liquid/motion.ts`, headless Chromium with software GL, against the Vite dev server, **while five other areas' previews, shoots and typechecks ran on the same 8 cores (load average 15–25)**. Absolute frame rates are therefore low and noisy; long tasks include other processes' time slices. No BEFORE numbers exist for Admin (the baseline run died with the preview on the OOM day), so the comparison is between scenarios and against PLAN §1.7's targets.

| Scenario | Theme | fps median | fps p5 | Long tasks | Longest | CLS |
|---|---|---|---|---|---|---|
| Scroll, Permissions (16 switches) | light | 59.9 | 59.5 | 0 | 0 | 0 |
| Scroll, Permissions | dark | 59.9 | 59.5 | 0 | 0 | 0 |
| Scroll, Activity (table, loads more as it goes) | light | 30 | 12 | 15 | 124ms | 0 |
| Overview: move over cards, press one | light | 59.9 | 29.9 | 1 | 120ms | 0 |
| Overview: move over cards, press one | dark | 59.9 | 20 | 2 | 69ms | 0 |
| Overview, reduced motion | light | 59.9 | 29.9 | 0 | 0 | 0 |
| Dialog open/close (Routines, Daily limit) | light | 59.9 | 7.5 | 3 | 104ms | 0 |
| Dialog open/close | dark | 59.9 | 8.6 | 1 | 114ms | 0 |
| Dialog, reduced motion | light | 59.5 | 8.6 | 1 | 65ms | 0 |
| Popover (What would happen, Bot chip) | light | 59.9 | 20 | 2 | 135ms | 0 |
| Select (People, role) | light | 59.9 | 20 | 2 | 119ms | 0 |
| Select (People, role) | dark | 59.9 | 30 | 1 | 81ms | 0 |
| Switch on/off (Permissions) | light | 59.9 | 15 | 4 | 133ms | 0 |
| Typing in the New skill form | light | 59.5 | 12 | 14 | 125ms | 0 |
| Route changes (Overview → People → Permissions → Activity) | light | 59.9 | 29.9 | 4 | 194ms | 0 |
| Glass tabs, Automatic learning (4 views) | light | 20 | 6.7 | 26 | 179ms | 0 |
| Glass tabs, Automatic learning | dark | 29.9 | 7.5 | 24 | 172ms | 0 |
| Glass tabs, 390px | light | 59.9 | 12 | 12 | 135ms | 0 |
| Glass tabs, reduced motion | light | 59.9 | 15 | 5 | 185ms | 0 |

The table shows the later run where a scenario was run twice. Run-to-run spread on this box is large and the earlier runs were worse: the same route-change scenario measured 7 long tasks with a longest of 435ms twenty minutes earlier, the same tabs 15 fps median with 32 long tasks (longest 197ms), and the dark dialog 30 fps median. Treat every number as "under load", not as the screen's best.

Reading:
- **CLS is 0 in every run.** Nothing shifts on hover, on a dialog, on a tab or on a route change.
- Median 59.9 fps on everything except the two things below. The low p5 values are partly idle gaps (headless Chromium only paints on change) and partly the loaded machine; they are below PLAN's p5 target of 30 and I cannot separate the two causes here.
- **Glass tabs on Automatic learning** are the one clear cost: 15–30 fps median on the desktop while the lens travels, with 24–32 long tasks (longest 172–197ms). That misses PLAN's targets (median ≥ 45 on software GL, no long task over 100ms). With reduced motion the same view swap runs at 59.9 with 5 long tasks, which points at the kit's lens (a WebGL canvas drawn in software here) and not at mounting the view; I did not profile it further. The kit is not ours to change. Needs a check on a real GPU before it ships.
- **Scroll on Activity** is 30 fps median with 15 long tasks (longest 124ms), also short of the target. Permissions, with 16 switches and no fetching, scrolls at 59.9 with no long task. Likely causes, not verified: the table fetches and mounts the next page while it scrolls, and its sticky header is the foundation's blurred bar. Open.
- Long tasks over 100ms: one or more per dialog, select, popover and switch (104–135ms), and up to 194ms (435ms in the earlier run) on a route change, in a dev build that compiles a route the first time it is opened. These are over PLAN's 100ms line; whether they survive a production build on an idle machine is not measured.

Frames reviewed (`/tmp/motion-D/r3/sheet-*.png`, 12 frames per clip): the dialog grows out of the Daily limit row over a blurred scrim and returns to it, focus goes back to the row; the lens stretches between tabs and settles without overshoot; cards brighten under the pointer with the light following it; no dropped state, no flash of unstyled content, no jump.

Reduced motion (`reducedMotion: "reduce"`): dialogs fade without the grow, the lens jumps, cards do not scale, shimmers are still; nothing is broken or missing.
