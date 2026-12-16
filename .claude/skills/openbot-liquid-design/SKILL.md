---
name: openbot-liquid-design
description: The taste and engineering rules for using liquid glass in OpenBot's web app — curved splits instead of straight dividers, the radius scale, frosted panes over an ambient backdrop, 32px/40px glass controls, glass shimmers for loading, thin wrappers in components/liquid over the untouched kit in components/liquid-glass, and checking both themes at desktop and 390px. Use when putting glass on a screen, choosing between a glass control and a components/ui primitive, adding a wrapper or a liquid.css utility, building a loading state with shimmers, or reviewing a diff that touches app/src/components/liquid*, app/src/liquid.css, or adds backdrop-filter, border-b/divide-y between sections, or a hard-coded colour under app/src. Don't use for which kit component fits a need or its exact props (that is liquid-glass), for words on screen (openbot-copy), for page structure (openbot-screen-layout), or for data loading (openbot-data-access).
---

# OpenBot Liquid Design

Ported from Ari's ReBattery Command Center design contract (`apps/agents-cc/DESIGN.md`) and its engineering rules (`PRINCIPLES.md`). ReBattery's brand (the lime accent, its palette, its request and email screens) was removed. What is left are the rules that make glass read well, written for OpenBot's stack. This is a **direction for screens being moved to glass**, not a description of today's screens: phase 1 only made the kit available.

## When To Use

- Putting a glass control (`@/components/liquid-glass`) or a frosted pane on a screen.
- Adding to `app/src/components/liquid/` or `app/src/liquid.css`.
- Reviewing a diff that brings in `backdrop-filter`, straight full-width dividers, hex colours or a new radius under `app/src`.

## 1. Curved splits, never straight lines

Every boundary between regions is curved, soft or tonal. It is never a full-width straight rule.

- No edge-to-edge `border-b`, `border-t` or `divide-y` between pane headers, tab bars, detail sections, event rows or a composer.
- Separate regions with nested rounded surfaces, vertical rhythm (`space-y-2.5` / `space-y-3`) or tonal contrast between OpenBot's own surfaces (`--background` → `--card` → `--muted`).
- Composers, previews and detail groups sit as self-contained rounded cards inset in their parent's padding. They are not docked behind a hairline.

### Radius scale

| Surface | Radius |
| --- | --- |
| Frosted pane (`SurfacePane`, `.glass-pane`) | `14px` |
| Outer card that holds an inner card | `16px` |
| Inset cards inside a pane | `12px` |
| Floating composer | `14px` |
| Nested items (rows, chips, inputs) inside a `12px` card | `8px`–`10px` |
| Segmented controls, avatars, status dots, pills | `full` |

Concentric rule: an inner radius equals the outer radius minus the padding between them.

## 2. Surfaces

- **Ambient backdrop:** `.glass-backdrop` (`--glass-frame-gradient` in `liquid.css`) lays soft washes from OpenBot's `--ring` over `--background`. Clear glass needs something to bend. Over a flat colour it reads as a grey button.
- **Frosted panes:** `SurfacePane` (`.glass-pane`) has a `24px` blur, a translucent `--card`, a hairline border and a top highlight. They are for the main list pane and a drawer shell, not for every card.
- **Colour comes from tokens only:** `--primary`, `--destructive`, `--success`, `--muted-foreground`, `--border` and `--ring`, or Tailwind's matching classes. Never hard-code hex, so the three skins (`app/src/skins`) and dark mode stay right. Tinted glass takes its colour from a `bg-*` class on the control.
- **Spend boldness in one place:** one tinted or solid primary action per view. Everything else is clear glass or a plain primitive.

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
