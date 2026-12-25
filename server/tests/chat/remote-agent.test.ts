import { describe, expect, test } from "bun:test";
import { EventType } from "@ag-ui/client";
import { lastValueFrom, toArray } from "rxjs";
import {
  discoverRemoteMastraAgent,
  RemoteMastraAgent,
} from "../../src/agents/remote-mastra-agent";
import {
  BotUnreachableError,
  sayingWhenUnreachable,
} from "../../src/agents/unreachable";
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

  test("forwards assistant toolCalls and populates toolName on tool-result messages across turns", async () => {
    let sentBody: { messages?: Array<{ role: string; content: unknown }> } = {};
    const fetchFn = Object.assign(
      async (_input: string | URL | Request, init?: RequestInit) => {
        sentBody = JSON.parse(String(init?.body ?? "{}"));
        return sseResponseFromChunks([
          `data: ${JSON.stringify({ type: "text-delta", payload: { text: "All set." } })}\n\n`,
        ]);
      },
      { preconnect: () => {} },
    ) as typeof fetch;

    const agent = new RemoteMastraAgent({
      agentId: "bot-1",
      remoteAgentId: "research",
      baseUrl: "https://mastra.example.test",
      resourceId: "bot-1",
      fetch: fetchFn,
    });

    await lastValueFrom(
      agent
        .run({
          threadId: "t-2",
          runId: "r-2",
          state: {},
          messages: [
            { id: "m-1", role: "user", content: "Check status" },
            {
              id: "m-2",
              role: "assistant",
              content: "",
              toolCalls: [
                {
                  id: "tc-9",
                  type: "function",
                  function: {
                    name: "get_status",
                    arguments: '{"env":"prod"}',
                  },
                },
              ],
            },
            {
              id: "m-3",
              role: "tool",
              toolCallId: "tc-9",
              content: '{"healthy":true}',
            },
          ],
          tools: [],
          context: [],
          forwardedProps: {},
        })
        .pipe(toArray()),
    );

    expect(sentBody.messages).toEqual([
      { role: "user", content: "Check status" },
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "tc-9",
            toolName: "get_status",
            args: { env: "prod" },
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "tc-9",
            toolName: "get_status",
            result: '{"healthy":true}',
          },
        ],
      },
    ]);
  });

  test("maps tool-error to TOOL_CALL_RESULT and stops on malformed frames or tool-call-suspended", async () => {
    const encoder = new TextEncoder();
    const fetchMalformed = Object.assign(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                encoder.encode(
                  `${JSON.stringify({
                    type: "tool-error",
                    payload: {
                      toolCallId: "tc-err",
                      error: { message: "rate limited" },
                    },
                  })}\u001e{bad-json}\u001e${JSON.stringify({
                    type: "text-delta",
                    payload: { text: "must not emit" },
                  })}\u001e`,
                ),
              );
              controller.close();
            },
          }),
          { status: 200 },
        ),
      { preconnect: () => {} },
    ) as typeof fetch;

    const agent = new RemoteMastraAgent({
      agentId: "bot-1",
      remoteAgentId: "research",
      baseUrl: "https://mastra.example.test",
      resourceId: "bot-1",
      fetch: fetchMalformed,
    });

    const events = await lastValueFrom(
      agent
        .run({
          threadId: "t-3",
          runId: "r-3",
          state: {},
          messages: [],
          tools: [],
          context: [],
          forwardedProps: {},
        })
        .pipe(toArray()),
    );

    expect(events.map((e) => e.type)).toEqual([
      EventType.RUN_STARTED,
      EventType.TOOL_CALL_RESULT,
      EventType.RUN_ERROR,
    ]);
    expect(events[1]).toMatchObject({
      toolCallId: "tc-err",
      content: "rate limited",
    });

    const fetchSuspended = Object.assign(
      async () =>
        sseResponseFromChunks([
          `data: ${JSON.stringify({ type: "tool-call-suspended", payload: {} })}\n\n`,
        ]),
      { preconnect: () => {} },
    ) as typeof fetch;

    const suspendedEvents = await lastValueFrom(
      new RemoteMastraAgent({
        agentId: "bot-1",
        remoteAgentId: "research",
        baseUrl: "https://mastra.example.test",
        resourceId: "bot-1",
        fetch: fetchSuspended,
      })
        .run({
          threadId: "t-4",
          runId: "r-4",
          state: {},
          messages: [],
          tools: [],
          context: [],
          forwardedProps: {},
        })
        .pipe(toArray()),
    );
    expect(suspendedEvents.map((e) => e.type)).toEqual([
      EventType.RUN_STARTED,
      EventType.RUN_ERROR,
    ]);
  });

  test("abortRun completes cleanly without RUN_ERROR and unreachable fetch triggers sayingWhenUnreachable", async () => {
    const fetchSlow = Object.assign(
      async (_input: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("Aborted", "AbortError"));
          });
        }),
      { preconnect: () => {} },
    ) as typeof fetch;

    const abortable = new RemoteMastraAgent({
      agentId: "bot-1",
      remoteAgentId: "research",
      baseUrl: "https://mastra.example.test",
      resourceId: "bot-1",
      fetch: fetchSlow,
    });
    const runPromise = lastValueFrom(
      abortable
        .run({
          threadId: "t-5",
          runId: "r-5",
          state: {},
          messages: [],
          tools: [],
          context: [],
          forwardedProps: {},
        })
        .pipe(toArray()),
    );
    abortable.abortRun();
    const abortedEvents = await runPromise;
    expect(abortedEvents.map((e) => e.type)).toEqual([EventType.RUN_STARTED]);

    const fetchDown = Object.assign(
      async () => {
        const err = Object.assign(new Error("connect ECONNREFUSED"), {
          code: "ECONNREFUSED",
        });
        throw err;
      },
      { preconnect: () => {} },
    ) as typeof fetch;

    const wrapped = sayingWhenUnreachable(
      new RemoteMastraAgent({
        agentId: "bot-1",
        remoteAgentId: "research",
        baseUrl: "https://mastra.example.test",
        resourceId: "bot-1",
        fetch: fetchDown,
      }),
      { id: "bot-1", name: "Research Bot" },
    );

    await expect(
      lastValueFrom(
        wrapped
          .run({
            threadId: "t-6",
            runId: "r-6",
            state: {},
            messages: [],
            tools: [],
            context: [],
            forwardedProps: {},
          })
          .pipe(toArray()),
      ),
    ).rejects.toBeInstanceOf(BotUnreachableError);
  });
});
