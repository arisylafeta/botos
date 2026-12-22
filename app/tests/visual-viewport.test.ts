import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  subscribeVisualViewport,
  syncVisualViewport,
  type VisualViewportEnv,
} from "@/lib/visual-viewport";

/*
 * iOS shrinks only the visual viewport when its keyboard opens; `100dvh` stays full height. The sync
 * mirrors the visible height to `--app-vh` and flags `html[data-keyboard-open]` only while a
 * keyboard-sized gap exists, and clears both when it closes.
 */

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
});
afterAll(() => {
  GlobalRegistrator.unregister();
});

function fakeViewport(height: number) {
  const listeners = new Map<string, Set<() => void>>();
  return {
    height,
    addEventListener(type: string, listener: () => void) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)?.add(listener);
    },
    removeEventListener(type: string, listener: () => void) {
      listeners.get(type)?.delete(listener);
    },
    fire(type: string) {
      for (const listener of listeners.get(type) ?? []) listener();
    },
    count(type: string) {
      return listeners.get(type)?.size ?? 0;
    },
  };
}

function env(
  viewport: ReturnType<typeof fakeViewport>,
  scrollY = 0,
): VisualViewportEnv & { scrolls: [number, number][] } {
  const root = document.createElement("html");
  const scrolls: [number, number][] = [];
  return {
    viewport: viewport as unknown as VisualViewportEnv["viewport"],
    root,
    innerHeight: () => 844,
    scrollY: () => scrollY,
    scrollTo: (x, y) => scrolls.push([x, y]),
    scrolls,
  };
}

describe("syncVisualViewport", () => {
  it("does nothing while the visible height matches the layout viewport", () => {
    const e = env(fakeViewport(844));
    syncVisualViewport(e);
    expect(e.root.style.getPropertyValue("--app-vh")).toBe("");
    expect(e.root.dataset.keyboardOpen).toBeUndefined();
  });

  it("ignores a small gap such as the URL bar settling", () => {
    const e = env(fakeViewport(780));
    syncVisualViewport(e);
    expect(e.root.dataset.keyboardOpen).toBeUndefined();
  });

  it("tracks the visible height and flags the keyboard when it opens", () => {
    const e = env(fakeViewport(503.6), 40);
    syncVisualViewport(e);
    expect(e.root.style.getPropertyValue("--app-vh")).toBe("504px");
    expect(e.root.dataset.keyboardOpen).toBe("true");
    // iOS nudged the locked shell up to reveal the field; it is put back.
    expect(e.scrolls).toEqual([[0, 0]]);
  });

  it("clears both when the keyboard closes", () => {
    const viewport = fakeViewport(500);
    const e = env(viewport);
    syncVisualViewport(e);
    viewport.height = 844;
    syncVisualViewport(e);
    expect(e.root.style.getPropertyValue("--app-vh")).toBe("");
    expect(e.root.dataset.keyboardOpen).toBeUndefined();
    expect(e.scrolls).toEqual([]);
  });
});

describe("subscribeVisualViewport", () => {
  it("is a no-op without a visual viewport", () => {
    const e = env(fakeViewport(500));
    const stop = subscribeVisualViewport({ ...e, viewport: null });
    expect(e.root.dataset.keyboardOpen).toBeUndefined();
    stop();
  });

  it("follows resize events and cleans up on unsubscribe", () => {
    const viewport = fakeViewport(844);
    const e = env(viewport);
    const stop = subscribeVisualViewport(e);
    expect(viewport.count("resize")).toBe(1);
    expect(viewport.count("scroll")).toBe(1);

    viewport.height = 480;
    viewport.fire("resize");
    expect(e.root.dataset.keyboardOpen).toBe("true");
    expect(e.root.style.getPropertyValue("--app-vh")).toBe("480px");

    stop();
    expect(viewport.count("resize")).toBe(0);
    expect(viewport.count("scroll")).toBe(0);
    expect(e.root.dataset.keyboardOpen).toBeUndefined();
    expect(e.root.style.getPropertyValue("--app-vh")).toBe("");
  });
});
