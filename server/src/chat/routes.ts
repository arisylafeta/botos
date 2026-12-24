import { randomUUID } from "node:crypto";
import { HANDOFF_INPUT_PREFIX } from "@openbot/shared/handoff-markers";
import {
  classifyRunError,
  type RunErrorCategory,
  sanitizeRunError,
} from "@openbot/shared/run-error";
import { createUIMessageStreamResponse, UI_MESSAGE_STREAM_HEADERS } from "ai";
import { Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { AppVariables } from "../auth/guards";
import type { ModelCatalogueReader } from "../model-catalogue";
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
const ERROR_REPORT_MAX_BYTES = 32 * 1024;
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
  /** Optional model catalogue used to validate `modelOverride` and `effort` before running. */
  modelCatalogue?: Pick<ModelCatalogueReader, "allows" | "effortsFor">;
  /** Optional hook invoked when a user attaches to a channel's live stream; returns a cleanup function. */
  onChannelStreamAttached?: (
    ownerUserId: string,
    channelId: string,
  ) => () => void;
  /** Optional hook to launch background turn execution (injectable for tests). */
  launchTurn?: (
    ctx: RunContext,
    input: Parameters<typeof runChannelTurn>[1],
  ) => void;
  /**
   * Optional preemption hook invoked when `startRun` or `submitToolOutputCas` hits
   * `RunAlreadyActiveError` for a real user action (e.g. cancels an autonomous goal
   * continuation owned by `actorUserId` so the user's message or answer proceeds).
   */
  preemptActiveRun?: (
    threadId: string,
    actorUserId: string,
  ) => Promise<boolean>;
  /**
   * Optional live-steer hook invoked by `POST /api/chat/:threadId/steer` to inject a
   * user message into an active `PiAgUiAgent` run right after its current tool step.
   */
  steerActiveRun?: (
    threadId: string,
    actorUserId: string,
    message: string,
  ) => Promise<boolean> | boolean;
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
  botId?: string;
  runId?: string;
  rawMessage: string;
};

function parsePostBody(raw: unknown): PostChatBody | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const body = raw as Record<string, unknown>;
  const out: PostChatBody = {};

  if (body.modelOverride !== undefined) {
    if (typeof body.modelOverride !== "string" || !body.modelOverride.trim()) {
      return null;
    }
    out.modelOverride = body.modelOverride.trim();
  }
  if (body.effort !== undefined) {
    if (typeof body.effort !== "string" || !body.effort.trim()) return null;
    out.effort = body.effort.trim().toLowerCase();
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
    ...(typeof body.botId === "string" && body.botId.trim()
      ? { botId: body.botId.trim() }
      : {}),
    ...(typeof body.runId === "string" && body.runId.trim()
      ? { runId: body.runId.trim() }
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
  onClose?: () => void,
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
    onClose?.();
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

    // B1/B2/M6: Validate `modelOverride` (and paired `effort`) against the offered catalogue and
    // admin allowlist BEFORE claiming a run or routing upstream.
    if (body.modelOverride !== undefined && deps.modelCatalogue) {
      if (!(await deps.modelCatalogue.allows(body.modelOverride))) {
        return context.json(
          { error: "That model isn't available. Pick another one." },
          400,
        );
      }
      if (body.effort !== undefined) {
        const efforts = await deps.modelCatalogue.effortsFor(
          body.modelOverride,
        );
        if (!efforts.includes(body.effort)) {
          return context.json(
            {
              error: "That model can't think at that level. Pick another one.",
            },
            400,
          );
        }
      }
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

      const submitToolOutput = () =>
        deps.store.submitToolOutputCas({
          threadId,
          runId: body.toolOutput?.runId ?? "",
          toolCallId: body.toolOutput?.toolCallId ?? "",
          output: sanitizedOutput,
          actorUserId: context.var.actor.id,
          workerId: deps.workerId,
          expectedRequestId: body.toolOutput?.requestId,
          expiresAt,
        });

      try {
        let resumed: Awaited<ReturnType<ChatStore["submitToolOutputCas"]>>;
        try {
          resumed = await submitToolOutput();
        } catch (error) {
          if (error instanceof RunAlreadyActiveError && deps.preemptActiveRun) {
            const preempted = await deps
              .preemptActiveRun(threadId, context.var.actor.id)
              .catch(() => false);
            if (!preempted) throw error;
            resumed = await submitToolOutput();
          } else {
            throw error;
          }
        }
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

      // Preserve the failed run's agentId when retrying in multi-agent threads (if still assigned).
      const latestFailedRun = isRetry
        ? await deps.store.getLatestFailedRun?.(threadId)
        : null;
      const effectiveAgentId =
        latestFailedRun && access.agentIds.includes(latestFailedRun.agentId)
          ? latestFailedRun.agentId
          : agentId;

      // Claim the exclusive run lock FIRST so a concurrent 409 can never delete partial
      // assistant rows or race a finishing run. If an autonomous goal continuation is
      // active on this thread, preempt it cleanly so the user's message proceeds.
      let run: Awaited<ReturnType<ChatStore["startRun"]>>;
      try {
        run = await deps.store.startRun({
          threadId,
          agentId: effectiveAgentId,
          actorUserId: context.var.actor.id,
          workerId: deps.workerId,
        });
      } catch (error) {
        if (error instanceof RunAlreadyActiveError && deps.preemptActiveRun) {
          const preempted = await deps
            .preemptActiveRun(threadId, context.var.actor.id)
            .catch(() => false);
          if (preempted) {
            try {
              run = await deps.store.startRun({
                threadId,
                agentId: effectiveAgentId,
                actorUserId: context.var.actor.id,
                workerId: deps.workerId,
              });
            } catch (retryError) {
              if (retryError instanceof RunAlreadyActiveError) {
                return context.json({ error: retryError.message }, 409);
              }
              throw retryError;
            }
          } else {
            return context.json({ error: error.message }, 409);
          }
        } else if (error instanceof RunAlreadyActiveError) {
          return context.json({ error: error.message }, 409);
        } else {
          throw error;
        }
      }
      runId = run.id;

      const failClaimedRun = async (message: string) => {
        // Release the claimed run as `stopped` so rejected pre-launch retries do not
        // overwrite `getLatestFailedRun` for subsequent error reports or valid retries.
        await deps.store
          .finishRunCas(runId, "stopped", sanitizeRunError(message))
          .catch(() => {});
      };

      const userParts: ChannelMessagePart[] | null = msg
        ? (msg.parts ?? [
            { type: "text", text: msg.content ?? "", state: "done" },
          ])
        : null;

      let shouldPersistUserMessage = Boolean(msg);
      if (isRetry) {
        // Drop any partial assistant rows produced by a prior failed run now that we hold the lock.
        await deps.store.deleteTrailingFailedAssistantMessages?.(threadId);
        const existingMessages = await deps.store.listMessages(threadId);
        const lastExisting = existingMessages.at(-1);

        if (msg && userParts) {
          if (msg.id) {
            if (msg.id.startsWith(HANDOFF_INPUT_PREFIX)) {
              const reason = "Bot handoff inputs cannot be retried.";
              await failClaimedRun(reason);
              return context.json({ error: reason }, 409);
            }
            const isLastUser =
              lastExisting?.id === msg.id && lastExisting.role === "user";
            if (isLastUser) {
              shouldPersistUserMessage = false;
            } else if (existingMessages.some((m) => m.id === msg.id)) {
              const reason = "This turn can no longer be retried.";
              await failClaimedRun(reason);
              return context.json({ error: reason }, 409);
            } else {
              // Message was never persisted (e.g. initial POST failed before DB write).
              shouldPersistUserMessage = true;
            }
          } else if (
            lastExisting?.role === "user" &&
            sameMessageParts(lastExisting.parts, userParts)
          ) {
            if (lastExisting.id.startsWith(HANDOFF_INPUT_PREFIX)) {
              const reason = "Bot handoff inputs cannot be retried.";
              await failClaimedRun(reason);
              return context.json({ error: reason }, 409);
            }
            shouldPersistUserMessage = false;
          } else if (lastExisting?.role === "assistant") {
            const reason = "This turn can no longer be retried.";
            await failClaimedRun(reason);
            return context.json({ error: reason }, 409);
          } else {
            shouldPersistUserMessage = true;
          }
        } else {
          if (lastExisting?.role !== "user") {
            const reason = "No failed user turn to retry.";
            await failClaimedRun(reason);
            return context.json({ error: reason }, 409);
          }
          if (lastExisting.id.startsWith(HANDOFF_INPUT_PREFIX)) {
            const reason = "Bot handoff inputs cannot be retried.";
            await failClaimedRun(reason);
            return context.json({ error: reason }, 409);
          }
          shouldPersistUserMessage = false;
        }
      }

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
            await failClaimedRun(message);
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
          await failClaimedRun(
            error instanceof Error ? error.message : "Failed to save message.",
          );
          throw error;
        }
      }

      ctx = {
        kind: "chat",
        threadId,
        channelId: access.channelId,
        agentId: effectiveAgentId,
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

    const leaveChannel = deps.onChannelStreamAttached?.(
      context.var.actor.id,
      access.channelId,
    );
    let outputStream = subscribed.stream;
    if (leaveChannel) {
      const reader = subscribed.stream.getReader();
      const abortSignal = context.req.raw.signal;
      const release = () => {
        abortSignal.removeEventListener("abort", release);
        leaveChannel();
      };
      abortSignal.addEventListener("abort", release, { once: true });
      outputStream = new ReadableStream({
        async pull(streamController) {
          try {
            const { done, value } = await reader.read();
            if (done) {
              release();
              streamController.close();
              return;
            }
            streamController.enqueue(value);
          } catch (error) {
            release();
            streamController.error(error);
          }
        },
        async cancel(reason) {
          release();
          await reader.cancel(reason).catch(() => {});
        },
      });
    }

    return createUIMessageStreamResponse({
      stream: outputStream,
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

    const leaveChannel = deps.onChannelStreamAttached?.(
      context.var.actor.id,
      access.channelId,
    );
    try {
      const response = createSseReplayResponse(
        deps.streamBus,
        threadId,
        keepaliveMs,
        context.req.raw.signal,
        leaveChannel,
      );
      if (!response) {
        leaveChannel?.();
        return context.body(null, 204);
      }
      return response;
    } catch (error) {
      leaveChannel?.();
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

  // Inject a live steering message into the active Pi run right after its current tool step.
  app.post(
    "/:threadId/steer",
    bodyLimit({
      maxSize: ERROR_REPORT_MAX_BYTES,
      onError: (context) =>
        context.json({ error: "Steer payload too large." }, 413),
    }),
    async (context) => {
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
      const message =
        rawBody &&
        typeof rawBody === "object" &&
        !Array.isArray(rawBody) &&
        typeof (rawBody as { message?: unknown }).message === "string"
          ? (rawBody as { message: string }).message.trim()
          : "";
      if (!message) {
        return context.json({ error: "Steer message is required." }, 400);
      }

      const steered =
        (await deps.steerActiveRun?.(
          threadId,
          context.var.actor.id,
          message,
        )) === true;
      if (!steered) {
        return context.json({ error: "No active steerable run." }, 409);
      }

      return context.json({ steered: true });
    },
  );

  // Record a user-flagged run error for future analytics with server-side classification & redaction.
  app.post(
    "/:threadId/error-report",
    bodyLimit({
      maxSize: ERROR_REPORT_MAX_BYTES,
      onError: (context) =>
        context.json({ error: "Error report payload too large." }, 413),
    }),
    async (context) => {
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

      // Never trust client-supplied channelId, category, or summary: derive everything server-side.
      const classified = classifyRunError(body.rawMessage);
      const latestFailedRun = await deps.store.getLatestFailedRun?.(threadId);
      const resolvedBotId =
        latestFailedRun?.agentId ??
        (body.botId && access.agentIds.includes(body.botId)
          ? body.botId
          : (access.agentIds[0] ?? null));
      const event: ChatRunErrorReportEvent = {
        type: "chat-run-error-report",
        reportedByUser: true,
        actorUserId: context.var.actor.id,
        channelId: access.channelId,
        threadId,
        botId: resolvedBotId,
        runId: body.runId ?? latestFailedRun?.id ?? null,
        category: classified.category,
        summary: classified.summary,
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
    },
  );

  return app;
}
