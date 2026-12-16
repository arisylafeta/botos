import { useEffect, useRef, useState } from "react";
import { GlassSwitch as KitSwitch } from "@/components/liquid";
import { Switch as PlainSwitch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";

/**
 * An on/off setting that takes effect at once, on the kit's glass switch: the knob swells into a
 * clear lens as it crosses the track, and can be dragged or flicked.
 *
 * The foundation's `GlassSwitch` (name, accent, theme) with what a setting saved on the server
 * needs, so it can stand where `ui/switch` stood:
 * - `aria-labelledby`, for a row whose title is its visible label;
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
  const host = useRef<HTMLSpanElement>(null);
  const asked = useRef(checked);
  const [redraw, setRedraw] = useState(0);

  // Named by another element (a row's title): written onto the control the kit draws.
  useEffect(() => {
    if (!ariaLabelledby) return;
    host.current
      ?.querySelector('[role="switch"]')
      ?.setAttribute("aria-labelledby", ariaLabelledby);
  });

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
        aria-label={ariaLabel}
        checked={checked}
        disabled={disabled}
        // A new control when a refused change has to be shown as it is.
        key={redraw}
        onCheckedChange={(next) => {
          asked.current = next;
          onCheckedChange(next);
        }}
        size={size}
      />
    </span>
  );
}
