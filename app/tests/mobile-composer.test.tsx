import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  mock,
  spyOn,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import {
  MobileTabBar,
  MobileTabBarShell,
} from "@/components/navigation/mobile-tab-bar";
import { SidebarProvider } from "@/components/ui/sidebar";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import * as recording from "@/lib/dictation/recording";
import type { ModelPick } from "@/lib/models/effort";
import type { ModelCatalogue } from "@/lib/models/queries";
import { queryClient as appQueryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";
import { vendoredMarkFor } from "./vendored-marks";

mock.module("@/lib/marks", () => ({ markFor: vendoredMarkFor }));
const { Composer } = await import("@/components/channels/composer/composer");
const { ModelPicker } = await import(
  "@/components/channels/composer/model-picker"
);

const catalogue: ModelCatalogue = {
  provider: "openai",
  source: "openai",
  exposure: "all",
  default: "gpt-5.5",
  choosable: true,
  models: [
    {
      id: "gpt-6.1-terra",
      label: "GPT-6.1 Terra",
      vendor: "openai",
      efforts: ["none", "low", "medium", "high", "xhigh"],
      defaultEffort: "medium",
    },
    {
      id: "gpt-5.5",
      label: "GPT-5.5",
      vendor: "openai",
      efforts: ["minimal", "low", "medium", "high"],
      defaultEffort: "medium",
    },
  ],
};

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
  appQueryClient.clear();
  document.documentElement.removeAttribute("data-keyboard-open");
});

afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function renderMobileComposer({
  initialPick = { model: "gpt-5.5", effort: null } as ModelPick,
  onPickChange,
  voiceCall,
}: {
  initialPick?: ModelPick;
  onPickChange?: (pick: ModelPick) => void;
  voiceCall?: { active: boolean; supported: boolean; onStart(): void };
} = {}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  clients.push(queryClient);
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: true,
    edition: "personal",
    transcription: true,
  });
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "dana",
    name: "Dana Fresh",
    email: "dana@example.com",
    role: "admin",
    onboarding: null,
  });

  function Harness() {
    const [pick, setPick] = useState<ModelPick>(initialPick);
    return (
      <SidebarProvider>
        <MobileTabBarShell>
          <Composer
            compact
            holdsFilesUntilSent
            modelPicker={
              <ModelPicker
                catalogue={catalogue}
                onChange={(next) => {
                  setPick(next);
                  onPickChange?.(next);
                }}
                value={pick}
              />
            }
            voiceCall={voiceCall}
          />
          <MobileTabBar />
        </MobileTabBarShell>
      </SidebarProvider>
    );
  }

  const router = createRouter({
    routeTree: createRootRoute({
      component: Harness,
    }),
    history: createMemoryHistory({ initialEntries: ["/channel/ch-1"] }),
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

describe("Mobile compact Composer", () => {
  it("opens the + menu, picks a model and thinking effort, closes the menu, and returns focus to the editor", async () => {
    const user = userEvent.setup({ document });
    const picks: ModelPick[] = [];
    const view = renderMobileComposer({
      onPickChange: (next) => picks.push(next),
    });

    const attachBtn = await waitFor(() => {
      const btn = view.container.querySelector(
        '[data-slot="composer-attach"]',
      ) as HTMLButtonElement | null;
      if (!btn) throw new Error("mobile + button not mounted yet");
      return btn;
    });

    // 1-row mobile layout exposes the nav-morph trigger and + menu (no stray grabber bar).
    expect(
      view.container.querySelector('[data-slot="composer-nav-morph"]'),
    ).toBeTruthy();
    expect(
      view.container.querySelector('[data-slot="composer-nav-grabber"]'),
    ).toBeNull();

    // Open + popover and verify attachment buttons + nested model/thinking rows.
    const body = within(document.body);
    await user.click(attachBtn);
    const addImage = await body.findByRole("button", { name: "Add image" });
    expect(addImage.className).toContain("min-h-11");
    expect(body.getByRole("button", { name: "Add file" })).toBeTruthy();

    const modelRow = body.getByRole("combobox", { name: "Model: GPT-5.5" });
    await user.click(modelRow);

    // Searchable combobox opens without closing the outer + menu prematurely.
    const terraOption = await body.findByRole("option", {
      name: /GPT-6\.1 Terra/,
    });
    expect(document.querySelector("[data-mobile-composer-menu]")).toBeTruthy();

    // Picking a model updates state, closes the + menu, and returns focus to the editor.
    await user.click(terraOption);
    await waitFor(() => {
      expect(picks.at(-1)).toEqual({ model: "gpt-6.1-terra", effort: null });
      expect(document.querySelector("[data-mobile-composer-menu]")).toBeNull();
    });
    const textbox = view.container.querySelector(
      '[data-slot="composer-input"] [role="textbox"]',
    );
    expect(document.activeElement).toBe(textbox);

    // Re-open + menu and pick a Thinking effort level.
    await user.click(attachBtn);
    const thinkingRow = await body.findByRole("button", {
      name: "Thinking: Medium",
    });
    await user.click(thinkingRow);

    const highRadio = await body.findByRole("radio", { name: "High" });
    expect(document.querySelector("[data-mobile-composer-menu]")).toBeTruthy();

    await user.click(highRadio);
    await waitFor(() => {
      expect(picks.at(-1)).toEqual({ model: "gpt-6.1-terra", effort: "high" });
      expect(document.querySelector("[data-mobile-composer-menu]")).toBeNull();
    });
    expect(document.activeElement).toBe(textbox);
  });

  it("closes the + menu when nav expands and restores focus to the nav trigger when nav closes", async () => {
    const user = userEvent.setup({ document });
    const view = renderMobileComposer();

    const navBtn = await waitFor(() => {
      const btn = view.container.querySelector(
        '[data-slot="composer-nav-morph"]',
      ) as HTMLButtonElement | null;
      if (!btn) throw new Error("nav morph button not mounted yet");
      return btn;
    });
    const attachBtn = view.container.querySelector(
      '[data-slot="composer-attach"]',
    ) as HTMLButtonElement;

    expect(navBtn.getAttribute("aria-expanded")).toBe("false");

    // Open + menu, then click nav morph button.
    const body = within(document.body);
    await user.click(attachBtn);
    await body.findByRole("button", { name: "Add image" });
    await user.click(navBtn);

    await waitFor(() => {
      expect(navBtn.getAttribute("aria-expanded")).toBe("true");
      expect(document.querySelector("[data-mobile-composer-menu]")).toBeNull();
      expect(
        view.container.querySelector('[data-slot="mobile-tab-bar"]'),
      ).toBeTruthy();
    });

    // Dismiss nav via Chat button; focus should return to the composer nav trigger.
    const chatLink = body.getByRole("link", { name: "Chat" });
    await user.click(chatLink);

    await waitFor(() => {
      expect(navBtn.getAttribute("aria-expanded")).toBe("false");
      expect(document.activeElement).toBe(navBtn);
    });
  });

  it("shows Live Voice when empty and switches to Send on typing while keeping Mic visible", async () => {
    appQueryClient.setQueryData(deploymentKeys.capabilities(), {
      generativeUi: true,
      transcription: true,
    });
    const supported = spyOn(recording, "recordingSupported").mockReturnValue(
      true,
    );
    const onStart = mock(() => {});
    const user = userEvent.setup({ document });
    try {
      const view = renderMobileComposer({
        voiceCall: { active: false, supported: true, onStart },
      });

      const voiceBtn = await waitFor(() =>
        view.getByRole("button", { name: "Start voice chat" }),
      );
      const rightControls = view.container.querySelector("[data-composer-mic]");
      if (!rightControls) throw new Error("Missing right controls group");

      expect(rightControls.querySelectorAll("button").length).toBe(2);
      expect(
        view.getByRole("button", { name: "Dictate a message" }),
      ).toBeTruthy();
      expect(
        view.container.querySelector('[data-slot="composer-send"]'),
      ).toBeNull();

      await user.click(voiceBtn);
      expect(onStart).toHaveBeenCalledTimes(1);

      const textbox = view.getByRole("textbox", { name: "Message" });
      await user.click(textbox);
      await user.type(textbox, "Hi");

      await waitFor(() => {
        expect(
          view.queryByRole("button", { name: "Start voice chat" }),
        ).toBeNull();
        const sendBtn = view.container.querySelector(
          '[data-slot="composer-send"]',
        ) as HTMLButtonElement | null;
        expect(sendBtn).toBeTruthy();
        expect(sendBtn?.disabled).toBe(false);
      });
      expect(rightControls.querySelectorAll("button").length).toBe(2);
      expect(
        view.getByRole("button", { name: "Dictate a message" }),
      ).toBeTruthy();
    } finally {
      supported.mockRestore();
    }
  });
});
