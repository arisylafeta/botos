import type { ComponentProps, ReactNode } from "react";
import { GlassIconButton } from "@/components/liquid/icon-button";

/**
 * The composer's round action (send, stop, call): a 32px `GlassIconButton`, `tone="primary"`
 * (accent-filled frosted glass) while enabled and the quiet default glass at half opacity while
 * disabled, so it sits seamlessly beside the `+` attach and Mic buttons.
 *
 * A real `<button>` that keeps every attribute it is given (tests name it by `data-slot`). The
 * icon is keyed by the button's job (`aria-label`), so one button that changes job fades and
 * scales the new icon in.
 */
export function GlassAction({
  icon,
  disabled,
  ...props
}: Omit<ComponentProps<"button">, "children"> & {
  icon: ReactNode;
  "aria-label": string;
}) {
  return (
    <GlassIconButton
      disabled={disabled}
      size="sm"
      tone={disabled ? "default" : "primary"}
      {...props}
    >
      <span
        className="fade-in-0 zoom-in-50 flex animate-in items-center justify-center duration-200 motion-reduce:animate-none"
        key={props["aria-label"]}
      >
        {icon}
      </span>
    </GlassIconButton>
  );
}
