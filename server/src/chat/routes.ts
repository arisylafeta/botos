import { randomUUID } from "node:crypto";
import {
  classifyRunError,
  isRunErrorCategory,
  type RunErrorCategory,
} from "@openbot/shared/run-error";
import { createUIMessageStreamResponse, UI_MESSAGE_STREAM_HEADERS } from "ai";
import { Hono, type MiddlewareHandler } from "hono";
import type { AppVariables } from "../auth/guards";
import {
  attachmentIdsFromParts,
  type InspectAppForConnect,
  REQUEST_APP_CONNECT_TOOL,
  sanitizeVaultSecretToolOutput,
  VAULT_REQUEST_SECRET_TOOL,
  verifyRequestAppConnectOutput,
} from "./pause-tools";
import {
  type ChatRunnerDeps,
  createChunkStreamFromSubscription,
  runChannelTurn,
} from "./runner";
import {
  type ChatStore,
  RunAlreadyActiveError,
  ToolOutputConflictError,
  ToolOutputExpiredError,
  ToolOutputForbiddenError,
  ToolOutputInvalidError,
  ToolOutputNotFoundError,
} from "./store";
import {
  isInMemoryRunHub,
  type StreamBus,
  SubscriberLimitError,
} from "./stream-bus";
import {
  CHAT_CSRF_HEADER,
  CHAT_CSRF_VALUE,
  type ChannelMessagePart,
  type ChannelMessageRecord,
  type ChannelMessageToolPart,
  type RunContext,
} from "./types";

const DEFAULT_SSE_KEEPALIVE_MS = 8_000;
const sseEncoder = new TextEncoder();

export type ChatRunErrorReportEvent = {
  type: "chat-run-error-report";
  reportedByUser: true;
  actorUserId: string;
  channelId: string;
  threadId: string;
  botId: string | null;
  runId: string | null;
  category: RunErrorCategory;
  summary: string;
  message: string;
};

export type ChatRouteDeps = {
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  store: ChatStore;
  streamBus: StreamBus;
  runner: ChatRunnerDeps;
  workerId: string;
  keepaliveMs?: number;
  generateId?: () => string;
  /** Optional hook to validate and commit `/api/attachments/<id>` references on sent user messages. */
  markAttachmentsSent?: (input: {
    actorId: string;
    threadId: string;
    ids: readonly string[];
  }) => Promise<void>;
  /** Optional authoritative app-access inspector used to verify `request_app_connect` outputs server-side. */
  inspectApp?: InspectAppForConnect;
  /** Optional hook for user-flagged run error analytics reports (defaults to JSON `console.warn`). */
  onErrorReport?: (event: ChatRunErrorReportEvent) => void;
  /** Optional hook to launch background turn execution (injectable for tests). */
  launchTurn?: (
    ctx: RunContext,
    input: Parameters<typeof runChannelTurn>[1],
  ) => void;
};

type PostChatBody = {
  message?: {
    id?: string;
    parts?: ChannelMessagePart[];
    content?: string;
  };
  toolOutput?: {
    runId: string;
    toolCallId: string;
    output: unknown;
    requestId?: string;
    expiresAt?: string;
  };
  retry?: boolean;
  modelOverride?: string;
  effort?: string;
};

type ErrorReportBody = {
  channelId?: string;
  botId?: string;
  runId?: string;
  category?: RunErrorCategory;
  summary?: string;
  rawMessage: string;
};

function parsePostBody(raw: unknown): PostChatBody | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const body = raw as Record<string, unknown>;
  const out: PostChatBody = {};

  if (body.modelOverride !== undefined) {
    if (typeof body.modelOverride !== "string") return null;
    out.modelOverride = body.modelOverride;
  }
  if (body.effort !== undefined) {
    if (typeof body.effort !== "string") return null;
    out.effort = body.effort;
  }
  if (body.retry !== undefined) {
    if (typeof body.retry !== "boolean") return null;
    out.retry = body.retry;
  }

  if (body.message !== undefined) {
    if (
      !body.message ||
      typeof body.message !== "object" ||
      Array.isArray(body.message)
    ) {
      return null;
    }
    const msg = body.message as Record<string, unknown>;
    const id = typeof msg.id === "string" && msg.id.trim() ? msg.id : undefined;
    const parts = Array.isArray(msg.parts)
      ? (msg.parts as ChannelMessagePart[])
      : undefined;
    const content = typeof msg.content === "string" ? msg.content : undefined;
    if (!parts && content === undefined) return null;
    out.message = { id, parts, content };
  }

  if (body.toolOutput !== undefined) {
    if (
      !body.toolOutput ||
      typeof body.toolOutput !== "object" ||
      Array.isArray(body.toolOutput)
    ) {
      return null;
    }
    const to = body.toolOutput as Record<string, unknown>;
    if (
      typeof to.runId !== "string" ||
      !to.runId.trim() ||
      typeof to.toolCallId !== "string" ||
      !to.toolCallId.trim() ||
      !("output" in to)
    ) {
      return null;
    }
    out.toolOutput = {
      runId: to.runId,
      toolCallId: to.toolCallId,
      output: to.output,
      ...(typeof to.requestId === "string" ? { requestId: to.requestId } : {}),
      ...(typeof to.expiresAt === "string" ? { expiresAt: to.expiresAt } : {}),
    };
  }

  if (!out.message && !out.toolOutput && !out.retry) return null;
  return out;
}

function parseErrorReportBody(raw: unknown): ErrorReportBody | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const body = raw as Record<string, unknown>;
  const rawMessage =
    typeof body.rawMessage === "string"
      ? body.rawMessage
      : typeof body.message === "string"
        ? body.message
        : "";
  if (!rawMessage.trim()) return null;
  return {
    ...(typeof body.channelId === "string" && body.channelId.trim()
      ? { channelId: body.channelId.trim() }
      : {}),
    ...(typeof body.botId === "string" && body.botId.trim()
      ? { botId: body.botId.trim() }
      : {}),
    ...(typeof body.runId === "string" && body.runId.trim()
      ? { runId: body.runId.trim() }
      : {}),
    ...(isRunErrorCategory(body.category) ? { category: body.category } : {}),
    ...(typeof body.summary === "string" && body.summary.trim()
      ? { summary: body.summary.trim().slice(0, 200) }
      : {}),
    rawMessage,
  };
}

function sameMessageParts(
  a: readonly ChannelMessagePart[],
  b: readonly ChannelMessagePart[],
): boolean {
  if (a.length !== b.length) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

function createSseReplayResponse(
  streamBus: StreamBus,
  threadId: string,
  keepaliveMs: number,
  signal: AbortSignal,
): Response | null {
  let closed = false;
  let pingTimer: ReturnType<typeof setInterval> | undefined;
  let unsubscribe = () => {};
  let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null;
  const queued: Uint8Array[] = [];

  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearInterval(pingTimer);
    signal.removeEventListener("abort", cleanup);
    unsubscribe();
    try {
      controllerRef?.close();
    } catch {
      // Stream already closed.
    }
    controllerRef = null;
  };

  const enqueueFrame = (frame: Uint8Array) => {
    if (closed) return;
    if (!controllerRef) {
      queued.push(frame);
      return;
    }
    try {
      controllerRef.enqueue(frame);
    } catch {
      cleanup();
    }
  };

  const subscription = streamBus.subscribeWithReplay(
    threadId,
    (envelope) => {
      enqueueFrame(
        sseEncoder.encode(`data: ${JSON.stringify(envelope.chunk)}\n\n`),
      );
    },
    () => {
      enqueueFrame(sseEncoder.encode("data: [DONE]\n\n"));
      cleanup();
    },
  );

  if (!subscription) return null;
  unsubscribe = subscription.unsubscribe;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controllerRef = controller;
      if (subscription.truncated) {
        enqueueFrame(
          sseEncoder.encode(
            `data: ${JSON.stringify({ type: "data-truncated", data: { refetch: true } })}\n\n`,
          ),
        );
      }
      for (const frame of queued.splice(0)) {
        if (closed) return;
        try {
          controller.enqueue(frame);
        } catch {
          cleanup();
          return;
        }
      }
      if (closed || signal.aborted) {
        cleanup();
        return;
      }
      pingTimer = setInterval(() => {
        if (closed) return;
        try {
          controller.enqueue(sseEncoder.encode(": ping\n\n"));
        } catch {
          cleanup();
        }
      }, keepaliveMs);
      signal.addEventListener("abort", cleanup, { once: true });
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      ...UI_MESSAGE_STREAM_HEADERS,
      "cache-control": "no-store",
    },
  });
}

function findToolPart(
  messages: readonly ChannelMessageRecord[],
  runId: string,
  toolCallId: string,
): ChannelMessageToolPart | undefined {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (!msg || msg.runId !== runId) continue;
    const found = msg.parts.find(
      (part): part is ChannelMessageToolPart =>
        part.type.startsWith("tool-") &&
        "toolCallId" in part &&
        part.toolCallId === toolCallId,
    );
    if (found) return found;
  }
  return undefined;
}

export function createChatRoutes(deps: ChatRouteDeps) {
  const app = new Hono<{ Variables: AppVariables }>();
  const keepaliveMs = deps.keepaliveMs ?? DEFAULT_SSE_KEEPALIVE_MS;
  const generateId = deps.generateId ?? randomUUID;
  const launchTurn =
    deps.launchTurn ??
    ((ctx, input) => {
      void runChannelTurn(ctx, input, deps.runner);
    });

  app.use("*", deps.requireUser);

  // Enforce same-origin CSRF header on every mutating chat endpoint.
  app.use("*", async (context, next) => {
    if (
      context.req.method === "POST" &&
      context.req.header(CHAT_CSRF_HEADER) !== CHAT_CSRF_VALUE
    ) {
      return context.json({ error: "Invalid chat request." }, 403);
    }
    await next();
  });

  // Single source of truth on mount/reload.
  app.get("/:threadId/messages", async (context) => {
    context.header("Cache-Control", "no-store");
    const threadId = context.req.param("threadId");
    const access = await deps.store.resolveThreadAccess(
      context.var.actor.id,
      threadId,
    );
    if (!access) {
      return context.json({ error: "Thread not found." }, 404);
    }

    const [messages, activeRun] = await Promise.all([
      deps.store.listMessages(threadId),
      deps.store.getActiveRun(threadId),
    ]);

    return context.json({
      messages,
      activeRun: activeRun
        ? { id: activeRun.id, status: activeRun.status }
        : null,
    });
  });

  // Submit a user message or resume a paused tool call, returning an AI SDK SSE stream.
  app.post("/:threadId", async (context) => {
    context.header("Cache-Control", "no-store");
    const threadId = context.req.param("threadId");
    const access = await deps.store.resolveThreadAccess(
      context.var.actor.id,
      threadId,
    );
    if (!access) {
      return context.json({ error: "Thread not found." }, 404);
    }

    const rawBody: unknown = await context.req.json().catch(() => null);
    const body = parsePostBody(rawBody);
    if (!body) {
      return context.json({ error: "Invalid chat payload." }, 400);
    }

    const agentId = access.agentIds[0];
    if (!agentId) {
      return context.json({ error: "No agent assigned to this channel." }, 409);
    }

    let runId: string;
    let ctx: RunContext;

    if (body.toolOutput) {
      const expiresAt = body.toolOutput.expiresAt
        ? new Date(body.toolOutput.expiresAt)
        : undefined;
      if (expiresAt && Number.isNaN(expiresAt.getTime())) {
        return context.json({ error: "Invalid expiresAt timestamp." }, 400);
      }

      // Defense-in-depth: sanitize `vault_request_secret` outputs BEFORE hitting the store so
      // raw `value`/`secret`/`token`/`password` fields can never be persisted or sent to the LLM.
      let sanitizedOutput = body.toolOutput.output;
      const existingMessages = await deps.store.listMessages(threadId);
      const targetPart = findToolPart(
        existingMessages,
        body.toolOutput.runId,
        body.toolOutput.toolCallId,
      );
      if (
        targetPart &&
        targetPart.type.slice("tool-".length) === VAULT_REQUEST_SECRET_TOOL
      ) {
        const sanitized = sanitizeVaultSecretToolOutput(
          body.toolOutput.output,
          targetPart.input,
        );
        if (!sanitized) {
          return context.json(
            { error: "Invalid vault_request_secret tool output." },
            400,
          );
        }
        sanitizedOutput = sanitized;
      } else if (
        targetPart &&
        targetPart.type.slice("tool-".length) === REQUEST_APP_CONNECT_TOOL
      ) {
        sanitizedOutput = await verifyRequestAppConnectOutput({
          rawOutput: body.toolOutput.output,
          toolInput: targetPart.input,
          actorUserId: context.var.actor.id,
          agentId,
          inspectApp: deps.inspectApp,
        });
      }

      try {
        const resumed = await deps.store.submitToolOutputCas({
          threadId,
          runId: body.toolOutput.runId,
          toolCallId: body.toolOutput.toolCallId,
          output: sanitizedOutput,
          actorUserId: context.var.actor.id,
          workerId: deps.workerId,
          expectedRequestId: body.toolOutput.requestId,
          expiresAt,
        });
        runId = resumed.run.id;
      } catch (error) {
        if (error instanceof ToolOutputInvalidError) {
          return context.json({ error: error.message }, 400);
        }
        if (error instanceof ToolOutputNotFoundError) {
          return context.json({ error: error.message }, 404);
        }
        if (error instanceof ToolOutputForbiddenError) {
          return context.json({ error: error.message }, 403);
        }
        if (error instanceof ToolOutputExpiredError) {
          return context.json({ error: error.message }, 410);
        }
        if (
          error instanceof ToolOutputConflictError ||
          error instanceof RunAlreadyActiveError
        ) {
          return context.json({ error: error.message }, 409);
        }
        throw error;
      }

      ctx = {
        kind: "approval_resume",
        threadId,
        channelId: access.channelId,
        agentId,
        actorUserId: context.var.actor.id,
        initiator: { kind: "person" },
        approvalId: body.toolOutput.runId,
        requestId: body.toolOutput.requestId,
        resumedToolCallId: body.toolOutput.toolCallId,
        modelOverride: body.modelOverride,
        effort: body.effort,
      };
    } else {
      const msg = body.message;
      const isRetry = body.retry === true;
      if (!msg && !isRetry) {
        return context.json({ error: "Invalid chat payload." }, 400);
      }

      if (isRetry) {
        // Drop any partial assistant rows produced by a prior failed run before re-running.
        await deps.store.deleteTrailingFailedAssistantMessages?.(threadId);
      }

      const existingMessages = isRetry
        ? await deps.store.listMessages(threadId)
        : [];
      const userParts: ChannelMessagePart[] | null = msg
        ? (msg.parts ?? [
            { type: "text", text: msg.content ?? "", state: "done" },
          ])
        : null;

      let shouldPersistUserMessage = Boolean(msg);
      if (isRetry) {
        if (msg && userParts) {
          const matchedById = Boolean(
            msg.id && existingMessages.some((m) => m.id === msg.id),
          );
          const lastExisting = existingMessages.at(-1);
          const matchedLastUser =
            !msg.id &&
            lastExisting?.role === "user" &&
            sameMessageParts(lastExisting.parts, userParts);
          shouldPersistUserMessage = !(matchedById || matchedLastUser);
        } else if (!existingMessages.some((m) => m.role === "user")) {
          return context.json({ error: "No message to retry." }, 400);
        }
      }

      let run: Awaited<ReturnType<ChatStore["startRun"]>>;
      try {
        run = await deps.store.startRun({
          threadId,
          agentId,
          actorUserId: context.var.actor.id,
          workerId: deps.workerId,
        });
      } catch (error) {
        if (error instanceof RunAlreadyActiveError) {
          return context.json({ error: error.message }, 409);
        }
        throw error;
      }
      runId = run.id;

      if (shouldPersistUserMessage && msg && userParts) {
        const attachmentIds = attachmentIdsFromParts(userParts);
        if (attachmentIds.length > 0 && deps.markAttachmentsSent) {
          try {
            await deps.markAttachmentsSent({
              actorId: context.var.actor.id,
              threadId,
              ids: attachmentIds,
            });
          } catch (error) {
            const message =
              error instanceof Error
                ? error.message
                : "Attachments could not be saved.";
            await deps.store
              .finishRunCas(runId, "failed", message)
              .catch(() => {});
            return context.json({ error: message }, 400);
          }
        }
        try {
          await deps.store.appendMessage({
            id: msg.id ?? generateId(),
            threadId,
            runId,
            role: "user",
            parts: userParts,
            ...(isRetry ? { ifNotExists: true } : {}),
          });
        } catch (error) {
          await deps.store
            .finishRunCas(
              runId,
              "failed",
              error instanceof Error
                ? error.message
                : "Failed to save message.",
            )
            .catch(() => {});
          throw error;
        }
      }

      ctx = {
        kind: "chat",
        threadId,
        channelId: access.channelId,
        agentId,
        actorUserId: context.var.actor.id,
        initiator: { kind: "person" },
        modelOverride: body.modelOverride,
        effort: body.effort,
      };
    }

    const messages = await deps.store.listMessages(threadId);
    const controller = new AbortController();
    if (isInMemoryRunHub(deps.streamBus)) {
      deps.streamBus.registerRun(threadId, runId, controller);
    }

    // Subscribe BEFORE launching the turn so zero initial chunks can be missed.
    let subscribed: ReturnType<typeof createChunkStreamFromSubscription>;
    try {
      subscribed = createChunkStreamFromSubscription(deps.streamBus, threadId);
    } catch (error) {
      if (error instanceof SubscriberLimitError) {
        deps.streamBus.finish(threadId, runId, "failed");
        await deps.store
          .finishRunCas(runId, "failed", error.message)
          .catch(() => {});
        return context.json({ error: error.message }, 429);
      }
      throw error;
    }

    launchTurn(ctx, {
      runId,
      workerId: deps.workerId,
      messages,
      abortController: controller,
    });

    if (!subscribed) {
      return context.json({ runId, status: "running" }, 202);
    }

    return createUIMessageStreamResponse({
      stream: subscribed.stream,
      headers: {
        "cache-control": "no-store",
        "x-botos-run-id": runId,
      },
    });
  });

  // Attach to an in-flight run using atomic replay + live tail; 204 when idle.
  app.get("/:threadId/stream", async (context) => {
    context.header("Cache-Control", "no-store");
    const threadId = context.req.param("threadId");
    const access = await deps.store.resolveThreadAccess(
      context.var.actor.id,
      threadId,
    );
    if (!access) {
      return context.json({ error: "Thread not found." }, 404);
    }

    try {
      const response = createSseReplayResponse(
        deps.streamBus,
        threadId,
        keepaliveMs,
        context.req.raw.signal,
      );
      if (!response) {
        return context.body(null, 204);
      }
      return response;
    } catch (error) {
      if (error instanceof SubscriberLimitError) {
        return context.json({ error: error.message }, 429);
      }
      throw error;
    }
  });

  // Cancel the active run cleanly, CAS-fenced so a late onFinish cannot overwrite 'stopped'.
  app.post("/:threadId/stop", async (context) => {
    context.header("Cache-Control", "no-store");
    const threadId = context.req.param("threadId");
    const access = await deps.store.resolveThreadAccess(
      context.var.actor.id,
      threadId,
    );
    if (!access) {
      return context.json({ error: "Thread not found." }, 404);
    }

    const activeRun = await deps.store.getActiveRun(threadId);
    if (activeRun?.status !== "running") {
      return context.json({ error: "No active run to stop." }, 409);
    }

    deps.streamBus.cancel(threadId, activeRun.id, "Stopped by user.");
    const updated = await deps.store.finishRunCas(activeRun.id, "stopped");
    deps.streamBus.finish(threadId, activeRun.id, "stopped");

    return context.json({
      stopped: Boolean(updated),
      runId: activeRun.id,
      status: updated?.status ?? activeRun.status,
    });
  });

  // Record a user-flagged run error for future analytics with server-side secret redaction.
  app.post("/:threadId/error-report", async (context) => {
    context.header("Cache-Control", "no-store");
    const threadId = context.req.param("threadId");
    const access = await deps.store.resolveThreadAccess(
      context.var.actor.id,
      threadId,
    );
    if (!access) {
      return context.json({ error: "Thread not found." }, 404);
    }

    const rawBody: unknown = await context.req.json().catch(() => null);
    const body = parseErrorReportBody(rawBody);
    if (!body) {
      return context.json({ error: "Invalid error report payload." }, 400);
    }

    const classified = classifyRunError(body.rawMessage);
    const event: ChatRunErrorReportEvent = {
      type: "chat-run-error-report",
      reportedByUser: true,
      actorUserId: context.var.actor.id,
      channelId: body.channelId ?? access.channelId,
      threadId,
      botId: body.botId ?? access.agentIds[0] ?? null,
      runId: body.runId ?? null,
      category: body.category ?? classified.category,
      summary: body.summary ?? classified.summary,
      message: classified.sanitizedMessage,
    };
    const emitReport =
      deps.onErrorReport ??
      ((report: ChatRunErrorReportEvent) => {
        console.warn(JSON.stringify(report));
      });
    emitReport(event);

    return context.json({
      logged: true,
      category: event.category,
    });
  });

  return app;
}
