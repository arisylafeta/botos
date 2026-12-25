import { Switch as SwitchPrimitive } from "@base-ui/react/switch";

import { cn } from "@/lib/utils";

function Switch({
  className,
  size = "default",
  ...props
}: SwitchPrimitive.Root.Props & {
  size?: "sm" | "default";
}) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      data-size={size}
      className={cn(
        /*
         * The kit's switch in CSS: a wide pill of a knob on a short track (its 137:60 track and
         * 81:51 knob), the accent while on, and a knob that swells while it is held, as the
         * kit's lens does. See the note below for why this is not the kit's canvas.
         */
        "peer group/switch relative inline-flex shrink-0 items-center rounded-full p-0.5 shadow-[inset_0_1px_2px_rgb(0_0_0/0.1)] data-unchecked:shadow-[inset_0_1px_2px_rgb(0_0_0/0.1),inset_0_0_0_1px_color-mix(in_oklab,var(--foreground)_48%,transparent)] transition-[background-color] duration-base ease-out outline-none after:absolute after:-inset-x-1.5 after:-inset-y-2.5 focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) aria-invalid:ring-[3px] aria-invalid:ring-destructive/25 data-[size=default]:h-6 data-[size=default]:w-[52px] data-[size=sm]:h-5 data-[size=sm]:w-[42px] data-checked:bg-accent-glass data-unchecked:bg-[color-mix(in_oklab,var(--foreground)_14%,transparent)] dark:data-unchecked:bg-[color-mix(in_oklab,var(--foreground)_18%,transparent)] dark:shadow-[inset_0_1px_2px_rgb(0_0_0/0.3)] dark:data-unchecked:shadow-[inset_0_1px_2px_rgb(0_0_0/0.3),inset_0_0_0_1px_color-mix(in_oklab,var(--foreground)_38%,transparent)] data-disabled:cursor-not-allowed data-disabled:opacity-50",
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className="pointer-events-none block rounded-full bg-[linear-gradient(to_bottom,#fff,color-mix(in_oklab,#fff_92%,var(--ring)))] shadow-[0_1px_2px_rgb(0_0_0/0.16),0_2px_5px_-1px_rgb(0_0_0/0.1)] transition-[translate,scale] duration-slow ease-spring motion-reduce:scale-100! motion-reduce:transition-none group-active/switch:scale-x-110 group-active/switch:scale-y-[1.08] group-data-disabled/switch:scale-100! group-data-[size=default]/switch:h-5 group-data-[size=default]/switch:w-[30px] group-data-[size=sm]/switch:h-4 group-data-[size=sm]/switch:w-6 group-data-[size=default]/switch:data-checked:translate-x-[18px] group-data-[size=sm]/switch:data-checked:translate-x-[14px] data-unchecked:translate-x-0"
      />
    </SwitchPrimitive.Root>
  );
}

/*
 * WHY NOT THE KIT'S CANVAS SWITCH HERE. `GlassSwitch` in components/liquid is the kit's, for a
 * hero toggle. This primitive stands behind ~50 call sites that are controlled by server state:
 * the kit's switch keeps its own copy of `checked` and flips it before the caller agrees, so a
 * save that fails (or a caller that refuses) leaves it showing the wrong answer; it takes no
 * `id`, `aria-label`, `aria-labelledby` or `data-*`; and Permissions alone would mount 16
 * canvases in one scroller (PLAN §2).
 */

export { Switch };
