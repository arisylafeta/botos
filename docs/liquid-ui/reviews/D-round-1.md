# Area D (Admin) — review round 1

Shots: `tools/liquid/shoot.ts --area D`, 1440×900 and 390×844, light and dark (156 files, `/tmp/shots-D/r1`).
State at the shoot: the helpers' first liquid pass over all Admin screens, merged with `liquid-ui-A` @ `32f43a89`.
The preview runs on Bun 1.4.3 (on 1.3.14 `/api/me` stalls under parallel requests).

## Critique

Cross-cutting

1. **Every text field is invisible** (Vault "Secret", People and Apps search, Learning container ID, New skill, Playground). No fill, no hairline, no radius: a label over nothing. Cause: `components/manage/liquid-parts.css` was imported from a module, reached the page before the app's stylesheet, and its `@layer components` block made `components` the first (weakest) layer, so Tailwind's reset outranked `.liquid-field`. An Area D bug that broke A's primitive.
2. **The floating form bar is see-through** (Learning, New skill, skill detail): rows bleed through it, and on a phone "Save Learning settings" sits on top of the "Bots" heading with no surface behind it.
3. Disabled primary action (What would happen "Check", Playground "Publish") is a muddy grey pill with a halo. Reads as broken glass, not as disabled.
4. Dark theme: the on-state switch is a white track with a black thumb, the loudest thing on Permissions (A's `ui/switch`).

Per screen

5. **Overview**: the two columns start at different heights (left opens with an unnamed card, right with the "Approvals" heading); headed and unheaded groups alternate with no rhythm.
6. **Activity**: at 390px "Started by this deployment" is indented 8px from the line above when the row has no Bot (an empty flex child keeps its gap).
7. **Automatic learning**, 390px: four tabs are wider than the screen, "Recordings" is cut off at the edge.
8. **Permissions**, 390px: descriptions clamp at two lines and end "tell them when…".
9. **App detail**: the first row's mark is 40px beside 32px tiles in the same card, so the two titles have different left edges. Bots are drawn as letter monograms here and on the tool page, but as their orbs on Skills and Learning.
10. **UI component detail**: a component with no preview keeps a 320px stage that only says "This one is only drawn in a conversation."
11. **Boundaries**, **Computers**: with computers off, the preview's policy and fleet routes answer 404 and the lists sit on their shimmer through the retries (~7s) before the notice appears.
12. **Approvals**, 390px: "Commands on members' computers, at most" is squeezed to three lines by its select (B's `approvals/team-settings`, already requested).
13. **Playground**, dark: the sandbox sheet is white (the production renderer's own frame); framed on the wash it reads as intended, but it is still the brightest thing on the page.

Holding up well: People (role select + overflow menu), Permissions grouping and icons, Apps list, Skills list, Identity providers, Providers, Vault, What would happen, the Activity toolbar and table.

## Fixed in this round

- 1: deleted `liquid-parts.css`; `surface.pressable`/`surface.row` are Tailwind utilities on the foundation's tokens and the form bar is `.liquid-float`. Verified with computed styles: fields now have fill, hairline and 10px radius.
- 2: the form bar takes the float fill and blur (78–80% popover over a 32px blur).
- 5: a group's name sits inside its card, so every column starts with a card.
- 6: an empty Bot cell is hidden in the stacked layout.
- 7: the tab row scrolls sideways inside the page gutter on a phone.
- 8: permission descriptions are not clamped under 640px.
- 9: one 32px mark; Bots are their orbs (`AbstractAvatar`) on the app and tool pages.

Open after this round: 3, 10, 11, 13 (round 2); 4 and 12 are requests.
