import { createHash } from "node:crypto";
import { HttpAgent, type Message, type RunAgentInput } from "@ag-ui/client";
import { EventSchemas } from "@ag-ui/core/schemas";
import { PLAN_RUN_COMPLETED } from "@openbot/toolkit/turn-types";
import type { Subscription } from "rxjs";
import {
  clearDesktopConnectionFailure,
  recordDesktopConnectionFailure,
} from "../desktop-connection-failure";

type PlanPromptPart =
  | { type: "text"; text: string }
  | { type: "file"; mediaType: string; data: URL | string | Uint8Array }
  | { type: "tool-call"; toolCallId: string; toolName: string; input: unknown }
  | {
      type: "tool-result";
      toolCallId: string;
      output: { type: string; reason?: string; value?: unknown };
    };

type Options = {
  prompt: (
    | { role: "system"; content: string }
    | { role: "user" | "assistant" | "tool"; content: PlanPromptPart[] }
  )[];
  tools?: {
    type: string;
    name: string;
    description?: string;
    inputSchema?: unknown;
  }[];
  toolChoice?: { type: string };
  maxOutputTokens?: number;
  abortSignal?: AbortSignal;
  [key: string]: unknown;
};

type PlanUsage = {
  inputTokens: Record<
    "total" | "noCache" | "cacheRead" | "cacheWrite",
    number | undefined
  >;
  outputTokens: Record<"total" | "text" | "reasoning", number | undefined>;
};

type Part =
  | { type: "stream-start"; warnings: unknown[] }
  | { type: "text-start" | "text-end" | "tool-input-end"; id: string }
  | { type: "text-delta" | "tool-input-delta"; id: string; delta: string }
  | { type: "tool-input-start"; id: string; toolName: string }
  | { type: "tool-call"; toolCallId: string; toolName: string; input: string }
  | {
      type: "finish";
      finishReason: { unified: "tool-calls" | "stop"; raw: undefined };
      usage: PlanUsage;
    }
  | { type: "error"; error: unknown };

type GenerateResult = {
  content: (
    | { type: "text"; text: string }
    | { type: "tool-call"; toolCallId: string; toolName: string; input: string }
  )[];
  finishReason: { unified: "tool-calls" | "stop"; raw: undefined };
  usage: PlanUsage;
  warnings: unknown[];
};

type StreamResult = { stream: ReadableStream<Part> };

export type PlanLanguageModel = {
  readonly specificationVersion: "v3";
  readonly provider: string;
  readonly modelId: string;
  readonly supportedUrls:
    | PromiseLike<Record<string, RegExp[]>>
    | Record<string, RegExp[]>;
  doGenerate(options: Options): Promise<GenerateResult>;
  doStream(options: Options): Promise<StreamResult>;
};

export type PlanModelConfig = {
  provider: "chatgpt" | "claude";
  /** Resolved from the deployment's installed harness, never an agent registration. */
  endpoint: URL;
  token: string;
};
export { PLAN_RUN_COMPLETED };

/** A plan is an explicit desktop credential choice, not an API-key fallback. */
export function planModelForEnvironment(
  environment: Record<string, string | undefined>,
): PlanModelConfig | undefined {
  const claude = !!environment.CLAUDE_CODE_OAUTH_TOKEN?.trim();
  const chatgpt = !!environment.CHATGPT_AUTH_FILE?.trim();
  if (!claude && !chatgpt) return undefined;
  if (claude && chatgpt)
    throw new Error("Choose one model plan for built-in Bots.");
  const image = environment.PICKED_HARNESS_IMAGE?.trim() ?? "";
  const address = environment.PICKED_HARNESS_URL?.trim();
  // When no external harness is configured, BotOS's built-in Pi runtime handles
  // CLAUDE_CODE_OAUTH_TOKEN natively without requiring an external agent-claude-sdk container.
  if (
    claude &&
    !image &&
    !address &&
    environment.PICKED_HARNESS_SOURCE?.trim() !== "byo" &&
    environment.SUPABOTS_RUNTIME?.trim().toLowerCase() !== "copilotkit"
  ) {
    return undefined;
  }
  const harness = claude ? "agent-claude-sdk" : "agent-langgraph-agui";
  if (
    environment.PICKED_HARNESS_SOURCE?.trim() === "byo" ||
    !new RegExp(`(?:^|/)(?:openbot-)?${harness}(?::|@|$)`).test(image)
  ) {
    throw new Error(
      `The selected plan requires the installed ${harness} harness for built-in Bots.`,
    );
  }
  const token = environment.MANAGED_AGENT_TOKEN?.trim();
  if (!address || !token)
    throw new Error(
      "The selected plan's owned harness endpoint and token are missing.",
    );
  const endpoint = new URL(address);
  if (
    !["http:", "https:"].includes(endpoint.protocol) ||
    endpoint.username ||
    endpoint.password
  ) {
    throw new Error(
      "The selected plan's harness must have an HTTP endpoint without URL credentials.",
    );
  }
  if (claude)
    endpoint.pathname = `${endpoint.pathname.replace(/\/$/, "")}/model`;
  return { provider: claude ? "claude" : "chatgpt", endpoint, token };
}

const UNKNOWN_USAGE: GenerateResult["usage"] = {
  inputTokens: {
    total: undefined,
    noCache: undefined,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: undefined, text: undefined, reasoning: undefined },
};

/**
 * The conversation as the plan's harness is sent it.
 *
 * A user message that is only words goes as one string, the shape a browser sends every Bot. Sent
 * as parts, the Claude harness put each part in a block of its own, and Claude Code reads the last
 * block it is sent as what was typed at its own prompt: a message that started with the command
 * the `/` menu puts there ("/tide-report lighthouses") was taken for a slash command of Claude
 * Code's, answered "Unknown command: /tide-report", and never reached the model. A message with an
 * image still goes as parts, and the harness closes such a replay itself (`conversation_content`
 * in agent-claude-sdk/src/replay.py).
 */
export function planMessages(prompt: Options["prompt"]): Message[] {
  const messages: Message[] = [];
  for (const [index, message] of prompt.entries()) {
    const id = `prompt-${index}`;
    if (message.role === "system") {
      messages.push({ id, role: "system", content: message.content });
    } else if (
      message.role === "user" &&
      message.content.every((part: { type: string }) => part.type === "text")
    ) {
      messages.push({
        id,
        role: "user",
        content: message.content
          .map((part: { type: string; text?: string }) =>
            part.type === "text" ? (part.text ?? "") : "",
          )
          .join("\n\n"),
      });
    } else if (message.role === "user") {
      messages.push({
        id,
        role: "user",
        content: message.content.map((part) => {
          if (part.type === "text") return { type: "text", text: part.text };
          if (part.type !== "file")
            throw new Error(
              `Plan models cannot receive ${part.type} attachments.`,
            );
          if (!part.mediaType.startsWith("image/"))
            throw new Error(
              `Plan models cannot receive ${part.mediaType} attachments.`,
            );
          const data = part.data;
          return {
            type: "image",
            source:
              data instanceof URL
                ? { type: "url", value: data.href, mimeType: part.mediaType }
                : {
                    type: "data",
                    value:
                      typeof data === "string"
                        ? data
                        : Buffer.from(data).toString("base64"),
                    mimeType: part.mediaType,
                  },
          };
        }),
      });
    } else if (message.role === "assistant") {
      const toolCalls = message.content.flatMap((part) =>
        part.type === "tool-call"
          ? [
              {
                id: part.toolCallId,
                type: "function" as const,
                function: {
                  name: part.toolName,
                  arguments: JSON.stringify(part.input),
                },
              },
            ]
          : [],
      );
      messages.push({
        id,
        role: "assistant",
        content: message.content
          .flatMap((part) => (part.type === "text" ? [part.text] : []))
          .join(""),
        ...(toolCalls.length ? { toolCalls } : {}),
      });
    } else {
      for (const part of message.content) {
        if (part.type !== "tool-result")
          throw new Error(
            "Plan models do not execute provider approval requests.",
          );
        const output = part.output;
        const content =
          output.type === "execution-denied"
            ? `Tool execution denied: ${output.reason ?? "not approved"}`
            : typeof output.value === "string"
              ? output.value
              : JSON.stringify(output.value);
        messages.push({
          id: `result-${part.toolCallId}`,
          role: "tool",
          toolCallId: part.toolCallId,
          content,
        });
      }
    }
  }
  return messages;
}

/** Model transport only. BuiltInAgent still validates and executes every server tool. */
export class PlanModel implements PlanLanguageModel {
  readonly specificationVersion = "v3";
  readonly provider: string;
  readonly modelId: string;
  readonly supportedUrls = {};
  private readonly threadId: string;
  private pendingTools: string[] = [];
  private streaming = false;

  constructor(
    private readonly config: PlanModelConfig,
    private readonly botId: string,
    input: Pick<RunAgentInput, "threadId">,
    frontendTools: ReadonlySet<string> = new Set(),
    signal?: AbortSignal,
    /**
     * The model and effort from the plan's own listing, picked by the person or the middle of the
     * plan's line. Absent: the harness falls back to a model its plan offers.
     */
    private readonly choice?: { model: string; reasoningEffort?: string },
  ) {
    this.provider = `openbot-${config.provider}-plan`;
    this.modelId = config.provider;
    // Separate SDK/checkpoint state for two Bots in the same channel, stable across tool continuations.
    this.threadId = createHash("sha256")
      .update(JSON.stringify([botId, input.threadId]))
      .digest("hex");
    signal?.addEventListener(
      "abort",
      async () => {
        if (
          config.provider !== "claude" ||
          (!this.streaming && this.pendingTools.length === 0)
        )
          return;
        // A normal frontend-tool boundary must keep the SDK query for the next HTTP
        // continuation. Stop, a cancelled server tool, and the step limit must not.
        if (
          signal.reason === PLAN_RUN_COMPLETED &&
          this.pendingTools.some((name) => frontendTools.has(name))
        )
          return;
        try {
          const response = await fetch(
            `${config.endpoint.href.replace(/\/$/, "")}/cancel`,
            {
              method: "POST",
              redirect: "error",
              signal: AbortSignal.timeout(5000),
              headers: {
                "content-type": "application/json",
                "x-openbot-agent-token": config.token,
              },
              body: JSON.stringify({ threadId: this.threadId }),
            },
          );
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
        } catch {
          // No request details: the URL and token belong to the deployment. The
          // harness's finite query timeout remains its final cleanup boundary.
          console.error("The owned Claude model query could not be cancelled.");
        }
      },
      { once: true },
    );
  }

  async doGenerate(options: Options): Promise<GenerateResult> {
    const { stream } = await this.doStream(options);
    const content: GenerateResult["content"] = [];
    const texts = new Map<string, { type: "text"; text: string }>();
    let finish: Extract<Part, { type: "finish" }> | undefined;
    const reader = stream.getReader();
    let streamDone = false;
    try {
      while (true) {
        const { done, value: part } = await reader.read();
        if (done) {
          streamDone = true;
          break;
        }
        if (part.type === "text-start") {
          const text = { type: "text" as const, text: "" };
          texts.set(part.id, text);
          content.push(text);
        }
        if (part.type === "text-delta") {
          const text = texts.get(part.id);
          if (text) text.text += part.delta;
        }
        if (part.type === "tool-call") content.push(part);
        if (part.type === "finish") finish = part;
        if (part.type === "error") throw part.error;
      }
    } finally {
      if (!streamDone) await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    if (!finish) throw new Error("The plan model ended without a result.");
    return {
      content,
      finishReason: finish.finishReason,
      usage: finish.usage,
      warnings: [],
    };
  }

  async doStream(options: Options): Promise<StreamResult> {
    this.streaming = true;
    this.pendingTools = [];
    const messages = planMessages(options.prompt);
    const answerOnly = options.toolChoice?.type === "none";
    // The plan harnesses consume AG-UI tools, not the AI SDK's toolChoice. Omit the tools too.
    const tools = (answerOnly ? [] : (options.tools ?? [])).map((tool) => {
      if (tool.type !== "function")
        throw new Error(
          "Built-in plan Bots only support caller-owned function tools.",
        );
      return {
        name: tool.name,
        description: tool.description ?? "",
        parameters: tool.inputSchema,
      };
    });
    const names = new Set(tools.map((tool: { name: string }) => tool.name));
    const agent = new HttpAgent({
      url: this.config.endpoint.href,
      headers: { "x-openbot-agent-token": this.config.token },
      fetch: (url, init) =>
        fetch(url, {
          ...init,
          redirect: "error",
          signal: AbortSignal.any([
            ...(init?.signal ? [init.signal] : []),
            ...(options.abortSignal ? [options.abortSignal] : []),
          ]),
        }),
    });
    let subscription: Subscription | undefined;
    const stream = new ReadableStream<Part>({
      start: (controller) => {
        controller.enqueue({ type: "stream-start", warnings: [] });
        const calls = new Map<
          string,
          { name: string; args: string; ended: boolean }
        >();
        let terminal = false;
        const fail = (error: unknown) => {
          if (!terminal) {
            terminal = true;
            controller.error(error);
            subscription?.unsubscribe();
          }
        };
        subscription = agent
          .run({
            threadId:
              this.config.provider === "claude"
                ? this.threadId
                : `${this.threadId}-${crypto.randomUUID()}`,
            runId: crypto.randomUUID(),
            messages: messages.filter((message) => message.role !== "system"),
            tools,
            context: messages
              .filter((message) => message.role === "system")
              .map((message) => ({
                description: "Built-in Bot instructions",
                value: message.content ?? "",
              })),
            state: null,
            forwardedProps: {
              openbotModelOnly: true,
              openbotBotId: this.botId,
              ...(this.choice ? { openbotModel: this.choice } : {}),
              /*
               * Claude must replace its still-running SDK query to change the tools it holds. The
               * harness does so whenever a step's `tools` differ from what that query started
               * with (a tool `search_tools` found, or none on the last step); see
               * agent-claude-sdk/src/adapter.py `run`.
               */
              ...(answerOnly ? { openbotAnswerOnly: true } : {}),
            },
          })
          .subscribe({
            next: (rawEvent) => {
              if (terminal) return;
              try {
                // Python snapshots can carry newer media parts than this JS client.
                // The model consumes text/tool deltas, never remote conversation state.
                if (
                  ![
                    "TEXT_MESSAGE_START",
                    "TEXT_MESSAGE_CONTENT",
                    "TEXT_MESSAGE_END",
                    "TOOL_CALL_START",
                    "TOOL_CALL_ARGS",
                    "TOOL_CALL_END",
                    "RUN_ERROR",
                    "RUN_FINISHED",
                  ].includes(rawEvent.type)
                )
                  return;
                const event = EventSchemas.parse(rawEvent);
                switch (event.type) {
                  case "TEXT_MESSAGE_START":
                    controller.enqueue({
                      type: "text-start",
                      id: event.messageId,
                    });
                    break;
                  case "TEXT_MESSAGE_CONTENT":
                    controller.enqueue({
                      type: "text-delta",
                      id: event.messageId,
                      delta: event.delta,
                    });
                    break;
                  case "TEXT_MESSAGE_END":
                    controller.enqueue({
                      type: "text-end",
                      id: event.messageId,
                    });
                    break;
                  case "TOOL_CALL_START":
                    if (!names.has(event.toolCallName))
                      throw new Error(
                        `The plan harness attempted an unoffered tool: ${event.toolCallName}`,
                      );
                    calls.set(event.toolCallId, {
                      name: event.toolCallName,
                      args: "",
                      ended: false,
                    });
                    controller.enqueue({
                      type: "tool-input-start",
                      id: event.toolCallId,
                      toolName: event.toolCallName,
                    });
                    break;
                  case "TOOL_CALL_ARGS": {
                    const call = calls.get(event.toolCallId);
                    if (!call || call.ended)
                      throw new Error("Unexpected plan tool arguments.");
                    call.args += event.delta;
                    controller.enqueue({
                      type: "tool-input-delta",
                      id: event.toolCallId,
                      delta: event.delta,
                    });
                    break;
                  }
                  case "TOOL_CALL_END": {
                    const call = calls.get(event.toolCallId);
                    if (!call || call.ended)
                      throw new Error("Unexpected plan tool completion.");
                    call.ended = true;
                    controller.enqueue({
                      type: "tool-input-end",
                      id: event.toolCallId,
                    });
                    controller.enqueue({
                      type: "tool-call",
                      toolCallId: event.toolCallId,
                      toolName: call.name,
                      input: call.args,
                    });
                    break;
                  }
                  case "RUN_ERROR": {
                    const error = new Error(event.message);
                    // The harness's code, so the run can say a provider's refusal in words. See
                    // `provider-refusal.ts`.
                    if (event.code) Object.assign(error, { code: event.code });
                    if (event.code === "OPENBOT_MODEL_AUTH_REQUIRED") {
                      error.name = "OpenBotModelAuthenticationError";
                      recordDesktopConnectionFailure({
                        connection: "model",
                        code: "provider_authentication_failed",
                      });
                    }
                    throw error;
                  }
                  case "RUN_FINISHED":
                    if ([...calls.values()].some((call) => !call.ended))
                      throw new Error(
                        "The plan harness ended during a tool call.",
                      );
                    terminal = true;
                    this.streaming = false;
                    this.pendingTools = [...calls.values()].map(
                      (call) => call.name,
                    );
                    clearDesktopConnectionFailure("model");
                    controller.enqueue({
                      type: "finish",
                      finishReason: {
                        unified: calls.size ? "tool-calls" : "stop",
                        raw: undefined,
                      },
                      usage: UNKNOWN_USAGE,
                    });
                    controller.close();
                    break;
                }
              } catch (error) {
                fail(error);
              }
            },
            error: fail,
            complete: () => {
              if (!terminal)
                fail(
                  new Error(
                    "The plan harness disconnected before completing its response.",
                  ),
                );
            },
          });
      },
      cancel: () => {
        subscription?.unsubscribe();
        agent.abortRun();
      },
    });
    return { stream };
  }
}
