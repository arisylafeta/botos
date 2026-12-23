import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  type InfiniteData,
  QueryClient,
  QueryClientProvider,
  useInfiniteQuery,
} from "@tanstack/react-query";
import { act, cleanup, render } from "@testing-library/react";
import { ChannelItemContent } from "@/components/app-sidebar/channel-item-content";
import { agentListQueryOptions } from "@/lib/agents/queries";
import {
  resetLocalChannelBusy,
  useLocalChannelBusy,
} from "@/lib/channels/local-busy";
import { setChannelBusy } from "@/lib/channels/mutations";
import {
  type ChannelPage,
  type ChannelSummary,
  channelKeys,
} from "@/lib/channels/queries";
import { settleReactWork } from "./settle-react-work";

/**
 * A working sidebar row animates its Bot avatar in dance-only mode (`dancing`), never renders
 * `"Working"` text in place of its timestamp, keeps the blue unread dot intact, and flips
 * immediately when `setChannelBusy` is called — even without waiting on a WebSocket round-trip or
 * when a roster refetch overwrites transient server `busy`.
 */

let originalFetch: typeof fetch;

beforeAll(() => {
  GlobalRegistrator.register();
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(null, { status: 204 })) as unknown as typeof fetch;
});

afterEach(() => {
  cleanup();
  resetLocalChannelBusy();
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

function row(busy: boolean, unread = false) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(agentListQueryOptions().queryKey, []);
  return render(
    <QueryClientProvider client={client}>
      <ChannelItemContent
        busy={busy}
        emphasis="agent"
        lastMessageAt="2m"
        name="Personal Assistant"
        participantIds={["bot-1"]}
        preview="Plan the trip"
        unread={unread}
      />
    </QueryClientProvider>,
  );
}

test("a working sidebar row dances in dance-only mode, keeps its timestamp, and omits Working text", () => {
  const view = row(true, true);
  expect(view.getByText("2m")).toBeTruthy();
  expect(view.queryByText("Working")).toBeNull();
  expect(view.getByRole("img", { name: "Unread" })).toBeTruthy();
  expect(view.container.querySelector('[data-working="true"]')).not.toBeNull();
  expect(
    view.container.querySelector('[data-agent-status="dancing"]'),
  ).not.toBeNull();
});

test("once the Bot is done, the sidebar avatar returns to idle with its timestamp intact", () => {
  const view = row(false);
  expect(view.getByText("2m")).toBeTruthy();
  expect(view.queryByText("Working")).toBeNull();
  expect(view.container.querySelector('[data-working="true"]')).toBeNull();
  expect(
    view.container.querySelector('[data-agent-status="idle"]'),
  ).not.toBeNull();
});

test("the second line is the last message, or says nothing has been said yet", () => {
  expect(row(false).getByText("Plan the trip")).toBeTruthy();
  cleanup();
  const client = new QueryClient();
  client.setQueryData(agentListQueryOptions().queryKey, []);
  const empty = render(
    <QueryClientProvider client={client}>
      <ChannelItemContent
        emphasis="agent"
        name="Personal Assistant"
        participantIds={["bot-1"]}
        preview={null}
      />
    </QueryClientProvider>,
  );
  expect(empty.getByText("No messages yet")).toBeTruthy();
  expect(empty.getByText("Personal Assistant")).toBeTruthy();
});

test("setChannelBusy immediately flips sidebar busy on, patches React Query caches, survives refetch, and clears cleanly", async () => {
  const channel: ChannelSummary = {
    id: "chan-1",
    name: "Stoki",
    agentIds: ["bot-stoki"],
    threadId: "thread-1",
    active: true,
    summary: null,
    lastMessage: "Checking prices",
    lastMessageAt: "2026-12-23T00:00:00.000Z",
    lastMessageAgentId: "bot-stoki",
    createdAt: "2026-12-22T00:00:00.000Z",
    pinned: false,
    lastReadAt: null,
  };

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(agentListQueryOptions().queryKey, []);
  const initialData: InfiniteData<ChannelPage> = {
    pages: [{ channels: [channel], nextCursor: null }],
    pageParams: [""],
  };
  client.setQueryData(channelKeys.list(), initialData);

  function SidebarRowHarness() {
    const list = useInfiniteQuery({
      queryKey: channelKeys.list(),
      initialPageParam: "",
      queryFn: async (): Promise<ChannelPage> => ({
        channels: [channel],
        nextCursor: null,
      }),
      getNextPageParam: () => undefined,
      select: (data) => data.pages.flatMap((page) => page.channels),
    });
    const current = list.data?.[0];
    const locallyBusy = useLocalChannelBusy(current?.id, current?.agentIds[0]);
    const busy = locallyBusy || (current?.busy ?? false);
    if (!current) return null;
    return (
      <ChannelItemContent
        busy={busy}
        emphasis="agent"
        lastMessageAt="1m"
        name={current.name}
        participantIds={current.agentIds}
        preview={current.lastMessage}
      />
    );
  }

  const view = render(
    <QueryClientProvider client={client}>
      <SidebarRowHarness />
    </QueryClientProvider>,
  );

  // Starts idle.
  expect(view.container.querySelector('[data-working="true"]')).toBeNull();
  expect(
    view.container.querySelector('[data-agent-status="idle"]'),
  ).not.toBeNull();

  // Streaming starts -> sidebar flips to dancing IMMEDIATELY (synchronously, before wire answers)
  // and patches React Query cache.
  let startPromise: Promise<void> | undefined;
  act(() => {
    startPromise = setChannelBusy({
      channelId: "chan-1",
      busy: true,
      queryClient: client,
      agentId: "bot-stoki",
    });
  });
  await startPromise;

  expect(view.container.querySelector('[data-working="true"]')).not.toBeNull();
  expect(
    view.container.querySelector('[data-agent-status="dancing"]'),
  ).not.toBeNull();
  const cachedBusy = client.getQueryData<InfiniteData<ChannelPage>>(
    channelKeys.list(),
  );
  expect(cachedBusy?.pages[0]?.channels[0]?.busy).toBe(true);

  // Even if a roster refetch overwrites server data (which drops transient busy),
  // the local busy store keeps the sidebar avatar dancing without interruption.
  act(() => {
    client.setQueryData(channelKeys.list(), {
      pages: [
        { channels: [{ ...channel, busy: undefined }], nextCursor: null },
      ],
      pageParams: [""],
    } satisfies InfiniteData<ChannelPage>);
  });
  expect(view.container.querySelector('[data-working="true"]')).not.toBeNull();
  expect(
    view.container.querySelector('[data-agent-status="dancing"]'),
  ).not.toBeNull();

  // Streaming ends -> sidebar cleanly returns to idle & cache stays non-busy.
  let endPromise: Promise<void> | undefined;
  act(() => {
    endPromise = setChannelBusy({
      channelId: "chan-1",
      busy: false,
      queryClient: client,
      agentId: "bot-stoki",
    });
  });
  await endPromise;

  expect(view.container.querySelector('[data-working="true"]')).toBeNull();
  expect(
    view.container.querySelector('[data-agent-status="idle"]'),
  ).not.toBeNull();
  const cachedIdle = client.getQueryData<InfiniteData<ChannelPage>>(
    channelKeys.list(),
  );
  expect(cachedIdle?.pages[0]?.channels[0]?.busy ?? false).toBe(false);

  // Also confirm a cached `busy: true` flips explicitly to `false` when cleared.
  act(() => {
    void setChannelBusy({
      channelId: "chan-1",
      busy: true,
      queryClient: client,
    });
  });
  expect(
    client.getQueryData<InfiniteData<ChannelPage>>(channelKeys.list())?.pages[0]
      ?.channels[0]?.busy,
  ).toBe(true);
  act(() => {
    void setChannelBusy({
      channelId: "chan-1",
      busy: false,
      queryClient: client,
    });
  });
  expect(
    client.getQueryData<InfiniteData<ChannelPage>>(channelKeys.list())?.pages[0]
      ?.channels[0]?.busy,
  ).toBe(false);
});

test("a not-yet-listed Bot row (/bot route) dances via agentId fallback while streaming", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(agentListQueryOptions().queryKey, []);

  function BotStartRowHarness() {
    const busy = useLocalChannelBusy(undefined, "bot-fresh");
    return (
      <ChannelItemContent
        busy={busy}
        emphasis="agent"
        name="Fresh Bot"
        participantIds={["bot-fresh"]}
        preview={null}
      />
    );
  }

  const view = render(
    <QueryClientProvider client={client}>
      <BotStartRowHarness />
    </QueryClientProvider>,
  );

  expect(view.container.querySelector('[data-working="true"]')).toBeNull();

  let startPromise: Promise<void> | undefined;
  act(() => {
    startPromise = setChannelBusy({
      channelId: "brand-new-channel",
      busy: true,
      agentId: "bot-fresh",
    });
  });
  await startPromise;
  expect(view.container.querySelector('[data-working="true"]')).not.toBeNull();
  expect(
    view.container.querySelector('[data-agent-status="dancing"]'),
  ).not.toBeNull();

  let endPromise: Promise<void> | undefined;
  act(() => {
    endPromise = setChannelBusy({
      channelId: "brand-new-channel",
      busy: false,
      agentId: "bot-fresh",
    });
  });
  await endPromise;
  expect(view.container.querySelector('[data-working="true"]')).toBeNull();
});
