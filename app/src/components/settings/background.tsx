import type { SVGProps } from "react";
import { cn } from "@/lib/utils";

/**
 * The quiet wash a component preview sits on, in Settings and in Admin.
 *
 * It was a pink-to-green grain drawn in hex, which stayed pale in dark mode and fought every skin.
 * Now it is the window's own backdrop in small: two soft washes of `--ring` over a tonal fill, all
 * from tokens, so it follows the theme and the skin and a preview's card reads as floating on it.
 *
 * Still an `<svg>` taking the same props, so the places that size it with a class keep working. It
 * draws nothing of its own: the wash is the element's background.
 */
export function SettingsItemBackground({
  className,
  ...props
}: SVGProps<SVGSVGElement>) {
  return (
    <svg
      aria-hidden="true"
      className={cn(
        "bg-[radial-gradient(ellipse_70%_60%_at_8%_0%,color-mix(in_oklab,var(--ring)_18%,transparent),transparent_70%),radial-gradient(ellipse_60%_60%_at_100%_100%,color-mix(in_oklab,var(--ring)_12%,transparent),transparent_70%),linear-gradient(color-mix(in_oklab,var(--foreground)_4%,transparent),color-mix(in_oklab,var(--foreground)_4%,transparent))]",
        className,
      )}
      focusable="false"
      {...props}
    />
  );
}
