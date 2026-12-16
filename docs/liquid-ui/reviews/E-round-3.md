# Area E — review round 3

Shots: full `eshoot.ts` sweep (`out/r3`, 108 shots: 27 named states × desktop/mobile × light/dark), then `out/r3b` for the screens changed after viewing. Motion: `tools/liquid/motion.ts` with the `e-*` scenarios E appended, video and frames in `out/motion-r3` (with `--frames`) and `out/motion-r3b` (without: capturing a screenshot per frame distorts the numbers, so the tables below are from the runs without it).

Preview healthy and seeded. Typecheck green; targeted tests green.

## QA directives

- [x] 1 Kit glass in use — see round 2; revised below by measurement: kit glass stays on buttons, switches, segmented tabs and confirms; forms somebody types into are on the CSS liquid float.
- [x] 2 No upstream sales — done in round 2.
- [x] 3 Dialogs — A's `ui/dialog` now carries a real scrim; E's forms use it. Confirms are A's `useConfirm()`.
- [x] 4 Rows — Vault dates shortened so the meta line never wraps on a phone; one action per row.
- [x] 5 Healthy preview — yes. The Vault's "Couldn't load your saved logins" on the real preview was not a seed problem: the server mounts no logins endpoint without a Bot computer, and the page offered a Retry that could never work. It is an honest empty state now.
- [x] 6 Motion — measured, below.
- [x] 7 Polish — items below.

## Critique (static)

1. **Sign in, invalid email** — the kit's message pill floats over whatever is under the field: red words across the button's label. First moved under the button, then replaced with a sentence under the field when the field left the kit (see Motion).
2. **Sign-in request** — a canvas checkbox over the flat pane drew as a grey blob in light and nothing in dark. → A's CSS checkbox. Three small buttons in a row. → one full-width Sign in, Decline and Take over side by side under it. Sign in is no longer greyed out for an empty password (the field is required and says so).
3. **Vault, real preview** — error with a Retry that cannot work. → empty state that says why.
4. **Vault, 390px** — "last used 12/12/2026" wrapped to a second line. → "last used Dec 12".
5. **Computer** — a boxed dot-grid empty state under two cards. → a quiet row, as Notifications has.
6. **Setup** — count, meter and Check again on one line; the sentence full width under them. Blank panel while the route waits → pending shimmer.
7. **Notifications, 390px** — switches wrapped two-and-one. → a short list, name left, switch right.
8. **Approvals** — B's component still draws CSS switches and the floating link sentence (request to B stands).
9. **General** — Skin select still stock (A's file, requested). In light the segmented control's track is faint (A's wrapper).

## Motion and performance

Environment: headless Chromium, software GL (SwiftShader), a server with 8 cores at load average 15–20 from the other areas' jobs. No BEFORE motion baseline exists; the reference is this build's own CSS-only interactions measured in the same minutes. Targets (PLAN §1.7): ≥45 fps median on software GL, no long task >100 ms from an interaction, CLS ≤0.02.

| Scenario (no frame capture) | fps median | p5 | long tasks | longest | CLS |
|---|---|---|---|---|---|
| Scroll `/settings` | 59.9 | 59.9 | 0 | — | 0 |
| Scroll `/settings/notifications`, 390px (12 glass switches mounted) | 59.9 | 59.5 | 0 | — | 0 |
| Settings sidebar, four pages | 59.9 | 30 | 1 | 95 ms | 0.0014 |
| Recorder disclosure rows open/close | 59.9 | 30 | 0 | — | 0 |
| Button hover and press (`/settings/setup`) | 59.9 | 29.9 | 0 | — | 0 |
| Standing instructions on `ui/dialog`, typing | 30 | 20 | 2 | 59 ms | 0 |
| **Name on kit `GlassDialog`, typing 11 characters** | 59.9 | 1.3 | **28** | **2541 ms** | 0 |
| same, dark | 2.6 | 1.7 | 25 | 2425 ms | 0 |
| same, 390px | 2.4 | 1.2 | 28 | 2496 ms | 0 |
| **Segmented tabs (kit `GlassTabs`), two switches** | 20 | 8.6 | **22** | **2456 ms** | 0 |
| **Sign in: hover, press, type, invalid email (5 kit controls)** | 1.7 | 1 | **34** | 1119 ms | 0 |
| Onboarding: glass switch twice, Continue, Back | 12 | 6 | 19 | 246 ms | 0 |

Reduced motion (`reducedMotion: "reduce"`): Name dialog 59.9 fps (3 long tasks, one of 2.1 s when the pane first draws), onboarding 59.9 (3, 127 ms), sign in 59.9 (2, 160 ms), tabs 59.9 (0). Animations go, the glass draws once and holds, nothing breaks.

Frames (16 per clip, extracted with ffmpeg and viewed):
- **Glass dialog** — the page frosts two frames before the pane appears (the pane waits on its picture of the page), then every keystroke stalls: 13 characters arrive over most of the clip.
- **Segmented tabs** — the lens travels and settles cleanly; the stall is before it starts.
- **CSS interactions** — even.

What this says: on this machine the kit's glass costs seconds wherever it must redraw while something under it changes, and nothing where it sits still (twelve mounted switches scroll at 60). Software GL and the load make the absolute numbers far worse than a laptop with a GPU would give, but the ratio to CSS in the same minutes is what matters, and a field that stalls per keystroke is not acceptable on any machine that draws in software (a VM, a remote desktop).

Decisions:
- **Typing never happens inside or on kit glass.** Name and Standing instructions are on `ui/dialog` (the CSS liquid float). `settings/glass-form-dialog.tsx` is deleted. Sign-in's email field is a `.liquid-field` capsule with its message as a sentence under it; the provider buttons and the one primary stay glass.
- **Kit glass stays** on what is pressed, not typed into: buttons, switches, segmented tabs, confirms.
- **For A**: `SegmentedTabs` and the confirm pane need a look on a real GPU; numbers filed in STATUS.

Re-measured in round 4.
