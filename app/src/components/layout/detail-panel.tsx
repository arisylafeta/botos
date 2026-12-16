import { IconX } from "@tabler/icons-react";
import { motion, useReducedMotion } from "motion/react";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { DURATION, EASE_IN, EASE_OUT, smooth } from "@/lib/motion";
import { cn } from "@/lib/utils";

/**
 * A main pane with details beside it when there is room, or in a sheet on narrow windows.
 *
 * The open/closed state belongs to the caller, in practice a search parameter, so opening a detail
 * is a real navigation: it survives a reload, it can be linked to, and Back closes it.
 *
 * Beside the main pane it is a frosted drawer, 8px in from the panel's edge. Its room is given and
 * taken back in one step, so the main pane is laid out once per open or close, and only the drawer's
 * opacity and transform animate. Closing, it fades over the main pane that has already grown back.
 *
 * A SHEET COVERS THE MAIN PANE, so whatever there is waiting on the person (`waiting`, an approval
 * card) is drawn at the top of the sheet as well. A Bot's screen opens itself while the Bot works,
 * and on a narrow window that sheet used to hide the approval the Bot then stopped for, until the
 * person thought to close it. Beside the main pane it is already in view, and is not repeated.
 */

const DEFAULT_DETAIL_WIDTH = 400;
const MIN_MAIN_WIDTH = 400;
/** The pane floats this far in from the content panel's top, right and bottom edges. */
const PANE_INSET = 8;

/** The pane slides this far as it fades. Small: it arrives, it does not travel. */
const PANE_OFFSET = "translateX(16px)";
const CONTENT_OFFSET = "translateY(4px)";

export function DetailPanel({
  open,
  onClose,
  title,
  detail,
  detailWidth = DEFAULT_DETAIL_WIDTH,
  waiting,
  children,
}: {
  open: boolean;
  onClose: () => void;
  /** Rendered at the left of the detail pane's header row, beside the close button. */
  title?: ReactNode;
  detail?: ReactNode;
  /** Open width of the detail pane, in pixels. */
  detailWidth?: number;
  /** What in the main pane waits on the person: drawn atop the sheet, which would cover it. */
  waiting?: ReactNode;
  children: ReactNode;
}) {
  const container = useRef<HTMLDivElement>(null);
  const [overlay, setOverlay] = useState(true);
  useLayoutEffect(() => {
    const element = container.current;
    if (!element) return;
    const measure = (width: number) =>
      setOverlay(width < detailWidth + MIN_MAIN_WIDTH);
    measure(element.getBoundingClientRect().width);
    const observer = new ResizeObserver(([entry]) => {
      if (entry) measure(entry.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [detailWidth]);

  return (
    <div ref={container} className="flex h-full min-h-0">
      <div className="flex flex-1 min-w-0 flex-col">{children}</div>
      {overlay ? (
        <Sheet
          open={open}
          onOpenChange={(next) => {
            if (!next) onClose();
          }}
        >
          <SheetContent
            // The close button is centred in the 48px title row, 8px from the sheet's corner.
            /*
             * On a phone the sheet takes the whole width it may, whatever `detailWidth` asks for: a
             * sheet 14px narrower than the window reads as a mistake. Important, to outrank the
             * inline width below.
             */
            className="gap-0 overflow-hidden max-sm:w-[calc(100vw-1rem)]! [&>[data-slot=sheet-close]]:top-2 [&>[data-slot=sheet-close]]:right-2"
            // The sheet floats 8px in from the window's edges, so it is never wider than that leaves.
            style={{
              width: `min(${detailWidth}px, calc(100vw - 1rem))`,
              maxWidth: "calc(100vw - 1rem)",
            }}
          >
            <SheetTitle className="flex h-12 shrink-0 items-center pr-12 pl-4 font-semibold text-sm">
              {title ?? "Details"}
            </SheetTitle>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {open && waiting ? (
                <div className="px-4 pt-2 empty:hidden">{waiting}</div>
              ) : null}
              {open ? detail : null}
            </div>
          </SheetContent>
        </Sheet>
      ) : (
        <DetailDrawer
          detail={detail}
          onClose={onClose}
          open={open}
          title={title}
          width={detailWidth}
        />
      )}
    </div>
  );
}

/** The drawer beside the main pane. Its own component, so its closed state starts fresh each time it is drawn. */
function DetailDrawer({
  open,
  onClose,
  title,
  detail,
  width,
}: {
  open: boolean;
  onClose: () => void;
  title?: ReactNode;
  detail?: ReactNode;
  width: number;
}) {
  // Reduced motion keeps the fade, which explains the change, and drops the movement.
  const shouldReduceMotion = useReducedMotion();
  /*
   * Hidden outright once the way out has finished, so a closed drawer costs no blur and nothing in
   * it can be reached. While it is leaving it is only inert.
   */
  const [gone, setGone] = useState(!open);
  if (open && gone) setGone(false);

  return (
    // The room the drawer takes from the main pane. Never animated: one layout per open or close.
    <div
      className="relative shrink-0"
      style={{ width: open ? width + PANE_INSET : 0 }}
    >
      <motion.div
        animate={{
          opacity: open ? 1 : 0,
          transform:
            open || shouldReduceMotion ? "translateX(0px)" : PANE_OFFSET,
        }}
        className={cn(
          "liquid-pane absolute inset-y-2 right-2 flex flex-col overflow-hidden rounded-pane",
          gone && "invisible",
        )}
        data-slot="detail-pane"
        inert={!open}
        // No entry animation on first paint: URL-opened panels should appear as initial state.
        initial={false}
        onAnimationComplete={() => {
          if (!open) setGone(true);
        }}
        style={{ width }}
        transition={
          shouldReduceMotion
            ? { duration: DURATION.fast, ease: EASE_OUT }
            : open
              ? smooth
              : { duration: DURATION.exit, ease: EASE_IN }
        }
      >
        {/* Rendered for the whole animation, so the way out is available immediately. */}
        <div
          className="flex h-12 shrink-0 flex-row items-center justify-between gap-2 pr-2 pl-4"
          data-slot="detail-pane-header"
        >
          <div
            className="flex w-full min-w-0 items-center gap-1.5 font-semibold text-sm"
            data-slot="detail-pane-title"
          >
            {title}
          </div>
          <Button
            aria-label="Close details"
            className="text-muted-foreground hover:text-foreground"
            onClick={onClose}
            size="icon-sm"
            variant="ghost"
          >
            <IconX stroke={1.75} />
          </Button>
        </div>
        {/*
         * Unmount while closed so dismissed form state and detail queries do not remain active.
         */}
        {open ? (
          <motion.div
            animate={{ opacity: 1, transform: "translateY(0px)" }}
            className="min-h-0 flex-1 overflow-y-auto"
            initial={{
              opacity: 0,
              transform: shouldReduceMotion ? "none" : CONTENT_OFFSET,
            }}
            transition={{ duration: DURATION.base, ease: EASE_OUT }}
          >
            {detail}
          </motion.div>
        ) : null}
      </motion.div>
    </div>
  );
}
