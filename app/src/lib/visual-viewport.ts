import { type RefObject, useEffect } from "react";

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
 * Mirrors the live `visualViewport.height` and `offsetTop` onto the root ONLY while the software
 * keyboard is open (`open === true`).
 *
 * When the keyboard is closed, `--app-vh` and `--app-vv-top` are removed so the mobile shell falls
 * back to pure CSS `fixed inset-0` — avoiding iOS standalone PWA WebKit bugs where `visualViewport.height`
 * reports short on cold start or after keyboard dismissal and leaves a gap above the curved bottom.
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

  if (open) {
    root.style.setProperty("--app-vh", `${height}px`);
    root.style.setProperty("--app-vv-top", `${offsetTop}px`);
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
  let baselineHeight = Math.max(env.innerHeight(), viewport.height);
  const sync = () => {
    const currentMax = Math.max(env.innerHeight(), viewport.height);
    if (currentMax > baselineHeight) baselineHeight = currentMax;
    syncVisualViewport(env, baselineHeight);
  };
  const onOrientationChange = () => {
    baselineHeight = 0;
    sync();
  };
  viewport.addEventListener("resize", sync);
  viewport.addEventListener("scroll", sync);
  if (typeof window !== "undefined") {
    window.addEventListener("orientationchange", onOrientationChange);
  }
  sync();
  return () => {
    viewport.removeEventListener("resize", sync);
    viewport.removeEventListener("scroll", sync);
    if (typeof window !== "undefined") {
      window.removeEventListener("orientationchange", onOrientationChange);
    }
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

/**
 * Pins a chat transcript scroller to the bottom whenever the software keyboard opens or resizes
 * the viewport, so the latest messages stay directly above the composer in lockstep.
 */
export function useScrollToBottomOnKeyboard(
  scrollerRef: RefObject<HTMLDivElement | null>,
  onPin?: () => void,
): void {
  useEffect(() => {
    if (typeof window === "undefined" || typeof document === "undefined") {
      return;
    }
    let raf = 0;
    const pin = () => {
      const el = scrollerRef.current;
      if (!el) return;
      el.scrollTop = el.scrollHeight;
      onPin?.();
      window.cancelAnimationFrame(raf);
      raf = window.requestAnimationFrame(() => {
        const next = scrollerRef.current;
        if (next) next.scrollTop = next.scrollHeight;
      });
    };

    const vv = window.visualViewport;
    const onViewportResize = () => {
      if (document.documentElement.dataset.keyboardOpen === "true") {
        pin();
      }
    };
    vv?.addEventListener("resize", onViewportResize);

    // Also catch the exact frame the scroller container itself shrinks as `--app-vh` updates.
    let observer: ResizeObserver | null = null;
    const el = scrollerRef.current;
    if (el && typeof ResizeObserver !== "undefined") {
      let lastHeight = el.clientHeight;
      observer = new ResizeObserver(() => {
        const nextHeight = el.clientHeight;
        if (
          nextHeight < lastHeight &&
          document.documentElement.dataset.keyboardOpen === "true"
        ) {
          pin();
        }
        lastHeight = nextHeight;
      });
      observer.observe(el);
    }

    return () => {
      window.cancelAnimationFrame(raf);
      vv?.removeEventListener("resize", onViewportResize);
      observer?.disconnect();
    };
  }, [scrollerRef, onPin]);
}
