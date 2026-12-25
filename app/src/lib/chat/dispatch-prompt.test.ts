import { describe, expect, mock, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import {
  type ChannelPage,
  type ChannelSummary,
  channelKeys,
} from "@/lib/channels/queries";
import {
  dispatchPromptToThread,
  findDirectChannelInRoster,
  resolveOrCreateDirectChannel,
} from "./dispatch-prompt";

function makeChannel(overrides: Partial<ChannelSummary> = {}): ChannelSummary {
  return {
    id: "chan-1",
    threadId: "thread-1",
    name: "Atlas",
    agentIds: ["bot-1"],
    active: true,
    task: false,
    createdAt: "2026-12-25T10:00:00.000Z",
    lastMessageAt: "2026-12-25T12:00:00.000Z",
    ...overrides,
  } as ChannelSummary;
}

describe("findDirectChannelInRoster", () => {
  test("selects the most recent active 1-agent non-task channel for a bot", () => {
    const channels = [
      makeChannel({
        id: "chan-task",
        threadId: "thread-task",
        task: true,
        lastMessageAt: "2026-12-25T15:00:00.000Z",
      }),
      makeChannel({
        id: "chan-group",
        threadId: "thread-group",
        agentIds: ["bot-1", "bot-2"],
        lastMessageAt: "2026-12-25T16:00:00.000Z",
      }),
      makeChannel({
        id: "chan-inactive",
        threadId: "thread-inactive",
        active: false,
        lastMessageAt: "2026-12-25T17:00:00.000Z",
      }),
      makeChannel({
        id: "chan-older",
        threadId: "thread-older",
        lastMessageAt: "2026-12-25T11:00:00.000Z",
      }),
      makeChannel({
        id: "chan-latest",
        threadId: "thread-latest",
        lastMessageAt: "2026-12-25T14:00:00.000Z",
      }),
    ];

    const best = findDirectChannelInRoster("bot-1", channels);
    expect(best?.id).toBe("chan-latest");
    expect(best?.threadId).toBe("thread-latest");
  });
});

describe("resolveOrCreateDirectChannel", () => {
  test("reuses existing roster direct channel before checking localStorage or creating", async () => {
    const queryClient = new QueryClient();
    const page: ChannelPage = {
      channels: [
        makeChannel({
          id: "chan-roster",
          threadId: "thread-roster",
          agentIds: ["bot-1"],
        }),
      ],
      nextCursor: null,
    };
    queryClient.setQueryData(channelKeys.list(), {
      pages: [page],
      pageParams: [""],
    });

    const getConversationFn = mock(async () => {
      throw new Error("should not call getConversation");
    });
    const createConversationFn = mock(async () => {
      throw new Error("should not call createConversation");
    });
    const readRemembered = mock(() => ({
      channelId: "chan-stale",
      threadId: "thread-stale",
    }));
    const writeRemembered = mock(() => {});

    const resolved = await resolveOrCreateDirectChannel("bot-1", {
      queryClient,
      getConversationFn: getConversationFn as never,
      createConversationFn: createConversationFn as never,
      readRemembered,
      writeRemembered,
    });

    expect(resolved).toEqual({
      channelId: "chan-roster",
      threadId: "thread-roster",
      created: false,
    });
    expect(getConversationFn).not.toHaveBeenCalled();
    expect(createConversationFn).not.toHaveBeenCalled();
    expect(readRemembered).not.toHaveBeenCalled();
    expect(writeRemembered).toHaveBeenCalledWith("bot-1", {
      channelId: "chan-roster",
      threadId: "thread-roster",
    });
  });

  test("creates a new direct channel when neither roster nor localStorage has one", async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(channelKeys.list(), {
      pages: [{ channels: [], nextCursor: null }],
      pageParams: [""],
    });

    const createConversationFn = mock(async () => ({
      conversation: {
        id: "chan-new",
        threadId: "thread-new",
        botIds: ["bot-2"],
        active: true,
        task: false,
        createdAt: "2026-12-25T18:00:00.000Z",
      },
    }));
    const writeRemembered = mock(() => {});

    const resolved = await resolveOrCreateDirectChannel("bot-2", {
      queryClient,
      createConversationFn: createConversationFn as never,
      readRemembered: () => null,
      writeRemembered,
    });

    expect(resolved).toEqual({
      channelId: "chan-new",
      threadId: "thread-new",
      created: true,
    });
    expect(createConversationFn).toHaveBeenCalledTimes(1);
    expect(writeRemembered).toHaveBeenCalledWith("bot-2", {
      channelId: "chan-new",
      threadId: "thread-new",
    });
  });
});

describe("dispatchPromptToThread", () => {
  test("cancels SSE stream body immediately on 200 ok", async () => {
    const cancel = mock(async () => {});
    const fetchClient = mock(async () => ({
      ok: true,
      status: 200,
      body: { cancel },
    }));

    await dispatchPromptToThread("thread-1", "Check deploys", {
      fetchClient: fetchClient as never,
      createId: () => "msg-1",
    });

    expect(fetchClient).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  test("steers active run on HTTP 409", async () => {
    const fetchClient = mock(async () => ({
      ok: false,
      status: 409,
      json: async () => ({}),
    }));
    const steerRun = mock(async () => ({ steered: true }));

    await dispatchPromptToThread("thread-1", "Adjust scope", {
      fetchClient: fetchClient as never,
      steerRun: steerRun as never,
      createId: () => "msg-2",
    });

    expect(steerRun).toHaveBeenCalledWith("thread-1", "Adjust scope");
  });

  test("throws server error message on failure", async () => {
    const fetchClient = mock(async () => ({
      ok: false,
      status: 500,
      json: async () => ({ error: "Bot offline" }),
    }));

    await expect(
      dispatchPromptToThread("thread-1", "Hello", {
        fetchClient: fetchClient as never,
        createId: () => "msg-3",
      }),
    ).rejects.toThrow("Bot offline");
  });
});
