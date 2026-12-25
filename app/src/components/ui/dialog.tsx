import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { IconX } from "@tabler/icons-react";
import type * as React from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/*
 * Where the last press or key landed, so a dialog can grow out of whatever opened it. Base UI's
 * dialog has no anchor (a menu item, a row, a keyboard shortcut and code can all open one), so
 * this is the one thing every opener has in common. One passive capture listener for the app.
 */
let origin: { x: number; y: number; at: number } | null = null;
if (typeof document !== "undefined") {
  document.addEventListener(
    "pointerdown",
    (event) => {
      origin = { x: event.clientX, y: event.clientY, at: event.timeStamp };
    },
    { capture: true, passive: true },
  );
  document.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      const el = document.activeElement;
      if (!(el instanceof HTMLElement) || el === document.body) return;
      const box = el.getBoundingClientRect();
      origin = {
        x: box.left + box.width / 2,
        y: box.top + box.height / 2,
        at: event.timeStamp,
      };
    },
    { capture: true, passive: true },
  );
}

/** Writes the offset from the popup's centre to its opener, read by `.liquid-dialog`. */
function growFrom(popup: HTMLElement | null) {
  if (!popup) return;
  const recent = origin && performance.now() - origin.at < 1200 ? origin : null;
  if (!recent) {
    popup.style.setProperty("--grow-x", "0px");
    popup.style.setProperty("--grow-y", "10px");
    popup.style.setProperty("--grow-scale", "0.94");
    return;
  }
  // Measured without the entering transform, which is what `offset*` give.
  const box = popup.getBoundingClientRect();
  const cx = box.left + box.width / 2;
  const cy = box.top + box.height / 2;
  popup.style.setProperty("--grow-x", `${Math.round(recent.x - cx)}px`);
  popup.style.setProperty("--grow-y", `${Math.round(recent.y - cy)}px`);
  popup.style.setProperty("--grow-scale", "0.3");
}

/**
 * A centred modal, for a form that is short enough to finish in one sitting.
 *
 * WHY THIS EXISTS ALONGSIDE `DetailPanel`. The panel is the right answer on the screens somebody
 * lives in — writing a skill, editing an agent — where the list stays visible beside what you are
 * editing and the work is worth a URL. Admin is not that: a credential is added once and forgotten,
 * and giving it a route and a side panel dresses a two-field form as a place you might come back to.
 *
 * Built on the same Base UI dialog as `Sheet`, so focus trapping, scroll locking and the escape key
 * behave identically across the app rather than nearly identically.
 */
function Dialog({ ...props }: DialogPrimitive.Root.Props) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />;
}

function DialogTrigger({ ...props }: DialogPrimitive.Trigger.Props) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}

function DialogClose({ ...props }: DialogPrimitive.Close.Props) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

/**
 * The way out of a form dialog, drawn the one way the app draws it: an outline capsule, placed
 * first in `DialogFooter`, at the size of the primary beside it (`size` passes through).
 * `<DialogCancel />` says "Cancel"; give it children for a better word.
 */
function DialogCancel({
  children = "Cancel",
  size,
  ...props
}: Omit<DialogPrimitive.Close.Props, "render"> & {
  size?: React.ComponentProps<typeof Button>["size"];
}) {
  return (
    <DialogPrimitive.Close
      data-slot="dialog-cancel"
      render={<Button size={size} variant="outline" />}
      {...props}
    >
      {children}
    </DialogPrimitive.Close>
  );
}

function DialogPortal({ ...props }: DialogPrimitive.Portal.Props) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />;
}

function DialogOverlay({
  className,
  ...props
}: DialogPrimitive.Backdrop.Props) {
  return (
    <DialogPrimitive.Backdrop
      data-slot="dialog-overlay"
      className={cn("liquid-scrim fixed inset-0 z-50", className)}
      {...props}
    />
  );
}

function DialogContent({
  className,
  overlayClassName,
  children,
  showCloseButton = true,
  ...props
}: DialogPrimitive.Popup.Props & {
  showCloseButton?: boolean;
  /**
   * Restyles the backdrop behind this popup. A dialog stacked over another passes a heavier one
   * here, so the dialog underneath reads as background rather than as a competing surface.
   *
   * Setting this also forces the backdrop to exist: Base UI skips backdrops on nested dialogs,
   * and a stacked dialog is precisely the caller that asks for one.
   */
  overlayClassName?: string;
}) {
  return (
    <DialogPortal>
      <DialogOverlay
        className={overlayClassName}
        forceRender={overlayClassName !== undefined}
      />
      <DialogPrimitive.Popup
        data-slot="dialog-content"
        className={cn(
          /*
           * `max-h-[85svh]` with the body scrolling, not the popup growing: a form that is long on a
           * laptop must not push its own submit button off the bottom of the screen, which is exactly
           * where somebody looks for it.
           */
          "liquid-dialog -translate-x-1/2 -translate-y-1/2 fixed top-1/2 left-1/2 z-50 flex max-h-[85svh] w-[calc(100%-1.5rem)] max-w-lg flex-col gap-5 rounded-float border border-hairline bg-popover p-6 text-popover-foreground text-sm shadow-xl backdrop-blur-none max-sm:p-5",
          className,
        )}
        {...props}
        ref={(node) => {
          growFrom(node);
          const { ref } = props;
          if (typeof ref === "function") ref(node);
          else if (ref) ref.current = node;
        }}
      >
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close
            data-slot="dialog-close"
            render={
              <Button
                aria-label="Close"
                className="absolute top-3.5 right-3.5 size-7 rounded-md text-muted-foreground hover:text-foreground"
                size="icon-sm"
                variant="ghost"
              />
            }
          >
            <IconX className="size-3.5" stroke={1.75} />
            <span className="sr-only">Close</span>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Popup>
    </DialogPortal>
  );
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex flex-col gap-1.5 pr-10", className)}
      {...props}
    />
  );
}

/**
 * Body scrolls, so the header and footer stay put on a short viewport.
 *
 * `overflow-y-auto` is the half that was missing. `flex-1 min-h-0` lets this shrink, but without an
 * overflow it shrinks and then paints its content over the footer — which every dialog here was short
 * enough never to show.
 *
 * `overflow-x-hidden` because `overflow-y-auto` alone makes the sides scroll too: a Switch's larger
 * tap target (an invisible `after:` 12px past each side) at the right edge overflowed the 4px gutter
 * and gave the dialog a sideways scrollbar. The gutter still holds a 3px focus ring.
 */
function DialogBody({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-body"
      className={cn(
        "-mx-1 flex min-h-0 flex-1 flex-col gap-4 overflow-x-hidden overflow-y-auto px-1",
        className,
      )}
      {...props}
    />
  );
}

function DialogFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn("flex flex-row items-center justify-end gap-2", className)}
      {...props}
    />
  );
}

function DialogTitle({ className, ...props }: DialogPrimitive.Title.Props) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn(
        "font-heading font-semibold text-[15px] text-foreground leading-snug tracking-[-0.01em]",
        className,
      )}
      {...props}
    />
  );
}

function DialogDescription({
  className,
  ...props
}: DialogPrimitive.Description.Props) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn(
        "text-muted-foreground text-[12px] text-pretty leading-relaxed",
        className,
      )}
      {...props}
    />
  );
}

export {
  Dialog,
  DialogBody,
  DialogCancel,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
  growFrom,
};
