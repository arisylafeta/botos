import { Slider } from "@base-ui/react/slider";
import { useId, useState } from "react";
import type { RangeSliderProps as KitRangeSliderProps } from "@/components/liquid-glass/controls/RangeSlider";
import { Checkbox } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";

/*
 * Controls under their "glass" names.
 *
 * All three are CSS glass. The QA rule is that anything pressed, typed into, switched or dragged
 * is CSS, never the kit's canvas: the kit's canvas controls measured 2–7fps on the software
 * renderer with long tasks on every page that mounted them, and its slider (the last one here)
 * ran a drag at a 30fps median with 52 long tasks under 4x CPU throttling.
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
  extends Pick<
    KitRangeSliderProps,
    "value" | "min" | "max" | "step" | "label" | "name" | "size" | "showValue"
  > {
  onValueChange?: (value: number) => void;
  /** The kit slider's glass knobs and icons: accepted so call sites keep compiling, not drawn. */
  color?: string;
  startIcon?: KitRangeSliderProps["startIcon"];
  endIcon?: KitRangeSliderProps["endIcon"];
  restFrost?: number;
  lensScale?: number;
  refraction?: number;
  dispersion?: number;
  rimIntensity?: number;
  magnification?: number;
  motionStretch?: number;
  motionSmoothing?: number;
  pressSpeed?: number;
  pressBounce?: number;
  className?: string;
}

/** Track height, thumb size and travel per size, in the kit slider's proportions. */
const SLIDER = {
  sm: { track: "h-2", thumb: "h-4 w-8" },
  md: { track: "h-3", thumb: "h-6 w-11" },
  lg: { track: "h-[18px]", thumb: "h-8 w-14" },
  xl: { track: "h-[26px]", thumb: "h-11 w-20" },
} as const;

/**
 * A glass slider: a label and the value above a pressed-in track, the accent filling it, and a
 * white pill of a knob that swells while it is dragged (the kit's lens, in CSS). It was the
 * kit's canvas `RangeSlider`; by the glass rule anything dragged is CSS, so it is drawn here
 * with Base UI's slider (keys, `name` for forms, aria) and keeps the kit's props.
 * Controlled with `value` + `onValueChange`, or left to keep its own value from 50.
 */
export function GlassSlider({
  value,
  onValueChange,
  min = 0,
  max = 100,
  step = 1,
  label = "Volume",
  name,
  size = "md",
  showValue = true,
  className,
}: GlassSliderProps) {
  const [own, setOwn] = useState(value ?? (min + max) / 2);
  const current = value ?? own;
  const labelId = useId();
  const parts = SLIDER[size ?? "md"];
  return (
    <span
      className={cn("flex w-56 flex-col gap-2", className)}
      data-slot="glass-slider"
    >
      {label || showValue ? (
        <span className="flex items-center justify-between px-1 font-medium text-[13px]">
          <span id={labelId}>{label}</span>
          {showValue ? (
            <span className="text-muted-foreground tabular-nums">
              {Math.round(current)}
            </span>
          ) : null}
        </span>
      ) : null}
      <Slider.Root
        aria-labelledby={label ? labelId : undefined}
        largeStep={(max - min) / 10}
        max={max}
        min={min}
        name={name}
        onValueChange={(next) => {
          const number = Array.isArray(next) ? (next[0] ?? min) : next;
          setOwn(number);
          onValueChange?.(number);
        }}
        step={step}
        thumbAlignment="edge"
        value={current}
      >
        <Slider.Control className="group/slider flex h-8 w-full cursor-pointer touch-none select-none items-center">
          <Slider.Track
            className={cn(
              "liquid-track relative w-full rounded-full",
              parts.track,
            )}
          >
            <Slider.Indicator className="rounded-full bg-accent-glass shadow-[inset_0_1px_0_rgb(255_255_255/0.25)]" />
            <Slider.Thumb
              aria-label={label ? undefined : "Value"}
              className={cn(
                "rounded-full bg-[linear-gradient(to_bottom,#fff,color-mix(in_oklch,#fff_92%,var(--ring)))] shadow-[0_0_0_1px_rgb(0_0_0/0.06),0_1px_2px_rgb(0_0_0/0.16),0_3px_8px_-2px_rgb(0_0_0/0.18)] outline-none transition-[scale,box-shadow] duration-slow ease-spring has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-(--focus-ring) data-dragging:scale-x-110 data-dragging:scale-y-[1.08] motion-reduce:scale-100! motion-reduce:transition-none",
                parts.thumb,
              )}
            />
          </Slider.Track>
        </Slider.Control>
      </Slider.Root>
    </span>
  );
}
