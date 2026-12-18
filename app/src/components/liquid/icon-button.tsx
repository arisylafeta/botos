import type { ReactNode } from "react";
import { GlassButton, type GlassButtonProps } from "@/components/liquid-glass";
import { useGlassTheme } from "@/hooks/use-glass-theme";
import { cn } from "@/lib/utils";

export interface GlassIconButtonProps
  extends Omit<GlassButtonProps, "icon" | "iconPosition" | "size"> {
  icon?: ReactNode;
  children?: ReactNode;
  "aria-label": string;
  size?: "sm" | "md";
  tone?: "default" | "danger";
}

/**
 * Shared round glossy WebGL2 glass icon button primitive (ReBattery Command Center style):
 * 32px (`sm`) or 40px (`md`), real refractive `GlassButton` keyed on theme.
 */
export function GlassIconButton({
  icon,
  children,
  material = "clear",
  size = "sm",
  tone = "default",
  className,
  asChild = false,
  ...rest
}: GlassIconButtonProps) {
  const glassTheme = useGlassTheme();
  const sizing = size === "md" ? "size-10" : "size-8";

  return (
    <GlassButton
      asChild={asChild}
      className={cn(
        sizing,
        "shrink-0 rounded-full px-0! [&_svg:not([class*='size-'])]:size-4",
        tone === "danger" && "hover:text-destructive",
        className,
      )}
      key={glassTheme}
      material={material}
      size={size}
      {...rest}
    >
      {asChild ? (
        children
      ) : (
        <>
          {icon}
          {children}
        </>
      )}
    </GlassButton>
  );
}
