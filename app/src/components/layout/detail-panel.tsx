import { IconX } from "@tabler/icons-react";
import { motion, useReducedMotion } from "motion/react";
import {
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { GlassIconButton } from "@/components/liquid";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { panelClose, panelOpen } from "@/lib/motion";
import { cn } from "@/lib/utils";

/**
 * A main pane with details beside it when there is room, or in a sheet on narrow windows.
 *
 * The open/closed state belongs to the caller, in practice a search parameter, so opening a detail
 * is a real navigation: it survives a reload, it can be linked to, and Back closes it.
 *
 * Beside the main pane it is a split pane whose room springs open and closed, so the main pane glides
 * aside in step with it. The pane itself keeps its open width throughout and slides in whole, so its
 * content never reflows; it fades and settles from a slight offset and scale as it arrives.
 *
 * A SHEET COVERS THE MAIN PANE, so whatever there is waiting on the person (`waiting`, an approval
 * card) is drawn at the top of the sheet as well. A Bot's screen opens itself while the Bot works,
 * and on a narrow window that sheet used to hide the approval the Bot then stopped for, until the
 * person thought to close it. Beside the main pane it is already in view, and is not repeated.
 *
 * ON A PHONE (< 640px) THE SHEET RISES FROM THE FOOT, as an iOS sheet does: a side sheet there is a
 * cramped column the width of the screen less a sliver, its close button in the far corner. From the
 * bottom it takes 90% of the height, keeps the page peeking above it, and its content is in reach.
 */

const PHONE_QUERY = "(max-width: 639px)";

function subscribePhone(onChange: () => void) {
  if (typeof window === "undefined" || !window.matchMedia) return () => {};
  const query = window.matchMedia(PHONE_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

function isPhone() {
  return typeof window !== "undefined" && window.matchMedia
    ? window.matchMedia(PHONE_QUERY).matches
    : false;
}

/** Whether the window is phone-narrow. Follows rotation and resizes. */
function usePhone() {
  return useSyncExternalStore(subscribePhone, isPhone, () => false);
}

const DEFAULT_DETAIL_WIDTH = 360;
const MIN_MAIN_WIDTH = 400;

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
  const phone = usePhone();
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
            // Solid opaque sheet matching sidebar surface so chat text never bleeds through.
            className={cn(
              "gap-0 overflow-hidden bg-sidebar! backdrop-blur-none!",
              phone
                ? "h-[90dvh]! max-h-[90dvh]! rounded-t-[24px] [&>[data-slot=sheet-close]]:top-[1.625rem] [&>[data-slot=sheet-close]]:right-3"
                : "max-sm:w-[calc(100vw-1rem)]! [&>[data-slot=sheet-close]]:top-2 [&>[data-slot=sheet-close]]:right-2",
            )}
            side={phone ? "bottom" : "right"}
            style={
              phone
                ? undefined
                : {
                    width: `min(${detailWidth}px, calc(100vw - 1rem))`,
                    maxWidth: "calc(100vw - 1rem)",
                  }
            }
            // Flush to the screen's foot on a phone, as a native sheet is; floated in elsewhere.
            variant={phone ? "default" : "inset"}
          >
            {phone ? (
              <div
                aria-hidden="true"
                className="mx-auto mt-2.5 mb-1 h-1 w-9 shrink-0 rounded-full bg-foreground/20"
                data-slot="sheet-grabber"
              />
            ) : null}
            <SheetTitle className="flex h-12 shrink-0 items-center pr-12 pl-4 font-semibold text-sm">
              {title ?? "Details"}
            </SheetTitle>
            <div
              className={cn(
                "min-h-0 flex-1 overflow-y-auto overscroll-y-contain",
                phone && "pb-[env(safe-area-inset-bottom,0px)]",
              )}
              data-slot="sheet-scroller"
            >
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
  // Reduced motion snaps between the two states: no travel, no fade.
  const shouldReduceMotion = useReducedMotion();
  /*
   * Hidden outright once the way out has finished, so a closed drawer costs no blur and nothing in
   * it can be reached. While it is leaving it is only inert.
   */
  const [gone, setGone] = useState(!open);
  if (open && gone) setGone(false);

  /*
   * What the pane showed while open, held through the way out. Callers derive `detail`, `title` and
   * the width from the open state, so on close they can switch to something else (or to nothing),
   * and the leaving pane would change its content, or squeeze, mid-slide.
   */
  const shown = useRef({ detail, title, width });
  if (open) shown.current = { detail, title, width };
  const pane = shown.current;

  const transition = shouldReduceMotion
    ? { duration: 0 }
    : open
      ? panelOpen
      : panelClose;
  const resting = open || shouldReduceMotion;

  return (
    /*
     * Two layers. The track gives the main pane its room back a frame at a time, so the chat glides
     * aside in step with the pane. The pane inside is fixed at its open width and pinned to the
     * track's right edge, so it slides in whole: its content never reflows during the motion.
     */
    <motion.div
      animate={{ width: open ? pane.width : 0 }}
      className="relative shrink-0 overflow-hidden"
      data-slot="detail-track"
      // No entry animation on first paint: URL-opened panels should appear as initial state.
      initial={false}
      onAnimationComplete={() => {
        if (!open) setGone(true);
      }}
      transition={transition}
    >
      <motion.div
        animate={{
          opacity: open ? 1 : 0,
          x: resting ? 0 : 24,
          scale: resting ? 1 : 0.985,
        }}
        className={cn(
          "absolute inset-y-0 right-0 flex origin-right flex-col overflow-hidden border-l border-sidebar-border/60 bg-sidebar",
          gone && "invisible",
        )}
        data-slot="detail-pane"
        inert={!open}
        initial={false}
        style={{ width: pane.width }}
        transition={transition}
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
            {pane.title}
          </div>
          <GlassIconButton
            aria-label="Close details"
            icon={<IconX className="size-4" stroke={1.75} />}
            onClick={onClose}
          />
        </div>
        {/*
         * Kept through the way out so the pane leaves with its content, then unmounted so dismissed
         * form state and detail queries do not remain active.
         */}
        {gone ? null : (
          <div className="min-h-0 flex-1 overflow-y-auto">{pane.detail}</div>
        )}
      </motion.div>
    </motion.div>
  );
}
