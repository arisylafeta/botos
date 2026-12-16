# Area E — review round 4 (final)

Shots: full sweep `out/r4` (108 shots), then `out/r4b` for sign-in after its last change. Final set copied to `docs/screenshots/after/E/` (desktop and mobile, light and dark) with seven clips in `clips/`. Checks: `biome lint` and `biome format` clean on `app/src` and `tools/liquid`, app typecheck green, app build green, 155 targeted tests green (settings, vault, onboarding, recorder browsers, sign-in). Console: only the expected 401 on `/sign`, the mocked 500s of the error shots, and A's known `/api/browser` 404.

## QA directives — final tick-off

- [x] **1 Glass in use** — kit glass on E's screens: switches (settings, notifications, onboarding), segmented tabs (theme, conversation list), the one primary button on sign-in / onboarding / desktop return / system states, confirms (delete login, remove device). Panes and cards are A's liquid surfaces. Not glass, on purpose and by measurement: anything typed into (round 3).
- [x] **2 No upstream sales** — onboarding's business step and calendar are gone. Left: `onboarding/booking-calendar.tsx`, imported only by A's `edition/team-features-dialog.tsx` (request filed).
- [x] **3 Dialogs** — forms on A's `ui/dialog` float with its scrim; confirms on the kit pane. Neither grows from its trigger: the kit's pane rises about its centre and `ui/dialog` scales in place (A's primitive).
- [x] **4 Rows** — title / one meta line / one action or a status pill at the end; no dots on icons; nothing wraps at 390px.
- [x] **5 Healthy preview** — yes.
- [x] **6 Motion** — below. Press and hover feedback comes from A's primitives and the kit; reduced motion verified.
- [x] **7 Polish** — below.

## Critique, round 4

1. **Sign in** — four kit glass buttons at once ran at 2.4 fps here; one glass button alone runs at 30. → beside the company form the provider buttons are plain capsules of the same height and the form's submit is the one glass control (PLAN §2: one glass primary per view). Where providers are the only buttons (one or two, no company form) they stay glass. Fixed.
2. **Sign in, invalid email** — the message's line makes the centred card rise about 10px when it appears. Left: reserving the line would put a permanent gap between field and button.
3. **Name / Standing instructions** — on the CSS float: clean in both themes and at 390px, Cancel then the action, bottom right.
4. **Vault confirm** — the page behind A's confirm is dimmed but still legible (request to A stands).
5. **General** — Skin select is the stock trigger (A's file; request stands). Segmented control's track is faint in light.
6. **Approvals** — body is B's component with CSS switches and its own empty state (request to B stands).
7. Everything else viewed (General, Notifications empty and filled, Vault empty / filled / loading / error, Computer, Setup, gallery, not found, route error, sign-in variants, sign-in request and its error, desktop return, onboarding welcome and name; both themes, both widths): aligned, radii on the scale, no double borders, no overflow at 390px.

## Motion and performance (final)

Same environment and caveat as round 3: headless Chromium on software GL, 8 cores at load average 14–25 from other areas' jobs, no BEFORE motion baseline. No frame capture during these runs.

| Scenario | fps median | p5 | long tasks | longest | CLS |
|---|---|---|---|---|---|
| Scroll `/settings/notifications` | 59.9 | 59.9 | 0 | — | 0 |
| Scroll `/settings`, 390px | 59.9 | 59.9 | 0 | — | 0 |
| Settings sidebar, four pages | 59.9 | 15 | 4 | 96 ms | 0 |
| Name dialog, typing (was 28 long tasks, 2541 ms on the glass pane) | 59.9 | 20 | 1 | 85 ms | 0 |
| Name dialog, 390px | 59.9 | 59.9 | 0 | — | 0 |
| Standing instructions dialog, typing | 59.9 | 15 | 1 | 74 ms | 0 |
| One kit glass button: hover, press (Desktop return) | 29.9 | 12 | 7 | 83 ms | 0 |
| Segmented tabs (kit `GlassTabs`), two switches | 29.9 | 10 | 13 | 2109 ms | 0 |
| Sign in: hover, press, type, invalid email (was 2.4 fps, 35 long tasks, 1066 ms) | 7.5 | 2.7 | 41 | 382 ms | 0 |
| same, dark | 6.7 | 3 | 36 | 486 ms | 0 |
| Onboarding: glass switch twice, Continue, Back | 12 | 5.5 | 32 | 170 ms | 0.0001 |

Reduced motion: name dialog 59.9 fps / 0 long tasks; sign in 59.9 / 0; segmented tabs 59.9 / 0; onboarding 59.9 with 8 long tasks (one of 2.2 s as the page first draws under load); one glass button 59.9 / 1 (52 ms). Nothing is broken or missing with motion reduced.

Against the targets (≥45 fps median on software GL, no long task >100 ms from an interaction, CLS ≤0.02):
- **Met**: scrolling, navigation, both dialogs, rows and disclosure, CLS everywhere.
- **Not met here**: the screens whose interaction is a kit glass control — sign in, onboarding, segmented tabs. One glass button holds 30 fps; cost rises with each glass control on the view and with anything animating near it. These are software-GL numbers on a saturated server and should be re-taken on a real GPU; they are recorded as measured, not as passed.

Frames viewed (16 per clip via ffmpeg): name dialog, segmented tabs, sign in. Dialog: scrim and float arrive together, typing keeps up. Tabs: lens travels and settles without overshoot artefacts. Sign in: entrance is one calm rise; the error line appears with the field's red ring; the card's small rise is item 2 above.

## Remaining known issues

- Kit glass under software rendering (above). Owner of the tabs wrapper and confirm pane: A.
- Requests open with A: glass switch into `ui/switch`, Skin select, confirm scrim, `team-features-dialog` booking calendar. With B: Approvals body.
- Sign-in card rises ~10px when the email message appears.
- `settings-mobile-sidebar` shot was never captured (the mobile trigger's selector changed with A's top bar); the mobile settings sheet is A's `Sheet`.
