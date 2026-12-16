import { useMemo } from "react";
import {
  RangeSlider as KitRangeSlider,
  type RangeSliderProps as KitRangeSliderProps,
} from "@/components/liquid-glass/controls/RangeSlider";
import { Checkbox } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";
import { useGlassTheme } from "@/hooks/use-glass-theme";
import { cn } from "@/lib/utils";

/*
 * Controls under their "glass" names.
 *
 * The switch and the checkbox are CSS glass (`ui/switch`, `ui/checkbox`): the QA rule is that
 * anything pressed, typed into or switched is CSS, and the kit's canvas controls measured 2–7fps
 * on the software renderer with long tasks on every page that mounted them. Only the slider is
 * still the kit's (a hero control, at most one on a view, where a hand plays with it).
 */

/**
 * The app's accent (`--glass-accent`) as the plain `rgb()` the kit's canvas takes. The token is a
 * `color-mix` in oklch, which a canvas shader cannot read, so one pixel is painted with it and
 * read back. Recomputed per theme; a skin changes it with the theme key.
 */
function useAccent(theme: string): string | undefined {
  // biome-ignore lint/correctness/useExhaustiveDependencies: the token changes with the theme.
  return useMemo(() => {
    if (typeof document === "undefined") return undefined;
    const context = document.createElement("canvas").getContext("2d");
    if (!context) return undefined;
    const probe = document.createElement("span");
    probe.style.color = "var(--glass-accent)";
    document.body.append(probe);
    const colour = getComputedStyle(probe).color;
    probe.remove();
    context.fillStyle = colour;
    context.fillRect(0, 0, 1, 1);
    const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
    return `rgb(${r}, ${g}, ${b})`;
  }, [theme]);
}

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

export interface GlassCheckboxProps
  extends Omit<
    React.ComponentProps<typeof Checkbox>,
    "onCheckedChange" | "checked"
  > {
  checked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  label?: string;
  className?: string;
}

/** A glass checkbox: `ui/checkbox` (CSS glass), under the name the kit's went by. */
export function GlassCheckbox({
  onCheckedChange,
  label,
  className,
  ...rest
}: GlassCheckboxProps) {
  const control = (
    <Checkbox onCheckedChange={(next) => onCheckedChange?.(next)} {...rest} />
  );
  if (!label) {
    return (
      <span className={cn("inline-flex", className)} data-slot="glass-checkbox">
        {control}
      </span>
    );
  }
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the checkbox is the label's own child.
    <label
      className={cn(
        "inline-flex select-none items-center gap-2.5 text-sm",
        className,
      )}
      data-slot="glass-checkbox"
    >
      {control}
      {label}
    </label>
  );
}

export interface GlassSliderProps
  extends Omit<KitRangeSliderProps, "theme" | "onChange"> {
  onValueChange?: (value: number) => void;
  className?: string;
}

/** The kit's slider: the thumb becomes a lens while it is dragged. A hero control: one a view. */
export function GlassSlider({
  onValueChange,
  className,
  ...rest
}: GlassSliderProps) {
  const theme = useGlassTheme();
  const accent = useAccent(theme);
  return (
    // A block: the kit's slider fills the width it is given.
    <span className={cn("block w-56", className)} data-slot="glass-slider">
      <KitRangeSlider
        color={accent}
        key={theme}
        onChange={onValueChange}
        theme={theme}
        {...rest}
      />
    </span>
  );
}
