import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import {
  MobileTabBar,
  MobileTabBarShell,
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
  GlobalRegistrator.unregister();
});

function renderBar(start: string) {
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
            <MobileTabBar />
          </MobileTabBarShell>
        </SidebarProvider>
      ),
    }),
    history: createMemoryHistory({ initialEntries: [start] }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

async function bar(view: ReturnType<typeof renderBar>) {
  return waitFor(() => {
    const nav = view.container.querySelector('[data-slot="mobile-tab-bar"]');
    if (!nav) throw new Error("tab bar not drawn yet");
    return nav as HTMLElement;
  });
}

describe("MobileTabBar", () => {
  it("puts the menu first, then a hairline, then New, Bots, Routines and Connections", async () => {
    const view = renderBar("/bots");
    const nav = await bar(view);
    const capsule = nav.firstElementChild as HTMLElement;
    const children = Array.from(capsule.children);

    expect(children[0]?.getAttribute("data-slot")).toBe("mobile-tab-bar-menu");
    expect(children[1]?.getAttribute("aria-hidden")).toBe("true");
    expect(
      children.slice(2).map((child) => child.getAttribute("aria-label")),
    ).toEqual(["New", "Bots", "Routines", "Connections"]);

    // The current place carries the capsule and its name; the menu stays an icon.
    const bots = view.getByRole("link", { name: "Bots" });
    expect(bots.getAttribute("aria-current")).toBe("page");
    expect(bots.textContent).toContain("Bots");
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

    const admin = renderBar("/admin/audit");
    const adminMenu = await waitFor(() =>
      admin.getByRole("button", { name: "Admin: Admin sections" }),
    );
    expect(adminMenu.textContent).toContain("Admin");
    cleanup();

    const skills = renderBar("/skills");
    const skillsMenu = await waitFor(() =>
      skills.getByRole("button", { name: "Menu: Conversations and menu" }),
    );
    expect(skillsMenu.textContent).toContain("Menu");
  });

  it("stands down where a composer owns the foot of the screen", async () => {
    const view = renderBar("/channel/models");
    await settleReactWork();
    expect(
      view.container.querySelector('[data-slot="mobile-tab-bar"]'),
    ).toBeNull();
  });
});
