import { buildRemoteHeaders, readHttpErrorBody } from "../shared/http-utils";
import { asNonEmptyString, errorMessage, isRecord } from "../shared/json-utils";
import { bindAbortSignal } from "../shared/process-utils";
import {
  buildBackgroundMessageText,
  buildBackgroundPromptEnvelope,
} from "../shared/prompt-envelope";
import type {
  BgAgentEvent,
  DriverCapabilities,
  DriverConnectionContext,
  DriverProbeResult,
  DriverRunHandle,
  DriverStartInput,
} from "../types";
import {
  buildOpenClawHttpEndpointUrl,
  buildOpenClawSessionKey,
  OPENCLAW_HTTP_CAPABILITIES,
  OpenClawDriverError,
  resolveOpenClawTransportMode,
  validateOpenClawAgentId,
} from "./crypto";
import {
  consumeOpenResponsesSseStream,
  emitOpenResponsesUsage,
  extractOpenResponsesOutputText,
  handleOpenResponsesJsonResponse,
} from "./http-sse";

export { emitOpenResponsesUsage, extractOpenResponsesOutputText };

export function buildOpenClawHttpHeaders(
  ctx: DriverConnectionContext,
  extra?: Record<string, string>,
): Record<string, string> {
  return buildRemoteHeaders({
    customHeaders: ctx.remoteConfig?.customHeaders,
    bearerToken: ctx.secrets?.outboundToken,
    extra,
  });
}

function httpProbeFailure(
  status: DriverProbeResult["status"],
  error: string,
  authInstructions?: string,
  capabilities: DriverCapabilities = { ...OPENCLAW_HTTP_CAPABILITIES },
): DriverProbeResult {
  return {
    ok: false,
    status,
    capabilities,
    ...(authInstructions ? { authInstructions } : {}),
    error,
  };
}

function isAuthStatus(status: number): boolean {
  return status === 401 || status === 403;
}

async function postHookAgent(
  ctx: DriverConnectionContext,
  baseUrl: URL,
  opts: {
    agentId: string;
    sessionKey: string;
    message: string;
    name: string;
    idempotencyKey: string;
    acceptJson?: boolean;
    signal?: AbortSignal;
    errorLabel: string;
  },
): Promise<Response> {
  const fetchFn = ctx.fetchFn ?? fetch;
  const url = buildOpenClawHttpEndpointUrl(baseUrl, "/hooks/agent");
  const res = await fetchFn(url, {
    method: "POST",
    headers: buildOpenClawHttpHeaders(ctx, {
      "Content-Type": "application/json",
      ...(opts.acceptJson ? { Accept: "application/json" } : {}),
      "Idempotency-Key": opts.idempotencyKey,
    }),
    body: JSON.stringify({
      message: opts.message,
      name: opts.name,
      agentId: opts.agentId,
      sessionKey: opts.sessionKey,
      wakeMode: "now",
      deliver: false,
    }),
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
  if (!res.ok) {
    throw new OpenClawDriverError(
      `${opts.errorLabel} (HTTP ${res.status}): ${await readHttpErrorBody(res)}`,
      { status: res.status },
    );
  }
  return res;
}

export async function probeOpenClawHttp(
  ctx: DriverConnectionContext,
  resolved: { mode: "http_responses" | "http_hooks"; url: URL },
): Promise<DriverProbeResult> {
  const fetchFn = ctx.fetchFn ?? fetch;
  const headers = buildOpenClawHttpHeaders(ctx, { Accept: "application/json" });
  const healthzUrl = buildOpenClawHttpEndpointUrl(resolved.url, "/healthz");
  const healthUrl = buildOpenClawHttpEndpointUrl(resolved.url, "/health");

  let healthRes: Response;
  try {
    healthRes = await fetchFn(healthzUrl, { method: "GET", headers });
    if (healthRes.status === 404) {
      healthRes = await fetchFn(healthUrl, { method: "GET", headers });
    }
  } catch (err) {
    return httpProbeFailure(
      "offline",
      `Unable to reach OpenClaw HTTP endpoint: ${errorMessage(err)}`,
    );
  }

  if (isAuthStatus(healthRes.status)) {
    return httpProbeFailure(
      "needs_auth",
      `HTTP ${healthRes.status}: ${await readHttpErrorBody(healthRes)}`,
      "OpenClaw HTTP endpoint rejected Bearer token. Verify gateway.auth.token or hooks.token.",
    );
  }
  if ((healthRes.headers.get("content-type") ?? "").includes("text/html")) {
    return httpProbeFailure(
      "error",
      "Endpoint returned HTML (Control UI fallback) instead of OpenClaw Gateway API.",
    );
  }
  if (!healthRes.ok) {
    return httpProbeFailure(
      "error",
      `OpenClaw health check failed (HTTP ${healthRes.status}): ${await readHttpErrorBody(healthRes)}`,
    );
  }

  const capabilities: DriverCapabilities = { ...OPENCLAW_HTTP_CAPABILITIES };
  if (resolved.mode === "http_responses") {
    try {
      const modelsUrl = buildOpenClawHttpEndpointUrl(
        resolved.url,
        "/v1/models",
      );
      const modelsRes = await fetchFn(modelsUrl, { method: "GET", headers });
      if (isAuthStatus(modelsRes.status)) {
        return httpProbeFailure(
          "needs_auth",
          `HTTP ${modelsRes.status}: ${await readHttpErrorBody(modelsRes)}`,
          "OpenClaw /v1/models rejected Bearer token. Verify gateway.auth.token.",
          capabilities,
        );
      }
      if (modelsRes.ok) {
        const parsed: unknown = await modelsRes.json();
        if (isRecord(parsed) && Array.isArray(parsed.data)) {
          const models = parsed.data
            .filter(isRecord)
            .map((m) => asNonEmptyString(m.id))
            .filter((id): id is string => Boolean(id))
            .map((id) => ({ id, label: id }));
          if (models.length > 0) capabilities.models = models;
        }
      }
    } catch {
      // Non-fatal if /v1/models isn't exposed.
    }
  }

  return { ok: true, status: "online", capabilities };
}

export async function triggerOpenClawHookAgent(
  ctx: DriverConnectionContext,
  input: DriverStartInput,
  onEvent?: (e: BgAgentEvent) => void,
): Promise<DriverRunHandle> {
  const resolved = resolveOpenClawTransportMode(ctx);
  const agentId = validateOpenClawAgentId(ctx.remoteConfig?.agentId);
  const sessionKey =
    input.externalSessionId?.trim() ||
    buildOpenClawSessionKey(input.sessionId, input.bot?.id);

  const res = await postHookAgent(ctx, resolved.url, {
    agentId,
    sessionKey,
    message: buildBackgroundMessageText(input),
    name: input.bot?.name ? `SupaBots (${input.bot.name})` : "SupaBots",
    idempotencyKey: input.idempotencyKey,
    acceptJson: true,
    signal: input.signal,
    errorLabel: "OpenClaw POST /hooks/agent failed",
  });

  let externalRunId = input.runId;
  try {
    const parsed: unknown = await res.json();
    if (isRecord(parsed)) {
      externalRunId =
        asNonEmptyString(parsed.runId) ??
        asNonEmptyString(parsed.run_id) ??
        asNonEmptyString(parsed.id) ??
        input.runId;
    }
  } catch {
    // Empty 202 body is valid.
  }

  const now = Date.now();
  onEvent?.({
    type: "session.bound",
    externalSessionId: sessionKey,
    externalRunId,
    model: input.model,
    ts: now,
  });
  onEvent?.({ type: "status", status: "running", ts: now });

  return {
    externalSessionId: sessionKey,
    externalRunId,
    attachRequired: false,
  };
}

export async function runOpenClawHttpResponses(
  ctx: DriverConnectionContext,
  baseUrl: URL,
  agentId: string,
  sessionKey: string,
  input: DriverStartInput,
  onEvent: (e: BgAgentEvent) => void,
  activeHttpRuns: Map<
    string,
    { connectionId: string; controller: AbortController }
  >,
): Promise<DriverRunHandle> {
  const fetchFn = ctx.fetchFn ?? fetch;
  const url = buildOpenClawHttpEndpointUrl(baseUrl, "/v1/responses");
  const runAbort = new AbortController();
  const cleanupParentAbort = bindAbortSignal(input.signal, () =>
    runAbort.abort(),
  );

  let trackedRunId = input.runId;
  const trackRun = (id: string) => {
    trackedRunId = id;
    activeHttpRuns.set(id, {
      connectionId: ctx.connectionId,
      controller: runAbort,
    });
  };
  trackRun(input.runId);

  try {
    const body: Record<string, unknown> = {
      model: input.model || "openclaw",
      input: input.prompt,
      instructions: buildBackgroundPromptEnvelope(input),
      stream: true,
      ...(input.externalSessionId?.startsWith("resp_")
        ? { previous_response_id: input.externalSessionId }
        : {}),
    };

    const res = await fetchFn(url, {
      method: "POST",
      headers: buildOpenClawHttpHeaders(ctx, {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        "x-openclaw-agent-id": agentId,
        "x-openclaw-session-key": sessionKey,
      }),
      body: JSON.stringify(body),
      signal: runAbort.signal,
    });

    // Fall back cleanly to /hooks/agent when /v1/responses isn't enabled on the gateway.
    if (res.status === 404 || res.status === 405) {
      activeHttpRuns.delete(trackedRunId);
      return await triggerOpenClawHookAgent(ctx, input, onEvent);
    }
    if (!res.ok) {
      throw new OpenClawDriverError(
        `OpenClaw POST /v1/responses failed (HTTP ${res.status}): ${await readHttpErrorBody(res)}`,
        { status: res.status },
      );
    }

    const contentType = res.headers.get("content-type") ?? "";
    if (!contentType.includes("text/event-stream") || !res.body) {
      return await handleOpenResponsesJsonResponse(
        res,
        sessionKey,
        trackedRunId,
        input.model,
        onEvent,
      );
    }

    return await consumeOpenResponsesSseStream({
      body: res.body,
      signal: runAbort.signal,
      sessionKey,
      initialRunId: trackedRunId,
      fallbackModel: input.model,
      onRunIdChanged: (nextRunId) => {
        activeHttpRuns.delete(trackedRunId);
        trackRun(nextRunId);
      },
      onEvent,
    });
  } finally {
    cleanupParentAbort();
    activeHttpRuns.delete(trackedRunId);
  }
}

export async function steerOpenClawHttp(
  ctx: DriverConnectionContext,
  resolved: { mode: "http_responses" | "http_hooks"; url: URL },
  agentId: string,
  ref: { externalSessionId: string; externalRunId: string },
  instruction: string,
): Promise<void> {
  if (resolved.mode === "http_hooks") {
    await postHookAgent(ctx, resolved.url, {
      agentId,
      sessionKey: ref.externalSessionId,
      message: instruction,
      name: "SupaBots",
      idempotencyKey: `steer_${ref.externalRunId}_${Date.now()}`,
      errorLabel: "OpenClaw HTTP hook steer failed",
    });
    return;
  }

  const fetchFn = ctx.fetchFn ?? fetch;
  const url = buildOpenClawHttpEndpointUrl(resolved.url, "/v1/responses");
  const res = await fetchFn(url, {
    method: "POST",
    headers: buildOpenClawHttpHeaders(ctx, {
      "Content-Type": "application/json",
      "x-openclaw-agent-id": agentId,
      "x-openclaw-session-key": ref.externalSessionId,
    }),
    body: JSON.stringify({
      model: "openclaw",
      input: instruction,
      stream: false,
    }),
  });
  if (!res.ok) {
    throw new OpenClawDriverError(
      `OpenClaw HTTP steer failed (HTTP ${res.status}): ${await readHttpErrorBody(res)}`,
      { status: res.status },
    );
  }
}
