import { useEffect } from "react";

/**
 * How much shorter than the layout viewport the visual one has to be before we call it a keyboard.
 * The URL bar collapsing or a find-in-page bar costs well under this; a phone keyboard is ~260px+.
 */
export const KEYBOARD_THRESHOLD_PX = 120;

type ViewportLike = Pick<VisualViewport, "height" | "offsetTop"> & {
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
 * Mirrors the visual viewport onto the root so the fixed mobile shell (`SidebarShell`) tracks
 * iOS's software keyboard smoothly without fighting iOS mid-animation:
 * - keyboard open → `--app-vh: <visible height>px`, `--app-vv-top: <offsetTop>px`, `data-keyboard-open="true"`;
 * - keyboard closed → all cleared and `window.scrollTo(0, 0)` called if iOS left the document
 *   shifted after dismiss, so closing the keyboard always returns cleanly to full `100dvh`.
 */
export function syncVisualViewport(env: VisualViewportEnv): void {
  const { viewport, root } = env;
  if (!viewport) return;
  const open = env.innerHeight() - viewport.height > KEYBOARD_THRESHOLD_PX;
  if (open) {
    root.style.setProperty("--app-vh", `${Math.round(viewport.height)}px`);
    root.style.setProperty(
      "--app-vv-top",
      `${Math.max(0, Math.round(viewport.offsetTop ?? 0))}px`,
    );
    root.dataset.keyboardOpen = "true";
  } else {
    root.style.removeProperty("--app-vh");
    root.style.removeProperty("--app-vv-top");
    delete root.dataset.keyboardOpen;
    if (env.scrollY() !== 0) env.scrollTo(0, 0);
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
    root.style.removeProperty("--app-vv-top");
    delete root.dataset.keyboardOpen;
  };
}

/** Keeps `--app-vh`, `--app-vv-top` and `html[data-keyboard-open]` in step with the keyboard. */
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
