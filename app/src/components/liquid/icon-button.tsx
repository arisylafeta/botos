import type { ReactNode } from "react";
import type { GlassButtonProps } from "@/components/liquid-glass";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface GlassIconButtonProps
  extends Omit<
    GlassButtonProps,
    "children" | "icon" | "iconPosition" | "size"
  > {
  icon: ReactNode;
  "aria-label": string;
  size?: "sm" | "md";
  tone?: "default" | "danger";
}

/**
 * A round, icon-only glass button: 32px (`sm`) or 40px (`md`).
 *
 * CSS glass, for the same reason as `PrimaryButton`. `material="clear"` (the default) is the clear
 * glass of `Button variant="secondary"`; `material="tinted"` is the tinted glass of the default
 * button, and a `bg-*` class on it still sets its colour (the composer's send button).
 */
export function GlassIconButton({
  icon,
  material = "clear",
  size = "sm",
  tone = "default",
  className,
  tint: _tint,
  pull: _pull,
  tempo: _tempo,
  asChild: _asChild,
  ...rest
}: GlassIconButtonProps) {
  return (
    <Button
      className={cn(
        "shrink-0 px-0 [&_svg:not([class*='size-'])]:size-[18px]",
        size === "md" ? "size-10" : "size-8",
        tone === "danger" &&
          "hover:border-destructive/35 hover:bg-destructive/15 hover:text-destructive",
        className,
      )}
      data-slot="glass-icon-button"
      size={size === "md" ? "icon-lg" : "icon-sm"}
      variant={material === "tinted" ? "default" : "secondary"}
      // The kit button's native props are a button's own; only its glass knobs were dropped.
      {...(rest as React.ComponentProps<typeof Button>)}
    >
      {icon}
    </Button>
  );
}
