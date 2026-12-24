import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  subscribeVisualViewport,
  syncVisualViewport,
  type VisualViewportEnv,
} from "@/lib/visual-viewport";

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
});
afterAll(() => {
  GlobalRegistrator.unregister();
});

function fakeViewport(height: number, offsetTop = 0) {
  const listeners = new Map<string, Set<() => void>>();
  return {
    height,
    offsetTop,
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
  innerHeight = 844,
): VisualViewportEnv & { scrolls: [number, number][] } {
  const root = document.createElement("html");
  const scrolls: [number, number][] = [];
  return {
    viewport: viewport as unknown as VisualViewportEnv["viewport"],
    root,
    innerHeight: () => innerHeight,
    scrollY: () => scrollY,
    scrollTo: (x, y) => scrolls.push([x, y]),
    scrolls,
  };
}

describe("syncVisualViewport", () => {
  it("leaves --app-vh and --app-vv-top unset while keyboard is closed so fixed inset-0 fills the screen", () => {
    const e = env(fakeViewport(844, 0));
    syncVisualViewport(e);
    expect(e.root.style.getPropertyValue("--app-vh")).toBe("");
    expect(e.root.style.getPropertyValue("--app-vv-top")).toBe("");
    expect(e.root.dataset.keyboardOpen).toBeUndefined();
  });

  it("ignores a small gap such as the URL bar settling or iOS PWA safe-area delta", () => {
    const e = env(fakeViewport(780));
    syncVisualViewport(e);
    expect(e.root.style.getPropertyValue("--app-vh")).toBe("");
    expect(e.root.dataset.keyboardOpen).toBeUndefined();
  });

  it("tracks visible height and offsetTop without fighting iOS mid-animation", () => {
    const e = env(fakeViewport(503.6, 42.4), 40);
    syncVisualViewport(e);
    expect(e.root.style.getPropertyValue("--app-vh")).toBe("504px");
    expect(e.root.style.getPropertyValue("--app-vv-top")).toBe("42px");
    expect(e.root.dataset.keyboardOpen).toBe("true");
    expect(e.scrolls).toEqual([]);
  });

  it("detects keyboard open via baselineHeight even when innerHeight shrinks with visualViewport", () => {
    const viewport = fakeViewport(844, 0);
    let inner = 844;
    const root = document.createElement("html");
    const stop = subscribeVisualViewport({
      viewport: viewport as unknown as VisualViewportEnv["viewport"],
      root,
      innerHeight: () => inner,
      scrollY: () => 0,
      scrollTo: () => {},
    });
    inner = 500;
    viewport.height = 500;
    viewport.fire("resize");
    expect(root.dataset.keyboardOpen).toBe("true");
    expect(root.style.getPropertyValue("--app-vh")).toBe("500px");
    stop();
  });

  it("clears --app-vh, --app-vv-top, keyboardOpen and resets leftover document scroll when the keyboard closes", () => {
    const viewport = fakeViewport(500, 32);
    const e = env(viewport, 32);
    syncVisualViewport(e, 844);
    viewport.height = 844;
    viewport.offsetTop = 0;
    syncVisualViewport(e, 844);
    expect(e.root.style.getPropertyValue("--app-vh")).toBe("");
    expect(e.root.style.getPropertyValue("--app-vv-top")).toBe("");
    expect(e.root.dataset.keyboardOpen).toBeUndefined();
    expect(e.scrolls).toEqual([[0, 0]]);
  });
});

describe("subscribeVisualViewport", () => {
  it("is a no-op without a visual viewport", () => {
    const e = env(fakeViewport(500));
    const stop = subscribeVisualViewport({ ...e, viewport: null });
    expect(e.root.dataset.keyboardOpen).toBeUndefined();
    stop();
  });

  it("follows resize/scroll events and cleans up on unsubscribe", () => {
    const viewport = fakeViewport(844, 0);
    const e = env(viewport);
    const stop = subscribeVisualViewport(e);
    expect(viewport.count("resize")).toBe(1);
    expect(viewport.count("scroll")).toBe(1);

    viewport.height = 480;
    viewport.offsetTop = 24;
    viewport.fire("resize");
    expect(e.root.dataset.keyboardOpen).toBe("true");
    expect(e.root.style.getPropertyValue("--app-vh")).toBe("480px");
    expect(e.root.style.getPropertyValue("--app-vv-top")).toBe("24px");

    stop();
    expect(viewport.count("resize")).toBe(0);
    expect(viewport.count("scroll")).toBe(0);
    expect(e.root.dataset.keyboardOpen).toBeUndefined();
    expect(e.root.style.getPropertyValue("--app-vh")).toBe("");
    expect(e.root.style.getPropertyValue("--app-vv-top")).toBe("");
  });
});
