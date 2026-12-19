import { GlassButton, type GlassButtonProps } from "@/components/liquid-glass";
import { useGlassTheme } from "@/hooks/use-glass-theme";
import { cn } from "@/lib/utils";

export interface SecondaryGlassButtonProps
  extends Omit<GlassButtonProps, "material"> {
  tone?: "default" | "danger";
}

/**
 * Shared neutral WebGL2 glass pill button (`material="tinted"`):
 * full specular rim and liquid gel press physics with an opaque semantic fill so
 * background prose never bleeds or refracts through the label.
 */
export function SecondaryGlassButton({
  className,
  iconPosition = "start",
  size = "sm",
  tone = "default",
  ...rest
}: SecondaryGlassButtonProps) {
  const glassTheme = useGlassTheme();
  return (
    <GlassButton
      className={cn(
        "bg-card font-medium text-foreground dark:bg-secondary",
        tone === "danger" && "text-destructive!",
        className,
      )}
      iconPosition={iconPosition}
      key={glassTheme}
      material="tinted"
      size={size}
      {...rest}
    />
  );
}
