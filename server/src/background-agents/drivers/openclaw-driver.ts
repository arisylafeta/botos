import type { OpenClawDriverOptions } from "./openclaw/crypto";
import * as ocCrypto from "./openclaw/crypto";
import * as ocHelpers from "./openclaw/driver-helpers";
import * as ocHttp from "./openclaw/http-transport";
import { asNonEmptyString, errorMessage } from "./shared/json-utils";
import { buildBackgroundMessageText } from "./shared/prompt-envelope";
import type {
  BackgroundAgentDriver,
  BgAgentEvent,
  DriverConnectionContext,
  DriverProbeResult,
  DriverRunHandle,
  DriverStartInput,
  PermissionReply,
} from "./types";

export {
  buildOpenClawHooksConfigSnippet,
  buildOpenClawMcpSnippet,
  buildOpenClawSessionKey,
  buildOpenClawV3SigningPayload,
  deriveOpenClawDeviceIdentity,
  generateOpenClawDeviceIdentity,
  OPENCLAW_CLIENT_ID,
  OPENCLAW_CLIENT_MODE,
  OPENCLAW_CLIENT_VERSION,
  OPENCLAW_DEVICE_FAMILY,
  OPENCLAW_HTTP_CAPABILITIES,
  OPENCLAW_PLATFORM,
  OPENCLAW_ROLE,
  OPENCLAW_SCOPES,
  OPENCLAW_WS_CAPABILITIES,
  type OpenClawDeviceIdentity,
  OpenClawDriverError,
  type OpenClawDriverOptions,
  type OpenClawV3SignatureInput,
  signOpenClawV3Challenge,
} from "./openclaw/crypto";
export type { WebSocketLike } from "./openclaw/ws-client";

type ExternalRunRef = { externalSessionId: string; externalRunId: string };

export class OpenClawGatewayDriver implements BackgroundAgentDriver {
  readonly id = "openclaw_gateway" as const;
  private readonly state: ocHelpers.OpenClawDriverState;

  constructor(opts?: OpenClawDriverOptions) {
    this.state = new ocHelpers.OpenClawDriverState(opts);
  }

  /** Returns the deviceToken cached from the most recent `hello-ok` handshake, if any. */
  getCachedDeviceToken(connectionId: string): string | undefined {
    return this.state.cachedDeviceTokens.get(connectionId);
  }

  async probe(ctx: DriverConnectionContext): Promise<DriverProbeResult> {
    let resolved: ReturnType<typeof ocCrypto.resolveOpenClawTransportMode>;
    try {
      resolved = ocCrypto.resolveOpenClawTransportMode(ctx);
    } catch (err) {
      return {
        ok: false,
        status: "error",
        capabilities: { ...ocCrypto.OPENCLAW_WS_CAPABILITIES },
        error: errorMessage(err),
      };
    }

    if (resolved.mode === "ws") {
      return ocHelpers.probeOpenClawWs(
        this.state,
        ctx,
        resolved.url.toString(),
      );
    }
    return ocHttp.probeOpenClawHttp(ctx, {
      mode: resolved.mode,
      url: resolved.url,
    });
  }

  async startOrResumeRun(
    ctx: DriverConnectionContext,
    input: DriverStartInput,
    onEvent: (e: BgAgentEvent) => void,
  ): Promise<DriverRunHandle> {
    const resolved = ocCrypto.resolveOpenClawTransportMode(ctx);
    const agentId = ocCrypto.validateOpenClawAgentId(ctx.remoteConfig?.agentId);
    const sessionKey =
      input.externalSessionId?.trim() ||
      ocCrypto.buildOpenClawSessionKey(input.sessionId, input.bot?.id);

    if (resolved.mode === "ws") {
      const { client } = await ocHelpers.getOrConnectOpenClawLiveWs(
        this.state,
        ctx,
        resolved.url.toString(),
        input.signal,
      );
      const response = await client.request(
        "chat.send",
        {
          sessionKey,
          message: buildBackgroundMessageText(input),
          idempotencyKey: input.idempotencyKey,
          agentId,
          ...(input.model ? { model: input.model } : {}),
          options: { stream: true },
        },
        this.state.rpcTimeoutMs,
      );

      const externalRunId =
        asNonEmptyString(response.runId) ??
        asNonEmptyString(response.id) ??
        input.runId;
      client.startBufferingRun(externalRunId);

      const now = Date.now();
      onEvent({
        type: "session.bound",
        externalSessionId: sessionKey,
        externalRunId,
        model: input.model,
        ts: now,
      });
      onEvent({ type: "status", status: "running", ts: now });

      return {
        externalSessionId: sessionKey,
        externalRunId,
        attachRequired: true,
      };
    }

    if (resolved.mode === "http_hooks") {
      return this.triggerHookAgent(ctx, input, onEvent);
    }

    return ocHttp.runOpenClawHttpResponses(
      ctx,
      resolved.url,
      agentId,
      sessionKey,
      input,
      onEvent,
      this.state.activeHttpRuns,
    );
  }

  /** Zero-pairing async fire-and-forget dispatch via `POST /hooks/agent`. */
  async triggerHookAgent(
    ctx: DriverConnectionContext,
    input: DriverStartInput,
    onEvent?: (e: BgAgentEvent) => void,
  ): Promise<DriverRunHandle> {
    return ocHttp.triggerOpenClawHookAgent(ctx, input, onEvent);
  }

  async reattachWatch(
    ctx: DriverConnectionContext,
    ref: ExternalRunRef & {
      sessionId: string;
      runId: string;
      cursor?: string;
    },
    onEvent: (e: BgAgentEvent) => void,
    signal: AbortSignal,
  ): Promise<void> {
    const resolved = ocCrypto.resolveOpenClawTransportMode(ctx);
    if (resolved.mode !== "ws") return;
    await ocHelpers.reattachOpenClawWsWatch(
      this.state,
      ctx,
      resolved.url.toString(),
      ref,
      onEvent,
      signal,
    );
  }

  async steerRun(
    ctx: DriverConnectionContext,
    ref: ExternalRunRef,
    instruction: string,
    _mode?: "auto" | "steer" | "follow_up",
  ): Promise<void> {
    const resolved = ocCrypto.resolveOpenClawTransportMode(ctx);
    const agentId = ocCrypto.validateOpenClawAgentId(ctx.remoteConfig?.agentId);

    if (resolved.mode === "ws") {
      await ocHelpers.runOpenClawWsRpc(
        this.state,
        ctx,
        resolved.url.toString(),
        "steer complete",
        "chat.send",
        {
          sessionKey: ref.externalSessionId,
          message: instruction,
          idempotencyKey: `steer_${ref.externalRunId}_${Date.now()}`,
          agentId,
          options: { stream: true },
        },
      );
      return;
    }

    await ocHttp.steerOpenClawHttp(
      ctx,
      { mode: resolved.mode, url: resolved.url },
      agentId,
      ref,
      instruction,
    );
  }

  async resolvePermission(
    ctx: DriverConnectionContext,
    _ref: ExternalRunRef,
    requestId: string,
    reply: PermissionReply,
  ): Promise<void> {
    const resolved = ocCrypto.resolveOpenClawTransportMode(ctx);
    if (resolved.mode !== "ws") {
      throw new ocCrypto.OpenClawDriverError(
        "Interactive exec.approval.resolve requires OpenClaw Gateway WebSocket mode.",
        { code: "unsupported_in_http_mode" },
      );
    }

    await ocHelpers.runOpenClawWsRpc(
      this.state,
      ctx,
      resolved.url.toString(),
      "approval resolved",
      "exec.approval.resolve",
      {
        id: requestId,
        decision: ocCrypto.mapPermissionReplyToOpenClawDecision(reply),
      },
    );
  }

  async cancelRun(
    ctx: DriverConnectionContext,
    ref: ExternalRunRef,
  ): Promise<void> {
    const resolved = ocCrypto.resolveOpenClawTransportMode(ctx);
    if (resolved.mode !== "ws") {
      const active = this.state.activeHttpRuns.get(ref.externalRunId);
      active?.controller.abort();
      this.state.activeHttpRuns.delete(ref.externalRunId);
      return;
    }

    await ocHelpers.runOpenClawWsRpc(
      this.state,
      ctx,
      resolved.url.toString(),
      "cancel complete",
      "chat.abort",
      { sessionKey: ref.externalSessionId, runId: ref.externalRunId },
    );
  }

  async disposeConnection(connectionId: string): Promise<void> {
    ocHelpers.disposeOpenClawConnection(this.state, connectionId);
  }
}

export function createOpenClawGatewayDriver(
  opts?: OpenClawDriverOptions,
): OpenClawGatewayDriver {
  return new OpenClawGatewayDriver(opts);
}
