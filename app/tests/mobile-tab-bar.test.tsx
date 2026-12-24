import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { MotionGlobalConfig } from "motion/react";
import {
  MobileTabBar,
  MobileTabBarShell,
  useMobileChatDock,
  useMobileTabBarVisible,
} from "@/components/navigation/mobile-tab-bar";
import { SidebarProvider } from "@/components/ui/sidebar";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { settleReactWork } from "./settle-react-work";

/*
 * The phone's tab bar: the menu leads on the left, where its sheet slides in from, then a hairline,
 * then the four places. A page behind the menu lights the menu up with a word that says where you
 * are ("Settings", "Admin", "Menu"), never a vague "More".
 */

const clients: QueryClient[] = [];

beforeAll(() => {
  MotionGlobalConfig.skipAnimations = true;
  GlobalRegistrator.register({
    url: "http://localhost/",
    width: 390,
    height: 844,
  });
});
afterEach(() => {
  cleanup();
  for (const client of clients) client.clear();
  clients.length = 0;
});
afterAll(async () => {
  await settleReactWork();
  MotionGlobalConfig.skipAnimations = false;
  GlobalRegistrator.unregister();
});

function DockProbe() {
  const dock = useMobileChatDock();
  const visible = useMobileTabBarVisible();
  return (
    <div
      data-composer-route={String(dock?.isComposerRoute ?? false)}
      data-nav-expanded={String(dock?.navExpanded ?? false)}
      data-tab-bar-visible={String(visible)}
      data-testid="dock-probe"
    >
      <button onClick={() => dock?.setNavExpanded(true)} type="button">
        Open dock nav
      </button>
    </div>
  );
}

function renderBar(start: string, { withProbe = false } = {}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  clients.push(queryClient);
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: true,
    edition: "personal",
  });
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "dana",
    name: "Dana Fresh",
    email: "dana@example.com",
    role: "admin",
    onboarding: null,
  });
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <SidebarProvider>
          <MobileTabBarShell>
            {withProbe ? <DockProbe /> : null}
            <div data-testid="scroller" />
            <MobileTabBar />
          </MobileTabBarShell>
        </SidebarProvider>
      ),
    }),
    history: createMemoryHistory({ initialEntries: [start] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return Object.assign(view, { router });
}

async function bar(view: ReturnType<typeof renderBar>) {
  return waitFor(() => {
    const nav = view.container.querySelector('[data-slot="mobile-tab-bar"]');
    if (!nav) throw new Error("tab bar not drawn yet");
    return nav as HTMLElement;
  });
}

function setScrollMetrics(
  el: HTMLElement,
  {
    clientHeight,
    scrollHeight,
  }: { clientHeight: number; scrollHeight: number },
) {
  Object.defineProperty(el, "clientHeight", {
    configurable: true,
    value: clientHeight,
  });
  Object.defineProperty(el, "scrollHeight", {
    configurable: true,
    value: scrollHeight,
  });
}

describe("MobileTabBar", () => {
  it("puts the menu first, then a hairline, then Chat, Routines, Board, Connections and Skills", async () => {
    const view = renderBar("/routines");
    const nav = await bar(view);
    const capsule = nav.firstElementChild as HTMLElement;
    const children = Array.from(capsule.children);

    expect(children[0]?.getAttribute("data-slot")).toBe("mobile-tab-bar-menu");
    expect(children[1]?.getAttribute("aria-hidden")).toBe("true");
    expect(
      children.slice(2).map((child) => child.getAttribute("aria-label")),
    ).toEqual(["Chat", "Routines", "Board", "Connections", "Skills"]);

    // The current place carries the capsule and its name; the menu stays an icon.
    const routines = view.getByRole("link", { name: "Routines" });
    expect(routines.getAttribute("aria-current")).toBe("page");
    expect(routines.textContent).toContain("Routines");
    const menu = children[0] as HTMLElement;
    expect(menu.getAttribute("aria-current")).toBeNull();
    expect(menu.getAttribute("aria-label")).toBe("Conversations and menu");
    expect(menu.textContent).toBe("");
  });

  it("lights the menu with the section's own name on a page behind it", async () => {
    const settings = renderBar("/settings/general");
    const menu = await waitFor(() =>
      settings.getByRole("button", { name: "Settings: Settings sections" }),
    );
    expect(menu.getAttribute("aria-current")).toBe("page");
    expect(menu.textContent).toContain("Settings");
    expect(menu.textContent).not.toContain("More");
    cleanup();

    const memory = renderBar("/memory");
    const memoryMenu = await waitFor(() =>
      memory.getByRole("button", { name: "Menu: Conversations and menu" }),
    );
    expect(memoryMenu.textContent).toContain("Menu");
  });

  it("stands down where a composer owns the foot of the screen", async () => {
    const view = renderBar("/channel/models");
    await settleReactWork();
    expect(
      view.container.querySelector('[data-slot="mobile-tab-bar"]'),
    ).toBeNull();
  });

  it("morphs the centered nav pill in place on composer routes and closes on Chat, backdrop, or keyboard open", async () => {
    const view = renderBar("/channel/models", { withProbe: true });
    const probe = await waitFor(() => view.getByTestId("dock-probe"));
    expect(probe.getAttribute("data-composer-route")).toBe("true");
    expect(probe.getAttribute("data-tab-bar-visible")).toBe("false");
    expect(probe.getAttribute("data-nav-expanded")).toBe("false");

    // Expand nav pill in place
    fireEvent.click(view.getByRole("button", { name: "Open dock nav" }));
    await bar(view);
    const backdropEl = view.container.querySelector(
      '[data-slot="mobile-tab-bar-backdrop"]',
    );
    expect(backdropEl).toBeTruthy();
    expect(backdropEl?.getAttribute("tabindex")).toBe("-1");

    // Chat tab is highlighted as active, receives focus, and closes without navigating away
    const chatLink = view.getByRole("link", { name: "Chat" });
    expect(chatLink.getAttribute("aria-current")).toBe("page");
    expect(chatLink.textContent).toContain("Chat");
    expect(document.activeElement).toBe(chatLink);
    fireEvent.click(chatLink);
    await waitFor(() => {
      expect(probe.getAttribute("data-nav-expanded")).toBe("false");
      expect(
        view.container.querySelector('[data-slot="mobile-tab-bar"]'),
      ).toBeNull();
    });
    expect(view.router.state.location.pathname).toBe("/channel/models");

    // Backdrop click closes navExpanded
    fireEvent.click(view.getByRole("button", { name: "Open dock nav" }));
    const backdrop = await waitFor(() => {
      const el = view.container.querySelector(
        '[data-slot="mobile-tab-bar-backdrop"]',
      );
      if (!el) throw new Error("backdrop not drawn");
      return el;
    });
    fireEvent.click(backdrop);
    await waitFor(() => {
      expect(probe.getAttribute("data-nav-expanded")).toBe("false");
      expect(
        view.container.querySelector('[data-slot="mobile-tab-bar"]'),
      ).toBeNull();
    });

    // Escape keydown closes navExpanded
    fireEvent.click(view.getByRole("button", { name: "Open dock nav" }));
    await waitFor(() =>
      expect(probe.getAttribute("data-nav-expanded")).toBe("true"),
    );
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => {
      expect(probe.getAttribute("data-nav-expanded")).toBe("false");
      expect(
        view.container.querySelector('[data-slot="mobile-tab-bar"]'),
      ).toBeNull();
    });

    // Keyboard open attribute auto-closes navExpanded
    fireEvent.click(view.getByRole("button", { name: "Open dock nav" }));
    await waitFor(() =>
      expect(probe.getAttribute("data-nav-expanded")).toBe("true"),
    );
    document.documentElement.setAttribute("data-keyboard-open", "");
    await waitFor(() =>
      expect(probe.getAttribute("data-nav-expanded")).toBe("false"),
    );
    document.documentElement.removeAttribute("data-keyboard-open");
  });

  it("collapses to a bottom-left orb on scroll down, ignores non-page scrollers, and expands on tap or scroll up", async () => {
    const view = renderBar("/routines");
    const nav = await bar(view);
    const scroller = view.getByTestId("scroller");
    setScrollMetrics(scroller, { clientHeight: 844, scrollHeight: 2000 });

    // Horizontal-only scroller (scrollHeight <= clientHeight) is ignored
    const horizontalScroller = document.createElement("div");
    setScrollMetrics(horizontalScroller, {
      clientHeight: 844,
      scrollHeight: 844,
    });
    view.container.appendChild(horizontalScroller);
    horizontalScroller.scrollTop = 120;
    fireEvent.scroll(horizontalScroller);
    expect(
      view.container.querySelector('[data-slot="mobile-tab-bar-orb"]'),
    ).toBeNull();

    // Popover scroller is ignored
    const popover = document.createElement("div");
    popover.setAttribute("data-slot", "popover-content");
    const popoverScroller = document.createElement("div");
    setScrollMetrics(popoverScroller, {
      clientHeight: 844,
      scrollHeight: 2000,
    });
    popover.appendChild(popoverScroller);
    view.container.appendChild(popover);
    popoverScroller.scrollTop = 120;
    fireEvent.scroll(popoverScroller);
    expect(
      view.container.querySelector('[data-slot="mobile-tab-bar-orb"]'),
    ).toBeNull();

    // Scroll down > 48px on primary page scroller -> collapses to bottom-left orb
    scroller.scrollTop = 80;
    fireEvent.scroll(scroller);

    const orb = await waitFor(() => {
      const el = view.container.querySelector(
        '[data-slot="mobile-tab-bar-orb"]',
      );
      if (!el) throw new Error("orb not drawn");
      return el as HTMLElement;
    });
    expect(nav.className).toContain("justify-start");

    // Tapping the orb expands back to the centered full pill and focuses the active tab
    fireEvent.click(orb);
    await waitFor(() =>
      expect(
        view.container.querySelector('[data-slot="mobile-tab-bar-orb"]'),
      ).toBeNull(),
    );
    expect(nav.className).toContain("justify-center");
    expect(document.activeElement).toBe(
      view.getByRole("link", { name: "Routines" }),
    );

    // Scrolling down again collapses, then scrolling up > 24px expands
    scroller.scrollTop = 160;
    fireEvent.scroll(scroller);
    await waitFor(() =>
      expect(
        view.container.querySelector('[data-slot="mobile-tab-bar-orb"]'),
      ).toBeTruthy(),
    );

    scroller.scrollTop = 120;
    fireEvent.scroll(scroller);
    await waitFor(() =>
      expect(
        view.container.querySelector('[data-slot="mobile-tab-bar-orb"]'),
      ).toBeNull(),
    );
  });
});
