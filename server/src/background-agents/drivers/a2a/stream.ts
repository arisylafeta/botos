import {
  buildA2aMessageParams,
  buildA2aPushConfig,
  normalizeA2aPayload,
} from "../a2a-normalizer";
import {
  type AbortControllerRegistry,
  readHttpErrorBody,
} from "../shared/http-utils";
import {
  createAbortError,
  errorMessage,
  isRecord,
  parseJsonObject,
} from "../shared/json-utils";
import { bindAbortSignal } from "../shared/process-utils";
import { readSseStream } from "../shared/stream-utils";
import type {
  BgAgentEvent,
  DriverConnectionContext,
  DriverRunHandle,
  DriverStartInput,
} from "../types";
import {
  buildA2aTaskParams,
  type CachedA2aEndpoint,
  discoverA2aEndpoint,
  postA2aJsonRpc,
  registerA2aPushNotification,
  sendA2aRpcCall,
} from "./rpc";

export async function startA2aRun(
  ctx: DriverConnectionContext,
  input: DriverStartInput,
  onEvent: (e: BgAgentEvent) => void,
  cache: Map<string, CachedA2aEndpoint>,
  activeWatches: AbortControllerRegistry,
): Promise<DriverRunHandle> {
  if (input.signal.aborted) {
    throw createAbortError("A2A run aborted before start.");
  }
  const endpoint = await discoverA2aEndpoint(ctx, cache);
  const streaming = endpoint.card.capabilities?.streaming ?? true;
  const method =
    endpoint.dialect === "1.0"
      ? streaming
        ? "SendStreamingMessage"
        : "SendMessage"
      : streaming
        ? "message/stream"
        : "message/send";

  const fullText = input.instructions
    ? `${input.instructions}\n\n${input.prompt}`
    : input.prompt;
  const pushConfig = buildA2aPushConfig(input);
  const params = buildA2aMessageParams(endpoint.dialect, fullText, {
    contextId: input.externalSessionId,
    pushConfig,
  });

  const controller = new AbortController();
  const tracked = activeWatches.track(
    ctx.connectionId,
    controller,
    input.runId,
  );
  const cleanupAbort = bindAbortSignal(input.signal, () => controller.abort());
  const cleanupSignal = () => {
    cleanupAbort();
    tracked.untrack();
  };

  let response: Response;
  try {
    response = await postA2aJsonRpc(
      ctx,
      endpoint,
      method,
      params,
      {
        Accept: streaming
          ? "text/event-stream, application/json"
          : "application/json",
        "Idempotency-Key": input.idempotencyKey,
      },
      controller.signal,
    );
  } catch (error) {
    cleanupSignal();
    throw error;
  }

  if (!response.ok) {
    cleanupSignal();
    const detail = await readHttpErrorBody(response, 200);
    throw new Error(
      `A2A ${method} HTTP ${response.status}${detail ? `: ${detail}` : ""}`,
    );
  }

  const contentType = response.headers.get("content-type") ?? "";
  let resolvedTaskId = input.runId;
  let resolvedContextId = input.externalSessionId ?? input.sessionId;
  let lastCursor: string | undefined;
  let boundEmitted = false;
  let pushRegistered = false;
  let pushPromise: Promise<void> | null = null;
  let terminalEmitted = false;

  const emitBoundIfNeeded = (taskId?: string, contextId?: string) => {
    if (taskId) {
      resolvedTaskId = taskId;
      tracked.updateRunId(taskId);
    }
    if (contextId) resolvedContextId = contextId;
    if (!boundEmitted && (taskId || contextId)) {
      boundEmitted = true;
      onEvent({
        type: "session.bound",
        externalSessionId: resolvedContextId,
        externalRunId: resolvedTaskId,
        ts: Date.now(),
      });
    }
    if (
      taskId &&
      pushConfig &&
      !pushRegistered &&
      endpoint.card.capabilities?.pushNotifications
    ) {
      pushRegistered = true;
      pushPromise = registerA2aPushNotification(
        ctx,
        endpoint,
        taskId,
        pushConfig,
      );
    }
  };

  if (!contentType.includes("text/event-stream") || !response.body) {
    try {
      const rawBody: unknown = await response.json();
      const body = isRecord(rawBody) ? rawBody : {};
      if (isRecord(body.error)) {
        throw new Error(
          `A2A ${method} error: ${String(body.error.message ?? "unknown")}`,
        );
      }
      const normalized = normalizeA2aPayload(body, Date.now());
      emitBoundIfNeeded(normalized.taskId, normalized.contextId);
      if (!boundEmitted) emitBoundIfNeeded(resolvedTaskId, resolvedContextId);
      if (pushPromise) await pushPromise;
      for (const ev of normalized.events) {
        if (ev.type === "run.terminal") terminalEmitted = true;
        onEvent(ev);
      }
      return {
        externalSessionId: resolvedContextId,
        externalRunId: resolvedTaskId,
        attachRequired: !terminalEmitted && !pushConfig,
      };
    } finally {
      cleanupSignal();
    }
  }

  let resolveFirstFrame!: () => void;
  let firstFrameResolved = false;
  const firstFrameReady = new Promise<void>((resolve) => {
    resolveFirstFrame = () => {
      if (!firstFrameResolved) {
        firstFrameResolved = true;
        resolve();
      }
    };
  });

  const pump = readSseStream(
    response.body,
    (frame) => {
      if (frame.id) {
        lastCursor = frame.id;
        onEvent({ type: "cursor", cursor: frame.id, ts: Date.now() });
      }
      if (!frame.data.trim()) return;
      const parsed = parseJsonObject(frame.data);
      if (!parsed) return;
      if (isRecord(parsed.error)) {
        if (!terminalEmitted) {
          terminalEmitted = true;
          onEvent({
            type: "run.terminal",
            outcome: "failed",
            error: String(parsed.error.message ?? "A2A SSE error"),
            ts: Date.now(),
          });
        }
        resolveFirstFrame();
        return;
      }
      const normalized = normalizeA2aPayload(parsed, Date.now());
      emitBoundIfNeeded(normalized.taskId, normalized.contextId);
      for (const ev of normalized.events) {
        if (ev.type === "run.terminal") {
          if (terminalEmitted) continue;
          terminalEmitted = true;
        }
        onEvent(ev);
      }
      resolveFirstFrame();
    },
    controller.signal,
  )
    .catch((error) => {
      if (!controller.signal.aborted && !terminalEmitted) {
        terminalEmitted = true;
        onEvent({
          type: "run.terminal",
          outcome: "failed",
          error: errorMessage(error),
          ts: Date.now(),
        });
      }
    })
    .finally(() => {
      resolveFirstFrame();
      cleanupSignal();
    });

  let bindTimer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    firstFrameReady,
    pump,
    new Promise<void>((resolve) => {
      bindTimer = setTimeout(resolve, 1_500);
    }),
  ]);
  if (bindTimer) clearTimeout(bindTimer);

  if (!boundEmitted) emitBoundIfNeeded(resolvedTaskId, resolvedContextId);
  if (pushPromise) await pushPromise;

  return {
    externalSessionId: resolvedContextId,
    externalRunId: resolvedTaskId,
    ...(lastCursor ? { watchCursor: lastCursor } : {}),
    attachRequired: !terminalEmitted,
  };
}

export async function watchA2aTask(
  ctx: DriverConnectionContext,
  ref: { externalRunId: string; cursor?: string },
  onEvent: (e: BgAgentEvent) => void,
  signal: AbortSignal,
  cache: Map<string, CachedA2aEndpoint>,
  activeWatches: AbortControllerRegistry,
): Promise<void> {
  // Abort any still-open stream for this externalRunId on this connection so duplicate watches cannot overlap.
  activeWatches.abortRun(ctx.connectionId, ref.externalRunId);

  const controller = new AbortController();
  const tracked = activeWatches.track(
    ctx.connectionId,
    controller,
    ref.externalRunId,
  );
  const cleanupAbort = bindAbortSignal(signal, () => controller.abort());

  try {
    const endpoint = await discoverA2aEndpoint(ctx, cache);
    const method =
      endpoint.dialect === "1.0" ? "SubscribeToTask" : "tasks/resubscribe";
    const params = buildA2aTaskParams(endpoint.dialect, ref.externalRunId);

    const response = await postA2aJsonRpc(
      ctx,
      endpoint,
      method,
      params,
      {
        Accept: "text/event-stream, application/json",
        ...(ref.cursor ? { "Last-Event-ID": ref.cursor } : {}),
      },
      controller.signal,
    );

    if (
      response.ok &&
      response.headers.get("content-type")?.includes("text/event-stream") &&
      response.body
    ) {
      await readSseStream(
        response.body,
        (frame) => {
          if (frame.id) {
            onEvent({ type: "cursor", cursor: frame.id, ts: Date.now() });
          }
          if (!frame.data.trim()) return;
          const parsed = parseJsonObject(frame.data);
          if (!parsed) return;
          for (const ev of normalizeA2aPayload(parsed, Date.now()).events) {
            onEvent(ev);
          }
        },
        controller.signal,
      );
      return;
    }

    const getMethod = endpoint.dialect === "1.0" ? "GetTask" : "tasks/get";
    const body = await sendA2aRpcCall(
      ctx,
      endpoint,
      getMethod,
      params,
      controller.signal,
    );
    for (const ev of normalizeA2aPayload(body, Date.now()).events) {
      onEvent(ev);
    }
  } finally {
    cleanupAbort();
    tracked.untrack();
  }
}
