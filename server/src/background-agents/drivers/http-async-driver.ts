import { readSseStream } from "./acp-transports";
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

export interface HttpAsyncEndpointsConfig {
  health?: { method: "GET" | "POST"; path: string };
  createRun?: {
    method: "POST" | "PUT";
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
    method: "POST" | "PUT";
    path: string;
    bodyTemplate?: Record<string, unknown>;
  };
  resolvePermission?: {
    method: "POST" | "PUT";
    path: string;
    bodyTemplate?: Record<string, unknown>;
  };
  cancelRun?: {
    method: "POST" | "DELETE";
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

const BLOCKED_PATH_SEGMENTS = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

export function getByPath(obj: unknown, dotPath: string): unknown {
  if (!dotPath || !obj || typeof obj !== "object") return undefined;
  let current: unknown = obj;
  for (const segment of dotPath.split(".")) {
    if (!segment || BLOCKED_PATH_SEGMENTS.has(segment)) return undefined;
    if (current === null || typeof current !== "object") return undefined;
    if (Array.isArray(current)) {
      const idx = Number(segment);
      if (!Number.isInteger(idx) || idx < 0 || idx >= current.length) {
        return undefined;
      }
      current = current[idx];
    } else {
      if (!Object.hasOwn(current, segment)) {
        return undefined;
      }
      current = (current as Record<string, unknown>)[segment];
    }
  }
  return current;
}

function interpolateString(
  template: string,
  vars: Record<string, unknown>,
  encodeValues: boolean,
): string {
  return template.replace(
    /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g,
    (_m, key: string) => {
      const val = getByPath(vars, key);
      if (val === undefined || val === null) return "";
      const str = String(val);
      return encodeValues ? encodeURIComponent(str) : str;
    },
  );
}

function renderTemplateValue(
  value: unknown,
  vars: Record<string, unknown>,
): unknown {
  if (typeof value === "string") {
    const exactMatch = /^\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}$/.exec(value);
    if (exactMatch) {
      const resolved = getByPath(vars, exactMatch[1]);
      return resolved !== undefined ? resolved : "";
    }
    return interpolateString(value, vars, false);
  }
  if (Array.isArray(value)) {
    return value.map((item) => renderTemplateValue(item, vars));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (BLOCKED_PATH_SEGMENTS.has(k)) continue;
      out[k] = renderTemplateValue(v, vars);
    }
    return out;
  }
  return value;
}

const SCHEME_PREFIX_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

function joinEndpointUrl(
  baseUrl: string,
  pathTemplate: string,
  vars: Record<string, unknown>,
): string {
  const renderedPath = interpolateString(pathTemplate, vars, true).trim();
  if (
    SCHEME_PREFIX_RE.test(renderedPath) ||
    renderedPath.startsWith("//") ||
    renderedPath.includes("\\")
  ) {
    throw new Error(
      `http_async endpoint path "${pathTemplate}" must be a same-origin relative path.`,
    );
  }

  const base = new URL(baseUrl);
  const basePath = base.pathname.replace(/\/+$/, "");
  const cleanRel = renderedPath.startsWith("/")
    ? renderedPath
    : `/${renderedPath}`;
  const resolved = new URL(`${basePath}${cleanRel}`, base.origin);

  if (resolved.origin !== base.origin) {
    throw new Error(
      `http_async endpoint path "${pathTemplate}" escapes base origin "${base.origin}".`,
    );
  }
  return resolved.toString();
}

function buildAuthHeaders(
  ctx: DriverConnectionContext,
  remoteCfg: HttpAsyncRemoteConfig,
  extra: Record<string, string> = {},
): Record<string, string> {
  const headers: Record<string, string> = {
    ...(ctx.remoteConfig?.customHeaders ?? {}),
    ...extra,
  };
  const token = ctx.secrets?.outboundToken;
  if (token) {
    const headerName = remoteCfg.authHeaderName ?? "Authorization";
    const prefix = remoteCfg.authPrefix ?? "Bearer ";
    headers[headerName] = `${prefix}${token}`;
  }
  return headers;
}

function mapStatus(
  raw: unknown,
  statusMap?: Record<string, string>,
):
  | "running"
  | "waiting_input"
  | "waiting_permission"
  | "completed"
  | "failed"
  | "cancelled"
  | undefined {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  const trimmed = raw.trim();
  const mapped =
    statusMap?.[trimmed] ??
    statusMap?.[trimmed.toUpperCase()] ??
    statusMap?.[trimmed.toLowerCase()] ??
    trimmed.toLowerCase();

  switch (mapped.toLowerCase()) {
    case "queued":
    case "pending":
    case "creating":
    case "dispatching":
    case "running":
    case "in_progress":
    case "working":
      return "running";
    case "waiting_input":
    case "input_required":
    case "needs_input":
      return "waiting_input";
    case "waiting_permission":
    case "approval_required":
    case "needs_approval":
      return "waiting_permission";
    case "completed":
    case "finished":
    case "succeeded":
    case "done":
    case "success":
      return "completed";
    case "failed":
    case "error":
    case "errored":
      return "failed";
    case "cancelled":
    case "canceled":
    case "aborted":
    case "expired":
      return "cancelled";
    default:
      return undefined;
  }
}

export function normalizeHttpAsyncWebhook(
  payload: unknown,
  statusMap?: Record<string, string>,
  ts: number = Date.now(),
): BgAgentEvent[] {
  if (!payload || typeof payload !== "object") return [];
  const rec = payload as Record<string, unknown>;
  const eventType = String(rec.type ?? rec.event ?? "").toLowerCase();
  const events: BgAgentEvent[] = [];

  if (rec.usage && typeof rec.usage === "object") {
    const u = rec.usage as Record<string, unknown>;
    const num = (v: unknown) =>
      typeof v === "number" && Number.isFinite(v) ? v : undefined;
    const costUsd = num(u.costUsd ?? u.cost_usd ?? u.total_cost_usd);
    const costUsdMicros =
      num(u.costUsdMicros ?? u.cost_usd_micros) ??
      (costUsd !== undefined ? Math.round(costUsd * 1_000_000) : undefined);
    events.push({
      type: "usage",
      inputTokens: num(u.inputTokens ?? u.input_tokens),
      outputTokens: num(u.outputTokens ?? u.output_tokens),
      cachedTokens: num(u.cachedTokens ?? u.cached_tokens),
      reasoningTokens: num(u.reasoningTokens ?? u.reasoning_tokens),
      ...(costUsdMicros !== undefined ? { costUsdMicros } : {}),
      ...(typeof u.model === "string" ? { model: u.model } : {}),
      ts,
    });
  }

  if (typeof rec.prUrl === "string" && rec.prUrl) {
    events.push({
      type: "artifact",
      kind: "pr",
      title: String(rec.prTitle ?? "Pull Request"),
      uri: rec.prUrl,
      ts,
    });
  }

  if (Array.isArray(rec.artifacts)) {
    for (const item of rec.artifacts) {
      if (!item || typeof item !== "object") continue;
      const art = item as Record<string, unknown>;
      const rawKind = String(art.kind ?? "url").toLowerCase();
      const kind: "pr" | "commit" | "diff" | "file" | "url" =
        rawKind === "pr" ||
        rawKind === "commit" ||
        rawKind === "diff" ||
        rawKind === "file"
          ? rawKind
          : "url";
      events.push({
        type: "artifact",
        kind,
        title: String(art.title ?? art.name ?? "Artifact"),
        ...(typeof (art.uri ?? art.url) === "string"
          ? { uri: String(art.uri ?? art.url) }
          : {}),
        ...(art.meta && typeof art.meta === "object"
          ? { meta: art.meta as Record<string, unknown> }
          : {}),
        ts,
      });
    }
  }

  switch (eventType) {
    case "text.delta":
    case "delta":
    case "output": {
      const delta = String(rec.delta ?? rec.text ?? rec.content ?? "");
      if (delta) {
        events.push({
          type: "text.delta",
          channel: rec.channel === "thought" ? "thought" : "output",
          delta,
          ts,
        });
      }
      return events;
    }
    case "progress": {
      const label = String(rec.summary ?? rec.message ?? rec.label ?? "");
      events.push({
        type: "status",
        status: "running",
        ...(label ? { label } : {}),
        ts,
      });
      return events;
    }
    case "question":
    case "input.requested": {
      events.push({ type: "status", status: "waiting_input", ts });
      events.push({
        type: "input.requested",
        requestId: String(rec.requestId ?? rec.id ?? `http_q_${ts}`),
        prompt: String(rec.prompt ?? rec.question ?? "Input required"),
        ...(Array.isArray(rec.choices)
          ? { choices: rec.choices.map(String) }
          : {}),
        inputKind:
          rec.inputKind === "select" ||
          rec.inputKind === "confirm" ||
          rec.inputKind === "text" ||
          rec.inputKind === "auth"
            ? rec.inputKind
            : "question",
        ts,
      });
      return events;
    }
    case "permission.requested": {
      events.push({ type: "status", status: "waiting_permission", ts });
      const rawOptions = Array.isArray(rec.options)
        ? (rec.options as Array<Record<string, unknown>>)
        : [
            { id: "allow_once", label: "Allow once", kind: "allow_once" },
            { id: "deny", label: "Deny", kind: "deny" },
          ];
      events.push({
        type: "permission.requested",
        requestId: String(rec.requestId ?? rec.id ?? `http_perm_${ts}`),
        toolName: String(rec.toolName ?? rec.tool ?? "action"),
        kind:
          rec.kind === "command" ||
          rec.kind === "edit" ||
          rec.kind === "network" ||
          rec.kind === "mcp"
            ? rec.kind
            : "other",
        title: String(rec.title ?? "Permission required"),
        ...(typeof rec.command === "string" ? { command: rec.command } : {}),
        ...(typeof rec.filePath === "string" ? { filePath: rec.filePath } : {}),
        ...(typeof rec.diff === "string" ? { diff: rec.diff } : {}),
        options: rawOptions.map((o, idx) => ({
          id: String(o.id ?? `opt_${idx}`),
          label: String(o.label ?? o.id ?? `Option ${idx + 1}`),
          kind:
            o.kind === "allow_always"
              ? "allow_always"
              : o.kind === "allow_once"
                ? "allow_once"
                : "deny",
        })),
        ts,
      });
      return events;
    }
    case "completed":
    case "run.completed":
    case "done": {
      events.push({
        type: "run.terminal",
        outcome: "completed",
        ...(typeof (rec.summary ?? rec.output) === "string"
          ? { summary: String(rec.summary ?? rec.output) }
          : {}),
        ...(rec.structuredOutput !== undefined
          ? { structuredOutput: rec.structuredOutput }
          : {}),
        ts,
      });
      return events;
    }
    case "failed":
    case "run.failed":
    case "error": {
      events.push({
        type: "run.terminal",
        outcome: "failed",
        error: String(rec.error ?? rec.message ?? "Remote HTTP worker failed"),
        ts,
      });
      return events;
    }
    case "cancelled":
    case "canceled":
    case "run.cancelled": {
      events.push({
        type: "run.terminal",
        outcome: "cancelled",
        ...(typeof rec.summary === "string" ? { summary: rec.summary } : {}),
        ts,
      });
      return events;
    }
    default:
      break;
  }

  // Flat status-snapshot webhook fallback.
  const mappedStatus = mapStatus(rec.status, statusMap);
  if (mappedStatus === "completed") {
    events.push({
      type: "run.terminal",
      outcome: "completed",
      ...(typeof (rec.summary ?? rec.output) === "string"
        ? { summary: String(rec.summary ?? rec.output) }
        : {}),
      ts,
    });
  } else if (mappedStatus === "failed") {
    events.push({
      type: "run.terminal",
      outcome: "failed",
      error: String(rec.error ?? rec.message ?? "Remote HTTP worker failed"),
      ts,
    });
  } else if (mappedStatus === "cancelled") {
    events.push({
      type: "run.terminal",
      outcome: "cancelled",
      ts,
    });
  } else if (mappedStatus) {
    events.push({
      type: "status",
      status: mappedStatus,
      ...(typeof rec.summary === "string" ? { label: rec.summary } : {}),
      ts,
    });
  }

  return events;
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
  private readonly activeControllers = new Map<string, Set<AbortController>>();

  private trackController(
    connectionId: string,
    controller: AbortController,
  ): () => void {
    let set = this.activeControllers.get(connectionId);
    if (!set) {
      set = new Set();
      this.activeControllers.set(connectionId, set);
    }
    set.add(controller);
    return () => {
      set?.delete(controller);
      if (set && set.size === 0) {
        this.activeControllers.delete(connectionId);
      }
    };
  }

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
      const url = joinEndpointUrl(baseUrl, health.path, {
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
        const body = (await res.json().catch(() => ({}))) as Record<
          string,
          unknown
        >;
        if (typeof body.version === "string") version = body.version;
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

    const url = joinEndpointUrl(baseUrl, createSpec.path, vars);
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
      const errText = await res.text().catch(() => "");
      throw new Error(
        `http_async createRun HTTP ${res.status}${errText ? `: ${errText.slice(0, 200)}` : ""}`,
      );
    }

    const data = (await res.json().catch(() => ({}))) as Record<
      string,
      unknown
    >;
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
    const untrack = this.trackController(ctx.connectionId, controller);
    const onAbort = () => controller.abort();
    if (signal.aborted) {
      controller.abort();
    } else {
      signal.addEventListener("abort", onAbort, { once: true });
    }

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
        const url = joinEndpointUrl(baseUrl, streamSpec.path, vars);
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
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buf = "";

          const emitNdjsonLine = (raw: string) => {
            const line = raw.replace(/\r$/, "").trim();
            if (!line) return;
            try {
              const parsed = JSON.parse(line);
              for (const ev of normalizeHttpAsyncWebhook(
                parsed,
                remoteCfg.endpoints?.getRun?.statusMap,
              )) {
                onEvent(ev);
              }
            } catch {
              // Ignore malformed stream line
            }
          };

          const onReaderAbort = () => {
            void reader.cancel().catch(() => {});
          };
          if (controller.signal.aborted) {
            await reader.cancel().catch(() => {});
            reader.releaseLock();
            return;
          }
          controller.signal.addEventListener("abort", onReaderAbort, {
            once: true,
          });

          try {
            while (!controller.signal.aborted) {
              const { value, done } = await reader.read();
              if (done) break;
              buf += decoder.decode(value, { stream: true });
              let nl = buf.indexOf("\n");
              while (nl !== -1) {
                const line = buf.slice(0, nl);
                buf = buf.slice(nl + 1);
                emitNdjsonLine(line);
                nl = buf.indexOf("\n");
              }
            }
            if (!controller.signal.aborted) {
              emitNdjsonLine(buf + decoder.decode());
            }
          } finally {
            controller.signal.removeEventListener("abort", onReaderAbort);
            reader.releaseLock();
          }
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
              const parsed = JSON.parse(frame.data);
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
      const pollUrl = joinEndpointUrl(baseUrl, getSpec.path, vars);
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
        const data = (await res.json()) as Record<string, unknown>;
        const rawStatus = getSpec.statusPath
          ? getByPath(data, getSpec.statusPath)
          : data.status;
        const mapped = mapStatus(rawStatus, getSpec.statusMap);
        const summary = getSpec.summaryPath
          ? getByPath(data, getSpec.summaryPath)
          : data.summary;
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

        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            controller.signal.removeEventListener("abort", onWake);
            resolve();
          }, pollIntervalMs);
          const onWake = () => {
            clearTimeout(timer);
            resolve();
          };
          if (controller.signal.aborted) {
            clearTimeout(timer);
            resolve();
          } else {
            controller.signal.addEventListener("abort", onWake, { once: true });
          }
        });
      }
    } finally {
      signal.removeEventListener("abort", onAbort);
      untrack();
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
    const url = joinEndpointUrl(baseUrl, spec.path, vars);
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
    const url = joinEndpointUrl(baseUrl, spec.path, vars);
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
    const url = joinEndpointUrl(baseUrl, spec.path, vars);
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
    const url = joinEndpointUrl(baseUrl, spec.path, {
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
    const set = this.activeControllers.get(connectionId);
    if (!set) return;
    for (const ctrl of set) {
      ctrl.abort();
    }
    set.clear();
    this.activeControllers.delete(connectionId);
  }
}

export function createHttpAsyncDriver(): HttpAsyncDriver {
  return new HttpAsyncDriver();
}
