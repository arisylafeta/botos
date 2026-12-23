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
import { cleanup, render, waitFor } from "@testing-library/react";
import { LastBotChatRedirect } from "@/components/channels/last-bot-chat-redirect";
import { type AgentProfile, agentKeys } from "@/lib/agents/queries";
import {
  clearLastBotChat,
  saveLastBotChat,
} from "@/lib/channels/last-bot-chat";
import {
  type ChannelPage,
  type ChannelSummary,
  channelKeys,
} from "@/lib/channels/queries";
import { settleReactWork } from "./settle-react-work";

const clients: QueryClient[] = [];

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
});

beforeEach(() => {
  clearLastBotChat();
});

afterEach(() => {
  cleanup();
  clearLastBotChat();
  for (const client of clients) client.clear();
  clients.length = 0;
});

afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function makeBot(id: string, name: string): AgentProfile {
  return {
    id,
    name,
    description: "",
    avatarSeed: id,
    visibility: "private",
    canManage: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  } as unknown as AgentProfile;
}

function makeChannel(
  id: string,
  agentId: string,
  lastMessageAt: string,
): ChannelSummary {
  return {
    id,
    name: `Chat with ${agentId}`,
    agentIds: [agentId],
    threadId: `thread-${id}`,
    active: true,
    lastMessageAt,
    summary: null,
    lastMessage: null,
    lastMessageAgentId: null,
    createdAt: lastMessageAt,
    pinned: false,
    lastReadAt: null,
  };
}

function mountRedirect({
  initialPath = "/",
  bots,
  channels,
}: {
  initialPath?: string;
  bots: AgentProfile[];
  channels: ChannelSummary[];
}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  clients.push(queryClient);
  queryClient.setQueryData(agentKeys.list(), bots);
  queryClient.setQueryData<{ pages: ChannelPage[]; pageParams: string[] }>(
    channelKeys.list(),
    {
      pages: [{ channels, nextCursor: null }],
      pageParams: [""],
    },
  );

  const root = createRootRoute({ component: () => <Outlet /> });
  const indexRoute = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: LastBotChatRedirect,
  });
  const botsRoute = createRoute({
    getParentRoute: () => root,
    path: "/bots",
    component: LastBotChatRedirect,
  });
  const channelRoute = createRoute({
    getParentRoute: () => root,
    path: "/channel/$channelId",
    component: () => {
      const { channelId } = channelRoute.useParams();
      return <div data-testid="landed-channel">Channel: {channelId}</div>;
    },
  });
  const botRoute = createRoute({
    getParentRoute: () => root,
    path: "/bot",
    validateSearch: (search: Record<string, unknown>) => ({
      agent: typeof search.agent === "string" ? search.agent : undefined,
    }),
    component: () => {
      const { agent } = botRoute.useSearch();
      return agent ? (
        <div data-testid="landed-bot">Bot: {agent}</div>
      ) : (
        <LastBotChatRedirect />
      );
    },
  });

  const router = createRouter({
    routeTree: root.addChildren([
      indexRoute,
      botsRoute,
      channelRoute,
      botRoute,
    ]),
    history: createMemoryHistory({ initialEntries: [initialPath] }),
  });

  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );

  return { view, router };
}

describe("LastBotChatRedirect", () => {
  test("immediately redirects to the saved last Bot chat on app load", async () => {
    saveLastBotChat({
      kind: "channel",
      channelId: "ch-saved",
      agentId: "bot-1",
    });

    const { view, router } = mountRedirect({
      initialPath: "/",
      bots: [makeBot("bot-1", "Grog"), makeBot("bot-2", "Helper")],
      channels: [
        makeChannel("ch-saved", "bot-1", "2026-01-01T10:00:00.000Z"),
        makeChannel("ch-newer", "bot-2", "2026-01-03T10:00:00.000Z"),
      ],
    });

    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/channel/ch-saved");
    });
    expect(view.getByTestId("landed-channel").textContent).toBe(
      "Channel: ch-saved",
    );
  });

  test("falls back to most recently active Bot chat when no saved chat exists", async () => {
    const { view, router } = mountRedirect({
      initialPath: "/bots",
      bots: [makeBot("bot-1", "Grog"), makeBot("bot-2", "Helper")],
      channels: [
        makeChannel("ch-older", "bot-1", "2026-01-01T10:00:00.000Z"),
        makeChannel("ch-latest", "bot-2", "2026-01-05T18:30:00.000Z"),
      ],
    });

    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/channel/ch-latest");
    });
    expect(view.getByTestId("landed-channel").textContent).toBe(
      "Channel: ch-latest",
    );
  });

  test("falls back to most recently active Bot chat when saved chat was deleted", async () => {
    saveLastBotChat({
      kind: "channel",
      channelId: "ch-deleted",
      agentId: "bot-1",
    });

    const { view, router } = mountRedirect({
      initialPath: "/bot",
      bots: [makeBot("bot-1", "Grog"), makeBot("bot-2", "Helper")],
      channels: [makeChannel("ch-active", "bot-2", "2026-01-04T09:00:00.000Z")],
    });

    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/channel/ch-active");
    });
    expect(view.getByTestId("landed-channel").textContent).toBe(
      "Channel: ch-active",
    );
  });

  test("opens /bot?agent=<id> when Bots exist but have no conversations yet", async () => {
    const { view, router } = mountRedirect({
      initialPath: "/",
      bots: [makeBot("bot-solo", "Solo")],
      channels: [],
    });

    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/bot");
    });
    expect(view.getByTestId("landed-bot").textContent).toBe("Bot: bot-solo");
  });

  test("renders a clean minimal empty state with + New Bot when zero Bots exist", async () => {
    const { view, router } = mountRedirect({
      initialPath: "/",
      bots: [],
      channels: [],
    });

    await waitFor(() => {
      expect(view.getByText("No Bots yet")).toBeTruthy();
    });
    expect(router.state.location.pathname).toBe("/");
    expect(view.getByRole("button", { name: "New Bot" })).toBeTruthy();
  });
});
