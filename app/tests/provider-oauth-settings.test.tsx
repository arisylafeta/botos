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
import type { WebOAuthStatusResponse } from "@/lib/ai-connection/web-oauth";
import { vendoredMarkFor } from "./vendored-marks";

mock.module("@/lib/marks", () => ({ markFor: vendoredMarkFor }));

const { AiModelsSettings } = await import(
  "../src/components/settings/ai-models-settings"
);
const { queryClient } = await import("../src/query-client");

const originalFetch = globalThis.fetch;
const originalWindowOpen = globalThis.window?.open;

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(() => {
  cleanup();
  queryClient.clear();
  globalThis.fetch = originalFetch;
  if (typeof window !== "undefined") {
    window.open = originalWindowOpen;
  }
});
afterAll(() => GlobalRegistrator.unregister());

function buildSettings(): MediaSettingsResponse {
  return {
    canEdit: true,
    providers: CAPABILITY_PROVIDER_IDS.map((id) => {
      const entry = PROVIDER_REGISTRY[id];
      return {
        id: entry.id,
        displayName: entry.displayName,
        description: entry.description,
        connected: false,
        source: "none",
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
    },
    voice: {
      provider: "openai",
      model: "gpt-live-1.2",
      voice: "marin",
    },
  };
}

function buildOAuthStatus(
  overrides: Partial<WebOAuthStatusResponse["providers"]> = {},
): WebOAuthStatusResponse {
  return {
    providers: {
      google: { flow: "redirect", available: true, connected: false },
      openrouter: { flow: "redirect", available: true, connected: false },
      "github-copilot": { flow: "device", available: true, connected: false },
      "openai-codex": {
        flow: "manual-code",
        available: true,
        connected: false,
      },
      anthropic: { flow: "manual-code", available: true, connected: false },
      ...overrides,
    },
  };
}

function renderWithQuery(ui: React.ReactNode) {
  return render(
    <QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>,
  );
}

describe("Web Provider OAuth Settings UI", () => {
  it("shows Sign in with Google (OAuth) alongside API Key, opens 540x680 popup, handles postMessage, and disconnects", async () => {
    const popupCalls: Array<{ url: string; features: string }> = [];
    window.open = mock((url: string, _name: string, features: string) => {
      popupCalls.push({ url, features });
      return { focus: () => {}, closed: false } as unknown as Window;
    }) as unknown as typeof window.open;

    const requests: Array<{
      url: string;
      method: string;
      csrf: string | null;
    }> = [];
    globalThis.fetch = mock(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const headers = new Headers(init?.headers);
        requests.push({
          url,
          method: init?.method ?? "GET",
          csrf: headers.get("x-botos-chat"),
        });
        if (url === "/api/providers/oauth/google/start") {
          return Response.json({
            flow: "redirect",
            authorizationUrl:
              "https://accounts.google.com/o/oauth2/v2/auth?state=test-state",
          });
        }
        if (
          url === "/api/providers/oauth/google" &&
          init?.method === "DELETE"
        ) {
          return Response.json({ disconnected: true, provider: "google" });
        }
        return Response.json(buildOAuthStatus());
      },
    ) as unknown as typeof fetch;

    const settings = buildSettings();
    const view = renderWithQuery(
      <AiModelsSettings oauthStatus={buildOAuthStatus()} settings={settings} />,
    );

    // Open Google Gemini provider dialog
    const googleCard = view.container.querySelector(
      '[data-provider-card="google"]',
    ) as HTMLElement;
    fireEvent.click(googleCard.querySelector("button") as HTMLButtonElement);

    // Segmented choice shows both OAuth and API Key
    expect(
      view.getByRole("radio", { name: "Sign in with Google (OAuth)" }),
    ).toBeTruthy();
    expect(view.getByRole("radio", { name: "API Key" })).toBeTruthy();

    // Click Sign in with Google
    fireEvent.click(view.getByRole("button", { name: "Sign in with Google" }));

    await waitFor(() => {
      expect(popupCalls).toHaveLength(1);
    });
    expect(popupCalls[0]?.url).toContain(
      "accounts.google.com/o/oauth2/v2/auth",
    );
    expect(popupCalls[0]?.features).toContain("width=540");
    expect(popupCalls[0]?.features).toContain("height=680");
    expect(requests[0]).toEqual({
      url: "/api/providers/oauth/google/start",
      method: "POST",
      csrf: "1",
    });

    // Simulate popup postMessage completion from same origin
    window.dispatchEvent(
      new MessageEvent("message", {
        origin: window.location.origin,
        data: {
          type: "supabots:provider-oauth-complete",
          provider: "google",
          status: "connected",
          email: "ari@example.com",
        },
      }),
    );

    // Re-render with connected status (as refreshed query does)
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <AiModelsSettings
          oauthStatus={buildOAuthStatus({
            google: {
              flow: "redirect",
              available: true,
              connected: true,
              email: "ari@example.com",
            },
          })}
          settings={settings}
        />
      </QueryClientProvider>,
    );

    expect(
      view.getAllByText("Connected via Google OAuth · ari@example.com").length,
    ).toBeGreaterThanOrEqual(1);

    // Click Disconnect
    fireEvent.click(view.getByRole("button", { name: "Disconnect" }));
    await waitFor(() => {
      expect(
        requests.some(
          (r) =>
            r.url === "/api/providers/oauth/google" &&
            r.method === "DELETE" &&
            r.csrf === "1",
        ),
      ).toBe(true);
    });
  });

  it("supports GitHub Copilot device code display, ChatGPT manual-code paste, and OpenCode API key", async () => {
    window.open = mock(
      () => ({ focus: () => {}, closed: false }) as unknown as Window,
    ) as unknown as typeof window.open;

    let submittedCode: string | null = null;
    globalThis.fetch = mock(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/providers/oauth/github-copilot/start") {
          return Response.json({
            flow: "device",
            sessionId: "sess-copilot-1",
            authorizationUrl: "https://github.com/login/device",
            instructions: "Enter code: WXYZ-9876",
            userCode: "WXYZ-9876",
          });
        }
        if (url === "/api/providers/oauth/sessions/sess-copilot-1") {
          return Response.json({
            sessionId: "sess-copilot-1",
            provider: "github-copilot",
            flow: "device",
            status: "waiting",
            userCode: "WXYZ-9876",
          });
        }
        if (url === "/api/providers/oauth/openai-codex/start") {
          return Response.json({
            flow: "manual-code",
            sessionId: "sess-codex-1",
            authorizationUrl: "https://auth.openai.com/oauth/authorize",
            instructions: "Paste redirect URL",
          });
        }
        if (url === "/api/providers/oauth/sessions/sess-codex-1/code") {
          const body = JSON.parse(String(init?.body ?? "{}")) as {
            code: string;
          };
          submittedCode = body.code;
          return Response.json({
            sessionId: "sess-codex-1",
            provider: "openai-codex",
            flow: "manual-code",
            status: "connected",
          });
        }
        return Response.json({ canceled: true });
      },
    ) as unknown as typeof fetch;

    const settings = buildSettings();
    const view = renderWithQuery(
      <AiModelsSettings oauthStatus={buildOAuthStatus()} settings={settings} />,
    );

    // 1. OpenCode card exists and opens Vault API key dialog
    const openCodeCard = view.container.querySelector(
      '[data-provider-card="opencode"]',
    ) as HTMLElement;
    expect(openCodeCard).toBeTruthy();
    fireEvent.click(openCodeCard.querySelector("button") as HTMLButtonElement);
    expect(view.getByLabelText("OpenCode API key")).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "Cancel" }));

    // 2. GitHub Copilot device code flow
    const copilotCard = view.container.querySelector(
      '[data-provider-card="github-copilot"]',
    ) as HTMLElement;
    fireEvent.click(copilotCard.querySelector("button") as HTMLButtonElement);
    fireEvent.click(
      view.getByRole("button", { name: "Sign in with GitHub Copilot" }),
    );
    expect(await view.findByText("WXYZ-9876")).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "Cancel sign-in" }));
    fireEvent.click(view.getByRole("button", { name: "Done" }));

    // 3. OpenAI -> ChatGPT Plus/Pro manual-code relay
    const openaiCard = view.container.querySelector(
      '[data-provider-card="openai"]',
    ) as HTMLElement;
    fireEvent.click(openaiCard.querySelector("button") as HTMLButtonElement);
    fireEvent.click(
      view.getByRole("radio", { name: "ChatGPT Plus/Pro (OAuth)" }),
    );
    fireEvent.click(view.getByRole("button", { name: "Sign in with ChatGPT" }));
    const codeInput = (await view.findByLabelText(
      "Redirect URL or authorization code",
    )) as HTMLInputElement;
    const user = userEvent.setup({ document });
    await user.type(
      codeInput,
      "http://localhost:1455/auth/callback?code=codex_ok",
    );
    await user.click(view.getByRole("button", { name: "Finish" }));
    await waitFor(() => {
      expect(submittedCode).toBe(
        "http://localhost:1455/auth/callback?code=codex_ok",
      );
    });
  });
});
