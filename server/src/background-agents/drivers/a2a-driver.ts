import { readSseStream } from "./acp-transports";
import type {
  BackgroundAgentDriver,
  BgAgentEvent,
  DriverCapabilities,
  DriverConnectionContext,
  DriverProbeResult,
  DriverRunHandle,
  DriverStartInput,
  PermissionReply,
} from "./types";

export type A2aDialect = "1.0" | "0.3";

interface A2aSupportedInterface {
  url: string;
  protocolBinding?: string;
  protocolVersion?: string;
}

interface A2aAgentCard {
  name?: string;
  description?: string;
  version?: string;
  url?: string;
  protocolVersion?: string;
  supportedInterfaces?: A2aSupportedInterface[];
  capabilities?: {
    streaming?: boolean;
    pushNotifications?: boolean;
    stateTransitionHistory?: boolean;
  };
}

interface DiscoveredA2aEndpoint {
  dialect: A2aDialect;
  rpcUrl: string;
  card: A2aAgentCard;
}

function defaultA2aCapabilities(card?: A2aAgentCard): DriverCapabilities {
  return {
    streaming: card?.capabilities?.streaming ?? true,
    nativeMidTurnSteer: false,
    sessionResume: true,
    sessionFork: false,
    gitWorktree: false,
    interactivePermissions: false,
    structuredDiffs: false,
    mcpInjection: false,
    httpPushHooks: false,
    pushWebhooks: Boolean(card?.capabilities?.pushNotifications ?? false),
    costTelemetry: "none",
    resumableWatchCursor: true,
  };
}

function buildHeaders(
  ctx: DriverConnectionContext,
  dialect: A2aDialect,
  extra: Record<string, string> = {},
): Record<string, string> {
  const headers: Record<string, string> = {
    ...(ctx.remoteConfig?.customHeaders ?? {}),
    "Content-Type": "application/json",
    ...extra,
  };
  if (dialect === "1.0") {
    headers["A2A-Version"] = "1.0";
  }
  if (ctx.secrets?.outboundToken) {
    headers.Authorization = `Bearer ${ctx.secrets.outboundToken}`;
  }
  return headers;
}

function detectDialectFromCard(
  card: A2aAgentCard,
  override?: "1.0" | "0.3" | "auto",
): A2aDialect {
  if (override === "1.0" || override === "0.3") return override;
  if (
    Array.isArray(card.supportedInterfaces) &&
    card.supportedInterfaces.length > 0
  ) {
    const hasV1 = card.supportedInterfaces.some((i) =>
      String(i.protocolVersion ?? "").startsWith("1."),
    );
    return hasV1 || !card.protocolVersion ? "1.0" : "0.3";
  }
  if (
    typeof card.protocolVersion === "string" &&
    card.protocolVersion.startsWith("1.")
  ) {
    return "1.0";
  }
  return "0.3";
}

function resolveRpcUrlFromCard(
  baseEndpoint: string,
  card: A2aAgentCard,
  dialect: A2aDialect,
): string {
  if (dialect === "1.0" && Array.isArray(card.supportedInterfaces)) {
    const jsonRpc = card.supportedInterfaces.find(
      (i) => (i.protocolBinding ?? "").toUpperCase() === "JSONRPC" && i.url,
    );
    if (jsonRpc?.url) return jsonRpc.url;
    const first = card.supportedInterfaces.find((i) => Boolean(i.url));
    if (first?.url) return first.url;
  }
  if (typeof card.url === "string" && card.url.trim()) {
    return card.url.trim();
  }
  return baseEndpoint;
}

function buildCardCandidateUrls(endpointUrl: string): string[] {
  const parsed = new URL(endpointUrl);
  const trimmedPath = parsed.pathname.replace(/\/+$/, "");
  const candidates: string[] = [];

  if (trimmedPath && trimmedPath !== "") {
    candidates.push(
      `${parsed.origin}${trimmedPath}/.well-known/agent-card.json`,
    );
  }
  candidates.push(`${parsed.origin}/.well-known/agent-card.json`);
  candidates.push(`${parsed.origin}/.well-known/agent.json`);

  return Array.from(new Set(candidates));
}

function extractPartsTextAndArtifacts(
  parts: unknown,
  titleFallback: string,
  ts: number,
): { text: string; artifacts: BgAgentEvent[] } {
  if (!Array.isArray(parts)) return { text: "", artifacts: [] };
  const textChunks: string[] = [];
  const artifacts: BgAgentEvent[] = [];

  for (const part of parts) {
    if (!part || typeof part !== "object") continue;
    const rec = part as Record<string, unknown>;
    if (typeof rec.text === "string" && rec.text.length > 0) {
      textChunks.push(rec.text);
      continue;
    }
    const fileObj = (
      rec.file && typeof rec.file === "object" ? rec.file : undefined
    ) as Record<string, unknown> | undefined;
    if (fileObj) {
      const uri =
        typeof fileObj.uri === "string"
          ? fileObj.uri
          : typeof fileObj.url === "string"
            ? fileObj.url
            : undefined;
      artifacts.push({
        type: "artifact",
        kind: uri?.startsWith("http") ? "url" : "file",
        title: String(fileObj.name ?? titleFallback),
        ...(uri ? { uri } : {}),
        meta: {
          ...(typeof fileObj.mimeType === "string"
            ? { mimeType: fileObj.mimeType }
            : {}),
        },
        ts,
      });
    } else if (typeof rec.url === "string") {
      artifacts.push({
        type: "artifact",
        kind: "url",
        title: String(rec.name ?? titleFallback),
        uri: rec.url,
        ts,
      });
    }
  }

  return { text: textChunks.join(""), artifacts };
}

function mapA2aState(
  rawState: unknown,
):
  | "running"
  | "input_required"
  | "auth_required"
  | "completed"
  | "failed"
  | "cancelled"
  | undefined {
  if (typeof rawState !== "string") return undefined;
  const normalized = rawState.trim().toUpperCase().replace(/-/g, "_");
  switch (normalized) {
    case "TASK_STATE_SUBMITTED":
    case "SUBMITTED":
    case "TASK_STATE_WORKING":
    case "WORKING":
      return "running";
    case "TASK_STATE_INPUT_REQUIRED":
    case "INPUT_REQUIRED":
      return "input_required";
    case "TASK_STATE_AUTH_REQUIRED":
    case "AUTH_REQUIRED":
      return "auth_required";
    case "TASK_STATE_COMPLETED":
    case "COMPLETED":
      return "completed";
    case "TASK_STATE_FAILED":
    case "FAILED":
    case "TASK_STATE_REJECTED":
    case "REJECTED":
      return "failed";
    case "TASK_STATE_CANCELED":
    case "TASK_STATE_CANCELLED":
    case "CANCELED":
    case "CANCELLED":
      return "cancelled";
    default:
      return undefined;
  }
}

export interface NormalizedA2aFrame {
  taskId?: string;
  contextId?: string;
  events: BgAgentEvent[];
  terminal: boolean;
}

/**
 * Normalizes any A2A v1.0 or v0.3 Task, StatusUpdate, ArtifactUpdate, or Message payload
 * into canonical `BgAgentEvent[]`. Used by SSE streams, polling, and `ingestWebhook()`.
 */
export function normalizeA2aPayload(
  rawPayload: unknown,
  ts: number = Date.now(),
): NormalizedA2aFrame {
  if (!rawPayload || typeof rawPayload !== "object") {
    return { events: [], terminal: false };
  }

  let payload = rawPayload as Record<string, unknown>;
  // Unwrap JSON-RPC 2.0 envelope if present.
  if (payload.result && typeof payload.result === "object") {
    payload = payload.result as Record<string, unknown>;
  }
  // Unwrap v1.0 SendMessageResponse / StreamResponse oneof wrapper keys.
  const wrapped =
    (payload.statusUpdate as Record<string, unknown> | undefined) ??
    (payload.artifactUpdate as Record<string, unknown> | undefined) ??
    (payload.task as Record<string, unknown> | undefined) ??
    (payload.message as Record<string, unknown> | undefined);

  const isStatusUpdate = Boolean(
    payload.statusUpdate ||
      payload.kind === "status-update" ||
      payload.type === "status-update",
  );
  const isArtifactUpdate = Boolean(
    payload.artifactUpdate ||
      payload.kind === "artifact-update" ||
      payload.type === "artifact-update",
  );

  const target = wrapped ?? payload;
  const taskId =
    typeof target.taskId === "string"
      ? target.taskId
      : typeof target.id === "string" && !payload.message
        ? target.id
        : typeof payload.taskId === "string"
          ? payload.taskId
          : undefined;
  const contextId =
    typeof target.contextId === "string"
      ? target.contextId
      : typeof payload.contextId === "string"
        ? payload.contextId
        : undefined;

  const events: BgAgentEvent[] = [];
  let terminal = false;

  // 1. Artifact update or Task artifacts list.
  const artifactCandidate =
    target.artifact ?? (isArtifactUpdate ? target : undefined);
  if (artifactCandidate && typeof artifactCandidate === "object") {
    const art = artifactCandidate as Record<string, unknown>;
    const title = String(art.name ?? art.artifactId ?? "artifact");
    const { text, artifacts } = extractPartsTextAndArtifacts(
      art.parts,
      title,
      ts,
    );
    if (text) {
      events.push({ type: "text.delta", channel: "output", delta: text, ts });
    }
    events.push(...artifacts);
  }
  if (Array.isArray(target.artifacts)) {
    for (const item of target.artifacts) {
      if (!item || typeof item !== "object") continue;
      const art = item as Record<string, unknown>;
      const title = String(art.name ?? art.artifactId ?? "artifact");
      const { text, artifacts } = extractPartsTextAndArtifacts(
        art.parts,
        title,
        ts,
      );
      if (text) {
        events.push({ type: "text.delta", channel: "output", delta: text, ts });
      }
      events.push(...artifacts);
    }
  }

  // 2. Direct Message payload (non-task synchronous reply).
  if (payload.message || target.kind === "message") {
    const { text, artifacts } = extractPartsTextAndArtifacts(
      target.parts,
      "message",
      ts,
    );
    if (text) {
      events.push({ type: "text.delta", channel: "output", delta: text, ts });
    }
    events.push(...artifacts);
    if (payload.message && !target.status) {
      events.push({
        type: "run.terminal",
        outcome: "completed",
        ...(text ? { summary: text } : {}),
        ts,
      });
      terminal = true;
    }
  }

  // 3. Task status or StatusUpdate status.
  const statusObj =
    target.status && typeof target.status === "object"
      ? (target.status as Record<string, unknown>)
      : undefined;
  if (statusObj || isStatusUpdate) {
    const mapped = mapA2aState(statusObj?.state ?? target.state);
    const statusMsg = statusObj?.message as Record<string, unknown> | undefined;
    const { text: statusText } = extractPartsTextAndArtifacts(
      statusMsg?.parts,
      "status",
      ts,
    );

    if (mapped === "running") {
      if (statusText) {
        events.push({
          type: "text.delta",
          channel: "output",
          delta: statusText,
          ts,
        });
      }
      events.push({
        type: "status",
        status: "running",
        ...(statusText ? { label: statusText.slice(0, 120) } : {}),
        ts,
      });
    } else if (mapped === "input_required" || mapped === "auth_required") {
      events.push({
        type: "status",
        status: "waiting_input",
        ...(statusText ? { label: statusText.slice(0, 120) } : {}),
        ts,
      });
      events.push({
        type: "input.requested",
        requestId: `${taskId ?? "a2a"}_input_${ts}`,
        prompt: statusText || "Remote A2A agent requires input to continue.",
        inputKind: mapped === "auth_required" ? "auth" : "question",
        ts,
      });
    } else if (mapped === "completed") {
      if (statusText) {
        events.push({
          type: "text.delta",
          channel: "output",
          delta: statusText,
          ts,
        });
      }
      events.push({
        type: "run.terminal",
        outcome: "completed",
        ...(statusText ? { summary: statusText } : {}),
        ts,
      });
      terminal = true;
    } else if (mapped === "failed") {
      events.push({
        type: "run.terminal",
        outcome: "failed",
        error: statusText || "A2A task failed",
        ts,
      });
      terminal = true;
    } else if (mapped === "cancelled") {
      events.push({
        type: "run.terminal",
        outcome: "cancelled",
        ...(statusText ? { summary: statusText } : {}),
        ts,
      });
      terminal = true;
    }
  }

  return { taskId, contextId, events, terminal };
}

export class A2aDriver implements BackgroundAgentDriver {
  readonly id = "a2a_http" as const;
  private readonly discovered = new Map<string, DiscoveredA2aEndpoint>();
  private readonly activeWatches = new Map<
    string,
    Set<{ runId?: string; controller: AbortController }>
  >();

  private trackController(
    connectionId: string,
    controller: AbortController,
    getRunId?: () => string | undefined,
  ): { updateRunId: (id: string) => void; untrack: () => void } {
    let set = this.activeWatches.get(connectionId);
    if (!set) {
      set = new Set();
      this.activeWatches.set(connectionId, set);
    }
    const entry = { runId: getRunId?.(), controller };
    set.add(entry);
    return {
      updateRunId: (id: string) => {
        entry.runId = id;
      },
      untrack: () => {
        set?.delete(entry);
        if (set && set.size === 0) {
          this.activeWatches.delete(connectionId);
        }
      },
    };
  }

  private async discover(
    ctx: DriverConnectionContext,
  ): Promise<DiscoveredA2aEndpoint> {
    const cached = this.discovered.get(ctx.connectionId);
    if (cached) return cached;

    if (!ctx.endpointUrl) {
      throw new Error(
        `A2A driver requires ctx.endpointUrl for "${ctx.connectionId}".`,
      );
    }

    const fetchFn = ctx.fetchFn ?? fetch;
    const headers: Record<string, string> = {
      ...(ctx.remoteConfig?.customHeaders ?? {}),
      Accept: "application/json",
    };
    if (ctx.secrets?.outboundToken) {
      headers.Authorization = `Bearer ${ctx.secrets.outboundToken}`;
    }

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
        const fallback: DiscoveredA2aEndpoint = {
          dialect: ctx.remoteConfig.a2aVersion,
          rpcUrl: ctx.endpointUrl,
          card: {},
        };
        this.discovered.set(ctx.connectionId, fallback);
        return fallback;
      }
      throw new Error(
        `Failed to discover A2A Agent Card at ${ctx.endpointUrl} (last HTTP ${lastStatus})`,
      );
    }

    const dialect = detectDialectFromCard(card, ctx.remoteConfig?.a2aVersion);
    const rpcUrl = resolveRpcUrlFromCard(ctx.endpointUrl, card, dialect);
    const result: DiscoveredA2aEndpoint = { dialect, rpcUrl, card };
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
    const fetchFn = ctx.fetchFn ?? fetch;
    const response = await fetchFn(endpoint.rpcUrl, {
      method: "POST",
      headers: buildHeaders(ctx, endpoint.dialect, {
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
      const text = await response.text().catch(() => "");
      throw new Error(
        `A2A ${method} failed with HTTP ${response.status}${text ? `: ${text.slice(0, 200)}` : ""}`,
      );
    }

    const body = (await response.json()) as Record<string, unknown>;
    if (body.error && typeof body.error === "object") {
      const errObj = body.error as Record<string, unknown>;
      throw new Error(
        `A2A ${method} RPC error ${String(errObj.code ?? "")}: ${String(errObj.message ?? "unknown")}`,
      );
    }
    return body;
  }

  private buildPushConfig(
    input: DriverStartInput,
  ): Record<string, unknown> | undefined {
    const url = input.callbacks.webhookUrl?.trim();
    if (!url) return undefined;
    return {
      url,
      token: input.callbacks.runAssertion,
      authentication: {
        schemes: ["Bearer"],
        credentials: input.callbacks.ephemeralToken,
      },
    };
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

  private buildMessageParams(
    dialect: A2aDialect,
    text: string,
    opts: {
      contextId?: string;
      taskId?: string;
      pushConfig?: Record<string, unknown>;
    },
  ): Record<string, unknown> {
    const message: Record<string, unknown> =
      dialect === "1.0"
        ? {
            messageId: crypto.randomUUID(),
            role: "ROLE_USER",
            parts: [{ text }],
            ...(opts.contextId ? { contextId: opts.contextId } : {}),
            ...(opts.taskId ? { taskId: opts.taskId } : {}),
          }
        : {
            messageId: crypto.randomUUID(),
            role: "user",
            parts: [{ kind: "text", text }],
            ...(opts.contextId ? { contextId: opts.contextId } : {}),
            ...(opts.taskId ? { taskId: opts.taskId } : {}),
          };

    return {
      message,
      ...(opts.pushConfig
        ? { configuration: { pushNotificationConfig: opts.pushConfig } }
        : {}),
    };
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
        status: status === 401 || status === 403 ? "needs_auth" : "offline",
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
      const err = new Error("A2A run aborted before start.");
      err.name = "AbortError";
      throw err;
    }
    const endpoint = await this.discover(ctx);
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
    const pushConfig = this.buildPushConfig(input);
    const params = this.buildMessageParams(endpoint.dialect, fullText, {
      contextId: input.externalSessionId,
      pushConfig,
    });

    const controller = new AbortController();
    const tracked = this.trackController(
      ctx.connectionId,
      controller,
      () => input.runId,
    );
    const onExternalAbort = () => controller.abort();
    if (input.signal.aborted) {
      controller.abort();
    } else {
      input.signal.addEventListener("abort", onExternalAbort, { once: true });
    }

    const cleanupSignal = () => {
      input.signal.removeEventListener("abort", onExternalAbort);
      tracked.untrack();
    };

    let response: Response;
    try {
      response = await fetchFn(endpoint.rpcUrl, {
        method: "POST",
        headers: buildHeaders(ctx, endpoint.dialect, {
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
      const bodyText = await response.text().catch(() => "");
      throw new Error(
        `A2A ${method} HTTP ${response.status}${bodyText ? `: ${bodyText.slice(0, 200)}` : ""}`,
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
        const body = (await response.json()) as Record<string, unknown>;
        if (body.error && typeof body.error === "object") {
          const errObj = body.error as Record<string, unknown>;
          throw new Error(
            `A2A ${method} error: ${String(errObj.message ?? "unknown")}`,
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
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(frame.data) as Record<string, unknown>;
        } catch {
          return;
        }
        if (parsed.error && typeof parsed.error === "object") {
          const errObj = parsed.error as Record<string, unknown>;
          if (!terminalEmitted) {
            terminalEmitted = true;
            onEvent({
              type: "run.terminal",
              outcome: "failed",
              error: String(errObj.message ?? "A2A SSE error"),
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
    const existingWatches = this.activeWatches.get(ctx.connectionId);
    if (existingWatches) {
      for (const entry of existingWatches) {
        if (entry.runId === ref.externalRunId) {
          entry.controller.abort();
        }
      }
    }

    const controller = new AbortController();
    const tracked = this.trackController(
      ctx.connectionId,
      controller,
      () => ref.externalRunId,
    );
    const onExternalAbort = () => controller.abort();
    if (signal.aborted) {
      controller.abort();
    } else {
      signal.addEventListener("abort", onExternalAbort, { once: true });
    }

    try {
      const endpoint = await this.discover(ctx);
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
        headers: buildHeaders(ctx, endpoint.dialect, extraHeaders),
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
              const parsed = JSON.parse(frame.data) as Record<string, unknown>;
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
      signal.removeEventListener("abort", onExternalAbort);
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
    const params = this.buildMessageParams(endpoint.dialect, instruction, {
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
    const watches = this.activeWatches.get(ctx.connectionId);
    if (watches) {
      for (const entry of watches) {
        if (entry.runId === ref.externalRunId) {
          entry.controller.abort();
        }
      }
    }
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
    const watches = this.activeWatches.get(connectionId);
    if (watches) {
      for (const entry of watches) {
        entry.controller.abort();
      }
      watches.clear();
      this.activeWatches.delete(connectionId);
    }
  }
}

export function createA2aDriver(): A2aDriver {
  return new A2aDriver();
}
