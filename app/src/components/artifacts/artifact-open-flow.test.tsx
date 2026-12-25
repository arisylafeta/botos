import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { MotionConfig } from "motion/react";
import { botThreadKey } from "@/lib/copilot/bot-thread";
import { Route as BotRoute } from "@/routes/_authed/_app/bot";
import { Route as ChannelRoute } from "@/routes/_authed/_app/channel/$channelId";

const AGENT_ID = "agent_54d84852-0d24-438f-ac6f-c02090a28f9e";
const CHANNEL_ID = "channel_1a6d46ae-967d-4911-a711-1f9b96b98782";
const THREAD_ID = "55569917-dab5-87c0-aa40-d5f2b8928edf";
const ARTIFACT_ID = "art_98871a6ee0814e03b130c3831fce64c1";
const USER_ID = "PoryWrJjWUhPUqdsQFo3D0csrW0yriBO";
const SIGNED_FRAME_URL = `/api/artifacts/${ARTIFACT_ID}/frame/1?sig=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef&exp=9999999999&ch=nonce_stoki_1&uid=${USER_ID}&org=default`;

const ARTIFACT_SUMMARY = {
  id: ARTIFACT_ID,
  organizationId: "default",
  ownerUserId: USER_ID,
  originChannelId: CHANNEL_ID,
  originBotId: AGENT_ID,
  kind: "widget",
  title: "Portfolio dashboard",
  icon: null,
  visibility: "private",
  latestVersion: 1,
  stateRevision: 0,
  errorCount: 0,
  archivedAt: null,
  createdAt: "2026-12-22T23:46:07.382Z",
  updatedAt: "2026-12-22T23:46:07.382Z",
};

const ARTIFACT_SNAPSHOT = {
  ...ARTIFACT_SUMMARY,
  version: 1,
  sourceText:
    "<!doctype html><html><body><h1>Portfolio dashboard</h1></body></html>",
  state: {},
  errors: [],
  collections: [],
};

const CONVERSATION_DTO = {
  id: CHANNEL_ID,
  name: "Stoki",
  description: "Private agent channel.",
  threadId: THREAD_ID,
  botIds: [AGENT_ID],
  active: true,
  lastMessageAt: "2026-12-22T23:46:09.784Z",
  work: [],
};

const BOT_DTO = {
  id: AGENT_ID,
  name: "Stoki",
  type: "built_in",
  description: "Portfolio assistant",
  avatarSeed: AGENT_ID,
  visibility: "private",
  mine: true,
  canManage: true,
  systemOwned: false,
  paused: false,
  createdAt: "2026-12-22T23:36:40.253Z",
  updatedAt: "2026-12-22T23:36:40.253Z",
};

const PERSISTED_MESSAGES = [
  {
    id: "msg-user-1",
    threadId: THREAD_ID,
    runId: null,
    seq: 1,
    role: "user",
    parts: [{ type: "text", text: "Build me a portfolio dashboard widget." }],
    createdAt: "2026-12-22T23:45:39.363Z",
  },
  {
    id: "msg-assistant-1",
    threadId: THREAD_ID,
    runId: "run-1",
    seq: 2,
    role: "assistant",
    parts: [
      {
        type: "tool-artifact_create",
        toolCallId: "toolu_01JWHB6AYSAqwMtdvnuoXrdT",
        state: "output-available",
        input: {
          kind: "widget",
          title: "Portfolio dashboard",
          sourceText: ARTIFACT_SNAPSHOT.sourceText,
        },
        output: {
          ok: true,
          artifact: {
            id: ARTIFACT_ID,
            kind: "widget",
            title: "Portfolio dashboard",
            pinned: true,
            version: 1,
            visibility: "private",
            collections: [],
            stateRevision: 0,
          },
        },
      },
      {
        type: "text",
        text: "I built your Portfolio dashboard and pinned it to this conversation.",
      },
    ],
    createdAt: "2026-12-22T23:46:09.705Z",
  },
];

class StubEventSource {
  readonly readyState = 1;
  onopen: ((ev: Event) => unknown) | null = null;
  onmessage: ((ev: MessageEvent) => unknown) | null = null;
  onerror: ((ev: Event) => unknown) | null = null;
  close() {}
}

let originalFetch: typeof globalThis.fetch;
let originalEventSource: typeof globalThis.EventSource | undefined;

beforeAll(() => {
  GlobalRegistrator.register();
  originalFetch = globalThis.fetch;
  originalEventSource = globalThis.EventSource;
  // Stub EventSource & ResizeObserver for Happy DOM test runs.
  globalThis.EventSource = StubEventSource as unknown as typeof EventSource;
  if (typeof globalThis.ResizeObserver === "undefined") {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  }
});

afterAll(() => {
  globalThis.fetch = originalFetch;
  if (originalEventSource) {
    globalThis.EventSource = originalEventSource;
  }
  GlobalRegistrator.unregister();
});

beforeEach(() => {
  window.localStorage.clear();
  window.localStorage.setItem(
    botThreadKey(AGENT_ID),
    JSON.stringify({ channelId: CHANNEL_ID, threadId: THREAD_ID }),
  );
});

afterEach(() => {
  cleanup();
});

function installMockApi(
  recordedRequests: string[],
  options?: {
    pinnedArtifacts?: unknown[];
    workspaceArtifacts?: unknown[];
  },
) {
  const pinnedList = options?.pinnedArtifacts ?? [ARTIFACT_SUMMARY];
  const workspaceList = options?.workspaceArtifacts ?? [ARTIFACT_SUMMARY];
  const jsonResponse = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const rawUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const url = new URL(rawUrl, "http://localhost");
    const method = (init?.method ?? "GET").toUpperCase();
    const key = `${method} ${url.pathname}${url.search}`;
    recordedRequests.push(key);

    if (url.pathname === "/api/v2/organizations/default/bots") {
      return jsonResponse({ bots: [BOT_DTO], nextCursor: null });
    }
    if (url.pathname === `/api/v2/organizations/default/bots/${AGENT_ID}`) {
      return jsonResponse({ bot: BOT_DTO });
    }
    if (
      url.pathname ===
      `/api/v2/organizations/default/conversations/${CHANNEL_ID}`
    ) {
      return jsonResponse({ conversation: CONVERSATION_DTO });
    }
    if (url.pathname === "/api/v2/organizations/default/conversations") {
      return jsonResponse({
        conversations: [CONVERSATION_DTO],
        nextCursor: null,
      });
    }
    if (url.pathname === "/api/v2/organizations/default/people/me") {
      return jsonResponse({
        person: {
          id: USER_ID,
          name: "Ari",
          email: "ari@example.com",
          role: "admin",
        },
        openbotVersion: "v1.1.0",
      });
    }
    if (url.pathname === "/api/v2/organizations/default/deployment") {
      return jsonResponse({
        generativeUi: true,
        selfHostBanner: false,
        localEvaluation: false,
        edition: "personal",
        authProviders: [],
        ssoConfigured: false,
        ssoRequired: false,
      });
    }
    if (url.pathname === `/api/chat/${THREAD_ID}/messages`) {
      return jsonResponse({ messages: PERSISTED_MESSAGES, activeRun: null });
    }
    if (url.pathname === "/api/artifacts" && method === "GET") {
      if (url.searchParams.has("channelId")) {
        return jsonResponse({ artifacts: pinnedList });
      }
      return jsonResponse({ artifacts: workspaceList });
    }
    if (url.pathname === `/api/artifacts/${ARTIFACT_ID}` && method === "GET") {
      return jsonResponse({ artifact: ARTIFACT_SNAPSHOT });
    }
    if (
      url.pathname === `/api/artifacts/${ARTIFACT_ID}/frame-url` &&
      method === "POST"
    ) {
      return jsonResponse({
        url: SIGNED_FRAME_URL,
        nonce: "nonce_stoki_1",
        expiresAt: "2099-01-01T00:00:00.000Z",
        version: 1,
      });
    }
    if (
      url.pathname.endsWith("/voice-sessions") ||
      url.pathname.endsWith("/tasks") ||
      url.pathname.endsWith("/approvals") ||
      url.pathname.endsWith("/allowances")
    ) {
      return jsonResponse({
        sessions: [],
        tasks: [],
        approvals: [],
        allowances: [],
        nextCursor: null,
      });
    }
    if (url.pathname.endsWith("/models")) {
      return jsonResponse({ models: [], defaultModel: null });
    }
    if (url.pathname.endsWith("/model-catalogue")) {
      return jsonResponse({
        models: [],
        default: null,
        choosable: false,
      });
    }
    if (
      url.pathname.endsWith("/signal-busy") ||
      url.pathname.endsWith("/read")
    ) {
      return new Response(null, { status: 204 });
    }
    return jsonResponse({});
  }) as unknown as typeof globalThis.fetch;
}

function buildTestRouter(initialEntry: string) {
  const rootRoute = createRootRoute({
    component: () => <Outlet />,
  });

  const botRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/bot",
    validateSearch: BotRoute.options.validateSearch,
    component: BotRoute.options.component,
  });

  const channelRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/channel/$channelId",
    validateSearch: ChannelRoute.options.validateSearch,
    component: ChannelRoute.options.component,
  });

  const routeTree = rootRoute.addChildren([botRoute, channelRoute]);
  return createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [initialEntry] }),
  });
}

describe("Artifact opening flow on /bot and /channel/$channelId", () => {
  test("/bot validateSearch accepts and normalizes the artifact search parameter", () => {
    const validate = BotRoute.options.validateSearch;
    expect(typeof validate).toBe("function");
    if (typeof validate !== "function") return;
    expect(validate({ agent: AGENT_ID, artifact: ARTIFACT_ID })).toEqual({
      agent: AGENT_ID,
      artifact: ARTIFACT_ID,
    });
    expect(validate({ agent: AGENT_ID, artifact: "   ", watch: true })).toEqual(
      {
        agent: AGENT_ID,
        watch: true,
      },
    );
    expect(validate({ agent: AGENT_ID, pane: "artifacts" })).toEqual({
      agent: AGENT_ID,
      pane: "artifacts",
    });
    expect(validate({ agent: AGENT_ID, pane: "other" })).toEqual({
      agent: AGENT_ID,
    });
  });

  test("/bot renders Open in Artifact Pane, opens ArtifactPane on click, mints signed frame URL, and mounts sandboxed iframe", async () => {
    const requests: string[] = [];
    installMockApi(requests);

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const router = buildTestRouter(`/bot?agent=${AGENT_ID}`);

    const view = render(
      <MotionConfig reducedMotion="always">
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </MotionConfig>,
    );

    const openBtn = await waitFor(() => {
      const card = view.container.querySelector(
        '[data-slot="artifact-create-card"]',
      );
      if (!card) throw new Error("artifact-create-card not mounted");
      const btn = card.querySelector("button");
      if (!btn) throw new Error("Open button not mounted");
      return btn;
    });
    // Pinned artifact badge is also present in the /bot header.
    await waitFor(() => {
      expect(
        view.getByRole("button", { name: /Open Artifact Pane \(1\)/i }),
      ).toBeDefined();
    });

    fireEvent.click(openBtn);

    await waitFor(() => {
      expect(
        (router.state.location.search as { artifact?: string }).artifact,
      ).toBe(ARTIFACT_ID);
    });

    const iframe = await waitFor(() => {
      const el = document.querySelector<HTMLIFrameElement>(
        `iframe[data-artifact-id="${ARTIFACT_ID}"]`,
      );
      expect(el).not.toBeNull();
      return el as HTMLIFrameElement;
    });

    expect(iframe.getAttribute("src")).toBe(SIGNED_FRAME_URL);
    expect(iframe.getAttribute("sandbox")).toBe("allow-scripts allow-modals");
    expect(
      requests.some((req) =>
        req.startsWith(`POST /api/artifacts/${ARTIFACT_ID}/frame-url`),
      ),
    ).toBe(true);
  });

  test("/channel/$channelId opens ArtifactPane and mounts sandboxed iframe when clicking Open in Artifact Pane", async () => {
    const requests: string[] = [];
    installMockApi(requests);

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const router = buildTestRouter(`/channel/${CHANNEL_ID}`);

    const view = render(
      <MotionConfig reducedMotion="always">
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </MotionConfig>,
    );

    const openBtn = await waitFor(() => {
      const card = view.container.querySelector(
        '[data-slot="artifact-create-card"]',
      );
      if (!card) throw new Error("artifact-create-card not mounted");
      const btn = card.querySelector("button");
      if (!btn) throw new Error("Open button not mounted");
      return btn;
    });
    fireEvent.click(openBtn);

    await waitFor(() => {
      expect(
        (router.state.location.search as { artifact?: string }).artifact,
      ).toBe(ARTIFACT_ID);
    });

    const iframe = await waitFor(() => {
      const el = document.querySelector<HTMLIFrameElement>(
        `iframe[data-artifact-id="${ARTIFACT_ID}"]`,
      );
      expect(el).not.toBeNull();
      return el as HTMLIFrameElement;
    });

    expect(iframe.getAttribute("src")).toBe(SIGNED_FRAME_URL);
    expect(iframe.getAttribute("sandbox")).toBe("allow-scripts allow-modals");
    expect(
      requests.some((req) =>
        req.startsWith(`POST /api/artifacts/${ARTIFACT_ID}/frame-url`),
      ),
    ).toBe(true);
  });

  test("/channel/$channelId opens Empty Launcher (pane=artifacts) instead of Browser when 0 artifacts are pinned, and slides from right on phone", async () => {
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query === "(max-width: 639px)",
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;

    try {
      const requests: string[] = [];
      installMockApi(requests, {
        pinnedArtifacts: [],
        workspaceArtifacts: [ARTIFACT_SUMMARY],
      });

      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const router = buildTestRouter(`/channel/${CHANNEL_ID}`);

      const view = render(
        <MotionConfig reducedMotion="always">
          <QueryClientProvider client={queryClient}>
            <RouterProvider router={router} />
          </QueryClientProvider>
        </MotionConfig>,
      );

      const paneBtn = await waitFor(() =>
        view.getByRole("button", { name: /^Open Artifact Pane$/i }),
      );
      fireEvent.click(paneBtn);

      await waitFor(() => {
        const search = router.state.location.search as {
          pane?: string;
          watch?: boolean;
        };
        expect(search.pane).toBe("artifacts");
        expect(search.watch).toBeUndefined();
      });

      const launcher = await waitFor(() => {
        const el = document.querySelector(
          '[data-slot="artifact-pane-launcher"]',
        );
        expect(el).not.toBeNull();
        return el as HTMLElement;
      });

      // On phone (< 640px), the Artifact Pane sheet slides in from the right, not the bottom.
      const sheetContent = document.querySelector(
        '[data-slot="sheet-content"]',
      );
      expect(sheetContent?.getAttribute("data-side")).toBe("right");
      expect(document.querySelector('[data-slot="sheet-grabber"]')).toBeNull();

      // Saved artifact is listed in the launcher; clicking it opens the artifact immediately.
      await waitFor(() => {
        expect(launcher.textContent).toContain("Portfolio dashboard");
      });
      fireEvent.click(
        view.getByRole("button", { name: /Portfolio dashboard/i }),
      );

      await waitFor(() => {
        const search = router.state.location.search as {
          artifact?: string;
          pane?: string;
        };
        expect(search.artifact).toBe(ARTIFACT_ID);
        expect(search.pane).toBeUndefined();
      });
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });
});
