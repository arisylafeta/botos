import type { ComponentProps, ReactNode } from "react";
import { GlassLayer, GlassSwap } from "@/components/liquid-glass";
import { useGlassTheme } from "@/hooks/use-glass-theme";
import { cn } from "@/lib/utils";
import { DEFAULT_SKIN, useSkinId } from "@/skins/store";

/**
 * The conversation screens' two pieces of kit glass that the kit's own `GlassButton` cannot be.
 *
 * Both put the kit's `GlassLayer` (its documented building block, used as installed) on an element
 * of ours, the way `GlassButton` does on its own:
 *
 * - `GlassAction`, because the composer's send and stop buttons are named by `data-slot` for the
 *   skins and the tests, and `GlassButton` renders through a button primitive that writes its own
 *   `data-slot` over ours.
 * - `GlassTile`, because clear glass pictures the page behind it, and by default "the page" is the
 *   whole document: every frame of a hover walked the sidebar and everything else to bend a wash
 *   of colour. `backdrop` narrows the picture to the block that holds the wash.
 */

/**
 * The composer's round action (send, stop, call) in the kit's tinted glass, 32px.
 *
 * A real `<button>` that keeps every attribute it is given. The icon is swapped through the kit's
 * `GlassSwap`, so one button that changes job blurs the old icon out and the new one in. Under a
 * skin other than the default the glass stays off and the button keeps its CSS look, because the
 * skins paint this button themselves (`[data-slot="composer-send"]`).
 */
export function GlassAction({
  icon,
  className,
  type = "button",
  ...props
}: Omit<ComponentProps<"button">, "children"> & {
  icon: ReactNode;
  "aria-label": string;
}) {
  const theme = useGlassTheme();
  const skinned = useSkinId() !== DEFAULT_SKIN;
  return (
    <button
      className={cn(
        "inline-flex size-8 shrink-0 cursor-pointer select-none items-center justify-center rounded-full bg-primary text-primary-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) disabled:cursor-not-allowed disabled:opacity-40 [&_svg]:shrink-0",
        className,
      )}
      data-glass-host=""
      type={type}
      {...props}
    >
      {/* The glass layer must be the host's first child. It reads its colours when it mounts. */}
      <GlassLayer
        disabled={skinned}
        key={theme}
        material="tinted"
        pull={false}
      />
      <GlassSwap>{icon}</GlassSwap>
    </button>
  );
}

/** Room in a tile's picture of its backdrop, in px each way: more than a tile swells or gives. */
const TILE_SLACK = 20;

/** What a tile looks like before the glass draws, and for good without WebGL2: a frosted card. */
const TILE_FALLBACK =
  "border border-hairline bg-(--glass-card-fill) text-foreground data-[glass-tone=dark]:text-white data-[glass-tone=light]:text-neutral-900";

/**
 * The props that make an element of yours a tile of clear kit glass, and the layer to put first
 * inside it:
 *
 * ```tsx
 * <Link {...glassTile("h-16 …")} to="…">
 *   <GlassTileLayer backdrop=".chat-hero" />
 *   …
 * </Link>
 * ```
 */
export function glassTile(className?: string) {
  return {
    "data-glass-host": "",
    className: cn(
      "relative flex cursor-pointer select-none items-center rounded-[18px] outline-none focus-visible:ring-[3px] focus-visible:ring-(--focus-ring)",
      TILE_FALLBACK,
      className,
    ),
  } as const;
}

/**
 * Clear glass for a `glassTile`: it bends what is behind it inside `backdrop` (a CSS selector of an
 * ancestor) and nothing outside, swells under the pointer and gives under the press. Not pulled:
 * a tile is a link, and a link that follows the finger reads as a drag.
 */
export function GlassTileLayer({
  backdrop,
  tint,
}: {
  backdrop: string;
  /** How much of the glass's own tone covers the backdrop, 0 to 1. Lower in dark, or it reads black. */
  tint?: { light: number; dark: number };
}) {
  const theme = useGlassTheme();
  const cover = tint ?? { light: 0.6, dark: 0.22 };
  return (
    <GlassLayer
      backdrop={backdrop}
      key={theme}
      material="clear"
      pull={false}
      // The picture of the backdrop is taken once, a little wider than the tile, and held: the
      // swell of a hover and the give of a press stay inside it. Without this room the glass
      // pictured the backdrop again on every frame it moved, 150ms of work each on a slow machine.
      slack={TILE_SLACK}
      tint={cover[theme]}
    />
  );
}
