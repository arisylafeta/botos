import { Button as ButtonPrimitive } from "@base-ui/react/button";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

const buttonVariants = cva(
  // Capsules on the liquid tokens: fill changes on hover, a 3% squeeze on press, one focus ring.
  "group/button inline-flex shrink-0 items-center justify-center rounded-full border bg-clip-padding text-sm font-medium whitespace-nowrap transition-[color,background-color,border-color,box-shadow,opacity,scale] duration-fast ease-out outline-none select-none focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) active:not-aria-[haspopup]:scale-[0.97] active:duration-instant motion-reduce:scale-100! disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-[3px] aria-invalid:ring-destructive/20 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        // Frosted glass, the same material as `PrimaryButton` / `SecondaryGlassButton`; the
        // disabled look (flat, quiet, full opacity) lives with the glass in `liquid.css`.
        default:
          "liquid-btn-glass-primary text-primary-foreground disabled:text-muted-foreground disabled:opacity-100 aria-disabled:text-muted-foreground aria-disabled:opacity-100",
        outline:
          "border-hairline bg-transparent hover:bg-surface-hover aria-expanded:bg-surface-hover",
        secondary:
          "liquid-btn-glass text-foreground disabled:text-muted-foreground disabled:opacity-100 aria-disabled:text-muted-foreground aria-disabled:opacity-100",
        ghost:
          "border-transparent hover:bg-surface-hover active:bg-surface-pressed aria-expanded:bg-surface-hover",
        destructive:
          "border-destructive/25 text-destructive hover:bg-destructive/10 active:bg-destructive/15 focus-visible:ring-destructive/25",
        danger:
          "border-transparent liquid-button-danger text-white disabled:text-muted-foreground disabled:opacity-100 aria-disabled:text-muted-foreground aria-disabled:opacity-100",
        link: "rounded-xs border-transparent text-foreground underline underline-offset-4 decoration-foreground/30 hover:decoration-foreground active:scale-100!",
      },
      size: {
        default:
          "h-9 gap-1.5 px-3.5 has-data-[icon=inline-end]:pr-3 has-data-[icon=inline-start]:pl-3",
        xs: "h-6 gap-1 px-2 text-xs has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3",
        sm: "h-8 gap-1.5 px-3 has-data-[icon=inline-end]:pr-2.5 has-data-[icon=inline-start]:pl-2.5",
        lg: "h-10 gap-2 rounded-full px-4 has-data-[icon=inline-end]:pr-3.5 has-data-[icon=inline-start]:pl-3.5",
        icon: "size-9",
        "icon-xs": "size-6 [&_svg:not([class*='size-'])]:size-3",
        "icon-sm": "size-8",
        "icon-lg": "size-10",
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
