import { randomUUID } from "node:crypto";

export interface LlmStubHandle {
  /** Base URL including origin only (e.g. `http://127.0.0.1:54321`). Append `/v1` for `OPENAI_BASE_URL`. */
  url: string;
  /** Number of requests received so far. */
  requestCount: () => number;
  /** Stop the loopback server immediately. */
  stop: () => void;
}

type ChatMessage = {
  role?: string;
  content?: unknown;
  name?: string;
  tool_call_id?: string;
  tool_calls?: Array<{
    id?: string;
    type?: string;
    function?: { name?: string; arguments?: string };
  }>;
};

type ChatCompletionRequest = {
  model?: string;
  stream?: boolean;
  stream_options?: { include_usage?: boolean };
  messages?: ChatMessage[];
};

type StubPlan =
  | {
      kind: "text";
      text: string;
    }
  | {
      kind: "tool_call";
      prefixText?: string;
      toolName: string;
      toolArgs: Record<string, unknown>;
    };

export const E2E_CHART_TITLE = "Q4 Revenue by Team";
export const E2E_CHART_STREAM_TEXT = "Generating the Q4 revenue breakdown now.";
export const E2E_CHART_DONE_TEXT =
  "Here is your Q4 revenue breakdown rendered above.";
export const E2E_APPROVAL_TITLE = "Deploy release v2.4.0";
export const E2E_APPROVAL_COMMAND = "deploy --env staging --version 2.4.0";
export const E2E_APPROVAL_PROMPT_TEXT =
  "I need your approval before deploying release v2.4.0.";
export const E2E_APPROVAL_DONE_TEXT =
  "Approval received (approved). Deployment v2.4.0 completed cleanly.";
export const E2E_APPROVAL_DECLINED_TEXT =
  "Deployment v2.4.0 was declined and cancelled.";

function extractText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (
          part &&
          typeof part === "object" &&
          "text" in part &&
          typeof (part as { text?: unknown }).text === "string"
        ) {
          return (part as { text: string }).text;
        }
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

function findLastUserIndex(messages: ChatMessage[]): number {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === "user") return i;
  }
  return -1;
}

function findToolCallsInTurn(messages: ChatMessage[], afterIdx: number) {
  const calls = new Map<string, string>();
  const results = new Map<string, string>();
  for (let i = afterIdx + 1; i < messages.length; i += 1) {
    const msg = messages[i];
    if (!msg) continue;
    if (msg.role === "assistant" && Array.isArray(msg.tool_calls)) {
      for (const call of msg.tool_calls) {
        if (call.id && call.function?.name) {
          calls.set(call.id, call.function.name);
        }
      }
    }
    if (msg.role === "tool" && msg.tool_call_id) {
      results.set(msg.tool_call_id, extractText(msg.content));
    }
  }
  return { calls, results };
}

function decidePlan(messages: ChatMessage[]): StubPlan {
  const lastUserIdx = findLastUserIndex(messages);
  if (lastUserIdx === -1) {
    return { kind: "text", text: "Hello from deterministic E2E stub." };
  }

  const lastUserText = extractText(
    messages[lastUserIdx]?.content,
  ).toLowerCase();
  const { calls, results } = findToolCallsInTurn(messages, lastUserIdx);

  // Background helpers (skill chooser, titler, reviewer) use short non-streaming prompts.
  if (
    lastUserText.includes("short title") ||
    lastUserText.includes("conversation title") ||
    lastUserText.includes("title for this")
  ) {
    return { kind: "text", text: "E2E Smoke Test" };
  }

  // Turn 1: Chart / Gallery Card flow.
  if (
    lastUserText.includes("revenue") ||
    lastUserText.includes("bar chart") ||
    lastUserText.includes("chart")
  ) {
    for (const [id, name] of calls) {
      if (name === "showBarChart" && results.has(id)) {
        return { kind: "text", text: E2E_CHART_DONE_TEXT };
      }
    }
    return {
      kind: "tool_call",
      prefixText: E2E_CHART_STREAM_TEXT,
      toolName: "showBarChart",
      toolArgs: {
        title: E2E_CHART_TITLE,
        caption: "Sales leads, Engineering is closing the gap.",
        basis: "given",
        points: [
          { label: "Sales", value: 120 },
          { label: "Engineering", value: 95 },
          { label: "Support", value: 60 },
        ],
      },
    };
  }

  // Turn 2: waiting_input Approval Card flow.
  if (lastUserText.includes("deploy") || lastUserText.includes("approve")) {
    for (const [id, name] of calls) {
      if (name === "askApproval" && results.has(id)) {
        const resultText = results.get(id) ?? "";
        const declined = resultText.toLowerCase().includes("declined");
        return {
          kind: "text",
          text: declined ? E2E_APPROVAL_DECLINED_TEXT : E2E_APPROVAL_DONE_TEXT,
        };
      }
    }
    return {
      kind: "tool_call",
      prefixText: E2E_APPROVAL_PROMPT_TEXT,
      toolName: "askApproval",
      toolArgs: {
        title: E2E_APPROVAL_TITLE,
        summary: "Approve rolling out release v2.4.0 to staging.",
        command: E2E_APPROVAL_COMMAND,
        details: [
          { label: "Environment", value: "staging" },
          { label: "Version", value: "v2.4.0" },
        ],
        approveLabel: "Approve",
        rejectLabel: "Decline",
      },
    };
  }

  return {
    kind: "text",
    text: `Deterministic reply: ${extractText(messages[lastUserIdx]?.content)}`,
  };
}

function splitIntoChunks(text: string): string[] {
  const words = text.split(" ");
  return words.map((word, index) => (index === 0 ? word : ` ${word}`));
}

function sseFrame(payload: unknown): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

function buildStreamResponse(
  plan: StubPlan,
  model: string,
  includeUsage: boolean,
): Response {
  const encoder = new TextEncoder();
  const id = `chatcmpl-${randomUUID()}`;
  const created = Math.floor(Date.now() / 1000);

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (payload: unknown) => {
        controller.enqueue(encoder.encode(sseFrame(payload)));
      };

      const sendText = async (text: string) => {
        let first = true;
        for (const chunk of splitIntoChunks(text)) {
          send({
            id,
            object: "chat.completion.chunk",
            created,
            model,
            choices: [
              {
                index: 0,
                delta: {
                  ...(first ? { role: "assistant" } : {}),
                  content: chunk,
                },
                finish_reason: null,
              },
            ],
          });
          first = false;
          // Yield briefly so the browser genuinely observes progressive SSE streaming.
          await Bun.sleep(10);
        }
      };

      if (plan.kind === "text") {
        await sendText(plan.text);
        send({
          id,
          object: "chat.completion.chunk",
          created,
          model,
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        });
      } else {
        if (plan.prefixText) {
          await sendText(plan.prefixText);
        }
        const toolCallId = `call_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
        send({
          id,
          object: "chat.completion.chunk",
          created,
          model,
          choices: [
            {
              index: 0,
              delta: {
                ...(plan.prefixText ? {} : { role: "assistant" }),
                tool_calls: [
                  {
                    index: 0,
                    id: toolCallId,
                    type: "function",
                    function: { name: plan.toolName, arguments: "" },
                  },
                ],
              },
              finish_reason: null,
            },
          ],
        });
        send({
          id,
          object: "chat.completion.chunk",
          created,
          model,
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    function: { arguments: JSON.stringify(plan.toolArgs) },
                  },
                ],
              },
              finish_reason: null,
            },
          ],
        });
        send({
          id,
          object: "chat.completion.chunk",
          created,
          model,
          choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
        });
      }

      if (includeUsage) {
        send({
          id,
          object: "chat.completion.chunk",
          created,
          model,
          choices: [],
          usage: {
            prompt_tokens: 42,
            completion_tokens: 24,
            total_tokens: 66,
          },
        });
      }

      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache",
      connection: "keep-alive",
    },
  });
}

function buildJsonResponse(plan: StubPlan, model: string): Response {
  const id = `chatcmpl-${randomUUID()}`;
  const created = Math.floor(Date.now() / 1000);

  if (plan.kind === "tool_call") {
    const toolCallId = `call_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
    return Response.json({
      id,
      object: "chat.completion",
      created,
      model,
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content: plan.prefixText ?? null,
            tool_calls: [
              {
                id: toolCallId,
                type: "function",
                function: {
                  name: plan.toolName,
                  arguments: JSON.stringify(plan.toolArgs),
                },
              },
            ],
          },
          finish_reason: "tool_calls",
        },
      ],
      usage: { prompt_tokens: 42, completion_tokens: 24, total_tokens: 66 },
    });
  }

  return Response.json({
    id,
    object: "chat.completion",
    created,
    model,
    choices: [
      {
        index: 0,
        message: { role: "assistant", content: plan.text },
        finish_reason: "stop",
      },
    ],
    usage: { prompt_tokens: 42, completion_tokens: 24, total_tokens: 66 },
  });
}

/**
 * Starts a deterministic loopback OpenAI-compatible Chat Completions server
 * so Tier 3 E2E runs never call real OpenAI/Anthropic endpoints.
 */
export function startLlmStub(): LlmStubHandle {
  let count = 0;

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const { pathname } = new URL(request.url);

      if (pathname === "/v1/models" || pathname === "/models") {
        return Response.json({
          object: "list",
          data: [
            {
              id: "gpt-4o-mini",
              object: "model",
              created: 1700000000,
              owned_by: "e2e-stub",
            },
          ],
        });
      }

      if (
        request.method === "POST" &&
        (pathname === "/v1/chat/completions" ||
          pathname === "/chat/completions")
      ) {
        count += 1;
        const body = (await request
          .json()
          .catch(() => ({}))) as ChatCompletionRequest;
        const model = body.model ?? "gpt-4o-mini";
        const plan = decidePlan(body.messages ?? []);
        if (body.stream) {
          return buildStreamResponse(
            plan,
            model,
            Boolean(body.stream_options?.include_usage),
          );
        }
        return buildJsonResponse(plan, model);
      }

      return Response.json(
        {
          error: {
            message: `Unhandled stub route: ${request.method} ${pathname}`,
          },
        },
        { status: 404 },
      );
    },
  });

  return {
    url: `http://127.0.0.1:${server.port}`,
    requestCount: () => count,
    stop: () => {
      server.stop(true);
    },
  };
}
