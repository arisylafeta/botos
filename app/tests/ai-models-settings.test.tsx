import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  mock,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  CAPABILITY_PROVIDER_IDS,
  type MediaSettingsResponse,
  PROVIDER_REGISTRY,
} from "@openbot/shared/provider-registry";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vendoredMarkFor } from "./vendored-marks";

mock.module("@/lib/marks", () => ({ markFor: vendoredMarkFor }));

const { AiModelsSettings } = await import(
  "../src/components/settings/ai-models-settings"
);
const { queryClient } = await import("../src/query-client");

const originalFetch = globalThis.fetch;

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(() => {
  cleanup();
  queryClient.clear();
  globalThis.fetch = originalFetch;
});
afterAll(() => GlobalRegistrator.unregister());

function buildSettings(
  overrides: {
    vaultProviders?: string[];
    envProviders?: string[];
    image?: Partial<MediaSettingsResponse["image"]>;
    voice?: Partial<MediaSettingsResponse["voice"]>;
    canEdit?: boolean;
  } = {},
): MediaSettingsResponse {
  const vault = new Set(overrides.vaultProviders ?? ["google"]);
  const env = new Set(overrides.envProviders ?? ["openai"]);

  return {
    canEdit: overrides.canEdit ?? true,
    providers: CAPABILITY_PROVIDER_IDS.map((id) => {
      const entry = PROVIDER_REGISTRY[id];
      const source = vault.has(id) ? "vault" : env.has(id) ? "env" : "none";
      return {
        id: entry.id,
        displayName: entry.displayName,
        description: entry.description,
        connected: source !== "none",
        source,
        capabilities: entry.capabilities,
        defaultModels: entry.defaultModels,
        ...(entry.imageModels ? { imageModels: entry.imageModels } : {}),
        requiresApiKey: entry.requiresApiKey,
        supportsBaseUrl: entry.supportsBaseUrl,
        ...(entry.keyUrl ? { keyUrl: entry.keyUrl } : {}),
        ...(entry.keyLabel ? { keyLabel: entry.keyLabel } : {}),
      };
    }),
    image: {
      provider: null,
      model: null,
      aspectRatio: "1:1",
      resolution: "1K",
      maxImagesPerTurn: 4,
      customBaseUrl: null,
      ...overrides.image,
    },
    voice: {
      provider: "openai",
      model: "gpt-live-1.2",
      voice: "marin",
      ...overrides.voice,
    },
  };
}

function renderWithQuery(ui: React.ReactNode) {
  return render(
    <QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>,
  );
}

describe("AiModelsSettings", () => {
  it("renders all 4 tabs and displays provider cards with logos, capabilities, and status badges", () => {
    const settings = buildSettings({
      vaultProviders: ["google"],
      envProviders: ["openai"],
    });
    const view = renderWithQuery(
      <AiModelsSettings
        chatContent={<div data-testid="existing-chat-row">Chat row</div>}
        settings={settings}
      />,
    );

    expect(view.getByText("AI & Models")).toBeTruthy();
    expect(view.getByRole("radio", { name: "Providers" })).toBeTruthy();
    expect(view.getByRole("radio", { name: "Chat" })).toBeTruthy();
    expect(view.getByRole("radio", { name: "Voice" })).toBeTruthy();
    expect(view.getByRole("radio", { name: "Image" })).toBeTruthy();

    // All 6 provider cards with logos/marks and statuses.
    for (const id of CAPABILITY_PROVIDER_IDS) {
      const card = view.container.querySelector(`[data-provider-card="${id}"]`);
      expect(card).toBeTruthy();
      expect(card?.textContent).toContain(PROVIDER_REGISTRY[id].displayName);
    }

    // Vendored marks render for Anthropic, OpenAI, Google Gemini, xAI.
    expect(
      view.container.querySelector('img[data-mark="Google Gemini"]'),
    ).toBeTruthy();
    expect(
      view.container.querySelector('img[data-mark="OpenAI"]'),
    ).toBeTruthy();
    expect(
      view.container.querySelector('img[data-mark="Anthropic"]'),
    ).toBeTruthy();
    expect(view.container.querySelector('img[data-mark="xAI"]')).toBeTruthy();

    // Connection status badges distinguish Vault, Env, and Not connected.
    expect(view.getByText("Connected via Vault")).toBeTruthy();
    expect(view.getByText("Connected via Env")).toBeTruthy();
    expect(view.getAllByText("Not connected").length).toBeGreaterThanOrEqual(1);

    // One row per provider: capabilities are one quiet dot-separated line, no pills or essay.
    const anthropic = view.container.querySelector(
      '[data-provider-card="anthropic"]',
    ) as HTMLElement;
    expect(anthropic.querySelectorAll("button")).toHaveLength(1);
    expect(anthropic.textContent).not.toContain(
      PROVIDER_REGISTRY.anthropic.description,
    );
    expect(
      view.getByRole("button", { name: "Update key for Google Gemini" }),
    ).toBeTruthy();
    expect(
      view.getByRole("button", { name: "Add Vault key for OpenAI" }),
    ).toBeTruthy();
    expect(
      view.getByRole("button", { name: "Connect Anthropic" }),
    ).toBeTruthy();
    expect(view.getAllByText("Chat").length).toBeGreaterThanOrEqual(2);
    expect(view.getAllByText("Voice").length).toBeGreaterThanOrEqual(2);
    expect(view.getAllByText("Image").length).toBeGreaterThanOrEqual(2);

    // Switching to Chat tab preserves existing chat content cleanly.
    fireEvent.click(view.getByRole("radio", { name: "Chat" }));
    expect(view.getByTestId("existing-chat-row")).toBeTruthy();
  });

  it("opens inline Connect API Key dialog, links to key console, and saves write-only to /api/media/settings", async () => {
    const initial = buildSettings({ vaultProviders: [], envProviders: [] });
    let capturedBody: unknown = null;

    globalThis.fetch = mock(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        expect(String(input)).toBe("/api/media/settings");
        expect(init?.method).toBe("PATCH");
        capturedBody = JSON.parse(String(init?.body ?? "{}"));
        const updated = buildSettings({
          vaultProviders: ["fal"],
          envProviders: [],
        });
        return new Response(JSON.stringify(updated), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    ) as unknown as typeof fetch;

    const view = renderWithQuery(<AiModelsSettings settings={initial} />);
    const falCard = view.container.querySelector(
      '[data-provider-card="fal"]',
    ) as HTMLElement;
    const connectBtn = falCard.querySelector("button") as HTMLButtonElement;
    fireEvent.click(connectBtn);

    const input = view.getByLabelText("Fal.ai API key") as HTMLInputElement;
    expect(input.type).toBe("password");
    expect(view.getByText("Get a Fal.ai API key")).toBeTruthy();

    // Password reveal toggle works.
    fireEvent.click(view.getByRole("button", { name: "Show key" }));
    expect(input.type).toBe("text");
    fireEvent.click(view.getByRole("button", { name: "Hide key" }));
    expect(input.type).toBe("password");

    const user = userEvent.setup({ document });
    await user.type(input, "fal-secret-key-abc");
    await user.click(view.getByRole("button", { name: "Save to Vault" }));

    await waitFor(() => {
      expect(capturedBody).toEqual({
        providerKey: { provider: "fal", apiKey: "fal-secret-key-abc" },
      });
    });
  });

  it("renders Voice tab with OpenAI gpt-live-1.2, inline Add key shortcut when disconnected, and Bot Profile note", async () => {
    const settings = buildSettings({ vaultProviders: [], envProviders: [] });
    const view = renderWithQuery(
      <AiModelsSettings initialTab="voice" settings={settings} />,
    );

    expect(view.getByText("OpenAI")).toBeTruthy();
    expect(view.getByText("gpt-live-1.2")).toBeTruthy();
    // The override note lives behind the label's `?`, not as a paragraph.
    expect(
      view.queryByText(
        "Individual Bots can override their voice in Bot Profile.",
      ),
    ).toBeNull();
    fireEvent.click(view.getByRole("button", { name: "About Default voice" }));
    expect(
      await view.findByText(
        "Individual Bots can override their voice in Bot Profile.",
      ),
    ).toBeTruthy();

    // Inline Add key shortcut opens the OpenAI Vault key dialog.
    fireEvent.click(view.getByRole("button", { name: /Add key/i }));
    expect(view.getByLabelText("OpenAI API key")).toBeTruthy();
  });

  it("updates Image modality preferences (aspect ratio, resolution, maxImagesPerTurn, customBaseUrl) via PATCH", async () => {
    const settings = buildSettings({
      vaultProviders: ["google"],
      envProviders: [],
      image: {
        provider: "custom",
        model: "flux-local",
        aspectRatio: "1:1",
        resolution: "1K",
        maxImagesPerTurn: 4,
        customBaseUrl: "",
      },
    });

    let capturedBody: unknown = null;
    globalThis.fetch = mock(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        expect(String(input)).toBe("/api/media/settings");
        expect(init?.method).toBe("PATCH");
        capturedBody = JSON.parse(String(init?.body ?? "{}"));
        return new Response(
          JSON.stringify(
            buildSettings({
              vaultProviders: ["google"],
              envProviders: [],
              image: {
                provider: "custom",
                model: "flux-local",
                aspectRatio: "16:9",
                resolution: "2K",
                maxImagesPerTurn: 6,
                customBaseUrl: "http://localhost:8188/v1",
              },
            }),
          ),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    ) as unknown as typeof fetch;

    const view = renderWithQuery(
      <AiModelsSettings initialTab="image" settings={settings} />,
    );

    const user = userEvent.setup({ document });
    // Custom base URL field is shown when custom provider is selected.
    const baseUrlInput = view.getByLabelText(
      "Custom endpoint base URL",
    ) as HTMLInputElement;
    await user.type(baseUrlInput, "http://localhost:8188/v1");

    // Change aspect ratio to 16:9 and resolution to 2K.
    fireEvent.click(view.getByRole("radio", { name: "16:9" }));
    fireEvent.click(view.getByRole("radio", { name: "2K" }));

    // Increment maxImagesPerTurn from 4 -> 6.
    const incBtn = view.getByRole("button", {
      name: "Increase max images per turn",
    });
    fireEvent.click(incBtn);
    fireEvent.click(incBtn);
    expect(
      view.getByTestId("max-images-per-turn-value").textContent?.trim(),
    ).toBe("6");

    await user.click(view.getByRole("button", { name: "Save changes" }));

    await waitFor(() => {
      expect(capturedBody).toEqual({
        image: {
          provider: "custom",
          model: "flux-local",
          aspectRatio: "16:9",
          resolution: "2K",
          maxImagesPerTurn: 6,
          customBaseUrl: "http://localhost:8188/v1",
        },
      });
    });
  });

  it("shows inline Add key shortcut in Image tab when selected provider is disconnected", () => {
    const settings = buildSettings({
      vaultProviders: [],
      envProviders: [],
      image: { provider: "xai" },
    });
    const view = renderWithQuery(
      <AiModelsSettings initialTab="image" settings={settings} />,
    );

    const addKeyBtn = view.getByRole("button", { name: /Add xAI key/i });
    expect(addKeyBtn).toBeTruthy();
    fireEvent.click(addKeyBtn);
    expect(view.getByLabelText("xAI API key")).toBeTruthy();
  });
});
