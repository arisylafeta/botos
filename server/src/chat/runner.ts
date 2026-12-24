import { randomUUID } from "node:crypto";
import {
  classifyRunError,
  type RunErrorCategory,
  sanitizeRunError,
} from "@openbot/shared/run-error";
import {
  createAgUiEventNormalizer,
  type RemoteAgentKind,
  streamRemoteAgentChunks,
} from "./remote-agent";
import type { ChatStore } from "./store";
import { isInMemoryRunHub, type StreamBus } from "./stream-bus";
import {
  type ChannelMessagePart,
  type ChannelMessageRecord,
  type ChannelMessageToolPart,
  type ChatStreamChunk,
  PAUSE_TOOLS,
  type RunContext,
  type TerminalRunStatus,
} from "./types";

export type { RunContext } from "./types";

export const DEFAULT_HEARTBEAT_INTERVAL_MS = 15_000;

export type ResolvedAgentExecution = (
  | {
      kind: "chunks";
      stream: AsyncIterable<ChatStreamChunk>;
    }
  | {
      kind: "ag_ui_events";
      events: AsyncIterable<Record<string, unknown> & { type?: unknown }>;
      /** Must only be `true` for trusted built-in `PiAgUiAgent` runs (never BYO remote agents). */
      allowBuiltInDockEvents?: boolean;
    }
  | {
      kind: RemoteAgentKind;
      endpoint: string;
      headers?: Record<string, string>;
      state?: Record<string, unknown>;
      fetchFn?: typeof fetch;
    }
) & {
  /** Optional provider identifier for structured analytics/error logging. */
  provider?: string;
  /** Optional model identifier for structured analytics/error logging. */
  model?: string;
};

export type ChatRunErrorLogEvent = {
  type: "chat-run-error";
  category: RunErrorCategory;
  summary: string;
  channelId: string | null;
  threadId: string;
  botId: string;
  runId: string;
  provider: string | null;
  model: string | null;
  message: string;
};

export type ChatRunnerDeps = {
  store: ChatStore;
  streamBus: StreamBus;
  /** Resolve how to execute a turn for the given `RunContext` (Pi agent or BYO remote agent). */
  resolveExecution: (input: {
    ctx: RunContext;
    runId: string;
    messages: ChannelMessageRecord[];
    signal: AbortSignal;
  }) => Promise<ResolvedAgentExecution>;
  heartbeatIntervalMs?: number;
  generateId?: () => string;
  /** Optional structured error logger for failed turns (defaults to JSON `console.error`). */
  logError?: (event: ChatRunErrorLogEvent) => void;
  /** Optional fire-and-forget hook invoked after a turn persists and finishes streaming. */
  onTurnComplete?: (event: {
    ctx: RunContext;
    runId: string;
    status: TerminalRunStatus;
    assistantMessageId: string | null;
    parts: ChannelMessagePart[];
    assistantText: string;
    error: string | null;
    /** True when the underlying AG-UI run ended with an interrupt / headless waiting suspension. */
    interrupted?: boolean;
  }) => void | Promise<void>;
};

export type RunChannelTurnInput = {
  runId: string;
  workerId: string;
  messages: ChannelMessageRecord[];
  abortController?: AbortController;
  /**
   * Explicit id for the persisted assistant message (e.g. `answerMessageId(fromBotId, runId)`
   * for trusted server-side `SpokenAnswer` relays). Defaults to `deps.generateId()`.
   */
  assistantMessageId?: string;
};

export type RunChannelTurnResult = {
  runId: string;
  status: TerminalRunStatus;
  assistantMessageId: string | null;
  parts: ChannelMessagePart[];
  error: string | null;
};

function messageTextOf(message: ChannelMessageRecord): string {
  return message.parts
    .map((part) => (part.type === "text" ? part.text : ""))
    .filter(Boolean)
    .join("\n");
}

function isAbortError(error: unknown, signal: AbortSignal): boolean {
  if (signal.aborted) return true;
  return error instanceof Error && error.name === "AbortError";
}

function splitModelSpec(spec?: string): {
  provider: string | null;
  model: string | null;
} {
  const trimmed = spec?.trim();
  if (!trimmed) return { provider: null, model: null };
  const slash = trimmed.indexOf("/");
  if (slash > 0 && slash < trimmed.length - 1) {
    return {
      provider: trimmed.slice(0, slash),
      model: trimmed.slice(slash + 1),
    };
  }
  return { provider: null, model: trimmed };
}

/**
 * Accumulates `ChannelMessagePart[]` from streamed AI SDK `UIMessageChunk`s
 * so completed, paused (`waiting_input`), and stopped turns persist cleanly.
 */
export function createMessagePartAccumulator() {
  const parts: ChannelMessagePart[] = [];
  const textPartIndex = new Map<string, number>();
  const reasoningPartIndex = new Map<string, number>();
  const toolPartIndex = new Map<string, number>();

  return {
    parts,
    push(chunk: ChatStreamChunk): void {
      switch (chunk.type) {
        case "text-start": {
          if (textPartIndex.has(chunk.id)) return;
          textPartIndex.set(chunk.id, parts.length);
          parts.push({ type: "text", text: "", state: "streaming" });
          return;
        }
        case "text-delta": {
          let idx = textPartIndex.get(chunk.id);
          if (idx === undefined) {
            idx = parts.length;
            textPartIndex.set(chunk.id, idx);
            parts.push({ type: "text", text: "", state: "streaming" });
          }
          const part = parts[idx];
          if (part?.type === "text") {
            part.text += chunk.delta;
          }
          return;
        }
        case "text-end": {
          const idx = textPartIndex.get(chunk.id);
          if (idx === undefined) return;
          const part = parts[idx];
          if (part?.type === "text") part.state = "done";
          return;
        }
        case "reasoning-start": {
          if (reasoningPartIndex.has(chunk.id)) return;
          reasoningPartIndex.set(chunk.id, parts.length);
          parts.push({ type: "reasoning", text: "", state: "streaming" });
          return;
        }
        case "reasoning-delta": {
          let idx = reasoningPartIndex.get(chunk.id);
          if (idx === undefined) {
            idx = parts.length;
            reasoningPartIndex.set(chunk.id, idx);
            parts.push({ type: "reasoning", text: "", state: "streaming" });
          }
          const part = parts[idx];
          if (part?.type === "reasoning") {
            part.text += chunk.delta;
          }
          return;
        }
        case "reasoning-end": {
          const idx = reasoningPartIndex.get(chunk.id);
          if (idx === undefined) return;
          const part = parts[idx];
          if (part?.type === "reasoning") part.state = "done";
          return;
        }
        case "file": {
          parts.push({
            type: "file",
            mediaType: chunk.mediaType,
            url: chunk.url,
            ...(chunk.filename ? { filename: chunk.filename } : {}),
          });
          return;
        }
        case "tool-input-start": {
          if (toolPartIndex.has(chunk.toolCallId)) return;
          toolPartIndex.set(chunk.toolCallId, parts.length);
          parts.push({
            type: `tool-${chunk.toolName}`,
            toolCallId: chunk.toolCallId,
            state: "input-streaming",
          });
          return;
        }
        case "tool-input-available": {
          const idx = toolPartIndex.get(chunk.toolCallId);
          if (idx !== undefined) {
            const existing = parts[idx];
            if (existing?.type.startsWith("tool-")) {
              parts[idx] = {
                type: `tool-${chunk.toolName}`,
                toolCallId: chunk.toolCallId,
                state: "input-available",
                input: chunk.input,
              };
              return;
            }
          }
          toolPartIndex.set(chunk.toolCallId, parts.length);
          parts.push({
            type: `tool-${chunk.toolName}`,
            toolCallId: chunk.toolCallId,
            state: "input-available",
            input: chunk.input,
          });
          return;
        }
        case "tool-output-available": {
          const idx = toolPartIndex.get(chunk.toolCallId);
          if (idx === undefined) return;
          const existing = parts[idx] as ChannelMessageToolPart | undefined;
          if (!existing?.type.startsWith("tool-")) return;
          parts[idx] = {
            ...existing,
            state: "output-available",
            output: chunk.output,
          };
          return;
        }
        case "tool-output-error": {
          const idx = toolPartIndex.get(chunk.toolCallId);
          if (idx === undefined) return;
          const existing = parts[idx] as ChannelMessageToolPart | undefined;
          if (!existing?.type.startsWith("tool-")) return;
          parts[idx] = {
            ...existing,
            state: "output-error",
            errorText: chunk.errorText,
          };
          return;
        }
        case "tool-output-denied": {
          const idx = toolPartIndex.get(chunk.toolCallId);
          if (idx === undefined) return;
          const existing = parts[idx] as ChannelMessageToolPart | undefined;
          if (!existing?.type.startsWith("tool-")) return;
          parts[idx] = {
            ...existing,
            state: "output-denied",
          };
          return;
        }
        default:
          return;
      }
    },
    finalize(finalState: "done" | "streaming" = "done"): void {
      for (const part of parts) {
        if (part.type === "text" || part.type === "reasoning") {
          part.state = finalState;
        }
      }
    },
    hasPendingPauseTool(): boolean {
      return parts.some(
        (part) =>
          part.type.startsWith("tool-") &&
          "state" in part &&
          part.state === "input-available" &&
          PAUSE_TOOLS.has(part.type.slice("tool-".length)),
      );
    },
  };
}

async function* normalizeExecutionChunks(
  execution: ResolvedAgentExecution,
  ctx: RunContext,
  runId: string,
  messages: ChannelMessageRecord[],
  signal: AbortSignal,
  onInterrupt?: () => void,
): AsyncGenerator<ChatStreamChunk> {
  if (execution.kind === "chunks") {
    for await (const chunk of execution.stream) {
      yield chunk;
    }
    return;
  }
  if (execution.kind === "ag_ui_events") {
    const normalizer = createAgUiEventNormalizer({
      allowBuiltInDockEvents: execution.allowBuiltInDockEvents === true,
    });
    for await (const event of execution.events) {
      if (
        (event.type === "CUSTOM" &&
          event.name === "openbot.headless.waiting") ||
        (event.type === "RUN_FINISHED" && event.outcome === "interrupt")
      ) {
        onInterrupt?.();
      }
      for (const chunk of normalizer.push(event)) {
        yield chunk;
      }
    }
    return;
  }
  const remoteMessages = messages.map((msg) => ({
    id: msg.id,
    role: msg.role,
    content: messageTextOf(msg),
  }));
  for await (const chunk of streamRemoteAgentChunks({
    kind: execution.kind,
    endpoint: execution.endpoint,
    headers: execution.headers,
    threadId: ctx.threadId,
    runId,
    messages: remoteMessages,
    state: execution.state,
    signal,
    fetchFn: execution.fetchFn,
  })) {
    yield chunk;
  }
}

/**
 * Unified server-side turn pipeline over Pi or BYO remote agents.
 * Decoupled from client HTTP disconnects: keeps streaming into `StreamBus`,
 * refreshes `channel_runs.heartbeat_at`, persists completed/paused/partial
 * `channel_messages`, and CAS-transitions `channel_runs` at completion.
 */
export async function runChannelTurn(
  ctx: RunContext,
  input: RunChannelTurnInput,
  deps: ChatRunnerDeps,
): Promise<RunChannelTurnResult> {
  const controller = input.abortController ?? new AbortController();
  const { signal } = controller;
  const generateId = deps.generateId ?? randomUUID;
  const assistantMessageId = input.assistantMessageId ?? generateId();
  const accumulator = createMessagePartAccumulator();

  if (
    isInMemoryRunHub(deps.streamBus) &&
    !deps.streamBus.isRunActive(ctx.threadId, input.runId)
  ) {
    deps.streamBus.registerRun(ctx.threadId, input.runId, controller);
  }

  const heartbeatIntervalMs =
    deps.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
  const heartbeatTimer = setInterval(() => {
    void deps.store.heartbeatRun(input.runId, input.workerId).catch(() => {
      // Heartbeat failure is logged/recovered by lease sweep; never crash the run loop.
    });
  }, heartbeatIntervalMs);

  let terminalStatus: TerminalRunStatus = "completed";
  let runError: string | null = null;
  let emittedTerminalChunk = false;
  let hadInterrupt = false;
  const fallbackModelSpec = splitModelSpec(ctx.modelOverride);
  let resolvedProvider: string | null = fallbackModelSpec.provider;
  let resolvedModel: string | null = fallbackModelSpec.model;

  try {
    const execution = await deps.resolveExecution({
      ctx,
      runId: input.runId,
      messages: input.messages,
      signal,
    });
    if (execution.provider) resolvedProvider = execution.provider;
    if (execution.model) resolvedModel = execution.model;

    for await (const chunk of normalizeExecutionChunks(
      execution,
      ctx,
      input.runId,
      input.messages,
      signal,
      () => {
        hadInterrupt = true;
      },
    )) {
      if (signal.aborted) {
        terminalStatus = "stopped";
        break;
      }
      if (chunk.type === "finish" || chunk.type === "abort") {
        emittedTerminalChunk = true;
      }
      if (chunk.type === "error") {
        terminalStatus = "failed";
        runError = sanitizeRunError(chunk.errorText);
        // Defer publishing the SSE error chunk until after `finishRunCas` transitions
        // the DB row out of `running` so an immediate client refetch never sees a stale active run.
        continue;
      }
      accumulator.push(chunk);
      deps.streamBus.publish(ctx.threadId, input.runId, chunk);
    }

    if (signal.aborted) {
      terminalStatus = "stopped";
    } else if (
      terminalStatus === "completed" &&
      accumulator.hasPendingPauseTool()
    ) {
      terminalStatus = "waiting_input";
    }
  } catch (error) {
    if (isAbortError(error, signal)) {
      terminalStatus = "stopped";
    } else {
      terminalStatus = "failed";
      const rawMessage = error instanceof Error ? error.message : String(error);
      runError = sanitizeRunError(rawMessage);
    }
  } finally {
    clearInterval(heartbeatTimer);
  }

  if (terminalStatus === "stopped" && !emittedTerminalChunk) {
    deps.streamBus.publish(ctx.threadId, input.runId, {
      type: "abort",
      reason: "stopped",
    });
  } else if (
    (terminalStatus === "completed" || terminalStatus === "waiting_input") &&
    !emittedTerminalChunk
  ) {
    deps.streamBus.publish(ctx.threadId, input.runId, {
      type: "finish",
      finishReason: terminalStatus === "waiting_input" ? "tool-calls" : "stop",
    });
  }

  accumulator.finalize("done");

  let persistedMessageId: string | null = null;
  let effectiveStatus: TerminalRunStatus = terminalStatus;
  let loggedFailure = false;
  const emitRunErrorLog = (errorText: string | null) => {
    if (loggedFailure) return;
    loggedFailure = true;
    const classified = classifyRunError(errorText ?? "Unknown error");
    const logEvent: ChatRunErrorLogEvent = {
      type: "chat-run-error",
      category: classified.category,
      summary: classified.summary,
      channelId: ctx.channelId ?? null,
      threadId: ctx.threadId,
      botId: ctx.agentId,
      runId: input.runId,
      provider: resolvedProvider,
      model: resolvedModel,
      message: classified.sanitizedMessage,
    };
    const emitLog =
      deps.logError ??
      ((event: ChatRunErrorLogEvent) => {
        console.error(JSON.stringify(event));
      });
    emitLog(logEvent);
  };

  try {
    if (accumulator.parts.length > 0) {
      await deps.store.appendMessage({
        id: assistantMessageId,
        threadId: ctx.threadId,
        runId: input.runId,
        role: "assistant",
        parts: accumulator.parts,
      });
      persistedMessageId = assistantMessageId;
    }

    // CAS-fenced: if /stop already transitioned this run to 'stopped', this is a safe no-op.
    const casUpdated = await deps.store.finishRunCas(
      input.runId,
      terminalStatus,
      runError,
    );
    effectiveStatus = casUpdated
      ? (casUpdated.status as TerminalRunStatus)
      : terminalStatus;

    if (effectiveStatus === "failed") {
      deps.streamBus.publish(ctx.threadId, input.runId, {
        type: "error",
        errorText: runError ?? "Unknown error",
      });
      emitRunErrorLog(runError);
    }
  } catch (persistError) {
    effectiveStatus = "failed";
    runError = sanitizeRunError(
      persistError instanceof Error
        ? persistError.message
        : String(persistError),
    );
    await deps.store
      .finishRunCas(input.runId, "failed", runError)
      .catch(() => {});
    deps.streamBus.publish(ctx.threadId, input.runId, {
      type: "error",
      errorText: runError,
    });
    emitRunErrorLog(runError);
    throw persistError;
  } finally {
    deps.streamBus.finish(ctx.threadId, input.runId, effectiveStatus);
  }

  if (deps.onTurnComplete) {
    const assistantText = accumulator.parts
      .map((part) => (part.type === "text" ? part.text : ""))
      .filter(Boolean)
      .join("\n");
    void Promise.resolve(
      deps.onTurnComplete({
        ctx,
        runId: input.runId,
        status: effectiveStatus,
        assistantMessageId: persistedMessageId,
        parts: accumulator.parts,
        assistantText,
        error: runError,
        ...(hadInterrupt ? { interrupted: true } : {}),
      }),
    ).catch(() => {
      // Never let notification/observer hooks fail or delay a chat turn.
    });
  }

  return {
    runId: input.runId,
    status: effectiveStatus,
    assistantMessageId: persistedMessageId,
    parts: accumulator.parts,
    error: runError,
  };
}

/**
 * Wraps a `StreamBus` subscription into a `ReadableStream<ChatStreamChunk>`
 * for AI SDK's `createUIMessageStreamResponse` without cancelling the server run
 * when a browser tab disconnects.
 */
export function createChunkStreamFromSubscription(
  streamBus: StreamBus,
  threadId: string,
): {
  stream: ReadableStream<ChatStreamChunk>;
  runId: string;
  truncated: boolean;
} | null {
  let unsubscribe = () => {};
  let closed = false;
  let streamController: ReadableStreamDefaultController<ChatStreamChunk> | null =
    null;

  const buffered: ChatStreamChunk[] = [];
  let pendingEnd = false;

  const safeClose = () => {
    if (closed) return;
    closed = true;
    unsubscribe();
    try {
      streamController?.close();
    } catch {
      // Already closed by downstream consumer.
    }
    streamController = null;
  };

  const subscription = streamBus.subscribeWithReplay(
    threadId,
    (envelope) => {
      if (closed) return;
      if (!streamController) {
        buffered.push(envelope.chunk);
        return;
      }
      try {
        streamController.enqueue(envelope.chunk);
      } catch {
        safeClose();
      }
    },
    () => {
      if (!streamController) {
        pendingEnd = true;
        return;
      }
      safeClose();
    },
  );

  if (!subscription) return null;
  unsubscribe = subscription.unsubscribe;

  const stream = new ReadableStream<ChatStreamChunk>({
    start(controller) {
      streamController = controller;
      if (subscription.truncated) {
        controller.enqueue({
          type: "data-truncated",
          data: { refetch: true },
        });
      }
      for (const chunk of buffered.splice(0)) {
        if (closed) return;
        try {
          controller.enqueue(chunk);
        } catch {
          safeClose();
          return;
        }
      }
      if (pendingEnd) {
        safeClose();
      }
    },
    cancel() {
      // Detach only this HTTP subscriber — never abort the underlying run!
      closed = true;
      unsubscribe();
      streamController = null;
    },
  });

  return {
    stream,
    runId: subscription.runId,
    truncated: subscription.truncated,
  };
}
