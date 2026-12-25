import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import type {
  ArtifactSnapshot,
  ArtifactSummary,
  ArtifactVisibility,
} from "@/lib/artifacts";
import {
  ArtifactPane,
  type ArtifactPaneActiveTab,
  clearArtifactPaneTabCache,
  MAX_KEPT_ALIVE_ARTIFACTS,
  TAB_LONG_PRESS_MS,
} from "./artifact-pane";
import {
  buildDownloadFilename,
  decodeTextDataUrl,
  resolveDownloadAction,
  resolveSafePdfDownloadUrl,
} from "./renderers/artifact-renderer-host";

const CHANNEL_1 = "chan_pane_1";
const CHANNEL_2 = "chan_pane_2";
const OWNER_ID = "user_owner_1";
const VIEWER_ID = "user_viewer_2";

function makeSummary(
  overrides: Partial<ArtifactSummary> & { id: string; title: string },
): ArtifactSummary {
  return {
    organizationId: "default",
    ownerUserId: OWNER_ID,
    originChannelId: CHANNEL_1,
    originBotId: null,
    kind: "widget",
    icon: "chart-line",
    visibility: "private",
    latestVersion: 1,
    stateRevision: 0,
    errorCount: 0,
    archivedAt: null,
    createdAt: "2026-12-23T00:00:00.000Z",
    updatedAt: "2026-12-23T00:00:00.000Z",
    ...overrides,
  };
}

function makeSnapshot(
  summary: ArtifactSummary,
  version = summary.latestVersion,
  sourceTextOverride?: string,
): ArtifactSnapshot {
  return {
    ...summary,
    version,
    sourceText:
      sourceTextOverride ??
      `<!doctype html><html><body><h1>${summary.title} v${version}</h1></body></html>`,
    state: {},
    errors: [],
    collections: [],
  };
}

class StubEventSource {
  readonly readyState = 1;
  onopen: ((ev: Event) => unknown) | null = null;
  onmessage: ((ev: MessageEvent) => unknown) | null = null;
  onerror: ((ev: Event) => unknown) | null = null;
  close() {}
}

class StubWebSocket {
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  readyState = StubWebSocket.OPEN;
  binaryType = "blob";
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  constructor() {
    queueMicrotask(() => this.onopen?.());
  }
  send() {}
  close() {
    this.readyState = StubWebSocket.CLOSED;
  }
}

let originalFetch: typeof globalThis.fetch;
let originalEventSource: typeof globalThis.EventSource | undefined;
let originalWebSocket: typeof globalThis.WebSocket | undefined;

beforeAll(() => {
  GlobalRegistrator.register();
  originalFetch = globalThis.fetch;
  originalEventSource = globalThis.EventSource;
  originalWebSocket = globalThis.WebSocket;
  globalThis.EventSource = StubEventSource as unknown as typeof EventSource;
  globalThis.WebSocket = StubWebSocket as unknown as typeof WebSocket;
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
  if (originalWebSocket) {
    globalThis.WebSocket = originalWebSocket;
  }
  GlobalRegistrator.unregister();
});

afterEach(() => {
  clearArtifactPaneTabCache();
  cleanup();
});

type MockApiState = {
  mintCalls: Array<{ artifactId: string; version?: number }>;
  patchCalls: Array<{ artifactId: string; visibility?: ArtifactVisibility }>;
  unpinCalls: Array<{ artifactId: string; channelId: string }>;
};

function installMockApi(options: {
  artifacts: ArtifactSummary[];
  currentUserId?: string;
  sourceTextById?: Record<string, string>;
}): MockApiState {
  const byId = new Map(options.artifacts.map((item) => [item.id, { ...item }]));
  const state: MockApiState = {
    mintCalls: [],
    patchCalls: [],
    unpinCalls: [],
  };
  let nonceSeq = 0;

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

    if (url.pathname === "/api/v2/organizations/default/people/me") {
      return jsonResponse({
        person: {
          id: options.currentUserId ?? OWNER_ID,
          name: "Ari",
          email: "ari@example.com",
          role: "admin",
        },
        openbotVersion: "v1.1.0",
      });
    }

    const frameMatch = url.pathname.match(
      /^\/api\/artifacts\/([^/]+)\/frame-url$/,
    );
    if (frameMatch && method === "POST") {
      const artifactId = decodeURIComponent(frameMatch[1]!);
      const body = init?.body
        ? (JSON.parse(String(init.body)) as { version?: number })
        : {};
      const item = byId.get(artifactId);
      const version = body.version ?? item?.latestVersion ?? 1;
      nonceSeq += 1;
      const nonce = `nonce_${artifactId}_${nonceSeq}`;
      state.mintCalls.push({ artifactId, version });
      return jsonResponse({
        url: `/api/artifacts/${artifactId}/frame/${version}?sig=test&exp=9999999999&ch=${nonce}`,
        nonce,
        expiresAt: "2099-01-01T00:00:00.000Z",
        version,
      });
    }

    const unpinMatch = url.pathname.match(
      /^\/api\/artifacts\/([^/]+)\/pin\/([^/]+)$/,
    );
    if (unpinMatch && method === "DELETE") {
      const artifactId = decodeURIComponent(unpinMatch[1]!);
      const channelId = decodeURIComponent(unpinMatch[2]!);
      state.unpinCalls.push({ artifactId, channelId });
      return jsonResponse({ channelId, artifactId, unpinned: true });
    }

    if (url.pathname === "/api/artifacts" && method === "GET") {
      return jsonResponse({ artifacts: [...byId.values()] });
    }

    const detailMatch = url.pathname.match(/^\/api\/artifacts\/([^/]+)$/);
    if (detailMatch && method === "GET") {
      const artifactId = decodeURIComponent(detailMatch[1]!);
      const item = byId.get(artifactId);
      if (!item) return jsonResponse({ error: "Not found" }, 404);
      const versionParam = url.searchParams.get("version");
      const version = versionParam
        ? Number.parseInt(versionParam, 10)
        : item.latestVersion;
      return jsonResponse({
        artifact: makeSnapshot(
          item,
          version,
          options.sourceTextById?.[artifactId],
        ),
      });
    }

    if (detailMatch && method === "PATCH") {
      const artifactId = decodeURIComponent(detailMatch[1]!);
      const item = byId.get(artifactId);
      if (!item) return jsonResponse({ error: "Not found" }, 404);
      const body = init?.body
        ? (JSON.parse(String(init.body)) as { visibility?: ArtifactVisibility })
        : {};
      if (body.visibility) {
        item.visibility = body.visibility;
      }
      state.patchCalls.push({ artifactId, visibility: body.visibility });
      return jsonResponse({ artifact: { ...item } });
    }

    return jsonResponse({});
  }) as unknown as typeof globalThis.fetch;

  return state;
}

function StatefulPaneHarness({
  initialChannelId = CHANNEL_1,
  initialPinned,
  initialActiveTab,
  agentId,
  enableLauncherFallback = false,
  onClose = () => {},
}: {
  initialChannelId?: string;
  initialPinned: ArtifactSummary[];
  initialActiveTab: ArtifactPaneActiveTab;
  agentId?: string;
  enableLauncherFallback?: boolean;
  onClose?: () => void;
}) {
  const [channelId, setChannelId] = useState(initialChannelId);
  const [pinned, setPinned] = useState(initialPinned);
  const [activeTab, setActiveTab] =
    useState<ArtifactPaneActiveTab>(initialActiveTab);

  return (
    <div>
      <button
        onClick={() => {
          setChannelId(CHANNEL_2);
          setActiveTab({ kind: "browser" });
        }}
        type="button"
      >
        Switch channel
      </button>
      <button onClick={() => setPinned((prev) => prev.slice(1))} type="button">
        Drop first pin
      </button>
      <ArtifactPane
        activeTab={activeTab}
        agentId={agentId}
        channelId={channelId}
        channelName="Test Bot"
        onClose={onClose}
        onSelectArtifact={(id) =>
          setActiveTab({ kind: "artifact", artifactId: id })
        }
        onSelectBrowser={() => setActiveTab({ kind: "browser" })}
        onSelectLauncher={
          enableLauncherFallback
            ? () => setActiveTab({ kind: "launcher" })
            : undefined
        }
        onSelectTerminal={() => setActiveTab({ kind: "terminal" })}
        pinnedArtifacts={pinned}
      />
    </div>
  );
}

function renderWithQuery(ui: React.ReactNode) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const rootRoute = createRootRoute();
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterContextProvider router={router}>{ui}</RouterContextProvider>
    </QueryClientProvider>,
  );
}

describe("ArtifactPane single-bar tab popover & keep-alive", () => {
  test("removes the second controls bar and keeps a single top tab strip with discoverable hover hint", async () => {
    const artA = makeSummary({
      id: "art_a",
      title: "Portfolio",
      latestVersion: 2,
    });
    installMockApi({ artifacts: [artA] });

    const view = renderWithQuery(
      <StatefulPaneHarness
        initialActiveTab={{ kind: "artifact", artifactId: "art_a" }}
        initialPinned={[artA]}
      />,
    );

    await waitFor(() => {
      expect(
        document.querySelector('iframe[data-artifact-id="art_a"]'),
      ).not.toBeNull();
    });

    // Only one header bar exists; the legacy second toolbar bar is completely gone.
    expect(
      view.container.querySelector('[data-slot="detail-pane-header"]'),
    ).not.toBeNull();
    expect(
      view.container.querySelector('[data-slot="artifact-pane-controls"]'),
    ).toBeNull();

    const tabA = view.getByRole("tab", { name: "Portfolio" });
    expect(tabA.getAttribute("title")).toContain(
      "Double-click or right-click for version, sharing & refresh",
    );

    // Normal single click selects without opening the tab inspector popover.
    fireEvent.click(tabA);
    expect(
      document.querySelector('[data-slot="artifact-tab-inspector"]'),
    ).toBeNull();
  });

  test("double-click, right-click, and 450ms touch long-press open the tab inspector popover with Version, Visibility, Refresh, and Unpin", async () => {
    const artA = makeSummary({
      id: "art_a",
      title: "Metrics",
      latestVersion: 3,
      visibility: "private",
    });
    const api = installMockApi({ artifacts: [artA] });

    const view = renderWithQuery(
      <StatefulPaneHarness
        initialActiveTab={{ kind: "artifact", artifactId: "art_a" }}
        initialPinned={[artA]}
      />,
    );

    await waitFor(() => {
      expect(
        document.querySelector('iframe[data-artifact-id="art_a"]'),
      ).not.toBeNull();
    });

    const tabA = view.getByRole("tab", { name: "Metrics" });

    // 1. Double-click opens the popover.
    fireEvent.doubleClick(tabA);
    const popoverAfterDblClick = await waitFor(() => {
      const el = document.querySelector('[data-slot="artifact-tab-inspector"]');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });

    expect(popoverAfterDblClick.textContent).toContain("v3 · Latest");
    expect(popoverAfterDblClick.textContent).toContain("v2");
    expect(popoverAfterDblClick.textContent).toContain("v1");
    expect(popoverAfterDblClick.textContent).toContain("Private");
    expect(popoverAfterDblClick.textContent).toContain("Refresh widget");
    expect(popoverAfterDblClick.textContent).toContain("Unpin tab");

    // Pick v2 inside the popover → re-mints frame for version 2.
    fireEvent.click(view.getByRole("button", { name: "v2" }));
    await waitFor(() => {
      expect(
        api.mintCalls.some((c) => c.artifactId === "art_a" && c.version === 2),
      ).toBe(true);
    });

    // Toggle visibility Private → Workspace (owner-only button).
    fireEvent.click(
      view.getByRole("button", {
        name: "Visibility: Private. Click to share with workspace.",
      }),
    );
    await waitFor(() => {
      expect(api.patchCalls).toEqual([
        { artifactId: "art_a", visibility: "workspace" },
      ]);
    });

    // Close via Escape.
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    await waitFor(() => {
      expect(
        document.querySelector('[data-slot="artifact-tab-inspector"]'),
      ).toBeNull();
    });

    // 2. Right-click prevents default context menu and opens the popover.
    const contextMenuEvent = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
    });
    const notCancelled = tabA.dispatchEvent(contextMenuEvent);
    expect(notCancelled).toBe(false);

    await waitFor(() => {
      expect(
        document.querySelector('[data-slot="artifact-tab-inspector"]'),
      ).not.toBeNull();
    });

    // Dismiss via Escape before testing touch long-press.
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    await waitFor(() => {
      expect(
        document.querySelector('[data-slot="artifact-tab-inspector"]'),
      ).toBeNull();
    });

    // 3a. Touch drag (>8px horizontal scroll) cancels long-press cleanly.
    fireEvent.pointerDown(tabA, {
      pointerType: "touch",
      button: 0,
      clientX: 20,
      clientY: 20,
    });
    fireEvent.pointerMove(tabA, {
      pointerType: "touch",
      clientX: 40,
      clientY: 20,
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, TAB_LONG_PRESS_MS + 60));
    });
    expect(
      document.querySelector('[data-slot="artifact-tab-inspector"]'),
    ).toBeNull();

    // 3b. Quick touch tap (pointerUp before 450ms) cancels long-press cleanly.
    fireEvent.pointerDown(tabA, {
      pointerType: "touch",
      button: 0,
      clientX: 20,
      clientY: 20,
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 80));
    });
    fireEvent.pointerUp(tabA, { pointerType: "touch" });
    await act(async () => {
      await new Promise((r) => setTimeout(r, TAB_LONG_PRESS_MS + 40));
    });
    expect(
      document.querySelector('[data-slot="artifact-tab-inspector"]'),
    ).toBeNull();

    // 3c. Uninterrupted ~450ms touch hold opens the popover!
    fireEvent.pointerDown(tabA, {
      pointerType: "touch",
      button: 0,
      clientX: 20,
      clientY: 20,
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, TAB_LONG_PRESS_MS + 60));
    });
    await waitFor(() => {
      expect(
        document.querySelector('[data-slot="artifact-tab-inspector"]'),
      ).not.toBeNull();
    });
    fireEvent.pointerUp(tabA, { pointerType: "touch" });
    // Trailing synthetic click after long-press is suppressed and popover stays open.
    fireEvent.click(tabA);
    expect(
      document.querySelector('[data-slot="artifact-tab-inspector"]'),
    ).not.toBeNull();
  });

  test("visibility is read-only inside the popover for non-owners", async () => {
    const artA = makeSummary({
      id: "art_shared",
      title: "Shared Board",
      ownerUserId: OWNER_ID,
      visibility: "workspace",
    });
    installMockApi({ artifacts: [artA], currentUserId: VIEWER_ID });

    const view = renderWithQuery(
      <StatefulPaneHarness
        initialActiveTab={{ kind: "artifact", artifactId: "art_shared" }}
        initialPinned={[artA]}
      />,
    );

    const tab = view.getByRole("tab", { name: "Shared Board" });
    fireEvent.contextMenu(tab);

    await waitFor(() => {
      expect(
        document.querySelector('[data-slot="artifact-visibility-readonly"]'),
      ).not.toBeNull();
    });
    expect(view.queryByRole("button", { name: /Visibility:/i })).toBeNull();
  });

  test("keeps Artifact A mounted across Computer and Artifact B switches (zero second mint), refreshes on demand, and unmounts cleanly on Unpin", async () => {
    const artA = makeSummary({ id: "art_a", title: "Widget A" });
    const artB = makeSummary({ id: "art_b", title: "Widget B" });
    const api = installMockApi({ artifacts: [artA, artB] });

    const view = renderWithQuery(
      <StatefulPaneHarness
        agentId="bot_1"
        initialActiveTab={{ kind: "artifact", artifactId: "art_a" }}
        initialPinned={[artA, artB]}
      />,
    );

    const iframeABefore = await waitFor(() => {
      const el = document.querySelector<HTMLIFrameElement>(
        'iframe[data-artifact-id="art_a"]',
      );
      expect(el).not.toBeNull();
      return el as HTMLIFrameElement;
    });
    const srcABefore = iframeABefore.getAttribute("src");
    expect(api.mintCalls.filter((c) => c.artifactId === "art_a").length).toBe(
      1,
    );

    // Switch Artifact A → Browser → open Terminal via `+` blank tab: A stays mounted (hidden), zero second mint.
    fireEvent.click(view.getByRole("tab", { name: "Browser" }));
    const instanceAWhileComputer = document.querySelector<HTMLElement>(
      '[data-artifact-instance="art_a"]',
    );
    expect(instanceAWhileComputer).not.toBeNull();
    expect(instanceAWhileComputer?.getAttribute("aria-hidden")).toBe("true");
    expect(instanceAWhileComputer?.className).toContain("hidden");

    fireEvent.click(view.getByRole("button", { name: "New tab" }));
    const launcher = await waitFor(() => {
      const el = document.querySelector('[data-slot="artifact-pane-launcher"]');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    const terminalOption = Array.from(launcher.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "Terminal",
    );
    expect(terminalOption).not.toBeUndefined();
    fireEvent.click(terminalOption!);
    expect(view.getByRole("tab", { name: "Terminal" })).not.toBeNull();
    expect(
      document
        .querySelector('[data-artifact-instance="art_a"]')
        ?.getAttribute("aria-hidden"),
    ).toBe("true");

    // Switch Computer → Artifact A: exact same iframe DOM node, still only 1 mint!
    fireEvent.click(view.getByRole("tab", { name: "Widget A" }));
    const iframeAAfterComputer = document.querySelector<HTMLIFrameElement>(
      'iframe[data-artifact-id="art_a"]',
    );
    expect(iframeAAfterComputer).toBe(iframeABefore);
    expect(iframeAAfterComputer?.getAttribute("src")).toBe(srcABefore);
    expect(
      document
        .querySelector('[data-artifact-instance="art_a"]')
        ?.getAttribute("aria-hidden"),
    ).toBe("false");
    expect(api.mintCalls.filter((c) => c.artifactId === "art_a").length).toBe(
      1,
    );

    // Switch Artifact A → Artifact B → back to Artifact A: both stay mounted in isolated instances!
    fireEvent.click(view.getByRole("tab", { name: "Widget B" }));
    const iframeB = await waitFor(() => {
      const el = document.querySelector<HTMLIFrameElement>(
        'iframe[data-artifact-id="art_b"]',
      );
      expect(el).not.toBeNull();
      return el as HTMLIFrameElement;
    });
    expect(api.mintCalls.filter((c) => c.artifactId === "art_b").length).toBe(
      1,
    );
    expect(iframeB.getAttribute("src")).not.toBe(srcABefore);

    fireEvent.click(view.getByRole("tab", { name: "Widget A" }));
    expect(
      document.querySelector<HTMLIFrameElement>(
        'iframe[data-artifact-id="art_a"]',
      ),
    ).toBe(iframeABefore);
    expect(
      document.querySelector<HTMLIFrameElement>(
        'iframe[data-artifact-id="art_b"]',
      ),
    ).toBe(iframeB);
    expect(api.mintCalls.filter((c) => c.artifactId === "art_a").length).toBe(
      1,
    );
    expect(api.mintCalls.filter((c) => c.artifactId === "art_b").length).toBe(
      1,
    );

    // Clicking Refresh widget in Artifact A's popover explicitly re-mints A only!
    fireEvent.contextMenu(view.getByRole("tab", { name: "Widget A" }));
    const refreshBtn = await waitFor(() =>
      view.getByRole("button", { name: "Refresh widget" }),
    );
    fireEvent.click(refreshBtn);

    await waitFor(() => {
      expect(api.mintCalls.filter((c) => c.artifactId === "art_a").length).toBe(
        2,
      );
    });
    const iframeARefreshed = await waitFor(() => {
      const el = document.querySelector<HTMLIFrameElement>(
        'iframe[data-artifact-id="art_a"]',
      );
      expect(el?.getAttribute("src")).not.toBe(srcABefore);
      return el as HTMLIFrameElement;
    });
    expect(iframeARefreshed).not.toBeNull();
    // Widget B remained untouched with zero extra mints!
    expect(api.mintCalls.filter((c) => c.artifactId === "art_b").length).toBe(
      1,
    );

    // Unpinning Artifact A unmounts its instance cleanly and switches to Widget B!
    fireEvent.contextMenu(view.getByRole("tab", { name: "Widget A" }));
    const unpinBtn = await waitFor(() =>
      view.getByRole("button", { name: "Unpin tab" }),
    );
    fireEvent.click(unpinBtn);

    await waitFor(() => {
      expect(api.unpinCalls).toEqual([
        { artifactId: "art_a", channelId: CHANNEL_1 },
      ]);
      expect(
        document.querySelector('[data-artifact-instance="art_a"]'),
      ).toBeNull();
    });
    // Widget B is now active and still mounted without re-minting!
    expect(
      document
        .querySelector('[data-artifact-instance="art_b"]')
        ?.getAttribute("aria-hidden"),
    ).toBe("false");
    expect(api.mintCalls.filter((c) => c.artifactId === "art_b").length).toBe(
      1,
    );
  });

  test("caps keep-alive pool at MAX_KEPT_ALIVE_ARTIFACTS (LRU eviction) and resets when channelId changes", async () => {
    const total = MAX_KEPT_ALIVE_ARTIFACTS + 2;
    const artifacts = Array.from({ length: total }, (_, idx) =>
      makeSummary({ id: `art_${idx + 1}`, title: `Tab ${idx + 1}` }),
    );
    installMockApi({ artifacts });

    const view = renderWithQuery(
      <StatefulPaneHarness
        agentId="bot_1"
        initialActiveTab={{ kind: "artifact", artifactId: "art_1" }}
        initialPinned={artifacts}
      />,
    );

    // Visit tabs 1..8 in order; tabs 1 and 2 (LRU) should be evicted so at most 6 remain mounted.
    for (let i = 1; i <= total; i += 1) {
      fireEvent.click(view.getByRole("tab", { name: `Tab ${i}` }));
      await waitFor(() => {
        expect(
          document.querySelector(`iframe[data-artifact-id="art_${i}"]`),
        ).not.toBeNull();
      });
    }

    const mountedInstances = document.querySelectorAll(
      '[data-slot="artifact-tab-instance"]',
    );
    expect(mountedInstances.length).toBe(MAX_KEPT_ALIVE_ARTIFACTS);
    expect(
      document.querySelector('[data-artifact-instance="art_1"]'),
    ).toBeNull();
    expect(
      document.querySelector('[data-artifact-instance="art_2"]'),
    ).toBeNull();
    expect(
      document.querySelector(`[data-artifact-instance="art_${total}"]`),
    ).not.toBeNull();

    // Switching channelId resets the keep-alive pool immediately.
    fireEvent.click(view.getByRole("button", { name: "Switch channel" }));
    await waitFor(() => {
      expect(
        document.querySelectorAll('[data-slot="artifact-tab-instance"]').length,
      ).toBe(0);
    });
  });

  test("renders Capy-inspired New Tab / Pages launcher with search filtering, quick actions, collapsible Pages & More sections, and empty state", async () => {
    const savedA = makeSummary({
      id: "art_saved_1",
      title: "Q4 Budget",
      kind: "sheet",
      icon: "table",
      latestVersion: 2,
    });
    const savedB = makeSummary({
      id: "art_saved_2",
      title: "Launch Plan",
      kind: "doc",
      icon: "file-text",
      latestVersion: 1,
    });
    installMockApi({ artifacts: [savedA, savedB] });

    const view = renderWithQuery(
      <StatefulPaneHarness
        agentId="bot_1"
        initialActiveTab={{ kind: "launcher" }}
        initialPinned={[]}
      />,
    );

    const launcher = await waitFor(() => {
      const el = document.querySelector('[data-slot="artifact-pane-launcher"]');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });

    // Top header shows the sleek `+ New tab` active tab pill.
    const launcherTabPill = view.container.querySelector(
      '[data-slot="launcher-tab-pill"]',
    );
    expect(launcherTabPill).not.toBeNull();
    const newTab = view.getByRole("tab", { name: "New tab" });
    expect(newTab.getAttribute("aria-selected")).toBe("true");

    // Inline quick-action strip shows Browser, Terminal, Home, Skills, Connections.
    const quickActions = launcher.querySelector(
      '[data-slot="launcher-quick-actions"]',
    );
    expect(quickActions).not.toBeNull();
    expect(quickActions?.textContent).toContain("Browser");
    expect(quickActions?.textContent).toContain("Terminal");
    expect(quickActions?.textContent).toContain("Home");
    expect(quickActions?.textContent).toContain("Skills");
    expect(quickActions?.textContent).toContain("Connections");

    // Pages section shows count + dense rows with kind & version metadata.
    await waitFor(() => {
      expect(
        launcher.querySelector('[data-slot="launcher-pages-count"]')
          ?.textContent,
      ).toBe("2");
    });
    expect(launcher.textContent).toContain("Q4 Budget");
    expect(launcher.textContent).toContain("Sheet · v2");
    expect(launcher.textContent).toContain("Launch Plan");
    expect(launcher.textContent).toContain("Doc · v1");

    // More section shows all workspace destinations as links.
    const moreSection = launcher.querySelector(
      '[data-slot="launcher-more-section"]',
    );
    expect(moreSection).not.toBeNull();
    for (const [label, href] of [
      ["Routines", "/routines"],
      ["Skills", "/skills"],
      ["Connections", "/connections"],
      ["Memory", "/memory"],
      ["Voice chats", "/voice-chats"],
    ] as const) {
      const link = Array.from(moreSection?.querySelectorAll("a") ?? []).find(
        (anchor) => anchor.textContent?.includes(label),
      );
      expect(link?.getAttribute("href")).toBe(href);
    }

    // Pressing `/` while focused inside the launcher pane focuses the search input.
    const searchInput = view.getByPlaceholderText(
      "Search pages, tools, and tabs",
    ) as HTMLInputElement;
    launcher.focus();
    fireEvent.keyDown(launcher, { key: "/" });
    expect(document.activeElement).toBe(searchInput);

    // Live search filters both Pages (including count) and More.
    const user = userEvent.setup({ document: globalThis.document });
    await user.type(searchInput, "budget");
    expect(
      launcher.querySelector('[data-slot="launcher-pages-count"]')?.textContent,
    ).toBe("1");
    expect(launcher.textContent).toContain("Q4 Budget");
    expect(launcher.textContent).not.toContain("Launch Plan");
    expect(
      launcher.querySelector('[data-slot="launcher-more-section"]'),
    ).toBeNull();

    // Searching by More label filters More and shows empty-match copy in Pages.
    await user.clear(searchInput);
    await user.type(searchInput, "voice");
    expect(
      launcher.querySelector('[data-slot="launcher-pages-count"]')?.textContent,
    ).toBe("0");
    expect(launcher.textContent).toContain("No matching pages.");
    const filteredMore = launcher.querySelector(
      '[data-slot="launcher-more-section"]',
    );
    expect(filteredMore?.textContent).toContain("Voice chats");
    expect(filteredMore?.textContent).not.toContain("Routines");

    // Clearing search restores both lists; Pages & More sections collapse cleanly.
    fireEvent.click(view.getByRole("button", { name: "Clear search" }));
    expect(
      launcher.querySelector('[data-slot="launcher-pages-count"]')?.textContent,
    ).toBe("2");
    const pagesToggle = launcher.querySelector(
      '[data-slot="launcher-pages-section"] > button',
    ) as HTMLButtonElement;
    expect(pagesToggle).not.toBeNull();
    fireEvent.click(pagesToggle);
    expect(pagesToggle.getAttribute("aria-expanded")).toBe("false");
    expect(launcher.textContent).not.toContain("Q4 Budget");
    fireEvent.click(pagesToggle);
    expect(pagesToggle.getAttribute("aria-expanded")).toBe("true");
    expect(launcher.textContent).toContain("Q4 Budget");

    // Clicking a page row opens it immediately in the pane.
    fireEvent.click(view.getByRole("button", { name: /Q4 Budget/i }));
    await waitFor(() => {
      expect(
        document.querySelector('[data-slot="artifact-pane-launcher"]'),
      ).toBeNull();
      expect(
        document.querySelector('[data-artifact-instance="art_saved_1"]'),
      ).not.toBeNull();
    });

    view.unmount();

    // Clicking Browser / Terminal quick actions opens those tabs.
    installMockApi({ artifacts: [] });
    const computerView = renderWithQuery(
      <StatefulPaneHarness
        agentId="bot_1"
        initialActiveTab={{ kind: "launcher" }}
        initialPinned={[]}
      />,
    );
    const computerLauncher = await waitFor(() => {
      const el = document.querySelector('[data-slot="artifact-pane-launcher"]');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    const terminalQuickBtn = Array.from(
      computerLauncher.querySelectorAll("button"),
    ).find((btn) => btn.textContent?.trim() === "Terminal");
    expect(terminalQuickBtn).not.toBeUndefined();
    fireEvent.click(terminalQuickBtn!);
    await waitFor(() => {
      expect(
        computerView
          .getByRole("tab", { name: "Terminal" })
          .getAttribute("aria-selected"),
      ).toBe("true");
    });
    computerView.unmount();

    // When no pages exist and no agentId is present, hides Browser/Terminal and shows calm empty state.
    clearArtifactPaneTabCache();
    installMockApi({ artifacts: [] });
    const emptyView = renderWithQuery(
      <StatefulPaneHarness
        initialActiveTab={{ kind: "launcher" }}
        initialPinned={[]}
      />,
    );
    const emptyLauncher = await waitFor(() => {
      const el = document.querySelector('[data-slot="artifact-pane-launcher"]');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    expect(emptyLauncher.textContent).not.toContain("Browser");
    expect(emptyLauncher.textContent).not.toContain("Terminal");
    const emptyQuickActions = emptyLauncher.querySelector(
      '[data-slot="launcher-quick-actions"]',
    );
    expect(emptyQuickActions?.textContent).toContain("Home");
    expect(emptyQuickActions?.textContent).toContain("Skills");
    expect(emptyQuickActions?.textContent).toContain("Connections");
    expect(emptyQuickActions?.textContent).toContain("Routines");
    await waitFor(() => {
      expect(emptyLauncher.textContent).toContain(
        "No pages yet — ask a Bot to create a doc, sheet, CRM, or dashboard.",
      );
    });
    emptyView.unmount();
  });

  test("surfaces an error alert with Retry in Empty Launcher when /api/artifacts fails", async () => {
    const savedA = makeSummary({
      id: "art_retry_1",
      title: "Recovered Report",
    });
    let failNext = true;
    installMockApi({ artifacts: [savedA] });
    const baseFetch = globalThis.fetch;
    globalThis.fetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      const rawUrl =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      const url = new URL(rawUrl, "http://localhost");
      if (url.pathname === "/api/artifacts" && failNext) {
        failNext = false;
        return new Response(JSON.stringify({ error: "Server error" }), {
          status: 500,
          headers: { "content-type": "application/json" },
        });
      }
      return baseFetch(input, init);
    }) as unknown as typeof globalThis.fetch;

    const view = renderWithQuery(
      <StatefulPaneHarness
        agentId="bot_1"
        initialActiveTab={{ kind: "launcher" }}
        initialPinned={[]}
      />,
    );

    const alert = await waitFor(() => view.getByRole("alert"));
    expect(alert.textContent).toContain("Couldn't load pages.");
    expect(view.container.textContent).not.toContain("No pages yet");

    fireEvent.click(view.getByRole("button", { name: "Retry" }));
    await waitFor(() => {
      expect(view.container.textContent).toContain("Recovered Report");
    });
    expect(view.queryByRole("alert")).toBeNull();
  });

  test("renders kind='doc' as rich Markdown by default and toggles cleanly to Source view", async () => {
    const docArtifact = makeSummary({
      id: "art_doc_1",
      title: "AI Portfolio Research",
      kind: "doc",
      icon: "file-text",
    });
    const markdownSource =
      "# AI Portfolio Research\n\nQuarterly revenue grew **24%** year-over-year.";
    installMockApi({
      artifacts: [docArtifact],
      sourceTextById: { art_doc_1: markdownSource },
    });

    const view = renderWithQuery(
      <StatefulPaneHarness
        initialActiveTab={{ kind: "artifact", artifactId: "art_doc_1" }}
        initialPinned={[docArtifact]}
      />,
    );

    const host = await waitFor(() => {
      const el = document.querySelector('[data-slot="artifact-renderer-host"]');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });

    expect(host.getAttribute("data-format")).toBe("markdown");
    expect(host.getAttribute("data-view-mode")).toBe("preview");
    expect(
      host.querySelector('[data-slot="artifact-format-badge"]')?.textContent,
    ).toBe("Document");
    expect(
      host.querySelector('[data-slot="artifact-source-preview"]'),
    ).toBeNull();
    expect(host.textContent).toContain("AI Portfolio Research");

    // Switching to Source renders raw monospace markdown inside artifact-source-preview.
    fireEvent.click(view.getByRole("button", { name: "Source" }));
    const sourcePreview = await waitFor(() => {
      const el = host.querySelector('[data-slot="artifact-source-preview"]');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    expect(host.getAttribute("data-view-mode")).toBe("source");
    expect(sourcePreview.textContent).toBe(markdownSource);

    // Switching back to Preview restores the rich Markdown renderer.
    fireEvent.click(view.getByRole("button", { name: "Preview" }));
    await waitFor(() => {
      expect(host.getAttribute("data-view-mode")).toBe("preview");
      expect(
        host.querySelector('[data-slot="artifact-source-preview"]'),
      ).toBeNull();
    });
  });

  test("hover unpin button on an artifact tab unpins cleanly without nested buttons and switches active tab to next pinned artifact", async () => {
    const artA = makeSummary({ id: "art_a", title: "Widget A" });
    const artB = makeSummary({ id: "art_b", title: "Widget B" });
    const api = installMockApi({ artifacts: [artA, artB] });

    const view = renderWithQuery(
      <StatefulPaneHarness
        agentId="bot_1"
        initialActiveTab={{ kind: "artifact", artifactId: "art_a" }}
        initialPinned={[artA, artB]}
      />,
    );

    await waitFor(() => {
      expect(
        document.querySelector('iframe[data-artifact-id="art_a"]'),
      ).not.toBeNull();
    });

    const unpinA = view.getByRole("button", { name: "Unpin Widget A" });
    const unpinB = view.getByRole("button", { name: "Unpin Widget B" });
    // Unpin button is a sibling inside the pill wrapper, never nested inside the tab button.
    expect(unpinA.closest('[role="tab"]')).toBeNull();
    // Touch ergonomics: active tab keeps 44px expanded hit area, unselected tabs hide unpin on touch.
    expect(unpinA.className).toContain("[@media(hover:none)]:opacity-70");
    expect(unpinA.className).toContain("max-md:after:-inset-2.5");
    expect(unpinB.className).toContain("[@media(hover:none)]:hidden");

    fireEvent.click(unpinA);

    await waitFor(() => {
      expect(api.unpinCalls).toEqual([
        { artifactId: "art_a", channelId: CHANNEL_1 },
      ]);
      expect(
        document.querySelector('[data-artifact-instance="art_a"]'),
      ).toBeNull();
      expect(
        document
          .querySelector('[data-artifact-instance="art_b"]')
          ?.getAttribute("aria-hidden"),
      ).toBe("false");
    });
  });

  test("sanitizes download filenames to safe allowlisted extensions, decodes text data URLs, and validates PDF URLs", async () => {
    expect(buildDownloadFilename("script.sh", "source")).toBe("script.txt");
    expect(buildDownloadFilename("malware.exe", "markdown")).toBe("malware.md");
    expect(buildDownloadFilename("vector.svg", "html")).toBe("vector.html");
    expect(buildDownloadFilename("report.pdf", "pdf")).toBe("report.pdf");
    expect(buildDownloadFilename("app.tsx", "source")).toBe("app.tsx");
    expect(buildDownloadFilename("schema.sql", "source")).toBe("schema.sql");
    expect(buildDownloadFilename("Release Notes v2.0", "markdown")).toBe(
      "Release-Notes-v2.0.md",
    );
    expect(
      buildDownloadFilename(
        "budget",
        "sheet",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      ),
    ).toBe("budget.xlsx");

    // Raw base64 PDF (no data: prefix) decodes to a binary PDF blob.
    const rawPdfSnap = makeSnapshot(
      makeSummary({ id: "art_pdf_raw", title: "Spec.pdf", kind: "doc" }),
      1,
      btoa("%PDF-1.4\n"),
    );
    const rawPdfAction = resolveDownloadAction(rawPdfSnap, "pdf");
    expect(rawPdfAction.kind).toBe("blob");
    if (rawPdfAction.kind === "blob") {
      expect(rawPdfAction.filename).toBe("Spec.pdf");
      expect(rawPdfAction.mime).toBe("application/pdf");
    }

    // URL-only DOCX/PDF opens the safe URL rather than downloading a corrupt text blob.
    const urlDocxSnap: ArtifactSnapshot = {
      ...makeSnapshot(
        makeSummary({
          id: "art_docx_url",
          title: "Contract.docx",
          kind: "doc",
        }),
        1,
        "",
      ),
      state: { url: "/api/files/contract.docx" },
    };
    expect(resolveDownloadAction(urlDocxSnap, "docx")).toEqual({
      kind: "url",
      url: "/api/files/contract.docx",
    });

    // Invalid binary XLSX without valid base64 or URL returns kind: "none" (never text blob).
    const brokenXlsxSnap = makeSnapshot(
      makeSummary({ id: "art_xlsx_bad", title: "broken.xlsx", kind: "sheet" }),
      1,
      "not-valid-base64!!!",
    );
    expect(resolveDownloadAction(brokenXlsxSnap, "sheet")).toEqual({
      kind: "none",
    });

    const encodedMd = `data:text/markdown;base64,${btoa("# Decoded Title\n\nBody text.")}`;
    expect(decodeTextDataUrl(encodedMd)).toBe("# Decoded Title\n\nBody text.");
    expect(decodeTextDataUrl("data:text/html,<h1>Hello%20World</h1>")).toBe(
      "<h1>Hello World</h1>",
    );
    expect(
      decodeTextDataUrl("data:application/pdf;base64,JVBERi0xLjQ="),
    ).toBeNull();

    expect(resolveSafePdfDownloadUrl("https://example.com/doc.pdf")).toBe(
      "https://example.com/doc.pdf",
    );
    expect(resolveSafePdfDownloadUrl("/api/files/doc.pdf")).toBe(
      "/api/files/doc.pdf",
    );
    expect(resolveSafePdfDownloadUrl("/api/../settings")).toBeNull();
    expect(resolveSafePdfDownloadUrl("javascript:alert(1)")).toBeNull();

    const dataUrlDoc = makeSummary({
      id: "art_data_md",
      title: "Encoded Doc",
      kind: "doc",
      icon: "file-text",
    });
    installMockApi({
      artifacts: [dataUrlDoc],
      sourceTextById: { art_data_md: encodedMd },
    });

    renderWithQuery(
      <StatefulPaneHarness
        initialActiveTab={{ kind: "artifact", artifactId: "art_data_md" }}
        initialPinned={[dataUrlDoc]}
      />,
    );

    const host = await waitFor(() => {
      const el = document.querySelector('[data-slot="artifact-renderer-host"]');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    expect(host.textContent).toContain("Decoded Title");
    expect(host.textContent).not.toContain("data:text/markdown;base64,");
  });

  test("hover close button on Browser and Terminal tabs hides them cleanly, switches to next tab or launcher, and + picker restores them", async () => {
    const artA = makeSummary({ id: "art_a", title: "Widget A" });
    installMockApi({ artifacts: [artA] });

    const view = renderWithQuery(
      <StatefulPaneHarness
        agentId="bot_1"
        initialActiveTab={{ kind: "browser" }}
        initialPinned={[artA]}
      />,
    );

    const closeBrowser = view.getByRole("button", { name: "Close Browser" });
    // Close button is a sibling inside the pill wrapper, never nested inside the tab button.
    expect(closeBrowser.closest('[role="tab"]')).toBeNull();
    expect(closeBrowser.className).toContain("[@media(hover:none)]:opacity-70");
    expect(closeBrowser.className).toContain("max-md:after:-inset-2.5");

    // Clicking Close Browser hides the Browser tab and switches cleanly to the next pinned artifact.
    fireEvent.click(closeBrowser);
    await waitFor(() => {
      expect(view.queryByRole("tab", { name: "Browser" })).toBeNull();
      expect(
        document
          .querySelector('[data-artifact-instance="art_a"]')
          ?.getAttribute("aria-hidden"),
      ).toBe("false");
    });

    // Opening a blank tab via `+` and picking Browser restores the Browser tab and makes it active again.
    fireEvent.click(view.getByRole("button", { name: "New tab" }));
    const restoreLauncher = await waitFor(() => {
      const el = document.querySelector('[data-slot="artifact-pane-launcher"]');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    const browserOption = Array.from(
      restoreLauncher.querySelectorAll("button"),
    ).find((btn) => btn.textContent?.trim() === "Browser");
    expect(browserOption).not.toBeUndefined();
    fireEvent.click(browserOption!);
    await waitFor(() => {
      const restoredBrowser = view.getByRole("tab", { name: "Browser" });
      expect(restoredBrowser.getAttribute("aria-selected")).toBe("true");
    });

    // Opening Terminal via `+` blank tab shows a closable Terminal tab; closing it hides Terminal and returns to Browser.
    fireEvent.click(view.getByRole("button", { name: "New tab" }));
    const termLauncher = await waitFor(() => {
      const el = document.querySelector('[data-slot="artifact-pane-launcher"]');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    const terminalOption = Array.from(
      termLauncher.querySelectorAll("button"),
    ).find((btn) => btn.textContent?.trim() === "Terminal");
    expect(terminalOption).not.toBeUndefined();
    fireEvent.click(terminalOption!);
    const closeTerminal = await waitFor(() =>
      view.getByRole("button", { name: "Close Terminal" }),
    );
    expect(closeTerminal.closest('[role="tab"]')).toBeNull();
    // Unselected Browser tab hides its close button on hover:none touch devices.
    expect(
      view.getByRole("button", { name: "Close Browser" }).className,
    ).toContain("[@media(hover:none)]:hidden");

    fireEvent.click(closeTerminal);
    await waitFor(() => {
      expect(view.queryByRole("tab", { name: "Terminal" })).toBeNull();
      expect(
        view
          .getByRole("tab", { name: "Browser" })
          .getAttribute("aria-selected"),
      ).toBe("true");
    });

    view.unmount();

    // When no pinned artifacts exist, closing active Browser falls back to Empty Launcher if provided.
    const launcherView = renderWithQuery(
      <StatefulPaneHarness
        agentId="bot_1"
        enableLauncherFallback
        initialActiveTab={{ kind: "browser" }}
        initialPinned={[]}
      />,
    );
    fireEvent.click(
      launcherView.getByRole("button", { name: "Close Browser" }),
    );
    await waitFor(() => {
      expect(launcherView.queryByRole("tab", { name: "Browser" })).toBeNull();
      expect(
        document.querySelector('[data-slot="artifact-pane-launcher"]'),
      ).not.toBeNull();
    });
    launcherView.unmount();

    // Without onSelectLauncher and with no pinned artifacts, closing active Browser calls onClose.
    let closedCount = 0;
    const closeFallbackView = renderWithQuery(
      <StatefulPaneHarness
        agentId="bot_1"
        initialActiveTab={{ kind: "browser" }}
        initialPinned={[]}
        onClose={() => {
          closedCount += 1;
        }}
      />,
    );
    fireEvent.click(
      closeFallbackView.getByRole("button", { name: "Close Browser" }),
    );
    expect(closedCount).toBe(1);
    closeFallbackView.unmount();
  });

  test("renders docked Activity tray with crisp Activity icon and reduced-motion chevron", async () => {
    installMockApi({ artifacts: [] });

    renderWithQuery(
      <StatefulPaneHarness
        agentId="bot_1"
        initialActiveTab={{ kind: "browser" }}
        initialPinned={[]}
      />,
    );

    const tray = await waitFor(() => {
      const el = document.querySelector('[data-slot="activity-tray"]');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });

    const toggleButton = tray.querySelector("button");
    expect(toggleButton).not.toBeNull();
    expect(toggleButton?.textContent).toContain("Activity");

    const activityIcon = tray.querySelector('[data-slot="activity-tray-icon"]');
    expect(activityIcon).not.toBeNull();
    expect(activityIcon?.tagName.toLowerCase()).toBe("svg");

    const svgs = tray.querySelectorAll("button > svg");
    expect(svgs.length).toBe(2);
    expect(svgs[0]?.getAttribute("class")).toContain(
      "motion-reduce:transition-none",
    );
  });

  test("keeps ArtifactPaneHeader right-side controls minimal and supports optional maximize toggle", () => {
    installMockApi({ artifacts: [] });

    const defaultView = renderWithQuery(
      <ArtifactPane
        activeTab={{ kind: "launcher" }}
        channelId={CHANNEL_1}
        onClose={() => {}}
        onSelectArtifact={() => {}}
        onSelectBrowser={() => {}}
        onSelectTerminal={() => {}}
        pinnedArtifacts={[]}
      />,
    );
    expect(defaultView.getByRole("button", { name: "New tab" })).not.toBeNull();
    expect(
      defaultView.getByRole("button", { name: "Close artifact pane" }),
    ).not.toBeNull();
    expect(
      defaultView.queryByRole("button", {
        name: /Maximize artifact pane|Restore artifact pane/i,
      }),
    ).toBeNull();
    defaultView.unmount();

    let toggleCount = 0;
    const expandView = renderWithQuery(
      <ArtifactPane
        activeTab={{ kind: "launcher" }}
        channelId={CHANNEL_1}
        maximized={false}
        onClose={() => {}}
        onSelectArtifact={() => {}}
        onSelectBrowser={() => {}}
        onSelectTerminal={() => {}}
        onToggleMaximize={() => {
          toggleCount += 1;
        }}
        pinnedArtifacts={[]}
      />,
    );
    const maxButton = expandView.getByRole("button", {
      name: "Maximize artifact pane",
    });
    expect(maxButton.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(maxButton);
    expect(toggleCount).toBe(1);
    expandView.unmount();
  });

  test("focuses launcher root on fine-pointer mount so `/` immediately focuses search, with mobile-safe input sizing", () => {
    installMockApi({ artifacts: [] });
    const origMatchMedia = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query === "(pointer: fine)",
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as typeof window.matchMedia;

    try {
      const view = renderWithQuery(
        <ArtifactPane
          activeTab={{ kind: "launcher" }}
          channelId={CHANNEL_1}
          onClose={() => {}}
          onSelectArtifact={() => {}}
          onSelectBrowser={() => {}}
          onSelectTerminal={() => {}}
          pinnedArtifacts={[]}
        />,
      );

      const launcher = view.container.querySelector<HTMLElement>(
        '[data-slot="artifact-pane-launcher"]',
      );
      expect(launcher).not.toBeNull();
      expect(document.activeElement).toBe(launcher);

      const searchInput = view.getByRole("textbox", {
        name: "Search pages, tools, and tabs",
      });
      expect(searchInput.className).toContain("max-md:text-base");
      expect(searchInput.parentElement?.className).toContain("liquid-field");
      expect(searchInput.parentElement?.className).toContain("max-md:h-11");

      fireEvent.keyDown(document.activeElement as Element, { key: "/" });
      expect(document.activeElement).toBe(searchInput);
      view.unmount();
    } finally {
      window.matchMedia = origMatchMedia;
    }
  });

  test("opens a real blank New tab via +, preserves existing and unpinned tabs across switches, replaces New tab on selection, and closes cleanly with fallback", async () => {
    const pinnedA = makeSummary({ id: "art_pin_a", title: "Pinned Board" });
    const unpinnedB = makeSummary({
      id: "art_unpin_b",
      title: "Draft Notes",
      kind: "doc",
      icon: "file-text",
    });
    const api = installMockApi({ artifacts: [pinnedA, unpinnedB] });

    const view = renderWithQuery(
      <StatefulPaneHarness
        agentId="bot_1"
        enableLauncherFallback
        initialActiveTab={{ kind: "artifact", artifactId: "art_pin_a" }}
        initialPinned={[pinnedA]}
      />,
    );

    await waitFor(() => {
      expect(
        document.querySelector('iframe[data-artifact-id="art_pin_a"]'),
      ).not.toBeNull();
    });

    // 1. Clicking flat `+` opens a real blank `New tab` with primary active highlight without clobbering existing tabs.
    const plusButton = view.getByRole("button", { name: "New tab" });
    expect(view.queryByRole("button", { name: "Open tab" })).toBeNull();
    fireEvent.click(plusButton);

    await waitFor(() => {
      expect(
        document.querySelector('[data-slot="artifact-pane-launcher"]'),
      ).not.toBeNull();
    });
    const blankTab = view.getByRole("tab", { name: "New tab" });
    expect(blankTab.getAttribute("aria-selected")).toBe("true");
    const blankTabPill = blankTab.closest('[data-slot="launcher-tab-pill"]');
    expect(blankTabPill?.className).toContain(
      "bg-primary text-primary-foreground",
    );
    expect(blankTabPill?.className).toContain("text-primary");
    // Existing tabs remain intact in the tab bar.
    expect(view.getByRole("tab", { name: "Browser" })).not.toBeNull();
    expect(view.getByRole("tab", { name: "Pinned Board" })).not.toBeNull();

    // 2. Switching back to an existing tab keeps `New tab` visible as an inactive clickable tab.
    fireEvent.click(view.getByRole("tab", { name: "Pinned Board" }));
    expect(
      view
        .getByRole("tab", { name: "Pinned Board" })
        .getAttribute("aria-selected"),
    ).toBe("true");
    const inactiveBlankTab = view.getByRole("tab", { name: "New tab" });
    expect(inactiveBlankTab.getAttribute("aria-selected")).toBe("false");
    expect(
      inactiveBlankTab.closest('[data-slot="launcher-tab-pill"]')?.className,
    ).not.toContain("bg-primary/15");

    // Clicking the inactive `New tab` pill reactivates the launcher.
    fireEvent.click(inactiveBlankTab);
    await waitFor(() => {
      expect(
        document.querySelector('[data-slot="artifact-pane-launcher"]'),
      ).not.toBeNull();
    });
    expect(
      view.getByRole("tab", { name: "New tab" }).getAttribute("aria-selected"),
    ).toBe("true");

    // 3. Picking an unpinned artifact inside the launcher replaces `New tab` while keeping other tabs intact.
    const unpinnedRow = await waitFor(() =>
      view.getByRole("button", { name: /Draft Notes/i }),
    );
    fireEvent.click(unpinnedRow);
    await waitFor(() => {
      expect(view.queryByRole("tab", { name: "New tab" })).toBeNull();
      expect(
        view
          .getByRole("tab", { name: "Draft Notes" })
          .getAttribute("aria-selected"),
      ).toBe("true");
    });
    expect(view.getByRole("tab", { name: "Browser" })).not.toBeNull();
    expect(view.getByRole("tab", { name: "Pinned Board" })).not.toBeNull();

    // 4. Switching away from an unpinned artifact never drops it; closing it removes it locally without unpinMutation.
    fireEvent.click(view.getByRole("tab", { name: "Pinned Board" }));
    expect(view.getByRole("tab", { name: "Draft Notes" })).not.toBeNull();
    fireEvent.click(view.getByRole("tab", { name: "Draft Notes" }));
    expect(
      view
        .getByRole("tab", { name: "Draft Notes" })
        .getAttribute("aria-selected"),
    ).toBe("true");

    const closeUnpinnedBtn = view.getByRole("button", {
      name: "Close Draft Notes",
    });
    expect(closeUnpinnedBtn.closest('[role="tab"]')).toBeNull();
    fireEvent.click(closeUnpinnedBtn);
    await waitFor(() => {
      expect(view.queryByRole("tab", { name: "Draft Notes" })).toBeNull();
      expect(
        view
          .getByRole("tab", { name: "Pinned Board" })
          .getAttribute("aria-selected"),
      ).toBe("true");
    });
    expect(api.unpinCalls).toEqual([]);

    // 5. Closing an active `New tab` via its `×` button falls back to open artifact -> Browser -> Terminal -> onClose.
    fireEvent.click(view.getByRole("button", { name: "New tab" }));
    await waitFor(() => {
      expect(
        view
          .getByRole("tab", { name: "New tab" })
          .getAttribute("aria-selected"),
      ).toBe("true");
    });
    const closeBlankBtn = view.getByRole("button", { name: "Close New tab" });
    expect(closeBlankBtn.closest('[role="tab"]')).toBeNull();
    fireEvent.click(closeBlankBtn);
    await waitFor(() => {
      expect(view.queryByRole("tab", { name: "New tab" })).toBeNull();
      expect(
        view
          .getByRole("tab", { name: "Pinned Board" })
          .getAttribute("aria-selected"),
      ).toBe("true");
    });

    // Closing an inactive `New tab` removes it without changing the active tab.
    fireEvent.click(view.getByRole("button", { name: "New tab" }));
    fireEvent.click(view.getByRole("tab", { name: "Browser" }));
    expect(
      view.getByRole("tab", { name: "Browser" }).getAttribute("aria-selected"),
    ).toBe("true");
    fireEvent.click(view.getByRole("button", { name: "Close New tab" }));
    expect(view.queryByRole("tab", { name: "New tab" })).toBeNull();
    expect(
      view.getByRole("tab", { name: "Browser" }).getAttribute("aria-selected"),
    ).toBe("true");

    view.unmount();

    // Fallback when no open artifacts: New tab close -> Browser -> Terminal -> onClose.
    let closedCount = 0;
    const fallbackView = renderWithQuery(
      <StatefulPaneHarness
        agentId="bot_1"
        enableLauncherFallback
        initialActiveTab={{ kind: "launcher" }}
        initialPinned={[]}
        onClose={() => {
          closedCount += 1;
        }}
      />,
    );

    // With Browser open and no artifacts, closing New tab falls back to Browser.
    fireEvent.click(
      fallbackView.getByRole("button", { name: "Close New tab" }),
    );
    await waitFor(() => {
      expect(fallbackView.queryByRole("tab", { name: "New tab" })).toBeNull();
      expect(
        fallbackView
          .getByRole("tab", { name: "Browser" })
          .getAttribute("aria-selected"),
      ).toBe("true");
    });

    // Open Terminal via `+` blank tab, close Browser, open `+` blank tab, then close New tab -> falls back to Terminal.
    fireEvent.click(fallbackView.getByRole("button", { name: "New tab" }));
    const termLauncher = await waitFor(() => {
      const el = document.querySelector('[data-slot="artifact-pane-launcher"]');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    const termBtn = Array.from(termLauncher.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "Terminal",
    );
    fireEvent.click(termBtn!);
    await waitFor(() => {
      expect(
        fallbackView
          .getByRole("tab", { name: "Terminal" })
          .getAttribute("aria-selected"),
      ).toBe("true");
    });
    fireEvent.click(
      fallbackView.getByRole("button", { name: "Close Browser" }),
    );
    fireEvent.click(fallbackView.getByRole("button", { name: "New tab" }));
    await waitFor(() => {
      expect(
        fallbackView
          .getByRole("tab", { name: "New tab" })
          .getAttribute("aria-selected"),
      ).toBe("true");
    });
    fireEvent.click(
      fallbackView.getByRole("button", { name: "Close New tab" }),
    );
    await waitFor(() => {
      expect(fallbackView.queryByRole("tab", { name: "New tab" })).toBeNull();
      expect(
        fallbackView
          .getByRole("tab", { name: "Terminal" })
          .getAttribute("aria-selected"),
      ).toBe("true");
    });

    // Closing Terminal (last non-launcher tab) falls back to launcher; closing New tab now calls onClose().
    fireEvent.click(
      fallbackView.getByRole("button", { name: "Close Terminal" }),
    );
    await waitFor(() => {
      expect(
        fallbackView
          .getByRole("tab", { name: "New tab" })
          .getAttribute("aria-selected"),
      ).toBe("true");
    });
    fireEvent.click(
      fallbackView.getByRole("button", { name: "Close New tab" }),
    );
    expect(closedCount).toBe(1);
    fallbackView.unmount();
  });
});
