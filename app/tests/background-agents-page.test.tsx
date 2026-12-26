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
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import {
  BackgroundAgentsPage,
  BackgroundAgentsView,
  type BackgroundAgentsViewProps,
} from "@/components/background-agents";
import type {
  BackgroundAgent,
  BackgroundAgentManifest,
  BackgroundAgentSession,
  CreateBackgroundAgentInput,
  DetectedLocalAgent,
  SessionActionInput,
} from "@/lib/background-agents";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
});

afterEach(() => {
  cleanup();
});

afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const NOW = new Date().toISOString();

const BOTS = [
  { id: "bot-devin", name: "Devin", avatarSeed: "devin" },
  { id: "bot-aria", name: "Aria", avatarSeed: "aria" },
  { id: "bot-scout", name: "Scout", avatarSeed: "scout" },
];

const DETECTED: DetectedLocalAgent[] = [
  {
    id: "det-claude",
    manifestId: "claude-code",
    name: "Claude Code",
    driver: "claude_native",
    mark: "claude",
    binaryPath: "~/.claude/local/claude",
    command: "claude",
    args: ["-p", "--output-format", "stream-json"],
    version: "v2.1.330",
    authStatus: "ready",
    authHint: "Claude Max signed in (private single-user)",
    alreadyEnabled: true,
    worktreeSupported: true,
  },
  {
    id: "det-hermes-local",
    manifestId: "hermes-local",
    name: "Hermes (Local)",
    driver: "acp_stdio",
    mark: "server",
    binaryPath: "/usr/local/bin/hermes",
    command: "hermes",
    args: ["acp"],
    version: "v0.9.8",
    authStatus: "ready",
    authHint: "~/.hermes/.env + default profile ready",
    alreadyEnabled: false,
    worktreeSupported: true,
  },
  {
    id: "det-opencode",
    manifestId: "opencode",
    name: "OpenCode",
    driver: "acp_stdio",
    mark: "code",
    binaryPath: "/usr/local/bin/opencode",
    command: "opencode",
    args: ["acp"],
    version: "v1.17.13",
    authStatus: "needs_auth",
    authHint: "Run `opencode auth login` to sign in",
    loginCommand: "opencode auth login",
    alreadyEnabled: false,
    worktreeSupported: true,
  },
];

const AGENTS: BackgroundAgent[] = [
  {
    id: "bga_claude",
    ownerUserId: "user-1",
    visibility: "private",
    defaultBotId: "bot-devin",
    manifestId: "claude-code",
    name: "Claude Code",
    slug: "claude-code",
    description: "Anthropic CLI coding agent",
    driver: "claude_native",
    executionLocality: "local_host",
    authMode: "consumer_oauth",
    hostId: null,
    endpointUrl: null,
    commandConfig: {
      command: "claude",
      args: ["-p"],
      defaultWorkspace: "~/workspace/botos",
      worktreeEnabled: true,
    },
    remoteConfig: null,
    capabilities: { streaming: true, gitWorktree: true },
    limitsConfig: {
      maxConcurrentRuns: 4,
      defaultTimeoutSec: 3600,
      maxRunCostUsd: 10,
      maxDailyCostUsd: 50,
      maxWakeupsPerSession: 10,
      maxCallbacksPerMinute: 30,
      maxDepth: 3,
    },
    hasOutboundCredential: false,
    hasWebhookSecret: false,
    hasDeviceCredential: false,
    hasCallbackToken: true,
    callbackTokenIssuedAt: NOW,
    allowProactiveNotify: true,
    status: "busy",
    lastHeartbeatAt: NOW,
    lastProbeAt: NOW,
    lastError: null,
    enabled: true,
    createdAt: NOW,
    updatedAt: NOW,
    mark: "claude",
    activeRuns: 1,
    grantedBotIds: ["bot-devin", "bot-aria"],
    liveRun: {
      sessionId: "bgs_1",
      label: "Fix OAuth refresh race · Devin · $0.38",
      tone: "accent",
    },
  },
  {
    id: "bga_hermes",
    ownerUserId: "user-1",
    visibility: "private",
    defaultBotId: "bot-aria",
    manifestId: "hermes",
    name: "Hermes Ops",
    slug: "hermes-ops",
    description: "Staging TLS & p99 audits",
    driver: "hermes_gateway",
    executionLocality: "remote_http",
    authMode: "service_token",
    hostId: null,
    endpointUrl: "https://ops.internal:8642",
    commandConfig: null,
    remoteConfig: { profile: "ops", transportMode: "sse" },
    capabilities: { streaming: true },
    limitsConfig: {
      maxConcurrentRuns: 4,
      defaultTimeoutSec: 3600,
      maxRunCostUsd: 10,
      maxDailyCostUsd: 50,
      maxWakeupsPerSession: 10,
      maxCallbacksPerMinute: 30,
      maxDepth: 3,
    },
    hasOutboundCredential: true,
    hasWebhookSecret: false,
    hasDeviceCredential: false,
    hasCallbackToken: true,
    callbackTokenIssuedAt: NOW,
    allowProactiveNotify: true,
    status: "online",
    lastHeartbeatAt: NOW,
    lastProbeAt: NOW,
    lastError: null,
    enabled: true,
    createdAt: NOW,
    updatedAt: NOW,
    mark: "server",
    activeRuns: 0,
    grantedBotIds: ["bot-aria"],
  },
];

const SESSIONS: BackgroundAgentSession[] = [
  {
    id: "bgs_perm",
    backgroundAgentId: "bga_claude",
    backgroundAgentName: "Claude Code",
    backgroundAgentMark: "claude",
    driver: "claude_native",
    botId: "bot-devin",
    botName: "Devin",
    originChannelId: "ch-1",
    originThreadId: "th-1",
    title: "Run staging Drizzle migration 0099",
    status: "waiting_permission",
    runStatus: "waiting_permission",
    worktreeBranch: "feat/bg-0099",
    workspacePath: "~/workspace/botos",
    permissionMode: "worktree_auto",
    callbackMode: "wake_bot",
    wakeupCount: 2,
    handoffDepth: 1,
    totalCostUsdMicros: 380_000,
    totalInputTokens: 14_000,
    totalOutputTokens: 3_200,
    diffSummary: null,
    actionCardId: "ac-1",
    pendingDecision: {
      requestId: "req_tier2",
      kind: "permission",
      badgeLabel: "Tier-2 Permission",
      tone: "danger",
      description:
        "Destructive command outside worktree auto-allow requested by Claude Code.",
      commandOrDetail: "bun run --cwd server db:migrate --target staging",
      options: [
        { id: "allow_once", label: "Allow once", kind: "allow_once" },
        { id: "deny", label: "Deny", kind: "deny" },
      ],
      callbackCount: 2,
    },
    startedAt: NOW,
    updatedAt: NOW,
    closedAt: null,
  },
  {
    id: "bgs_ask",
    backgroundAgentId: "bga_claude",
    backgroundAgentName: "Antigravity (agy acp)",
    backgroundAgentMark: "antigravity",
    driver: "acp_stdio",
    botId: "bot-devin",
    botName: "Devin",
    originChannelId: "ch-1",
    originThreadId: "th-1",
    title: "Implement ACP session/resume replay toggle",
    status: "waiting_human",
    runStatus: "waiting_input",
    worktreeBranch: "fix/acp-resume",
    workspacePath: "~/workspace/botos",
    permissionMode: "worktree_auto",
    callbackMode: "wake_bot",
    wakeupCount: 1,
    handoffDepth: 1,
    totalCostUsdMicros: 120_000,
    totalInputTokens: 8_000,
    totalOutputTokens: 1_100,
    diffSummary: null,
    actionCardId: null,
    pendingDecision: {
      requestId: "req_ask",
      kind: "ask_bot",
      badgeLabel: "Mid-Run Question · 62s",
      tone: "warning",
      description:
        "Should session/resume replay tool_call_update diffs or text chunks only?",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      options: [
        { id: "chunks", label: "Text chunks only", kind: "choice" },
        { id: "diffs", label: "Full tool diffs", kind: "choice" },
      ],
    },
    startedAt: NOW,
    updatedAt: NOW,
    closedAt: null,
  },
  {
    id: "bgs_run",
    backgroundAgentId: "bga_hermes",
    backgroundAgentName: "Hermes Ops",
    backgroundAgentMark: "server",
    driver: "hermes_gateway",
    botId: "bot-devin",
    botName: "Devin",
    originChannelId: "ch-1",
    originThreadId: "th-1",
    title: "Audit EU/US staging p99 latency & TLS renewal",
    subtitle: "Comparing us-east-1 tail latency (74%)",
    status: "running",
    runStatus: "running",
    worktreeBranch: ":8642 /p/ops",
    workspacePath: null,
    permissionMode: "worktree_auto",
    callbackMode: "wake_bot",
    wakeupCount: 1,
    handoffDepth: 1,
    totalCostUsdMicros: 210_000,
    totalInputTokens: 9_000,
    totalOutputTokens: 1_800,
    diffSummary: null,
    actionCardId: null,
    steps: [
      {
        id: "st-1",
        timestamp: "00:02",
        text: "POST /p/ops/v1/runs → 202 Accepted",
        status: "completed",
      },
      {
        id: "st-2",
        timestamp: "00:41",
        text: "Collected 12,400 trace spans from eu-central-1",
        status: "completed",
      },
    ],
    callbackLog: [
      {
        id: "cb-1",
        timestamp: "00:43",
        channel: "mcp",
        summary: "MCP report_progress · seq #481 · zero Bot wakeup",
      },
    ],
    startedAt: NOW,
    updatedAt: NOW,
    closedAt: null,
  },
  {
    id: "bgs_done",
    backgroundAgentId: "bga_claude",
    backgroundAgentName: "Claude Code",
    backgroundAgentMark: "claude",
    driver: "claude_native",
    botId: "bot-aria",
    botName: "Aria",
    originChannelId: "ch-2",
    originThreadId: "th-2",
    title: "Fix SSE reconnect backoff on mobile Safari",
    subtitle: "12/12 reconnection tests green",
    status: "completed",
    runStatus: "completed",
    worktreeBranch: "PR #417",
    workspacePath: "~/workspace/botos",
    permissionMode: "worktree_auto",
    callbackMode: "wake_bot",
    wakeupCount: 0,
    handoffDepth: 1,
    totalCostUsdMicros: 410_000,
    totalInputTokens: 18_000,
    totalOutputTokens: 4_100,
    diffSummary: { filesChanged: 3, insertions: 42, deletions: 11 },
    actionCardId: null,
    startedAt: NOW,
    updatedAt: NOW,
    closedAt: NOW,
  },
];

function renderPage(overrides: Partial<BackgroundAgentsViewProps> = {}) {
  const props: BackgroundAgentsViewProps = {
    agents: AGENTS,
    detected: DETECTED,
    sessions: SESSIONS,
    manifests: [],
    bots: BOTS,
    edition: "personal",
    onRescanLocal: () => {},
    onEnableLocalOne: () => {},
    onEnableLocalAllReady: () => {},
    onTestAgent: () => {},
    onTogglePause: () => {},
    onSaveAgent: async () => {},
    onDeleteAgent: async () => {},
    onRotateToken: () => {},
    onToggleBotGrant: () => {},
    onProbeDraft: async () => ({ ok: true, status: "online", latencyMs: 24 }),
    onCreateAgent: async () => {},
    onSessionAction: () => {},
    ...overrides,
  };

  const root = createRootRoute();
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/background-agents"] }),
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/background-agents",
        component: () => <BackgroundAgentsView {...props} />,
      }),
      createRoute({
        getParentRoute: () => root,
        path: "/channel/$channelId",
        component: () => <div>Chat</div>,
      }),
    ]),
  });

  return render(<RouterProvider router={router as never} />);
}

describe("BackgroundAgentsView (/background-agents)", () => {
  test("renders auto-discovery banner, 1-click Enable & Re-scan, Connected Workers, and 1-click Bot Grants popover", async () => {
    const enabledOne: string[] = [];
    const enabledAll: string[] = [];
    const toggledGrants: Array<{
      agentId: string;
      botId: string;
      granted: boolean;
    }> = [];
    let rescanned = 0;

    const view = renderPage({
      onRescanLocal: () => {
        rescanned += 1;
      },
      onEnableLocalOne: (bin) => enabledOne.push(bin.id),
      onEnableLocalAllReady: (bins) =>
        enabledAll.push(...bins.map((b) => b.id)),
      onToggleBotGrant: (agentId, botId, granted) =>
        toggledGrants.push({ agentId, botId, granted }),
    });

    await waitFor(() => {
      expect(view.getByText("Detected on this machine")).toBeTruthy();
    });

    // Enable all ready & Re-scan controls
    fireEvent.click(view.getByRole("button", { name: /Re-scan/i }));
    expect(rescanned).toBe(1);

    fireEvent.click(
      view.getByRole("button", { name: /Enable all ready \(1\)/i }),
    );
    expect(enabledAll).toEqual(["det-hermes-local"]);

    fireEvent.click(view.getByRole("button", { name: /^Enable$/i }));
    expect(enabledOne).toEqual(["det-hermes-local"]);

    // 1-click frosted `[avatars] 2 Bots` popover on Claude Code row
    const grantBtn = view.getByRole("button", {
      name: /Assign Bots to Claude Code \(2 Bots\)/i,
    });
    fireEvent.click(grantBtn);

    await waitFor(() => {
      expect(
        view.getByText("Bots allowed to message Claude Code"),
      ).toBeTruthy();
    });

    const scoutSwitch = view.getByRole("switch", {
      name: "Allow Scout to message Claude Code",
    });
    fireEvent.click(scoutSwitch);
    expect(toggledGrants).toEqual([
      { agentId: "bga_claude", botId: "bot-scout", granted: true },
    ]);
  });

  test("renders Reason-Bucketed Mission Control pinning Needs Decision with ZERO bulk approve, expandable Running trace/callbacks, and inline Steer", async () => {
    const actions: Array<{ sessionId: string; input: SessionActionInput }> = [];
    const view = renderPage({
      initialTab: "runs",
      onSessionAction: (sessionId, input) => actions.push({ sessionId, input }),
    });

    await waitFor(() => {
      expect(view.getByLabelText("Needs Decision")).toBeTruthy();
    });

    // Security invariant: NEVER offer a bulk approve permissions button!
    expect(view.queryByRole("button", { name: /approve all/i })).toBeNull();

    // Tier-2 permission shows exact command and individual Allow once / Deny buttons
    expect(
      view.getByText("bun run --cwd server db:migrate --target staging"),
    ).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "Allow once" }));
    expect(actions[0]).toEqual({
      sessionId: "bgs_perm",
      input: {
        action: "permission",
        requestId: "req_tier2",
        decision: "allow_once",
        optionId: "allow_once",
      },
    });

    // Blocking ask_bot decision responds with choice
    fireEvent.click(view.getByRole("button", { name: "Text chunks only" }));
    expect(actions[1]).toEqual({
      sessionId: "bgs_ask",
      input: {
        action: "input",
        requestId: "req_ask",
        answer: "Text chunks only",
        optionId: "chunks",
      },
    });

    // Expand running row to inspect Step Trace, switch to Callback Log, and send Mid-Run Steer
    const runningRow = view.getByRole("button", {
      name: /Audit EU\/US staging p99 latency/i,
    });
    fireEvent.click(runningRow);
    expect(view.getByText("POST /p/ops/v1/runs → 202 Accepted")).toBeTruthy();

    fireEvent.click(view.getByRole("radio", { name: /Callback log/i }));
    expect(
      view.getByText("MCP report_progress · seq #481 · zero Bot wakeup"),
    ).toBeTruthy();

    const user = userEvent.setup({ document: view.container.ownerDocument });
    const steerInput = view.getByLabelText("Send mid-run steer to Hermes Ops");
    await user.type(steerInput, "Include certbot renewal timestamps");
    await user.click(view.getByRole("button", { name: /^Steer$/i }));
    expect(actions[2]).toEqual({
      sessionId: "bgs_run",
      input: {
        action: "steer",
        text: "Include certbot renewal timestamps",
        mode: "steer",
      },
    });
  });

  test("Add Background Agent inset sheet supports Local CLI (personal pre-checked Bots), Remote Hermes/OpenClaw/A2A, and Custom Manifest SSRF validation", async () => {
    const view = renderPage({ initialAddOpen: true, edition: "personal" });

    await waitFor(() => {
      expect(view.getByRole("heading", { name: "Add agent" })).toBeTruthy();
    });

    // Local CLI: personal edition pre-checks Bots & defaults worktree switch ON
    const worktreeSwitch = view.getByRole("switch", {
      name: "Isolated Git worktree per task",
    });
    expect(worktreeSwitch.getAttribute("aria-checked")).toBe("true");
    const devinChip = view.getByRole("button", { name: "Devin" });
    expect(devinChip.getAttribute("aria-pressed")).toBe("true");

    // Switch to Remote / Cloud: Hermes YAML + OpenClaw streamable-http snippet
    fireEvent.click(view.getByRole("radio", { name: "Remote / Cloud" }));
    expect(view.getByText(/\/p\/ops\/v1\/runs/i)).toBeTruthy();
    expect(view.getByText(/SupaBots MCP Callback YAML/i)).toBeTruthy();

    fireEvent.click(view.getByRole("button", { name: /OpenClaw/i }));
    expect(view.getByText(/V3 Ed25519 Device Pairing/i)).toBeTruthy();
    expect(view.getByText(/"transport": "streamable-http"/i)).toBeTruthy();

    // Switch to Custom Manifest: SSRF guard blocks metadata URL live
    fireEvent.click(view.getByRole("radio", { name: "Custom Manifest" }));
    const sheet = view.container.ownerDocument.querySelector(
      '[data-slot="add-agent-sheet"]',
    ) as HTMLElement;
    const editor = within(sheet).getByLabelText(/1-file connector manifest/i);
    expect(
      sheet.querySelector('[data-slot="manifest-validation-ok"]'),
    ).toBeTruthy();

    const ssrfJson = JSON.stringify({
      schemaVersion: 1,
      id: "evil-ssrf",
      name: "Evil",
      driver: "a2a_http",
      locality: "remote_http",
      remote: { defaultBaseUrl: "http://169.254.169.254/latest/meta-data" },
    });
    const user = userEvent.setup({ document: view.container.ownerDocument });
    await user.click(editor);
    await user.clear(editor);
    await user.type(
      editor,
      ssrfJson.replaceAll("{", "{{").replaceAll("[", "[["),
    );
    await waitFor(() => {
      expect(
        sheet.querySelector('[data-slot="manifest-validation-error"]'),
      ).toBeTruthy();
    });
    const submitBtn = within(sheet).getByRole("button", {
      name: "Import & Connect",
    });
    expect(submitBtn.hasAttribute("disabled")).toBe(true);
  });

  test("handles zero agents and zero sessions gracefully with empty state", async () => {
    const view = renderPage({ agents: [], detected: [], sessions: [] });

    await waitFor(() => {
      expect(view.getByText("No agents connected yet")).toBeTruthy();
    });
  });

  test("syncs tab and Add sheet open state when initialTab/initialAddOpen props change after mount", async () => {
    let setExternalState:
      | ((next: {
          tab: "agents" | "runs" | "registry";
          addOpen: boolean;
        }) => void)
      | null = null;

    function DynamicHarness() {
      const [state, setState] = useState<{
        tab: "agents" | "runs" | "registry";
        addOpen: boolean;
      }>({ tab: "agents", addOpen: false });
      setExternalState = setState;
      return (
        <BackgroundAgentsView
          agents={AGENTS}
          bots={BOTS}
          detected={DETECTED}
          edition="personal"
          initialAddOpen={state.addOpen}
          initialTab={state.tab}
          manifests={[]}
          onCreateAgent={async () => {}}
          onDeleteAgent={async () => {}}
          onEnableLocalAllReady={() => {}}
          onEnableLocalOne={() => {}}
          onProbeDraft={async () => ({ ok: true, status: "online" })}
          onRescanLocal={() => {}}
          onRotateToken={() => {}}
          onSaveAgent={async () => {}}
          onSessionAction={() => {}}
          onTestAgent={() => {}}
          onToggleBotGrant={() => {}}
          onTogglePause={() => {}}
          sessions={SESSIONS}
        />
      );
    }

    const rootRoute = createRootRoute();
    const bgRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/background-agents",
      component: DynamicHarness,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([bgRoute]),
      history: createMemoryHistory({ initialEntries: ["/background-agents"] }),
    });

    const view = render(<RouterProvider router={router} />);
    await waitFor(() => {
      expect(view.getByText("Connected workers")).toBeTruthy();
    });

    // Deep-link to ?tab=runs while mounted
    act(() => {
      setExternalState?.({ tab: "runs", addOpen: false });
    });
    await waitFor(() => {
      expect(view.getByLabelText("Needs Decision")).toBeTruthy();
    });

    // Deep-link to ?add=true while mounted
    act(() => {
      setExternalState?.({ tab: "runs", addOpen: true });
    });
    await waitFor(() => {
      expect(view.getByRole("heading", { name: "Add agent" })).toBeTruthy();
    });
  });

  test("A2A discovery only shows ready card on probe ok and Custom Manifest forwards spawn/worktree/capabilities", async () => {
    const created: CreateBackgroundAgentInput[] = [];
    let shouldSucceed = false;

    const view = renderPage({
      initialAddOpen: true,
      onProbeDraft: async () =>
        shouldSucceed
          ? { ok: true, status: "online", latencyMs: 28, version: "1.0" }
          : { ok: false, status: "offline", error: "ECONNREFUSED" },
      onCreateAgent: async (input) => {
        created.push(input);
      },
    });

    await waitFor(() => {
      expect(view.getByRole("heading", { name: "Add agent" })).toBeTruthy();
    });

    // Remote A2A: failed probe must NOT show "A2A Agent Card Ready"
    fireEvent.click(view.getByRole("radio", { name: "Remote / Cloud" }));
    fireEvent.click(view.getByRole("button", { name: /A2A Server/i }));
    fireEvent.click(view.getByRole("button", { name: "Discover card" }));
    await waitFor(() => {
      expect(view.getByText("ECONNREFUSED")).toBeTruthy();
    });
    expect(view.queryByText("A2A Agent Card Ready")).toBeNull();

    // Succeeding probe DOES show "A2A Agent Card Ready"
    shouldSucceed = true;
    fireEvent.click(view.getByRole("button", { name: "Discover card" }));
    await waitFor(() => {
      expect(view.getByText("A2A Agent Card Ready")).toBeTruthy();
    });

    // Custom Manifest forwards local.spawn, worktree.defaultEnabled, and capabilities
    fireEvent.click(view.getByRole("radio", { name: "Custom Manifest" }));
    const sheet = view.container.ownerDocument.querySelector(
      '[data-slot="add-agent-sheet"]',
    ) as HTMLElement;
    const submitBtn = within(sheet).getByRole("button", {
      name: "Import & Connect",
    });
    fireEvent.click(submitBtn);
    await waitFor(() => {
      expect(created.length).toBe(1);
    });
    expect(created[0]?.commandConfig?.command).toBe("$DETECTED");
    expect(created[0]?.commandConfig?.args).toEqual(["acp"]);
    expect(created[0]?.commandConfig?.envAllowlist).toEqual([
      "PATH",
      "HOME",
      "LANG",
      "TERM",
    ]);
    expect(created[0]?.commandConfig?.worktreeEnabled).toBe(true);
    expect(created[0]?.capabilities?.streaming).toBe(true);
  });

  test("BackgroundAgentsPage hydrates Bot grants from /:id/grants and derives activeRuns/liveRun from /sessions", async () => {
    const originalFetch = globalThis.fetch;
    const rawAgentDto = { ...AGENTS[0] };
    delete rawAgentDto.grantedBotIds;
    delete rawAgentDto.activeRuns;
    delete rawAgentDto.liveRun;

    const requestedPaths: string[] = [];
    globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL) => {
        const rawUrl =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        const pathname = new URL(rawUrl, "http://localhost").pathname;
        requestedPaths.push(pathname);

        if (pathname === "/api/background-agents/bga_claude/grants") {
          return Response.json({
            grants: [
              {
                backgroundAgentId: "bga_claude",
                botId: "bot-devin",
                grantedBy: "user-1",
                grantedAs: "owner",
                grantedAt: NOW,
              },
              {
                backgroundAgentId: "bga_claude",
                botId: "bot-aria",
                grantedBy: "user-1",
                grantedAs: "owner",
                grantedAt: NOW,
              },
            ],
          });
        }
        if (pathname === "/api/background-agents/sessions") {
          return Response.json({ sessions: [SESSIONS[0]] });
        }
        if (pathname === "/api/background-agents/detect-local") {
          return Response.json({ detected: [] });
        }
        if (pathname === "/api/background-agents/registry") {
          return Response.json({ schemaVersion: 1, count: 0, manifests: [] });
        }
        if (pathname === "/api/background-agents") {
          return Response.json({ agents: [rawAgentDto] });
        }
        if (pathname === "/api/v2/organizations") {
          return Response.json({
            organizations: [{ id: "default", name: "Default" }],
          });
        }
        if (pathname.endsWith("/bots")) {
          return Response.json({ bots: BOTS });
        }
        if (pathname.includes("/deployment")) {
          return Response.json({ edition: "personal" });
        }
        return Response.json({});
      },
      { preconnect: originalFetch.preconnect },
    ) as typeof fetch;

    try {
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const rootRoute = createRootRoute();
      const bgRoute = createRoute({
        getParentRoute: () => rootRoute,
        path: "/background-agents",
        component: () => <BackgroundAgentsPage />,
      });
      const router = createRouter({
        routeTree: rootRoute.addChildren([bgRoute]),
        history: createMemoryHistory({
          initialEntries: ["/background-agents"],
        }),
      });

      const view = render(
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>,
      );

      await waitFor(() => {
        expect(view.getByText("Claude Code")).toBeTruthy();
        expect(view.getByText("2 Bots")).toBeTruthy();
        expect(view.getByText("Running (1)")).toBeTruthy();
        expect(
          view.getByText(
            /Run staging Drizzle migration.*Devin.*Needs approval/i,
          ),
        ).toBeTruthy();
      });

      expect(
        requestedPaths.includes("/api/background-agents/bga_claude/grants"),
      ).toBe(true);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("keeps createdResult and one-time callbackToken visible across detected refetch while AddAgentSheet stays open", async () => {
    let triggerDetectedRefetch: ((next: DetectedLocalAgent[]) => void) | null =
      null;

    function RefetchHarness() {
      const [detectedList, setDetectedList] =
        useState<DetectedLocalAgent[]>(DETECTED);
      triggerDetectedRefetch = setDetectedList;
      return (
        <BackgroundAgentsView
          agents={AGENTS}
          bots={BOTS}
          detected={detectedList}
          edition="personal"
          initialAddOpen
          manifests={[]}
          onCreateAgent={async () => ({
            agent: AGENTS[0],
            callbackToken: "bga_tok_once_persist_999",
          })}
          onDeleteAgent={async () => {}}
          onEnableLocalAllReady={() => {}}
          onEnableLocalOne={() => {}}
          onProbeDraft={async () => ({ ok: true, status: "online" })}
          onRescanLocal={() => {}}
          onRotateToken={() => {}}
          onSaveAgent={async () => {}}
          onSessionAction={() => {}}
          onTestAgent={() => {}}
          onToggleBotGrant={() => {}}
          onTogglePause={() => {}}
          sessions={SESSIONS}
        />
      );
    }

    const rootRoute = createRootRoute();
    const bgRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/background-agents",
      component: RefetchHarness,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([bgRoute]),
      history: createMemoryHistory({ initialEntries: ["/background-agents"] }),
    });

    const view = render(<RouterProvider router={router} />);
    await waitFor(() => {
      expect(view.getByRole("heading", { name: "Add agent" })).toBeTruthy();
    });

    const sheet = view.container.ownerDocument.querySelector(
      '[data-slot="add-agent-sheet"]',
    ) as HTMLElement;
    fireEvent.click(
      within(sheet).getByRole("button", { name: "Verify & Connect" }),
    );

    await waitFor(() => {
      expect(
        sheet.querySelector('[data-slot="agent-created-confirmation"]'),
      ).toBeTruthy();
      expect(within(sheet).getByText("bga_tok_once_persist_999")).toBeTruthy();
    });

    // Simulate query invalidation refetching `detected` with a new array reference
    act(() => {
      triggerDetectedRefetch?.(
        DETECTED.map((item) => ({ ...item, alreadyEnabled: true })),
      );
    });

    // Confirmation state & one-time callback token must NOT be wiped
    expect(
      sheet.querySelector('[data-slot="agent-created-confirmation"]'),
    ).toBeTruthy();
    expect(within(sheet).getByText("bga_tok_once_persist_999")).toBeTruthy();
  });

  test("clicking Set up on an uninstalled template does NOT select a different installed CLI", async () => {
    const created: CreateBackgroundAgentInput[] = [];
    const uninstalledTemplate: BackgroundAgentManifest = {
      schemaVersion: 1,
      id: "codex",
      name: "Codex CLI",
      description: "OpenAI local coding CLI",
      driver: "acp_stdio",
      locality: "local_host",
      mark: "openai",
      supportedAuthModes: ["consumer_oauth"],
      capabilities: { streaming: true, gitWorktree: true },
      local: {
        detect: {
          binaries: ["codex"],
          installHints: {
            npm: "npm install -g @openai/codex",
          },
        },
        spawn: {
          command: "codex",
          args: ["acp"],
        },
        worktree: {
          supported: true,
          defaultEnabled: true,
        },
      },
    };

    const view = renderPage({
      manifests: [uninstalledTemplate],
      onCreateAgent: async (input) => {
        created.push(input);
      },
    });

    await waitFor(() => {
      expect(
        view.container.querySelector('[data-template-id="codex"]'),
      ).toBeTruthy();
    });

    const card = view.container.querySelector(
      '[data-template-id="codex"]',
    ) as HTMLElement;
    fireEvent.click(within(card).getByRole("button", { name: "Set up" }));

    await waitFor(() => {
      expect(view.getByRole("heading", { name: "Add agent" })).toBeTruthy();
    });

    const sheet = view.container.ownerDocument.querySelector(
      '[data-slot="add-agent-sheet"]',
    ) as HTMLElement;

    // None of the installed unrelated CLIs should be selected
    const claudeBtn = within(sheet).getByRole("button", {
      name: /Claude Code/i,
    });
    expect(claudeBtn.getAttribute("aria-pressed")).toBe("false");

    // Submitting must connect the uninstalled template, NOT detected[0] (Claude Code)
    fireEvent.click(
      within(sheet).getByRole("button", { name: "Verify & Connect" }),
    );
    await waitFor(() => {
      expect(created.length).toBe(1);
    });
    expect(created[0]?.manifestId).toBe("codex");
    expect(created[0]?.name).not.toBe("Claude Code");
    expect(created[0]?.commandConfig?.command).not.toBe("claude");
  });

  test("Quick start template cards omit descriptions & transport badges, and desktop_only scope explains hosted Team scanning", async () => {
    const view = renderPage({
      agents: [],
      detected: [],
      detectScope: "desktop_only",
    });

    await waitFor(() => {
      expect(
        view.container.querySelector(
          '[data-slot="quick-start-templates"] [data-template-id]',
        ),
      ).toBeTruthy();
    });

    const templateCard = view.container.querySelector(
      '[data-slot="quick-start-templates"] [data-template-id]',
    ) as HTMLElement;
    expect(within(templateCard).queryByText("Local CLI")).toBeNull();
    expect(within(templateCard).queryByText("Local · Remote")).toBeNull();
    expect(templateCard.querySelector("p")).toBeNull();

    fireEvent.click(view.getAllByRole("button", { name: "Add agent" })[0]!);
    await waitFor(() => {
      expect(view.getByRole("heading", { name: "Add agent" })).toBeTruthy();
    });
    const sheet = view.container.ownerDocument.querySelector(
      '[data-slot="add-agent-sheet"]',
    ) as HTMLElement;
    expect(
      within(sheet).getByText(
        /Local CLI scanning is off on hosted Team servers/i,
      ),
    ).toBeTruthy();
    expect(within(sheet).queryByText(/0 binaries found/i)).toBeNull();
  });

  test("typing into the Agents search bar filters connected workers cleanly", async () => {
    const view = renderPage();
    const searchInput = await view.findByLabelText("Search agents");
    fireEvent.change(searchInput, { target: { value: "Claude" } });
    await waitFor(() => {
      expect(view.getByText("Claude Code")).toBeTruthy();
      expect(view.queryByText("Hermes Gateway")).toBeNull();
    });
  });
});
