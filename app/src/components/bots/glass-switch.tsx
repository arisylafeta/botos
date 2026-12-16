import { useEffect, useRef, useState } from "react";
import { Switch as KitSwitch } from "@/components/liquid-glass/controls/Switch";
import { Switch as PlainSwitch } from "@/components/ui/switch";
import { useGlassTheme } from "@/hooks/use-glass-theme";
import { cn } from "@/lib/utils";

/** `--ring` (the app's one accent) as the `rgb()` the kit's canvas takes, per theme and skin. */
function useAccent(theme: string): string | undefined {
  const [accent, setAccent] = useState<string>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: the theme is what changes the token's value.
  useEffect(() => {
    const probe = document.createElement("canvas");
    probe.width = probe.height = 1;
    const context = probe.getContext("2d", { willReadFrequently: true });
    if (!context) return;
    const token = getComputedStyle(document.documentElement)
      .getPropertyValue("--ring")
      .trim();
    if (!token) return;
    context.fillStyle = token;
    context.fillRect(0, 0, 1, 1);
    const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
    setAccent(`rgb(${r}, ${g}, ${b})`);
  }, [theme]);
  return accent;
}

/**
 * An on/off setting that takes effect at once, on the kit's glass switch: the knob swells into a
 * clear lens as it crosses the track, and can be dragged or flicked.
 *
 * A thin wrapper for what the kit's control leaves out, so it can stand where `ui/switch` stood:
 * - a name for assistive technology (`aria-label`), since a row's title is its visible label;
 * - the app's accent on the track instead of the kit's blue, redrawn with the theme;
 * - `pending`: the change is being saved, so further presses wait, without greying the control;
 * - it falls back to what is true: if a change was refused, the knob returns.
 *
 * For a handful of switches on a view (PLAN §2: at most 16 canvases). A list that may run long
 * passes `plain` past eight rows and gets the CSS `ui/switch` with the same behaviour.
 */
export function GlassSwitch(props: GlassSwitchProps) {
  if (props.plain) {
    return (
      <PlainSwitch
        aria-label={props["aria-label"]}
        aria-labelledby={props["aria-labelledby"]}
        checked={props.checked}
        className={props.className}
        disabled={props.disabled || props.pending}
        onCheckedChange={props.onCheckedChange}
      />
    );
  }
  return <CanvasSwitch {...props} />;
}

type GlassSwitchProps = {
  "aria-label"?: string;
  "aria-labelledby"?: string;
  checked: boolean;
  className?: string;
  disabled?: boolean;
  onCheckedChange: (checked: boolean) => void;
  /** The change is being saved. */
  pending?: boolean;
  /** Draw the CSS switch instead: for a row of a list too long for a canvas each. */
  plain?: boolean;
  size?: "sm" | "md";
};

function CanvasSwitch({
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledby,
  checked,
  className,
  disabled = false,
  onCheckedChange,
  pending = false,
  size = "md",
}: GlassSwitchProps) {
  const theme = useGlassTheme();
  const accent = useAccent(theme);
  const host = useRef<HTMLSpanElement>(null);
  const asked = useRef(checked);
  const [redraw, setRedraw] = useState(0);

  // The kit's control has no name of its own without its visible label.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a redraw mounts a new control to name.
  useEffect(() => {
    const control = host.current?.querySelector('[role="switch"]');
    if (ariaLabel) control?.setAttribute("aria-label", ariaLabel);
    if (ariaLabelledby)
      control?.setAttribute("aria-labelledby", ariaLabelledby);
  }, [ariaLabel, ariaLabelledby, redraw, theme, accent]);

  // Once a save has settled, the knob shows what is true, also when the change was refused.
  useEffect(() => {
    if (pending) return;
    if (asked.current !== checked) {
      asked.current = checked;
      setRedraw((n) => n + 1);
    }
  }, [pending, checked]);

  return (
    <span
      aria-busy={pending || undefined}
      className={cn(
        "inline-flex shrink-0 items-center",
        pending && "pointer-events-none",
        className,
      )}
      data-slot="glass-switch"
      ref={host}
    >
      <KitSwitch
        checked={checked}
        color={accent}
        disabled={disabled}
        // A canvas reads its colours when it mounts.
        key={`${theme}:${accent ?? ""}:${redraw}`}
        label=""
        onChange={(next) => {
          asked.current = next;
          onCheckedChange(next);
        }}
        size={size}
        theme={theme}
      />
    </span>
  );
}
