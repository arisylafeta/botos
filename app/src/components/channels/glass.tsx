import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * The composer's round action (send, stop, call): 32px of lightweight frosted CSS glass
 * (`.liquid-btn-glass-primary` when enabled, `.liquid-btn-glass opacity-50` when disabled),
 * matching the `+` attach and Mic buttons seamlessly.
 *
 * A real `<button>` that keeps every attribute it is given (tests name it by `data-slot`). The
 * icon is keyed by the button's job (`aria-label`), so one button that changes job fades and
 * scales the new icon in.
 */
export function GlassAction({
  icon,
  className,
  type = "button",
  disabled,
  ...props
}: Omit<ComponentProps<"button">, "children"> & {
  icon: ReactNode;
  "aria-label": string;
}) {
  return (
    <button
      className={cn(
        "liquid-press inline-flex size-8 shrink-0 cursor-pointer select-none items-center justify-center rounded-full outline-none transition-[background,border-color,box-shadow,color,opacity] duration-200 focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) disabled:cursor-not-allowed [&_svg]:shrink-0",
        disabled
          ? "liquid-btn-glass text-muted-foreground opacity-50"
          : "liquid-btn-glass-primary",
        className,
      )}
      disabled={disabled}
      type={type}
      {...props}
    >
      <span
        className="fade-in-0 zoom-in-50 flex animate-in items-center justify-center duration-200 motion-reduce:animate-none"
        key={props["aria-label"]}
      >
        {icon}
      </span>
    </button>
  );
}
