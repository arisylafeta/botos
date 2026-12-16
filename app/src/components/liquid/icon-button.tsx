import type { ReactNode } from "react";
import { GlassButton, type GlassButtonProps } from "@/components/liquid-glass";
import { useGlassTheme } from "@/hooks/use-glass-theme";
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

const SIZE_WIDTH: Record<"sm" | "md", string> = {
  sm: "w-8",
  md: "w-10",
};

const TONE_CLASSES: Record<"default" | "danger", string> = {
  default: "",
  danger:
    "transition-colors hover:text-destructive hover:bg-destructive/15 hover:border-destructive/35",
};

/** A round, icon-only glass button: 32px (`sm`) or 40px (`md`). */
export function GlassIconButton({
  icon,
  material = "clear",
  size = "sm",
  tone = "default",
  className,
  ...rest
}: GlassIconButtonProps) {
  const theme = useGlassTheme();
  return (
    <GlassButton
      key={theme}
      size={size}
      material={material}
      icon={icon}
      className={cn(
        SIZE_WIDTH[size],
        "shrink-0 !px-0",
        TONE_CLASSES[tone],
        className,
      )}
      {...rest}
    />
  );
}
