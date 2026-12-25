import {
  type A2aAgentCard,
  A2aCrossOriginError,
  type A2aDialect,
  assertSameOriginRpcUrl,
  buildA2aMessageParams,
  buildA2aPushConfig,
  buildCardCandidateUrls,
  type DiscoveredA2aEndpoint,
  defaultA2aCapabilities,
  detectDialectFromCard,
  type NormalizedA2aFrame,
  normalizeA2aPayload,
  resolveRpcUrlFromCard,
} from "./a2a-normalizer";
import {
  AbortControllerRegistry,
  buildRemoteHeaders,
  readHttpErrorBody,
} from "./shared/http-utils";
import { createAbortError, isRecord } from "./shared/json-utils";
import { bindAbortSignal } from "./shared/process-utils";
import { readSseStream } from "./shared/stream-utils";
import type {
  BackgroundAgentDriver,
  BgAgentEvent,
  DriverConnectionContext,
  DriverProbeResult,
  DriverRunHandle,
  DriverStartInput,
  PermissionReply,
} from "./types";

export { type A2aDialect, type NormalizedA2aFrame, normalizeA2aPayload };

function buildA2aHeaders(
  ctx: DriverConnectionContext,
  dialect: A2aDialect,
  extra: Record<string, string> = {},
): Record<string, string> {
  return buildRemoteHeaders({
    customHeaders: ctx.remoteConfig?.customHeaders,
    bearerToken: ctx.secrets?.outboundToken,
    extra: {
      "Content-Type": "application/json",
      ...(dialect === "1.0" ? { "A2A-Version": "1.0" } : {}),
      ...extra,
    },
  });
}

export class A2aDriver implements BackgroundAgentDriver {
  readonly id = "a2a_http" as const;
  private readonly discovered = new Map<
    string,
    DiscoveredA2aEndpoint & { endpointUrl: string }
  >();
  private readonly activeWatches = new AbortControllerRegistry();

  private async discover(
    ctx: DriverConnectionContext,
  ): Promise<DiscoveredA2aEndpoint> {
    if (!ctx.endpointUrl) {
      throw new Error(
        `A2A driver requires ctx.endpointUrl for "${ctx.connectionId}".`,
      );
    }

    const cached = this.discovered.get(ctx.connectionId);
    if (cached && cached.endpointUrl === ctx.endpointUrl) {
      assertSameOriginRpcUrl(cached.rpcUrl, ctx.endpointUrl);
      return cached;
    }

    const fetchFn = ctx.fetchFn ?? fetch;
    const headers = buildRemoteHeaders({
      customHeaders: ctx.remoteConfig?.customHeaders,
      bearerToken: ctx.secrets?.outboundToken,
      extra: { Accept: "application/json" },
    });

    let card: A2aAgentCard | null = null;
    let lastStatus = 0;

    for (const candidateUrl of buildCardCandidateUrls(ctx.endpointUrl)) {
      const res = await fetchFn(candidateUrl, { method: "GET", headers });
      lastStatus = res.status;
      if (res.status === 401 || res.status === 403) {
        const err = new Error(
          `A2A Agent Card authentication failed (${res.status})`,
        );
        (err as Error & { httpStatus?: number }).httpStatus = res.status;
        throw err;
      }
      if (res.ok) {
        const contentType = res.headers.get("content-type") ?? "";
        if (contentType.includes("json") || contentType === "") {
          card = (await res.json()) as A2aAgentCard;
          break;
        }
      }
    }

    if (!card) {
      if (
        ctx.remoteConfig?.a2aVersion === "1.0" ||
        ctx.remoteConfig?.a2aVersion === "0.3"
      ) {
        const fallback: DiscoveredA2aEndpoint & { endpointUrl: string } = {
          dialect: ctx.remoteConfig.a2aVersion,
          rpcUrl: assertSameOriginRpcUrl(ctx.endpointUrl, ctx.endpointUrl),
          card: {},
          endpointUrl: ctx.endpointUrl,
        };
        this.discovered.set(ctx.connectionId, fallback);
        return fallback;
      }
      throw new Error(
        `Failed to discover A2A Agent Card at ${ctx.endpointUrl} (last HTTP ${lastStatus})`,
      );
    }

    const dialect = detectDialectFromCard(card, ctx.remoteConfig?.a2aVersion);
    // Fail-closed same-origin check BEFORE caching or sending credentials to rpcUrl.
    const rpcUrl = resolveRpcUrlFromCard(ctx.endpointUrl, card, dialect);
    const result: DiscoveredA2aEndpoint & { endpointUrl: string } = {
      dialect,
      rpcUrl,
      card,
      endpointUrl: ctx.endpointUrl,
    };
    this.discovered.set(ctx.connectionId, result);
    return result;
  }

  private async rpcCall(
    ctx: DriverConnectionContext,
    endpoint: DiscoveredA2aEndpoint,
    method: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    if (ctx.endpointUrl) {
      assertSameOriginRpcUrl(endpoint.rpcUrl, ctx.endpointUrl);
    }
    const fetchFn = ctx.fetchFn ?? fetch;
    const response = await fetchFn(endpoint.rpcUrl, {
      method: "POST",
      headers: buildA2aHeaders(ctx, endpoint.dialect, {
        Accept: "application/json",
      }),
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: crypto.randomUUID(),
        method,
        params,
      }),
      signal,
    });

    if (!response.ok) {
      const detail = await readHttpErrorBody(response, 200);
      throw new Error(
        `A2A ${method} failed with HTTP ${response.status}${detail ? `: ${detail}` : ""}`,
      );
    }

    const rawBody: unknown = await response.json();
    const body = isRecord(rawBody) ? rawBody : {};
    if (isRecord(body.error)) {
      throw new Error(
        `A2A ${method} RPC error ${String(body.error.code ?? "")}: ${String(body.error.message ?? "unknown")}`,
      );
    }
    return body;
  }

  private async registerPushNotification(
    ctx: DriverConnectionContext,
    endpoint: DiscoveredA2aEndpoint,
    taskId: string,
    pushConfig: Record<string, unknown>,
  ): Promise<void> {
    const method =
      endpoint.dialect === "1.0"
        ? "CreateTaskPushNotificationConfig"
        : "tasks/pushNotificationConfig/set";
    const params =
      endpoint.dialect === "1.0"
        ? {
            parent: `tasks/${taskId}`,
            taskId,
            pushNotificationConfig: pushConfig,
          }
        : {
            id: taskId,
            pushNotificationConfig: pushConfig,
          };

    try {
      await this.rpcCall(ctx, endpoint, method, params);
    } catch {
      // Non-fatal if remote server already accepted inline config or disables push CRUD.
    }
  }

  async probe(ctx: DriverConnectionContext): Promise<DriverProbeResult> {
    this.discovered.delete(ctx.connectionId);
    try {
      const endpoint = await this.discover(ctx);
      return {
        ok: true,
        status: "online",
        version: endpoint.card.version ?? endpoint.dialect,
        capabilities: defaultA2aCapabilities(endpoint.card),
      };
    } catch (error) {
      const status = (error as Error & { httpStatus?: number }).httpStatus;
      return {
        ok: false,
        status:
          status === 401 || status === 403
            ? "needs_auth"
            : error instanceof A2aCrossOriginError
              ? "error"
              : "offline",
        capabilities: defaultA2aCapabilities(),
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async startOrResumeRun(
    ctx: DriverConnectionContext,
    input: DriverStartInput,
    onEvent: (e: BgAgentEvent) => void,
  ): Promise<DriverRunHandle> {
    if (input.signal.aborted) {
      throw createAbortError("A2A run aborted before start.");
    }
    const endpoint = await this.discover(ctx);
    if (ctx.endpointUrl) {
      assertSameOriginRpcUrl(endpoint.rpcUrl, ctx.endpointUrl);
    }
    const fetchFn = ctx.fetchFn ?? fetch;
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
    const tracked = this.activeWatches.track(
      ctx.connectionId,
      controller,
      input.runId,
    );
    const cleanupAbort = bindAbortSignal(input.signal, () =>
      controller.abort(),
    );

    const cleanupSignal = () => {
      cleanupAbort();
      tracked.untrack();
    };

    let response: Response;
    try {
      response = await fetchFn(endpoint.rpcUrl, {
        method: "POST",
        headers: buildA2aHeaders(ctx, endpoint.dialect, {
          Accept: streaming
            ? "text/event-stream, application/json"
            : "application/json",
          "Idempotency-Key": input.idempotencyKey,
        }),
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: crypto.randomUUID(),
          method,
          params,
        }),
        signal: controller.signal,
      });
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
        pushPromise = this.registerPushNotification(
          ctx,
          endpoint,
          taskId,
          pushConfig,
        );
      }
    };

    // Non-SSE JSON response (sync task creation or immediate reply).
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

    // Streaming SSE response: read until first frame binds taskId/contextId (or stream ends),
    // then continue pumping the remaining frames asynchronously without blocking handle return.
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
        let parsed: unknown;
        try {
          parsed = JSON.parse(frame.data);
        } catch {
          return;
        }
        if (!isRecord(parsed)) return;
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
            error: error instanceof Error ? error.message : String(error),
            ts: Date.now(),
          });
        }
      })
      .finally(() => {
        resolveFirstFrame();
        cleanupSignal();
      });

    // Wait briefly for initial task binding frame so handle has real taskId/contextId.
    let bindTimer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      firstFrameReady,
      pump,
      new Promise<void>((resolve) => {
        bindTimer = setTimeout(resolve, 1_500);
      }),
    ]);
    if (bindTimer) clearTimeout(bindTimer);

    if (!boundEmitted) {
      emitBoundIfNeeded(resolvedTaskId, resolvedContextId);
    }
    if (pushPromise) {
      await pushPromise;
    }

    return {
      externalSessionId: resolvedContextId,
      externalRunId: resolvedTaskId,
      ...(lastCursor ? { watchCursor: lastCursor } : {}),
      attachRequired: !terminalEmitted,
    };
  }

  async reattachWatch(
    ctx: DriverConnectionContext,
    ref: {
      sessionId: string;
      runId: string;
      externalSessionId: string;
      externalRunId: string;
      cursor?: string;
    },
    onEvent: (e: BgAgentEvent) => void,
    signal: AbortSignal,
  ): Promise<void> {
    // Abort any still-open stream for this externalRunId on this connection so duplicate watches cannot overlap.
    this.activeWatches.abortRun(ctx.connectionId, ref.externalRunId);

    const controller = new AbortController();
    const tracked = this.activeWatches.track(
      ctx.connectionId,
      controller,
      ref.externalRunId,
    );
    const cleanupAbort = bindAbortSignal(signal, () => controller.abort());

    try {
      const endpoint = await this.discover(ctx);
      if (ctx.endpointUrl) {
        assertSameOriginRpcUrl(endpoint.rpcUrl, ctx.endpointUrl);
      }
      const fetchFn = ctx.fetchFn ?? fetch;
      const method =
        endpoint.dialect === "1.0" ? "SubscribeToTask" : "tasks/resubscribe";
      const params =
        endpoint.dialect === "1.0"
          ? { id: ref.externalRunId, name: `tasks/${ref.externalRunId}` }
          : { id: ref.externalRunId };

      const extraHeaders: Record<string, string> = {
        Accept: "text/event-stream, application/json",
      };
      if (ref.cursor) {
        extraHeaders["Last-Event-ID"] = ref.cursor;
      }

      const response = await fetchFn(endpoint.rpcUrl, {
        method: "POST",
        headers: buildA2aHeaders(ctx, endpoint.dialect, extraHeaders),
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: crypto.randomUUID(),
          method,
          params,
        }),
        signal: controller.signal,
      });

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
            try {
              const parsed: unknown = JSON.parse(frame.data);
              const normalized = normalizeA2aPayload(parsed, Date.now());
              for (const ev of normalized.events) {
                onEvent(ev);
              }
            } catch {
              // Skip malformed frames.
            }
          },
          controller.signal,
        );
        return;
      }

      // Fallback to GetTask / tasks/get when resubscribe is not supported.
      const getMethod = endpoint.dialect === "1.0" ? "GetTask" : "tasks/get";
      const body = await this.rpcCall(
        ctx,
        endpoint,
        getMethod,
        params,
        controller.signal,
      );
      const normalized = normalizeA2aPayload(body, Date.now());
      for (const ev of normalized.events) {
        onEvent(ev);
      }
    } finally {
      cleanupAbort();
      tracked.untrack();
    }
  }

  async steerRun(
    ctx: DriverConnectionContext,
    ref: { externalSessionId: string; externalRunId: string },
    instruction: string,
  ): Promise<void> {
    const endpoint = await this.discover(ctx);
    const method = endpoint.dialect === "1.0" ? "SendMessage" : "message/send";
    const params = buildA2aMessageParams(endpoint.dialect, instruction, {
      contextId: ref.externalSessionId,
      taskId: ref.externalRunId,
    });
    await this.rpcCall(ctx, endpoint, method, params);
  }

  async respondInput(
    ctx: DriverConnectionContext,
    ref: { externalSessionId: string; externalRunId: string },
    _requestId: string,
    answer: string,
  ): Promise<void> {
    await this.steerRun(ctx, ref, answer);
  }

  async resolvePermission(
    ctx: DriverConnectionContext,
    ref: { externalSessionId: string; externalRunId: string },
    _requestId: string,
    reply: PermissionReply,
  ): Promise<void> {
    const decisionText =
      reply.decision === "deny" || reply.decision === "cancel"
        ? `Denied${reply.note ? `: ${reply.note}` : ""}`
        : `Approved (${reply.decision})${reply.note ? `: ${reply.note}` : ""}`;
    await this.steerRun(ctx, ref, decisionText);
  }

  async cancelRun(
    ctx: DriverConnectionContext,
    ref: { externalSessionId: string; externalRunId: string },
  ): Promise<void> {
    this.activeWatches.abortRun(ctx.connectionId, ref.externalRunId);
    const endpoint = await this.discover(ctx);
    const method = endpoint.dialect === "1.0" ? "CancelTask" : "tasks/cancel";
    const params =
      endpoint.dialect === "1.0"
        ? { id: ref.externalRunId, name: `tasks/${ref.externalRunId}` }
        : { id: ref.externalRunId };
    await this.rpcCall(ctx, endpoint, method, params);
  }

  async ingestWebhook(
    rawBody: string,
    _headers: Record<string, string>,
  ): Promise<BgAgentEvent[]> {
    if (!rawBody.trim()) return [];
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      throw new Error("Invalid JSON in A2A webhook payload.");
    }
    const normalized = normalizeA2aPayload(parsed, Date.now());
    return normalized.events;
  }

  async disposeConnection(connectionId: string): Promise<void> {
    this.discovered.delete(connectionId);
    this.activeWatches.disposeConnection(connectionId);
  }
}

export function createA2aDriver(): A2aDriver {
  return new A2aDriver();
}
