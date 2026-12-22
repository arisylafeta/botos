import { useEffect } from "react";

/**
 * How much shorter than the baseline viewport the visual one has to be before we call it a keyboard.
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
 * Unconditionally mirrors the live `visualViewport.height` and `offsetTop` onto the root so the
 * fixed mobile shell (`SidebarShell`) ALWAYS fits the exact visible area above the iOS keyboard,
 * even on iOS PWA builds where `window.innerHeight` shrinks alongside `visualViewport.height`.
 */
export function syncVisualViewport(
  env: VisualViewportEnv,
  baselineHeight?: number,
): void {
  const { viewport, root } = env;
  if (!viewport) return;

  const height = Math.round(viewport.height);
  const offsetTop = Math.max(0, Math.round(viewport.offsetTop ?? 0));
  const reference = Math.max(env.innerHeight(), baselineHeight ?? 0);
  const open = reference - viewport.height > KEYBOARD_THRESHOLD_PX;

  root.style.setProperty("--app-vh", `${height}px`);
  root.style.setProperty("--app-vv-top", `${offsetTop}px`);

  if (open) {
    root.dataset.keyboardOpen = "true";
  } else {
    delete root.dataset.keyboardOpen;
    if (env.scrollY() !== 0) env.scrollTo(0, 0);
  }
}

/** Subscribes {@link syncVisualViewport} to the visual viewport. Safe without one (SSR, old browsers). */
export function subscribeVisualViewport(env: VisualViewportEnv): () => void {
  const { viewport, root } = env;
  if (!viewport) return () => {};
  let baselineHeight = Math.max(env.innerHeight(), viewport.height);
  const sync = () => {
    const currentMax = Math.max(env.innerHeight(), viewport.height);
    if (currentMax > baselineHeight) baselineHeight = currentMax;
    syncVisualViewport(env, baselineHeight);
  };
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
