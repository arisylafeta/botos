import {
  joinHttpAsyncEndpointUrl,
  mapHttpAsyncStatus,
  normalizeHttpAsyncWebhook,
  renderTemplateValue,
} from "../http-async-normalizer";
import {
  type AbortControllerRegistry,
  buildRemoteHeaders,
  sleepWithAbort,
} from "../shared/http-utils";
import { getByPath, isRecord, parseJsonObject } from "../shared/json-utils";
import { bindAbortSignal } from "../shared/process-utils";
import { readSseStream, readStrictLfLines } from "../shared/stream-utils";
import type {
  BgAgentEvent,
  DriverCapabilities,
  DriverConnectionContext,
  DriverRemoteConfig,
} from "../types";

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
  streamEvents?: { path: string; format?: "sse" | "ndjson" };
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
  cancelRun?: { method: "POST" | "PUT" | "PATCH" | "DELETE"; path: string };
}

export interface HttpAsyncRemoteConfig extends DriverRemoteConfig {
  endpoints?: HttpAsyncEndpointsConfig;
  pollIntervalMs?: number;
  authHeaderName?: string;
  authPrefix?: string;
  config?: Record<string, unknown>;
}

export function getHttpAsyncBaseUrl(ctx: DriverConnectionContext): string {
  if (!ctx.endpointUrl) {
    throw new Error(
      `http_async driver requires ctx.endpointUrl for "${ctx.connectionId}".`,
    );
  }
  return ctx.endpointUrl;
}

export function getHttpAsyncRemoteCfg(
  ctx: DriverConnectionContext,
): HttpAsyncRemoteConfig {
  return (ctx.remoteConfig ?? {}) as HttpAsyncRemoteConfig;
}

export function buildHttpAsyncAuthHeaders(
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

export function httpAsyncCapabilitiesFor(
  remoteCfg: HttpAsyncRemoteConfig,
): DriverCapabilities {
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

export async function sendHttpAsyncAction(
  ctx: DriverConnectionContext,
  opts: {
    opName: string;
    spec: {
      method: "POST" | "PUT" | "PATCH" | "DELETE";
      path: string;
      bodyTemplate?: Record<string, unknown>;
    };
    vars: Record<string, unknown>;
    defaultBody?: Record<string, unknown>;
    allowNotFound?: boolean;
  },
): Promise<void> {
  const baseUrl = getHttpAsyncBaseUrl(ctx);
  const remoteCfg = getHttpAsyncRemoteCfg(ctx);
  const fetchFn = ctx.fetchFn ?? fetch;
  const vars = { ...opts.vars, config: remoteCfg.config ?? {} };
  const url = joinHttpAsyncEndpointUrl(baseUrl, opts.spec.path, vars);
  const hasBody =
    opts.spec.bodyTemplate !== undefined || opts.defaultBody !== undefined;
  const body = opts.spec.bodyTemplate
    ? renderTemplateValue(opts.spec.bodyTemplate, vars)
    : opts.defaultBody;

  const res = await fetchFn(url, {
    method: opts.spec.method,
    headers: buildHttpAsyncAuthHeaders(
      ctx,
      remoteCfg,
      hasBody ? { "Content-Type": "application/json" } : {},
    ),
    ...(hasBody ? { body: JSON.stringify(body) } : {}),
  });
  if (!res.ok && !(opts.allowNotFound && res.status === 404)) {
    throw new Error(`http_async ${opts.opName} HTTP ${res.status}`);
  }
}

export async function watchHttpAsyncRun(
  ctx: DriverConnectionContext,
  ref: {
    externalSessionId: string;
    externalRunId: string;
    cursor?: string;
  },
  onEvent: (e: BgAgentEvent) => void,
  signal: AbortSignal,
  activeControllers: AbortControllerRegistry,
): Promise<void> {
  const baseUrl = getHttpAsyncBaseUrl(ctx);
  const remoteCfg = getHttpAsyncRemoteCfg(ctx);
  const fetchFn = ctx.fetchFn ?? fetch;

  const controller = new AbortController();
  const tracked = activeControllers.track(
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
      const res = await fetchFn(url, {
        method: "GET",
        headers: buildHttpAsyncAuthHeaders(ctx, remoteCfg, {
          Accept:
            streamSpec.format === "ndjson"
              ? "application/x-ndjson, application/json"
              : "text/event-stream",
          ...(ref.cursor ? { "Last-Event-ID": ref.cursor } : {}),
        }),
        signal: controller.signal,
      });
      if (!res.ok || !res.body) {
        throw new Error(`http_async streamEvents HTTP ${res.status}`);
      }

      const statusMap = remoteCfg.endpoints?.getRun?.statusMap;
      const emitWebhookPayload = (raw: string) => {
        const trimmed = raw.trim();
        if (!trimmed) return;
        const parsed = parseJsonObject(trimmed);
        if (!parsed) return;
        for (const ev of normalizeHttpAsyncWebhook(parsed, statusMap)) {
          onEvent(ev);
        }
      };

      if (streamSpec.format === "ndjson") {
        await readStrictLfLines(res.body, emitWebhookPayload, {
          signal: controller.signal,
        });
        return;
      }

      await readSseStream(
        res.body,
        (frame) => {
          if (frame.id) {
            onEvent({ type: "cursor", cursor: frame.id, ts: Date.now() });
          }
          emitWebhookPayload(frame.data);
        },
        controller.signal,
      );
      return;
    }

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
        headers: buildHttpAsyncAuthHeaders(ctx, remoteCfg, {
          Accept: "application/json",
        }),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`http_async getRun HTTP ${res.status}`);
      const raw: unknown = await res.json();
      const data = isRecord(raw) ? raw : {};
      const pick = (path: string | undefined, fallback: unknown) =>
        path ? getByPath(data, path) : fallback;

      const mapped = mapHttpAsyncStatus(
        pick(getSpec.statusPath, data.status),
        getSpec.statusMap,
      );
      const summary = getSpec.summaryPath
        ? getByPath(data, getSpec.summaryPath)
        : pick(getSpec.outputPath, data.summary ?? data.output);
      const prUrl = pick(getSpec.prUrlPath, data.prUrl);
      const errVal = pick(getSpec.errorPath, data.error);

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
      switch (mapped) {
        case "completed":
          onEvent({
            type: "run.terminal",
            outcome: "completed",
            ...(typeof summary === "string" ? { summary } : {}),
            ts,
          });
          return;
        case "failed":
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
        case "cancelled":
          onEvent({ type: "run.terminal", outcome: "cancelled", ts });
          return;
        default:
          if (mapped) {
            onEvent({
              type: "status",
              status: mapped,
              ...(typeof summary === "string" ? { label: summary } : {}),
              ts,
            });
          }
          break;
      }

      await sleepWithAbort(pollIntervalMs, controller.signal);
    }
  } finally {
    cleanupAbort();
    tracked.untrack();
  }
}
