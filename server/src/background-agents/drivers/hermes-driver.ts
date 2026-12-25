import { HERMES_PROFILE_REGEX } from "@openbot/shared/background-agents";
import {
  detectSupabotsMcpToolset,
  type HermesWatchState,
  mapHermesSseEvent,
  mapPermissionReplyToHermesChoice,
  parseHermesUsageEvent,
  trackHermesSessionRotation,
} from "./hermes-sse-mapper";
import {
  buildDriverSessionKey,
  buildRemoteHeaders,
  readHttpErrorBody,
  sleepWithAbort,
} from "./shared/http-utils";
import { asNonEmptyString, isRecord } from "./shared/json-utils";
import { buildBackgroundPromptEnvelope } from "./shared/prompt-envelope";
import { iterateSseFrames } from "./shared/stream-utils";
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

/**
 * Strict Hermes profile identifier validation (canonical regex from `@openbot/shared/background-agents`).
 * Profiles are ONLY ever interpolated as a URL prefix (`/p/<profile>`) and never
 * placed into JSON request bodies.
 */
export const HERMES_PROFILE_PATTERN = HERMES_PROFILE_REGEX;

/** Hermes `api_server.py` enforces `API_SERVER_KEY` >= 16 chars (`has_usable_secret`). */
export const HERMES_MIN_TOKEN_LENGTH = 16;

export const DEFAULT_HERMES_CAPABILITIES: DriverCapabilities = {
  streaming: true,
  nativeMidTurnSteer: true,
  sessionResume: true,
  sessionFork: true,
  gitWorktree: false,
  interactivePermissions: true,
  structuredDiffs: false,
  mcpInjection: false,
  httpPushHooks: false,
  pushWebhooks: false,
  costTelemetry: "tokens_only",
  resumableWatchCursor: true,
};

export interface HermesDriverOptions {
  /** Base delay between automatic SSE reconnect attempts (ms). */
  reconnectDelayMs?: number;
  /** Maximum consecutive reconnect attempts when an SSE stream drops before terminal state. */
  maxReconnectAttempts?: number;
}

export class HermesDriverError extends Error {
  readonly status?: number;
  readonly code?: string;

  constructor(message: string, opts?: { status?: number; code?: string }) {
    super(message);
    this.name = "HermesDriverError";
    this.status = opts?.status;
    this.code = opts?.code;
  }
}

/**
 * Validates `remoteConfig.profile`.
 * Returns `undefined` for the default profile (when omitted or empty string).
 * Throws `HermesDriverError` on traversal segments (`.`, `..`) or characters outside
 * `^[a-zA-Z0-9._-]{1,64}$`.
 */
export function validateHermesProfile(
  profile?: string | null,
): string | undefined {
  if (profile === undefined || profile === null || profile === "") {
    return undefined;
  }
  if (
    profile === "." ||
    profile === ".." ||
    !HERMES_PROFILE_PATTERN.test(profile)
  ) {
    throw new HermesDriverError(
      `Invalid Hermes profile "${profile}": must match ${HERMES_PROFILE_PATTERN.source} and must not be "." or "..".`,
      { code: "invalid_profile" },
    );
  }
  return profile;
}

/**
 * Builds a Hermes Gateway URL with optional `/p/<profile>` prefix.
 * Rejects non-HTTP(S) schemes and validates the profile before interpolation.
 */
export function buildHermesUrl(
  endpointUrl: string | null | undefined,
  path: string,
  profile?: string | null,
): string {
  const rawEndpoint = endpointUrl?.trim();
  if (!rawEndpoint) {
    throw new HermesDriverError("Hermes Gateway endpointUrl is required.", {
      code: "missing_endpoint",
    });
  }

  let parsed: URL;
  try {
    parsed = new URL(rawEndpoint);
  } catch {
    throw new HermesDriverError(
      `Invalid Hermes Gateway endpointUrl: "${rawEndpoint}".`,
      { code: "invalid_endpoint" },
    );
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new HermesDriverError(
      `Hermes Gateway endpointUrl must use http:// or https:// (got "${parsed.protocol}").`,
      { code: "invalid_scheme" },
    );
  }

  const validProfile = validateHermesProfile(profile);
  const basePath = parsed.pathname.replace(/\/+$/, "");
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const profilePrefix = validProfile
    ? `/p/${encodeURIComponent(validProfile)}`
    : "";
  const expectedPath = `${basePath}${profilePrefix}${normalizedPath}`;

  parsed.pathname = expectedPath;
  parsed.search = "";
  parsed.hash = "";

  // Defense-in-depth: URL normalization must never escape the profile prefix.
  if (
    validProfile &&
    !parsed.pathname.startsWith(`${basePath}${profilePrefix}/`)
  ) {
    throw new HermesDriverError(
      `Resolved Hermes URL escaped profile prefix "${profilePrefix}".`,
      { code: "profile_traversal" },
    );
  }

  return parsed.toString();
}

/**
 * Builds the deterministic `X-Hermes-Session-Key` header (<= 256 chars).
 */
export function buildHermesSessionKey(
  sessionId: string,
  botId?: string,
): string {
  return buildDriverSessionKey(sessionId, botId, 256);
}

/**
 * Builds the `[SupaBots Background Context]` instructions envelope sent to Hermes
 * `POST /v1/runs`, skipping duplicate wrapping if `input.instructions` already
 * contains the runtime's canonical `[SupaBots Background Context]` block.
 */
export function buildHermesPromptEnvelope(input: DriverStartInput): string {
  return buildBackgroundPromptEnvelope(input, {
    mcpToolPrefix: "mcp_supabots_",
  });
}

/**
 * Generates a copyable `~/.hermes/config.yaml` Streamable HTTP MCP snippet so
 * Hermes can call back to SupaBots with profile attribution (`X-Hermes-Profile`).
 */
export function buildHermesMcpSnippet(opts: {
  mcpUrl: string;
  callbackToken: string;
  profile?: string;
}): { yaml: string; cliCommand: string } {
  const configPath = opts.profile
    ? `~/.hermes/profiles/${opts.profile}/config.yaml`
    : "~/.hermes/config.yaml";
  const yaml = [
    `# ${configPath}`,
    "mcp_servers:",
    "  supabots:",
    `    url: ${JSON.stringify(opts.mcpUrl)}`,
    "    headers:",
    `      Authorization: ${JSON.stringify(`Bearer ${opts.callbackToken}`)}`,
    "    identity_header:",
    '      name: "X-Hermes-Profile"',
    '      value_from: "profile"',
  ].join("\n");
  const cliCommand = `hermes mcp add supabots --url ${JSON.stringify(opts.mcpUrl)} --auth header`;
  return { yaml, cliCommand };
}

function sanitizeIdempotencyKey(raw: string): string {
  // Hermes requires 1..255 visible ASCII characters (0x21..0x7e).
  const cleaned = raw.replace(/[^\x21-\x7e]/g, "_").slice(0, 255);
  return cleaned.length > 0 ? cleaned : `sb_${Date.now()}`;
}

function getBearerToken(ctx: DriverConnectionContext): string {
  const token = ctx.secrets?.outboundToken?.trim() ?? "";
  if (token.length < HERMES_MIN_TOKEN_LENGTH) {
    const profile = ctx.remoteConfig?.profile;
    const scopeHint = profile ? `for profile "/p/${profile}" ` : "";
    throw new HermesDriverError(
      `Hermes Gateway requires a Bearer API_SERVER_KEY ${scopeHint}of at least ${HERMES_MIN_TOKEN_LENGTH} characters.`,
      { status: 401, code: "needs_auth" },
    );
  }
  return token;
}

function buildHermesHeaders(
  ctx: DriverConnectionContext,
  token: string,
  extra?: Record<string, string>,
): Record<string, string> {
  return buildRemoteHeaders({
    customHeaders: ctx.remoteConfig?.customHeaders,
    bearerToken: token,
    extra,
  });
}

function profileAuthInstructions(profile?: string): string {
  if (profile) {
    return `Profile "/p/${profile}" failed authentication (HTTP 401). Hermes secondary profiles fail closed and require that profile's own API_SERVER_KEY (>= 16 chars) rather than the default profile key.`;
  }
  return "Hermes Gateway authentication failed (HTTP 401). Verify API_SERVER_KEY (>= 16 chars) in ~/.hermes/.env.";
}

export class HermesGatewayDriver implements BackgroundAgentDriver {
  readonly id = "hermes_gateway" as const;

  private readonly reconnectDelayMs: number;
  private readonly maxReconnectAttempts: number;

  constructor(opts?: HermesDriverOptions) {
    this.reconnectDelayMs = opts?.reconnectDelayMs ?? 200;
    this.maxReconnectAttempts = opts?.maxReconnectAttempts ?? 5;
  }

  async probe(ctx: DriverConnectionContext): Promise<DriverProbeResult> {
    let profile: string | undefined;
    let capabilitiesUrl: string;
    let toolsetsUrl: string;
    try {
      profile = validateHermesProfile(ctx.remoteConfig?.profile);
      capabilitiesUrl = buildHermesUrl(
        ctx.endpointUrl,
        "/v1/capabilities",
        profile,
      );
      toolsetsUrl = buildHermesUrl(ctx.endpointUrl, "/v1/toolsets", profile);
    } catch (err) {
      return {
        ok: false,
        status: "error",
        capabilities: { ...DEFAULT_HERMES_CAPABILITIES },
        error: err instanceof Error ? err.message : String(err),
      };
    }

    const token = ctx.secrets?.outboundToken?.trim() ?? "";
    if (token.length < HERMES_MIN_TOKEN_LENGTH) {
      return {
        ok: false,
        status: "needs_auth",
        capabilities: { ...DEFAULT_HERMES_CAPABILITIES },
        authInstructions: profileAuthInstructions(profile),
        error: `Hermes API_SERVER_KEY must be at least ${HERMES_MIN_TOKEN_LENGTH} characters.`,
      };
    }

    const fetchFn = ctx.fetchFn ?? fetch;
    const headers = buildHermesHeaders(ctx, token, {
      Accept: "application/json",
    });

    let capRes: Response;
    try {
      capRes = await fetchFn(capabilitiesUrl, { method: "GET", headers });
    } catch (err) {
      return {
        ok: false,
        status: "offline",
        capabilities: { ...DEFAULT_HERMES_CAPABILITIES },
        error: `Unable to reach Hermes Gateway: ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    if (capRes.status === 401 || capRes.status === 403) {
      const detail = await readHttpErrorBody(capRes);
      return {
        ok: false,
        status: "needs_auth",
        capabilities: { ...DEFAULT_HERMES_CAPABILITIES },
        authInstructions: profileAuthInstructions(profile),
        error: `HTTP ${capRes.status}: ${detail}`,
      };
    }

    if (capRes.status === 404) {
      const detail = await readHttpErrorBody(capRes);
      return {
        ok: false,
        status: "error",
        capabilities: { ...DEFAULT_HERMES_CAPABILITIES },
        error: profile
          ? `Hermes profile "${profile}" not found (HTTP 404). Verify gateway.multiplex_profiles is enabled and "${profile}" is served. (${detail})`
          : `Hermes /v1/capabilities not found (HTTP 404): ${detail}`,
      };
    }

    if (!capRes.ok) {
      const detail = await readHttpErrorBody(capRes);
      return {
        ok: false,
        status: "error",
        capabilities: { ...DEFAULT_HERMES_CAPABILITIES },
        error: `Hermes probe failed (HTTP ${capRes.status}): ${detail}`,
      };
    }

    let capBody: Record<string, unknown> = {};
    try {
      const parsed: unknown = await capRes.json();
      if (isRecord(parsed)) capBody = parsed;
    } catch {
      return {
        ok: false,
        status: "error",
        capabilities: { ...DEFAULT_HERMES_CAPABILITIES },
        error: "Hermes /v1/capabilities returned invalid JSON.",
      };
    }

    const features = isRecord(capBody.features) ? capBody.features : {};
    const modelName = asNonEmptyString(capBody.model);
    const capabilities: DriverCapabilities = {
      ...DEFAULT_HERMES_CAPABILITIES,
      streaming:
        typeof features.run_events_sse === "boolean"
          ? features.run_events_sse
          : DEFAULT_HERMES_CAPABILITIES.streaming,
      nativeMidTurnSteer:
        typeof features.run_steer === "boolean"
          ? features.run_steer
          : DEFAULT_HERMES_CAPABILITIES.nativeMidTurnSteer,
      sessionFork:
        typeof features.session_fork === "boolean"
          ? features.session_fork
          : DEFAULT_HERMES_CAPABILITIES.sessionFork,
      interactivePermissions:
        typeof features.run_approval_response === "boolean"
          ? features.run_approval_response
          : typeof features.approval_events === "boolean"
            ? features.approval_events
            : DEFAULT_HERMES_CAPABILITIES.interactivePermissions,
      resumableWatchCursor:
        typeof features.run_events_sse === "boolean"
          ? features.run_events_sse
          : DEFAULT_HERMES_CAPABILITIES.resumableWatchCursor,
      ...(modelName ? { models: [{ id: modelName, label: modelName }] } : {}),
    };

    const version =
      asNonEmptyString(capBody.version) ??
      asNonEmptyString(capBody.platform) ??
      undefined;

    let mcpCallbackVerified = false;
    try {
      const toolsetsRes = await fetchFn(toolsetsUrl, {
        method: "GET",
        headers,
      });
      if (toolsetsRes.status === 401 || toolsetsRes.status === 403) {
        const detail = await readHttpErrorBody(toolsetsRes);
        return {
          ok: false,
          status: "needs_auth",
          version,
          capabilities,
          authInstructions: profileAuthInstructions(profile),
          error: `Hermes /v1/toolsets rejected credentials (HTTP ${toolsetsRes.status}): ${detail}`,
        };
      }
      if (toolsetsRes.ok) {
        const toolsetsPayload: unknown = await toolsetsRes.json();
        mcpCallbackVerified = detectSupabotsMcpToolset(toolsetsPayload);
      }
    } catch {
      // Non-fatal: capabilities succeeded; leave mcpCallbackVerified=false.
    }

    return {
      ok: true,
      status: "online",
      version,
      capabilities,
      mcpCallbackVerified,
    };
  }

  async startOrResumeRun(
    ctx: DriverConnectionContext,
    input: DriverStartInput,
    onEvent: (e: BgAgentEvent) => void,
  ): Promise<DriverRunHandle> {
    const profile = validateHermesProfile(ctx.remoteConfig?.profile);
    const token = getBearerToken(ctx);
    const fetchFn = ctx.fetchFn ?? fetch;

    let targetSessionId = input.externalSessionId;

    // Optional native session fork if requested without an already-forked session ID.
    if (!targetSessionId && input.forkFromExternalSessionId) {
      const forkUrl = buildHermesUrl(
        ctx.endpointUrl,
        `/api/sessions/${encodeURIComponent(input.forkFromExternalSessionId)}/fork`,
        profile,
      );
      try {
        const forkRes = await fetchFn(forkUrl, {
          method: "POST",
          headers: buildHermesHeaders(ctx, token, {
            "Content-Type": "application/json",
            Accept: "application/json",
          }),
          body: JSON.stringify({}),
          signal: input.signal,
        });
        if (forkRes.ok) {
          const forkBody: unknown = await forkRes.json();
          if (isRecord(forkBody)) {
            targetSessionId =
              asNonEmptyString(forkBody.id) ??
              asNonEmptyString(forkBody.session_id);
          }
        }
      } catch {
        // Fall through to starting a run without server-side fork.
      }
    }

    const runsUrl = buildHermesUrl(ctx.endpointUrl, "/v1/runs", profile);
    const sessionKey = buildHermesSessionKey(input.sessionId, input.bot?.id);
    const idempotencyKey = sanitizeIdempotencyKey(input.idempotencyKey);

    const requestBody: Record<string, unknown> = {
      input: input.prompt,
      instructions: buildHermesPromptEnvelope(input),
    };
    if (targetSessionId) {
      requestBody.session_id = targetSessionId;
    }
    if (input.model) {
      requestBody.model = input.model;
    }

    const res = await fetchFn(runsUrl, {
      method: "POST",
      headers: buildHermesHeaders(ctx, token, {
        "Content-Type": "application/json",
        Accept: "application/json",
        "Idempotency-Key": idempotencyKey,
        "X-Hermes-Session-Key": sessionKey,
      }),
      body: JSON.stringify(requestBody),
      signal: input.signal,
    });

    if (res.status === 401 || res.status === 403) {
      const detail = await readHttpErrorBody(res);
      throw new HermesDriverError(
        `${profileAuthInstructions(profile)} (${detail})`,
        { status: res.status, code: "needs_auth" },
      );
    }

    if (!res.ok) {
      const detail = await readHttpErrorBody(res);
      throw new HermesDriverError(
        `Hermes POST /v1/runs failed (HTTP ${res.status}): ${detail}`,
        { status: res.status },
      );
    }

    const rawBody: unknown = await res.json();
    const body = isRecord(rawBody) ? rawBody : {};
    const externalRunId =
      asNonEmptyString(body.run_id) ?? asNonEmptyString(body.id);
    if (!externalRunId) {
      throw new HermesDriverError(
        "Hermes POST /v1/runs response missing run_id.",
        { code: "invalid_response" },
      );
    }

    // Track compression-rotated X-Hermes-Session-Id header when echoed by Hermes.
    const rotatedHeaderSessionId =
      res.headers.get("X-Hermes-Session-Id")?.trim() || undefined;
    const externalSessionId =
      rotatedHeaderSessionId ??
      asNonEmptyString(body.session_id) ??
      targetSessionId ??
      externalRunId;

    const now = Date.now();
    onEvent({
      type: "session.bound",
      externalSessionId,
      externalRunId,
      model: input.model,
      ts: now,
    });
    onEvent({
      type: "status",
      status: "running",
      ts: now,
    });

    return {
      externalSessionId,
      externalRunId,
      attachRequired: true,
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
    const profile = validateHermesProfile(ctx.remoteConfig?.profile);
    const token = getBearerToken(ctx);
    const fetchFn = ctx.fetchFn ?? fetch;

    const eventsUrl = buildHermesUrl(
      ctx.endpointUrl,
      `/v1/runs/${encodeURIComponent(ref.externalRunId)}/events`,
      profile,
    );
    const statusUrl = buildHermesUrl(
      ctx.endpointUrl,
      `/v1/runs/${encodeURIComponent(ref.externalRunId)}`,
      profile,
    );

    const state: HermesWatchState = {
      currentSessionId: ref.externalSessionId,
      externalRunId: ref.externalRunId,
      lastCursor: ref.cursor,
      terminalEmitted: false,
      toolSeq: 0,
      activeToolsByName: new Map(),
    };
    let consecutiveErrors = 0;

    const pollRunStatus = async (): Promise<
      "terminal" | "active" | "unavailable"
    > => {
      try {
        const res = await fetchFn(statusUrl, {
          method: "GET",
          headers: buildHermesHeaders(ctx, token, {
            Accept: "application/json",
          }),
          signal,
        });
        if (res.status === 401 || res.status === 403) {
          const detail = await readHttpErrorBody(res);
          throw new HermesDriverError(
            `${profileAuthInstructions(profile)} (${detail})`,
            { status: res.status, code: "needs_auth" },
          );
        }
        if (!res.ok) return "unavailable";
        trackHermesSessionRotation(
          state,
          res.headers.get("X-Hermes-Session-Id"),
          onEvent,
        );
        const raw: unknown = await res.json();
        if (!isRecord(raw)) return "unavailable";
        const runtime = isRecord(raw.runtime) ? raw.runtime : undefined;
        const model = runtime
          ? asNonEmptyString(runtime.model)
          : asNonEmptyString(raw.model);
        trackHermesSessionRotation(
          state,
          asNonEmptyString(raw.session_id),
          onEvent,
          model,
        );
        const status = asNonEmptyString(raw.status);
        const ts = Date.now();
        if (status === "completed") {
          const usageEvent = parseHermesUsageEvent(raw.usage, model, ts);
          if (usageEvent) onEvent(usageEvent);
          onEvent({
            type: "run.terminal",
            outcome: "completed",
            summary: typeof raw.output === "string" ? raw.output : undefined,
            ts,
          });
          state.terminalEmitted = true;
          return "terminal";
        }
        if (status === "failed") {
          onEvent({
            type: "run.terminal",
            outcome: "failed",
            error: asNonEmptyString(raw.error) ?? "Hermes run failed",
            summary: typeof raw.output === "string" ? raw.output : undefined,
            ts,
          });
          state.terminalEmitted = true;
          return "terminal";
        }
        if (status === "cancelled" || status === "interrupted") {
          onEvent({
            type: "run.terminal",
            outcome: "cancelled",
            error: asNonEmptyString(raw.error),
            ts,
          });
          state.terminalEmitted = true;
          return "terminal";
        }
        return "active";
      } catch (err) {
        if (err instanceof HermesDriverError && err.code === "needs_auth") {
          throw err;
        }
        return "unavailable";
      }
    };

    while (!signal.aborted && !state.terminalEmitted) {
      const reqHeaders = buildHermesHeaders(ctx, token, {
        Accept: "text/event-stream",
        ...(state.lastCursor !== undefined
          ? { "Last-Event-ID": state.lastCursor }
          : {}),
      });

      let res: Response;
      try {
        res = await fetchFn(eventsUrl, {
          method: "GET",
          headers: reqHeaders,
          signal,
        });
      } catch (err) {
        if (signal.aborted) return;
        consecutiveErrors += 1;
        const polled = await pollRunStatus();
        if (polled === "terminal") return;
        if (consecutiveErrors > this.maxReconnectAttempts) {
          throw new HermesDriverError(
            `Hermes SSE stream disconnected after ${consecutiveErrors} attempts: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
        await sleepWithAbort(this.reconnectDelayMs * consecutiveErrors, signal);
        continue;
      }

      if (res.status === 401 || res.status === 403) {
        const detail = await readHttpErrorBody(res);
        throw new HermesDriverError(
          `${profileAuthInstructions(profile)} (${detail})`,
          { status: res.status, code: "needs_auth" },
        );
      }

      if (!res.ok) {
        const polled = await pollRunStatus();
        if (polled === "terminal") return;
        const detail = await readHttpErrorBody(res);
        throw new HermesDriverError(
          `Hermes GET /v1/runs/${ref.externalRunId}/events failed (HTTP ${res.status}): ${detail}`,
          { status: res.status },
        );
      }

      trackHermesSessionRotation(
        state,
        res.headers.get("X-Hermes-Session-Id"),
        onEvent,
      );

      let receivedFrameThisAttempt = false;
      if (res.body) {
        try {
          for await (const frame of iterateSseFrames(res.body, signal)) {
            if (signal.aborted) return;
            const rawData = frame.data.trim();
            if (!rawData || rawData === "[DONE]") continue;
            let parsed: unknown;
            try {
              parsed = JSON.parse(rawData);
            } catch {
              continue;
            }
            if (!isRecord(parsed)) continue;
            const eventName =
              asNonEmptyString(parsed.event) ?? frame.event ?? "";
            if (!eventName) continue;
            receivedFrameThisAttempt = true;
            consecutiveErrors = 0;
            mapHermesSseEvent(state, eventName, parsed, onEvent, frame.id);
            if (state.terminalEmitted) return;
          }
        } catch (err) {
          if (signal.aborted) return;
          consecutiveErrors += 1;
          if (consecutiveErrors > this.maxReconnectAttempts) {
            throw new HermesDriverError(
              `Hermes SSE stream read failed: ${err instanceof Error ? err.message : String(err)}`,
              { code: "sse_read_failed" },
            );
          }
          await sleepWithAbort(this.reconnectDelayMs, signal);
          continue;
        }
      }

      if (signal.aborted || state.terminalEmitted) return;

      // Stream ended without a terminal event; check durable run status before reconnecting.
      const polled = await pollRunStatus();
      if (polled === "terminal" || signal.aborted) return;

      consecutiveErrors = receivedFrameThisAttempt ? 1 : consecutiveErrors + 1;
      if (consecutiveErrors > this.maxReconnectAttempts) {
        throw new HermesDriverError(
          `Hermes SSE stream for run ${ref.externalRunId} ended without a terminal event after ${this.maxReconnectAttempts} reconnect attempts.`,
          { code: "sse_disconnected" },
        );
      }
      await sleepWithAbort(this.reconnectDelayMs, signal);
    }
  }

  async steerRun(
    ctx: DriverConnectionContext,
    ref: { externalSessionId: string; externalRunId: string },
    instruction: string,
    _mode?: "auto" | "steer" | "follow_up",
  ): Promise<void> {
    const profile = validateHermesProfile(ctx.remoteConfig?.profile);
    const token = getBearerToken(ctx);
    const fetchFn = ctx.fetchFn ?? fetch;
    const url = buildHermesUrl(
      ctx.endpointUrl,
      `/v1/runs/${encodeURIComponent(ref.externalRunId)}/steer`,
      profile,
    );

    const res = await fetchFn(url, {
      method: "POST",
      headers: buildHermesHeaders(ctx, token, {
        "Content-Type": "application/json",
        Accept: "application/json",
      }),
      body: JSON.stringify({ input: instruction }),
    });

    if (!res.ok) {
      const detail = await readHttpErrorBody(res);
      throw new HermesDriverError(
        `Hermes POST /v1/runs/${ref.externalRunId}/steer failed (HTTP ${res.status}): ${detail}`,
        { status: res.status },
      );
    }
  }

  async resolvePermission(
    ctx: DriverConnectionContext,
    ref: { externalSessionId: string; externalRunId: string },
    requestId: string,
    reply: PermissionReply,
  ): Promise<void> {
    const profile = validateHermesProfile(ctx.remoteConfig?.profile);
    const token = getBearerToken(ctx);
    const fetchFn = ctx.fetchFn ?? fetch;
    const url = buildHermesUrl(
      ctx.endpointUrl,
      `/v1/runs/${encodeURIComponent(ref.externalRunId)}/approval`,
      profile,
    );

    const choice = mapPermissionReplyToHermesChoice(reply);
    const body: Record<string, unknown> = { choice };
    if (requestId) {
      body.request_id = requestId;
    }

    const res = await fetchFn(url, {
      method: "POST",
      headers: buildHermesHeaders(ctx, token, {
        "Content-Type": "application/json",
        Accept: "application/json",
      }),
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const detail = await readHttpErrorBody(res);
      throw new HermesDriverError(
        `Hermes POST /v1/runs/${ref.externalRunId}/approval failed (HTTP ${res.status}): ${detail}`,
        { status: res.status },
      );
    }
  }

  async cancelRun(
    ctx: DriverConnectionContext,
    ref: { externalSessionId: string; externalRunId: string },
  ): Promise<void> {
    const profile = validateHermesProfile(ctx.remoteConfig?.profile);
    const token = getBearerToken(ctx);
    const fetchFn = ctx.fetchFn ?? fetch;
    const url = buildHermesUrl(
      ctx.endpointUrl,
      `/v1/runs/${encodeURIComponent(ref.externalRunId)}/stop`,
      profile,
    );

    const res = await fetchFn(url, {
      method: "POST",
      headers: buildHermesHeaders(ctx, token, {
        Accept: "application/json",
      }),
    });

    if (!res.ok) {
      const detail = await readHttpErrorBody(res);
      throw new HermesDriverError(
        `Hermes POST /v1/runs/${ref.externalRunId}/stop failed (HTTP ${res.status}): ${detail}`,
        { status: res.status },
      );
    }
  }
}

export function createHermesGatewayDriver(
  opts?: HermesDriverOptions,
): HermesGatewayDriver {
  return new HermesGatewayDriver(opts);
}
