# Area E — review round 2

Shots: `eshoot.ts` named shots, 1440×900 and 390×844, light and dark (`out/r2`, then `out/r2b` after the fixes). Preview healthy and seeded (`/api/me` 200, seeded Bots in the sidebar); filled states for Vault and Notifications are mocked at the network so rows exist to judge. The machine's three shared heavy slots were contended all round, so the round was shot as two subsets rather than one full sweep.

Merged `liquid-ui-A` at `2480710b` first (layer order now in `index.html`; E's `states/layer-order.ts` shim deleted).

## QA directives (ALL-directives.md, PLAN "QA directives")

- [x] **1. Kit glass visibly in use.** Switches on every E screen are the kit's canvas switch through `settings/glass-switch.tsx` (accessible name by `<label>`, accent = `--ring`). Segmented controls were already `SegmentedTabs` (kit `GlassTabs`). Name and Standing instructions open the kit's `GlassDialog` pane (`settings/glass-form-dialog.tsx`). Confirms (delete login, remove device) are A's `useConfirm()` on the kit. Sign-in, system states, desktop return and onboarding use kit `GlassButton`/`GlassInput`/`GlassActionButton`. Still stock: the Skin select (A's `skins/skin-picker.tsx`, requested).
- [x] **2. No upstream sales.** Onboarding's "OpenBot for Business / Book a demo / Book a call" step is gone with its calendar embed, demo picture and tests; onboarding is Welcome, then the name when it is not known. `?step=selfhost` and a saved step 2 land on Welcome. `booking-calendar.tsx` stays only because A's `edition/team-features-dialog.tsx` still imports it (requested).
- [x] **3. Dialogs.** E's glass form dialog: dim 0.42, pane tint 0.84 and 18px frost, plus a 6px frost over the whole page while open; nothing behind is legible. The kit's pane rises about its own centre (the kit's motion, not ours to change); it does not grow from the row. Asked A to give `useConfirm()` the same scrim.
- [x] **4. Rows.** No status dots on icon corners anywhere in E. Deliveries: title, one meta line, status as a pill at the row's end. Devices and logins: one action at the end. Routing switches are each labelled; on a phone the control drops under the words.
- [x] **5. Healthy preview.** Yes, see above. A blank Setup panel in one dark shot was the route's `beforeLoad` waiting under load: Setup now has a pending shimmer.
- [x] **6. Motion.** Measured in round 3 with the `e-*` scenarios added to `tools/liquid/motion.ts`.
- [x] **7. Polish checklist.** Items below.

## Critique

### Settings
1. **Notifications** — twelve black CSS switches, the loudest thing on the page, and four identical route icons. → glass switches in the accent; an icon per kind.
2. **Notifications, deliveries** — `12/16/2026, 9:12:00 AM` to the second; state buried mid-sentence; the failure in red on top of that. → "Dec 16, 9:12 AM", state as a pill, the reason in the quiet voice.
3. **General** — the name and instructions dialogs were the plain float; page fully legible behind the confirm. → glass pane with a real scrim.
4. **General, 390px** — keyboard shortcuts on a phone, descriptions cut mid-sentence. → section hidden below `sm`.
5. **General** — Skin is a stock select between two glass segmented controls, and its description clips on a phone. → A's file; requested.
6. **Settings sidebar** — active row was a 5% grey fill, unlike the app sidebar's selected row. → `bg-surface-selected`, medium weight.
7. **Setup** — blank panel while the route's check waits. → pending shimmer after 150ms.
8. **Approvals** — body is B's; unchanged this round (request stands).

### Auth
9. **Sign in** — the company button greyed out under an empty field threw a wide smear of shadow under the field. → never disabled for an empty field; pressing it says "Enter your work email".
10. **Sign in, invalid email** — the message was laid over the button, red words through its label. → in the flow between field and button.

### Onboarding
11. The business step (directive 2). → removed.
12. Welcome's switch was the CSS one. → glass switch.

### Carried to round 3
- Motion and performance numbers; reduced motion.
- Sign-in request card: stock checkbox and three small buttons in a row.
- Mobile: routing switches wrap two-and-one.
