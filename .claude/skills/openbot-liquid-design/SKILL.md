---
name: openbot-liquid-design
description: The taste and engineering rules for using liquid glass in OpenBot's web app — curved splits instead of straight dividers, the radius scale, frosted panes over an ambient backdrop, 32px/40px glass controls, glass shimmers for loading, thin wrappers in components/liquid over the untouched kit in components/liquid-glass, and checking both themes at desktop and 390px. Use when putting glass on a screen, choosing between a glass control and a components/ui primitive, adding a wrapper or a liquid.css utility, building a loading state with shimmers, or reviewing a diff that touches app/src/components/liquid*, app/src/liquid.css, or adds backdrop-filter, border-b/divide-y between sections, or a hard-coded colour under app/src. Don't use for which kit component fits a need or its exact props (that is liquid-glass), for words on screen (openbot-copy), for page structure (openbot-screen-layout), or for data loading (openbot-data-access).
---

# BotOS Liquid Design

Read the repo-root [DESIGN.md](../../DESIGN.md) first — it is the authoritative taste contract and evaluator checklist for BotOS UI. This skill encodes the engineering rules that enforce `DESIGN.md` across `app/src/`.

## When To Use

- Putting a glass control (`@/components/liquid-glass`) or floating surface on a screen.
- Adding to `app/src/components/liquid/` or `app/src/liquid.css`.
- Reviewing a diff that brings in `backdrop-filter`, background gradients, dropdowns/popovers, straight full-width dividers, hex colours, or rectangular buttons under `app/src`.

## 1. Curved splits, never straight lines

Every boundary between regions is curved, soft or tonal. It is never a full-width straight rule.

- No edge-to-edge `border-b`, `border-t` or `divide-y` between pane headers, tab bars, detail sections, event rows or a composer.
- Separate regions with nested rounded surfaces, vertical rhythm (`space-y-2.5` / `space-y-3`), soft scroll `mask-image` fades under floating chrome, or tonal contrast (`--background` → `--card` → `--muted`).
- Composers, previews and detail groups sit as self-contained rounded surfaces inset in their parent's padding.

### Shape & Radius scale

| Surface | Radius |
| --- | --- |
| All buttons (icon-only or labeled), composer, header chips, segmented controls, pills | `full` (strictly circles or pills) |
| Frosted pane (`SurfacePane`, `.glass-pane`) | `14px` |
| Outer card that holds an inner card | `16px` |
| Inset cards inside a pane | `12px` |
| Popovers, dropdown menus | `16px`–`20px` |
| Nested items (rows, menu items, inputs) inside a card | `8px`–`12px` |

Concentric rule: an inner radius equals the outer radius minus the padding between them.

## 2. Surfaces & Dropdown Legibility

- **Calm neutral canvas by default:** Do not paint heavy multi-corner colour washes behind the workspace. `--glass-frame-gradient` stays calm/neutral by default; subtle ambient glow is opt-in via the user's Appearance glass/shimmer setting.
- **Glass only on floating chrome:** Apply `backdrop-filter`, specular top rims (`inset 0 1px 0`), and depth shadows to floating controls (top pills, composer, popovers, menus, dialogs). Never stack glass-on-glass.
- **Dense "Regular" glass for dropdowns and popovers:** Any floating surface that opens over text MUST use high tint opacity (`86%–92%` in dark, `84%–88%` in light) + strong blur (`24px–32px`) + `saturate(160%–180%)` + `1px` specular rim + deep shadow so background text never bleeds through or collides with menu labels.
- **Colour comes from tokens only:** `--primary`, `--destructive`, `--success`, `--muted-foreground`, `--border` and `--ring`, or Tailwind's matching classes. Never hard-code hex, so all skins (`app/src/skins`) and dark mode stay right.
- **Spend boldness in one place:** one tinted or solid primary action per view. Everything else is quiet tonal or clear glass.
- **User-controllable Glass & Shimmer:** Honor root CSS custom properties for glass intensity (`Matte` / `Subtle` / `Liquid`) and shimmer/glow strength, plus `prefers-reduced-transparency` and `prefers-reduced-motion`.

## 3. Controls and sizing

- **Top bars:** compact `32px` controls (`size="sm"`), on a single quiet row.
- **Action rows:** a matched `40px` height. Icon-only actions are `GlassIconButton size="md"` (round, `w-10`). Danger is `tone="danger"` (`--destructive` on hover), not a red fill.
- **Tabs:** one `SegmentedTabs` (the travelling lens) everywhere a view switches between two to five siblings, in the top bar and in a drawer header alike.
- **A deliberate, irreversible send:** `GlassSlideToConfirm`, with the real promise passed in.
- **Drawers:** resizable on desktop (`380px`–`820px`, default `520px`) and full-bleed over the backdrop on mobile.
- Respect `prefers-reduced-motion`. The kit freezes its own glass; `liquid.css` stops the shimmer.

## 4. Loading, error and empty

- **Loading:** a layout-matched shimmer (`ShimmerBar`, `ShimmerText` inside `Loading`, from `@/components/liquid`) plus a React `<Suspense>` boundary, so nothing jumps or flashes blank. Build one shimmer per screen layout in the screen's own folder, not in the kit.
- **Error:** visible, never a silent catch. Say it with the app's toast or an inline notice in `openbot-copy`'s words.
- **Empty:** quiet, honest copy with one clear next action.

## 5. Kit discipline

1. **Never edit `app/src/components/liquid-glass/`.** It is the MIT kit, copied verbatim with its licence headers. Biome skips it. Customise through props, `className`, `--glass-tint` and wrappers.
2. **One wrapper per shared need**, in `app/src/components/liquid/`, varied by clean props (`size`, `tone`, `options`). Check `components/liquid/index.ts` before adding another. A wrapper that one screen alone needs stays with that screen.
3. **Key canvas-drawn controls on the theme** (`key={useGlassTheme()}`) so a theme switch redraws them.
4. **Delete what a glass component replaces in the same commit.** Do not leave a glass and a plain version of the same control side by side.

## Anti-patterns

- Straight full-width `border-t`, `border-b` or `divide-y` between sections, tabs or rows.
- Hex colours or raw palette literals (`bg-zinc-900`) in place of tokens.
- Glass on everything: panels, sidebars and tables are plain; glass is for controls, a few panes and small cards.
- Clear glass over a flat page with nothing to bend.
- Edits inside `components/liquid-glass/`, or a second copy of a kit component "slightly tweaked".

## Review checklist

- [ ] Curved splits only; radii follow the scale and are concentric.
- [ ] Tokens only; correct in light, dark and every skin.
- [ ] Uses `@/components/liquid` wrappers or the kit as-is; the kit is untouched.
- [ ] Loading uses a layout-matched shimmer; errors are visible; empty states have one action.
- [ ] Checked at 1440px and 390px, in both themes.
