import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import {
  botThreadKey,
  parseRememberedBotChannel,
  threadToUse,
  useBotThread,
} from "../src/lib/copilot/bot-thread";

function makeConversation(
  overrides: Partial<{
    id: string;
    name: string;
    botIds: string[];
    threadId: string;
    active: boolean;
    lastMessageAt: string | null;
  }> = {},
) {
  return {
    id: "channel_1",
    name: "Helper",
    botIds: ["bot-a"],
    threadId: "thread_1",
    active: true,
    lastMessageAt: null,
    ...overrides,
  };
}

describe("botThreadKey", () => {
  test("is the same key for the same agent every time", () => {
    expect(botThreadKey("bot-a")).toBe(botThreadKey("bot-a"));
  });

  test("is namespaced rather than the bare agent id", () => {
    const key = botThreadKey("bot-a");
    expect(key).not.toBe("bot-a");
    expect(key).toContain("bot-a");
  });

  test("two agents never collide", () => {
    expect(botThreadKey("bot-a")).not.toBe(botThreadKey("bot-b"));
  });
});

describe("parseRememberedBotChannel", () => {
  test("parses a stored JSON channelId + threadId record", () => {
    expect(
      parseRememberedBotChannel(
        JSON.stringify({ channelId: "channel_1", threadId: "thread_1" }),
      ),
    ).toEqual({ channelId: "channel_1", threadId: "thread_1" });
  });

  test("rejects legacy bare thread-id strings so they upgrade to a real channel", () => {
    expect(
      parseRememberedBotChannel("550e8400-e29b-41d4-a716-446655440000"),
    ).toBeNull();
    expect(parseRememberedBotChannel("default:thread_123")).toBeNull();
  });

  test("rejects malformed JSON, missing fields, and blank values", () => {
    expect(parseRememberedBotChannel(null)).toBeNull();
    expect(parseRememberedBotChannel("{bad json")).toBeNull();
    expect(
      parseRememberedBotChannel(JSON.stringify({ channelId: "channel_1" })),
    ).toBeNull();
    expect(
      parseRememberedBotChannel(JSON.stringify({ threadId: "thread_1" })),
    ).toBeNull();
    expect(
      parseRememberedBotChannel(
        JSON.stringify({ channelId: "   ", threadId: "thread_1" }),
      ),
    ).toBeNull();
  });
});

describe("threadToUse", () => {
  test("a remembered thread confirmed present is kept", () => {
    expect(threadToUse({ remembered: "t1", known: true })).toBe("remembered");
  });

  test("a remembered thread confirmed absent is replaced", () => {
    expect(threadToUse({ remembered: "t1", known: false })).toBe("fresh");
  });

  test("a remembered thread is kept when the check itself could not be completed", () => {
    expect(threadToUse({ remembered: "t1", known: undefined })).toBe(
      "remembered",
    );
  });

  test("with nothing remembered, every outcome of the check starts fresh", () => {
    expect(threadToUse({ remembered: null, known: true })).toBe("fresh");
    expect(threadToUse({ remembered: null, known: false })).toBe("fresh");
    expect(threadToUse({ remembered: null, known: undefined })).toBe("fresh");
  });
});

describe("useBotThread", () => {
  const originalFetch = global.fetch;

  beforeAll(() => {
    GlobalRegistrator.register();
  });

  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    global.fetch = originalFetch;
  });

  afterAll(() => {
    GlobalRegistrator.unregister();
  });

  function installFetch(
    handler: (
      url: string,
      method: string,
      body: unknown,
    ) => Response | Promise<Response>,
  ) {
    const calls: Array<{ url: string; method: string; body: unknown }> = [];
    global.fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        const method = (init?.method ?? "GET").toUpperCase();
        const body =
          typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
        calls.push({ url, method, body });
        return handler(url, method, body);
      },
      { preconnect: originalFetch.preconnect },
    );
    return calls;
  }

  test("creates a real direct channel when nothing is remembered and persists it", async () => {
    let createdCount = 0;
    const made = makeConversation({
      id: "channel_new",
      threadId: "thread_new",
    });
    const calls = installFetch((url, method) => {
      if (method === "POST" && url.endsWith("/conversations")) {
        return Response.json({ conversation: made }, { status: 201 });
      }
      throw new Error(`Unexpected ${method} ${url}`);
    });

    const { result } = renderHook(() =>
      useBotThread("bot-a", {
        onChannelCreated: () => {
          createdCount += 1;
        },
      }),
    );

    await waitFor(() => expect(result.current.channelId).toBe("channel_new"));
    expect(result.current.threadId).toBe("thread_new");
    expect(result.current.channel?.agentIds).toEqual(["bot-a"]);
    expect(result.current.history).toBe("ready");
    expect(result.current.error).toBeNull();
    expect(createdCount).toBe(1);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.method).toBe("POST");
    expect(calls[0]?.body).toEqual({ botIds: ["bot-a"] });
    expect(
      parseRememberedBotChannel(
        window.localStorage.getItem(botThreadKey("bot-a")),
      ),
    ).toEqual({ channelId: "channel_new", threadId: "thread_new" });
  });

  test("ignores a legacy bare thread-id string and creates a real direct channel", async () => {
    window.localStorage.setItem(
      botThreadKey("bot-a"),
      "550e8400-e29b-41d4-a716-446655440000",
    );
    const made = makeConversation({
      id: "channel_upgraded",
      threadId: "thread_upgraded",
    });
    const calls = installFetch((url, method) => {
      if (method === "POST" && url.endsWith("/conversations")) {
        return Response.json({ conversation: made }, { status: 201 });
      }
      throw new Error(`Unexpected ${method} ${url}`);
    });

    const { result } = renderHook(() => useBotThread("bot-a"));

    await waitFor(() =>
      expect(result.current.channelId).toBe("channel_upgraded"),
    );
    expect(calls.every((call) => call.method === "POST")).toBe(true);
    expect(result.current.threadId).toBe("thread_upgraded");
  });

  test("verifies and reuses a remembered direct channel without creating a new one", async () => {
    window.localStorage.setItem(
      botThreadKey("bot-a"),
      JSON.stringify({ channelId: "channel_saved", threadId: "thread_saved" }),
    );
    const existing = makeConversation({
      id: "channel_saved",
      threadId: "thread_saved",
    });
    const calls = installFetch((url, method) => {
      if (method === "GET" && url.endsWith("/conversations/channel_saved")) {
        return Response.json({ conversation: existing });
      }
      throw new Error(`Unexpected ${method} ${url}`);
    });

    const { result } = renderHook(() => useBotThread("bot-a"));

    await waitFor(() => expect(result.current.channelId).toBe("channel_saved"));
    expect(result.current.threadId).toBe("thread_saved");
    expect(result.current.history).toBe("ready");
    expect(result.current.error).toBeNull();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.method).toBe("GET");
  });

  test("replaces a remembered channel that returns 404", async () => {
    window.localStorage.setItem(
      botThreadKey("bot-a"),
      JSON.stringify({ channelId: "channel_gone", threadId: "thread_gone" }),
    );
    const made = makeConversation({
      id: "channel_fresh",
      threadId: "thread_fresh",
    });
    installFetch((url, method) => {
      if (method === "GET" && url.endsWith("/conversations/channel_gone")) {
        return Response.json({ detail: "Not found" }, { status: 404 });
      }
      if (method === "POST" && url.endsWith("/conversations")) {
        return Response.json({ conversation: made }, { status: 201 });
      }
      throw new Error(`Unexpected ${method} ${url}`);
    });

    const { result } = renderHook(() => useBotThread("bot-a"));

    await waitFor(() => expect(result.current.channelId).toBe("channel_fresh"));
    expect(result.current.threadId).toBe("thread_fresh");
    expect(
      parseRememberedBotChannel(
        window.localStorage.getItem(botThreadKey("bot-a")),
      ),
    ).toEqual({ channelId: "channel_fresh", threadId: "thread_fresh" });
  });

  test("replaces a remembered channel whose bot does not match or is inactive", async () => {
    window.localStorage.setItem(
      botThreadKey("bot-a"),
      JSON.stringify({ channelId: "channel_stale", threadId: "thread_stale" }),
    );
    const made = makeConversation({
      id: "channel_replacement",
      threadId: "thread_replacement",
    });
    installFetch((url, method) => {
      if (method === "GET" && url.endsWith("/conversations/channel_stale")) {
        return Response.json({
          conversation: makeConversation({
            id: "channel_stale",
            botIds: ["bot-other"],
            active: true,
          }),
        });
      }
      if (method === "POST" && url.endsWith("/conversations")) {
        return Response.json({ conversation: made }, { status: 201 });
      }
      throw new Error(`Unexpected ${method} ${url}`);
    });

    const { result } = renderHook(() => useBotThread("bot-a"));

    await waitFor(() =>
      expect(result.current.channelId).toBe("channel_replacement"),
    );
  });

  test("keeps a remembered channel with history unavailable on transient 502", async () => {
    window.localStorage.setItem(
      botThreadKey("bot-a"),
      JSON.stringify({ channelId: "channel_saved", threadId: "thread_saved" }),
    );
    installFetch((url, method) => {
      if (method === "GET" && url.endsWith("/conversations/channel_saved")) {
        return Response.json({ detail: "Unavailable" }, { status: 502 });
      }
      throw new Error(`Unexpected ${method} ${url}`);
    });

    const { result } = renderHook(() => useBotThread("bot-a"));

    await waitFor(() => expect(result.current.channelId).toBe("channel_saved"));
    expect(result.current.threadId).toBe("thread_saved");
    expect(result.current.history).toBe("unavailable");
    expect(result.current.error).toBeNull();
  });

  test("surfaces an error instead of inventing a fake thread when creation fails, and recovers on retry", async () => {
    let attempts = 0;
    installFetch((url, method) => {
      if (method === "POST" && url.endsWith("/conversations")) {
        attempts += 1;
        if (attempts === 1) {
          return Response.json({ detail: "Boom" }, { status: 500 });
        }
        return Response.json(
          {
            conversation: makeConversation({
              id: "channel_recovered",
              threadId: "thread_recovered",
            }),
          },
          { status: 201 },
        );
      }
      throw new Error(`Unexpected ${method} ${url}`);
    });

    const { result } = renderHook(() => useBotThread("bot-a"));

    await waitFor(() =>
      expect(result.current.error).toBe("Couldn't start a conversation."),
    );
    expect(result.current.channelId).toBeUndefined();
    expect(result.current.threadId).toBeUndefined();

    act(() => {
      result.current.startNew();
    });

    await waitFor(() =>
      expect(result.current.channelId).toBe("channel_recovered"),
    );
    expect(result.current.threadId).toBe("thread_recovered");
    expect(result.current.error).toBeNull();
  });

  test("startNew creates a fresh channel and leaves the existing channel intact if creation fails", async () => {
    let postCount = 0;
    installFetch((url, method) => {
      if (method === "POST" && url.endsWith("/conversations")) {
        postCount += 1;
        if (postCount === 1) {
          return Response.json(
            {
              conversation: makeConversation({
                id: "channel_1",
                threadId: "thread_1",
              }),
            },
            { status: 201 },
          );
        }
        if (postCount === 2) {
          return Response.json({ detail: "Fail" }, { status: 500 });
        }
        return Response.json(
          {
            conversation: makeConversation({
              id: "channel_2",
              threadId: "thread_2",
            }),
          },
          { status: 201 },
        );
      }
      throw new Error(`Unexpected ${method} ${url}`);
    });

    const { result } = renderHook(() => useBotThread("bot-a"));
    await waitFor(() => expect(result.current.channelId).toBe("channel_1"));

    act(() => {
      result.current.startNew();
    });
    await waitFor(() => expect(postCount).toBe(2));
    expect(result.current.channelId).toBe("channel_1");
    expect(result.current.error).toBeNull();

    act(() => {
      result.current.startNew();
    });
    await waitFor(() => expect(result.current.channelId).toBe("channel_2"));
    expect(result.current.threadId).toBe("thread_2");
  });
});
