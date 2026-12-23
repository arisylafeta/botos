import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  mock,
  test,
} from "bun:test";
import { readFileSync } from "node:fs";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import type { BotChatMessage } from "@/lib/chat/types";
import { MessageList } from "./message-list";
import {
  isScrolledAwayFromBottom,
  SCROLL_TO_BOTTOM_THRESHOLD_PX,
  ScrollToBottomButton,
  scrollElementToBottom,
  useChatAutoScroll,
} from "./scroll-to-bottom-button";

type ResizeCallback = ResizeObserverCallback;

class MockResizeObserver implements ResizeObserver {
  static instances: MockResizeObserver[] = [];
  readonly observed = new Set<Element>();
  private readonly callback: ResizeCallback;

  constructor(callback: ResizeCallback) {
    this.callback = callback;
    MockResizeObserver.instances.push(this);
  }

  observe(target: Element) {
    this.observed.add(target);
  }

  unobserve(target: Element) {
    this.observed.delete(target);
  }

  disconnect() {
    this.observed.clear();
  }

  trigger() {
    this.callback([], this);
  }
}

let originalResizeObserver: typeof ResizeObserver | undefined;
let originalMatchMedia: typeof window.matchMedia | undefined;
let prefersReducedMotion = false;
const reducedMotionListeners = new Set<() => void>();

function setPrefersReducedMotion(next: boolean) {
  prefersReducedMotion = next;
  for (const listener of reducedMotionListeners) {
    listener();
  }
}

beforeAll(() => {
  GlobalRegistrator.register();
  originalResizeObserver = globalThis.ResizeObserver;
  originalMatchMedia = window.matchMedia;
  globalThis.ResizeObserver =
    MockResizeObserver as unknown as typeof ResizeObserver;
  window.matchMedia = ((query: string) => ({
    get matches() {
      return query === "(prefers-reduced-motion: reduce)"
        ? prefersReducedMotion
        : false;
    },
    media: query,
    onchange: null,
    addListener: (fn: () => void) => reducedMotionListeners.add(fn),
    removeListener: (fn: () => void) => reducedMotionListeners.delete(fn),
    addEventListener: (_event: string, fn: () => void) =>
      reducedMotionListeners.add(fn),
    removeEventListener: (_event: string, fn: () => void) =>
      reducedMotionListeners.delete(fn),
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});

afterAll(() => {
  if (originalResizeObserver !== undefined) {
    globalThis.ResizeObserver = originalResizeObserver;
  }
  if (originalMatchMedia !== undefined) {
    window.matchMedia = originalMatchMedia;
  }
  GlobalRegistrator.unregister();
});

afterEach(() => {
  cleanup();
  MockResizeObserver.instances = [];
  act(() => {
    setPrefersReducedMotion(false);
  });
});

function setScrollMetrics(
  el: HTMLElement,
  {
    scrollTop,
    scrollHeight,
    clientHeight,
  }: { scrollTop: number; scrollHeight: number; clientHeight: number },
) {
  Object.defineProperty(el, "scrollHeight", {
    configurable: true,
    value: scrollHeight,
  });
  Object.defineProperty(el, "clientHeight", {
    configurable: true,
    value: clientHeight,
  });
  el.scrollTop = scrollTop;
}

function triggerAllResizeObservers() {
  for (const instance of MockResizeObserver.instances) {
    instance.trigger();
  }
}

function makeMessage(
  id: string,
  role: "user" | "assistant",
  text: string,
): BotChatMessage {
  return {
    id,
    role,
    parts: [{ type: "text", text }],
  };
}

describe("scroll-to-bottom helpers", () => {
  test("isScrolledAwayFromBottom checks strictly > 120px by default", () => {
    expect(SCROLL_TO_BOTTOM_THRESHOLD_PX).toBe(120);
    expect(
      isScrolledAwayFromBottom({
        scrollTop: 500,
        scrollHeight: 1000,
        clientHeight: 500,
      }),
    ).toBe(false);
    expect(
      isScrolledAwayFromBottom({
        scrollTop: 380,
        scrollHeight: 1000,
        clientHeight: 500,
      }),
    ).toBe(false);
    expect(
      isScrolledAwayFromBottom({
        scrollTop: 379,
        scrollHeight: 1000,
        clientHeight: 500,
      }),
    ).toBe(true);
    expect(
      isScrolledAwayFromBottom(
        { scrollTop: 300, scrollHeight: 1000, clientHeight: 500 },
        250,
      ),
    ).toBe(false);
  });

  test("scrollElementToBottom uses smooth by default, auto for reduced motion, and falls back to scrollTop", () => {
    const smoothCalls: ScrollToOptions[] = [];
    scrollElementToBottom(
      {
        scrollHeight: 1400,
        scrollTop: 100,
        scrollTo: ((options: ScrollToOptions) => {
          smoothCalls.push(options);
        }) as HTMLElement["scrollTo"],
      },
      false,
    );
    expect(smoothCalls).toEqual([{ top: 1400, behavior: "smooth" }]);

    const autoCalls: ScrollToOptions[] = [];
    scrollElementToBottom(
      {
        scrollHeight: 1400,
        scrollTop: 100,
        scrollTo: ((options: ScrollToOptions) => {
          autoCalls.push(options);
        }) as HTMLElement["scrollTo"],
      },
      true,
    );
    expect(autoCalls).toEqual([{ top: 1400, behavior: "auto" }]);

    const fallback = { scrollHeight: 920, scrollTop: 40 };
    scrollElementToBottom(fallback, false);
    expect(fallback.scrollTop).toBe(920);
  });
});

describe("ScrollToBottomButton", () => {
  test("renders only when visible and fires onClick with reducedMotion preference", () => {
    const clicks: boolean[] = [];
    const view = render(
      <ScrollToBottomButton
        onClick={(reduced) => clicks.push(reduced)}
        visible={false}
      />,
    );

    expect(view.queryByRole("button", { name: "Scroll to bottom" })).toBeNull();

    view.rerender(
      <ScrollToBottomButton
        onClick={(reduced) => clicks.push(reduced)}
        visible
      />,
    );

    const button = view.getByRole("button", { name: "Scroll to bottom" });
    expect(button.getAttribute("type")).toBe("button");
    expect(button.getAttribute("data-slot")).toBe("scroll-to-bottom-button");
    fireEvent.click(button);
    expect(clicks).toEqual([false]);
  });

  test("reports reducedMotion=true when prefers-reduced-motion matches", () => {
    act(() => {
      setPrefersReducedMotion(true);
    });

    const clicks: boolean[] = [];
    const view = render(
      <ScrollToBottomButton
        onClick={(reduced) => clicks.push(reduced)}
        visible
      />,
    );

    fireEvent.click(view.getByRole("button", { name: "Scroll to bottom" }));
    expect(clicks).toEqual([true]);
  });
});

describe("useChatAutoScroll + MessageList integration", () => {
  test("does not re-render on scroll events that stay on the same side of the 120px threshold", () => {
    let renderCount = 0;

    function Harness() {
      renderCount += 1;
      const {
        setScrollerNode,
        setContentNode,
        showScrollButton,
        scrollerProps,
      } = useChatAutoScroll();
      return (
        <div data-testid="scroller" {...scrollerProps} ref={setScrollerNode}>
          <div data-testid="content" ref={setContentNode}>
            {showScrollButton ? "shown" : "hidden"}
          </div>
        </div>
      );
    }

    const view = render(<Harness />);
    const scroller = view.getByTestId("scroller");
    expect(renderCount).toBe(1);

    // Stay within <= 120px of bottom: zero re-renders.
    setScrollMetrics(scroller, {
      scrollTop: 500,
      scrollHeight: 1000,
      clientHeight: 500,
    });
    fireEvent.scroll(scroller);
    setScrollMetrics(scroller, {
      scrollTop: 420,
      scrollHeight: 1000,
      clientHeight: 500,
    });
    fireEvent.scroll(scroller);
    expect(renderCount).toBe(1);

    // Cross > 120px: renders once to show button.
    setScrollMetrics(scroller, {
      scrollTop: 300,
      scrollHeight: 1000,
      clientHeight: 500,
    });
    fireEvent.scroll(scroller);
    expect(renderCount).toBe(2);
    expect(scroller.textContent).toBe("shown");

    // Continue scrolling further up while still > 120px: zero additional re-renders.
    setScrollMetrics(scroller, {
      scrollTop: 200,
      scrollHeight: 1000,
      clientHeight: 500,
    });
    fireEvent.scroll(scroller);
    setScrollMetrics(scroller, {
      scrollTop: 50,
      scrollHeight: 1000,
      clientHeight: 500,
    });
    fireEvent.scroll(scroller);
    expect(renderCount).toBe(2);

    // Scroll back within <= 120px: renders once to hide button.
    setScrollMetrics(scroller, {
      scrollTop: 420,
      scrollHeight: 1000,
      clientHeight: 500,
    });
    fireEvent.scroll(scroller);
    expect(renderCount).toBe(3);
    expect(scroller.textContent).toBe("hidden");
  });

  test("keeps scrolling to bottom on ResizeObserver growth while pinned, pauses on scroll up + reveals button, and resumes on click", () => {
    const messages: BotChatMessage[] = [
      makeMessage("u1", "user", "Explain quantum tunneling"),
      makeMessage("a1", "assistant", "Quantum tunneling is..."),
    ];

    const view = render(
      <MessageList
        botName="Stoki"
        botSeed="stoki"
        isStreaming
        messages={messages}
      />,
    );

    const scroller = view.container.querySelector(
      '[data-slot="message-list-scroller"]',
    ) as HTMLDivElement;
    expect(scroller).not.toBeNull();

    // Initially pinned at bottom; no scroll button.
    setScrollMetrics(scroller, {
      scrollTop: 500,
      scrollHeight: 1000,
      clientHeight: 500,
    });
    expect(view.queryByRole("button", { name: "Scroll to bottom" })).toBeNull();

    // Streaming tokens grow content height: ResizeObserver pins scroller to new bottom.
    setScrollMetrics(scroller, {
      scrollTop: 500,
      scrollHeight: 1350,
      clientHeight: 500,
    });
    act(() => {
      triggerAllResizeObservers();
    });
    expect(scroller.scrollTop).toBe(1350);
    expect(view.queryByRole("button", { name: "Scroll to bottom" })).toBeNull();

    // User wheels up slightly -> immediately pauses auto-scroll even before > 120px.
    setScrollMetrics(scroller, {
      scrollTop: 810,
      scrollHeight: 1350,
      clientHeight: 500,
    });
    fireEvent.wheel(scroller, { deltaY: -40 });
    fireEvent.scroll(scroller);
    expect(view.queryByRole("button", { name: "Scroll to bottom" })).toBeNull();

    // Bot streams more tokens while user is reading above: auto-scroll stays paused and
    // reveals the scroll-to-bottom button once distance exceeds 120px.
    setScrollMetrics(scroller, {
      scrollTop: 810,
      scrollHeight: 1600,
      clientHeight: 500,
    });
    act(() => {
      triggerAllResizeObservers();
    });
    expect(scroller.scrollTop).toBe(810);

    const button = view.getByRole("button", { name: "Scroll to bottom" });
    expect(button).not.toBeNull();
    // While streaming, the button lifts above BotWorkingStrip (bottom-11).
    expect(button.parentElement?.className).toContain("bottom-11");

    // Clicking the button smoothly scrolls to bottom and re-enables auto-follow.
    const scrollToSpy = mock((opts: ScrollToOptions) => {
      if (typeof opts.top === "number") {
        scroller.scrollTop = opts.top;
      }
    });
    scroller.scrollTo = scrollToSpy as unknown as HTMLElement["scrollTo"];

    fireEvent.click(button);
    expect(scrollToSpy).toHaveBeenCalledWith({
      top: 1600,
      behavior: "smooth",
    });

    // Simulate reaching the bottom so smooth-scroll settles.
    fireEvent.scroll(scroller);

    // Subsequent streaming growth keeps following the bottom again!
    setScrollMetrics(scroller, {
      scrollTop: 1100,
      scrollHeight: 1900,
      clientHeight: 500,
    });
    act(() => {
      triggerAllResizeObservers();
    });
    expect(scroller.scrollTop).toBe(1900);
  });

  test("sending a new user message while scrolled up re-pins to bottom and hides the button", () => {
    const initialMessages: BotChatMessage[] = [
      makeMessage("u1", "user", "First question"),
      makeMessage("a1", "assistant", "Long answer"),
    ];

    const view = render(
      <MessageList
        botName="Stoki"
        botSeed="stoki"
        isStreaming={false}
        messages={initialMessages}
      />,
    );

    const scroller = view.container.querySelector(
      '[data-slot="message-list-scroller"]',
    ) as HTMLDivElement;

    // Scroll far up (> 120px): button appears at default bottom-3 (not streaming).
    setScrollMetrics(scroller, {
      scrollTop: 100,
      scrollHeight: 1200,
      clientHeight: 500,
    });
    fireEvent.scroll(scroller);
    const button = view.getByRole("button", { name: "Scroll to bottom" });
    expect(button.parentElement?.className).toContain("bottom-3");
    expect(button.parentElement?.className).not.toContain("bottom-11");

    // User sends a new message -> jumps back to bottom and re-engages auto-follow.
    setScrollMetrics(scroller, {
      scrollTop: 100,
      scrollHeight: 1400,
      clientHeight: 500,
    });
    view.rerender(
      <MessageList
        botName="Stoki"
        botSeed="stoki"
        isStreaming
        messages={[
          ...initialMessages,
          makeMessage("u2", "user", "Follow-up question"),
        ]}
      />,
    );

    expect(scroller.scrollTop).toBe(1400);

    // Subsequent ResizeObserver growth while Bot streams continues following the bottom.
    setScrollMetrics(scroller, {
      scrollTop: 900,
      scrollHeight: 1750,
      clientHeight: 500,
    });
    act(() => {
      triggerAllResizeObservers();
    });
    expect(scroller.scrollTop).toBe(1750);
  });

  test("transcript scrollers in MessageList and GroupChat hide the vertical scrollbar cross-browser", () => {
    const view = render(
      <MessageList
        botName="Stoki"
        botSeed="stoki"
        isStreaming={false}
        messages={[makeMessage("u1", "user", "Hello")]}
      />,
    );
    const scroller = view.container.querySelector(
      '[data-slot="message-list-scroller"]',
    );
    expect(scroller).not.toBeNull();
    expect(scroller?.className).toContain("no-scrollbar");
    expect(scroller?.className).toContain("overflow-y-auto");

    const groupChatSource = readFileSync(
      new URL("../channels/group-chat.tsx", import.meta.url),
      "utf8",
    );
    expect(groupChatSource).toContain("no-scrollbar");
    expect(groupChatSource).toContain('data-slot="group-chat-scroller"');

    const css = readFileSync(
      new URL("../../styles.css", import.meta.url),
      "utf8",
    );
    expect(css).toContain(".no-scrollbar");
    expect(css).toContain("scrollbar-width: none");
    expect(css).toContain("-ms-overflow-style: none");
    expect(css).toContain(".no-scrollbar::-webkit-scrollbar");
  });
});
