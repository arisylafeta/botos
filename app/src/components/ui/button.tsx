import { Button as ButtonPrimitive } from "@base-ui/react/button";
import { cva, type VariantProps } from "@/lib/cva";

import { cn } from "@/lib/utils";

const buttonVariants = cva(
  // Flat Surface B controls on the 4px grid: crisp rounded-md, subtle press feedback, one focus ring.
  // Surface A scenic glass buttons live in `components/liquid` (`PrimaryButton`, `SecondaryGlassButton`, `GlassIconButton`).
  "group/button relative inline-flex shrink-0 items-center justify-center rounded-md border bg-clip-padding text-[12px] font-medium whitespace-nowrap transition-[color,background-color,border-color,box-shadow,opacity,scale] duration-fast ease-out outline-none select-none focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) active:not-aria-[haspopup]:scale-[0.97] active:duration-instant motion-reduce:scale-100! disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-[3px] aria-invalid:ring-destructive/20 max-md:after:absolute max-md:after:content-[''] [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3.5",
  {
    variants: {
      variant: {
        default:
          "border-transparent bg-primary text-primary-foreground hover:bg-primary/90",
        outline:
          "border-hairline bg-transparent hover:bg-surface-hover aria-expanded:bg-surface-hover",
        secondary:
          "border-0 bg-foreground/[0.06] text-foreground hover:bg-foreground/[0.10] aria-expanded:bg-foreground/[0.10]",
        ghost:
          "border-transparent hover:bg-surface-hover active:bg-surface-pressed aria-expanded:bg-surface-hover",
        destructive:
          "border-destructive/25 text-destructive hover:bg-destructive/10 active:bg-destructive/15 focus-visible:ring-destructive/25",
        danger:
          "border-transparent bg-destructive text-white hover:bg-destructive/90 dark:bg-[color-mix(in_oklab,var(--destructive)_58%,black)] dark:hover:bg-[color-mix(in_oklab,var(--destructive)_50%,black)]",
        link: "rounded-xs border-transparent text-foreground underline underline-offset-4 decoration-foreground/30 hover:decoration-foreground active:scale-100!",
      },
      size: {
        default:
          "h-8 gap-1.5 px-3 text-[12px] max-md:after:-inset-y-[7px] max-md:after:-inset-x-1 has-data-[icon=inline-end]:pr-2.5 has-data-[icon=inline-start]:pl-2.5",
        xs: "h-6 gap-1 px-2 text-[11px] max-md:after:-inset-[10px] has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3",
        sm: "h-7 gap-1.5 px-2.5 text-[12px] max-md:after:-inset-y-[9px] max-md:after:-inset-x-1 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2",
        lg: "h-9 gap-2 rounded-md px-3.5 text-[13px] max-md:after:-inset-y-1 max-md:after:-inset-x-1 has-data-[icon=inline-end]:pr-3 has-data-[icon=inline-start]:pl-3 [&_svg:not([class*='size-'])]:size-4",
        icon: "size-8 max-md:after:-inset-[7px]",
        "icon-xs":
          "size-6 max-md:after:-inset-[10px] [&_svg:not([class*='size-'])]:size-3",
        "icon-sm": "size-7 max-md:after:-inset-[9px]",
        "icon-lg":
          "size-9 max-md:after:-inset-1 [&_svg:not([class*='size-'])]:size-4",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

function Button({
  className,
  variant = "default",
  size = "default",
  render,
  /*
   * DIVERGES FROM UPSTREAM SHADCN. Base UI defaults `nativeButton` to `true`, which is right only
   * while the element really is a `<button>`. Six call sites here draw a router `Link` through
   * `render` instead — "New skill", "New agent", the sidebar's new-channel control, the two
   * empty-state returns, and `PageShell`'s back button, which is five routes in every state each of
   * them has — and every one of them warned at render that it had been told to expect a native
   * button and found an anchor. It was not only noise: Base UI was putting `type="button"` on an
   * anchor, which means nothing there, and withholding the `role="button"` and Space-to-activate
   * handling a non-button needs in order to behave like one.
   *
   * Replacing the element is exactly the case where the default is wrong, so the default follows
   * `render`, once here rather than at every call site. Passing `render` is not proof the result is
   * a non-button, only that we can no longer assume it is one, so a call site drawing a real
   * `<button>` through `render` passes `nativeButton` back explicitly — `combobox.tsx` is the one
   * that does.
   */
  nativeButton = render === undefined,
  ...props
}: ButtonPrimitive.Props & VariantProps<typeof buttonVariants>) {
  return (
    <ButtonPrimitive
      data-slot="button"
      className={cn(buttonVariants({ variant, size, className }))}
      nativeButton={nativeButton}
      render={render}
      {...props}
    />
  );
}

export { Button, buttonVariants };
