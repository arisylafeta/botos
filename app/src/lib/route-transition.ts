/**
 * Route transition direction classifier and iOS Safari swipe-back guard.
 *
 * Classifies navigations into semantic transition types (`tab-left`, `tab-right`,
 * `push`, `pop`, `fade`) for both TanStack Router's `defaultViewTransition` API
 * and the Motion fallback in `RouteTransitionViewport`.
 */

export type RouteTransitionDirection =
  | "tab-left"
  | "tab-right"
  | "push"
  | "pop"
  | "fade";

type PopStateEventWithTransition = PopStateEvent & {
  hasUAVisualTransition?: boolean;
};

const CHAT_ROUTE_RE = /^\/(channel|group|start|s|bot)(\/|$)/;
const PRIMARY_SURFACE_RE = /^\/(board|channel|group|start|s|bot)(\/|$)/;

/** Window after a UA-driven swipe-back popstate during which app transitions stand down. */
const UA_VISUAL_TRANSITION_WINDOW_MS = 450;

let swipeBackGuardInstalled = false;
let lastUAVisualTransitionAt = 0;

/**
 * Installs a single passive `popstate` listener that records when the browser
 * (notably iOS Safari edge-swipe back/forward) already performed a native
 * visual transition (`event.hasUAVisualTransition`).
 */
export function installSwipeBackGuard(): void {
  if (swipeBackGuardInstalled || typeof window === "undefined") return;
  swipeBackGuardInstalled = true;
  window.addEventListener(
    "popstate",
    (event: PopStateEvent) => {
      if ((event as PopStateEventWithTransition).hasUAVisualTransition) {
        lastUAVisualTransitionAt = performance.now();
      }
    },
    { passive: true },
  );
}

/**
 * Returns true if the browser just performed its own swipe-back visual
 * transition so we should skip programmatic route animations.
 */
export function hasRecentUAVisualTransition(): boolean {
  if (lastUAVisualTransitionAt === 0 || typeof performance === "undefined") {
    return false;
  }
  return (
    performance.now() - lastUAVisualTransitionAt <
    UA_VISUAL_TRANSITION_WINDOW_MS
  );
}

/** Whether the current environment supports the View Transitions API. */
export function supportsViewTransitions(): boolean {
  return (
    typeof document !== "undefined" &&
    typeof document.startViewTransition === "function"
  );
}

/** Whether the user prefers reduced motion. */
export function prefersReducedMotion(): boolean {
  if (
    typeof window === "undefined" ||
    typeof window.matchMedia !== "function"
  ) {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function normalizePathname(pathname: string): string {
  if (!pathname || pathname === "/") return "/";
  return pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
}

function primaryTabIndex(pathname: string): number | null {
  const normalized = normalizePathname(pathname);
  if (normalized === "/" || CHAT_ROUTE_RE.test(normalized)) return 0;
  if (normalized === "/board" || normalized.startsWith("/board/")) return 1;
  return null;
}

function isPrimarySurface(pathname: string): boolean {
  const normalized = normalizePathname(pathname);
  return normalized === "/" || PRIMARY_SURFACE_RE.test(normalized);
}

function pathSegments(pathname: string): string[] {
  const normalized = normalizePathname(pathname);
  if (normalized === "/") return [];
  return normalized.slice(1).split("/").filter(Boolean);
}

/**
 * Classifies a route change between `fromPathname` and `toPathname` into a
 * spatial transition direction.
 */
export function classifyRouteTransition(
  fromPathname: string | undefined,
  toPathname: string,
): RouteTransitionDirection {
  if (!fromPathname) return "fade";
  const from = normalizePathname(fromPathname);
  const to = normalizePathname(toPathname);
  if (from === to) return "fade";

  // Switching between primary mobile surfaces (Chat <-> Home)
  const fromTab = primaryTabIndex(from);
  const toTab = primaryTabIndex(to);
  if (fromTab !== null && toTab !== null && fromTab !== toTab) {
    return toTab > fromTab ? "tab-left" : "tab-right";
  }

  // Navigating into or out of secondary pages (Settings, Capabilities, etc.)
  const fromPrimary = isPrimarySurface(from);
  const toPrimary = isPrimarySurface(to);
  if (fromPrimary && !toPrimary) return "push";
  if (!fromPrimary && toPrimary) return "pop";

  // Direct parent/child or same-section depth transitions
  if (to.startsWith(`${from}/`)) return "push";
  if (from.startsWith(`${to}/`)) return "pop";

  const fromSegments = pathSegments(from);
  const toSegments = pathSegments(to);
  if (fromSegments[0] && fromSegments[0] === toSegments[0]) {
    if (toSegments.length > fromSegments.length) return "push";
    if (toSegments.length < fromSegments.length) return "pop";
  }

  return "fade";
}

/**
 * Computes View Transition types for TanStack Router's `defaultViewTransition`.
 * Returns `false` to skip the transition when the path didn't change, reduced
 * motion is enabled, or iOS Safari already ran a native swipe-back transition.
 */
export function resolveViewTransitionTypes({
  fromLocation,
  toLocation,
  pathChanged,
}: {
  fromLocation?: { pathname: string };
  toLocation: { pathname: string };
  pathChanged: boolean;
}): Array<RouteTransitionDirection> | false {
  if (!pathChanged) return false;
  if (prefersReducedMotion()) return false;
  if (hasRecentUAVisualTransition()) return false;

  const direction = classifyRouteTransition(
    fromLocation?.pathname,
    toLocation.pathname,
  );
  return [direction];
}
