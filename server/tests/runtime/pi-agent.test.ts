import { describe, expect, spyOn, test } from "bun:test";
import { type BaseEvent, EventType, type RunAgentInput } from "@ag-ui/client";
import type { StreamFn } from "@mariozechner/pi-agent-core";
import {
  type Api,
  type AssistantMessage,
  createAssistantMessageEventStream,
  type Model,
} from "@mariozechner/pi-ai";
import { finalize, lastValueFrom, of, toArray } from "rxjs";
import { z } from "zod";
import { buildAgents } from "../../src/agent-builder";
import { createPiRuntimeAgent, PiAgUiAgent } from "../../src/runtime";
import { sanitizePiMessageToolPairs } from "../../src/runtime/pi-agent";

const TEST_MODEL: Model<Api> = {
  id: "claude-sonnet-4-5",
  name: "Claude Sonnet 4.5",
  api: "anthropic-messages",
  provider: "anthropic",
  baseUrl: "https://api.anthropic.com",
  reasoning: true,
  input: ["text", "image"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 200_000,
  maxTokens: 16_384,
};

const EMPTY_USAGE = {
  input: 10,
  output: 20,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 30,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function makeAssistantMessage(
  overrides: Partial<AssistantMessage> = {},
): AssistantMessage {
  return {
    role: "assistant",
    content: [],
    api: TEST_MODEL.api,
    provider: TEST_MODEL.provider,
    model: TEST_MODEL.id,
    usage: EMPTY_USAGE,
    stopReason: "stop",
    timestamp: Date.now(),
    ...overrides,
  };
}

function makeInput(overrides: Partial<RunAgentInput> = {}): RunAgentInput {
  return {
    threadId: "thread-1",
    runId: "run-1",
    state: {},
    messages: [
      {
        id: "user-1",
        role: "user",
        content: "Hello Pi!",
      },
    ],
    tools: [],
    context: [],
    forwardedProps: {},
    ...overrides,
  };
}

async function collectEvents(agent: PiAgUiAgent, input: RunAgentInput) {
  return lastValueFrom(agent.run(input).pipe(toArray()));
}

describe("PiAgUiAgent (Pi → AG-UI runtime)", () => {
  test("clone() keeps pre-clone middlewares and isolates post-clone use() from the parent", async () => {
    const streamFn: StreamFn = () => {
      const stream = createAssistantMessageEventStream();
      queueMicrotask(() => {
        const finalMsg = makeAssistantMessage({
          content: [{ type: "text", text: "ok" }],
          stopReason: "stop",
        });
        stream.push({ type: "start", partial: finalMsg });
        stream.push({ type: "done", reason: "stop", message: finalMsg });
      });
      return stream;
    };
    const parent = createPiRuntimeAgent({
      agentId: "assistant",
      description: "Assistant",
      systemPrompt: "Be concise.",
      model: TEST_MODEL,
      apiKey: "test-key",
      streamFn,
    });
    const seen: string[] = [];
    parent.use((input, next) => {
      seen.push("pre-clone");
      return next.run(input);
    });

    const cloned = parent.clone();
    cloned.use((input, next) => {
      seen.push("post-clone");
      return next.run(input);
    });

    cloned.setMessages([{ id: "user-1", role: "user", content: "Hello" }]);
    await cloned.runAgent({ runId: "run-clone" });
    expect(seen).toEqual(["pre-clone", "post-clone"]);

    seen.length = 0;
    parent.setMessages([{ id: "user-2", role: "user", content: "Hello" }]);
    await parent.runAgent({ runId: "run-parent" });
    expect(seen).toEqual(["pre-clone"]);
  });

  test("translates text streaming deltas into AG-UI TEXT_MESSAGE_* events", async () => {
    const streamFn: StreamFn = () => {
      const stream = createAssistantMessageEventStream();
      queueMicrotask(() => {
        const partial = makeAssistantMessage({
          content: [{ type: "text", text: "" }],
        });
        stream.push({ type: "start", partial });
        stream.push({ type: "text_start", contentIndex: 0, partial });
        stream.push({
          type: "text_delta",
          contentIndex: 0,
          delta: "Hello ",
          partial: makeAssistantMessage({
            content: [{ type: "text", text: "Hello " }],
          }),
        });
        stream.push({
          type: "text_delta",
          contentIndex: 0,
          delta: "BotOS!",
          partial: makeAssistantMessage({
            content: [{ type: "text", text: "Hello BotOS!" }],
          }),
        });
        const finalMsg = makeAssistantMessage({
          content: [{ type: "text", text: "Hello BotOS!" }],
          stopReason: "stop",
        });
        stream.push({
          type: "text_end",
          contentIndex: 0,
          content: "Hello BotOS!",
          partial: finalMsg,
        });
        stream.push({ type: "done", reason: "stop", message: finalMsg });
      });
      return stream;
    };

    const agent = createPiRuntimeAgent({
      agentId: "assistant",
      description: "Assistant",
      systemPrompt: "Be concise.",
      model: TEST_MODEL,
      apiKey: "test-key",
      streamFn,
    });

    const events = await collectEvents(agent, makeInput());
    expect(events.map((e) => e.type)).toEqual([
      EventType.RUN_STARTED,
      EventType.TEXT_MESSAGE_START,
      EventType.TEXT_MESSAGE_CONTENT,
      EventType.TEXT_MESSAGE_CONTENT,
      EventType.TEXT_MESSAGE_END,
      EventType.RUN_FINISHED,
    ]);

    const startEvt = events[1] as unknown as {
      messageId: string;
      role: string;
    };
    const deltas = events
      .filter((e) => e.type === EventType.TEXT_MESSAGE_CONTENT)
      .map((e) => (e as unknown as { delta: string }).delta);
    expect(startEvt.role).toBe("assistant");
    expect(deltas.join("")).toBe("Hello BotOS!");
  });

  test("translates thinking/reasoning blocks into AG-UI REASONING_* events before text", async () => {
    const streamFn: StreamFn = () => {
      const stream = createAssistantMessageEventStream();
      queueMicrotask(() => {
        const partial = makeAssistantMessage({
          content: [{ type: "thinking", thinking: "" }],
        });
        stream.push({ type: "start", partial });
        stream.push({ type: "thinking_start", contentIndex: 0, partial });
        stream.push({
          type: "thinking_delta",
          contentIndex: 0,
          delta: "Step 1: analyze. ",
          partial,
        });
        stream.push({
          type: "thinking_delta",
          contentIndex: 0,
          delta: "Step 2: answer.",
          partial,
        });
        stream.push({
          type: "thinking_end",
          contentIndex: 0,
          content: "Step 1: analyze. Step 2: answer.",
          partial,
        });
        stream.push({ type: "text_start", contentIndex: 1, partial });
        stream.push({
          type: "text_delta",
          contentIndex: 1,
          delta: "42",
          partial,
        });
        const finalMsg = makeAssistantMessage({
          content: [
            { type: "thinking", thinking: "Step 1: analyze. Step 2: answer." },
            { type: "text", text: "42" },
          ],
          stopReason: "stop",
        });
        stream.push({
          type: "text_end",
          contentIndex: 1,
          content: "42",
          partial: finalMsg,
        });
        stream.push({ type: "done", reason: "stop", message: finalMsg });
      });
      return stream;
    };

    const agent = createPiRuntimeAgent({
      model: TEST_MODEL,
      apiKey: "test-key",
      thinkingLevel: "medium",
      streamFn,
    });

    const events = await collectEvents(agent, makeInput());
    expect(events.map((e) => e.type)).toEqual([
      EventType.RUN_STARTED,
      EventType.REASONING_START,
      EventType.REASONING_MESSAGE_START,
      EventType.REASONING_MESSAGE_CONTENT,
      EventType.REASONING_MESSAGE_CONTENT,
      EventType.REASONING_MESSAGE_END,
      EventType.REASONING_END,
      EventType.TEXT_MESSAGE_START,
      EventType.TEXT_MESSAGE_CONTENT,
      EventType.TEXT_MESSAGE_END,
      EventType.RUN_FINISHED,
    ]);

    const reasoningDeltas = events
      .filter((e) => e.type === EventType.REASONING_MESSAGE_CONTENT)
      .map((e) => (e as unknown as { delta: string }).delta);
    expect(reasoningDeltas.join("")).toBe("Step 1: analyze. Step 2: answer.");
  });

  test("executes server-side tool round-trip and forwards TOOL_CALL_* + TOOL_CALL_RESULT events", async () => {
    const receivedToolArgs: unknown[] = [];
    let turn = 0;

    const streamFn: StreamFn = (_model, context) => {
      turn += 1;
      const stream = createAssistantMessageEventStream();

      if (turn === 1) {
        queueMicrotask(() => {
          const toolCall = {
            type: "toolCall" as const,
            id: "tc-weather-1",
            name: "get_weather",
            arguments: { city: "Athens" },
          };
          const partialWithCall = makeAssistantMessage({
            content: [toolCall],
          });
          stream.push({ type: "start", partial: partialWithCall });
          stream.push({
            type: "toolcall_start",
            contentIndex: 0,
            partial: partialWithCall,
          });
          stream.push({
            type: "toolcall_delta",
            contentIndex: 0,
            delta: '{"city":',
            partial: partialWithCall,
          });
          stream.push({
            type: "toolcall_delta",
            contentIndex: 0,
            delta: '"Athens"}',
            partial: partialWithCall,
          });
          const finalMsg = makeAssistantMessage({
            content: [toolCall],
            stopReason: "toolUse",
          });
          stream.push({
            type: "toolcall_end",
            contentIndex: 0,
            toolCall,
            partial: finalMsg,
          });
          stream.push({ type: "done", reason: "toolUse", message: finalMsg });
        });
      } else {
        // Verify tool result reached Pi's second turn context
        const toolResultMsg = context.messages.find(
          (m) => m.role === "toolResult",
        );
        expect(toolResultMsg).toBeDefined();
        queueMicrotask(() => {
          const finalMsg = makeAssistantMessage({
            content: [{ type: "text", text: "It is 24C and sunny in Athens." }],
            stopReason: "stop",
          });
          stream.push({ type: "start", partial: finalMsg });
          stream.push({
            type: "text_start",
            contentIndex: 0,
            partial: finalMsg,
          });
          stream.push({
            type: "text_delta",
            contentIndex: 0,
            delta: "It is 24C and sunny in Athens.",
            partial: finalMsg,
          });
          stream.push({
            type: "text_end",
            contentIndex: 0,
            content: "It is 24C and sunny in Athens.",
            partial: finalMsg,
          });
          stream.push({ type: "done", reason: "stop", message: finalMsg });
        });
      }

      return stream;
    };

    const agent = createPiRuntimeAgent({
      model: TEST_MODEL,
      apiKey: "test-key",
      streamFn,
      tools: [
        {
          name: "get_weather",
          description: "Get weather for a city",
          parameters: z.object({ city: z.string() }),
          execute: async (args) => {
            receivedToolArgs.push(args);
            return { tempC: 24, condition: "sunny" };
          },
        },
      ],
    });

    const events = await collectEvents(agent, makeInput());
    expect(receivedToolArgs).toEqual([{ city: "Athens" }]);
    expect(events.map((e) => e.type)).toEqual([
      EventType.RUN_STARTED,
      EventType.TOOL_CALL_START,
      EventType.TOOL_CALL_ARGS,
      EventType.TOOL_CALL_ARGS,
      EventType.TOOL_CALL_END,
      EventType.TOOL_CALL_RESULT,
      EventType.TEXT_MESSAGE_START,
      EventType.TEXT_MESSAGE_CONTENT,
      EventType.TEXT_MESSAGE_END,
      EventType.RUN_FINISHED,
    ]);

    const resultEvent = events.find(
      (e) => e.type === EventType.TOOL_CALL_RESULT,
    ) as unknown as { toolCallId: string; content: string; role: string };
    expect(resultEvent.toolCallId).toBe("tc-weather-1");
    expect(resultEvent.role).toBe("tool");
    expect(JSON.parse(resultEvent.content)).toEqual({
      tempC: 24,
      condition: "sunny",
    });
  });

  test("delegates client-only AG-UI tools without emitting a synthetic tool result", async () => {
    const streamFn: StreamFn = () => {
      const stream = createAssistantMessageEventStream();
      queueMicrotask(() => {
        const toolCall = {
          type: "toolCall" as const,
          id: "tc-client-1",
          name: "open_modal",
          arguments: { title: "Confirm" },
        };
        const finalMsg = makeAssistantMessage({
          content: [toolCall],
          stopReason: "toolUse",
        });
        stream.push({ type: "start", partial: finalMsg });
        stream.push({
          type: "toolcall_start",
          contentIndex: 0,
          partial: finalMsg,
        });
        stream.push({
          type: "toolcall_end",
          contentIndex: 0,
          toolCall,
          partial: finalMsg,
        });
        stream.push({ type: "done", reason: "toolUse", message: finalMsg });
      });
      return stream;
    };

    const agent = createPiRuntimeAgent({
      model: TEST_MODEL,
      apiKey: "test-key",
      streamFn,
    });

    const events = await collectEvents(
      agent,
      makeInput({
        tools: [
          {
            name: "open_modal",
            description: "Open a confirmation modal in the UI",
            parameters: {
              type: "object",
              properties: { title: { type: "string" } },
              required: ["title"],
            },
          },
        ],
      }),
    );

    expect(events.map((e) => e.type)).toEqual([
      EventType.RUN_STARTED,
      EventType.TOOL_CALL_START,
      EventType.TOOL_CALL_ARGS,
      EventType.TOOL_CALL_END,
      EventType.RUN_FINISHED,
    ]);
  });

  test("emits RUN_ERROR and completes Observable cleanly on stream failure (never wedges thread lock)", async () => {
    let lockReleased = false;
    const streamFn: StreamFn = () => {
      const stream = createAssistantMessageEventStream();
      queueMicrotask(() => {
        const errorMsg = makeAssistantMessage({
          stopReason: "error",
          errorMessage: "Provider rate limit exceeded",
        });
        stream.push({ type: "error", reason: "error", error: errorMsg });
      });
      return stream;
    };

    const agent = createPiRuntimeAgent({
      model: TEST_MODEL,
      apiKey: "test-key",
      streamFn,
    });

    const events = await lastValueFrom(
      agent.run(makeInput()).pipe(
        finalize(() => {
          lockReleased = true;
        }),
        toArray(),
      ),
    );

    expect(lockReleased).toBe(true);
    expect(events.map((e) => e.type)).toEqual([
      EventType.RUN_STARTED,
      EventType.RUN_ERROR,
    ]);
    expect((events[1] as unknown as { message: string }).message).toContain(
      "Provider rate limit exceeded",
    );
  });

  test("emits RUN_ERROR with ABORTED and releases lock when aborted mid-stream", async () => {
    let lockReleased = false;
    const abortController = new AbortController();

    const streamFn: StreamFn = (_model, _ctx, options) => {
      const stream = createAssistantMessageEventStream();
      const partial = makeAssistantMessage({
        content: [{ type: "text", text: "Partial" }],
      });
      queueMicrotask(() => {
        stream.push({ type: "start", partial });
        stream.push({ type: "text_start", contentIndex: 0, partial });
        stream.push({
          type: "text_delta",
          contentIndex: 0,
          delta: "Partial",
          partial,
        });
        abortController.abort();
      });

      options?.signal?.addEventListener(
        "abort",
        () => {
          stream.push({
            type: "error",
            reason: "aborted",
            error: makeAssistantMessage({
              stopReason: "aborted",
              errorMessage: "Aborted by user",
            }),
          });
        },
        { once: true },
      );

      return stream;
    };

    const agent = createPiRuntimeAgent({
      model: TEST_MODEL,
      apiKey: "test-key",
      signal: abortController.signal,
      streamFn,
    });

    const events = await lastValueFrom(
      agent.run(makeInput()).pipe(
        finalize(() => {
          lockReleased = true;
        }),
        toArray(),
      ),
    );

    expect(lockReleased).toBe(true);
    expect(events[0]?.type).toBe(EventType.RUN_STARTED);
    expect(events[events.length - 1]?.type).toBe(EventType.RUN_ERROR);
    expect((events[events.length - 1] as { code?: string }).code).toBe(
      "ABORTED",
    );
    // Open text message span is cleanly closed before RUN_ERROR
    expect(events.some((e) => e.type === EventType.TEXT_MESSAGE_END)).toBe(
      true,
    );
  });

  test("emits RUN_ERROR and completes cleanly when provider credentials are missing", async () => {
    const agent = createPiRuntimeAgent({
      provider: "anthropic",
      env: {},
    });

    const events = await collectEvents(agent, makeInput());
    expect(events.map((e) => e.type)).toEqual([
      EventType.RUN_STARTED,
      EventType.RUN_ERROR,
    ]);
    expect((events[1] as { code?: string }).code).toBe(
      "PI_PROVIDER_AUTH_MISSING",
    );
  });

  test("sanitizes dangling tool calls and runs inline/attribute hooks before invoking Pi", async () => {
    const seenMessages: unknown[] = [];
    const streamFn: StreamFn = (_model, context) => {
      seenMessages.push(...context.messages);
      const stream = createAssistantMessageEventStream();
      queueMicrotask(() => {
        const finalMsg = makeAssistantMessage({
          content: [{ type: "text", text: "ok" }],
          stopReason: "stop",
        });
        stream.push({ type: "start", partial: finalMsg });
        stream.push({ type: "text_start", contentIndex: 0, partial: finalMsg });
        stream.push({
          type: "text_delta",
          contentIndex: 0,
          delta: "ok",
          partial: finalMsg,
        });
        stream.push({
          type: "text_end",
          contentIndex: 0,
          content: "ok",
          partial: finalMsg,
        });
        stream.push({ type: "done", reason: "stop", message: finalMsg });
      });
      return stream;
    };

    let inlineCalled = false;
    let attributeCalled = false;
    const agent = createPiRuntimeAgent({
      model: TEST_MODEL,
      apiKey: "test-key",
      streamFn,
      hooks: {
        inline: async (messages) => {
          inlineCalled = true;
          return messages;
        },
        attribute: (messages) => {
          attributeCalled = true;
          return messages;
        },
      },
    });

    const events = await collectEvents(
      agent,
      makeInput({
        messages: [
          {
            id: "a1",
            role: "assistant",
            content: "Let me check",
            toolCalls: [
              {
                id: "dangling-call-1",
                type: "function",
                function: { name: "stale_tool", arguments: "{}" },
              },
            ],
          },
          { id: "u2", role: "user", content: "Continue" },
        ],
      }),
    );

    expect(inlineCalled).toBe(true);
    expect(attributeCalled).toBe(true);
    expect(events[events.length - 1]?.type).toBe(EventType.RUN_FINISHED);
    // Dangling tool call should have been stripped by sanitizeSeededHistory
    const hasDanglingToolCall =
      JSON.stringify(seenMessages).includes("dangling-call-1");
    expect(hasDanglingToolCall).toBe(false);
  });

  test("unsubscribing one concurrent run only aborts its own Pi agent and does not disturb another run", async () => {
    const signals: AbortSignal[] = [];
    const streams: ReturnType<typeof createAssistantMessageEventStream>[] = [];

    const streamFn: StreamFn = (_model, _ctx, options) => {
      if (options?.signal) signals.push(options.signal);
      const stream = createAssistantMessageEventStream();
      streams.push(stream);
      return stream;
    };

    const agent = createPiRuntimeAgent({
      model: TEST_MODEL,
      apiKey: "test-key",
      streamFn,
    });

    const events2: BaseEvent[] = [];
    const sub1 = agent.run(makeInput({ runId: "run-1" })).subscribe();
    const run2Done = new Promise<void>((resolve) => {
      agent.run(makeInput({ runId: "run-2" })).subscribe({
        next: (e) => events2.push(e),
        complete: resolve,
      });
    });

    // Wait a tick for both Pi agents to start streaming
    await new Promise((r) => setTimeout(r, 15));
    expect(signals.length).toBe(2);

    // Unsubscribe run 1 — must abort only signal[0], never signal[1]
    sub1.unsubscribe();
    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(false);

    // Complete run 2 normally
    const finalMsg = makeAssistantMessage({
      content: [{ type: "text", text: "Run 2 succeeded" }],
      stopReason: "stop",
    });
    streams[1]?.push({ type: "start", partial: finalMsg });
    streams[1]?.push({
      type: "text_start",
      contentIndex: 0,
      partial: finalMsg,
    });
    streams[1]?.push({
      type: "text_delta",
      contentIndex: 0,
      delta: "Run 2 succeeded",
      partial: finalMsg,
    });
    streams[1]?.push({
      type: "text_end",
      contentIndex: 0,
      content: "Run 2 succeeded",
      partial: finalMsg,
    });
    streams[1]?.push({ type: "done", reason: "stop", message: finalMsg });

    await run2Done;
    expect(events2.map((e) => e.type)).toEqual([
      EventType.RUN_STARTED,
      EventType.TEXT_MESSAGE_START,
      EventType.TEXT_MESSAGE_CONTENT,
      EventType.TEXT_MESSAGE_END,
      EventType.RUN_FINISHED,
    ]);
  });

  test("buildAgents honors per-run runModel without leaking cross-provider apiKey or invoking planToolSearch", async () => {
    const prevHarness = process.env.PICKED_HARNESS_URL;
    const prevRuntime = process.env.SUPABOTS_RUNTIME;
    const prevBotosProvider = process.env.SUPABOTS_PROVIDER;
    const prevBotosModel = process.env.SUPABOTS_MODEL;
    const prevOpenAiBaseUrl = process.env.OPENAI_BASE_URL;
    const prevOpenRouterKey = process.env.OPENROUTER_API_KEY;
    delete process.env.PICKED_HARNESS_URL;
    delete process.env.SUPABOTS_RUNTIME;
    delete process.env.OPENROUTER_API_KEY;
    process.env.SUPABOTS_PROVIDER = "openrouter";
    process.env.SUPABOTS_MODEL = "should-not-override-run-model";

    const captured: {
      auth: string | null;
      body: {
        model?: string;
        tools?: { function?: { name?: string } }[];
      } | null;
    } = { auth: null, body: null };
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        captured.auth = request.headers.get("authorization");
        captured.body = (await request.json()) as typeof captured.body;
        const body = [
          `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: "gpt-4.1-mini", choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: null }] })}\n\n`,
          `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: "gpt-4.1-mini", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })}\n\n`,
          "data: [DONE]\n\n",
        ].join("");
        return new Response(body, {
          headers: { "content-type": "text/event-stream" },
        });
      },
    });
    process.env.OPENAI_BASE_URL = `http://127.0.0.1:${server.port}/v1`;

    try {
      // Create 20 searchable tools (above tool search threshold) to verify Pi skips planToolSearch
      const searchableTools = Array.from({ length: 20 }, (_, i) => ({
        name: `tool_${i}`,
        description: `Tool ${i}`,
        parameters: z.object({ q: z.string() }),
        searchable: true,
        ref: `test/tool_${i}`,
        execute: async () => "ok",
      }));

      const agents = await buildAgents(
        [
          {
            id: "general-assistant",
            name: "General Assistant",
            type: "built_in",
            systemPrompt: "Be helpful.",
          },
        ],
        { provider: "openai", defaultModel: "gpt-4.1" },
        "sk-openai-only-key",
        undefined,
        async () => searchableTools as never,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        async () => ({
          model: "gpt-4.1-mini",
          effort: "high",
          listed: true,
        }),
      );

      const agent = agents["general-assistant"];
      expect(agent).toBeInstanceOf(PiAgUiAgent);

      const events = await lastValueFrom(
        agent!.run(makeInput()).pipe(toArray()),
      );
      expect(events[events.length - 1]?.type).toBe(EventType.RUN_FINISHED);
      expect(captured.auth).toBe("Bearer sk-openai-only-key");
      expect(captured.body?.model).toBe("gpt-4.1-mini");
      // Must NOT inject search_tools
      expect(
        captured.body?.tools?.some(
          (t) => t.function?.name === "search_tools",
        ) ?? false,
      ).toBe(false);
    } finally {
      server.stop(true);
      if (prevHarness !== undefined)
        process.env.PICKED_HARNESS_URL = prevHarness;
      else delete process.env.PICKED_HARNESS_URL;
      if (prevRuntime !== undefined) process.env.SUPABOTS_RUNTIME = prevRuntime;
      else delete process.env.SUPABOTS_RUNTIME;
      if (prevBotosProvider !== undefined)
        process.env.SUPABOTS_PROVIDER = prevBotosProvider;
      else delete process.env.SUPABOTS_PROVIDER;
      if (prevBotosModel !== undefined)
        process.env.SUPABOTS_MODEL = prevBotosModel;
      else delete process.env.SUPABOTS_MODEL;
      if (prevOpenAiBaseUrl !== undefined)
        process.env.OPENAI_BASE_URL = prevOpenAiBaseUrl;
      else delete process.env.OPENAI_BASE_URL;
      if (prevOpenRouterKey !== undefined)
        process.env.OPENROUTER_API_KEY = prevOpenRouterKey;
      else delete process.env.OPENROUTER_API_KEY;
    }
  });

  test("buildAgents wires PiAgUiAgent as default built-in runtime while preserving remote AG-UI agents", async () => {
    const prevHarness = process.env.PICKED_HARNESS_URL;
    const prevRuntime = process.env.SUPABOTS_RUNTIME;
    delete process.env.PICKED_HARNESS_URL;
    delete process.env.SUPABOTS_RUNTIME;
    try {
      const agents = await buildAgents(
        [
          {
            id: "general-assistant",
            name: "General Assistant",
            type: "built_in",
            systemPrompt: "Be helpful.",
          },
          {
            id: "external-bot",
            name: "External Bot",
            type: "remote_ag_ui",
            endpoint: "http://external.internal/ag-ui",
            standingMessage: {
              id: "standing-role:external-bot",
              role: "system",
              content: "You are External Bot.",
            },
          },
        ],
        { provider: "anthropic", defaultModel: "claude-sonnet-4-5" },
        "sk-ant-test",
      );

      expect(agents["general-assistant"]).toBeInstanceOf(PiAgUiAgent);
      expect(agents["general-assistant"]?.clone()).toBeInstanceOf(PiAgUiAgent);
      expect(agents["external-bot"]).not.toBeInstanceOf(PiAgUiAgent);
    } finally {
      if (prevHarness !== undefined)
        process.env.PICKED_HARNESS_URL = prevHarness;
      if (prevRuntime !== undefined) process.env.SUPABOTS_RUNTIME = prevRuntime;
    }
  });

  test("sanitizePiMessageToolPairs strips orphaned/duplicate toolResults and synthesizes interrupted results for unmatched toolCalls", () => {
    const now = Date.now();
    const sanitized = sanitizePiMessageToolPairs([
      // Orphaned toolResult at start (no preceding assistant toolCall) -> dropped
      {
        role: "toolResult",
        toolCallId: "orphan-0",
        toolName: "web_search",
        content: [{ type: "text", text: "stale" }],
        isError: false,
        timestamp: now,
      },
      { role: "user", content: "Check weather", timestamp: now },
      // Assistant with two toolCalls: tc-1 answered twice, tc-2 unanswered before user message
      makeAssistantMessage({
        content: [
          {
            type: "toolCall",
            id: "tc-1",
            name: "get_weather",
            arguments: { city: "NYC" },
          },
          {
            type: "toolCall",
            id: "tc-2",
            name: "get_time",
            arguments: { city: "NYC" },
          },
        ],
        stopReason: "toolUse",
      }),
      {
        role: "toolResult",
        toolCallId: "tc-1",
        toolName: "get_weather",
        content: [{ type: "text", text: "72F" }],
        isError: false,
        timestamp: now,
      },
      // Duplicate tc-1 -> dropped
      {
        role: "toolResult",
        toolCallId: "tc-1",
        toolName: "get_weather",
        content: [{ type: "text", text: "duplicate" }],
        isError: false,
        timestamp: now,
      },
      // Mismatched toolCallId -> dropped
      {
        role: "toolResult",
        toolCallId: "toolu_stale_from_prior_run",
        toolName: "other_tool",
        content: [{ type: "text", text: "orphan" }],
        isError: false,
        timestamp: now,
      },
      // Next user message forces synthetic error toolResult for tc-2
      { role: "user", content: "Never mind, continue", timestamp: now },
      // Trailing assistant with unmatched toolCall at end of history -> synthetic error toolResult appended
      makeAssistantMessage({
        content: [
          {
            type: "toolCall",
            id: "tc-3",
            name: "run_query",
            arguments: {},
          },
        ],
        stopReason: "toolUse",
      }),
    ]);

    expect(sanitized.map((m) => m.role)).toEqual([
      "user",
      "assistant",
      "toolResult",
      "toolResult",
      "user",
      "assistant",
      "toolResult",
    ]);

    const res1 = sanitized[2] as { toolCallId: string; isError: boolean };
    expect(res1.toolCallId).toBe("tc-1");
    expect(res1.isError).toBe(false);

    const res2 = sanitized[3] as {
      toolCallId: string;
      toolName: string;
      isError: boolean;
      content: Array<{ type: string; text: string }>;
    };
    expect(res2.toolCallId).toBe("tc-2");
    expect(res2.toolName).toBe("get_time");
    expect(res2.isError).toBe(true);
    expect(res2.content[0]?.text).toBe(
      "[Tool execution was interrupted before completing.]",
    );

    const res3 = sanitized[6] as {
      toolCallId: string;
      toolName: string;
      isError: boolean;
      content: Array<{ type: string; text: string }>;
    };
    expect(res3.toolCallId).toBe("tc-3");
    expect(res3.toolName).toBe("run_query");
    expect(res3.isError).toBe(true);
    expect(res3.content[0]?.text).toBe(
      "[Tool execution was interrupted before completing.]",
    );
  });

  test("live steer during client/headless tool call yields cleanly without hallucinating and preserves unconsumed steer", async () => {
    let llmCalls = 0;
    let releaseStream: (() => void) | null = null;
    const streamStarted = new Promise<void>((resolve) => {
      releaseStream = resolve;
    });

    const streamFn: StreamFn = () => {
      llmCalls += 1;
      const stream = createAssistantMessageEventStream();
      queueMicrotask(() => {
        const partial = makeAssistantMessage({
          content: [
            {
              type: "toolCall",
              id: "tc-cmd-1",
              name: "computer_run_command",
              arguments: { command: "ls -la" },
            },
          ],
          stopReason: "toolUse",
        });
        stream.push({ type: "start", partial });
        stream.push({ type: "toolcall_start", contentIndex: 0, partial });
        releaseStream?.();
        setTimeout(() => {
          stream.push({
            type: "toolcall_end",
            contentIndex: 0,
            toolCall: {
              type: "toolCall",
              id: "tc-cmd-1",
              name: "computer_run_command",
              arguments: { command: "ls -la" },
            },
            partial,
          });
          stream.push({ type: "done", reason: "toolUse", message: partial });
          stream.end();
        }, 15);
      });
      return stream;
    };

    const agent = createPiRuntimeAgent({
      agentId: "devin",
      systemPrompt: "You are a developer bot.",
      model: TEST_MODEL,
      apiKey: "test-key",
      streamFn,
    });

    const runPromise = collectEvents(
      agent,
      makeInput({
        tools: [
          {
            name: "computer_run_command",
            description: "Run shell command",
            parameters: {
              type: "object",
              properties: { command: { type: "string" } },
              required: ["command"],
            },
          },
        ],
      }),
    );

    await streamStarted;
    expect(agent.steer("focus on auth first")).toBe(true);

    const events = await runPromise;
    expect(events.some((e) => e.type === EventType.RUN_FINISHED)).toBe(true);
    // Must yield after the client tool call (1 LLM call, NOT continuing with "Delegated to AG-UI client.")
    expect(llmCalls).toBe(1);
    // The steer message must be preserved for HeadlessToolsMiddleware's next segment!
    expect(agent.takeUnconsumedSteers()).toEqual(["focus on auth first"]);
    expect(agent.takeUnconsumedSteers()).toEqual([]);
  });

  test("buildAgents buffers live steers while between Pi steps and injects them on the next run segment", async () => {
    const seenInputs: RunAgentInput[] = [];
    const runSpy = spyOn(PiAgUiAgent.prototype, "run").mockImplementation(
      function (this: PiAgUiAgent, input: RunAgentInput) {
        seenInputs.push(input);
        return of({
          type: EventType.RUN_FINISHED,
          threadId: input.threadId,
          runId: input.runId,
        });
      },
    );

    try {
      const agents = await buildAgents(
        [
          {
            id: "devin",
            name: "Devin",
            type: "built_in",
            systemPrompt: "You are Devin.",
          },
        ],
        { provider: "anthropic", defaultModel: "claude-sonnet-4-5" },
        "test-key",
      );
      const devin = agents.devin as PiAgUiAgent;
      // Simulate user steering while HeadlessToolsMiddleware is executing computer_run_command (activeTurnAgent === null)
      expect(devin.steer("skip linting, run unit tests")).toBe(true);

      await lastValueFrom(
        devin
          .run(
            makeInput({
              messages: [
                { id: "u-1", role: "user", content: "Check the repo" },
                {
                  id: "t-1",
                  role: "tool",
                  toolCallId: "tc-1",
                  content: "exit 0",
                },
              ],
            }),
          )
          .pipe(toArray()),
      );

      expect(seenInputs).toHaveLength(1);
      const lastMsg = seenInputs[0]?.messages.at(-1);
      expect(lastMsg?.role).toBe("user");
      expect(lastMsg?.content).toBe("skip linting, run unit tests");
    } finally {
      runSpy.mockRestore();
    }
  });
});
