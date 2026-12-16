import type { ComponentProps, ReactNode } from "react";
import { GlassLayer, GlassSwap } from "@/components/liquid-glass";
import { useGlassTheme } from "@/hooks/use-glass-theme";
import { cn } from "@/lib/utils";
import { DEFAULT_SKIN, useSkinId } from "@/skins/store";

/**
 * The conversation screens' one piece of kit glass that the kit's own `GlassButton` cannot be.
 *
 * `GlassAction` puts the kit's `GlassLayer` (its documented building block, used as installed) on
 * a `<button>` of ours, the way `GlassButton` does on its own: the composer's send and stop buttons
 * are named by `data-slot` for the skins and the tests, and `GlassButton` renders through a button
 * primitive that writes its own `data-slot` over ours.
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
