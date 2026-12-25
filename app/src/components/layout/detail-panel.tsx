import { IconX } from "@tabler/icons-react";
import { motion, useReducedMotion } from "motion/react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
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
const DEFAULT_RESIZE_MIN = 380;
const DEFAULT_RESIZE_MAX = 820;
const KEYBOARD_RESIZE_STEP = 24;

function clampWidth(value: number, min: number, max: number): number {
  return Math.round(Math.min(max, Math.max(min, value)));
}

function readStoredWidth(
  storageKey: string | undefined,
  min: number,
  max: number,
): number | null {
  if (!storageKey || typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return null;
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed)) return null;
    return clampWidth(parsed, min, max);
  } catch {
    return null;
  }
}

function writeStoredWidth(storageKey: string | undefined, width: number): void {
  if (!storageKey || typeof window === "undefined") return;
  try {
    window.localStorage.setItem(storageKey, String(Math.round(width)));
  } catch {
    // Ignore private-mode / quota errors.
  }
}

export function DetailPanel({
  open,
  onClose,
  title,
  detail,
  detailWidth = DEFAULT_DETAIL_WIDTH,
  resizable = false,
  minWidth = DEFAULT_RESIZE_MIN,
  maxWidth = DEFAULT_RESIZE_MAX,
  storageKey,
  hideHeader = false,
  accessibleTitle = "Details",
  fillHeight = false,
  mobileSide = "bottom",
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
  /** Enables a desktop drag-resize divider along the pane's left edge. */
  resizable?: boolean;
  /** Minimum width in pixels when `resizable` is true. */
  minWidth?: number;
  /** Maximum width in pixels when `resizable` is true. */
  maxWidth?: number;
  /** Optional `localStorage` key used to persist user-dragged width. */
  storageKey?: string;
  /** Suppresses the default header row when `detail` owns its own header (e.g. `ArtifactPane`). */
  hideHeader?: boolean;
  /** Accessible sheet title used when `hideHeader` is true. */
  accessibleTitle?: string;
  /** Lets `detail` fill the full pane height without an outer scroll wrapper (for embedded frames). */
  fillHeight?: boolean;
  /** Which edge the sheet slides from on phone viewports (< 640px). Defaults to `"bottom"`. */
  mobileSide?: "bottom" | "right";
  /** What in the main pane waits on the person: drawn atop the sheet, which would cover it. */
  waiting?: ReactNode;
  children: ReactNode;
}) {
  const container = useRef<HTMLDivElement>(null);
  const [overlay, setOverlay] = useState(true);
  const [containerWidth, setContainerWidth] = useState(0);
  const phone = usePhone();

  const [storedWidth, setStoredWidth] = useState<number | null>(() =>
    resizable ? readStoredWidth(storageKey, minWidth, maxWidth) : null,
  );
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    if (!resizable) return;
    setStoredWidth(readStoredWidth(storageKey, minWidth, maxWidth));
  }, [resizable, storageKey, minWidth, maxWidth]);

  const effectiveMaxWidth =
    containerWidth > 0
      ? Math.max(minWidth, Math.min(maxWidth, containerWidth - MIN_MAIN_WIDTH))
      : maxWidth;

  const activeWidth = resizable
    ? clampWidth(storedWidth ?? detailWidth, minWidth, effectiveMaxWidth)
    : detailWidth;

  useLayoutEffect(() => {
    const element = container.current;
    if (!element) return;
    const measure = (width: number) => {
      setContainerWidth(width);
      const requiredWidth = resizable ? minWidth : detailWidth;
      setOverlay(width < requiredWidth + MIN_MAIN_WIDTH);
    };
    measure(element.getBoundingClientRect().width);
    const observer = new ResizeObserver(([entry]) => {
      if (entry) measure(entry.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [detailWidth, minWidth, resizable]);

  const handleWidthChange = useCallback(
    (next: number, commit: boolean) => {
      const clamped = clampWidth(next, minWidth, effectiveMaxWidth);
      setStoredWidth(clamped);
      if (commit) writeStoredWidth(storageKey, clamped);
    },
    [effectiveMaxWidth, minWidth, storageKey],
  );

  // Latch sheet geometry and header visibility while open so closing never snaps to bottom or flashes chrome mid-exit.
  const latchedSheetRef = useRef({ mobileSide, hideHeader });
  if (open) {
    latchedSheetRef.current = { mobileSide, hideHeader };
  }
  const effectiveMobileSide = open
    ? mobileSide
    : latchedSheetRef.current.mobileSide;
  const effectiveHideHeader = open
    ? hideHeader
    : latchedSheetRef.current.hideHeader;
  const sheetSide = phone ? effectiveMobileSide : "right";
  const isPhoneBottom = phone && effectiveMobileSide === "bottom";
  const isPhoneRight = phone && effectiveMobileSide === "right";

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
              isPhoneBottom
                ? "data-[side=bottom]:top-[max(0.75rem,env(safe-area-inset-top))] data-[side=bottom]:max-h-none rounded-t-[24px] [&>[data-slot=sheet-close]]:top-[1.625rem] [&>[data-slot=sheet-close]]:right-3"
                : isPhoneRight
                  ? "w-[calc(100vw-0.75rem)]! max-w-none! rounded-l-[24px] pt-[env(safe-area-inset-top,0px)] [&>[data-slot=sheet-close]]:top-[max(0.5rem,env(safe-area-inset-top))] [&>[data-slot=sheet-close]]:right-2"
                  : "max-sm:w-[calc(100vw-1rem)]! [&>[data-slot=sheet-close]]:top-2 [&>[data-slot=sheet-close]]:right-2",
              effectiveHideHeader && "[&>[data-slot=sheet-close]]:hidden",
            )}
            side={sheetSide}
            style={
              phone
                ? undefined
                : {
                    width: `min(${activeWidth}px, calc(100vw - 1rem))`,
                    maxWidth: "calc(100vw - 1rem)",
                  }
            }
            // Flush to the screen edge on a phone (foot for bottom sheets, right edge for side sheets); floated in elsewhere.
            variant={phone ? "default" : "inset"}
          >
            {isPhoneBottom ? (
              <div
                aria-hidden="true"
                className="mx-auto mt-2.5 mb-1 h-1 w-9 shrink-0 rounded-full bg-foreground/20"
                data-slot="sheet-grabber"
              />
            ) : null}
            {effectiveHideHeader ? (
              <SheetTitle className="sr-only">{accessibleTitle}</SheetTitle>
            ) : (
              <SheetTitle className="flex h-10 shrink-0 items-center border-border/50 border-b pr-12 pl-3.5 font-medium text-[13px]">
                {title ?? "Details"}
              </SheetTitle>
            )}
            <div
              className={cn(
                "min-h-0 flex-1",
                fillHeight
                  ? "flex flex-col overflow-hidden"
                  : "overflow-y-auto overscroll-y-contain",
                phone && "pb-[var(--safe-bottom-snug)]",
              )}
              data-slot="sheet-scroller"
            >
              {open && waiting ? (
                <div className="shrink-0 px-4 pt-2 empty:hidden">{waiting}</div>
              ) : null}
              {open ? detail : null}
            </div>
          </SheetContent>
        </Sheet>
      ) : (
        <DetailDrawer
          detail={detail}
          dragging={dragging}
          fillHeight={fillHeight}
          hideHeader={hideHeader}
          maxWidth={effectiveMaxWidth}
          minWidth={minWidth}
          onClose={onClose}
          onDraggingChange={setDragging}
          onWidthChange={handleWidthChange}
          open={open}
          resizable={resizable}
          title={title}
          width={activeWidth}
        />
      )}
      {dragging ? (
        // Transparent full-viewport capture shield while dragging so embedded iframes never swallow pointermove/pointerup.
        <div
          aria-hidden="true"
          className="fixed inset-0 z-50 cursor-col-resize select-none"
          data-slot="detail-resize-shield"
        />
      ) : null}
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
  resizable,
  minWidth,
  maxWidth,
  hideHeader,
  fillHeight,
  dragging,
  onDraggingChange,
  onWidthChange,
}: {
  open: boolean;
  onClose: () => void;
  title?: ReactNode;
  detail?: ReactNode;
  width: number;
  resizable: boolean;
  minWidth: number;
  maxWidth: number;
  hideHeader: boolean;
  fillHeight: boolean;
  dragging: boolean;
  onDraggingChange: (dragging: boolean) => void;
  onWidthChange: (width: number, commit: boolean) => void;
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
  const shown = useRef({ detail, title, width, hideHeader, fillHeight });
  if (open) shown.current = { detail, title, width, hideHeader, fillHeight };
  const pane = shown.current;

  const dragStartRef = useRef<{ startX: number; startWidth: number } | null>(
    null,
  );
  const latestWidthRef = useRef(pane.width);
  latestWidthRef.current = pane.width;

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!resizable || !open || event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragStartRef.current = {
      startX: event.clientX,
      startWidth: latestWidthRef.current,
    };
    onDraggingChange(true);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragStartRef.current;
    if (!drag) return;
    const delta = drag.startX - event.clientX;
    onWidthChange(drag.startWidth + delta, false);
  };

  const finishDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragStartRef.current;
    if (!drag) return;
    dragStartRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    const delta = drag.startX - event.clientX;
    onWidthChange(drag.startWidth + delta, true);
    onDraggingChange(false);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!resizable || !open) return;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      onWidthChange(pane.width + KEYBOARD_RESIZE_STEP, true);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      onWidthChange(pane.width - KEYBOARD_RESIZE_STEP, true);
    }
  };

  const transition =
    dragging || shouldReduceMotion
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
        {resizable && open ? (
          // biome-ignore lint/a11y/useSemanticElements: interactive pointer-capture resize divider uses a container div with ARIA separator semantics.
          <div
            aria-label="Resize artifact pane"
            aria-orientation="vertical"
            aria-valuemax={maxWidth}
            aria-valuemin={minWidth}
            aria-valuenow={pane.width}
            className={cn(
              "group/resize absolute inset-y-0 left-0 z-20 w-2 cursor-col-resize touch-none outline-none",
              dragging && "bg-ring/15",
            )}
            data-slot="detail-resize-handle"
            onKeyDown={handleKeyDown}
            onPointerCancel={finishDrag}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={finishDrag}
            role="separator"
            tabIndex={0}
          >
            <div
              className={cn(
                "mx-auto h-full w-[2px] transition-colors group-hover/resize:bg-ring/60 group-focus-visible/resize:bg-ring",
                dragging ? "bg-ring" : "bg-transparent",
              )}
            />
          </div>
        ) : null}

        {pane.hideHeader ? null : (
          /* Rendered for the whole animation, so the way out is available immediately. */
          <div
            className="flex h-10 shrink-0 flex-row items-center justify-between gap-2 border-border/50 border-b px-3.5 font-medium text-[13px]"
            data-slot="detail-pane-header"
          >
            <div
              className="flex w-full min-w-0 items-center gap-1.5"
              data-slot="detail-pane-title"
            >
              {pane.title}
            </div>
            <button
              aria-label="Close details"
              className="liquid-focus -mr-1.5 grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
              onClick={onClose}
              type="button"
            >
              <IconX className="size-3.5" stroke={1.75} />
            </button>
          </div>
        )}
        {/*
         * Kept through the way out so the pane leaves with its content, then unmounted so dismissed
         * form state and detail queries do not remain active.
         */}
        {gone ? null : (
          <div
            className={cn(
              "min-h-0 flex-1",
              pane.fillHeight
                ? "flex flex-col overflow-hidden"
                : "overflow-y-auto",
            )}
          >
            {pane.detail}
          </div>
        )}
      </motion.div>
    </motion.div>
  );
}
