import {
  buildHermesHeaders,
  buildHermesPromptEnvelope,
  buildHermesSessionKey,
  buildHermesUrl,
  DEFAULT_HERMES_CAPABILITIES,
  detectSupabotsMcpToolset,
  HERMES_MIN_TOKEN_LENGTH,
  HermesDriverError,
  type HermesDriverOptions,
  mapPermissionReplyToHermesChoice,
  postHermesRunAction,
  profileAuthInstructions,
  resolveHermesAuth,
  sanitizeHermesIdempotencyKey,
  throwIfHermesUnauthorized,
  validateHermesProfile,
} from "./hermes/protocol";
import { watchHermesRun } from "./hermes/watch";
import { readHttpErrorBody } from "./shared/http-utils";
import {
  asBoolean,
  asNonEmptyString,
  errorMessage,
  isRecord,
} from "./shared/json-utils";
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

export {
  buildHermesMcpSnippet,
  buildHermesPromptEnvelope,
  buildHermesSessionKey,
  buildHermesUrl,
  DEFAULT_HERMES_CAPABILITIES,
  HERMES_MIN_TOKEN_LENGTH,
  HERMES_PROFILE_PATTERN,
  HermesDriverError,
  type HermesDriverOptions,
  validateHermesProfile,
} from "./hermes/protocol";

export class HermesGatewayDriver implements BackgroundAgentDriver {
  readonly id = "hermes_gateway" as const;

  private readonly reconnectDelayMs: number;
  private readonly maxReconnectAttempts: number;

  constructor(opts?: HermesDriverOptions) {
    this.reconnectDelayMs = opts?.reconnectDelayMs ?? 200;
    this.maxReconnectAttempts = opts?.maxReconnectAttempts ?? 5;
  }

  async probe(ctx: DriverConnectionContext): Promise<DriverProbeResult> {
    const fail = (
      status: DriverProbeResult["status"],
      error: string,
      extra?: Partial<DriverProbeResult>,
    ): DriverProbeResult => ({
      ok: false,
      status,
      capabilities: { ...DEFAULT_HERMES_CAPABILITIES },
      error,
      ...extra,
    });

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
      return fail("error", errorMessage(err));
    }

    const token = ctx.secrets?.outboundToken?.trim() ?? "";
    if (token.length < HERMES_MIN_TOKEN_LENGTH) {
      return fail(
        "needs_auth",
        `Hermes API_SERVER_KEY must be at least ${HERMES_MIN_TOKEN_LENGTH} characters.`,
        { authInstructions: profileAuthInstructions(profile) },
      );
    }

    const fetchFn = ctx.fetchFn ?? fetch;
    const headers = buildHermesHeaders(ctx, token, {
      Accept: "application/json",
    });

    let capRes: Response;
    try {
      capRes = await fetchFn(capabilitiesUrl, { method: "GET", headers });
    } catch (err) {
      return fail(
        "offline",
        `Unable to reach Hermes Gateway: ${errorMessage(err)}`,
      );
    }

    if (capRes.status === 401 || capRes.status === 403) {
      const detail = await readHttpErrorBody(capRes);
      return fail("needs_auth", `HTTP ${capRes.status}: ${detail}`, {
        authInstructions: profileAuthInstructions(profile),
      });
    }
    if (capRes.status === 404) {
      const detail = await readHttpErrorBody(capRes);
      return fail(
        "error",
        profile
          ? `Hermes profile "${profile}" not found (HTTP 404). Verify gateway.multiplex_profiles is enabled and "${profile}" is served. (${detail})`
          : `Hermes /v1/capabilities not found (HTTP 404): ${detail}`,
      );
    }
    if (!capRes.ok) {
      const detail = await readHttpErrorBody(capRes);
      return fail(
        "error",
        `Hermes probe failed (HTTP ${capRes.status}): ${detail}`,
      );
    }

    let capBody: Record<string, unknown> = {};
    try {
      const parsed: unknown = await capRes.json();
      if (isRecord(parsed)) capBody = parsed;
    } catch {
      return fail("error", "Hermes /v1/capabilities returned invalid JSON.");
    }

    const features = isRecord(capBody.features) ? capBody.features : {};
    const modelName = asNonEmptyString(capBody.model);
    const capabilities: DriverCapabilities = {
      ...DEFAULT_HERMES_CAPABILITIES,
      streaming:
        asBoolean(features.run_events_sse) ??
        DEFAULT_HERMES_CAPABILITIES.streaming,
      nativeMidTurnSteer:
        asBoolean(features.run_steer) ??
        DEFAULT_HERMES_CAPABILITIES.nativeMidTurnSteer,
      sessionFork:
        asBoolean(features.session_fork) ??
        DEFAULT_HERMES_CAPABILITIES.sessionFork,
      interactivePermissions:
        asBoolean(features.run_approval_response) ??
        asBoolean(features.approval_events) ??
        DEFAULT_HERMES_CAPABILITIES.interactivePermissions,
      resumableWatchCursor:
        asBoolean(features.run_events_sse) ??
        DEFAULT_HERMES_CAPABILITIES.resumableWatchCursor,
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
        return fail(
          "needs_auth",
          `Hermes /v1/toolsets rejected credentials (HTTP ${toolsetsRes.status}): ${detail}`,
          {
            version,
            capabilities,
            authInstructions: profileAuthInstructions(profile),
          },
        );
      }
      if (toolsetsRes.ok) {
        mcpCallbackVerified = detectSupabotsMcpToolset(
          await toolsetsRes.json(),
        );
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
    const { profile, token, fetchFn } = resolveHermesAuth(ctx);
    let targetSessionId = input.externalSessionId;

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
    const requestBody: Record<string, unknown> = {
      input: input.prompt,
      instructions: buildHermesPromptEnvelope(input),
      ...(targetSessionId ? { session_id: targetSessionId } : {}),
      ...(input.model ? { model: input.model } : {}),
    };

    const res = await fetchFn(runsUrl, {
      method: "POST",
      headers: buildHermesHeaders(ctx, token, {
        "Content-Type": "application/json",
        Accept: "application/json",
        "Idempotency-Key": sanitizeHermesIdempotencyKey(input.idempotencyKey),
        "X-Hermes-Session-Key": buildHermesSessionKey(
          input.sessionId,
          input.bot?.id,
        ),
      }),
      body: JSON.stringify(requestBody),
      signal: input.signal,
    });

    await throwIfHermesUnauthorized(res, profile);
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
    onEvent({ type: "status", status: "running", ts: now });

    return { externalSessionId, externalRunId, attachRequired: true };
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
    return watchHermesRun(ctx, ref, onEvent, signal, {
      reconnectDelayMs: this.reconnectDelayMs,
      maxReconnectAttempts: this.maxReconnectAttempts,
    });
  }

  async steerRun(
    ctx: DriverConnectionContext,
    ref: { externalSessionId: string; externalRunId: string },
    instruction: string,
    _mode?: "auto" | "steer" | "follow_up",
  ): Promise<void> {
    await postHermesRunAction(ctx, ref.externalRunId, "steer", {
      input: instruction,
    });
  }

  async resolvePermission(
    ctx: DriverConnectionContext,
    ref: { externalSessionId: string; externalRunId: string },
    requestId: string,
    reply: PermissionReply,
  ): Promise<void> {
    const choice = mapPermissionReplyToHermesChoice(reply);
    await postHermesRunAction(ctx, ref.externalRunId, "approval", {
      choice,
      ...(requestId ? { request_id: requestId } : {}),
    });
  }

  async cancelRun(
    ctx: DriverConnectionContext,
    ref: { externalSessionId: string; externalRunId: string },
  ): Promise<void> {
    await postHermesRunAction(ctx, ref.externalRunId, "stop");
  }
}

export function createHermesGatewayDriver(
  opts?: HermesDriverOptions,
): HermesGatewayDriver {
  return new HermesGatewayDriver(opts);
}
