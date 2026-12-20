/**
 * The app's motion vocabulary, in one place.
 *
 * These values were written out by hand in `detail-panel.tsx` and again in `app-sidebar.tsx`, and
 * the transcript would have been a third copy. Motion that is meant to read as one hand cannot be
 * three sets of magic numbers that happen to agree today.
 */

/** Strong ease-out. The browser's built-in curve is too weak to read as deliberate. */
export const EASE_OUT = [0.23, 1, 0.32, 1] as const;

/**
 * How long something takes to arrive.
 *
 * Entrances are the one place a curve is watched closely, and anything past ~250ms starts reading
 * as the interface thinking rather than responding.
 */
export const ENTRANCE_SECONDS = 0.2;

/**
 * The liquid motion tokens for `motion/react`, matching the CSS ones in `liquid.css`
 * (`--dur-*`, `--ease-*`). See docs/liquid-ui/PLAN.md §1.7.
 */
export const EASE_IN_OUT = [0.65, 0, 0.35, 1] as const;
export const EASE_IN = [0.4, 0, 1, 1] as const;

/** Seconds, for `transition.duration`. */
export const DURATION = {
  instant: 0.09,
  fast: 0.14,
  base: 0.22,
  slow: 0.32,
  exit: 0.16,
} as const;

/** Presses, toggles, small layout changes. */
export const snappy = {
  type: "spring",
  stiffness: 520,
  damping: 38,
  mass: 0.8,
} as const;

/** Panels, sheets, list reorders. */
export const smooth = {
  type: "spring",
  stiffness: 300,
  damping: 34,
  mass: 1,
} as const;

/** Hero and empty-state entrances only. */
export const gentle = {
  type: "spring",
  stiffness: 180,
  damping: 26,
} as const;

export const spring = { snappy, smooth, gentle } as const;

/** The CSS `--ease-out` curve (`liquid.css`), for motion that must match a CSS transition beside it. */
export const EASE_OUT_CSS = [0.22, 1, 0.36, 1] as const;

/**
 * A side panel arriving: the split track and the pane inside it. Damping ratio ≈ 0.98, so it settles
 * without overshoot, and a spring retargets from the live value and velocity when interrupted.
 */
export const panelOpen = {
  type: "spring",
  stiffness: 420,
  damping: 38,
  mass: 0.9,
} as const;

/** A side panel leaving: crisper than its arrival, so the room goes back to the main pane quickly. */
export const panelClose = { duration: 0.18, ease: EASE_OUT_CSS } as const;
