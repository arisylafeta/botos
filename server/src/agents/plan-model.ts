import { createHash } from "node:crypto";
import { HttpAgent, type Message, type RunAgentInput } from "@ag-ui/client";
import { EventSchemas } from "@ag-ui/core/schemas";
import { PLAN_RUN_COMPLETED } from "@openbot/toolkit/turn-types";
import type { Subscription } from "rxjs";
import {
  clearDesktopConnectionFailure,
  recordDesktopConnectionFailure,
} from "../desktop-connection-failure";

type PromptPart =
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
    | { role: "user" | "assistant" | "tool"; content: PromptPart[] }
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

type UsageCounts<K extends string> = Record<K, number | undefined>;
type PlanUsage = {
  inputTokens: UsageCounts<"total" | "noCache" | "cacheRead" | "cacheWrite">;
  outputTokens: UsageCounts<"total" | "text" | "reasoning">;
};
type FinishReason = { unified: "tool-calls" | "stop"; raw: undefined };
type ToolCallPart = {
  type: "tool-call";
  toolCallId: string;
  toolName: string;
  input: string;
};
type Part =
  | { type: "stream-start"; warnings: unknown[] }
  | { type: "text-start" | "text-end" | "tool-input-end"; id: string }
  | { type: "text-delta" | "tool-input-delta"; id: string; delta: string }
  | { type: "tool-input-start"; id: string; toolName: string }
  | ToolCallPart
  | { type: "finish"; finishReason: FinishReason; usage: PlanUsage }
  | { type: "error"; error: unknown };

type GenerateResult = {
  content: ({ type: "text"; text: string } | ToolCallPart)[];
  finishReason: FinishReason;
  usage: PlanUsage;
  warnings: unknown[];
};

export type PlanLanguageModel = {
  readonly specificationVersion: "v3";
  readonly provider: string;
  readonly modelId: string;
  readonly supportedUrls:
    | PromiseLike<Record<string, RegExp[]>>
    | Record<string, RegExp[]>;
  doGenerate(options: Options): Promise<GenerateResult>;
  doStream(options: Options): Promise<{ stream: ReadableStream<Part> }>;
};

export type PlanModelConfig = {
  provider: "chatgpt" | "claude";
  endpoint: URL;
  token: string;
};
export { PLAN_RUN_COMPLETED };

/** A plan is an explicit desktop credential choice, not an API-key fallback. */
export function planModelForEnvironment(
  env: Record<string, string | undefined>,
): PlanModelConfig | undefined {
  const claude = !!env.CLAUDE_CODE_OAUTH_TOKEN?.trim();
  const chatgpt = !!env.CHATGPT_AUTH_FILE?.trim();
  if (!claude && !chatgpt) return undefined;
  if (claude && chatgpt)
    throw new Error("Choose one model plan for built-in Bots.");
  const image = env.PICKED_HARNESS_IMAGE?.trim() ?? "";
  const address = env.PICKED_HARNESS_URL?.trim();
  if (
    claude &&
    !image &&
    !address &&
    env.PICKED_HARNESS_SOURCE?.trim() !== "byo" &&
    env.SUPABOTS_RUNTIME?.trim().toLowerCase() !== "copilotkit"
  )
    return undefined;
  const harness = claude ? "agent-claude-sdk" : "agent-langgraph-agui";
  const imageRe = new RegExp(`(?:^|/)(?:openbot-)?${harness}(?::|@|$)`);
  if (env.PICKED_HARNESS_SOURCE?.trim() === "byo" || !imageRe.test(image))
    throw new Error(
      `The selected plan requires the installed ${harness} harness for built-in Bots.`,
    );
  const token = env.MANAGED_AGENT_TOKEN?.trim();
  if (!address || !token)
    throw new Error(
      "The selected plan's owned harness endpoint and token are missing.",
    );
  const endpoint = new URL(address);
  const badUrl =
    !["http:", "https:"].includes(endpoint.protocol) ||
    Boolean(endpoint.username || endpoint.password);
  if (badUrl)
    throw new Error(
      "The selected plan's harness must have an HTTP endpoint without URL credentials.",
    );
  if (claude)
    endpoint.pathname = `${endpoint.pathname.replace(/\/$/, "")}/model`;
  return { provider: claude ? "claude" : "chatgpt", endpoint, token };
}

const U = undefined;
const UNKNOWN_USAGE: PlanUsage = {
  inputTokens: { total: U, noCache: U, cacheRead: U, cacheWrite: U },
  outputTokens: { total: U, text: U, reasoning: U },
};

const CONSUMED_EVENTS = new Set(
  "TEXT_MESSAGE_START TEXT_MESSAGE_CONTENT TEXT_MESSAGE_END TOOL_CALL_START TOOL_CALL_ARGS TOOL_CALL_END RUN_ERROR RUN_FINISHED".split(
    " ",
  ),
);

function mapUserPart(part: PromptPart) {
  if (part.type === "text") return { type: "text" as const, text: part.text };
  if (part.type !== "file")
    throw new Error(`Plan models cannot receive ${part.type} attachments.`);
  const { data, mediaType: mimeType } = part;
  if (!mimeType.startsWith("image/"))
    throw new Error(`Plan models cannot receive ${mimeType} attachments.`);
  const source =
    data instanceof URL
      ? { type: "url" as const, value: data.href, mimeType }
      : {
          type: "data" as const,
          value:
            typeof data === "string"
              ? data
              : Buffer.from(data).toString("base64"),
          mimeType,
        };
  return { type: "image" as const, source };
}

/** Convert prompt messages into AG-UI messages for the plan harness. */
export function planMessages(prompt: Options["prompt"]): Message[] {
  const messages: Message[] = [];
  for (const [index, msg] of prompt.entries()) {
    const id = `prompt-${index}`;
    if (msg.role === "system") {
      messages.push({ id, role: "system", content: msg.content });
    } else if (msg.role === "user") {
      const onlyText = msg.content.every((p) => p.type === "text");
      const content = onlyText
        ? msg.content.map((p) => (p.type === "text" ? p.text : "")).join("\n\n")
        : msg.content.map(mapUserPart);
      messages.push({ id, role: "user", content });
    } else if (msg.role === "assistant") {
      const toolCalls = msg.content.flatMap((p) =>
        p.type === "tool-call"
          ? [
              {
                id: p.toolCallId,
                type: "function" as const,
                function: {
                  name: p.toolName,
                  arguments: JSON.stringify(p.input),
                },
              },
            ]
          : [],
      );
      const text = msg.content
        .flatMap((p) => (p.type === "text" ? [p.text] : []))
        .join("");
      messages.push({
        id,
        role: "assistant",
        content: text,
        ...(toolCalls.length ? { toolCalls } : {}),
      });
    } else {
      for (const part of msg.content) {
        if (part.type !== "tool-result")
          throw new Error(
            "Plan models do not execute provider approval requests.",
          );
        const { output } = part;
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

type PendingCall = { name: string; args: string; ended: boolean };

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
    private readonly choice?: { model: string; reasoningEffort?: string },
  ) {
    this.provider = `openbot-${config.provider}-plan`;
    this.modelId = config.provider;
    this.threadId = createHash("sha256")
      .update(JSON.stringify([botId, input.threadId]))
      .digest("hex");
    signal?.addEventListener(
      "abort",
      () => void this.cancelClaudeQuery(signal, frontendTools),
      { once: true },
    );
  }

  private async cancelClaudeQuery(
    signal: AbortSignal,
    frontendTools: ReadonlySet<string>,
  ) {
    if (
      this.config.provider !== "claude" ||
      (!this.streaming && this.pendingTools.length === 0)
    )
      return;
    const keepForFrontend =
      signal.reason === PLAN_RUN_COMPLETED &&
      this.pendingTools.some((n) => frontendTools.has(n));
    if (keepForFrontend) return;
    try {
      const res = await fetch(
        `${this.config.endpoint.href.replace(/\/$/, "")}/cancel`,
        {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(5000),
          headers: {
            "content-type": "application/json",
            "x-openbot-agent-token": this.config.token,
          },
          body: JSON.stringify({ threadId: this.threadId }),
        },
      );
      if (!res.ok)
        console.error(
          `The owned Claude model query cancel returned HTTP ${res.status}.`,
        );
    } catch {
      console.error("The owned Claude model query could not be cancelled.");
    }
  }

  async doGenerate(options: Options): Promise<GenerateResult> {
    const { stream } = await this.doStream(options);
    const content: GenerateResult["content"] = [];
    const texts = new Map<string, { type: "text"; text: string }>();
    let finish: Extract<Part, { type: "finish" }> | undefined;
    const reader = stream.getReader();
    let done = false;
    try {
      while (!done) {
        const next = await reader.read();
        if (next.done) {
          done = true;
          break;
        }
        const p = next.value;
        if (p.type === "text-start") {
          const t = { type: "text" as const, text: "" };
          texts.set(p.id, t);
          content.push(t);
        } else if (p.type === "text-delta") {
          const t = texts.get(p.id);
          if (t) t.text += p.delta;
        } else if (p.type === "tool-call") content.push(p);
        else if (p.type === "finish") finish = p;
        else if (p.type === "error") throw p.error;
      }
    } finally {
      if (!done) await reader.cancel().catch(() => {});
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

  async doStream(options: Options): Promise<{ stream: ReadableStream<Part> }> {
    this.streaming = true;
    this.pendingTools = [];
    const messages = planMessages(options.prompt);
    const answerOnly = options.toolChoice?.type === "none";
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
    const names = new Set(tools.map((t) => t.name));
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
        const calls = new Map<string, PendingCall>();
        let terminal = false;
        const fail = (error: unknown) => {
          if (terminal) return;
          terminal = true;
          controller.error(error);
          subscription?.unsubscribe();
        };
        const threadId =
          this.config.provider === "claude"
            ? this.threadId
            : `${this.threadId}-${crypto.randomUUID()}`;
        subscription = agent
          .run({
            threadId,
            runId: crypto.randomUUID(),
            messages: messages.filter((m) => m.role !== "system"),
            tools,
            context: messages
              .filter((m) => m.role === "system")
              .map((m) => ({
                description: "Built-in Bot instructions",
                value: m.content ?? "",
              })),
            state: null,
            forwardedProps: {
              openbotModelOnly: true,
              openbotBotId: this.botId,
              ...(this.choice ? { openbotModel: this.choice } : {}),
              ...(answerOnly ? { openbotAnswerOnly: true } : {}),
            },
          })
          .subscribe({
            next: (raw) => {
              if (terminal || !CONSUMED_EVENTS.has(raw.type)) return;
              try {
                if (this.handleEvent(raw, names, calls, controller))
                  terminal = true;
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

  private handleEvent(
    rawEvent: unknown,
    names: ReadonlySet<string>,
    calls: Map<string, PendingCall>,
    ctrl: ReadableStreamDefaultController<Part>,
  ): boolean {
    const ev = EventSchemas.parse(rawEvent);
    if (ev.type === "TEXT_MESSAGE_START")
      ctrl.enqueue({ type: "text-start", id: ev.messageId });
    else if (ev.type === "TEXT_MESSAGE_CONTENT")
      ctrl.enqueue({ type: "text-delta", id: ev.messageId, delta: ev.delta });
    else if (ev.type === "TEXT_MESSAGE_END")
      ctrl.enqueue({ type: "text-end", id: ev.messageId });
    else if (ev.type === "TOOL_CALL_START") {
      const id = ev.toolCallId;
      const toolName = ev.toolCallName;
      if (!names.has(toolName))
        throw new Error(
          `The plan harness attempted an unoffered tool: ${toolName}`,
        );
      calls.set(id, { name: toolName, args: "", ended: false });
      ctrl.enqueue({ type: "tool-input-start", id, toolName });
    } else if (ev.type === "TOOL_CALL_ARGS") {
      const id = ev.toolCallId;
      const call = calls.get(id);
      if (!call || call.ended)
        throw new Error("Unexpected plan tool arguments.");
      call.args += ev.delta;
      ctrl.enqueue({ type: "tool-input-delta", id, delta: ev.delta });
    } else if (ev.type === "TOOL_CALL_END") {
      const id = ev.toolCallId;
      const call = calls.get(id);
      if (!call || call.ended)
        throw new Error("Unexpected plan tool completion.");
      call.ended = true;
      ctrl.enqueue({ type: "tool-input-end", id });
      const { name: toolName, args: input } = call;
      ctrl.enqueue({ type: "tool-call", toolCallId: id, toolName, input });
    } else if (ev.type === "RUN_ERROR") {
      const error = new Error(ev.message);
      if (ev.code) Object.assign(error, { code: ev.code });
      if (ev.code === "OPENBOT_MODEL_AUTH_REQUIRED") {
        error.name = "OpenBotModelAuthenticationError";
        const conn = {
          connection: "model" as const,
          code: "provider_authentication_failed" as const,
        };
        recordDesktopConnectionFailure(conn);
      }
      throw error;
    } else if (ev.type === "RUN_FINISHED") {
      if ([...calls.values()].some((c) => !c.ended))
        throw new Error("The plan harness ended during a tool call.");
      this.streaming = false;
      this.pendingTools = [...calls.values()].map((c) => c.name);
      clearDesktopConnectionFailure("model");
      const finishReason: FinishReason = {
        unified: calls.size ? "tool-calls" : "stop",
        raw: U,
      };
      ctrl.enqueue({ type: "finish", finishReason, usage: UNKNOWN_USAGE });
      ctrl.close();
      return true;
    }
    return false;
  }
}
