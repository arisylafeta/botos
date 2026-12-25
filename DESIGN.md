# Design Contract: Supabots OS

## Core Paradigm — "Tempered-Flat"
Supabots OS is a spatial, multi-agent workspace with a **calm, crisp, tactile** feel. Surfaces balance two distinct geometries so interactive controls read immediately without visual bloat:

- **Round (`rounded-full`):** Strictly for icon-only actions (Voice, Send, `+`, `@`), avatars, status pills, segmented controls, and switches.
- **Rounded-rectangular (`16px`–`22px`):** For tempered slabs — Home action cards, floating composer dock, widgets, and dialogs.
- **Flat & scannable lists:** Lists, tabs, navigation rows, and settings groups stay flat with crisp hairline dividers. Zero bloated card-in-card nesting.

## OS Home Screen (`/board` → `Home`)
A spatial desktop layered cleanly over the full-bleed Bayer-dithered / pixelated landscape:
- **Left column:** Action Deck (prioritized tasks, approvals, and quick actions).
- **Right column:** 2×2 Pinned Pages grid paired with Live Bots status.
- **Bottom center:** Floating Tempered Composer Dock (`16px`–`22px` slab) with circular Voice, Send, and `@Bot` in-place dispatch controls.

## Sidebar
- **Width & material:** Refined `236px`–`252px` rail at `~93%` opaque tempered frost so the landscape breathes softly behind it without compromising text legibility.
- **Navigation hierarchy:** `Home` sits above `Bots` and `Groups`. Active rows use a quiet tonal fill (`--surface-selected`), zero thick borders, and zero decorative random dots.
- **Header:** Compact single row with a circular `+` action button.
- **Bottom accordions:** Collapsible `Capabilities` (no Board entry) and `Settings` accordions.
- **Account footer popover:** Scoped cleanly to Org Switcher, People, Boundaries & Permissions, Identity Providers, and Sign out.

## Pages / Artifact Pane
- **Docking:** Docked flush to the right edge on desktop; slides in as a right-edge sheet on mobile.
- **Launcher:** Capy `+ New tab / Pages` launcher featuring `/` search, an inline quick strip, and collapsible `Pages` & `More` groups.
- **Header controls:** Right-side header controls stay strictly minimal — `+` picker, optional **Maximize** (when provided), and `×` **Close**.

## Settings Surface Rule (Settings v2.1)
Settings screens are utility workspaces, **NOT frosted glass**:
- **Flat, nearly-opaque surfaces:** Remove heavy `backdrop-blur` frost from settings group cards. Use `bg-card/[0.97]` (very, very slightly transparent so the ambient landscape hints softly at the edges) with a crisp hairline border (`border-border`) and subtle shadow (`shadow-xs`).
- **Reduced helper text:** Cut verbose explanatory paragraphs. Keep row labels crisp, tuck page-level context behind the title's `?` info tip, and let self-explanatory controls speak for themselves.
- **Simple monochrome / theme icons only:** Zero colorful rainbow icon circles or heavy tinted badges. Use clean `text-muted-foreground` / `text-foreground` Tabler icons (`stroke={1.75}`).
- **Tightly bunched grouped rows:** Compact row height (`py-2.5`, `min-h-10`) and tighter section spacing (`mt-5`–`mt-6`) with hairline inset dividers.

## Themes & Backdrops
- **Curated generative collection:** `Alpine Dither`, `Sunset Peak`, `Amethyst Ridge`, `Koi Pond`, `Ocean Swell`, `Pixel Ridge`, and `iOS Frost` (legacy built-in IDs migrate automatically to their curated replacements, and legacy backdrop engine IDs remain supported for custom/imported packs).
- **Default visibility:** Mountain and pixelated landscapes remain visible on every screen by default, with an optional **`Calm chat backdrop`** toggle to hide wallpaper inside chat transcripts for distraction-free reading.
- **Theme Studio swatches:** Compact visual preview cards with a crisp selection ring (`ring-2 ring-ring`) and a minimal 1-line pack name — no verbose paragraph descriptions.

## Chat
- Keep existing slim chat cards, open-prose agent replies, charcoal user pills, and clean tool rows intact (a dedicated chat-card pass is scheduled separately).
- Floating pill header and bottom composer maintain scroll-fade legibility over transcripts.

## Tokens, Typography & Contrast
- **Semantic tokens only:** Use CSS custom properties (`--background`, `--card`, `--popover`, `--foreground`, `--muted-foreground`, `--ring`, `--border`, `--destructive`). Never hard-code hex colors in components.
- **Typography:** Clean geometric sans for UI, tabular numerals (`tabular-nums`) for timestamps and counts, tight heading tracking. Primary row titles `13px`–`14px` medium; secondary metadata `12px` muted.
- **Contrast floor:** Minimum `4.5:1` WCAG AA contrast for all body, label, and menu text in both Light and Dark modes.
- **Pure CSS materials:** All frosted/tempered surfaces use pure CSS (`app/src/liquid.css`, `app/src/theme.css`). WebGL/canvas glass is retired; never reintroduce it.

## Do Not
- **No frosted blur on Settings cards.** Settings groups stay flat and nearly opaque (`bg-card/[0.97]`).
- **No colorful rainbow icon circles** in Settings or Sidebar rows.
- **No card-in-card nesting** or bloated `py-4` settings rows with multi-line helper essays.
- **No decorative random dots** or thick borders on sidebar active states.
- **No extra chrome in the Pages/Artifact pane header** beyond `+` picker, optional Maximize, and `×` Close.
- **No `OpenBot` or `BotOS` strings** in user-facing UI (always **Supabots**).

## Verification Gates
1. **Tempered-Flat geometry:** Icon-only actions and pills are `rounded-full`; slabs (Home cards, composer dock, widgets) are `16px`–`22px`; lists and settings rows are flat with hairline dividers.
2. **Settings crispness:** Zero frosted blur on Settings group cards; monochrome `stroke={1.75}` icons; compact `py-2.5` rows; visual theme swatches with 1-line names.
3. **Legibility & contrast:** `>= 4.5:1` contrast across Light and Dark modes over active landscapes and popovers.
4. **Responsive:** Zero clipping or horizontal overflow at `1440px` desktop and `390px` mobile in both Light and Dark modes.

## Decisions Log
- **2026-12-25 (Tempered-Flat OS & Settings v2.1 Lock-In):** Locked in the Tempered-Flat paradigm (`rounded-full` icon actions + `16px`–`22px` tempered slabs + flat hairline lists); defined the spatial OS Home screen (`/board` → `Home`) with Action Deck, 2×2 Pinned Pages + Live Bots, and floating Tempered Composer Dock; standardized the `236–252px` ~93% opaque sidebar with `Home` above `Bots`/`Groups`, collapsible `Capabilities`/`Settings`, and scoped Account popover; flushed the Pages/Artifact pane to the right edge with Capy launcher and minimal Maximize/Close header; mandated non-frosted `bg-card/[0.97]` Settings surfaces with reduced copy, monochrome `stroke={1.75}` icons, compact `py-2.5` rows, and 1-line visual theme swatches; and established the 7-pack generative theme collection (`Alpine Dither`, `Sunset Peak`, `Amethyst Ridge`, `Koi Pond`, `Ocean Swell`, `Pixel Ridge`, `iOS Frost`) with optional `Calm chat backdrop`.
- **2026-12-20 (Design-system consolidation):** Retired the WebGL2 `liquid-glass/` kit in favour of pure CSS materials; float surfaces documented at `66%–72%` tint + `blur(28px) saturate(180%)`; aligned Popover/Select/Combobox radii.
- **2026-12-18 (Single-Pane Overhaul):** Adopted edge-to-edge split layout, open-prose agent replies, high-contrast charcoal user pills, and `14px` chat text scale.

## The Two-Surface Law
Every screen in Supabots OS belongs strictly to one of two surface regimes — never mix glossy glass chrome into utility surfaces:

- **Surface A — Scenic Glass (Home, Chat, Floating Composer, Mobile Dock):**
  - Lives directly over the Bayer-dithered / generative landscape.
  - Uses pure CSS frosted materials (`chat-glass`, `.liquid-btn-glass`, `.liquid-btn-glass-primary`) with **Whisper Hairline (`0.5px`)** inset rims in Dark mode (`border: none; box-shadow: inset 0 0 0 0.5px rgb(255 255 255 / 0.07), inset 0 0.5px 0 rgb(255 255 255 / 0.08)`), never harsh `1px` bright white borders.
  - `PrimaryButton`, `SecondaryGlassButton`, and `GlassIconButton` are reserved exclusively for Surface A.
- **Surface B — Solid Dark Flat / Slim Panels (Settings, Bot Details, Sheets, Dialogs, Tables, Utility Controls):**
  - Opaque, calm, high-density utility surfaces (`bg-popover`, `bg-card`, `border-hairline`, `backdrop-blur-none`, zero `--glass-highlight` specular rims).
  - Base `<Button>` is flat Surface B (`rounded-md`, `h-8`/`h-7`, `12px`, solid `bg-primary` or flat tonal `bg-foreground/[0.06]`), never `.liquid-btn-glass*`.
  - Tables are slim and borderless (`border-0 bg-transparent`, opaque `h-8` header at `11px` muted, `h-9` rows with `border-b border-border/40`, `px-2.5 py-1.5 text-[12px] tabular-nums`).
  - Active segmented controls and tab pills fill with `var(--primary)` and `text-primary-foreground` so every theme pack harmonizes without hardcoded white chips.

## The Supabots Unslop Ruleset
1. **Strict 4px grid:** All spacing, padding, row heights, and icon slots snap to the 4px grid (`4/8/12/16/20/24/28/32px`). Zero arbitrary pixel nudges like `ml-[17px]` or `size-[22px]`.
2. **4-step type ramp (`11 / 12 / 14 / 16px`):**
   - `11px`: table headers, timestamps, micro-badges, counts.
   - `12px`: secondary metadata, controls, buttons, descriptions, table cells.
   - `14px`: primary body copy, chat prose, row labels.
   - `16px` (or `15px` compact modal titles): section/page titles.
3. **Concentric radius math:** Nested rounded elements follow `r_inner = max(4px, r_outer - pad)` so corners track cleanly without visual pinching.
4. **Single vertical keyline per pane:** Every navigation rail, list, or drawer aligns leading icons, avatars, and text labels onto one consistent x-axis.
5. **`tabular-nums` everywhere numeric:** Apply `tabular-nums` to all timestamps, counts, table cells, badges, and metrics to eliminate jitter.
6. **Sentence case:** Use sentence case for headings, buttons, tabs, and menu labels (proper nouns excepted).
7. **Delete-first copy detox:** Cut AI-slop eyebrow pills, redundant subtitles, and filler hints (`"You can change this anytime in Settings."`). Tuck optional page context behind a `?` `InfoTip` instead of paragraphs.
