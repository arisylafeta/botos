import { describe, expect, test } from "bun:test";
import { EventType } from "@ag-ui/client";
import { lastValueFrom, toArray } from "rxjs";
import { discoverRemoteMastraAgent } from "../../src/agents/remote-mastra-agent";
import { streamRemoteAgentChunks } from "../../src/chat/remote-agent";
import type { ChatStreamChunk } from "../../src/chat/types";

function sseResponseFromChunks(chunks: string[], status = 200): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status,
    headers: { "content-type": "text/event-stream" },
  });
}

describe("streamRemoteAgentChunks", () => {
  test("parses split SSE frames, reasoning, text, tool calls, tool results, and finish", async () => {
    const events = [
      { type: "RUN_STARTED", runId: "remote-run-1" },
      { type: "REASONING_MESSAGE_CONTENT", messageId: "rs-1", delta: "plan" },
      { type: "TOOL_CALL_START", toolCallId: "tc-1", toolCallName: "lookup" },
      { type: "TOOL_CALL_ARGS", toolCallId: "tc-1", delta: '{"q":"bo' },
      { type: "TOOL_CALL_ARGS", toolCallId: "tc-1", delta: 'tos"}' },
      { type: "TOOL_CALL_END", toolCallId: "tc-1" },
      { type: "TOOL_CALL_RESULT", toolCallId: "tc-1", content: '{"ok":true}' },
      { type: "TEXT_MESSAGE_START", messageId: "m-1" },
      { type: "TEXT_MESSAGE_CONTENT", messageId: "m-1", delta: "Done." },
      { type: "TEXT_MESSAGE_END", messageId: "m-1" },
      { type: "RUN_FINISHED" },
    ];
    const wire = events
      .map((e) => `data: ${JSON.stringify(e)}\r\n\r\n`)
      .join("");
    // Split mid-frame across arbitrary boundaries to test streaming frame assembly.
    const slices = [
      wire.slice(0, 31),
      wire.slice(31, 145),
      wire.slice(145, 310),
      wire.slice(310),
    ];

    let capturedBody = "";
    const fetchFn = Object.assign(
      async (_url: URL | RequestInfo, init?: RequestInit) => {
        capturedBody = String(init?.body ?? "");
        return sseResponseFromChunks(slices);
      },
      { preconnect: () => {} },
    ) as typeof fetch;

    const chunks: ChatStreamChunk[] = [];
    for await (const chunk of streamRemoteAgentChunks({
      kind: "remote_ag_ui",
      endpoint: "https://agent.example.test/ag-ui",
      threadId: "t-remote",
      runId: "r-remote",
      messages: [{ id: "u-1", role: "user", content: "hi" }],
      fetchFn,
    })) {
      chunks.push(chunk);
    }

    expect(JSON.parse(capturedBody)).toMatchObject({
      threadId: "t-remote",
      runId: "r-remote",
      forwardedProps: { adapter: "remote_ag_ui" },
    });

    expect(chunks.some((c) => c.type === "start")).toBe(true);
    expect(chunks.find((c) => c.type === "reasoning-delta")).toMatchObject({
      type: "reasoning-delta",
      id: "rs-1",
      delta: "plan",
    });
    expect(chunks.find((c) => c.type === "tool-input-available")).toMatchObject(
      {
        type: "tool-input-available",
        toolCallId: "tc-1",
        toolName: "lookup",
        input: { q: "botos" },
      },
    );
    expect(
      chunks.find((c) => c.type === "tool-output-available"),
    ).toMatchObject({
      type: "tool-output-available",
      toolCallId: "tc-1",
      output: { ok: true },
    });
    expect(chunks.find((c) => c.type === "text-delta")).toMatchObject({
      type: "text-delta",
      id: "m-1",
      delta: "Done.",
    });
    expect(chunks.at(-1)).toMatchObject({
      type: "finish",
      finishReason: "stop",
    });
  });

  test("maps RUN_ERROR events to AI SDK error chunks", async () => {
    const fetchFn = Object.assign(
      async () =>
        sseResponseFromChunks([
          `data: ${JSON.stringify({ type: "RUN_ERROR", message: "boom" })}\n\n`,
        ]),
      { preconnect: () => {} },
    ) as typeof fetch;

    const chunks: ChatStreamChunk[] = [];
    for await (const chunk of streamRemoteAgentChunks({
      kind: "remote_mastra",
      endpoint: "https://agent.example.test/mastra",
      threadId: "t-err",
      runId: "r-err",
      messages: [],
      fetchFn,
    })) {
      chunks.push(chunk);
    }

    expect(chunks).toEqual([{ type: "error", errorText: "boom" }]);
  });

  test("throws on non-OK HTTP status", async () => {
    const fetchFn = Object.assign(
      async () => new Response("bad gateway", { status: 502 }),
      { preconnect: () => {} },
    ) as typeof fetch;

    await expect(async () => {
      for await (const _chunk of streamRemoteAgentChunks({
        kind: "remote_ag_ui",
        endpoint: "https://agent.example.test/ag-ui",
        threadId: "t-502",
        runId: "r-502",
        messages: [],
        fetchFn,
      })) {
        // drain
      }
    }).toThrow("HTTP 502");
  });
});

describe("RemoteMastraAgent (zero-SDK fetch adapter)", () => {
  test("discovers preferred/fallback agent and streams RS-delimited Mastra chunks as AG-UI events", async () => {
    const seenUrls: string[] = [];
    const fetchFn = Object.assign(
      async (input: string | URL | Request) => {
        const url = String(input);
        seenUrls.push(url);
        if (url.endsWith("/api/agents")) {
          return Response.json({
            research: { name: "Research" },
            other: { name: "Other" },
          });
        }
        if (url.endsWith("/api/agents/research/stream")) {
          const encoder = new TextEncoder();
          const body = new ReadableStream<Uint8Array>({
            start(controller) {
              const frames = [
                {
                  type: "tool-call",
                  payload: {
                    toolCallId: "tc-1",
                    toolName: "lookup",
                    args: { q: "supabots" },
                  },
                },
                {
                  type: "tool-result",
                  payload: { toolCallId: "tc-1", result: { ok: true } },
                },
                { type: "text-delta", payload: { text: "Hello " } },
                { type: "text-delta", payload: { text: "Mastra!" } },
              ];
              controller.enqueue(
                encoder.encode(
                  `${frames.map((f) => JSON.stringify(f)).join("\u001e")}\u001e`,
                ),
              );
              controller.close();
            },
          });
          return new Response(body, {
            status: 200,
            headers: { "content-type": "text/plain" },
          });
        }
        return new Response("not found", { status: 404 });
      },
      { preconnect: () => {} },
    ) as typeof fetch;

    const agent = await discoverRemoteMastraAgent({
      agentId: "bot-1",
      baseUrl: "https://mastra.example.test/",
      preferredAgentId: "research",
      fetch: fetchFn,
    });
    expect(agent).not.toBeNull();

    const events = await lastValueFrom(
      agent!
        .run({
          threadId: "t-1",
          runId: "r-1",
          state: {},
          messages: [{ id: "m-1", role: "user", content: "Hi" }],
          tools: [],
          context: [],
          forwardedProps: {},
        })
        .pipe(toArray()),
    );

    expect(seenUrls).toEqual([
      "https://mastra.example.test/api/agents",
      "https://mastra.example.test/api/agents/research/stream",
    ]);
    expect(events.map((e) => e.type)).toEqual([
      EventType.RUN_STARTED,
      EventType.TOOL_CALL_START,
      EventType.TOOL_CALL_ARGS,
      EventType.TOOL_CALL_END,
      EventType.TOOL_CALL_RESULT,
      EventType.TEXT_MESSAGE_START,
      EventType.TEXT_MESSAGE_CONTENT,
      EventType.TEXT_MESSAGE_CONTENT,
      EventType.TEXT_MESSAGE_END,
      EventType.RUN_FINISHED,
    ]);
  });

  test("returns null when Mastra advertises no agents", async () => {
    const fetchFn = Object.assign(async () => Response.json({}), {
      preconnect: () => {},
    }) as typeof fetch;
    const agent = await discoverRemoteMastraAgent({
      agentId: "bot-1",
      baseUrl: "https://mastra.example.test",
      fetch: fetchFn,
    });
    expect(agent).toBeNull();
  });
});
