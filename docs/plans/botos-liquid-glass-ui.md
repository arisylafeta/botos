# Spec: BotOS Liquid Glass UI System (Fresh Reset)

**Status:** Draft — awaiting Ari's approval before slicing and implementation.  
**References:** [DESIGN.md](../../DESIGN.md), [PRINCIPLES.md](../PRINCIPLES.md), `.claude/skills/liquid-glass/SKILL.md`, `.claude/skills/openbot-liquid-design/SKILL.md`.

---

## 1. Outcome
Give BotOS a cohesive, restrained **Grok Bot + Apple Liquid Glass** interface built directly on the real WebGL2 `liquid-glass` kit (`app/src/components/liquid-glass/`) with zero CSS fakes and zero background-text bleed-through. Every interactive control uses the real optical glass physics tastefully, while text, chats, and side panes stay calm, opaque, and effortless to read.

---

## 2. Locked Decisions (`D1..D8`)

- **D1 — `material="tinted"` is the default for all buttons over UI surfaces (Anti-Bleed Rule):**
  - `material="clear"` snapshots the DOM behind the button (`dom-snapshot.ts`). When used on solid panels, drawers, or over chat transcripts, it refracts underlying prose straight through the button label.
  - **Rule:** Every button on a UI surface (sidebar circles, header pill, Share, agent pane buttons, Settings, dialogs) MUST use **`material="tinted"`** with a clean semantic surface fill (`bg-secondary` / `bg-card` for neutral glass, `bg-primary text-primary-foreground` for primary, `bg-card text-destructive` for danger). This preserves the full WebGL2 specular rim, inner light, and gel press/pull physics with **zero text bleed-through**.
  - `material="clear"` is restricted strictly to controls floating over non-text imagery/media.
- **D2 — One unified WebGL2 button family (`GlassButton` / `GlassIconButton` / `PrimaryButton`):**
  - Every visible button is a circle (icon-only, `rounded-full`) or pill (`rounded-full`) backed by the vendored WebGL2 `GlassButton` — never mixed with flat CSS knockoffs.
  - Paired sidebar controls (`Search` + `+`, `Apps` + `Settings`) stay clean matching `GlassIconButton` circles (or optional `GlassButtonGroup` if explicitly chosen).
- **D3 — Antigravity-style selected-chat pill in the sidebar:**
  - Active/selected conversation rows use `rounded-xl` (`12px`), subtle elevated fill (`rgb(255 255 255 / 0.06)` dark / `rgb(0 0 0 / 0.045)` light), crisp `1px` edge (`rgb(255 255 255 / 0.11)` dark / `rgb(0 0 0 / 0.08)` light), and faint top inner highlight (`inset 0 1px 0 rgb(255 255 255 / 0.08)`).
- **D4 — Tasteful, selective adoption of the `liquid-glass` library (No Glass Overload):**
  - Adopt the real kit components where their motion adds genuine clarity and delight:
    1. **`GlassButton` (`tinted`)** — all buttons (circles + pills, top agent pill with chevron, Share, agent pane, Settings).
    2. **`GlassTabs`** — `SegmentedTabs` (Theme, page-level segmented switches).
    3. **`GlassInput`** — sidebar filter (droplet clear button) and short single-line form fields in Settings/dialogs.
    4. **`GlassDropdownMenu`** — gooey-neck dropdowns for Workspace Apps, Account menu, and composer `+` attachment menu (using dense dark/light backdrop tint so text never collides).
    5. **`GlassSelect`** — Skin picker and Voice picker.
    6. **`GlassDialog`** — Rename conversation, Delete confirmation, Profile/Org dialogs.
    7. **`GlassToaster`** — app-wide liquid toast notifications (`Link copied`, save confirmations, errors).
    8. **`Switch` / `Checkbox`** (`controls/`) — Routines & Settings toggles.
    9. **`GlassAccordion`** — collapsible **Hidden Bots** drawer in sidebar.
  - **Explicitly NOT in v1 (restraint):** `GlassCard` on every list item, `GlassSlideToConfirm` on routine actions, `sweepPage` on normal navigation, or glass/shimmer intensity dials in Settings.
- **D5 — Single-pane Grok Bot spatial hierarchy:**
  - Full-bleed edge-to-edge split: `bg-sidebar` left roster + `bg-background` center chat canvas + `bg-sidebar` right opaque Bot detail pane (opened from the centered top agent pill with chevron; Share button alone on the right).
- **D6 — Open-prose agent messages & calm compact composer:**
  - Agent messages render as `14px` open prose directly on the canvas (no bubble); user messages stay in compact `14px` neutral pills.
  - Multimodal composer stays compact (`24px` min-height), calm on focus (no glow/lift), with `+` dropdown (`Add image`, `Add file`) and built-in Model Swapper + Thinking Effort picker (no routine button).
- **D7 — Kit discipline:**
  - Never edit `app/src/components/liquid-glass/` (vendored MIT). Always key canvas-drawn controls on `useGlassTheme()` so Light/Dark switches redraw cleanly.
- **D8 — Mandatory visual screenshot gate before every deploy:**
  - Every slice must be screenshot-verified in Playwright (Light + Dark, `1440×900` + `390×844`, including open menus and the right-hand agent pane) before merging or deploying.

---

## 3. Schema Gate
**0 new DB tables / 0 new columns.** Pure frontend UI contract in `app/src/`.

---

## 4. Component Contracts (`app/src/components/liquid/`)
All shared wrappers live in `app/src/components/liquid/` and delegate directly to `@/components/liquid-glass`:
- `GlassIconButton`: `material="tinted"` default, neutral `bg-card dark:bg-secondary`, `size="sm" | "md"`, `rounded-full`, `key={useGlassTheme()}`.
- `PrimaryButton`: `material="tinted"`, `bg-primary text-primary-foreground`, `size="sm" | "md" | "lg"`, `key={useGlassTheme()}`.
- `SecondaryGlassButton` (new thin wrapper): `material="tinted"`, `bg-card text-foreground dark:bg-secondary`, `tone?: "default" | "danger"`, for non-primary pills (`Open Bot`, `Pin`, `Delete…`, `Cancel`, top agent pill).
- `SegmentedTabs`: wraps `GlassTabs`, `key={useGlassTheme()}`.
- `GlassSwitch` / `GlassCheckbox`: wraps `controls/Switch` and `controls/Checkbox`, `key={useGlassTheme()}`.

---

## 5. Flows & Invariants
1. **Button over content:** `Surface (bg-sidebar / bg-background)` → `GlassButton material="tinted"` → WebGL rim + specular highlight + solid semantic fill → **zero background prose refracted through label**.
2. **Dropdown over chat/sidebar:** `Trigger` → `GlassDropdownMenu` gooey neck → dense opaque/frosted surface (`>=88%` tint) → **zero text overlap**, **zero Base UI group errors**.
3. **Theme switch:** `Theme toggle` → `useGlassTheme()` changes → keyed WebGL controls remount cleanly with matching Light/Dark optics.

---

## 6. Proposed Slices (Ready After Approval)
- **Slice A (Immediate Fix + Selected Pill):** Switch all `GlassButton` / `GlassIconButton` defaults to `material="tinted"` with clean neutral fills (`SecondaryGlassButton`) to eliminate the text-bleed bug immediately, + add the **Antigravity selected-chat pill** to `channel.tsx`.
- **Slice B (Gooey Menus & Selects):** Wire `GlassDropdownMenu` onto Workspace Apps, Account menu, and composer `+`, + `GlassSelect` onto Settings Skin picker + `GlassToaster` at app root.
- **Slice C (Dialogs, Toggles & Accordion):** Wire `GlassDialog` on Rename/Delete/Name dialogs, `Switch`/`Checkbox` on Settings & Routines, and `GlassAccordion` on Hidden Bots.

---

## 7. Acceptance Checks
1. `bunx biome check` passes with 0 errors and 0 warnings on all modified files.
2. `bun run --filter app build` and `cd app && bun test src/lib/sidebar.test.ts` pass.
3. Playwright screenshot suite verifies **Light + Dark** at `1440×900` and `390×844`:
   - Agent pane buttons (`New conversation`, `Open Bot`, `Pin`, `Delete…`) show **zero chat text bleeding through**.
   - Selected sidebar chat matches the Antigravity pill (subtle fill + crisp `1px` rim + top highlight).
   - Open `GlassDropdownMenu`s have crisp legibility and zero Base UI console errors.
