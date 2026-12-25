import { useLocation } from "@tanstack/react-router";
import { motion, useReducedMotion } from "motion/react";
import { type CSSProperties, type ReactNode, useEffect, useRef } from "react";
import {
  classifyRouteTransition,
  hasRecentUAVisualTransition,
  installSwipeBackGuard,
  type RouteTransitionDirection,
  supportsViewTransitions,
} from "@/lib/route-transition";
import { cn } from "@/lib/utils";

const VIEWPORT_STYLE: CSSProperties = {
  viewTransitionName: "supabots-page",
};

const FALLBACK_EASE = [0.22, 1, 0.36, 1] as const;

function fallbackInitial(direction: RouteTransitionDirection): {
  opacity: number;
  x: number;
} {
  switch (direction) {
    case "tab-left":
    case "push":
      return { opacity: 0.01, x: 18 };
    case "tab-right":
    case "pop":
      return { opacity: 0.01, x: -18 };
    case "fade":
      return { opacity: 0.01, x: 0 };
  }
}

/**
 * Wraps a shell's `<Outlet />` so route changes animate smoothly:
 * - On browsers supporting the View Transitions API, sets
 *   `view-transition-name: supabots-page` and delegates to TanStack Router's
 *   `defaultViewTransition` without double-animating.
 * - On browsers without `document.startViewTransition`, runs a lightweight,
 *   interruptible GPU-only Motion enter transition keyed by pathname, while
 *   respecting `prefers-reduced-motion` and iOS Safari swipe-back gestures.
 */
export function RouteTransitionViewport({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  const pathname = useLocation({ select: (location) => location.pathname });
  const reduceMotion = useReducedMotion();
  const prevPathnameRef = useRef<string | undefined>(undefined);
  const directionRef = useRef<RouteTransitionDirection>("fade");
  const isFirstRenderRef = useRef(true);

  useEffect(() => {
    installSwipeBackGuard();
  }, []);

  if (prevPathnameRef.current !== pathname) {
    directionRef.current = classifyRouteTransition(
      prevPathnameRef.current,
      pathname,
    );
    prevPathnameRef.current = pathname;
  }

  const isFirstRender = isFirstRenderRef.current;
  useEffect(() => {
    isFirstRenderRef.current = false;
  }, []);

  const useNativeViewTransitions = supportsViewTransitions();
  const skipFallbackAnimation =
    useNativeViewTransitions ||
    Boolean(reduceMotion) ||
    isFirstRender ||
    hasRecentUAVisualTransition();

  const containerClass = cn(
    "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden",
    className,
  );

  if (skipFallbackAnimation) {
    return (
      <div
        className={containerClass}
        data-slot="route-transition-viewport"
        style={VIEWPORT_STYLE}
      >
        {children}
      </div>
    );
  }

  return (
    <motion.div
      animate={{ opacity: 1, x: 0 }}
      className={containerClass}
      data-slot="route-transition-viewport"
      data-transition-direction={directionRef.current}
      initial={fallbackInitial(directionRef.current)}
      key={pathname}
      style={VIEWPORT_STYLE}
      transition={{ duration: 0.2, ease: FALLBACK_EASE }}
    >
      {children}
    </motion.div>
  );
}
