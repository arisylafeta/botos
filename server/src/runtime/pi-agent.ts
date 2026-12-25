import {
  AbstractAgent,
  type AgentConfig,
  type Message as AgUiMessage,
  type Tool as AgUiTool,
  type BaseEvent,
  type ContentPart,
  EventType,
  type RunAgentInput,
} from "@ag-ui/client";
import {
  Agent,
  type AgentEvent,
  type AgentMessage,
  type AgentTool,
  type AgentToolResult,
  type StreamFn,
  type ThinkingLevel,
} from "@mariozechner/pi-agent-core";
import {
  type Api,
  type ImageContent,
  type Model,
  type OAuthCredentials,
  type AssistantMessage as PiAssistantMessage,
  type ToolCall as PiToolCall,
  type ToolResultMessage as PiToolResultMessage,
  type UserMessage as PiUserMessage,
  streamSimple,
  type TextContent,
  type TSchema,
  Type,
  type Usage,
} from "@mariozechner/pi-ai";
import { sanitizeSeededHistory } from "@openbot/toolkit/history-sanitize";
import { Observable, of } from "rxjs";
import { z } from "zod";
import {
  createGoogleOAuthStreamFn,
  isGoogleOAuthBearerModel,
  streamGoogleOAuth,
} from "./google-oauth-stream";
import {
  omitDisabledThinking,
  type PiProviderAuthInput,
  type ResolvedPiRuntimeConfig,
  type ResolveWebOAuthTokenFn,
  resolvePiProviderAuth,
  type WebOAuthRuntimeProviderId,
} from "./provider-auth";

export interface PiToolExecutionContext {
  toolCallId?: string;
  abortSignal?: AbortSignal;
  /** Emits an AG-UI `EventType.CUSTOM` event on the active run stream (e.g. `subagent.*`, `todos.updated`). */
  emitCustomEvent?: (name: string, value: unknown) => void;
}

/**
 * Server-side executable tool accepted by `PiAgUiAgent`.
 * Structurally compatible with `@openbot/toolkit`'s `GrantedTool`.
 */
export interface PiRuntimeTool {
  name: string;
  description: string;
  /** Zod schema, TypeBox schema, or plain JSON Schema object. */
  parameters: unknown;
  /** True when the tool is classified as strictly read-only. */
  reads?: boolean;
  /** Canonical `<serverId>/<toolName>` reference when known. */
  ref?: string;
  execute: (
    args: unknown,
    execution?: PiToolExecutionContext,
  ) => Promise<unknown> | unknown;
}

export interface PiAgUiAgentHooks {
  /** Optional message inliner (e.g. attachments / tool images) applied before sending to Pi. */
  inline?: (
    messages: AgUiMessage[],
    threadId: string,
  ) => Promise<AgUiMessage[]>;
  /** Optional message attribution transform applied after sanitization & inlining. */
  attribute?: (messages: AgUiMessage[]) => AgUiMessage[];
  /** Optional stream observer (e.g. connection failure / provider refusal wrappers). */
  observe?: (run: Observable<BaseEvent>) => Observable<BaseEvent>;
  /** Optional pre-flight tool budgeting transform applied before `admitTools` and Pi execution. */
  fitTools?: (
    serverTools: readonly PiRuntimeTool[],
    input: RunAgentInput,
  ) => readonly PiRuntimeTool[];
  /** Optional pre-flight tool admission check; returning a string refuses the run with RUN_ERROR. */
  admitTools?: (toolNames: readonly string[]) => string | undefined;
  /** Tool names held behind tool search (excluded from pre-flight admission count). */
  waiting?: ReadonlySet<string>;
}

export interface PiAgUiAgentOptions extends AgentConfig {
  systemPrompt?: string;
  provider?: string;
  /** Either a model ID string (optionally `provider/model`) or a pre-resolved Pi `Model`. */
  model?: string | Model<Api>;
  apiKey?: string | null;
  baseUrl?: string;
  oauthCredentials?: Record<string, OAuthCredentials>;
  env?: Record<string, string | undefined>;
  thinkingLevel?: ThinkingLevel | string;
  tools?: readonly PiRuntimeTool[];
  /** Custom Pi `streamFn` (useful for deterministic unit/contract tests). */
  streamFn?: StreamFn;
  /** Custom auth resolver override (for tests or custom vaults). */
  resolveAuth?: (
    input: PiProviderAuthInput,
  ) => Promise<ResolvedPiRuntimeConfig>;
  /** Server-stored Web OAuth token resolver (auto-refreshes expiring tokens). */
  resolveWebOAuthToken?: ResolveWebOAuthTokenFn;
  /** Optional external abort signal to cancel a run. */
  signal?: AbortSignal;
  /** Optional lifecycle hooks matching BotOS's built-in agent seams. */
  hooks?: PiAgUiAgentHooks;
}

const ZERO_USAGE: Usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

const VALID_THINKING_LEVELS = new Set<ThinkingLevel>([
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
]);

export function normalizeThinkingLevel(raw: string | undefined): ThinkingLevel {
  const normalized = raw?.trim().toLowerCase();
  // Anthropic models expose `max`, which maps cleanly to Pi's highest thinking tier (`xhigh`).
  if (normalized === "max") {
    return "xhigh";
  }
  if (normalized && VALID_THINKING_LEVELS.has(normalized as ThinkingLevel)) {
    return normalized as ThinkingLevel;
  }
  return "off";
}

export function isModelObject(value: unknown): value is Model<Api> {
  return (
    typeof value === "object" &&
    value !== null &&
    "id" in value &&
    "api" in value &&
    "provider" in value
  );
}

export function toTypeBoxSchema(parameters: unknown): TSchema {
  if (!parameters || typeof parameters !== "object") {
    return Type.Object({});
  }

  // Zod v4 schema detection
  if (
    "_zod" in parameters ||
    typeof (parameters as { safeParse?: unknown }).safeParse === "function"
  ) {
    try {
      const jsonSchema = z.toJSONSchema(parameters as z.ZodType);
      return Type.Unsafe(jsonSchema as Record<string, unknown>);
    } catch {
      return Type.Object({});
    }
  }

  // Plain JSON Schema or TypeBox schema
  return Type.Unsafe(parameters as Record<string, unknown>);
}

function extractTextFromAgUiContent(
  content: string | ContentPart[] | undefined,
): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => (part.type === "text" ? part.text : ""))
    .filter(Boolean)
    .join("\n");
}

function convertAgUiPartsToPi(
  content: string | ContentPart[] | undefined,
): (TextContent | ImageContent)[] {
  if (typeof content === "string") {
    return [{ type: "text", text: content }];
  }
  if (!Array.isArray(content) || content.length === 0) {
    return [{ type: "text", text: "" }];
  }

  const out: (TextContent | ImageContent)[] = [];
  for (const part of content) {
    if (part.type === "text") {
      out.push({ type: "text", text: part.text });
    } else if (part.type === "image" && part.source?.type === "data") {
      out.push({
        type: "image",
        data: part.source.value,
        mimeType: part.source.mimeType,
      });
    } else if (part.type === "image" && part.source?.type === "url") {
      out.push({
        type: "text",
        text: `[Image URL: ${part.source.value}]`,
      });
    }
  }

  return out.length > 0 ? out : [{ type: "text", text: "" }];
}

function safeParseJsonArgs(raw: string | undefined): Record<string, unknown> {
  if (!raw?.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : { value: parsed };
  } catch {
    return {};
  }
}

function formatToolExecutionResult(result: unknown): string {
  if (typeof result === "string") return result;
  if (result === undefined || result === null) return "";
  if (
    typeof result === "object" &&
    "content" in result &&
    Array.isArray((result as { content?: unknown }).content)
  ) {
    const content = (result as { content: Array<TextContent | ImageContent> })
      .content;
    const texts = content
      .filter((item): item is TextContent => item.type === "text")
      .map((item) => item.text);
    if (texts.length > 0) {
      return texts.join("\n");
    }
  }
  try {
    return JSON.stringify(result);
  } catch {
    return String(result);
  }
}

function toAgentToolResult(result: unknown): AgentToolResult<unknown> {
  if (
    result &&
    typeof result === "object" &&
    "content" in result &&
    Array.isArray((result as { content?: unknown }).content)
  ) {
    const typed = result as AgentToolResult<unknown>;
    return {
      content: typed.content,
      details: "details" in typed ? typed.details : typed,
      ...(typed.terminate ? { terminate: true } : {}),
    };
  }
  return {
    content: [{ type: "text", text: formatToolExecutionResult(result) }],
    details: result,
  };
}

function buildSystemPrompt(
  basePrompt: string | undefined,
  messages: readonly AgUiMessage[],
  context: RunAgentInput["context"],
): string {
  const sections: string[] = [];

  const trimmedBase = basePrompt?.trim();
  if (trimmedBase) {
    sections.push(trimmedBase);
  }

  for (const msg of messages) {
    if (msg.role === "system" || msg.role === "developer") {
      const text = extractTextFromAgUiContent(msg.content).trim();
      if (text) {
        sections.push(text);
      }
    }
  }

  if (Array.isArray(context) && context.length > 0) {
    const contextLines = context
      .map((entry) => `- ${entry.description}: ${entry.value}`)
      .join("\n");
    sections.push(`<context>\n${contextLines}\n</context>`);
  }

  return sections.join("\n\n");
}

function convertAgUiMessagesToPi(
  messages: readonly AgUiMessage[],
  model: Model<Api>,
): AgentMessage[] {
  const now = Date.now();
  const toolNameByCallId = new Map<string, string>();
  const converted: AgentMessage[] = [];

  for (const msg of messages) {
    if (msg.role === "user") {
      const content =
        typeof msg.content === "string"
          ? msg.content
          : convertAgUiPartsToPi(msg.content);
      const userMsg: PiUserMessage = {
        role: "user",
        content,
        timestamp: now,
      };
      converted.push(userMsg);
    } else if (msg.role === "assistant") {
      const blocks: (TextContent | PiToolCall)[] = [];
      const text = extractTextFromAgUiContent(msg.content);
      if (text) {
        blocks.push({ type: "text", text });
      }
      if (Array.isArray(msg.toolCalls)) {
        for (const tc of msg.toolCalls) {
          toolNameByCallId.set(tc.id, tc.function.name);
          blocks.push({
            type: "toolCall",
            id: tc.id,
            name: tc.function.name,
            arguments: safeParseJsonArgs(tc.function.arguments),
          });
        }
      }
      if (blocks.length > 0) {
        const assistantMsg: PiAssistantMessage = {
          role: "assistant",
          content: blocks,
          api: model.api,
          provider: model.provider,
          model: model.id,
          usage: ZERO_USAGE,
          stopReason:
            Array.isArray(msg.toolCalls) && msg.toolCalls.length > 0
              ? "toolUse"
              : "stop",
          timestamp: now,
        };
        converted.push(assistantMsg);
      }
    } else if (msg.role === "tool") {
      const toolResultMsg: PiToolResultMessage = {
        role: "toolResult",
        toolCallId: msg.toolCallId,
        toolName: toolNameByCallId.get(msg.toolCallId) ?? "tool",
        content: convertAgUiPartsToPi(msg.content),
        isError: Boolean(msg.error),
        timestamp: now,
      };
      converted.push(toolResultMsg);
    }
  }

  return converted;
}

function buildPiTools(
  serverTools: readonly PiRuntimeTool[],
  clientTools: readonly AgUiTool[],
  emitCustomEvent?: (name: string, value: unknown) => void,
  onClientToolYield?: () => void,
): { tools: AgentTool<TSchema>[]; clientToolNames: Set<string> } {
  const byName = new Map<string, AgentTool<TSchema>>();
  const clientToolNames = new Set<string>();

  for (const tool of serverTools) {
    byName.set(tool.name, {
      name: tool.name,
      label: tool.name,
      description: tool.description,
      parameters: toTypeBoxSchema(tool.parameters),
      execute: async (toolCallId, params, signal) => {
        const rawResult = await tool.execute(params, {
          toolCallId,
          abortSignal: signal,
          ...(emitCustomEvent ? { emitCustomEvent } : {}),
        });
        return toAgentToolResult(rawResult);
      },
    });
  }

  for (const tool of clientTools) {
    if (byName.has(tool.name)) continue;
    clientToolNames.add(tool.name);
    byName.set(tool.name, {
      name: tool.name,
      label: tool.name,
      description: tool.description,
      parameters: toTypeBoxSchema(tool.parameters),
      execute: async () => {
        onClientToolYield?.();
        return {
          content: [{ type: "text", text: "Delegated to AG-UI client." }],
          details: { delegatedToClient: true },
          terminate: true,
        };
      },
    });
  }

  return { tools: [...byName.values()], clientToolNames };
}

interface TrackedToolCall {
  toolCallId?: string;
  toolCallName?: string;
  emittedStart: boolean;
  emittedArgs: boolean;
  emittedEnd: boolean;
}

/**
 * Native BotOS AG-UI agent backed by Pi (`@mariozechner/pi-ai` + `@mariozechner/pi-agent-core`).
 *
 * Translates AG-UI `RunAgentInput` into a `pi-agent-core` `Agent` run and maps Pi lifecycle
 * events (`message_update` text/thinking/tool-call deltas, `tool_execution_start`,
 * `tool_execution_end`, `turn_end`, errors/aborts) to standard AG-UI `BaseEvent` streams.
 *
 * Invariant: failed or aborted runs ALWAYS emit `RUN_ERROR` and complete the RxJS Observable
 * cleanly so thread locks (`createIntelligenceThreadLock`) are never wedged.
 */
/**
 * Ensures every `toolResult` matches a `toolCall` in the immediately preceding `assistant`
 * message and every `assistant` `toolCall` has a matching `toolResult` before the next
 * non-`toolResult` message or end of history (prevents Anthropic HTTP 400 orphaned `tool_result`).
 */
export function sanitizePiMessageToolPairs(
  messages: readonly AgentMessage[],
): AgentMessage[] {
  const out: AgentMessage[] = [];
  let pendingToolCalls = new Map<string, string>();
  const seenForCurrentAssistant = new Set<string>();

  const flushUnmatchedToolCalls = () => {
    if (pendingToolCalls.size === 0) return;
    const timestamp = Date.now();
    for (const [toolCallId, toolName] of pendingToolCalls) {
      out.push({
        role: "toolResult",
        toolCallId,
        toolName,
        content: [
          {
            type: "text",
            text: "[Tool execution was interrupted before completing.]",
          },
        ],
        isError: true,
        timestamp,
      });
    }
    pendingToolCalls = new Map();
    seenForCurrentAssistant.clear();
  };

  for (const msg of messages) {
    if (msg.role === "toolResult") {
      if (
        !pendingToolCalls.has(msg.toolCallId) ||
        seenForCurrentAssistant.has(msg.toolCallId)
      ) {
        continue;
      }
      seenForCurrentAssistant.add(msg.toolCallId);
      pendingToolCalls.delete(msg.toolCallId);
      out.push(msg);
      continue;
    }

    flushUnmatchedToolCalls();
    out.push(msg);

    if (msg.role === "assistant" && Array.isArray(msg.content)) {
      pendingToolCalls = new Map();
      seenForCurrentAssistant.clear();
      for (const block of msg.content) {
        if (
          block &&
          typeof block === "object" &&
          block.type === "toolCall" &&
          typeof block.id === "string" &&
          block.id
        ) {
          pendingToolCalls.set(
            block.id,
            typeof block.name === "string" && block.name ? block.name : "tool",
          );
        }
      }
    }
  }

  flushUnmatchedToolCalls();
  return out;
}

export class PiAgUiAgent extends AbstractAgent {
  private readonly options: PiAgUiAgentOptions;
  private activeAgent: Agent | undefined;
  private activeAbortController: AbortController | undefined;
  private unconsumedSteers: string[] = [];
  private yieldedToClientTools = false;

  constructor(options: PiAgUiAgentOptions = {}) {
    super({
      agentId: options.agentId,
      description: options.description,
      threadId: options.threadId,
      initialMessages: options.initialMessages,
      initialState: options.initialState,
      debug: options.debug,
    });
    this.options = options;
  }

  override abortRun(): void {
    this.unconsumedSteers = [];
    this.activeAbortController?.abort();
    this.activeAgent?.abort();
    super.abortRun();
  }

  /** Injects a live steering message into the active Pi agent after the current tool step. */
  steer(text: string): boolean {
    const trimmed = text.trim();
    if (!trimmed || !this.activeAgent) return false;
    this.unconsumedSteers.push(trimmed);
    if (!this.yieldedToClientTools) {
      this.activeAgent.steer({
        role: "user",
        content: trimmed,
        timestamp: Date.now(),
      });
    }
    return true;
  }

  /**
   * Drains any steering messages accepted while this step was streaming but not yet delivered
   * (e.g. because Pi yielded to `HeadlessToolsMiddleware` to run `computer_run_command`).
   */
  takeUnconsumedSteers(): string[] {
    if (this.unconsumedSteers.length === 0) return [];
    return this.unconsumedSteers.splice(0);
  }

  /**
   * Optional hook overridden by `buildAgents` so per-turn headless sandbox tools (e.g.
   * `computer_run_command`) are also made available to `delegate_subagent` worker sub-agents.
   */
  setExtraSubagentTools(_tools: readonly PiRuntimeTool[]): void {}

  /** Expose configured provider/model identifiers for structured server error logs. */
  getModelInfo(): { provider?: string; model?: string } {
    if (isModelObject(this.options.model)) {
      return {
        provider: this.options.model.provider,
        model: this.options.model.id,
      };
    }
    const rawModel =
      typeof this.options.model === "string"
        ? this.options.model.trim()
        : undefined;
    if (rawModel?.includes("/")) {
      const slash = rawModel.indexOf("/");
      return {
        provider: this.options.provider ?? rawModel.slice(0, slash),
        model: rawModel.slice(slash + 1),
      };
    }
    return {
      ...(this.options.provider ? { provider: this.options.provider } : {}),
      ...(rawModel ? { model: rawModel } : {}),
    };
  }

  override clone(): PiAgUiAgent {
    const cloned = new PiAgUiAgent({
      ...this.options,
      agentId: this.agentId,
      description: this.description,
      threadId: this.threadId,
      initialMessages: [...this.messages],
      initialState: this.state,
      debug: this.debug,
    });
    // `AbstractAgent.clone()` copies its middleware chain; constructing a fresh agent here does not,
    // which silently dropped the resolver's bot-name and telemetry middlewares. A shallow copy keeps
    // every middleware attached before the clone while a later `cloned.use(...)` stays on the clone.
    // `middlewares` is private on `AbstractAgent`, hence the cast.
    const chain = this as unknown as { middlewares: unknown[] };
    (cloned as unknown as { middlewares: unknown[] }).middlewares = [
      ...chain.middlewares,
    ];
    return cloned;
  }

  override run(input: RunAgentInput): Observable<BaseEvent> {
    const hooks = this.options.hooks;
    const rawServerTools = this.options.tools ?? [];
    const serverTools = hooks?.fitTools
      ? hooks.fitTools(rawServerTools, input)
      : rawServerTools;

    if (hooks?.admitTools) {
      const waiting = hooks.waiting ?? new Set<string>();
      const toolNames = [
        ...new Set([
          ...(input.tools ?? []).map((t) => t.name),
          ...serverTools.map((t) => t.name),
        ]),
      ].filter((name) => !waiting.has(name));
      const refusal = hooks.admitTools(toolNames);
      if (refusal !== undefined) {
        return of(
          {
            type: EventType.RUN_STARTED,
            threadId: input.threadId,
            runId: input.runId,
          } as BaseEvent,
          {
            type: EventType.RUN_ERROR,
            message: refusal,
            code: "OPENBOT_TOOL_LIMIT_EXCEEDED",
          } as BaseEvent,
        );
      }
    }

    const raw$ = new Observable<BaseEvent>((subscriber) => {
      const abortController = new AbortController();
      let localAgent: Agent | undefined;
      this.activeAbortController = abortController;

      const emit = (event: BaseEvent) => {
        if (!subscriber.closed) {
          subscriber.next(event);
        }
      };

      const onExternalAbort = () => {
        abortController.abort();
        localAgent?.abort();
      };

      if (this.options.signal) {
        if (this.options.signal.aborted) {
          abortController.abort();
        } else {
          this.options.signal.addEventListener("abort", onExternalAbort, {
            once: true,
          });
        }
      }

      let currentAssistantMessageId = `msg-${crypto.randomUUID()}`;
      let usedTextMessageIds = new Set<string>();
      let openTextMessageId: string | null = null;
      let openReasoningMessageId: string | null = null;
      const openToolCalls = new Map<number, TrackedToolCall>();
      const emittedToolCallIds = new Set<string>();
      let terminalError: { message: string; code: string } | null = null;
      let runStarted = false;

      const closeReasoningSpan = () => {
        if (!openReasoningMessageId) return;
        const messageId = openReasoningMessageId;
        openReasoningMessageId = null;
        emit({
          type: EventType.REASONING_MESSAGE_END,
          messageId,
        } as BaseEvent);
        emit({
          type: EventType.REASONING_END,
          messageId,
        } as BaseEvent);
      };

      const closeTextSpan = () => {
        if (!openTextMessageId) return;
        const messageId = openTextMessageId;
        openTextMessageId = null;
        emit({
          type: EventType.TEXT_MESSAGE_END,
          messageId,
        } as BaseEvent);
      };

      const closeOpenToolCalls = () => {
        for (const tracked of openToolCalls.values()) {
          if (
            tracked.emittedStart &&
            !tracked.emittedEnd &&
            tracked.toolCallId
          ) {
            emit({
              type: EventType.TOOL_CALL_END,
              toolCallId: tracked.toolCallId,
            } as BaseEvent);
            tracked.emittedEnd = true;
          }
        }
        openToolCalls.clear();
      };

      const ensureTextSpanOpen = () => {
        closeReasoningSpan();
        if (openTextMessageId) return openTextMessageId;
        const messageId = usedTextMessageIds.has(currentAssistantMessageId)
          ? `msg-${crypto.randomUUID()}`
          : currentAssistantMessageId;
        usedTextMessageIds.add(messageId);
        openTextMessageId = messageId;
        emit({
          type: EventType.TEXT_MESSAGE_START,
          messageId,
          role: "assistant",
        } as BaseEvent);
        return messageId;
      };

      const ensureReasoningSpanOpen = () => {
        closeTextSpan();
        if (openReasoningMessageId) return openReasoningMessageId;
        const messageId = `msg-reason-${crypto.randomUUID()}`;
        openReasoningMessageId = messageId;
        emit({
          type: EventType.REASONING_START,
          messageId,
        } as BaseEvent);
        emit({
          type: EventType.REASONING_MESSAGE_START,
          messageId,
          role: "reasoning",
        } as BaseEvent);
        return messageId;
      };

      const ensureToolCallStarted = (
        contentIndex: number,
        partial: PiAssistantMessage,
        explicitId?: string,
        explicitName?: string,
      ): TrackedToolCall => {
        let tracked = openToolCalls.get(contentIndex);
        if (!tracked) {
          tracked = {
            emittedStart: false,
            emittedArgs: false,
            emittedEnd: false,
          };
          openToolCalls.set(contentIndex, tracked);
        }

        const block = partial.content[contentIndex];
        const blockId =
          explicitId ?? (block?.type === "toolCall" ? block.id : undefined);
        const blockName =
          explicitName ?? (block?.type === "toolCall" ? block.name : undefined);

        if (blockId) tracked.toolCallId = blockId;
        if (blockName) tracked.toolCallName = blockName;

        if (
          !tracked.emittedStart &&
          tracked.toolCallId &&
          tracked.toolCallName
        ) {
          closeReasoningSpan();
          closeTextSpan();
          emit({
            type: EventType.TOOL_CALL_START,
            toolCallId: tracked.toolCallId,
            toolCallName: tracked.toolCallName,
            parentMessageId: currentAssistantMessageId,
          } as BaseEvent);
          tracked.emittedStart = true;
          emittedToolCallIds.add(tracked.toolCallId);
        }

        return tracked;
      };

      const executeRun = async () => {
        try {
          emit({
            type: EventType.RUN_STARTED,
            threadId: input.threadId,
            runId: input.runId,
          } as BaseEvent);
          runStarted = true;

          if (abortController.signal.aborted) {
            terminalError = { message: "Run aborted", code: "ABORTED" };
            return;
          }

          // Resolve model & credentials
          let resolvedModel: Model<Api>;
          let resolvedApiKey: string | undefined;
          let resolvedWebOAuthProvider: WebOAuthRuntimeProviderId | undefined;

          if (isModelObject(this.options.model)) {
            resolvedModel = this.options.model;
            resolvedApiKey = this.options.apiKey ?? undefined;
          } else {
            const authResolver =
              this.options.resolveAuth ?? resolvePiProviderAuth;
            const resolved = await authResolver({
              provider: this.options.provider,
              model: this.options.model,
              apiKey: this.options.apiKey,
              baseUrl: this.options.baseUrl,
              oauthCredentials: this.options.oauthCredentials,
              env: this.options.env,
              resolveWebOAuthToken: this.options.resolveWebOAuthToken,
            });
            resolvedModel = resolved.model;
            resolvedApiKey = resolved.apiKey;
            resolvedWebOAuthProvider = resolved.webOAuthProvider;
          }

          if (abortController.signal.aborted) {
            terminalError = { message: "Run aborted", code: "ABORTED" };
            return;
          }

          // Sanitize, inline attachments/images, and attribute history
          const answeredByResume = new Set(
            (input.resume ?? []).map((entry) => entry.interruptId),
          );
          let history: AgUiMessage[] = sanitizeSeededHistory(
            input.messages,
            answeredByResume,
          );
          if (hooks?.inline) {
            history = await hooks.inline(history, input.threadId);
          }
          if (hooks?.attribute) {
            history = hooks.attribute(history);
          }

          if (abortController.signal.aborted) {
            terminalError = { message: "Run aborted", code: "ABORTED" };
            return;
          }

          const systemPrompt = buildSystemPrompt(
            this.options.systemPrompt,
            history,
            input.context,
          );
          const piMessages = sanitizePiMessageToolPairs(
            convertAgUiMessagesToPi(history, resolvedModel),
          );
          const emitCustomEvent = (name: string, value: unknown) => {
            if (subscriber.closed) return;
            subscriber.next({
              type: EventType.CUSTOM,
              name,
              value,
            } as BaseEvent);
          };
          this.yieldedToClientTools = false;
          this.unconsumedSteers = [];
          const { tools: piTools, clientToolNames } = buildPiTools(
            serverTools,
            input.tools ?? [],
            emitCustomEvent,
            () => {
              this.yieldedToClientTools = true;
              localAgent?.clearSteeringQueue();
            },
          );

          const lastMessage = piMessages[piMessages.length - 1];
          const shouldContinue = lastMessage?.role === "toolResult";
          const seedMessages = shouldContinue
            ? piMessages
            : lastMessage?.role === "user"
              ? piMessages.slice(0, -1)
              : piMessages;

          const webOAuthResolver = this.options.resolveWebOAuthToken;
          const bedrockStreamFn: StreamFn | undefined =
            !this.options.streamFn &&
            resolvedModel.api === "bedrock-converse-stream" &&
            resolvedApiKey
              ? (model, context, streamOptions) =>
                  streamSimple(model, context, {
                    ...streamOptions,
                    bearerToken: resolvedApiKey,
                  } as Parameters<typeof streamSimple>[2])
              : undefined;
          const effectiveStreamFn =
            this.options.streamFn ??
            (isGoogleOAuthBearerModel(resolvedModel, resolvedApiKey)
              ? resolvedWebOAuthProvider === "google" && webOAuthResolver
                ? createGoogleOAuthStreamFn(() => webOAuthResolver("google"))
                : streamGoogleOAuth
              : bedrockStreamFn);

          const piAgent = new Agent({
            initialState: {
              systemPrompt,
              model: resolvedModel,
              thinkingLevel: normalizeThinkingLevel(this.options.thinkingLevel),
              tools: piTools,
              messages: seedMessages,
            },
            sessionId: input.threadId,
            ...(effectiveStreamFn ? { streamFn: effectiveStreamFn } : {}),
            onPayload: omitDisabledThinking,
            getApiKey: async () => {
              if (
                resolvedWebOAuthProvider &&
                resolvedWebOAuthProvider !== "google" &&
                webOAuthResolver
              ) {
                const fresh = await webOAuthResolver(resolvedWebOAuthProvider);
                if (fresh?.accessToken) {
                  return fresh.accessToken;
                }
              }
              return resolvedApiKey;
            },
          });
          localAgent = piAgent;
          this.activeAgent = piAgent;

          const handlePiEvent = (event: AgentEvent) => {
            if (subscriber.closed) return;

            switch (event.type) {
              case "message_start": {
                if (
                  event.message.role === "user" &&
                  this.unconsumedSteers.length > 0
                ) {
                  const rawContent = event.message.content;
                  const textContent =
                    typeof rawContent === "string"
                      ? rawContent.trim()
                      : Array.isArray(rawContent)
                        ? rawContent
                            .filter(
                              (b): b is { type: "text"; text: string } =>
                                b.type === "text",
                            )
                            .map((b) => b.text)
                            .join("")
                            .trim()
                        : "";
                  const idx = this.unconsumedSteers.indexOf(textContent);
                  if (idx !== -1) {
                    this.unconsumedSteers.splice(idx, 1);
                  }
                }
                if (event.message.role === "assistant") {
                  closeReasoningSpan();
                  closeTextSpan();
                  closeOpenToolCalls();
                  currentAssistantMessageId = `msg-${crypto.randomUUID()}`;
                  usedTextMessageIds = new Set();
                }
                break;
              }

              case "message_update": {
                const sub = event.assistantMessageEvent;
                switch (sub.type) {
                  case "thinking_start": {
                    ensureReasoningSpanOpen();
                    break;
                  }
                  case "thinking_delta": {
                    const messageId = ensureReasoningSpanOpen();
                    if (sub.delta.length > 0) {
                      emit({
                        type: EventType.REASONING_MESSAGE_CONTENT,
                        messageId,
                        delta: sub.delta,
                      } as BaseEvent);
                    }
                    break;
                  }
                  case "thinking_end": {
                    closeReasoningSpan();
                    break;
                  }
                  case "text_start": {
                    ensureTextSpanOpen();
                    break;
                  }
                  case "text_delta": {
                    const messageId = ensureTextSpanOpen();
                    if (sub.delta.length > 0) {
                      emit({
                        type: EventType.TEXT_MESSAGE_CONTENT,
                        messageId,
                        delta: sub.delta,
                      } as BaseEvent);
                    }
                    break;
                  }
                  case "text_end": {
                    closeTextSpan();
                    break;
                  }
                  case "toolcall_start": {
                    ensureToolCallStarted(sub.contentIndex, sub.partial);
                    break;
                  }
                  case "toolcall_delta": {
                    const tracked = ensureToolCallStarted(
                      sub.contentIndex,
                      sub.partial,
                    );
                    if (tracked.toolCallId && sub.delta.length > 0) {
                      emit({
                        type: EventType.TOOL_CALL_ARGS,
                        toolCallId: tracked.toolCallId,
                        delta: sub.delta,
                      } as BaseEvent);
                      tracked.emittedArgs = true;
                    }
                    break;
                  }
                  case "toolcall_end": {
                    const tracked = ensureToolCallStarted(
                      sub.contentIndex,
                      sub.partial,
                      sub.toolCall.id,
                      sub.toolCall.name,
                    );
                    if (tracked.toolCallId) {
                      if (!tracked.emittedArgs) {
                        const serializedArgs = JSON.stringify(
                          sub.toolCall.arguments ?? {},
                        );
                        emit({
                          type: EventType.TOOL_CALL_ARGS,
                          toolCallId: tracked.toolCallId,
                          delta: serializedArgs,
                        } as BaseEvent);
                        tracked.emittedArgs = true;
                      }
                      if (!tracked.emittedEnd) {
                        emit({
                          type: EventType.TOOL_CALL_END,
                          toolCallId: tracked.toolCallId,
                        } as BaseEvent);
                        tracked.emittedEnd = true;
                      }
                    }
                    break;
                  }
                  case "error": {
                    terminalError = {
                      message:
                        sub.error.errorMessage ||
                        (sub.reason === "aborted"
                          ? "Run aborted"
                          : "Model stream error"),
                      code:
                        sub.reason === "aborted"
                          ? "ABORTED"
                          : "PI_STREAM_ERROR",
                    };
                    break;
                  }
                }
                break;
              }

              case "tool_execution_start": {
                if (!emittedToolCallIds.has(event.toolCallId)) {
                  closeReasoningSpan();
                  closeTextSpan();
                  emit({
                    type: EventType.TOOL_CALL_START,
                    toolCallId: event.toolCallId,
                    toolCallName: event.toolName,
                    parentMessageId: currentAssistantMessageId,
                  } as BaseEvent);
                  emit({
                    type: EventType.TOOL_CALL_ARGS,
                    toolCallId: event.toolCallId,
                    delta: JSON.stringify(event.args ?? {}),
                  } as BaseEvent);
                  emit({
                    type: EventType.TOOL_CALL_END,
                    toolCallId: event.toolCallId,
                  } as BaseEvent);
                  emittedToolCallIds.add(event.toolCallId);
                }
                break;
              }

              case "tool_execution_end": {
                if (clientToolNames.has(event.toolName)) {
                  break;
                }
                emit({
                  type: EventType.TOOL_CALL_RESULT,
                  messageId: `msg-tool-${crypto.randomUUID()}`,
                  toolCallId: event.toolCallId,
                  content: formatToolExecutionResult(event.result),
                  role: "tool",
                } as BaseEvent);
                break;
              }

              case "turn_end": {
                closeReasoningSpan();
                closeTextSpan();
                closeOpenToolCalls();
                if (
                  event.message.role === "assistant" &&
                  (event.message.stopReason === "error" ||
                    event.message.stopReason === "aborted")
                ) {
                  terminalError ??= {
                    message:
                      event.message.errorMessage ||
                      (event.message.stopReason === "aborted"
                        ? "Run aborted"
                        : "Model turn failed"),
                    code:
                      event.message.stopReason === "aborted"
                        ? "ABORTED"
                        : "PI_TURN_ERROR",
                  };
                }
                break;
              }

              case "agent_end": {
                closeReasoningSpan();
                closeTextSpan();
                closeOpenToolCalls();
                for (const msg of event.messages) {
                  if (
                    msg.role === "assistant" &&
                    (msg.stopReason === "error" || msg.stopReason === "aborted")
                  ) {
                    terminalError ??= {
                      message:
                        msg.errorMessage ||
                        (msg.stopReason === "aborted"
                          ? "Run aborted"
                          : "Agent run failed"),
                      code:
                        msg.stopReason === "aborted"
                          ? "ABORTED"
                          : "PI_RUNTIME_ERROR",
                    };
                  }
                }
                break;
              }
            }
          };

          const unsubscribe = piAgent.subscribe(handlePiEvent);
          try {
            if (abortController.signal.aborted) {
              piAgent.abort();
              terminalError = { message: "Run aborted", code: "ABORTED" };
              return;
            }

            if (shouldContinue) {
              await piAgent.continue();
            } else if (lastMessage?.role === "user") {
              await piAgent.prompt(lastMessage);
            } else {
              await piAgent.prompt("");
            }

            if (piAgent.state.errorMessage && !terminalError) {
              terminalError = {
                message: piAgent.state.errorMessage,
                code: abortController.signal.aborted
                  ? "ABORTED"
                  : "PI_RUNTIME_ERROR",
              };
            }
          } finally {
            unsubscribe();
          }
        } catch (error) {
          const isAbort =
            abortController.signal.aborted ||
            (error instanceof Error && error.name === "AbortError");
          const code =
            error &&
            typeof error === "object" &&
            "code" in error &&
            typeof (error as { code?: unknown }).code === "string"
              ? (error as { code: string }).code
              : isAbort
                ? "ABORTED"
                : "PI_RUNTIME_ERROR";
          terminalError = {
            message:
              error instanceof Error
                ? error.message
                : typeof error === "string"
                  ? error
                  : "Unknown Pi runtime error",
            code,
          };
        } finally {
          closeReasoningSpan();
          closeTextSpan();
          closeOpenToolCalls();

          if (this.options.signal) {
            this.options.signal.removeEventListener("abort", onExternalAbort);
          }
          if (this.activeAbortController === abortController) {
            this.activeAbortController = undefined;
          }
          if (this.activeAgent === localAgent) {
            this.activeAgent = undefined;
          }

          if (!subscriber.closed) {
            if (!runStarted) {
              emit({
                type: EventType.RUN_STARTED,
                threadId: input.threadId,
                runId: input.runId,
              } as BaseEvent);
            }
            if (terminalError || abortController.signal.aborted) {
              emit({
                type: EventType.RUN_ERROR,
                message: terminalError?.message ?? "Run aborted",
                code: terminalError?.code ?? "ABORTED",
              } as BaseEvent);
            } else {
              emit({
                type: EventType.RUN_FINISHED,
                threadId: input.threadId,
                runId: input.runId,
              } as BaseEvent);
            }
            subscriber.complete();
          }
        }
      };

      void executeRun();

      return () => {
        abortController.abort();
        localAgent?.abort();
        if (this.options.signal) {
          this.options.signal.removeEventListener("abort", onExternalAbort);
        }
      };
    });

    return hooks?.observe ? hooks.observe(raw$) : raw$;
  }
}
