import { useLayoutEffect, useMemo, useRef } from "react";
import {
  Checkbox as KitCheckbox,
  type CheckboxProps as KitCheckboxProps,
} from "@/components/liquid-glass/controls/Checkbox";
import {
  RangeSlider as KitRangeSlider,
  type RangeSliderProps as KitRangeSliderProps,
} from "@/components/liquid-glass/controls/RangeSlider";
import {
  Switch as KitSwitch,
  type SwitchProps as KitSwitchProps,
} from "@/components/liquid-glass/controls/Switch";
import { useGlassTheme } from "@/hooks/use-glass-theme";
import { cn } from "@/lib/utils";

/*
 * The kit's canvas controls (the knob that swells into a lens while you hold it), on OpenBot's
 * theme. For the handful of controls a hand plays with: a hero toggle, a volume or a speed, the
 * one checkbox of a consent. Rows of settings use `ui/switch` and `ui/checkbox`, which look the
 * same at rest and cost nothing (PLAN §2: at most ~12 kit elements a view).
 *
 * The kit's controls show their own `label`. Pass `aria-label` instead to name one whose words
 * are already on screen: it is written onto the control the kit draws.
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

function useAriaLabel(label: string | undefined, role: string) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (!label) return;
    ref.current
      ?.querySelector(`[role="${role}"], input`)
      ?.setAttribute("aria-label", label);
  });
  return ref;
}

export interface GlassSwitchProps
  extends Omit<KitSwitchProps, "theme" | "onChange"> {
  onCheckedChange?: (checked: boolean) => void;
  "aria-label"?: string;
  className?: string;
}

/** The kit's switch. Give it `label` (drawn beside it) or `aria-label`. */
export function GlassSwitch({
  onCheckedChange,
  label = "",
  "aria-label": ariaLabel,
  className,
  ...rest
}: GlassSwitchProps) {
  const theme = useGlassTheme();
  const accent = useAccent(theme);
  const ref = useAriaLabel(ariaLabel, "switch");
  return (
    <span
      className={cn("inline-flex", className)}
      data-slot="glass-switch"
      ref={ref}
    >
      <KitSwitch
        color={accent}
        key={theme}
        label={label}
        onChange={onCheckedChange}
        theme={theme}
        {...rest}
      />
    </span>
  );
}

export interface GlassCheckboxProps
  extends Omit<KitCheckboxProps, "theme" | "onChange"> {
  onCheckedChange?: (checked: boolean) => void;
  "aria-label"?: string;
  className?: string;
}

/** The kit's checkbox: a glass cap over the box. Give it `label` or `aria-label`. */
export function GlassCheckbox({
  onCheckedChange,
  label = "",
  "aria-label": ariaLabel,
  className,
  ...rest
}: GlassCheckboxProps) {
  const theme = useGlassTheme();
  const accent = useAccent(theme);
  const ref = useAriaLabel(ariaLabel, "checkbox");
  return (
    <span
      className={cn("inline-flex", className)}
      data-slot="glass-checkbox"
      ref={ref}
    >
      <KitCheckbox
        color={accent}
        key={theme}
        label={label}
        onChange={onCheckedChange}
        theme={theme}
        {...rest}
      />
    </span>
  );
}

export interface GlassSliderProps
  extends Omit<KitRangeSliderProps, "theme" | "onChange"> {
  onValueChange?: (value: number) => void;
  className?: string;
}

/** The kit's slider: the thumb becomes a lens while it is dragged. */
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
