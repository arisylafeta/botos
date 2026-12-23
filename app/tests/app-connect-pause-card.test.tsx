import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  mock,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  connectAppRefusal,
  REQUEST_APP_CONNECT_TOOL,
  SHOW_APP_ACCESS_TOOL,
} from "@openbot/shared/connect-prompt";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { AppConnectPauseCard } from "@/components/chat/app-connect-pause-card";
import {
  isFoldableToolPart,
  ToolPartRenderer,
} from "@/components/chat/tool-part-renderer";
import {
  APP_CONNECT_CHANNEL,
  broadcastAppConnected,
  OAUTH_COMPLETE_MESSAGE_TYPE,
} from "@/lib/plugins/app-connect-handoff";
import { shouldCompleteOAuthChatHandoff } from "@/routes/_authed/_app/connections.$key";
import { appAccess } from "./app-access-fixture";
import { botAppResponse } from "./bot-grants-api";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

function mount(children: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const root = createRootRoute({ component: Outlet });
  const page = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: () => <>{children}</>,
  });
  const settings = createRoute({
    getParentRoute: () => root,
    path: "/connections/$key",
    component: () => null,
  });
  const router = createRouter({
    routeTree: root.addChildren([page, settings]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return Object.assign(view, { client });
}

function makePausePart(
  overrides?: Partial<Parameters<typeof AppConnectPauseCard>[0]["part"]>,
) {
  return {
    type: `tool-${REQUEST_APP_CONNECT_TOOL}`,
    toolCallId: "tc-app-connect-1",
    state: "input-available" as const,
    input: {
      app: "composio-github",
      reason: "Read your open GitHub pull requests.",
    },
    ...overrides,
  };
}

describe("AppConnectPauseCard", () => {
  test("renders AppAccessAction for unconnected app and submits Skip cleanly", async () => {
    const submit = mock(async () => ({ ok: true as const }));
    const live = appAccess({
      key: "composio-github",
      displayName: "GitHub",
      source: "directory",
      connect: "consent",
      state: "not_connected",
    });

    global.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/apps/")) return botAppResponse(live);
      if (url.includes("/api/me"))
        return Response.json({ user: { id: "u-1", role: "member" } });
      if (url.includes("/api/capabilities"))
        return Response.json({ edition: "team" });
      return Response.json({});
    }) as unknown as typeof fetch;

    const view = mount(
      <AppConnectPauseCard
        agentId="bot-1"
        isLatest
        onSubmitToolOutput={submit}
        part={makePausePart()}
        runId="run-1"
      />,
    );

    await waitFor(() => {
      expect(view.getByText("GitHub")).toBeTruthy();
      expect(
        view.getByText("Read your open GitHub pull requests."),
      ).toBeTruthy();
      expect(
        view.getByRole("button", { name: /Connect GitHub/i }),
      ).toBeTruthy();
    });

    fireEvent.click(view.getByRole("button", { name: "Skip" }));
    await waitFor(() => {
      expect(submit).toHaveBeenCalledTimes(1);
    });
    expect(submit).toHaveBeenCalledWith({
      runId: "run-1",
      toolCallId: "tc-app-connect-1",
      output: { intent: "cancelled", app: "composio-github" },
    });
  });

  test("triggers non-overlapping brokered confirm ONLY on BroadcastChannel/focus for brokered consent apps", async () => {
    const submit = mock(async () => ({ ok: true as const }));
    let confirmCalls = 0;
    let resolveConfirm!: () => void;

    const live = appAccess({
      key: "composio-github",
      displayName: "GitHub",
      source: "directory",
      connect: "consent",
      state: "not_connected",
    });

    global.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/confirm")) {
        confirmCalls += 1;
        await new Promise<void>((resolve) => {
          resolveConfirm = resolve;
        });
        return Response.json({ connected: false });
      }
      if (url.includes("/apps/")) return botAppResponse(live);
      if (url.includes("/api/me"))
        return Response.json({ user: { id: "u-1", role: "member" } });
      if (url.includes("/api/capabilities"))
        return Response.json({ edition: "team" });
      return Response.json({});
    }) as unknown as typeof fetch;

    const view = mount(
      <AppConnectPauseCard
        agentId="bot-1"
        isLatest
        onSubmitToolOutput={submit}
        part={makePausePart()}
        runId="run-1"
      />,
    );

    await waitFor(() => {
      expect(view.getByText("GitHub")).toBeTruthy();
    });
    // No confirm call on initial render!
    expect(confirmCalls).toBe(0);

    // Fire overlapping focus + BroadcastChannel events while first confirm is in-flight
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      broadcastAppConnected("composio-github");
      window.dispatchEvent(new Event("focus"));
    });

    await waitFor(() => {
      expect(confirmCalls).toBe(1);
    });

    // Still only 1 in-flight confirm despite multiple events!
    expect(confirmCalls).toBe(1);

    // Finish first confirm
    await act(async () => {
      resolveConfirm();
    });

    // After completion, another focus event can trigger a second confirm
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => {
      expect(confirmCalls).toBe(2);
    });
    await act(async () => {
      resolveConfirm();
    });
  });

  test("never calls brokered confirm for non-brokered OAuth or API-key apps", async () => {
    const submit = mock(async () => ({ ok: true as const }));
    let confirmCalls = 0;

    const live = appAccess({
      key: "notion",
      displayName: "Notion",
      source: "catalogue",
      connect: "oauth",
      state: "not_connected",
    });

    global.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/confirm")) {
        confirmCalls += 1;
        return Response.json({ connected: false });
      }
      if (url.includes("/apps/")) return botAppResponse(live);
      if (url.includes("/api/me"))
        return Response.json({ user: { id: "u-1", role: "member" } });
      if (url.includes("/api/capabilities"))
        return Response.json({ edition: "team" });
      return Response.json({});
    }) as unknown as typeof fetch;

    const view = mount(
      <AppConnectPauseCard
        agentId="bot-1"
        isLatest
        onSubmitToolOutput={submit}
        part={makePausePart({ input: { app: "notion", reason: "Read docs" } })}
        runId="run-1"
      />,
    );

    await waitFor(() => {
      expect(view.getByText("Notion")).toBeTruthy();
    });

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      broadcastAppConnected("notion");
    });

    expect(confirmCalls).toBe(0);
  });

  test("auto-resumes ONLY when state === ready AND isLatest is true; shows manual Continue when stale", async () => {
    const readyAccess = appAccess({
      key: "composio-github",
      displayName: "GitHub",
      state: "ready",
    });

    global.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/apps/")) return botAppResponse(readyAccess);
      if (url.includes("/api/me"))
        return Response.json({ user: { id: "u-1", role: "member" } });
      if (url.includes("/api/capabilities"))
        return Response.json({ edition: "team" });
      return Response.json({});
    }) as unknown as typeof fetch;

    // 1. Stale card (isLatest === false): must NOT auto-submit, must offer manual Continue button
    const staleSubmit = mock(async () => ({ ok: true as const }));
    const staleView = mount(
      <AppConnectPauseCard
        agentId="bot-1"
        isLatest={false}
        onSubmitToolOutput={staleSubmit}
        part={makePausePart()}
        runId="run-1"
      />,
    );

    await waitFor(() => {
      expect(staleView.getByRole("button", { name: "Continue" })).toBeTruthy();
    });
    expect(staleSubmit).toHaveBeenCalledTimes(0);

    fireEvent.click(staleView.getByRole("button", { name: "Continue" }));
    await waitFor(() => {
      expect(staleSubmit).toHaveBeenCalledTimes(1);
    });
    expect(staleSubmit).toHaveBeenCalledWith({
      runId: "run-1",
      toolCallId: "tc-app-connect-1",
      output: { intent: "check", app: "composio-github" },
    });
    cleanup();

    // 2. Latest card (isLatest === true): auto-resumes automatically
    const latestSubmit = mock(async () => ({ ok: true as const }));
    mount(
      <AppConnectPauseCard
        agentId="bot-1"
        isLatest
        onSubmitToolOutput={latestSubmit}
        part={makePausePart()}
        runId="run-1"
      />,
    );

    await waitFor(() => {
      expect(latestSubmit).toHaveBeenCalledTimes(1);
    });
    expect(latestSubmit).toHaveBeenCalledWith({
      runId: "run-1",
      toolCallId: "tc-app-connect-1",
      output: { intent: "check", app: "composio-github" },
    });
  });

  test("M5: keeps card retryable on HTTP 409 so clicking Continue retries cleanly without an error alert", async () => {
    let calls = 0;
    const submit409ThenOk = mock(async () => {
      calls += 1;
      if (calls === 1) {
        return {
          ok: false as const,
          status: 409,
          error: "Another run is active.",
        };
      }
      return { ok: true as const };
    });
    const readyAccess = appAccess({
      key: "composio-github",
      displayName: "GitHub",
      state: "ready",
    });

    global.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/apps/")) return botAppResponse(readyAccess);
      if (url.includes("/api/me"))
        return Response.json({ user: { id: "u-1", role: "member" } });
      if (url.includes("/api/capabilities"))
        return Response.json({ edition: "team" });
      return Response.json({});
    }) as unknown as typeof fetch;

    const view = mount(
      <AppConnectPauseCard
        agentId="bot-1"
        isLatest
        onSubmitToolOutput={submit409ThenOk}
        part={makePausePart()}
        runId="run-1"
      />,
    );

    await waitFor(() => {
      expect(submit409ThenOk).toHaveBeenCalledTimes(1);
      expect(view.getByRole("status")).toBeTruthy();
      // M6: Continue button remains available even when isLatest === true
      expect(view.getByRole("button", { name: "Continue" })).toBeTruthy();
    });
    expect(view.queryByRole("alert")).toBeNull();

    // Clicking Continue retries cleanly (submittedRef was reset on 409)
    fireEvent.click(view.getByRole("button", { name: "Continue" }));
    await waitFor(() => {
      expect(submit409ThenOk).toHaveBeenCalledTimes(2);
    });
  });

  test("M6: offers Continue for already-pending request, shared_not_approved, and owner-held reconnect", async () => {
    // 1. Already-pending request -> Continue submits { intent: "requested", app }
    const submitPending = mock(async () => ({ ok: true as const }));
    const pendingAccess = appAccess({
      key: "composio-github",
      displayName: "GitHub",
      state: "not_granted",
      granted: false,
      requestKind: "grant",
      request: {
        id: "req-existing",
        kind: "grant",
        createdAt: "2026-12-22T00:00:00.000Z",
      },
    });

    global.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/apps/")) return botAppResponse(pendingAccess);
      if (url.includes("/api/me"))
        return Response.json({ user: { id: "u-1", role: "member" } });
      if (url.includes("/api/capabilities"))
        return Response.json({ edition: "team" });
      return Response.json({});
    }) as unknown as typeof fetch;

    const pendingView = mount(
      <AppConnectPauseCard
        agentId="bot-1"
        isLatest
        onSubmitToolOutput={submitPending}
        part={makePausePart()}
        runId="run-1"
      />,
    );
    const pendingContinue = await waitFor(() =>
      pendingView.getByRole("button", { name: "Continue" }),
    );
    fireEvent.click(pendingContinue);
    await waitFor(() => {
      expect(submitPending).toHaveBeenCalledWith({
        runId: "run-1",
        toolCallId: "tc-app-connect-1",
        output: { intent: "requested", app: "composio-github" },
      });
    });
    cleanup();

    // 2. shared_not_approved -> Continue submits { intent: "check", app }
    const submitShared = mock(async () => ({ ok: true as const }));
    const sharedAccess = appAccess({
      key: "composio-github",
      displayName: "GitHub",
      account: "shared",
      state: "shared_not_approved",
    });

    global.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/apps/")) return botAppResponse(sharedAccess);
      if (url.includes("/api/me"))
        return Response.json({ user: { id: "u-1", role: "member" } });
      if (url.includes("/api/capabilities"))
        return Response.json({ edition: "team" });
      return Response.json({});
    }) as unknown as typeof fetch;

    const sharedView = mount(
      <AppConnectPauseCard
        agentId="bot-1"
        isLatest
        onSubmitToolOutput={submitShared}
        part={makePausePart()}
        runId="run-1"
      />,
    );
    const sharedContinue = await waitFor(() =>
      sharedView.getByRole("button", { name: "Continue" }),
    );
    fireEvent.click(sharedContinue);
    await waitFor(() => {
      expect(submitShared).toHaveBeenCalledWith({
        runId: "run-1",
        toolCallId: "tc-app-connect-1",
        output: { intent: "check", app: "composio-github" },
      });
    });
    cleanup();

    // 3. owner-held reconnect -> Continue submits { intent: "check", app }
    const submitOwnerReconnect = mock(async () => ({ ok: true as const }));
    const ownerReconnectAccess = appAccess({
      key: "composio-github",
      displayName: "GitHub",
      state: "reconnect",
      accountHolder: "owner",
    });

    global.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/apps/")) return botAppResponse(ownerReconnectAccess);
      if (url.includes("/api/me"))
        return Response.json({ user: { id: "u-1", role: "member" } });
      if (url.includes("/api/capabilities"))
        return Response.json({ edition: "team" });
      return Response.json({});
    }) as unknown as typeof fetch;

    const ownerView = mount(
      <AppConnectPauseCard
        agentId="bot-1"
        isLatest
        onSubmitToolOutput={submitOwnerReconnect}
        part={makePausePart()}
        runId="run-1"
      />,
    );
    const ownerContinue = await waitFor(() =>
      ownerView.getByRole("button", { name: "Continue" }),
    );
    fireEvent.click(ownerContinue);
    await waitFor(() => {
      expect(submitOwnerReconnect).toHaveBeenCalledWith({
        runId: "run-1",
        toolCallId: "tc-app-connect-1",
        output: { intent: "check", app: "composio-github" },
      });
    });
    cleanup();
  });

  test("non-admin Request access immediately submits { intent: 'requested', app }", async () => {
    const submit = mock(async () => ({ ok: true as const }));
    const notGranted = appAccess({
      key: "composio-github",
      displayName: "GitHub",
      state: "not_granted",
      granted: false,
      requestKind: "grant",
      request: null,
    });

    global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/app-access-requests") && init?.method === "POST") {
        return Response.json(
          {
            appAccessRequest: {
              id: "req-1",
              appId: "composio-github",
              appTitle: "GitHub",
              kind: "grant",
              status: "pending",
              botId: "bot-1",
              botName: "Assistant",
              requestedBy: "u-1",
              requesterEmail: "u@example.com",
              requesterName: "Alice",
              createdAt: "2026-12-22T00:00:00.000Z",
              resolvedAt: null,
              resolvedBy: null,
            },
          },
          { status: 201 },
        );
      }
      if (url.includes("/apps/")) return botAppResponse(notGranted);
      if (url.includes("/api/me"))
        return Response.json({ user: { id: "u-1", role: "member" } });
      if (url.includes("/api/capabilities"))
        return Response.json({ edition: "team" });
      return Response.json({});
    }) as unknown as typeof fetch;

    const view = mount(
      <AppConnectPauseCard
        agentId="bot-1"
        isLatest
        onSubmitToolOutput={submit}
        part={makePausePart()}
        runId="run-1"
      />,
    );

    const requestBtn = await waitFor(() =>
      view.getByRole("button", { name: /Request access to GitHub/i }),
    );
    fireEvent.click(requestBtn);

    await waitFor(() => {
      expect(submit).toHaveBeenCalledTimes(1);
    });
    expect(submit).toHaveBeenCalledWith({
      runId: "run-1",
      toolCallId: "tc-app-connect-1",
      output: { intent: "requested", app: "composio-github" },
    });
  });

  test("renders settled terminal states and never folds request_app_connect, show_app_access, or [connect-app] refusals", async () => {
    expect(
      isFoldableToolPart({
        type: `tool-${REQUEST_APP_CONNECT_TOOL}`,
        toolCallId: "tc-1",
        state: "input-available",
      }),
    ).toBe(false);
    expect(
      isFoldableToolPart({
        type: `tool-${SHOW_APP_ACCESS_TOOL}`,
        toolCallId: "tc-2",
        state: "output-available",
      }),
    ).toBe(false);
    expect(
      isFoldableToolPart({
        type: "tool-mcp__composio-github__GITHUB_LIST_ISSUES",
        toolCallId: "tc-3",
        state: "output-available",
        output: `Refused. ${connectAppRefusal({
          serverId: "composio-github",
          title: "GitHub",
          message: "Connect GitHub first.",
        })}`,
      }),
    ).toBe(false);
    // M4: safeParseJson wraps non-JSON tool outputs as { raw: "..." }
    expect(
      isFoldableToolPart({
        type: "tool-mcp__composio-github__GITHUB_LIST_ISSUES",
        toolCallId: "tc-4",
        state: "output-available",
        output: {
          raw: `Refused. ${connectAppRefusal({
            serverId: "composio-github",
            title: "GitHub",
            message: "Connect GitHub first.",
          })}`,
        },
      }),
    ).toBe(false);

    global.fetch = (async () =>
      botAppResponse(
        appAccess({
          key: "composio-github",
          displayName: "GitHub",
          state: "ready",
        }),
      )) as unknown as typeof fetch;

    // M4: ToolPartRenderer unwraps { raw: "..." } and renders AppAccessCard
    const rawWrappedView = mount(
      <ToolPartRenderer
        agentId="bot-1"
        part={{
          type: `tool-${SHOW_APP_ACCESS_TOOL}`,
          toolCallId: "tc-raw-1",
          state: "output-available",
          input: { app: "composio-github" },
          output: {
            raw: connectAppRefusal({
              serverId: "composio-github",
              title: "GitHub",
              agentId: "bot-1",
              reason: "access",
              blocked: false,
              message: "GitHub is ready.",
            }),
          },
        }}
      />,
    );
    await waitFor(() => {
      expect(
        rawWrappedView.container.querySelector(
          '[data-app-access="composio-github"]',
        ),
      ).toBeTruthy();
    });
    cleanup();

    const connectedView = mount(
      <ToolPartRenderer
        agentId="bot-1"
        part={{
          type: `tool-${REQUEST_APP_CONNECT_TOOL}`,
          toolCallId: "tc-done-1",
          state: "output-available",
          input: { app: "composio-github", reason: "Read PRs" },
          output: {
            status: "connected",
            app: "composio-github",
            serverId: "composio-github",
          },
        }}
      />,
    );
    await waitFor(() => {
      expect(connectedView.getByText("Connected GitHub")).toBeTruthy();
    });
    cleanup();

    const cancelledView = mount(
      <ToolPartRenderer
        agentId="bot-1"
        part={{
          type: `tool-${REQUEST_APP_CONNECT_TOOL}`,
          toolCallId: "tc-done-2",
          state: "output-available",
          input: { app: "composio-github", reason: "Read PRs" },
          output: { status: "cancelled", app: "composio-github" },
        }}
      />,
    );
    await waitFor(() => {
      expect(
        cancelledView.getByText("Cancelled connecting GitHub"),
      ).toBeTruthy();
    });
    cleanup();

    // Ensure BroadcastChannel constant is used consistently
    expect(APP_CONNECT_CHANNEL).toBe("supabots-app-connect");

    // M7: non-brokered OAuth return handoff ignores revoked or missing rows
    expect(shouldCompleteOAuthChatHandoff(false, undefined)).toBe(false);
    expect(shouldCompleteOAuthChatHandoff(false, { revoked: true })).toBe(
      false,
    );
    expect(shouldCompleteOAuthChatHandoff(true, { revoked: false })).toBe(
      false,
    );
    expect(shouldCompleteOAuthChatHandoff(false, { revoked: false })).toBe(
      true,
    );
  });

  test("opens a centered desktop popup with returnTo=popup and wakes up immediately on same-origin postMessage (ignoring cross-origin)", async () => {
    const submit = mock(async () => ({ ok: true as const }));
    let confirmCalls = 0;
    let connectBody: unknown = null;
    const openedPopups: Array<{
      url?: string;
      target?: string;
      features?: string;
      replacedWith?: string;
    }> = [];
    const originalOpen = window.open;
    window.open = ((url?: string, target?: string, features?: string) => {
      const record = {
        url,
        target,
        features,
        replacedWith: undefined as string | undefined,
      };
      openedPopups.push(record);
      return {
        closed: false,
        opener: window,
        close: () => {},
        location: {
          replace: (next: string) => {
            record.replacedWith = next;
          },
        },
      } as unknown as Window;
    }) as typeof window.open;

    const live = appAccess({
      key: "composio-github",
      displayName: "GitHub",
      source: "directory",
      connect: "consent",
      state: "not_connected",
    });

    global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/connections/composio-github/connect")) {
        connectBody = init?.body ? JSON.parse(String(init.body)) : null;
        return Response.json({
          next: "consent",
          authorizationUrl: "https://connect.composio.dev/link/gh-1",
        });
      }
      if (url.includes("/confirm")) {
        confirmCalls += 1;
        return Response.json({ connected: false });
      }
      if (url.includes("/apps/")) return botAppResponse(live);
      if (url.includes("/api/me"))
        return Response.json({ user: { id: "u-1", role: "member" } });
      if (url.includes("/api/capabilities"))
        return Response.json({ edition: "team" });
      return Response.json({});
    }) as unknown as typeof fetch;

    try {
      const view = mount(
        <AppConnectPauseCard
          agentId="bot-1"
          isLatest
          onSubmitToolOutput={submit}
          part={makePausePart()}
          runId="run-1"
        />,
      );

      const connectBtn = await waitFor(() =>
        view.getByRole("button", { name: /Connect GitHub/i }),
      );
      fireEvent.click(connectBtn);

      await waitFor(() => {
        expect(openedPopups).toHaveLength(1);
        expect(openedPopups[0]?.features).toContain("popup=yes");
        expect(openedPopups[0]?.features).toContain("width=540");
        expect(openedPopups[0]?.features).toContain("height=680");
        expect(openedPopups[0]?.replacedWith).toBe(
          "https://connect.composio.dev/link/gh-1",
        );
      });
      expect(connectBody).toEqual({ returnTo: "popup" });

      // Cross-origin postMessage MUST be ignored.
      await act(async () => {
        window.dispatchEvent(
          new MessageEvent("message", {
            origin: "https://evil.example",
            data: {
              type: OAUTH_COMPLETE_MESSAGE_TYPE,
              appId: "composio-github",
              status: "connected",
            },
          }),
        );
      });
      expect(confirmCalls).toBe(0);

      // Same-origin postMessage wakes up and triggers brokered confirm immediately.
      await act(async () => {
        window.dispatchEvent(
          new MessageEvent("message", {
            origin: window.location.origin,
            data: {
              type: OAUTH_COMPLETE_MESSAGE_TYPE,
              appId: "composio-github",
              status: "connected",
            },
          }),
        );
      });
      await waitFor(() => {
        expect(confirmCalls).toBe(1);
      });
    } finally {
      window.open = originalOpen;
    }
  });
});
