import {
  A2aAuthError,
  buildA2aTaskParams,
  type CachedA2aEndpoint,
  discoverA2aEndpoint,
  sendA2aRpcCall,
} from "./a2a/rpc";
import { startA2aRun, watchA2aTask } from "./a2a/stream";
import {
  A2aCrossOriginError,
  type A2aDialect,
  buildA2aMessageParams,
  defaultA2aCapabilities,
  type NormalizedA2aFrame,
  normalizeA2aPayload,
} from "./a2a-normalizer";
import { AbortControllerRegistry } from "./shared/http-utils";
import { errorMessage } from "./shared/json-utils";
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

export class A2aDriver implements BackgroundAgentDriver {
  readonly id = "a2a_http" as const;
  private readonly discovered = new Map<string, CachedA2aEndpoint>();
  private readonly activeWatches = new AbortControllerRegistry();

  async probe(ctx: DriverConnectionContext): Promise<DriverProbeResult> {
    this.discovered.delete(ctx.connectionId);
    try {
      const endpoint = await discoverA2aEndpoint(ctx, this.discovered);
      return {
        ok: true,
        status: "online",
        version: endpoint.card.version ?? endpoint.dialect,
        capabilities: defaultA2aCapabilities(endpoint.card),
      };
    } catch (error) {
      const status =
        error instanceof A2aAuthError &&
        (error.httpStatus === 401 || error.httpStatus === 403)
          ? "needs_auth"
          : error instanceof A2aCrossOriginError
            ? "error"
            : "offline";
      return {
        ok: false,
        status,
        capabilities: defaultA2aCapabilities(),
        error: errorMessage(error),
      };
    }
  }

  async startOrResumeRun(
    ctx: DriverConnectionContext,
    input: DriverStartInput,
    onEvent: (e: BgAgentEvent) => void,
  ): Promise<DriverRunHandle> {
    return startA2aRun(
      ctx,
      input,
      onEvent,
      this.discovered,
      this.activeWatches,
    );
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
    return watchA2aTask(
      ctx,
      ref,
      onEvent,
      signal,
      this.discovered,
      this.activeWatches,
    );
  }

  async steerRun(
    ctx: DriverConnectionContext,
    ref: { externalSessionId: string; externalRunId: string },
    instruction: string,
  ): Promise<void> {
    const endpoint = await discoverA2aEndpoint(ctx, this.discovered);
    const method = endpoint.dialect === "1.0" ? "SendMessage" : "message/send";
    const params = buildA2aMessageParams(endpoint.dialect, instruction, {
      contextId: ref.externalSessionId,
      taskId: ref.externalRunId,
    });
    await sendA2aRpcCall(ctx, endpoint, method, params);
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
    const endpoint = await discoverA2aEndpoint(ctx, this.discovered);
    const method = endpoint.dialect === "1.0" ? "CancelTask" : "tasks/cancel";
    await sendA2aRpcCall(
      ctx,
      endpoint,
      method,
      buildA2aTaskParams(endpoint.dialect, ref.externalRunId),
    );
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
    return normalizeA2aPayload(parsed, Date.now()).events;
  }

  async disposeConnection(connectionId: string): Promise<void> {
    this.discovered.delete(connectionId);
    this.activeWatches.disposeConnection(connectionId);
  }
}

export function createA2aDriver(): A2aDriver {
  return new A2aDriver();
}
