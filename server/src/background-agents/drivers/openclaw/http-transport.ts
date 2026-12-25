import { buildRemoteHeaders, readHttpErrorBody } from "../shared/http-utils";
import { asNonEmptyString, asNumber, isRecord } from "../shared/json-utils";
import { bindAbortSignal } from "../shared/process-utils";
import {
  buildBackgroundMessageText,
  buildBackgroundPromptEnvelope,
} from "../shared/prompt-envelope";
import { iterateSseFrames } from "../shared/stream-utils";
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

export function extractOpenResponsesOutputText(
  resp: Record<string, unknown>,
): string | undefined {
  if (typeof resp.output_text === "string" && resp.output_text.length > 0) {
    return resp.output_text;
  }
  if (!Array.isArray(resp.output)) return undefined;
  const chunks: string[] = [];
  for (const item of resp.output) {
    if (!isRecord(item)) continue;
    if (Array.isArray(item.content)) {
      for (const part of item.content) {
        if (isRecord(part) && typeof part.text === "string") {
          chunks.push(part.text);
        }
      }
    } else if (typeof item.text === "string") {
      chunks.push(item.text);
    }
  }
  return chunks.length > 0 ? chunks.join("") : undefined;
}

export function emitOpenResponsesUsage(
  rawUsage: unknown,
  model: string | undefined,
  ts: number,
  onEvent: (e: BgAgentEvent) => void,
): void {
  if (!isRecord(rawUsage)) return;
  const inputTokens =
    asNumber(rawUsage.input_tokens) ?? asNumber(rawUsage.prompt_tokens);
  const outputTokens =
    asNumber(rawUsage.output_tokens) ?? asNumber(rawUsage.completion_tokens);
  const cachedTokens =
    asNumber(rawUsage.cached_tokens) ??
    (isRecord(rawUsage.input_tokens_details)
      ? asNumber(rawUsage.input_tokens_details.cached_tokens)
      : undefined);
  const reasoningTokens =
    asNumber(rawUsage.reasoning_tokens) ??
    (isRecord(rawUsage.output_tokens_details)
      ? asNumber(rawUsage.output_tokens_details.reasoning_tokens)
      : undefined);

  if (
    inputTokens === undefined &&
    outputTokens === undefined &&
    cachedTokens === undefined &&
    reasoningTokens === undefined
  ) {
    return;
  }

  onEvent({
    type: "usage",
    inputTokens,
    outputTokens,
    cachedTokens,
    reasoningTokens,
    model,
    ts,
  });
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
    return {
      ok: false,
      status: "offline",
      capabilities: { ...OPENCLAW_HTTP_CAPABILITIES },
      error: `Unable to reach OpenClaw HTTP endpoint: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (healthRes.status === 401 || healthRes.status === 403) {
    return {
      ok: false,
      status: "needs_auth",
      capabilities: { ...OPENCLAW_HTTP_CAPABILITIES },
      authInstructions:
        "OpenClaw HTTP endpoint rejected Bearer token. Verify gateway.auth.token or hooks.token.",
      error: `HTTP ${healthRes.status}: ${await readHttpErrorBody(healthRes)}`,
    };
  }

  const contentType = healthRes.headers.get("content-type") ?? "";
  if (contentType.includes("text/html")) {
    return {
      ok: false,
      status: "error",
      capabilities: { ...OPENCLAW_HTTP_CAPABILITIES },
      error:
        "Endpoint returned HTML (Control UI fallback) instead of OpenClaw Gateway API.",
    };
  }

  if (!healthRes.ok) {
    return {
      ok: false,
      status: "error",
      capabilities: { ...OPENCLAW_HTTP_CAPABILITIES },
      error: `OpenClaw health check failed (HTTP ${healthRes.status}): ${await readHttpErrorBody(healthRes)}`,
    };
  }

  const capabilities: DriverCapabilities = { ...OPENCLAW_HTTP_CAPABILITIES };
  if (resolved.mode === "http_responses") {
    try {
      const modelsUrl = buildOpenClawHttpEndpointUrl(
        resolved.url,
        "/v1/models",
      );
      const modelsRes = await fetchFn(modelsUrl, { method: "GET", headers });
      if (modelsRes.status === 401 || modelsRes.status === 403) {
        return {
          ok: false,
          status: "needs_auth",
          capabilities,
          authInstructions:
            "OpenClaw /v1/models rejected Bearer token. Verify gateway.auth.token.",
          error: `HTTP ${modelsRes.status}: ${await readHttpErrorBody(modelsRes)}`,
        };
      }
      if (modelsRes.ok) {
        const parsed: unknown = await modelsRes.json();
        if (isRecord(parsed) && Array.isArray(parsed.data)) {
          const models = parsed.data
            .filter(isRecord)
            .map((m) => asNonEmptyString(m.id))
            .filter((id): id is string => Boolean(id))
            .map((id) => ({ id, label: id }));
          if (models.length > 0) {
            capabilities.models = models;
          }
        }
      }
    } catch {
      // Non-fatal if /v1/models isn't exposed.
    }
  }

  return {
    ok: true,
    status: "online",
    capabilities,
  };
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
  const fetchFn = ctx.fetchFn ?? fetch;
  const url = buildOpenClawHttpEndpointUrl(resolved.url, "/hooks/agent");

  const res = await fetchFn(url, {
    method: "POST",
    headers: buildOpenClawHttpHeaders(ctx, {
      "Content-Type": "application/json",
      Accept: "application/json",
      "Idempotency-Key": input.idempotencyKey,
    }),
    body: JSON.stringify({
      message: buildBackgroundMessageText(input),
      name: input.bot?.name ? `SupaBots (${input.bot.name})` : "SupaBots",
      agentId,
      sessionKey,
      wakeMode: "now",
      deliver: false,
    }),
    signal: input.signal,
  });

  if (!res.ok) {
    const detail = await readHttpErrorBody(res);
    throw new OpenClawDriverError(
      `OpenClaw POST /hooks/agent failed (HTTP ${res.status}): ${detail}`,
      { status: res.status },
    );
  }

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
    // Empty 202 body is valid
  }

  const now = Date.now();
  onEvent?.({
    type: "session.bound",
    externalSessionId: sessionKey,
    externalRunId,
    model: input.model,
    ts: now,
  });
  onEvent?.({
    type: "status",
    status: "running",
    ts: now,
  });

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

  let externalRunId = input.runId;
  activeHttpRuns.set(externalRunId, {
    connectionId: ctx.connectionId,
    controller: runAbort,
  });

  try {
    const body: Record<string, unknown> = {
      model: input.model || "openclaw",
      input: input.prompt,
      instructions: buildBackgroundPromptEnvelope(input),
      stream: true,
    };
    if (input.externalSessionId?.startsWith("resp_")) {
      body.previous_response_id = input.externalSessionId;
    }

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

    // If /v1/responses isn't enabled on the gateway, fall back cleanly to /hooks/agent.
    if (res.status === 404 || res.status === 405) {
      activeHttpRuns.delete(externalRunId);
      return await triggerOpenClawHookAgent(ctx, input, onEvent);
    }

    if (!res.ok) {
      const detail = await readHttpErrorBody(res);
      throw new OpenClawDriverError(
        `OpenClaw POST /v1/responses failed (HTTP ${res.status}): ${detail}`,
        { status: res.status },
      );
    }

    const contentType = res.headers.get("content-type") ?? "";
    if (!contentType.includes("text/event-stream") || !res.body) {
      const parsed: unknown = await res.json();
      const obj = isRecord(parsed) ? parsed : {};
      externalRunId = asNonEmptyString(obj.id) ?? externalRunId;
      const now = Date.now();
      onEvent({
        type: "session.bound",
        externalSessionId: sessionKey,
        externalRunId,
        model: asNonEmptyString(obj.model) ?? input.model,
        ts: now,
      });
      const outputText = extractOpenResponsesOutputText(obj);
      if (outputText) {
        onEvent({
          type: "text.delta",
          channel: "output",
          delta: outputText,
          ts: now,
        });
      }
      emitOpenResponsesUsage(
        obj.usage,
        asNonEmptyString(obj.model),
        now,
        onEvent,
      );
      onEvent({
        type: "run.terminal",
        outcome: obj.status === "failed" ? "failed" : "completed",
        summary: outputText,
        error:
          obj.status === "failed"
            ? isRecord(obj.error)
              ? (asNonEmptyString(obj.error.message) ??
                "OpenClaw response failed")
              : "OpenClaw response failed"
            : undefined,
        ts: now,
      });
      return {
        externalSessionId: sessionKey,
        externalRunId,
        attachRequired: false,
      };
    }

    let boundEmitted = false;
    let terminalEmitted = false;
    let accumulatedText = "";
    let lastCursor: string | undefined;

    for await (const frame of iterateSseFrames(res.body, runAbort.signal)) {
      const rawData = frame.data.trim();
      if (!rawData) continue;
      if (rawData === "[DONE]") {
        if (!terminalEmitted) {
          onEvent({
            type: "run.terminal",
            outcome: "completed",
            summary: accumulatedText || undefined,
            ts: Date.now(),
          });
          terminalEmitted = true;
        }
        break;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(rawData);
      } catch {
        continue;
      }
      if (!isRecord(parsed)) continue;

      const eventType = asNonEmptyString(parsed.type) ?? frame.event ?? "";
      const ts = Date.now();
      if (frame.id && frame.id !== lastCursor) {
        lastCursor = frame.id;
        onEvent({ type: "cursor", cursor: lastCursor, ts });
      }

      if (eventType === "response.created") {
        const resp = isRecord(parsed.response) ? parsed.response : parsed;
        const respId = asNonEmptyString(resp.id);
        if (respId && respId !== externalRunId) {
          activeHttpRuns.delete(externalRunId);
          externalRunId = respId;
          activeHttpRuns.set(externalRunId, {
            connectionId: ctx.connectionId,
            controller: runAbort,
          });
        }
        if (!boundEmitted) {
          boundEmitted = true;
          onEvent({
            type: "session.bound",
            externalSessionId: sessionKey,
            externalRunId,
            model: asNonEmptyString(resp.model) ?? input.model,
            ts,
          });
          onEvent({ type: "status", status: "running", ts });
        }
        continue;
      }

      if (!boundEmitted) {
        boundEmitted = true;
        onEvent({
          type: "session.bound",
          externalSessionId: sessionKey,
          externalRunId,
          model: input.model,
          ts,
        });
        onEvent({ type: "status", status: "running", ts });
      }

      if (eventType === "response.output_text.delta") {
        const delta = typeof parsed.delta === "string" ? parsed.delta : "";
        if (delta) {
          accumulatedText += delta;
          onEvent({ type: "text.delta", channel: "output", delta, ts });
        }
        continue;
      }

      if (
        eventType === "response.reasoning_summary_text.delta" ||
        eventType === "response.reasoning.delta"
      ) {
        const delta = typeof parsed.delta === "string" ? parsed.delta : "";
        if (delta) {
          onEvent({ type: "text.delta", channel: "thought", delta, ts });
        }
        continue;
      }

      if (eventType === "response.output_item.added") {
        const item = isRecord(parsed.item) ? parsed.item : undefined;
        if (item && item.type === "function_call") {
          onEvent({
            type: "tool.activity",
            callId:
              asNonEmptyString(item.call_id) ??
              asNonEmptyString(item.id) ??
              "tool",
            name: asNonEmptyString(item.name) ?? "tool",
            phase: "started",
            ts,
          });
        }
        continue;
      }

      if (eventType === "response.output_item.done") {
        const item = isRecord(parsed.item) ? parsed.item : undefined;
        if (item && item.type === "function_call") {
          onEvent({
            type: "tool.activity",
            callId:
              asNonEmptyString(item.call_id) ??
              asNonEmptyString(item.id) ??
              "tool",
            name: asNonEmptyString(item.name) ?? "tool",
            phase: "completed",
            output: asNonEmptyString(item.arguments),
            ts,
          });
        }
        continue;
      }

      if (eventType === "response.completed") {
        const resp = isRecord(parsed.response) ? parsed.response : parsed;
        const respId = asNonEmptyString(resp.id);
        if (respId) externalRunId = respId;
        const summary =
          extractOpenResponsesOutputText(resp) || accumulatedText || undefined;
        emitOpenResponsesUsage(
          resp.usage,
          asNonEmptyString(resp.model),
          ts,
          onEvent,
        );
        onEvent({
          type: "run.terminal",
          outcome: "completed",
          summary,
          ts,
        });
        terminalEmitted = true;
        break;
      }

      if (eventType === "response.failed" || eventType === "error") {
        const resp = isRecord(parsed.response) ? parsed.response : parsed;
        const errObj = isRecord(resp.error) ? resp.error : parsed;
        const errMsg =
          asNonEmptyString(errObj.message) ??
          asNonEmptyString(parsed.error) ??
          "OpenClaw response failed";
        onEvent({
          type: "run.terminal",
          outcome: "failed",
          error: errMsg,
          ts,
        });
        terminalEmitted = true;
        break;
      }

      if (
        eventType === "response.cancelled" ||
        eventType === "response.incomplete"
      ) {
        onEvent({
          type: "run.terminal",
          outcome: "cancelled",
          summary: accumulatedText || undefined,
          ts,
        });
        terminalEmitted = true;
        break;
      }
    }

    if (!terminalEmitted) {
      if (runAbort.signal.aborted) {
        onEvent({
          type: "run.terminal",
          outcome: "cancelled",
          ts: Date.now(),
        });
      } else {
        onEvent({
          type: "run.terminal",
          outcome: "completed",
          summary: accumulatedText || undefined,
          ts: Date.now(),
        });
      }
    }

    return {
      externalSessionId: sessionKey,
      externalRunId,
      watchCursor: lastCursor,
      attachRequired: false,
    };
  } finally {
    cleanupParentAbort();
    activeHttpRuns.delete(externalRunId);
  }
}

export async function steerOpenClawHttp(
  ctx: DriverConnectionContext,
  resolved: { mode: "http_responses" | "http_hooks"; url: URL },
  agentId: string,
  ref: { externalSessionId: string; externalRunId: string },
  instruction: string,
): Promise<void> {
  const fetchFn = ctx.fetchFn ?? fetch;
  if (resolved.mode === "http_hooks") {
    const url = buildOpenClawHttpEndpointUrl(resolved.url, "/hooks/agent");
    const res = await fetchFn(url, {
      method: "POST",
      headers: buildOpenClawHttpHeaders(ctx, {
        "Content-Type": "application/json",
        "Idempotency-Key": `steer_${ref.externalRunId}_${Date.now()}`,
      }),
      body: JSON.stringify({
        message: instruction,
        name: "SupaBots",
        agentId,
        sessionKey: ref.externalSessionId,
        wakeMode: "now",
        deliver: false,
      }),
    });
    if (!res.ok) {
      throw new OpenClawDriverError(
        `OpenClaw HTTP hook steer failed (HTTP ${res.status}): ${await readHttpErrorBody(res)}`,
        { status: res.status },
      );
    }
    return;
  }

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
