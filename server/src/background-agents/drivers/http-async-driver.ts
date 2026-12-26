import {
  buildHttpAsyncAuthHeaders,
  getHttpAsyncBaseUrl,
  getHttpAsyncRemoteCfg,
  httpAsyncCapabilitiesFor,
  sendHttpAsyncAction,
  watchHttpAsyncRun,
} from "./http-async/transport";
import {
  joinHttpAsyncEndpointUrl,
  normalizeHttpAsyncWebhook,
  renderTemplateValue,
} from "./http-async-normalizer";
import {
  AbortControllerRegistry,
  readHttpErrorBody,
} from "./shared/http-utils";
import { errorMessage, getByPath, isRecord } from "./shared/json-utils";
import type {
  BackgroundAgentDriver,
  BgAgentEvent,
  DriverConnectionContext,
  DriverProbeResult,
  DriverRunHandle,
  DriverStartInput,
  PermissionReply,
} from "./types";

export type {
  HttpAsyncEndpointsConfig,
  HttpAsyncRemoteConfig,
} from "./http-async/transport";
export { getByPath, normalizeHttpAsyncWebhook };

export class HttpAsyncDriver implements BackgroundAgentDriver {
  readonly id = "http_async" as const;
  private readonly activeControllers = new AbortControllerRegistry();

  async probe(ctx: DriverConnectionContext): Promise<DriverProbeResult> {
    const remoteCfg = getHttpAsyncRemoteCfg(ctx);
    const capabilities = httpAsyncCapabilitiesFor(remoteCfg);
    const fail = (
      status: DriverProbeResult["status"],
      error: string,
    ): DriverProbeResult => ({ ok: false, status, capabilities, error });

    try {
      const baseUrl = getHttpAsyncBaseUrl(ctx);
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
        headers: buildHttpAsyncAuthHeaders(ctx, remoteCfg, {
          Accept: "application/json",
        }),
      });
      if (res.status === 401 || res.status === 403) {
        return fail("needs_auth", `Health probe rejected (${res.status})`);
      }
      if (!res.ok) return fail("offline", `Health probe HTTP ${res.status}`);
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
      return fail("offline", errorMessage(error));
    }
  }

  async startOrResumeRun(
    ctx: DriverConnectionContext,
    input: DriverStartInput,
    onEvent: (e: BgAgentEvent) => void,
  ): Promise<DriverRunHandle> {
    const baseUrl = getHttpAsyncBaseUrl(ctx);
    const remoteCfg = getHttpAsyncRemoteCfg(ctx);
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
      headers: buildHttpAsyncAuthHeaders(ctx, remoteCfg, {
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
    const externalRunId = String(
      (createSpec.runIdPath
        ? getByPath(data, createSpec.runIdPath)
        : undefined) ??
        data.id ??
        data.runId ??
        data.run_id ??
        input.runId,
    );
    const externalSessionId = String(
      (createSpec.sessionIdPath
        ? getByPath(data, createSpec.sessionIdPath)
        : undefined) ??
        data.sessionId ??
        data.session_id ??
        input.externalSessionId ??
        input.sessionId,
    );

    const ts = Date.now();
    onEvent({
      type: "session.bound",
      externalSessionId,
      externalRunId,
      ...(input.model ? { model: input.model } : {}),
      ts,
    });
    onEvent({ type: "status", status: "running", ts });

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
    return watchHttpAsyncRun(ctx, ref, onEvent, signal, this.activeControllers);
  }

  async steerRun(
    ctx: DriverConnectionContext,
    ref: { externalSessionId: string; externalRunId: string },
    instruction: string,
    mode: "auto" | "steer" | "follow_up" = "auto",
  ): Promise<void> {
    await sendHttpAsyncAction(ctx, {
      opName: "steerRun",
      spec: getHttpAsyncRemoteCfg(ctx).endpoints?.steerRun ?? {
        method: "POST",
        path: "/runs/{{runId}}/steer",
      },
      vars: {
        runId: ref.externalRunId,
        externalRunId: ref.externalRunId,
        sessionId: ref.externalSessionId,
        externalSessionId: ref.externalSessionId,
        prompt: instruction,
        instruction,
        mode,
      },
      defaultBody: { instruction, mode },
    });
  }

  async respondInput(
    ctx: DriverConnectionContext,
    ref: { externalSessionId: string; externalRunId: string },
    requestId: string,
    answer: string,
  ): Promise<void> {
    await sendHttpAsyncAction(ctx, {
      opName: "respondInput",
      spec: getHttpAsyncRemoteCfg(ctx).endpoints?.respondInput ?? {
        method: "POST",
        path: "/runs/{{runId}}/input",
      },
      vars: {
        runId: ref.externalRunId,
        sessionId: ref.externalSessionId,
        requestId,
        answer,
      },
      defaultBody: { requestId, answer },
    });
  }

  async resolvePermission(
    ctx: DriverConnectionContext,
    ref: { externalSessionId: string; externalRunId: string },
    requestId: string,
    reply: PermissionReply,
  ): Promise<void> {
    await sendHttpAsyncAction(ctx, {
      opName: "resolvePermission",
      spec: getHttpAsyncRemoteCfg(ctx).endpoints?.resolvePermission ?? {
        method: "POST",
        path: "/runs/{{runId}}/permission",
      },
      vars: {
        runId: ref.externalRunId,
        sessionId: ref.externalSessionId,
        requestId,
        decision: reply.decision,
        note: reply.note ?? "",
      },
      defaultBody: {
        requestId,
        decision: reply.decision,
        ...(reply.optionId ? { optionId: reply.optionId } : {}),
        ...(reply.note ? { note: reply.note } : {}),
      },
    });
  }

  async cancelRun(
    ctx: DriverConnectionContext,
    ref: { externalSessionId: string; externalRunId: string },
  ): Promise<void> {
    await sendHttpAsyncAction(ctx, {
      opName: "cancelRun",
      spec: getHttpAsyncRemoteCfg(ctx).endpoints?.cancelRun ?? {
        method: "POST",
        path: "/runs/{{runId}}/cancel",
      },
      vars: {
        runId: ref.externalRunId,
        externalRunId: ref.externalRunId,
        sessionId: ref.externalSessionId,
      },
      allowNotFound: true,
    });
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
