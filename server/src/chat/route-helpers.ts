import { HANDOFF_INPUT_PREFIX } from "@openbot/shared/handoff-markers";
import type { RunErrorCategory } from "@openbot/shared/run-error";
import type { MiddlewareHandler } from "hono";
import type { AppVariables } from "../auth/guards";
import type { ModelCatalogueReader } from "../model-catalogue";
import type { InspectAppForConnect } from "./pause-tools";
import type { ChatRunnerDeps, runChannelTurn } from "./runner";
import { UI_MESSAGE_STREAM_HEADERS } from "./sse-stream";
import {
  type ChatStore,
  RunAlreadyActiveError,
  ToolOutputConflictError,
  ToolOutputExpiredError,
  ToolOutputForbiddenError,
  ToolOutputInvalidError,
  ToolOutputNotFoundError,
} from "./store";
import type { StreamBus } from "./stream-bus";
import type {
  ChannelMessagePart,
  ChannelMessageRecord,
  ChannelMessageToolPart,
  ChatStreamChunk,
  RunContext,
} from "./types";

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
  markAttachmentsSent?: (input: {
    actorId: string;
    threadId: string;
    ids: readonly string[];
  }) => Promise<void>;
  inspectApp?: InspectAppForConnect;
  onErrorReport?: (event: ChatRunErrorReportEvent) => void;
  modelCatalogue?: Pick<ModelCatalogueReader, "allows" | "effortsFor">;
  onChannelStreamAttached?: (
    ownerUserId: string,
    channelId: string,
  ) => () => void;
  launchTurn?: (
    ctx: RunContext,
    input: Parameters<typeof runChannelTurn>[1],
  ) => void;
  preemptActiveRun?: (
    threadId: string,
    actorUserId: string,
  ) => Promise<boolean>;
  steerActiveRun?: (
    threadId: string,
    actorUserId: string,
    message: string,
  ) => Promise<boolean> | boolean;
};

export type PostChatBody = {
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

export type ErrorReportBody = {
  botId?: string;
  runId?: string;
  rawMessage: string;
};

export function parsePostBody(raw: unknown): PostChatBody | null {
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

export function parseErrorReportBody(raw: unknown): ErrorReportBody | null {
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

export function sameMessageParts(
  a: readonly ChannelMessagePart[],
  b: readonly ChannelMessagePart[],
): boolean {
  if (a.length !== b.length) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

export function findToolPart(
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

export function wrapStreamWithCleanup(
  stream: ReadableStream<ChatStreamChunk>,
  abortSignal: AbortSignal,
  leaveChannel: () => void,
): ReadableStream<ChatStreamChunk> {
  const reader = stream.getReader();
  const release = () => {
    abortSignal.removeEventListener("abort", release);
    leaveChannel();
  };
  abortSignal.addEventListener("abort", release, { once: true });
  return new ReadableStream({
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

export function createSseReplayResponse(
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
    } catch {}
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

export function toolOutputErrorStatus(
  error: unknown,
): 400 | 403 | 404 | 409 | 410 | null {
  if (error instanceof ToolOutputInvalidError) return 400;
  if (error instanceof ToolOutputForbiddenError) return 403;
  if (error instanceof ToolOutputNotFoundError) return 404;
  if (error instanceof ToolOutputExpiredError) return 410;
  if (
    error instanceof ToolOutputConflictError ||
    error instanceof RunAlreadyActiveError
  ) {
    return 409;
  }
  return null;
}

export async function runWithPreempt<T>(
  action: () => Promise<T>,
  threadId: string,
  actorUserId: string,
  preempt?: ChatRouteDeps["preemptActiveRun"],
): Promise<T> {
  try {
    return await action();
  } catch (error) {
    if (error instanceof RunAlreadyActiveError && preempt) {
      const preempted = await preempt(threadId, actorUserId).catch(() => false);
      if (preempted) return await action();
    }
    throw error;
  }
}

export function decideRetryPersistence(
  existingMessages: readonly ChannelMessageRecord[],
  msg: PostChatBody["message"],
  userParts: readonly ChannelMessagePart[] | null,
): { ok: true; persist: boolean } | { ok: false; reason: string } {
  const last = existingMessages.at(-1);
  if (msg && userParts) {
    if (msg.id) {
      if (msg.id.startsWith(HANDOFF_INPUT_PREFIX)) {
        return { ok: false, reason: "Bot handoff inputs cannot be retried." };
      }
      if (last?.id === msg.id && last.role === "user") {
        return { ok: true, persist: false };
      }
      if (existingMessages.some((m) => m.id === msg.id)) {
        return { ok: false, reason: "This turn can no longer be retried." };
      }
      return { ok: true, persist: true };
    }
    if (last?.role === "user" && sameMessageParts(last.parts, userParts)) {
      if (last.id.startsWith(HANDOFF_INPUT_PREFIX)) {
        return { ok: false, reason: "Bot handoff inputs cannot be retried." };
      }
      return { ok: true, persist: false };
    }
    if (last?.role === "assistant") {
      return { ok: false, reason: "This turn can no longer be retried." };
    }
    return { ok: true, persist: true };
  }
  if (last?.role !== "user") {
    return { ok: false, reason: "No failed user turn to retry." };
  }
  if (last.id.startsWith(HANDOFF_INPUT_PREFIX)) {
    return { ok: false, reason: "Bot handoff inputs cannot be retried." };
  }
  return { ok: true, persist: false };
}
