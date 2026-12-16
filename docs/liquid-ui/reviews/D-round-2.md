# Area D (Admin) — review round 2 (the QA round)

Shots: `tools/liquid/shoot.ts --area D` on the tree merged with `liquid-ui-A` @ `2480710b` (124 files, `/tmp/shots-D/r3`), then per-group re-shoots after the fixes (`/tmp/shots-D/h1r2`, `h2r2`, `h3r2`: 124 route shots and about 190 state shots with menus, dialogs, hover, loading and mocked "full" lists). 1440×900 and 390×844, light and dark.
Preview: healthy and seeded (6 Bots, 6 people, 3 apps, skills, audit entries). Bot computers are off in the preview, so `/api/…/policy` and the fleet answer 404 by design; those screens were also shot with a canned policy and fleet in the browser only (nothing written to the database).

Verdict on the baseline: tidy, and exactly what the QA lead called "clean and default". White cards on grey, stock rows, phone rows that fall apart into loose controls.

## Critique

Team and policy screens

1. **People, 390px**: the role select and "…" drop to a loose second line under a two- or three-line meta. Rows are about 130px tall and ragged.
2. People: the meta can wrap; truncated text has no `title`.
3. **Overview**: rows fill on hover but do not press; a page with a group to itself is a card wrapping one row; grey icon tiles read as a template; the chevron is drawn at reduced opacity.
4. **Permissions, 390px**: the switch floats at the middle of a three-line row, off its label's line.
5. **Identity providers, 390px**: the "Not set up" pill takes a column from the SCIM sentence, which wraps to four lines and is cut off.
6. **Providers, 390px**: the "Models not read" pill squeezes the provider's name onto two lines.
7. **Boundaries**: "The boundary could not be read." with a Try again that can never succeed when Bot computers are off.
8. Boundaries read failure, 390px: text and button are top-aligned with different padding from the page's notice.
9. Boundaries list, 390px: the "Stopped actions" sentence is clamped mid-phrase.
10. Rule detail and Reviewer guidance: "Remove" asks through a hand-built `ui/dialog`.
11. Add rule: the five "Start from" tiles are `aria-pressed` buttons.
12. **Approvals, 390px**: "Commands on members' computers, at most" is squeezed to three lines by its select (Area B's `approvals/team-settings`).
13. Describe pages, What would happen, Guidance, Playground: the disabled primary action is a muddy grey pill with a halo (faded tinted glass keeps its rim).
14. Permissions, dark: the on-state switch is a white track with a dark thumb.

Apps, Vault, Computers, Skills

15. **Apps list, 390px**: a connected row's standing sits on a loose line far under the name; a row with no summary draws an empty description, so its name is off-centre.
16. Apps list: the "Explore" tiles are grey inset slabs, not pressable cards.
17. "Needs setup", "Built in", "Self-registered", "Microsoft Entra" and "N approved" are hidden on a phone.
18. **App detail, 390px**: the effect pill squeezes tool descriptions to three words; the grant count is hidden; the token row truncates; Refresh and Grant crowd the heading.
19. App detail: "By Bot" is an orphan heading, and eight rows repeat the same instruction.
20. Grant dialog: the "Changes things" heading is set in the pale warning colour.
21. Tool page, 390px: the Effect pill squeezes its sentence to four lines.
22. **Vault rows, 390px**: status and Revoke on a loose second line; Revoke cannot be taken back and never asks.
23. Skills list, 390px: titles wrap to two lines and the pill squeezes the text.
24. Skill detail: "Save changes" sits inside the first card, above the Tools rows that the same Save writes.
25. Skill form puts help under the control; the credential form puts it above.
26. **Computers**: "feature off" (404) draws a red "Couldn't load" with a Try again that cannot work.
27. Computers rows, 390px: Update, Stop browser and Reset wrap into two lines of buttons.
28. "Stop inactive computers now" wraps under its row on a phone.
29. Bot page: the Describe card nests `PageRows` and a notice card inside a `PageCard`.
30. Cancel is `ghost` in the Computers dialogs and `outline` everywhere else.

Learning, Routines, Playground, UI components, Activity

31. **Activity**: the saved views are a hand-rolled `aria-pressed` pill row.
32. Activity: the table is a card inside a card, with a double edge and a `bg-muted` header slab.
33. Activity, 390px: a stray 8px indent on "Started by…", a tall gap under the title, the decision as plain grey text.
34. Activity, 1440px: "Started by this deployment" wraps to two lines while the What column sits mostly empty.
35. Activity: the loading shimmer has a grey slab for a header and does not match the phone layout.
36. A stale answer is faded with `opacity-60` on muted text.
37. **Automatic learning, 390px**: the fourth tab, "Recordings", is cut off at the screen edge.
38. Learning, 390px: a proposal row's status pill squeezes the description into two short truncated lines.
39. "Who approves…" row title is centred on a phone (a `<button>` row inherits `text-align: center`).
40. "Other files" in the skill dialogs is the browser's `<details>` triangle with no hover or press.
41. The floating Save bar lets page text read through it on a phone.
42. **Playground**: Delete is a hand-built yes/no dialog with a ghost Cancel.
43. Playground, 390px: a saved row's two actions wrap under the name.
44. Playground, dark: the white sandbox sheet floats unlabelled on the stage.
45. Playground: the label "HTML" repeats directly under the "HTML" tab; code is 12px.
46. **UI component detail**: the preview is a card holding a second rounded stage.
47. UI components list: tile titles have no `title`, and are `h4` directly under the `h1`.
48. Recording view: "Action Recording" is title case.

## Fixed in this round

- 1, 2: on a phone a person is one line: initials, name, one clamped meta line (whole text in `title`), a role pill and one "…" menu holding Make admin / Make member, Stop computers and Remove access. The desktop keeps the role select and the menu.
- 3: a single-page group is one pressable glass card (`<a>`); rows in group cards press; tiles take a tint from `--ring`; the chevron is full strength and nudges on hover.
- 4: the switch sits on the title's line on a phone (Permissions, Require SSO, Trial mode).
- 5, 6: status pills moved to the title line (SCIM) or under the meta on a phone (Providers); names truncate with a `title`.
- 7, 26: a 404 from a feature that is off draws a designed state with one way forward ("Boundaries need Bot computers" → Open Computers; "Bot computers are off"), with no retry and no second request. Any other failure keeps the alert with Try again.
- 8, 9: one notice layout; sentence unclamped under 640px.
- 10, 22, 42: Remove (rule, guidance), Revoke (Vault) and Delete (Playground) ask through `useConfirm()` (kit `GlassDialog`). Revoke is a new confirm: it cannot be taken back.
- 13: `PrimaryAction` draws a flat quiet capsule of the same size while disabled instead of faded glass.
- 15, 17, 18, 21, 23: one "standing" element per row: beside the text from 640px, tucked under it on a phone; everything that was hidden on a phone is shown; titles truncate with `title`.
- 16: Explore tiles are pressable glass cards.
- 19, 20: "By Bot" has one explaining line and each row says what that Bot holds; the warning heading is foreground text with a warning icon.
- 24, 25: Save is the floating form bar that appears on the first change ("Unsaved changes", Discard); label, help, control, error in that order everywhere.
- 27, 28: one "…" menu on a phone, inline buttons from 640px; "Stop now" keeps its accessible name.
- 29, 30, 46: no card in a card (inset rows, inset stage with a hairline ring); every Cancel is `outline`.
- 31: the views are `SegmentedTabs` (the kit's travelling lens) from 1280px and a select below, where five tabs do not fit beside the sidebar.
- 32–36: the table container is the one card; phone rows are a two-column grid with the decision as a `StatusPill`; the Bot column has room at 1440px; the shimmer matches both layouts; no reduced-opacity text.
- 37: four tabs fit at 390px (the first is "Setup" on a phone, named "Participation" for a screen reader).
- 38–40, 43–45, 47, 48: pill on the title line; left-aligned button rows; our own disclosure row; a "…" menu on a phone; the sandbox sheet is a captioned figure with a "Sandbox" pill; 13px mono; headings in order; sentence case.
- 41: the form bar's fill is 92% of the popover colour over its blur.

## QA directives

| # | Directive | State after this round |
|---|---|---|
| 1 | Kit glass visibly in use | Tabs/views: `SegmentedTabs` on Learning, Activity, Identity providers, Playground. Primary actions: tinted kit glass. Yes/no confirms: kit `GlassDialog` through `useConfirm()` (rule, guidance, Vault, Playground). Pressable cards: the foundation's interactive glass. Left on `ui/dialog`: Reset/Update computer and Delete skill (tests read `role="dialog"` and the dialog title's slot); they still get the foundation's scrim and grow-from-trigger |
| 2 | No sales/marketing | None in Area D's files (grep for "Book a call", "sales", "calendar") |
| 3 | Dialogs | Cancel first, primary last, `outline` Cancel everywhere; long content scrolls in a child; no dialog in a dialog |
| 4 | Rows | No status dots on icon corners (Activity's dot column is hidden on a phone and the decision is a pill); phone rows have one "…" menu; switches sit on their label's line |
| 5 | Healthy seeded preview | Yes. Feature-off screens are designed states, and their loaded states were shot with canned reads |
| 6 | Motion | Rows fill and press, cards press with the pointer light, buttons are primitives or kit; numbers in round 3 |
| 7 | Polish checklist | Done per screen; open items below |

Open after this round: 11 (the tiles are described choices, not tabs: kept as pressable cards), 12 (Area B's file, requested), 14 (Area A's switch: fixed by A in `10b4cd7d`, verified in round 3).
