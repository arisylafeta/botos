import { afterEach, describe, expect, it, mock } from "bun:test";
import {
  chatBasePath,
  chatErrorReportPath,
  chatMessagesPath,
  chatStopPath,
  chatStreamPath,
  createBotChatTransport,
  fetchChatMessages,
  postToolOutput,
  reportChatRunError,
  stopChatRun,
} from "../src/lib/chat/transport";
import {
  CHAT_CSRF_HEADER,
  CHAT_CSRF_VALUE,
  messagePlainText,
  toBotChatMessage,
} from "../src/lib/chat/types";

describe("AI SDK chat transport", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("builds encoded endpoint paths", () => {
    expect(chatBasePath("t/1")).toBe("/api/chat/t%2F1");
    expect(chatMessagesPath("t/1")).toBe("/api/chat/t%2F1/messages");
    expect(chatStreamPath("t/1")).toBe("/api/chat/t%2F1/stream");
    expect(chatStopPath("t/1")).toBe("/api/chat/t%2F1/stop");
    expect(chatErrorReportPath("t/1")).toBe("/api/chat/t%2F1/error-report");
  });

  it("sends CSRF header and message payload via tryClient", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    globalThis.fetch = mock(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ url: String(input), init });
        return new Response("data: [DONE]\n\n", {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      },
    ) as unknown as typeof fetch;

    const transport = createBotChatTransport("thread-123");
    await transport.sendMessages({
      chatId: "thread-123",
      messages: [
        {
          id: "m1",
          role: "user",
          parts: [{ type: "text", text: "Hello Bot" }],
        },
      ],
      abortSignal: undefined,
      trigger: "submit-message",
      messageId: undefined,
      body: { modelOverride: "gpt-5" },
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("/api/chat/thread-123");
    expect(calls[0]?.init?.method).toBe("POST");
    expect(calls[0]?.init?.credentials).toBe("include");
    const headers = new Headers(calls[0]?.init?.headers);
    expect(headers.get(CHAT_CSRF_HEADER)).toBe(CHAT_CSRF_VALUE);
    const body = JSON.parse(String(calls[0]?.init?.body));
    expect(body).toEqual({
      message: {
        id: "m1",
        parts: [{ type: "text", text: "Hello Bot" }],
      },
      modelOverride: "gpt-5",
    });
  });

  it("targets /stream with CSRF header when reconnecting", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    globalThis.fetch = mock(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ url: String(input), init });
        return new Response(null, { status: 204 });
      },
    ) as unknown as typeof fetch;

    const transport = createBotChatTransport("thread-abc");
    await transport.reconnectToStream({ chatId: "thread-abc" });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("/api/chat/thread-abc/stream");
    expect(calls[0]?.init?.method).toBe("GET");
    const headers = new Headers(calls[0]?.init?.headers);
    expect(headers.get(CHAT_CSRF_HEADER)).toBe(CHAT_CSRF_VALUE);
  });

  it("loads messages and activeRun cleanly", async () => {
    globalThis.fetch = mock(async () =>
      Response.json({
        messages: [
          {
            id: "u1",
            threadId: "t1",
            runId: "r1",
            seq: 1,
            role: "user",
            parts: [{ type: "text", text: "Hi", state: "done" }],
            createdAt: "2026-12-21T00:00:00.000Z",
          },
        ],
        activeRun: { id: "r1", status: "waiting_input" },
      }),
    ) as unknown as typeof fetch;

    const res = await fetchChatMessages("t1");
    expect(res.activeRun).toEqual({ id: "r1", status: "waiting_input" });
    expect(res.messages).toHaveLength(1);
    const uiMsg = toBotChatMessage(res.messages[0]!);
    expect(messagePlainText(uiMsg)).toBe("Hi");
    expect(uiMsg.metadata?.runId).toBe("r1");
  });

  it("treats 409 on stopChatRun as already stopped", async () => {
    globalThis.fetch = mock(
      async () =>
        new Response(JSON.stringify({ error: "No active run" }), {
          status: 409,
        }),
    ) as unknown as typeof fetch;

    const res = await stopChatRun("t1");
    expect(res).toEqual({ stopped: false });
  });

  it("posts toolOutput with CSRF header", async () => {
    const captured: {
      url: string;
      body: unknown;
      csrf: string | null;
    } = { url: "", body: null, csrf: null };
    globalThis.fetch = mock(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        captured.url = String(input);
        captured.body = JSON.parse(String(init?.body));
        captured.csrf = new Headers(init?.headers).get(CHAT_CSRF_HEADER);
        return new Response("data: [DONE]\n\n", { status: 200 });
      },
    ) as unknown as typeof fetch;

    const res = await postToolOutput("t1", {
      runId: "run-9",
      toolCallId: "tc-1",
      output: { decision: "approved" },
    });
    expect(res.ok).toBe(true);
    expect(captured.url).toBe("/api/chat/t1");
    expect(captured.csrf).toBe(CHAT_CSRF_VALUE);
    expect(captured.body).toEqual({
      toolOutput: {
        runId: "run-9",
        toolCallId: "tc-1",
        output: { decision: "approved" },
      },
    });
  });

  it("sets retry: true on regenerate-message without dropping user message id", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    globalThis.fetch = mock(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ url: String(input), init });
        return new Response("data: [DONE]\n\n", {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      },
    ) as unknown as typeof fetch;

    const transport = createBotChatTransport("thread-retry");
    await transport.sendMessages({
      chatId: "thread-retry",
      messages: [
        {
          id: "u-99",
          role: "user",
          parts: [{ type: "text", text: "Retry me" }],
        },
      ],
      abortSignal: undefined,
      trigger: "regenerate-message",
      messageId: undefined,
      body: undefined,
    });

    expect(calls).toHaveLength(1);
    const body = JSON.parse(String(calls[0]?.init?.body));
    expect(body).toEqual({
      retry: true,
      message: {
        id: "u-99",
        parts: [{ type: "text", text: "Retry me" }],
      },
    });
  });

  it("posts error reports to /error-report with CSRF header", async () => {
    const captured: { url: string; body: unknown; csrf: string | null } = {
      url: "",
      body: null,
      csrf: null,
    };
    globalThis.fetch = mock(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        captured.url = String(input);
        captured.body = JSON.parse(String(init?.body));
        captured.csrf = new Headers(init?.headers).get(CHAT_CSRF_HEADER);
        return Response.json({ logged: true, category: "rate_limit" });
      },
    ) as unknown as typeof fetch;

    const result = await reportChatRunError("t1", {
      channelId: "ch-1",
      botId: "bot-1",
      category: "rate_limit",
      summary: "the model provider hit a rate limit",
      rawMessage: "429 Too Many Requests",
    });

    expect(result).toEqual({ logged: true, category: "rate_limit" });
    expect(captured.url).toBe("/api/chat/t1/error-report");
    expect(captured.csrf).toBe(CHAT_CSRF_VALUE);
  });
});
