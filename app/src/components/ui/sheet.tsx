import { Dialog as SheetPrimitive } from "@base-ui/react/dialog";
import { IconX } from "@tabler/icons-react";
import type * as React from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

function Sheet({ ...props }: SheetPrimitive.Root.Props) {
  return <SheetPrimitive.Root data-slot="sheet" {...props} />;
}

function SheetTrigger({ ...props }: SheetPrimitive.Trigger.Props) {
  return <SheetPrimitive.Trigger data-slot="sheet-trigger" {...props} />;
}

function SheetClose({ ...props }: SheetPrimitive.Close.Props) {
  return <SheetPrimitive.Close data-slot="sheet-close" {...props} />;
}

function SheetPortal({ ...props }: SheetPrimitive.Portal.Props) {
  return <SheetPrimitive.Portal data-slot="sheet-portal" {...props} />;
}

function SheetOverlay({ className, ...props }: SheetPrimitive.Backdrop.Props) {
  return (
    <SheetPrimitive.Backdrop
      data-slot="sheet-overlay"
      className={cn("liquid-scrim fixed inset-0 z-50", className)}
      {...props}
    />
  );
}

/**
 * Floats the sheet a few pixels in from the screen's edges, with its own border and rounded corners,
 * instead of running flush to them. Every rule is keyed on both `data-side` and `data-variant`, so it
 * outranks the single-attribute edge rules above it whatever order Tailwind writes them in.
 */
const INSET_CLASSES =
  "data-[variant=inset]:rounded-float data-[side=right]:data-[variant=inset]:top-[max(0.5rem,env(safe-area-inset-top))] data-[side=right]:data-[variant=inset]:bottom-2 max-md:data-[side=right]:data-[variant=inset]:bottom-0 max-md:data-[side=right]:data-[variant=inset]:rounded-b-none data-[side=right]:data-[variant=inset]:right-2 data-[side=right]:data-[variant=inset]:h-auto data-[side=left]:data-[variant=inset]:top-[max(0.5rem,env(safe-area-inset-top))] data-[side=left]:data-[variant=inset]:bottom-2 max-md:data-[side=left]:data-[variant=inset]:bottom-0 max-md:data-[side=left]:data-[variant=inset]:rounded-b-none data-[side=left]:data-[variant=inset]:left-2 data-[side=left]:data-[variant=inset]:h-auto data-[side=top]:data-[variant=inset]:top-[max(0.5rem,env(safe-area-inset-top))] data-[side=top]:data-[variant=inset]:inset-x-2 data-[side=bottom]:data-[variant=inset]:bottom-2 data-[side=bottom]:data-[variant=inset]:inset-x-2 max-md:data-[side=bottom]:data-[variant=inset]:bottom-0 max-md:data-[side=bottom]:data-[variant=inset]:inset-x-0 max-md:data-[side=bottom]:data-[variant=inset]:rounded-b-none";

/*
 * Both ways on the strong `--ease-out` curve (`ease-out` here): 260ms in, 190ms out. A sheet that
 * leaves with `ease-in` hangs on screen for the first half of its exit, exactly when the person has
 * already moved on. CSS transitions retarget from the live value, so a reopen mid-close turns around.
 */
function SheetContent({
  className,
  children,
  side = "right",
  variant = "inset",
  showCloseButton = true,
  ...props
}: SheetPrimitive.Popup.Props & {
  side?: "top" | "right" | "bottom" | "left";
  /** `inset` (the default) floats the sheet 8px in from the edges; `default` runs it flush to them. */
  variant?: "default" | "inset";
  showCloseButton?: boolean;
}) {
  return (
    <SheetPortal>
      <SheetOverlay />
      <SheetPrimitive.Popup
        data-slot="sheet-content"
        data-side={side}
        data-variant={variant}
        className={cn(
          "fixed z-50 flex flex-col gap-4 border border-hairline bg-popover bg-clip-padding text-popover-foreground text-sm shadow-xl backdrop-blur-none transition-[opacity,translate] duration-[260ms] ease-out data-ending-style:opacity-0 data-ending-style:duration-[190ms] data-starting-style:opacity-0 motion-reduce:translate-none! motion-reduce:duration-[120ms]",
          "data-[side=bottom]:inset-x-0 data-[side=bottom]:bottom-0 data-[side=bottom]:h-auto data-[side=bottom]:max-h-[calc(100%-env(safe-area-inset-top,0px)-0.5rem)] data-[side=bottom]:data-ending-style:translate-y-10 data-[side=bottom]:data-starting-style:translate-y-10",
          "data-[side=left]:inset-y-0 data-[side=left]:left-0 data-[side=left]:h-full data-[side=left]:w-3/4 data-[side=left]:data-ending-style:-translate-x-10 data-[side=left]:data-starting-style:-translate-x-10 data-[side=left]:sm:max-w-sm",
          "data-[side=right]:inset-y-0 data-[side=right]:right-0 data-[side=right]:h-full data-[side=right]:w-3/4 data-[side=right]:data-ending-style:translate-x-10 data-[side=right]:data-starting-style:translate-x-10 data-[side=right]:sm:max-w-sm",
          "data-[side=top]:inset-x-0 data-[side=top]:top-0 data-[side=top]:h-auto data-[side=top]:data-ending-style:-translate-y-10 data-[side=top]:data-starting-style:-translate-y-10",
          INSET_CLASSES,
          className,
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <SheetPrimitive.Close
            data-slot="sheet-close"
            render={
              <Button
                aria-label="Close"
                className="absolute top-3 right-3 size-7 rounded-md text-muted-foreground hover:text-foreground"
                size="icon-sm"
                variant="ghost"
              />
            }
          >
            <IconX className="size-3.5" stroke={1.75} />
            <span className="sr-only">Close</span>
          </SheetPrimitive.Close>
        )}
      </SheetPrimitive.Popup>
    </SheetPortal>
  );
}

function SheetHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-header"
      className={cn("flex flex-col gap-0.5 p-4", className)}
      {...props}
    />
  );
}

function SheetFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-footer"
      className={cn(
        "mt-auto flex flex-col gap-2 p-4 max-md:pb-[var(--safe-bottom-snug)]",
        className,
      )}
      {...props}
    />
  );
}

function SheetTitle({ className, ...props }: SheetPrimitive.Title.Props) {
  return (
    <SheetPrimitive.Title
      data-slot="sheet-title"
      className={cn(
        "font-heading text-[15px] font-semibold tracking-[-0.01em] text-foreground",
        className,
      )}
      {...props}
    />
  );
}

function SheetDescription({
  className,
  ...props
}: SheetPrimitive.Description.Props) {
  return (
    <SheetPrimitive.Description
      data-slot="sheet-description"
      className={cn("text-[12px] text-muted-foreground", className)}
      {...props}
    />
  );
}

export {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
};
