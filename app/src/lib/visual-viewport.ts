import { useEffect } from "react";

/**
 * How much shorter than the layout viewport the visual one has to be before we call it a keyboard.
 * The URL bar collapsing or a find-in-page bar costs well under this; a phone keyboard is ~260px+.
 */
export const KEYBOARD_THRESHOLD_PX = 120;

type ViewportLike = Pick<VisualViewport, "height"> & {
  addEventListener: VisualViewport["addEventListener"];
  removeEventListener: VisualViewport["removeEventListener"];
};

export type VisualViewportEnv = {
  viewport: ViewportLike | null | undefined;
  root: HTMLElement;
  innerHeight: () => number;
  scrollY: () => number;
  scrollTo: (x: number, y: number) => void;
};

/**
 * Mirrors the visual viewport onto the root, once per change:
 * - keyboard open → `--app-vh: <visible height>px` and `data-keyboard-open="true"`;
 * - keyboard closed → both removed, so the shell falls back to `100dvh`.
 *
 * WHY. iOS Safari does not shrink `100dvh` (or the layout viewport) when its software keyboard
 * opens; only `visualViewport.height` shrinks. A shell sized to `100dvh` then runs under the
 * keyboard, and the composer at its foot is pushed out of view or left floating above a dead band.
 * Android Chrome resizes the layout viewport itself (`interactive-widget=resizes-content`), so there
 * the two heights agree and this stays a no-op.
 */
export function syncVisualViewport(env: VisualViewportEnv): void {
  const { viewport, root } = env;
  if (!viewport) return;
  const open = env.innerHeight() - viewport.height > KEYBOARD_THRESHOLD_PX;
  if (open) {
    root.style.setProperty("--app-vh", `${Math.round(viewport.height)}px`);
    root.dataset.keyboardOpen = "true";
    /*
     * The shell is `overflow-hidden` and exactly the visible height, so the document never needs to
     * scroll. iOS nudges the layout viewport up anyway to "reveal" the focused field; undo it, or the
     * top of the app slides under the status bar and the composer floats above a gap.
     */
    if (env.scrollY() !== 0) env.scrollTo(0, 0);
  } else {
    root.style.removeProperty("--app-vh");
    delete root.dataset.keyboardOpen;
  }
}

/** Subscribes {@link syncVisualViewport} to the visual viewport. Safe without one (SSR, old browsers). */
export function subscribeVisualViewport(env: VisualViewportEnv): () => void {
  const { viewport, root } = env;
  if (!viewport) return () => {};
  const sync = () => syncVisualViewport(env);
  viewport.addEventListener("resize", sync);
  viewport.addEventListener("scroll", sync);
  sync();
  return () => {
    viewport.removeEventListener("resize", sync);
    viewport.removeEventListener("scroll", sync);
    root.style.removeProperty("--app-vh");
    delete root.dataset.keyboardOpen;
  };
}

/** Keeps `--app-vh` and `html[data-keyboard-open]` in step with the on-screen keyboard. */
export function useVisualViewportSync(): void {
  useEffect(() => {
    if (typeof window === "undefined" || typeof document === "undefined") {
      return;
    }
    return subscribeVisualViewport({
      viewport: window.visualViewport,
      root: document.documentElement,
      innerHeight: () => window.innerHeight,
      scrollY: () => window.scrollY,
      scrollTo: (x, y) => window.scrollTo(x, y),
    });
  }, []);
}
