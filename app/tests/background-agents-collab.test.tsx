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
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ActionBoardView } from "@/components/action-board/action-board-page";
import type { ActionCardWithBackgroundAgent } from "@/components/action-board/action-card";
import {
  BackgroundRunCard,
  BotBackgroundAgentsView,
  parseBackgroundRunToolCall,
  SidebarBackgroundActivityPillView,
} from "@/components/background-agents";
import { agentListQueryOptions } from "@/lib/agents/queries";
import type {
  BackgroundAgent,
  BackgroundAgentSession,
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

const SAMPLE_AGENT: BackgroundAgent = {
  id: "bga_claude",
  ownerUserId: "u1",
  visibility: "private",
  defaultBotId: "bot-devin",
  manifestId: "claude-code",
  name: "Claude Code",
  slug: "claude-code",
  description: "Coding worker",
  driver: "claude_native",
  executionLocality: "local_host",
  authMode: "consumer_oauth",
  hostId: null,
  endpointUrl: null,
  commandConfig: null,
  remoteConfig: null,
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
};

const ACTIVE_SESSION: BackgroundAgentSession = {
  id: "bgs_01j8",
  backgroundAgentId: "bga_claude",
  backgroundAgentName: "Claude Code",
  backgroundAgentMark: "claude",
  driver: "claude_native",
  botId: "bot-devin",
  botName: "Devin",
  originChannelId: "ch-1",
  originThreadId: "th-1",
  title: "Fix OAuth refresh race",
  status: "running",
  runStatus: "running",
  worktreeBranch: "feat/oauth-refresh",
  workspacePath: "~/workspace/botos",
  permissionMode: "worktree_auto",
  callbackMode: "wake_bot",
  wakeupCount: 2,
  handoffDepth: 1,
  totalCostUsdMicros: 380_000,
  totalInputTokens: 10_000,
  totalOutputTokens: 2_000,
  diffSummary: { filesChanged: 3, insertions: 42, deletions: 11 },
  actionCardId: null,
  startedAt: NOW,
  updatedAt: NOW,
  closedAt: null,
};

function withRouter(element: React.ReactNode) {
  const root = createRootRoute();
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/",
        component: () => <>{element}</>,
      }),
      createRoute({
        getParentRoute: () => root,
        path: "/background-agents",
        component: () => <div>Background Agents</div>,
      }),
    ]),
  });
  return render(<RouterProvider router={router as never} />);
}

describe("Bot BackgroundAgentsSection (AgentProfile sidebar)", () => {
  test("toggles per-agent grant & autonomy pill, displays loop budget, and expands <background_agents> XML roster", async () => {
    const toggled: Array<{ id: string; granted: boolean }> = [];
    const policyChanges: Array<{ id: string; next: string }> = [];

    const view = withRouter(
      <BotBackgroundAgentsView
        activeSessions={[ACTIVE_SESSION]}
        agentId="bot-devin"
        allAgents={[SAMPLE_AGENT]}
        grantedAgentIds={new Set(["bga_claude"])}
        onToggleGrant={(id, granted) => toggled.push({ id, granted })}
        onTogglePolicy={(id, next) => policyChanges.push({ id, next })}
        policiesByAgentId={{ bga_claude: "auto" }}
      />,
    );

    await waitFor(() => {
      expect(view.getByText("Background Agents")).toBeTruthy();
    });

    expect(view.getByText("2/10 wakeups · depth ≤ 3")).toBeTruthy();

    // Toggle autonomy pill from Autonomous -> Ask before dispatch
    fireEvent.click(view.getByRole("button", { name: "Autonomous" }));
    expect(policyChanges).toEqual([{ id: "bga_claude", next: "ask" }]);

    // Toggle grant switch off
    fireEvent.click(
      view.getByRole("switch", { name: "Grant Claude Code to this Bot" }),
    );
    expect(toggled).toEqual([{ id: "bga_claude", granted: false }]);

    // Expand injected <background_agents> XML roster preview
    fireEvent.click(
      view.getByRole("button", {
        name: /View injected <background_agents> roster/i,
      }),
    );
    const preview = view.container.querySelector(
      '[data-slot="bot-roster-xml-preview"]',
    );
    expect(preview?.textContent).toContain("<background_agents>");
    expect(preview?.textContent).toContain("Claude Code");
    expect(preview?.textContent).toContain("bgs_01j8");
  });
});

describe("Inline BackgroundRunCard", () => {
  test("expands to show live steps & ground-truth diff, and supports inline Steer and Cancel", async () => {
    const steered: Array<{ id: string; text: string }> = [];
    const cancelled: string[] = [];

    const view = render(
      <BackgroundRunCard
        agentMark="claude"
        agentName="Claude Code"
        branch="feat/oauth-refresh"
        costUsdMicros={380_000}
        diffFilePath="server/src/auth/refresh.ts"
        diffLines={[
          {
            kind: "del",
            text: "- if (Date.now() >= token.expiresAt) return refreshNow(token);",
          },
          {
            kind: "add",
            text: "+ if (Date.now() >= rotateAt) return singleflight(token.userId, refreshNow);",
          },
        ]}
        diffSummary={{ filesChanged: 3, insertions: 42, deletions: 11 }}
        driver="claude_native"
        elapsedLabel="02:14"
        onCancel={(id) => {
          cancelled.push(id);
        }}
        onSteer={(id, text) => {
          steered.push({ id, text });
        }}
        rollingSummary="14/14 auth tests passing"
        sessionId="bgs_01j8"
        status="running"
        steps={[
          {
            id: "s1",
            timestamp: "00:04",
            text: "Created worktree wt-oauth-482",
            status: "completed",
          },
        ]}
      />,
    );

    // Collapsed rolling preview visible
    expect(view.getByText("14/14 auth tests passing")).toBeTruthy();

    // Expand card
    fireEvent.click(view.getByRole("button", { name: /Claude Code/i }));
    expect(view.getByText("Created worktree wt-oauth-482")).toBeTruthy();
    expect(view.getByText("+42")).toBeTruthy();
    expect(view.getByText("−11")).toBeTruthy();

    // Inline Steer
    const user = userEvent.setup({ document: view.container.ownerDocument });
    await user.click(view.getByRole("button", { name: "Steer" }));
    const input = view.getByLabelText(
      "Send mid-run instruction to Claude Code",
    );
    await user.type(input, "Squash commits before PR");
    await user.click(view.getByRole("button", { name: "Send" }));
    expect(steered).toEqual([
      { id: "bgs_01j8", text: "Squash commits before PR" },
    ]);

    // Cancel
    fireEvent.click(view.getByRole("button", { name: "Cancel" }));
    expect(cancelled).toEqual(["bgs_01j8"]);
  });

  test("preserves steer text and surfaces inline alert without optimistic Steered note when onSteer/onCancel fail", async () => {
    const view = render(
      <BackgroundRunCard
        agentMark="claude"
        agentName="Claude Code"
        defaultExpanded
        driver="claude_native"
        onCancel={async () => {
          throw new Error("Worker already exited");
        }}
        onSteer={async () => {
          throw new Error("Session disconnected");
        }}
        sessionId="bgs_fail"
        status="running"
      />,
    );

    const user = userEvent.setup({ document: view.container.ownerDocument });
    await user.click(view.getByRole("button", { name: "Steer" }));
    const input = view.getByLabelText(
      "Send mid-run instruction to Claude Code",
    ) as HTMLInputElement;
    await user.type(input, "Keep tests green");
    await user.click(view.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(view.getByRole("alert").textContent).toContain(
        "Session disconnected",
      );
    });
    expect(input.value).toBe("Keep tests green");
    expect(view.queryByText(/Steered:/)).toBeNull();

    await user.click(view.getByRole("button", { name: "Cancel" }));
    await waitFor(() => {
      expect(view.getByRole("alert").textContent).toContain(
        "Worker already exited",
      );
    });
  });

  test("parseBackgroundRunToolCall parses message_background_agent payloads cleanly", () => {
    const parsed = parseBackgroundRunToolCall(
      "message_background_agent",
      JSON.stringify({ agent: "Claude Code", title: "Fix OAuth" }),
      JSON.stringify({
        ok: true,
        sessionId: "bgs_abc",
        agent: "Claude Code",
        branch: "supabots/claude/abc",
        status: "running",
      }),
    );
    expect(parsed).toEqual({
      sessionId: "bgs_abc",
      agentName: "Claude Code",
      branch: "supabots/claude/abc",
      status: "running",
      summary: "Fix OAuth",
      diffSummary: null,
    });
    expect(parseBackgroundRunToolCall("web_search", "{}", "{}")).toBeNull();
  });
});

describe("SidebarBackgroundActivityPillView", () => {
  test("renders nothing when no active runs exist, and shows pulsing pill when active", async () => {
    const emptyView = withRouter(
      <SidebarBackgroundActivityPillView sessions={[]} />,
    );
    await waitFor(() => {
      expect(
        emptyView.container.querySelector('[data-slot="sidebar-live-bg-runs"]'),
      ).toBeNull();
    });
    cleanup();

    const activeView = withRouter(
      <SidebarBackgroundActivityPillView sessions={[ACTIVE_SESSION]} />,
    );
    await waitFor(() => {
      expect(activeView.getByText("1 background run active")).toBeTruthy();
    });
  });
});

describe("/board ActionCard support for sourceKind: background_agent (BGA prefix)", () => {
  test("renders BGA badge, Mission Control action, and disables Undo for resolved bg-perm cards", () => {
    let openedMissionControl = 0;

    const activeBgaCard: ActionCardWithBackgroundAgent = {
      id: "card-bga-1",
      botId: "bot-devin",
      channelId: "ch-1",
      sourceKind: "background_agent",
      sourceRef: "bg-perm:bgs_01j8:req_9",
      ref: "BGA-412",
      topic: "Claude Code",
      stage: { step: 3, total: 3, label: "Review" },
      status: "needs_you",
      stopReason: "decision",
      kind: "steps",
      icons: ["pr", "approval"],
      headline: "Merge PR #482: Singleflight OAuth refresh lock",
      summary: "14/14 tests passed in isolated worktree.",
      rows: [{ key: "Changes", lead: "+42 −11 across 3 files", tone: "good" }],
      ctaLabel: "Slide to merge PR #482",
      createdAt: NOW,
      updatedAt: NOW,
      resolvedAt: null,
      resolution: null,
    };

    const resolvedPermCard: ActionCardWithBackgroundAgent = {
      ...activeBgaCard,
      id: "card-bga-2",
      ref: "BGA-413",
      status: "done",
      stopReason: "done",
      resolution: { outcome: "approved", verb: "Allowed" },
    };

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
      },
    });
    queryClient.setQueryData(agentListQueryOptions().queryKey, []);
    const view = render(
      <QueryClientProvider client={queryClient}>
        <ActionBoardView
          botsById={{ "bot-devin": { name: "Devin", avatarSeed: "devin" } }}
          cards={[activeBgaCard, resolvedPermCard]}
          liveSteers={{}}
          onOpenMissionControl={() => {
            openedMissionControl += 1;
          }}
          onResolve={() => {}}
          onSteer={() => {}}
        />
      </QueryClientProvider>,
    );

    expect(
      view.getByText("Merge PR #482: Singleflight OAuth refresh lock"),
    ).toBeTruthy();
    expect(
      view.container.querySelector('[data-slot="action-card-bga-badge"]'),
    ).toBeTruthy();

    fireEvent.click(view.getByRole("button", { name: "Mission Control" }));
    expect(openedMissionControl).toBe(1);

    // Switch to Done tab: bg-perm card MUST NOT expose Undo once dispatched
    fireEvent.click(view.getByRole("tab", { name: /Done/i }));
    expect(view.getByText("Allowed")).toBeTruthy();
    expect(
      view.getByText("Merge PR #482: Singleflight OAuth refresh lock"),
    ).toBeTruthy();
    expect(view.queryByRole("button", { name: /Undo/i })).toBeNull();
  });
});
