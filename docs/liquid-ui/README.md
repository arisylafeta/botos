# Liquid UI kit

OpenBot's web app (`app/`) carries a liquid glass UI kit: WebGL2 glass controls, a few wrappers and the CSS utilities that go with them. In this phase the kit is **available and compiling, and no screen uses it yet**. Screens move to it in later changes.

## What is where

| Path | What | Origin | Licence |
| --- | --- | --- | --- |
| `app/src/components/liquid-glass/` (37 files + `LICENSE`) | The kit: engine, `GlassButton`, `GlassActionButton`, `GlassTabs`, `GlassBadge`, `GlassCard`, `GlassButtonGroup`, `GlassSlideToConfirm`, `GlassSelect`, `GlassDropdownMenu`, `GlassPopover`, `GlassMenu`, `GlassSearch`, `GlassInput`, `GlassDialog`, `GlassAccordion`, `GlassToaster`/`toast`, `GlassDateReel`, `sweepPage`, and the canvas controls `Switch`, `Checkbox`, `RangeSlider` | [Liquid Glass UI](https://github.com/bilalgursen/liquid-glass) v3.2, commit `cb74e81` (2026-12-10), copied byte for byte | MIT © 2026 Bilal Abdullah Gürşen, with two files MIT © 2026 Jakub Antalik and two ports of MIT code by Noman Ijaz (see [Third-party notices](#third-party-notices)) |
| `app/src/components/liquid/` | OpenBot wrappers: `SegmentedTabs`, `GlassIconButton`, `SurfacePane`, `ShimmerBar`, `ShimmerText`, `Loading` | Ari's ReBattery Command Center (`apps/agents-cc/src/components/ui/`), adapted | MIT (this repo); Ari's own code |
| `app/src/hooks/use-glass-theme.ts` | OpenBot's light/dark as the kit's `"light" \| "dark"` | new, replaces ReBattery's `lib/theme.ts` | MIT (this repo) |
| `app/src/liquid.css` (imported by `styles.css`) | `.glass-pane`, `.glass-shimmer-bar`, `.glass-backdrop`, `--glass-frame-gradient` | ReBattery's `globals.css`, re-expressed on OpenBot's shadcn tokens and `.dark` | MIT (this repo); Ari's own code |
| `app/package.json` | `@ui-sdk/core`, `@ui-sdk/react` pinned at `0.1.0-beta.13` (the behaviour under the kit: focus, keyboard, ARIA) | npm, vercel-labs/ui | Apache-2.0 |
| `.claude/skills/liquid-glass/` | The kit's own agent skill (pick by verb, props, layout recipes), with an "In OpenBot" section | bilalgursen/liquid-glass `skills/liquid-glass` at `cb74e81` | MIT © Bilal Abdullah Gürşen (`LICENSE` beside it) |

`biome.json` skips `app/src/components/liquid-glass`, as vendored code. Its files keep upstream's formatting so that a later upgrade is a clean copy.

## How it came over

1. ReBattery's Command Center (`arisylafeta/rebattery`, `apps/agents-cc`) installed the kit verbatim in commit `3e3bbbb` and never changed it.
2. A byte-for-byte comparison showed that rebattery's 37 files equal upstream commit `cb74e81`, **except that the shadcn registry install had stripped each file's leading comment block**. In two files that block is a third party's MIT notice that must be kept.
3. So the files here were taken from upstream `cb74e81` itself. That is the same code as ReBattery's, with the headers and notices intact.
4. The wrappers, CSS and design rules are Ari's own ReBattery code, adapted: OpenBot's `.dark` theme in place of `data-theme`, shadcn tokens in place of ReBattery's palette, the ReBattery lime accent dropped, and Biome formatting.

Not brought over: ReBattery's screens and domain cards, its brand palette and assets, `AgentAvatar` with `bloub-react` (MIT, not part of the glass kit), and the layout-specific shimmers. The inventory with a verdict for every piece is kept outside the repo, in the phase 1 working notes.

## Using it

```tsx
import { GlassButton, GlassTabs } from "@/components/liquid-glass";
import { GlassToaster, toast } from "@/components/liquid-glass/glass-toast";
import { SegmentedTabs, SurfacePane, GlassIconButton } from "@/components/liquid";
```

Read `.claude/skills/liquid-glass/SKILL.md` before using a component. Never edit `components/liquid-glass/`: wrap it in `components/liquid/`.

To upgrade the kit, copy a whole upstream commit's `src/components/liquid-glass/` folder over this one, keep the `@ui-sdk/*` versions that commit expects, and update the commit hash in this file and in the skill. Do not use the shadcn registry command, because it strips the licence headers.

## Third-party notices

- **Liquid Glass UI**, Copyright (c) 2026 Bilal Abdullah Gürşen. MIT. Full text: `app/src/components/liquid-glass/LICENSE`.
- **Distortion Waves 0.1.0** ([libraries.dev/waves](https://libraries.dev/waves), github.com/Jakubantalik/Libraries.dev), Copyright (c) 2026 Jakub Antalik. MIT. Taken whole into `glass-wave-model.ts` and `glass-wave-renderer.ts`. The licence text is at the top of each file and must stay there.
- **glimm** ([glimm.dev](https://glimm.dev)) by Noman Ijaz. MIT. Its page effects are ported, with their numbers, in `glass-sweep.ts` and `glass-gather.ts`, as each file's header says.
- **UI SDK** (`@ui-sdk/core`, `@ui-sdk/react`, github.com/vercel-labs/ui). Apache-2.0. An npm dependency; its licence ships in `node_modules`.
