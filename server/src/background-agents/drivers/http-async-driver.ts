import {
  joinHttpAsyncEndpointUrl,
  mapHttpAsyncStatus,
  normalizeHttpAsyncWebhook,
  renderTemplateValue,
} from "./http-async-normalizer";
import {
  AbortControllerRegistry,
  buildRemoteHeaders,
  readHttpErrorBody,
  sleepWithAbort,
} from "./shared/http-utils";
import { getByPath, isRecord } from "./shared/json-utils";
import { bindAbortSignal } from "./shared/process-utils";
import { readSseStream, readStrictLfLines } from "./shared/stream-utils";
import type {
  BackgroundAgentDriver,
  BgAgentEvent,
  DriverCapabilities,
  DriverConnectionContext,
  DriverProbeResult,
  DriverRemoteConfig,
  DriverRunHandle,
  DriverStartInput,
  PermissionReply,
} from "./types";

export { getByPath, normalizeHttpAsyncWebhook };

export interface HttpAsyncEndpointsConfig {
  health?: { method: "GET" | "POST"; path: string };
  createRun?: {
    method: "POST" | "PUT" | "PATCH";
    path: string;
    bodyTemplate?: Record<string, unknown>;
    runIdPath?: string;
    sessionIdPath?: string;
  };
  getRun?: {
    method: "GET" | "POST";
    path: string;
    statusPath?: string;
    statusMap?: Record<string, string>;
    summaryPath?: string;
    outputPath?: string;
    prUrlPath?: string;
    errorPath?: string;
  };
  streamEvents?: {
    path: string;
    format?: "sse" | "ndjson";
  };
  steerRun?: {
    method: "POST" | "PUT" | "PATCH";
    path: string;
    bodyTemplate?: Record<string, unknown>;
  };
  respondInput?: {
    method: "POST" | "PUT" | "PATCH";
    path: string;
    bodyTemplate?: Record<string, unknown>;
  };
  resolvePermission?: {
    method: "POST" | "PUT" | "PATCH";
    path: string;
    bodyTemplate?: Record<string, unknown>;
  };
  cancelRun?: {
    method: "POST" | "PUT" | "PATCH" | "DELETE";
    path: string;
  };
}

export interface HttpAsyncRemoteConfig extends DriverRemoteConfig {
  endpoints?: HttpAsyncEndpointsConfig;
  pollIntervalMs?: number;
  authHeaderName?: string;
  authPrefix?: string;
  config?: Record<string, unknown>;
}

function buildAuthHeaders(
  ctx: DriverConnectionContext,
  remoteCfg: HttpAsyncRemoteConfig,
  extra: Record<string, string> = {},
): Record<string, string> {
  return buildRemoteHeaders({
    customHeaders: ctx.remoteConfig?.customHeaders,
    bearerToken: ctx.secrets?.outboundToken,
    authHeaderName: remoteCfg.authHeaderName ?? "Authorization",
    authPrefix: remoteCfg.authPrefix ?? "Bearer ",
    extra,
  });
}

function capabilitiesFor(remoteCfg: HttpAsyncRemoteConfig): DriverCapabilities {
  return {
    streaming: Boolean(remoteCfg.endpoints?.streamEvents),
    nativeMidTurnSteer: Boolean(remoteCfg.endpoints?.steerRun ?? true),
    sessionResume: true,
    sessionFork: false,
    gitWorktree: false,
    interactivePermissions: Boolean(remoteCfg.endpoints?.resolvePermission),
    structuredDiffs: false,
    mcpInjection: false,
    httpPushHooks: false,
    pushWebhooks: true,
    costTelemetry: "none",
    resumableWatchCursor: Boolean(remoteCfg.endpoints?.streamEvents),
  };
}

export class HttpAsyncDriver implements BackgroundAgentDriver {
  readonly id = "http_async" as const;
  private readonly activeControllers = new AbortControllerRegistry();

  private getBaseUrl(ctx: DriverConnectionContext): string {
    if (!ctx.endpointUrl) {
      throw new Error(
        `http_async driver requires ctx.endpointUrl for "${ctx.connectionId}".`,
      );
    }
    return ctx.endpointUrl;
  }

  private getRemoteCfg(ctx: DriverConnectionContext): HttpAsyncRemoteConfig {
    return (ctx.remoteConfig ?? {}) as HttpAsyncRemoteConfig;
  }

  async probe(ctx: DriverConnectionContext): Promise<DriverProbeResult> {
    const remoteCfg = this.getRemoteCfg(ctx);
    const capabilities = capabilitiesFor(remoteCfg);
    try {
      const baseUrl = this.getBaseUrl(ctx);
      const fetchFn = ctx.fetchFn ?? fetch;
      const health = remoteCfg.endpoints?.health ?? {
        method: "GET" as const,
        path: "/health",
      };
      const url = joinHttpAsyncEndpointUrl(baseUrl, health.path, {
        config: remoteCfg.config ?? {},
      });
      const res = await fetchFn(url, {
        method: health.method,
        headers: buildAuthHeaders(ctx, remoteCfg, {
          Accept: "application/json",
        }),
      });
      if (res.status === 401 || res.status === 403) {
        return {
          ok: false,
          status: "needs_auth",
          capabilities,
          error: `Health probe rejected (${res.status})`,
        };
      }
      if (!res.ok) {
        return {
          ok: false,
          status: "offline",
          capabilities,
          error: `Health probe HTTP ${res.status}`,
        };
      }
      let version: string | undefined;
      if ((res.headers.get("content-type") ?? "").includes("json")) {
        const raw: unknown = await res.json().catch(() => ({}));
        if (isRecord(raw) && typeof raw.version === "string") {
          version = raw.version;
        }
      }
      return {
        ok: true,
        status: "online",
        ...(version ? { version } : {}),
        capabilities,
      };
    } catch (error) {
      return {
        ok: false,
        status: "offline",
        capabilities,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async startOrResumeRun(
    ctx: DriverConnectionContext,
    input: DriverStartInput,
    onEvent: (e: BgAgentEvent) => void,
  ): Promise<DriverRunHandle> {
    const baseUrl = this.getBaseUrl(ctx);
    const remoteCfg = this.getRemoteCfg(ctx);
    const fetchFn = ctx.fetchFn ?? fetch;

    const createSpec = remoteCfg.endpoints?.createRun ?? {
      method: "POST" as const,
      path: "/runs",
      runIdPath: "id",
    };

    const vars: Record<string, unknown> = {
      prompt: input.prompt,
      instructions: input.instructions ?? "",
      sessionId: input.sessionId,
      runId: input.runId,
      externalSessionId: input.externalSessionId ?? "",
      model: input.model ?? "",
      effort: input.effort ?? "",
      permissionMode: input.permissionMode,
      webhookUrl: input.callbacks.webhookUrl,
      ephemeralToken: input.callbacks.ephemeralToken,
      runAssertion: input.callbacks.runAssertion,
      bot: input.bot ?? {},
      config: remoteCfg.config ?? {},
    };

    const bodyObj = createSpec.bodyTemplate
      ? renderTemplateValue(createSpec.bodyTemplate, vars)
      : {
          prompt: input.prompt,
          ...(input.instructions ? { instructions: input.instructions } : {}),
          sessionId: input.sessionId,
          runId: input.runId,
          ...(input.externalSessionId
            ? { externalSessionId: input.externalSessionId }
            : {}),
          ...(input.model ? { model: input.model } : {}),
          permissionMode: input.permissionMode,
          ...(input.bot ? { bot: input.bot } : {}),
          callback: {
            url: input.callbacks.webhookUrl,
            token: input.callbacks.ephemeralToken,
            runAssertion: input.callbacks.runAssertion,
          },
        };

    const url = joinHttpAsyncEndpointUrl(baseUrl, createSpec.path, vars);
    const res = await fetchFn(url, {
      method: createSpec.method,
      headers: buildAuthHeaders(ctx, remoteCfg, {
        "Content-Type": "application/json",
        Accept: "application/json",
        "Idempotency-Key": input.idempotencyKey,
      }),
      body: JSON.stringify(bodyObj),
      signal: input.signal,
    });

    if (!res.ok) {
      const detail = await readHttpErrorBody(res, 200);
      throw new Error(
        `http_async createRun HTTP ${res.status}${detail ? `: ${detail}` : ""}`,
      );
    }

    const rawData: unknown = await res.json().catch(() => ({}));
    const data = isRecord(rawData) ? rawData : {};
    const extractedRunId =
      (createSpec.runIdPath
        ? getByPath(data, createSpec.runIdPath)
        : undefined) ??
      data.id ??
      data.runId ??
      data.run_id ??
      input.runId;
    const externalRunId = String(extractedRunId);

    const extractedSessionId =
      (createSpec.sessionIdPath
        ? getByPath(data, createSpec.sessionIdPath)
        : undefined) ??
      data.sessionId ??
      data.session_id ??
      input.externalSessionId ??
      input.sessionId;
    const externalSessionId = String(extractedSessionId);

    const ts = Date.now();
    onEvent({
      type: "session.bound",
      externalSessionId,
      externalRunId,
      ...(input.model ? { model: input.model } : {}),
      ts,
    });
    onEvent({
      type: "status",
      status: "running",
      ts,
    });

    const hasStream = Boolean(remoteCfg.endpoints?.streamEvents);
    const hasWebhook = Boolean(input.callbacks.webhookUrl?.trim());
    const watchCursor =
      typeof data.cursor === "string" ? data.cursor : undefined;

    return {
      externalSessionId,
      externalRunId,
      ...(watchCursor ? { watchCursor } : {}),
      attachRequired: hasStream || !hasWebhook,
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
    const baseUrl = this.getBaseUrl(ctx);
    const remoteCfg = this.getRemoteCfg(ctx);
    const fetchFn = ctx.fetchFn ?? fetch;

    const controller = new AbortController();
    const tracked = this.activeControllers.track(
      ctx.connectionId,
      controller,
      ref.externalRunId,
    );
    const cleanupAbort = bindAbortSignal(signal, () => controller.abort());

    try {
      const vars = {
        runId: ref.externalRunId,
        externalRunId: ref.externalRunId,
        sessionId: ref.externalSessionId,
        externalSessionId: ref.externalSessionId,
        config: remoteCfg.config ?? {},
      };

      const streamSpec = remoteCfg.endpoints?.streamEvents;
      if (streamSpec) {
        const url = joinHttpAsyncEndpointUrl(baseUrl, streamSpec.path, vars);
        const headers = buildAuthHeaders(ctx, remoteCfg, {
          Accept:
            streamSpec.format === "ndjson"
              ? "application/x-ndjson, application/json"
              : "text/event-stream",
          ...(ref.cursor ? { "Last-Event-ID": ref.cursor } : {}),
        });
        const res = await fetchFn(url, {
          method: "GET",
          headers,
          signal: controller.signal,
        });
        if (!res.ok || !res.body) {
          throw new Error(`http_async streamEvents HTTP ${res.status}`);
        }
        if (streamSpec.format === "ndjson") {
          await readStrictLfLines(
            res.body,
            (line) => {
              const trimmed = line.trim();
              if (!trimmed) return;
              try {
                const parsed: unknown = JSON.parse(trimmed);
                for (const ev of normalizeHttpAsyncWebhook(
                  parsed,
                  remoteCfg.endpoints?.getRun?.statusMap,
                )) {
                  onEvent(ev);
                }
              } catch {
                // Ignore malformed stream line
              }
            },
            { signal: controller.signal },
          );
          return;
        }

        await readSseStream(
          res.body,
          (frame) => {
            if (frame.id) {
              onEvent({ type: "cursor", cursor: frame.id, ts: Date.now() });
            }
            if (!frame.data.trim()) return;
            try {
              const parsed: unknown = JSON.parse(frame.data);
              for (const ev of normalizeHttpAsyncWebhook(
                parsed,
                remoteCfg.endpoints?.getRun?.statusMap,
              )) {
                onEvent(ev);
              }
            } catch {
              // Ignore non-JSON heartbeat/comment frames
            }
          },
          controller.signal,
        );
        return;
      }

      // Polling fallback via getRun endpoint.
      const getSpec = remoteCfg.endpoints?.getRun ?? {
        method: "GET" as const,
        path: "/runs/{{runId}}",
        statusPath: "status",
        summaryPath: "summary",
        prUrlPath: "prUrl",
        errorPath: "error",
      };
      const pollUrl = joinHttpAsyncEndpointUrl(baseUrl, getSpec.path, vars);
      const pollIntervalMs = remoteCfg.pollIntervalMs ?? 2_000;

      while (!controller.signal.aborted) {
        const res = await fetchFn(pollUrl, {
          method: getSpec.method,
          headers: buildAuthHeaders(ctx, remoteCfg, {
            Accept: "application/json",
          }),
          signal: controller.signal,
        });
        if (!res.ok) {
          throw new Error(`http_async getRun HTTP ${res.status}`);
        }
        const raw: unknown = await res.json();
        const data = isRecord(raw) ? raw : {};
        const rawStatus = getSpec.statusPath
          ? getByPath(data, getSpec.statusPath)
          : data.status;
        const mapped = mapHttpAsyncStatus(rawStatus, getSpec.statusMap);
        const summary = getSpec.summaryPath
          ? getByPath(data, getSpec.summaryPath)
          : getSpec.outputPath
            ? getByPath(data, getSpec.outputPath)
            : (data.summary ?? data.output);
        const prUrl = getSpec.prUrlPath
          ? getByPath(data, getSpec.prUrlPath)
          : data.prUrl;
        const errVal = getSpec.errorPath
          ? getByPath(data, getSpec.errorPath)
          : data.error;

        const ts = Date.now();
        if (typeof prUrl === "string" && prUrl) {
          onEvent({
            type: "artifact",
            kind: "pr",
            title: "Pull Request",
            uri: prUrl,
            ts,
          });
        }
        if (mapped === "completed") {
          onEvent({
            type: "run.terminal",
            outcome: "completed",
            ...(typeof summary === "string" ? { summary } : {}),
            ts,
          });
          return;
        }
        if (mapped === "failed") {
          onEvent({
            type: "run.terminal",
            outcome: "failed",
            error:
              typeof errVal === "string"
                ? errVal
                : "Remote HTTP async run failed",
            ts,
          });
          return;
        }
        if (mapped === "cancelled") {
          onEvent({
            type: "run.terminal",
            outcome: "cancelled",
            ts,
          });
          return;
        }
        if (mapped) {
          onEvent({
            type: "status",
            status: mapped,
            ...(typeof summary === "string" ? { label: summary } : {}),
            ts,
          });
        }

        await sleepWithAbort(pollIntervalMs, controller.signal);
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
    mode: "auto" | "steer" | "follow_up" = "auto",
  ): Promise<void> {
    const baseUrl = this.getBaseUrl(ctx);
    const remoteCfg = this.getRemoteCfg(ctx);
    const fetchFn = ctx.fetchFn ?? fetch;
    const spec = remoteCfg.endpoints?.steerRun ?? {
      method: "POST" as const,
      path: "/runs/{{runId}}/steer",
    };

    const vars = {
      runId: ref.externalRunId,
      externalRunId: ref.externalRunId,
      sessionId: ref.externalSessionId,
      externalSessionId: ref.externalSessionId,
      prompt: instruction,
      instruction,
      mode,
      config: remoteCfg.config ?? {},
    };
    const url = joinHttpAsyncEndpointUrl(baseUrl, spec.path, vars);
    const body = spec.bodyTemplate
      ? renderTemplateValue(spec.bodyTemplate, vars)
      : { instruction, mode };

    const res = await fetchFn(url, {
      method: spec.method,
      headers: buildAuthHeaders(ctx, remoteCfg, {
        "Content-Type": "application/json",
      }),
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      throw new Error(`http_async steerRun HTTP ${res.status}`);
    }
  }

  async respondInput(
    ctx: DriverConnectionContext,
    ref: { externalSessionId: string; externalRunId: string },
    requestId: string,
    answer: string,
  ): Promise<void> {
    const baseUrl = this.getBaseUrl(ctx);
    const remoteCfg = this.getRemoteCfg(ctx);
    const fetchFn = ctx.fetchFn ?? fetch;
    const spec = remoteCfg.endpoints?.respondInput ?? {
      method: "POST" as const,
      path: "/runs/{{runId}}/input",
    };
    const vars = {
      runId: ref.externalRunId,
      sessionId: ref.externalSessionId,
      requestId,
      answer,
      config: remoteCfg.config ?? {},
    };
    const url = joinHttpAsyncEndpointUrl(baseUrl, spec.path, vars);
    const body = spec.bodyTemplate
      ? renderTemplateValue(spec.bodyTemplate, vars)
      : { requestId, answer };
    const res = await fetchFn(url, {
      method: spec.method,
      headers: buildAuthHeaders(ctx, remoteCfg, {
        "Content-Type": "application/json",
      }),
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      throw new Error(`http_async respondInput HTTP ${res.status}`);
    }
  }

  async resolvePermission(
    ctx: DriverConnectionContext,
    ref: { externalSessionId: string; externalRunId: string },
    requestId: string,
    reply: PermissionReply,
  ): Promise<void> {
    const baseUrl = this.getBaseUrl(ctx);
    const remoteCfg = this.getRemoteCfg(ctx);
    const fetchFn = ctx.fetchFn ?? fetch;
    const spec = remoteCfg.endpoints?.resolvePermission ?? {
      method: "POST" as const,
      path: "/runs/{{runId}}/permission",
    };
    const vars = {
      runId: ref.externalRunId,
      sessionId: ref.externalSessionId,
      requestId,
      decision: reply.decision,
      note: reply.note ?? "",
      config: remoteCfg.config ?? {},
    };
    const url = joinHttpAsyncEndpointUrl(baseUrl, spec.path, vars);
    const body = spec.bodyTemplate
      ? renderTemplateValue(spec.bodyTemplate, vars)
      : {
          requestId,
          decision: reply.decision,
          ...(reply.optionId ? { optionId: reply.optionId } : {}),
          ...(reply.note ? { note: reply.note } : {}),
        };
    const res = await fetchFn(url, {
      method: spec.method,
      headers: buildAuthHeaders(ctx, remoteCfg, {
        "Content-Type": "application/json",
      }),
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      throw new Error(`http_async resolvePermission HTTP ${res.status}`);
    }
  }

  async cancelRun(
    ctx: DriverConnectionContext,
    ref: { externalSessionId: string; externalRunId: string },
  ): Promise<void> {
    const baseUrl = this.getBaseUrl(ctx);
    const remoteCfg = this.getRemoteCfg(ctx);
    const fetchFn = ctx.fetchFn ?? fetch;
    const spec = remoteCfg.endpoints?.cancelRun ?? {
      method: "POST" as const,
      path: "/runs/{{runId}}/cancel",
    };
    const url = joinHttpAsyncEndpointUrl(baseUrl, spec.path, {
      runId: ref.externalRunId,
      externalRunId: ref.externalRunId,
      sessionId: ref.externalSessionId,
      config: remoteCfg.config ?? {},
    });
    const res = await fetchFn(url, {
      method: spec.method,
      headers: buildAuthHeaders(ctx, remoteCfg),
    });
    if (!res.ok && res.status !== 404) {
      throw new Error(`http_async cancelRun HTTP ${res.status}`);
    }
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
      throw new Error("Invalid JSON in http_async webhook payload.");
    }
    return normalizeHttpAsyncWebhook(parsed);
  }

  async disposeConnection(connectionId: string): Promise<void> {
    this.activeControllers.disposeConnection(connectionId);
  }
}

export function createHttpAsyncDriver(): HttpAsyncDriver {
  return new HttpAsyncDriver();
}
