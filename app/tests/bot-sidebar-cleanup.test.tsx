import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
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
import { AgentProfile } from "@/components/agents/agent-profile";
import { resolveBotChatTarget } from "@/lib/agents/bot-chat-target";
import { agentKeys, type AgentProfile as Bot } from "@/lib/agents/queries";
import { botLifecycleQueryOptions } from "@/lib/bot-lifecycle/queries";
import type { ChannelSummary } from "@/lib/channels/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { botPath, botResponse, sentRequest } from "./bots-api";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const BOT: Bot = {
  assignedToMe: false,
  runsOnOpenBotModel: false,
  keyFromOpenBot: false,
  id: "expenses",
  name: "Expenses",
  title: "Finance helper",
  roleDescription: "Review receipts and categorize spending.",
  avatarSeed: "expenses",
  visibility: "private",
  endpoint: null,
  builtIn: true,
  hasAuth: false,
  hasCallbackToken: false,
  isolated: false,
  isolationActive: false,
  isolationOffReason: null,
  hidden: false,
  pinned: false,
  systemOwned: false,
  canManage: true,
  mine: true,
};

function makeChannel(
  id: string,
  agentIds: string[],
  lastMessageAt: string | null,
  extra: Partial<ChannelSummary> = {},
): ChannelSummary {
  return {
    id,
    name: agentIds.join(", "),
    agentIds,
    threadId: `thread-${id}`,
    active: true,
    lastMessageAt,
    summary: null,
    lastMessage: null,
    lastMessageAgentId: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    pinned: false,
    lastReadAt: null,
    ...extra,
  };
}

function serveMocks() {
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const sent = sentRequest(input, init);
    if (sent.path === botPath(BOT.id)) {
      return botResponse(BOT);
    }
    if (sent.path.endsWith("/lifecycle")) {
      return Response.json({ paused: false, notify: "needs_input" });
    }
    if (sent.path.endsWith("/apps")) {
      return Response.json({ apps: [] });
    }
    if (sent.path.endsWith("/plugins")) {
      return Response.json({ skills: [], apps: [], connectors: [] });
    }
    if (sent.path.endsWith("/routines")) {
      return Response.json({ routines: [] });
    }
    if (sent.path.endsWith("/approvals")) {
      return Response.json({ rules: [], requests: [] });
    }
    if (sent.path.endsWith("/models")) {
      return Response.json({ choosable: false, default: "auto", models: [] });
    }
    if (sent.path.endsWith("/media-settings")) {
      return Response.json({ image: { provider: null, model: null } });
    }
    return Response.json({});
  }) as unknown as typeof fetch;
}

function renderSidebar(agent: Bot = BOT) {
  serveMocks();
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(agentKeys.detail(agent.id), agent);
  client.setQueryData(deploymentKeys.capabilities(), {
    edition: "personal",
    offersMemory: false,
  });
  client.setQueryData(botLifecycleQueryOptions(agent.id).queryKey, {
    botId: agent.id,
    paused: false,
    pausedAt: null,
    notify: "needs_input" as const,
  });

  const root = createRootRoute();
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/channel/c1"] }),
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/channel/c1",
        component: () => <AgentProfile agentId={agent.id} channelId="c1" />,
      }),
      createRoute({
        getParentRoute: () => root,
        path: "/channel/new",
        component: () => <div>New chat</div>,
      }),
      createRoute({
        getParentRoute: () => root,
        path: "/bots/$agentId/$area",
        component: () => <div>Subpage</div>,
      }),
      createRoute({
        getParentRoute: () => root,
        path: "/connections",
        component: () => <div>Connections</div>,
      }),
    ]),
  });

  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("resolveBotChatTarget picks the Bot's most recent direct channel with settings open", () => {
  const target = resolveBotChatTarget("expenses", [
    makeChannel("old", ["expenses"], "2026-01-01T00:00:00.000Z"),
    makeChannel("recent", ["expenses"], "2026-03-01T00:00:00.000Z"),
    makeChannel("group", ["expenses", "other"], "2026-04-01T00:00:00.000Z"),
    makeChannel("task", ["expenses"], "2026-05-01T00:00:00.000Z", {
      task: true,
    }),
  ]);
  expect(target).toEqual({
    to: "/channel/$channelId",
    params: { channelId: "recent" },
    search: { settings: true },
  });
});

test("resolveBotChatTarget falls back to /channel/new with agent and settings open when no direct channel exists", () => {
  const target = resolveBotChatTarget("expenses", [
    makeChannel("other-bot", ["writer"], "2026-03-01T00:00:00.000Z"),
  ]);
  expect(target).toEqual({
    to: "/channel/new",
    search: { agent: "expenses", settings: true },
  });
});

test("Bot sidebar shows identity, Share button, core capabilities, no Configure page link, and collapses Advanced by default", async () => {
  const view = renderSidebar();

  await waitFor(() => {
    expect(view.getByText("Expenses")).toBeTruthy();
  });

  // Identity, Share pill, and core sections are visible.
  expect(view.getByText("Finance helper")).toBeTruthy();
  expect(view.getByRole("button", { name: "Share Expenses" })).toBeTruthy();
  expect(view.getByText("Instructions")).toBeTruthy();
  expect(view.getByText("Apps")).toBeTruthy();
  expect(view.getByText("Routines")).toBeTruthy();
  expect(view.getByText("Capabilities")).toBeTruthy();
  expect(view.getByText("Skills")).toBeTruthy();

  // Standalone "Configure" link to the old Bot page is gone.
  expect(view.queryByText("Configure")).toBeNull();

  // Advanced disclosure is collapsed by default; Notifications/Pinned/Hidden/Duplicate/Delete stay tucked away.
  const advancedButton = view.getByRole("button", { name: "Advanced" });
  expect(advancedButton.getAttribute("aria-expanded")).toBe("false");
  expect(view.queryByText("Notifications")).toBeNull();
  expect(view.queryByText("Pinned")).toBeNull();
  expect(view.queryByText("Hidden")).toBeNull();
  expect(view.queryByText("Duplicate")).toBeNull();
  expect(view.queryByText("Delete Bot")).toBeNull();

  // Expanding Advanced reveals all management controls cleanly.
  fireEvent.click(advancedButton);
  expect(advancedButton.getAttribute("aria-expanded")).toBe("true");
  expect(view.getByText("Active")).toBeTruthy();
  expect(view.getByText("Notifications")).toBeTruthy();
  expect(view.getByText("Pinned")).toBeTruthy();
  expect(view.getByText("Hidden")).toBeTruthy();
  expect(view.getByText("Duplicate")).toBeTruthy();
  expect(view.getByText("Reset")).toBeTruthy();
  expect(view.getByText("Delete Bot")).toBeTruthy();
});
