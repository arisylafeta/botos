import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/utils";
import { DEFAULT_SKIN, useSkinId } from "@/skins/store";

/**
 * The composer's round action (send, stop, call): 32px of tinted CSS glass (`.liquid-button-primary`,
 * the same glass as every primary button in the app).
 *
 * CSS, not the kit's WebGL glass: this button is pressed and swaps its icon on every turn, and the
 * kit's canvas redrew on each key press anywhere on the page (must-close 14). Disabled is the flat,
 * quiet capsule every primary button uses when it cannot be pressed, never faded glass, so an empty
 * draft reads as "nothing to send" at a glance.
 *
 * A real `<button>` that keeps every attribute it is given (the skins and tests name it by
 * `data-slot`). The icon is keyed by the button's job (`aria-label`), so one button that changes
 * job fades and scales the new icon in. Under a skin other than the default the glass stays off and
 * the skin paints the button itself (`[data-slot="composer-send"]`).
 */
export function GlassAction({
  icon,
  className,
  type = "button",
  ...props
}: Omit<ComponentProps<"button">, "children"> & {
  icon: ReactNode;
  "aria-label": string;
}) {
  const skinned = useSkinId() !== DEFAULT_SKIN;
  return (
    <button
      className={cn(
        "inline-flex size-8 shrink-0 cursor-pointer select-none items-center justify-center rounded-full text-primary-foreground outline-none transition-[background,box-shadow,color] duration-200 focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) disabled:cursor-not-allowed [&_svg]:shrink-0",
        skinned
          ? "bg-primary disabled:opacity-40"
          : "liquid-button-primary liquid-press disabled:text-muted-foreground",
        className,
      )}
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
