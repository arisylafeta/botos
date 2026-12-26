import { randomUUID } from "node:crypto";
import { classifyRunError, sanitizeRunError } from "@openbot/shared/run-error";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { AppVariables } from "../auth/guards";
import {
  attachmentIdsFromParts,
  REQUEST_APP_CONNECT_TOOL,
  sanitizeVaultSecretToolOutput,
  VAULT_REQUEST_SECRET_TOOL,
  verifyRequestAppConnectOutput,
} from "./pause-tools";
import {
  type ChatRouteDeps,
  type ChatRunErrorReportEvent,
  decideRetryPersistence,
  findToolPart,
  parseErrorReportBody,
  parsePostBody,
  runWithPreempt,
  toolOutputErrorStatus,
  wrapStreamWithCleanup,
} from "./route-helpers";
import { createChunkStreamFromSubscription, runChannelTurn } from "./runner";
import {
  createSseReplayResponse,
  createUiMessageSseResponse,
} from "./sse-stream";
import { RunAlreadyActiveError } from "./store";
import { isInMemoryRunHub, SubscriberLimitError } from "./stream-bus";
import {
  CHAT_CSRF_HEADER,
  CHAT_CSRF_VALUE,
  type ChannelMessagePart,
  type RunContext,
} from "./types";

export type { ChatRouteDeps, ChatRunErrorReportEvent } from "./route-helpers";

const DEFAULT_SSE_KEEPALIVE_MS = 8_000;
const ERROR_REPORT_MAX_BYTES = 32 * 1024;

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

  app.use("*", async (context, next) => {
    if (
      context.req.method === "POST" &&
      context.req.header(CHAT_CSRF_HEADER) !== CHAT_CSRF_VALUE
    ) {
      return context.json({ error: "Invalid chat request." }, 403);
    }
    await next();
  });

  const loadAccess = async (c: {
    header: (k: string, v: string) => void;
    req: { param: (k: string) => string };
    var: AppVariables;
  }) => {
    c.header("Cache-Control", "no-store");
    const threadId = c.req.param("threadId");
    const access = await deps.store.resolveThreadAccess(
      c.var.actor.id,
      threadId,
    );
    return access ? { threadId, access } : null;
  };

  app.get("/:threadId/messages", async (context) => {
    const resolved = await loadAccess(context);
    if (!resolved) return context.json({ error: "Thread not found." }, 404);
    const { threadId } = resolved;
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

  app.post("/:threadId", async (context) => {
    const resolved = await loadAccess(context);
    if (!resolved) return context.json({ error: "Thread not found." }, 404);
    const { threadId, access } = resolved;

    const rawBody: unknown = await context.req.json().catch(() => null);
    const body = parsePostBody(rawBody);
    if (!body) return context.json({ error: "Invalid chat payload." }, 400);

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

      let sanitizedOutput = body.toolOutput.output;
      const existingMessages = await deps.store.listMessages(threadId);
      const targetPart = findToolPart(
        existingMessages,
        body.toolOutput.runId,
        body.toolOutput.toolCallId,
      );
      const targetTool = targetPart?.type.slice("tool-".length);
      if (targetTool === VAULT_REQUEST_SECRET_TOOL && targetPart) {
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
      } else if (targetTool === REQUEST_APP_CONNECT_TOOL && targetPart) {
        sanitizedOutput = await verifyRequestAppConnectOutput({
          rawOutput: body.toolOutput.output,
          toolInput: targetPart.input,
          actorUserId: context.var.actor.id,
          agentId,
          inspectApp: deps.inspectApp,
          verifier: deps.pauseToolVerifier,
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
        const resumed = await runWithPreempt(
          submitToolOutput,
          threadId,
          context.var.actor.id,
          deps.preemptActiveRun,
        );
        runId = resumed.run.id;
      } catch (error) {
        const status = toolOutputErrorStatus(error);
        if (status && error instanceof Error) {
          return context.json({ error: error.message }, status);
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
      const latestFailedRun = isRetry
        ? await deps.store.getLatestFailedRun?.(threadId)
        : null;
      const effectiveAgentId =
        latestFailedRun && access.agentIds.includes(latestFailedRun.agentId)
          ? latestFailedRun.agentId
          : agentId;

      try {
        const run = await runWithPreempt(
          () =>
            deps.store.startRun({
              threadId,
              agentId: effectiveAgentId,
              actorUserId: context.var.actor.id,
              workerId: deps.workerId,
            }),
          threadId,
          context.var.actor.id,
          deps.preemptActiveRun,
        );
        runId = run.id;
      } catch (error) {
        if (error instanceof RunAlreadyActiveError) {
          return context.json({ error: error.message }, 409);
        }
        throw error;
      }

      const failClaimedRun = async (message: string) => {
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
        await deps.store.deleteTrailingFailedAssistantMessages?.(threadId);
        const existingMessages = await deps.store.listMessages(threadId);
        const decision = decideRetryPersistence(
          existingMessages,
          msg,
          userParts,
        );
        if (!decision.ok) {
          await failClaimedRun(decision.reason);
          return context.json({ error: decision.reason }, 409);
        }
        shouldPersistUserMessage = decision.persist;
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

    if (!subscribed) return context.json({ runId, status: "running" }, 202);

    const leaveChannel = deps.onChannelStreamAttached?.(
      context.var.actor.id,
      access.channelId,
    );
    const outputStream = leaveChannel
      ? wrapStreamWithCleanup(
          subscribed.stream,
          context.req.raw.signal,
          leaveChannel,
        )
      : subscribed.stream;

    return createUiMessageSseResponse(outputStream, {
      signal: context.req.raw.signal,
      headers: {
        "cache-control": "no-store",
        "x-botos-run-id": runId,
      },
    });
  });

  app.get("/:threadId/stream", async (context) => {
    const resolved = await loadAccess(context);
    if (!resolved) return context.json({ error: "Thread not found." }, 404);
    const { threadId, access } = resolved;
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

  app.post("/:threadId/stop", async (context) => {
    const resolved = await loadAccess(context);
    if (!resolved) return context.json({ error: "Thread not found." }, 404);
    const { threadId } = resolved;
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

  app.post(
    "/:threadId/steer",
    bodyLimit({
      maxSize: ERROR_REPORT_MAX_BYTES,
      onError: (c) => c.json({ error: "Steer payload too large." }, 413),
    }),
    async (context) => {
      const resolved = await loadAccess(context);
      if (!resolved) return context.json({ error: "Thread not found." }, 404);
      const { threadId } = resolved;
      const rawBody: unknown = await context.req.json().catch(() => null);
      const message =
        rawBody &&
        typeof rawBody === "object" &&
        !Array.isArray(rawBody) &&
        typeof (rawBody as { message?: unknown }).message === "string"
          ? (rawBody as { message: string }).message.trim()
          : "";
      if (!message)
        return context.json({ error: "Steer message is required." }, 400);
      const steered =
        (await deps.steerActiveRun?.(
          threadId,
          context.var.actor.id,
          message,
        )) === true;
      if (!steered)
        return context.json({ error: "No active steerable run." }, 409);
      return context.json({ steered: true });
    },
  );

  app.post(
    "/:threadId/error-report",
    bodyLimit({
      maxSize: ERROR_REPORT_MAX_BYTES,
      onError: (c) => c.json({ error: "Error report payload too large." }, 413),
    }),
    async (context) => {
      const resolved = await loadAccess(context);
      if (!resolved) return context.json({ error: "Thread not found." }, 404);
      const { threadId, access } = resolved;
      const body = parseErrorReportBody(
        await context.req.json().catch(() => null),
      );
      if (!body)
        return context.json({ error: "Invalid error report payload." }, 400);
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
      (
        deps.onErrorReport ??
        ((report: ChatRunErrorReportEvent) =>
          console.warn(JSON.stringify(report)))
      )(event);
      return context.json({ logged: true, category: event.category });
    },
  );

  return app;
}
