import { IconArrowDown } from "@tabler/icons-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  type RefObject,
  type TouchEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
  type WheelEvent,
} from "react";
import { cn } from "@/lib/utils";

/** Distance (px) from the bottom edge beyond which the floating scroll-to-bottom button appears. */
export const SCROLL_TO_BOTTOM_THRESHOLD_PX = 120;

export type ScrollMetrics = {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
};

/** Whether a scroll container is more than `threshold` px away from its bottom edge. */
export function isScrolledAwayFromBottom(
  element: ScrollMetrics,
  threshold = SCROLL_TO_BOTTOM_THRESHOLD_PX,
): boolean {
  return (
    element.scrollHeight - element.scrollTop - element.clientHeight > threshold
  );
}

/** Scrolls a container to its bottom edge, respecting `prefers-reduced-motion`. */
export function scrollElementToBottom(
  element: {
    scrollHeight: number;
    scrollTop: number;
    scrollTo?: HTMLElement["scrollTo"];
  } | null,
  reducedMotion = false,
): void {
  if (!element) return;
  const behavior: ScrollBehavior = reducedMotion ? "auto" : "smooth";
  if (typeof element.scrollTo === "function") {
    element.scrollTo({ top: element.scrollHeight, behavior });
  } else {
    element.scrollTop = element.scrollHeight;
  }
}

export type UseChatAutoScrollOptions = {
  /**
   * Distance (px) from the bottom within which scrolling down re-engages auto-follow.
   * Defaults to {@link SCROLL_TO_BOTTOM_THRESHOLD_PX}.
   */
  followThreshold?: number;
  /**
   * Distance (px) from the bottom past which `showScrollButton` becomes `true`.
   * Defaults to {@link SCROLL_TO_BOTTOM_THRESHOLD_PX}.
   */
  buttonThreshold?: number;
};

export type UseChatAutoScrollResult = {
  /** Direct ref to the scroll viewport element (for helpers like `useScrollToBottomOnKeyboard`). */
  scrollerRef: RefObject<HTMLDivElement | null>;
  /** Ref tracking whether the transcript should stay pinned to the bottom as content grows. */
  stickToBottomRef: RefObject<boolean>;
  /** True only when scrolled more than `buttonThreshold` px away from the bottom. */
  showScrollButton: boolean;
  /** Callback ref to attach to the scrollable viewport element. */
  setScrollerNode: (node: HTMLDivElement | null) => void;
  /** Callback ref to attach to the inner content wrapper whose height grows during streaming. */
  setContentNode: (node: HTMLDivElement | null) => void;
  /** Unconditionally pin to bottom (keyboard open, new user message, initial landing). */
  pinToBottom: () => void;
  /** Pin to bottom only when currently sticking and not mid smooth-scroll. */
  followIfPinned: () => void;
  /** Hide the scroll button (e.g. when a transcript becomes empty). */
  hideScrollButton: () => void;
  /** Smoothly scroll to the bottom and re-enable sticky auto-follow. */
  scrollToBottom: (reducedMotion?: boolean) => void;
  /** Props to spread onto the scrollable viewport `<div>`. */
  scrollerProps: {
    onScroll: () => void;
    onWheel: (event: WheelEvent<HTMLDivElement>) => void;
    onTouchStart: (event: TouchEvent<HTMLDivElement>) => void;
    onTouchMove: (event: TouchEvent<HTMLDivElement>) => void;
    onTouchEnd: () => void;
  };
};

/**
 * Continuous auto-scroll + floating scroll-to-bottom state for streaming chat transcripts:
 * - Attaches a `ResizeObserver` to both the inner content wrapper and viewport so live tokens,
 *   reasoning, tool cards, and images stay pinned to the bottom without jitter while `stickToBottom`
 *   is active.
 * - Immediately pauses auto-scroll when the reader wheels or touch-drags upward, never fighting
 *   them while they read earlier turns.
 * - Updates React `showScrollButton` state only when crossing the 120px threshold.
 */
export function useChatAutoScroll({
  followThreshold = SCROLL_TO_BOTTOM_THRESHOLD_PX,
  buttonThreshold = SCROLL_TO_BOTTOM_THRESHOLD_PX,
}: UseChatAutoScrollOptions = {}): UseChatAutoScrollResult {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);
  const autoScrollingToBottomRef = useRef(false);
  const lastScrollTopRef = useRef(0);
  const touchStartYRef = useRef<number | null>(null);
  const showScrollButtonRef = useRef(false);
  const [showScrollButton, setShowScrollButton] = useState(false);

  const observerRef = useRef<ResizeObserver | null>(null);
  const scrollEndCleanupRef = useRef<(() => void) | null>(null);

  const updateShowScrollButton = useCallback((next: boolean) => {
    if (showScrollButtonRef.current === next) return;
    showScrollButtonRef.current = next;
    setShowScrollButton(next);
  }, []);

  const hideScrollButton = useCallback(() => {
    updateShowScrollButton(false);
  }, [updateShowScrollButton]);

  const pinToBottom = useCallback(() => {
    stickToBottomRef.current = true;
    autoScrollingToBottomRef.current = false;
    updateShowScrollButton(false);
    const el = scrollerRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
      lastScrollTopRef.current = el.scrollTop;
    }
  }, [updateShowScrollButton]);

  const followIfPinned = useCallback(() => {
    if (!stickToBottomRef.current || autoScrollingToBottomRef.current) return;
    const el = scrollerRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    lastScrollTopRef.current = el.scrollTop;
    updateShowScrollButton(false);
  }, [updateShowScrollButton]);

  const scrollToBottom = useCallback(
    (reducedMotion = false) => {
      const el = scrollerRef.current;
      stickToBottomRef.current = true;
      updateShowScrollButton(false);
      if (!el) return;
      lastScrollTopRef.current = el.scrollTop;
      autoScrollingToBottomRef.current = !reducedMotion;
      scrollElementToBottom(el, reducedMotion);
      if (reducedMotion) {
        lastScrollTopRef.current = el.scrollTop;
      }
    },
    [updateShowScrollButton],
  );

  const pauseAutoScroll = useCallback(() => {
    stickToBottomRef.current = false;
    autoScrollingToBottomRef.current = false;
    const el = scrollerRef.current;
    if (el) {
      updateShowScrollButton(isScrolledAwayFromBottom(el, buttonThreshold));
    }
  }, [buttonThreshold, updateShowScrollButton]);

  const handleResize = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    if (autoScrollingToBottomRef.current) return;
    if (stickToBottomRef.current) {
      el.scrollTop = el.scrollHeight;
      lastScrollTopRef.current = el.scrollTop;
      updateShowScrollButton(false);
      return;
    }
    updateShowScrollButton(isScrolledAwayFromBottom(el, buttonThreshold));
  }, [buttonThreshold, updateShowScrollButton]);

  const handleResizeRef = useRef(handleResize);
  handleResizeRef.current = handleResize;

  const ensureObserver = useCallback((): ResizeObserver | null => {
    if (typeof ResizeObserver === "undefined") return null;
    if (!observerRef.current) {
      observerRef.current = new ResizeObserver(() => {
        handleResizeRef.current();
      });
    }
    return observerRef.current;
  }, []);

  useEffect(() => {
    return () => {
      observerRef.current?.disconnect();
      observerRef.current = null;
      scrollEndCleanupRef.current?.();
      scrollEndCleanupRef.current = null;
    };
  }, []);

  const setScrollerNode = useCallback(
    (node: HTMLDivElement | null) => {
      const prev = scrollerRef.current;
      if (prev === node) return;
      if (prev) {
        observerRef.current?.unobserve(prev);
        scrollEndCleanupRef.current?.();
        scrollEndCleanupRef.current = null;
      }
      scrollerRef.current = node;
      if (node) {
        lastScrollTopRef.current = node.scrollTop;
        ensureObserver()?.observe(node);
        const onScrollEnd = () => {
          if (!autoScrollingToBottomRef.current) return;
          autoScrollingToBottomRef.current = false;
          if (stickToBottomRef.current) {
            node.scrollTop = node.scrollHeight;
            lastScrollTopRef.current = node.scrollTop;
            updateShowScrollButton(false);
          }
        };
        node.addEventListener("scrollend", onScrollEnd);
        scrollEndCleanupRef.current = () => {
          node.removeEventListener("scrollend", onScrollEnd);
        };
      }
    },
    [ensureObserver, updateShowScrollButton],
  );

  const setContentNode = useCallback(
    (node: HTMLDivElement | null) => {
      const prev = contentRef.current;
      if (prev === node) return;
      if (prev) {
        observerRef.current?.unobserve(prev);
      }
      contentRef.current = node;
      if (node) {
        ensureObserver()?.observe(node);
      }
    },
    [ensureObserver],
  );

  const onScroll = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    const prevTop = lastScrollTopRef.current;
    const currentTop = el.scrollTop;

    if (autoScrollingToBottomRef.current) {
      if (distance <= followThreshold) {
        autoScrollingToBottomRef.current = false;
      } else if (currentTop > prevTop) {
        lastScrollTopRef.current = currentTop;
        return;
      } else {
        autoScrollingToBottomRef.current = false;
      }
    }

    const scrolledUp = currentTop < prevTop - 1;
    lastScrollTopRef.current = currentTop;

    if (scrolledUp) {
      stickToBottomRef.current = false;
    } else {
      stickToBottomRef.current = distance <= followThreshold;
    }

    updateShowScrollButton(distance > buttonThreshold);
  }, [buttonThreshold, followThreshold, updateShowScrollButton]);

  const onWheel = useCallback(
    (event: WheelEvent<HTMLDivElement>) => {
      if (event.deltaY < 0) {
        pauseAutoScroll();
      }
    },
    [pauseAutoScroll],
  );

  const onTouchStart = useCallback((event: TouchEvent<HTMLDivElement>) => {
    touchStartYRef.current = event.touches[0]?.clientY ?? null;
  }, []);

  const onTouchMove = useCallback(
    (event: TouchEvent<HTMLDivElement>) => {
      const startY = touchStartYRef.current;
      const currentY = event.touches[0]?.clientY;
      if (startY !== null && currentY !== undefined && currentY > startY + 4) {
        pauseAutoScroll();
      }
    },
    [pauseAutoScroll],
  );

  const onTouchEnd = useCallback(() => {
    touchStartYRef.current = null;
  }, []);

  return {
    scrollerRef,
    stickToBottomRef,
    showScrollButton,
    setScrollerNode,
    setContentNode,
    pinToBottom,
    followIfPinned,
    hideScrollButton,
    scrollToBottom,
    scrollerProps: {
      onScroll,
      onWheel,
      onTouchStart,
      onTouchMove,
      onTouchEnd,
    },
  };
}

export type ScrollToBottomButtonProps = {
  /** Whether the button should be visible (when scrolled > 120px away from bottom). */
  visible: boolean;
  /** Called on click; receives whether reduced motion is preferred. */
  onClick: (reducedMotion: boolean) => void;
  className?: string;
};

/** Whether the current environment prefers reduced motion. */
function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * Floating Liquid Glass circular icon button (`↓`) positioned centered above the bottom edge of a
 * chat transcript when the reader scrolls up past the latest messages.
 */
export function ScrollToBottomButton({
  visible,
  onClick,
  className,
}: ScrollToBottomButtonProps) {
  const reducedMotion = Boolean(useReducedMotion()) || prefersReducedMotion();

  return (
    <div
      className={cn(
        "pointer-events-none absolute inset-x-0 bottom-3 z-20 flex justify-center transition-[bottom] duration-200 ease-out motion-reduce:transition-none",
        className,
      )}
    >
      <AnimatePresence initial={false}>
        {visible ? (
          <motion.button
            animate={{ opacity: 1, scale: 1, y: 0 }}
            aria-label="Scroll to bottom"
            className={cn(
              "liquid-float liquid-press pointer-events-auto relative inline-flex size-8 cursor-pointer select-none items-center justify-center rounded-full text-foreground/80 shadow-glass-1 outline-none hover:bg-popover/90 hover:text-foreground hover:shadow-glass-2 focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) dark:hover:bg-popover/85",
              // Invisible 44px touch-target expansion on mobile without enlarging the 32px glass circle.
              "after:absolute after:-inset-1.5 after:rounded-full after:content-['']",
            )}
            data-slot="scroll-to-bottom-button"
            exit={{
              opacity: 0,
              scale: reducedMotion ? 1 : 0.9,
              y: reducedMotion ? 0 : 6,
            }}
            initial={{
              opacity: 0,
              scale: reducedMotion ? 1 : 0.9,
              y: reducedMotion ? 0 : 6,
            }}
            key="scroll-to-bottom"
            onClick={() => onClick(reducedMotion)}
            title="Scroll to bottom"
            transition={
              reducedMotion
                ? { duration: 0.1 }
                : { duration: 0.18, ease: [0.22, 1, 0.36, 1] }
            }
            type="button"
          >
            <IconArrowDown aria-hidden className="size-4" stroke={2} />
          </motion.button>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
