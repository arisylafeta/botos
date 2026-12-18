import { GlassButton, type GlassButtonProps } from "@/components/liquid-glass";
import { useGlassTheme } from "@/hooks/use-glass-theme";
import { cn } from "@/lib/utils";

export type PrimaryButtonProps = Omit<GlassButtonProps, "material">;

/**
 * The one primary action of a view: real WebGL2 tinted `GlassButton` in `--primary`.
 * Supports `asChild` around a router `<Link>`, `icon`, `size`, and `pull`.
 */
export function PrimaryButton({
  className,
  iconPosition = "start",
  size = "md",
  ...rest
}: PrimaryButtonProps) {
  const glassTheme = useGlassTheme();
  return (
    <GlassButton
      className={cn("bg-primary text-primary-foreground", className)}
      iconPosition={iconPosition}
      key={glassTheme}
      material="tinted"
      size={size}
      {...rest}
    />
  );
}
