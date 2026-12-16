# Area E — review round 1

Shots: `eshoot.ts` (area E's named shots with mocked states), 1440×900 light and dark for all 37 shots, 390×844 light for 22 of them (the machine was saturated and the run was cut; mobile is completed in round 2). Viewed as light | dark sheets.

State before this round: system states, auth shell, sign-in, desktop return, sign-in request, onboarding, Setup, Computer and the gallery were already on liquid surfaces; General, Notifications, Vault and Approvals still drew the old controls inside A's restyled page parts.

## Critique

### Settings
1. **General** — "Dark theme" is a switch: a switch says on/off, the choice is Light or Dark. Should be the segmented control.
2. **General** — "Message list emphasis" sits in a second card under Appearance with a centred bordered preview floating in it; two cards for one topic, and the preview has a hard 1px border (double border inside a card).
3. **General, 390px** — the Select beside "Message list emphasis" squeezes the label to three lines and truncates the description ("stands out i…"); Skin's description is clamped mid-sentence.
4. **General** — keycaps are bordered `rounded-md` chips, off the radius scale and with a border the rest of the page no longer has.
5. **General dialogs** — the name form's label is a bare `<label>` at body weight; error and saved lines are loose red/grey sentences.
6. **Notifications** — three stacked empty states with the dot grid fill the whole page: it reads as a wireframe. Each should be one quiet row in the section's card.
7. **Notifications** — nothing at all while loading (sections pop in), errors are bare red sentences without Retry.
8. **Vault** — failure is one red sentence, "Reload the page", no Retry. Loading draws nothing. Delete is a text-size ghost button, not an icon button.
9. **Approvals** — the body belongs to B (`components/approvals/settings`): a link sentence floating with no container, a 5-line grey paragraph, an empty state followed by a second "Add a rule" row. Filed to B; E only owns the route and `TeamBotConsents`, whose Reset was an outline button and whose error was red text.
10. **Setup** — reads well. Pills, code chips and the meter are on tokens.
11. **Computer / gallery** — read well in both themes.

### Auth
12. **Sign in, light** — clear glass provider buttons over the calm pane have nothing to bend: thick bevel rings, muddy. **Dark** — they come out as pure black slabs, darker than the pane behind them (surfaces must get lighter as they come forward). Same for the email field.
13. **Sign in** — the disabled tinted button throws a wide grey shadow under the email field (looks like a smear).
14. **Sign-in request** — sections are 80px apart inside one card (`mt-0` did not beat `md:mt-10`, plus the 32px gap): sparse and disconnected.
15. **Desktop return, not found** — good. One action, calm.

### Onboarding
16. **Name step — the name field is invisible** (no fill, no border): a blocker. The label is there, the field is not.
17. Welcome / Business steps hold up in both themes; the left pane is a little empty below the form at 900px but the action is anchored, acceptable.

### System states
18. The "route error" shot did not show an error (the mock did not make the route throw). Re-shot in round 2 with a body the screen cannot draw.

### For A
19. Dark backdrop shows a vertical seam about 72% across the window (two washes meeting with a hard edge), visible behind sign-in, onboarding and the panel.
20. A faint blurred lozenge sits at the top right of the panel on every settings page (about 1265,70 at 1440px).

## Fixed in this round
1–4, 6–8, 9 (E's part), 12, 14. The rest carry to round 2.
