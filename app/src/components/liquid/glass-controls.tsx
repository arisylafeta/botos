import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";

/*
 * Controls under their "glass" names.
 *
 * CSS glass. The QA rule is that anything pressed, typed into, switched or dragged is CSS,
 * never a canvas: the retired WebGL kit's controls measured 2–7fps on the software renderer.
 */

export interface GlassSwitchProps
  extends Omit<
    React.ComponentProps<typeof Switch>,
    "size" | "onCheckedChange" | "checked"
  > {
  checked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  /** Words drawn beside the switch. Without them, name it with `aria-label` or `aria-labelledby`. */
  label?: string;
  size?: "sm" | "md" | "lg";
  className?: string;
}

/**
 * A glass switch. It is `ui/switch` (CSS glass: the kit's proportions, a knob that swells while
 * held, the accent while on), kept under this name for the screens that asked for the kit's
 * switch: anything switched is CSS glass now, and this one follows server state as `ui/switch`
 * does (it never shows an answer the caller has not agreed to).
 */
export function GlassSwitch({
  onCheckedChange,
  label,
  size = "md",
  className,
  ...rest
}: GlassSwitchProps) {
  const control = (
    <Switch
      onCheckedChange={(next) => onCheckedChange?.(next)}
      size={size === "sm" ? "sm" : "default"}
      {...rest}
    />
  );
  if (!label) {
    return (
      <span className={cn("inline-flex", className)} data-slot="glass-switch">
        {control}
      </span>
    );
  }
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the switch is the label's own child.
    <label
      className={cn(
        "inline-flex select-none items-center gap-2.5 text-sm",
        className,
      )}
      data-slot="glass-switch"
    >
      {control}
      {label}
    </label>
  );
}
