# Design Contract: SupaBots

## Product and feel
SupaBots is a self-hosted, multi-agent workspace for builders and power users. The mood is **calm, tactile, restrained, and crisp**, closer to **Grok Bot**'s quiet high-contrast dark workspace elevated with subtle Apple Liquid Glass chrome on floating controls. Avatars and conversation content carry the screen; chrome stays quiet.

## Surfaces
- **Web workspace (`app/`):** Tokens in [app/src/theme.css](app/src/theme.css) and [app/src/liquid.css](app/src/liquid.css); conversation surfaces in [app/src/components/channels/chat-liquid.css](app/src/components/channels/chat-liquid.css).
- **Glass primitives (`app/src/components/liquid/`):** Pure CSS frosted glass (`.liquid-btn-glass`, `.liquid-float`, `.liquid-field`) plus thin React wrappers. The vendored WebGL2 `liquid-glass/` kit has been retired; do not reintroduce canvas glass.
- **Avatars (`packages/avatars/`):** Free-floating 5B matte-3D / Liquid Glass SVGs (no circular avatar frames).

## Shape and type
- **Buttons:** Strictly **circles** (icon-only, `rounded-full`) or **pills** (labeled buttons, header chips, composer, `rounded-full`). No rectangular `rounded-xl` buttons.
- **Surfaces:** Concentric radii from `--radius` (`10px`) in `liquid.css`: rows `10px–14px`, cards/bubbles `14px–16px`, popovers/menus `16px–20px`, dialogs `22px`.
- **Typography:** Clean geometric sans for UI, tabular numerals for timestamps/counts, tight tracking on headings. Primary row titles `14px` medium; secondary previews and group labels `12px` muted.

## Colour
- **Tokens only:** Use semantic CSS tokens (`--background`, `--card`, `--popover`, `--foreground`, `--muted-foreground`, `--ring`, `--destructive`). Never hard-code hex colors in components.
- **Calm neutral canvas:** Dark mode sits on a deep neutral charcoal canvas (not heavy multi-corner colour washes). Light mode sits on clean soft off-white.
- **Single accent (`--ring`, `#3291FF` default):** Reserved for active/primary actions, unread dots, working indicators, and focus rings.
- **Contrast floor:** Minimum `4.5:1` for all body and menu text in both light and dark modes.

## Liquid Glass & Dropdown Legibility Rules
1. **Glass only on floating chrome:** Apply blur, specular edge highlights (`inset 0 1px 0`), and depth shadows to floating controls (top header pills, composer, popovers, dropdowns, dialogs). Never smear glass across static content panes or stack glass-on-glass.
2. **Frosted float glass for text menus:** Popovers, dropdowns, selects and comboboxes (`.liquid-float`) use **`66%–72%` tint opacity** over `blur(28px) saturate(180%)` + `1px` specular rim + deep shadow (`0 16px 40px rgb(0 0 0 / 0.55)`). Background text must never bleed through or visually collide with menu labels.
3. **Scroll fade under floating chrome:** Scrolling transcripts and lists must use a soft `mask-image` fade under floating header/footer pills so text dissolves cleanly instead of clipping hard behind glass.
4. **User-controllable Glass & Shimmer:** Expose Appearance settings for **Glass intensity** (`Matte`, `Subtle` default, `Liquid`) and **Shimmer / ambient glow** (off to high) via root CSS variables, and honor `prefers-reduced-transparency` / `prefers-reduced-motion`.

## Components & Layout
- **Sidebar top bar:** Clean, compact single row with circular `Search` (inline filter) and `+` (new conversation) buttons. No oversized hero header or redundant person block.
- **Sidebar roster:** Dense rows (`~44–48px` height, `32px` free-floating avatar, 1-line name + 1-line truncated preview). Active row uses a quiet tonal pill fill (`--surface-selected`), no loud border.
- **Hidden Bots:** Collapsible `Hidden Bots` section with count at the bottom of the sidebar so muted/archived bots stay out of the main list.
- **Chat chrome:** Floating pill header (`[avatar] Name`), floating pill actions (`Share`, etc.), and a full-pill bottom composer with circular icon controls.

## Do
- Use curved splits, tonal contrast, and spacing instead of edge-to-edge `border-b` / `divide-y` rules.
- Keep one primary action per view; make secondary actions quiet ghost/glass pills.
- Check both Light and Dark themes at `1440px` and `390px` before finishing any UI slice.

## Do not
- **No harsh blue focus borders on inputs:** Use liquid specular rim highlights + subtle glass lift (`liquid-field` / `chat-glass-focus`) instead of a hard blue outline ring.
- **No big ambient background gradients** by default. Heavy 4-corner radial washes muddy dark mode and distract from avatars and content.
- **No under-frosted (`<66%` tint or `<28px` blur) dropdowns or popovers** over scrolling text.
- **No rectangular buttons** where circles or pills belong.
- **No oversized sidebar rows or stacked glass-on-glass.**
- **No WebGL/canvas glass.** The `liquid-glass/` kit is retired; all glass is CSS in `app/src/liquid.css`.

## Approved reference screens
- **Grok Bot dark desktop workspace** (saved in design session): Reference for neutral dark canvas, compact sidebar density, `Hidden Bots` footer section, floating pill header with scroll fade, pill composer, and circular icon buttons.

## Gates (checked by evaluator)
1. **Zero text collision:** Open dropdowns/popovers over chat text have crisp, unobstructed legibility (`>= 4.5:1`).
2. **Calm canvas:** No loud multi-corner gradient washes behind the sidebar or chat transcript in default mode.
3. **Button geometry:** Every visible button is either a circle (`rounded-full`, 1:1) or a pill (`rounded-full`).
4. **Sidebar density:** Rows are compact (`<= 52px`), top bar is single-row compact, and `Hidden Bots` collapses cleanly.
5. **Responsive & dual-theme:** Clean layout with zero clipping or overflow at `1440px` and `390px` in both Light and Dark modes.

## Decisions log
- **2026-12-18 (3):** Agent replies render as open prose directly on the canvas (no bubble); user messages stay in dark charcoal pills; chat text scale reduced from `16px` (`text-base`) to `14px` (`text-sm`).
- **2026-12-18 (Single-Pane Grok Bot Overhaul):** Replaced the double-pane floating inset card shell with a full-bleed edge-to-edge split layout (`bg-sidebar` + `border-r border-sidebar-border/60` + `bg-background` canvas); switched default Light (`#f6f6f7` sidebar / `#ffffff` canvas) and Dark (`#0a0a0c` sidebar / `#101013` canvas) tokens to crisp Grok Bot neutrals with `#3291FF` accent; collapsed the tall 7-row sidebar footer card into a single-row bottom bar (`AccountMenu` + circular `Workspace / Apps` dense-glass dropdown with attention/recording indicator + circular `/settings` quick-link); fixed `GlassInput` WebGL pill shadow clipping during search expand; and updated chat bubbles to high-contrast dark charcoal user pills (`#18181b` light / `#26262b` dark) paired with soft matte neutral bot cards (`#f3f3f5` light / `#18181c` dark).
- **2026-12-20 (Design-system consolidation):** Retired the WebGL2 `liquid-glass/` kit in favour of pure CSS frosted glass; float surfaces documented at `66%–72%` tint + `blur(28px) saturate(180%)`; `SelectTrigger variant="pill"`, `GlassIconButton tone="primary"`, and Combobox/Popover radii aligned with Select/DropdownMenu (`12px` panel, `8px` items).
