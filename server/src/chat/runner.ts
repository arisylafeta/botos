import { randomUUID } from "node:crypto";
import {
  classifyRunError,
  type RunErrorCategory,
  sanitizeRunError,
} from "@openbot/shared/run-error";
import { createAgUiEventNormalizer } from "./ag-ui-normalizer";
import { createMessagePartAccumulator } from "./part-accumulator";
import type { ChatStore } from "./store";
import { isInMemoryRunHub, type StreamBus } from "./stream-bus";
import type {
  ChannelMessagePart,
  ChannelMessageRecord,
  ChatStreamChunk,
  RunContext,
  TerminalRunStatus,
} from "./types";

export { createMessagePartAccumulator } from "./part-accumulator";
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
      /** Must only be `true` for trusted built-in `PiAgUiAgent` runs. */
      allowBuiltInDockEvents?: boolean;
    }
) & {
  provider?: string;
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
  resolveExecution: (input: {
    ctx: RunContext;
    runId: string;
    messages: ChannelMessageRecord[];
    signal: AbortSignal;
  }) => Promise<ResolvedAgentExecution>;
  heartbeatIntervalMs?: number;
  generateId?: () => string;
  logError?: (event: ChatRunErrorLogEvent) => void;
  onTurnComplete?: (event: {
    ctx: RunContext;
    runId: string;
    status: TerminalRunStatus;
    assistantMessageId: string | null;
    parts: ChannelMessagePart[];
    assistantText: string;
    error: string | null;
    interrupted?: boolean;
  }) => void | Promise<void>;
};

export type RunChannelTurnInput = {
  runId: string;
  workerId: string;
  messages: ChannelMessageRecord[];
  abortController?: AbortController;
  assistantMessageId?: string;
};

export type RunChannelTurnResult = {
  runId: string;
  status: TerminalRunStatus;
  assistantMessageId: string | null;
  parts: ChannelMessagePart[];
  error: string | null;
};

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

async function* normalizeExecutionChunks(
  execution: ResolvedAgentExecution,
  onInterrupt?: () => void,
): AsyncGenerator<ChatStreamChunk> {
  if (execution.kind === "chunks") {
    for await (const chunk of execution.stream) {
      yield chunk;
    }
    return;
  }
  const normalizer = createAgUiEventNormalizer({
    allowBuiltInDockEvents: execution.allowBuiltInDockEvents === true,
  });
  for await (const event of execution.events) {
    if (
      (event.type === "CUSTOM" && event.name === "openbot.headless.waiting") ||
      (event.type === "RUN_FINISHED" && event.outcome === "interrupt")
    ) {
      onInterrupt?.();
    }
    for (const chunk of normalizer.push(event)) {
      yield chunk;
    }
  }
}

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
    void deps.store.heartbeatRun(input.runId, input.workerId).catch(() => {});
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

    for await (const chunk of normalizeExecutionChunks(execution, () => {
      hadInterrupt = true;
    })) {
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
    ).catch(() => {});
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
 * for `createUiMessageSseResponse` without cancelling the server run on tab disconnect.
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
    } catch {}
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
      if (pendingEnd) safeClose();
    },
    cancel() {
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
