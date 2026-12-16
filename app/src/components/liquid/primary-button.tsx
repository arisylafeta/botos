import { GlassButton, type GlassButtonProps } from "@/components/liquid-glass";
import { useGlassTheme } from "@/hooks/use-glass-theme";
import { cn } from "@/lib/utils";

export type PrimaryButtonProps = Omit<GlassButtonProps, "material">;

/**
 * The one primary action of a view: the kit's tinted glass button in `--primary`.
 *
 * At most one per view (a page header, a hero, an empty state). Everything else is a plain
 * `ui/button`. Use `asChild` around a router `<Link>` for an action that navigates. Keyed on the
 * theme, since the glass reads its colours when it mounts.
 */
export function PrimaryButton({
  className,
  size = "md",
  ...rest
}: PrimaryButtonProps) {
  const theme = useGlassTheme();
  return (
    <GlassButton
      key={theme}
      material="tinted"
      size={size}
      className={cn("bg-primary text-primary-foreground", className)}
      {...rest}
    />
  );
}
