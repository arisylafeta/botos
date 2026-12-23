import { describe, expect, test } from "bun:test";
import {
  clearLastBotChat,
  LAST_BOT_CHAT_STORAGE_KEY,
  lastBotChatNavigateOptions,
  parseLastBotChat,
  readLastBotChat,
  resolveLastBotChatTarget,
  saveLastBotChat,
} from "@/lib/channels/last-bot-chat";
import type { ChannelSummary } from "@/lib/channels/queries";

function makeChannel(
  overrides: Partial<ChannelSummary> & { id: string },
): ChannelSummary {
  return {
    name: "Helper",
    agentIds: ["bot-1"],
    threadId: `thread-${overrides.id}`,
    active: true,
    lastMessageAt: "2026-01-01T10:00:00.000Z",
    summary: null,
    lastMessage: null,
    lastMessageAgentId: null,
    createdAt: "2026-01-01T09:00:00.000Z",
    pinned: false,
    lastReadAt: null,
    ...overrides,
  };
}

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
  };
}

describe("last-bot-chat persistence", () => {
  test("saves, reads, and clears channel and bot targets", () => {
    const storage = memoryStorage();
    expect(readLastBotChat(storage)).toBeNull();

    saveLastBotChat(
      { kind: "channel", channelId: "ch-1", agentId: "bot-1" },
      storage,
    );
    expect(readLastBotChat(storage)).toEqual({
      kind: "channel",
      channelId: "ch-1",
      agentId: "bot-1",
    });

    saveLastBotChat({ kind: "bot", agentId: "bot-2" }, storage);
    expect(readLastBotChat(storage)).toEqual({ kind: "bot", agentId: "bot-2" });

    clearLastBotChat(storage);
    expect(readLastBotChat(storage)).toBeNull();
  });

  test("parses plain route strings as well as JSON and rejects invalid payloads", () => {
    expect(parseLastBotChat("/channel/ch-42")).toEqual({
      kind: "channel",
      channelId: "ch-42",
    });
    expect(parseLastBotChat("/bot?agent=bot-9")).toEqual({
      kind: "bot",
      agentId: "bot-9",
    });
    expect(parseLastBotChat("")).toBeNull();
    expect(parseLastBotChat("not-json")).toBeNull();
    expect(parseLastBotChat('{"kind":"channel","channelId":"   "}')).toBeNull();
    expect(parseLastBotChat('{"kind":"unknown"}')).toBeNull();
  });

  test("uses the expected storage key", () => {
    const storage = memoryStorage();
    saveLastBotChat({ kind: "channel", channelId: "ch-99" }, storage);
    expect(storage.getItem(LAST_BOT_CHAT_STORAGE_KEY)).toBe(
      JSON.stringify({ kind: "channel", channelId: "ch-99" }),
    );
  });
});

describe("resolveLastBotChatTarget", () => {
  const bots = [
    { id: "bot-1", packageBotId: undefined },
    { id: "bot-2", packageBotId: undefined },
  ];

  test("redirects to saved last Bot chat when it still exists", () => {
    const channels = [
      makeChannel({
        id: "ch-old",
        agentIds: ["bot-1"],
        lastMessageAt: "2026-01-01T10:00:00.000Z",
      }),
      makeChannel({
        id: "ch-new",
        agentIds: ["bot-2"],
        lastMessageAt: "2026-01-02T12:00:00.000Z",
      }),
    ];

    const target = resolveLastBotChatTarget({
      saved: { kind: "channel", channelId: "ch-old", agentId: "bot-1" },
      bots,
      channels,
    });

    expect(target).toEqual({
      kind: "channel",
      channelId: "ch-old",
      agentId: "bot-1",
    });
    expect(lastBotChatNavigateOptions(target!)).toEqual({
      to: "/channel/$channelId",
      params: { channelId: "ch-old" },
      replace: true,
    });
  });

  test("falls back to most recently active direct Bot chat when no saved chat exists", () => {
    const channels = [
      makeChannel({
        id: "ch-group",
        agentIds: ["bot-1", "bot-2"],
        lastMessageAt: "2026-01-05T12:00:00.000Z",
      }),
      makeChannel({
        id: "ch-task",
        agentIds: ["bot-1"],
        task: true,
        lastMessageAt: "2026-01-04T12:00:00.000Z",
      }),
      makeChannel({
        id: "ch-older",
        agentIds: ["bot-1"],
        lastMessageAt: "2026-01-01T10:00:00.000Z",
      }),
      makeChannel({
        id: "ch-recent",
        agentIds: ["bot-2"],
        lastMessageAt: "2026-01-03T15:00:00.000Z",
      }),
    ];

    const target = resolveLastBotChatTarget({
      saved: null,
      bots,
      channels,
    });

    expect(target).toEqual({
      kind: "channel",
      channelId: "ch-recent",
      agentId: "bot-2",
    });
  });

  test("falls back to most recently active Bot chat when saved chat was deleted or inactive", () => {
    const channels = [
      makeChannel({
        id: "ch-deleted",
        agentIds: ["bot-1"],
        active: false,
        lastMessageAt: "2026-01-04T12:00:00.000Z",
      }),
      makeChannel({
        id: "ch-active",
        agentIds: ["bot-2"],
        lastMessageAt: "2026-01-02T12:00:00.000Z",
      }),
    ];

    expect(
      resolveLastBotChatTarget({
        saved: { kind: "channel", channelId: "ch-missing", agentId: "bot-1" },
        bots,
        channels,
      }),
    ).toEqual({
      kind: "channel",
      channelId: "ch-active",
      agentId: "bot-2",
    });

    expect(
      resolveLastBotChatTarget({
        saved: { kind: "channel", channelId: "ch-deleted", agentId: "bot-1" },
        bots,
        channels,
      }),
    ).toEqual({
      kind: "channel",
      channelId: "ch-active",
      agentId: "bot-2",
    });
  });

  test("upgrades a saved bot target to its direct channel once one exists, or opens /bot?agent=", () => {
    expect(
      resolveLastBotChatTarget({
        saved: { kind: "bot", agentId: "bot-2" },
        bots,
        channels: [],
      }),
    ).toEqual({ kind: "bot", agentId: "bot-2" });

    expect(
      resolveLastBotChatTarget({
        saved: { kind: "bot", agentId: "bot-2" },
        bots,
        channels: [makeChannel({ id: "ch-2", agentIds: ["bot-2"] })],
      }),
    ).toEqual({ kind: "channel", channelId: "ch-2", agentId: "bot-2" });
  });

  test("returns null when zero Bots exist", () => {
    expect(
      resolveLastBotChatTarget({
        saved: { kind: "channel", channelId: "ch-1", agentId: "bot-1" },
        bots: [],
        channels: [],
      }),
    ).toBeNull();
  });
});
