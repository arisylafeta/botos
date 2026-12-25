import {
  buildOpenClawHooksConfigSnippet,
  buildOpenClawMcpSnippet,
  buildOpenClawPairingInstructions,
  buildOpenClawSessionKey,
  buildOpenClawV3SigningPayload,
  deriveOpenClawDeviceIdentity,
  generateOpenClawDeviceIdentity,
  mapPermissionReplyToOpenClawDecision,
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
  resolveOpenClawTransportMode,
  signOpenClawV3Challenge,
  validateOpenClawAgentId,
} from "./openclaw/crypto";
import {
  probeOpenClawHttp,
  runOpenClawHttpResponses,
  steerOpenClawHttp,
  triggerOpenClawHookAgent,
} from "./openclaw/http-transport";
import {
  defaultCreateWebSocket,
  type HandshakeOutcome,
  handleOpenClawWsEvent,
  OpenClawWsClient,
  type OpenClawWsWatchState,
  recoverOpenClawViaChatHistory,
  type WebSocketLike,
} from "./openclaw/ws-client";
import {
  sanitizeCustomHeaders,
  sleepWithAbort,
  WS_RESERVED_HTTP_HEADERS,
} from "./shared/http-utils";
import { asNonEmptyString } from "./shared/json-utils";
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
  type WebSocketLike,
};

export class OpenClawGatewayDriver implements BackgroundAgentDriver {
  readonly id = "openclaw_gateway" as const;

  private readonly rpcTimeoutMs: number;
  private readonly reconnectDelayMs: number;
  private readonly maxReconnectAttempts: number;

  /** Per-connection generated identity when `secrets.devicePrivateKeyPem` isn't supplied yet. */
  private readonly ephemeralIdentities = new Map<
    string,
    OpenClawDeviceIdentity
  >();
  /** Per-connection cached deviceToken received from `hello-ok`. */
  private readonly cachedDeviceTokens = new Map<string, string>();
  /** Live WS clients reused across startOrResumeRun -> reattachWatch / control RPCs. */
  private readonly liveClients = new Map<string, OpenClawWsClient>();
  /** Active HTTP /v1/responses AbortControllers keyed by externalRunId for cancelRun & disposeConnection. */
  private readonly activeHttpRuns = new Map<
    string,
    { connectionId: string; controller: AbortController }
  >();

  constructor(opts?: OpenClawDriverOptions) {
    this.rpcTimeoutMs = opts?.rpcTimeoutMs ?? 15_000;
    this.reconnectDelayMs = opts?.reconnectDelayMs ?? 200;
    this.maxReconnectAttempts = opts?.maxReconnectAttempts ?? 4;
  }

  /** Returns the deviceToken cached from the most recent `hello-ok` handshake, if any. */
  getCachedDeviceToken(connectionId: string): string | undefined {
    return this.cachedDeviceTokens.get(connectionId);
  }

  private resolveDeviceIdentity(
    ctx: DriverConnectionContext,
  ): OpenClawDeviceIdentity {
    const pem = ctx.secrets?.devicePrivateKeyPem?.trim();
    if (pem) {
      return deriveOpenClawDeviceIdentity(pem);
    }
    const existing = this.ephemeralIdentities.get(ctx.connectionId);
    if (existing) {
      return existing;
    }
    const created = generateOpenClawDeviceIdentity();
    this.ephemeralIdentities.set(ctx.connectionId, created);
    return created;
  }

  private resolveWsAuthTokens(ctx: DriverConnectionContext): {
    authToken: string;
    deviceToken?: string;
  } {
    const deviceToken =
      ctx.secrets?.deviceToken?.trim() ||
      this.cachedDeviceTokens.get(ctx.connectionId) ||
      undefined;
    const outboundToken = ctx.secrets?.outboundToken?.trim() || "";
    const authToken = outboundToken || deviceToken || "";
    return { authToken, deviceToken };
  }

  private async openWsClient(
    ctx: DriverConnectionContext,
    wsUrl: string,
    signal?: AbortSignal,
  ): Promise<{ client: OpenClawWsClient; outcome: HandshakeOutcome }> {
    const identity = this.resolveDeviceIdentity(ctx);
    const { authToken, deviceToken } = this.resolveWsAuthTokens(ctx);
    const wsFactory = ctx.createWebSocket ?? defaultCreateWebSocket;
    const customHeaders = ctx.remoteConfig?.customHeaders
      ? sanitizeCustomHeaders(
          ctx.remoteConfig.customHeaders,
          WS_RESERVED_HTTP_HEADERS,
        )
      : undefined;
    const socket = await wsFactory(
      wsUrl,
      customHeaders && Object.keys(customHeaders).length > 0
        ? customHeaders
        : undefined,
    );
    const client = new OpenClawWsClient(socket);
    const outcome = await client.handshake({
      identity,
      authToken,
      deviceToken,
      timeoutMs: this.rpcTimeoutMs,
      signal,
    });
    if (outcome.ok && outcome.deviceToken) {
      this.cachedDeviceTokens.set(ctx.connectionId, outcome.deviceToken);
    }
    return { client, outcome };
  }

  private async getOrConnectLiveWs(
    ctx: DriverConnectionContext,
    wsUrl: string,
    signal?: AbortSignal,
  ): Promise<{ client: OpenClawWsClient; reused: boolean }> {
    const existing = this.liveClients.get(ctx.connectionId);
    if (existing?.isOpen) {
      return { client: existing, reused: true };
    }
    if (existing) {
      existing.close();
      this.liveClients.delete(ctx.connectionId);
    }

    const { client, outcome } = await this.openWsClient(ctx, wsUrl, signal);
    if (!outcome.ok) {
      client.close();
      if (outcome.kind === "pending_pairing") {
        throw new OpenClawDriverError(
          buildOpenClawPairingInstructions(
            outcome.deviceId,
            outcome.pairingRequestId ?? outcome.deviceId,
          ),
          {
            code: "pending_pairing",
            pairingRequestId: outcome.pairingRequestId ?? outcome.deviceId,
          },
        );
      }
      throw new OpenClawDriverError(outcome.error, { code: outcome.kind });
    }

    this.liveClients.set(ctx.connectionId, client);
    client.onClose(() => {
      if (this.liveClients.get(ctx.connectionId) === client) {
        this.liveClients.delete(ctx.connectionId);
      }
    });
    return { client, reused: false };
  }

  private async withWsClient<T>(
    ctx: DriverConnectionContext,
    wsUrl: string,
    closeReason: string,
    fn: (client: OpenClawWsClient) => Promise<T>,
  ): Promise<T> {
    const existing = this.liveClients.get(ctx.connectionId);
    let temporaryClient: OpenClawWsClient | undefined;
    let client: OpenClawWsClient;

    if (existing?.isOpen) {
      client = existing;
    } else {
      const opened = await this.openWsClient(ctx, wsUrl);
      if (!opened.outcome.ok) {
        opened.client.close();
        throw new OpenClawDriverError(opened.outcome.error, {
          code: opened.outcome.kind,
          pairingRequestId: opened.outcome.pairingRequestId,
        });
      }
      client = opened.client;
      temporaryClient = opened.client;
    }

    try {
      return await fn(client);
    } finally {
      temporaryClient?.close(1000, closeReason);
    }
  }

  async probe(ctx: DriverConnectionContext): Promise<DriverProbeResult> {
    let resolved: ReturnType<typeof resolveOpenClawTransportMode>;
    try {
      resolved = resolveOpenClawTransportMode(ctx);
    } catch (err) {
      return {
        ok: false,
        status: "error",
        capabilities: { ...OPENCLAW_WS_CAPABILITIES },
        error: err instanceof Error ? err.message : String(err),
      };
    }

    if (resolved.mode === "ws") {
      let client: OpenClawWsClient | undefined;
      try {
        const opened = await this.openWsClient(ctx, resolved.url.toString());
        client = opened.client;
        const { outcome } = opened;
        if (!outcome.ok) {
          if (outcome.kind === "pending_pairing") {
            const reqId = outcome.pairingRequestId ?? outcome.deviceId;
            return {
              ok: false,
              status: "pending_pairing",
              capabilities: { ...OPENCLAW_WS_CAPABILITIES },
              pairingRequestId: reqId,
              authInstructions: buildOpenClawPairingInstructions(
                outcome.deviceId,
                reqId,
              ),
              error: outcome.error,
            };
          }
          return {
            ok: false,
            status: outcome.kind,
            capabilities: { ...OPENCLAW_WS_CAPABILITIES },
            error: outcome.error,
          };
        }
        return {
          ok: true,
          status: "online",
          version: outcome.serverVersion,
          capabilities: { ...OPENCLAW_WS_CAPABILITIES },
        };
      } catch (err) {
        return {
          ok: false,
          status: "offline",
          capabilities: { ...OPENCLAW_WS_CAPABILITIES },
          error: err instanceof Error ? err.message : String(err),
        };
      } finally {
        client?.close(1000, "probe complete");
      }
    }

    return probeOpenClawHttp(ctx, { mode: resolved.mode, url: resolved.url });
  }

  async startOrResumeRun(
    ctx: DriverConnectionContext,
    input: DriverStartInput,
    onEvent: (e: BgAgentEvent) => void,
  ): Promise<DriverRunHandle> {
    const resolved = resolveOpenClawTransportMode(ctx);
    const agentId = validateOpenClawAgentId(ctx.remoteConfig?.agentId);
    const sessionKey =
      input.externalSessionId?.trim() ||
      buildOpenClawSessionKey(input.sessionId, input.bot?.id);

    if (resolved.mode === "ws") {
      const { client } = await this.getOrConnectLiveWs(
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
        this.rpcTimeoutMs,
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
      onEvent({
        type: "status",
        status: "running",
        ts: now,
      });

      return {
        externalSessionId: sessionKey,
        externalRunId,
        attachRequired: true,
      };
    }

    if (resolved.mode === "http_hooks") {
      return this.triggerHookAgent(ctx, input, onEvent);
    }

    return runOpenClawHttpResponses(
      ctx,
      resolved.url,
      agentId,
      sessionKey,
      input,
      onEvent,
      this.activeHttpRuns,
    );
  }

  /**
   * Zero-pairing async fire-and-forget dispatch via `POST /hooks/agent`.
   * Sends deterministic `sessionKey: "supabots:..."` (requires
   * `hooks.allowRequestSessionKey: true` and `allowedSessionKeyPrefixes: ["supabots:"]`).
   */
  async triggerHookAgent(
    ctx: DriverConnectionContext,
    input: DriverStartInput,
    onEvent?: (e: BgAgentEvent) => void,
  ): Promise<DriverRunHandle> {
    return triggerOpenClawHookAgent(ctx, input, onEvent);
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
    const resolved = resolveOpenClawTransportMode(ctx);
    if (resolved.mode !== "ws") {
      // HTTP modes are single-stream or push-only; nothing to reattach.
      return;
    }

    const state: OpenClawWsWatchState = {
      externalSessionId: ref.externalSessionId,
      externalRunId: ref.externalRunId,
      lastCursor: ref.cursor,
      accumulatedText: "",
      terminalEmitted: false,
      consecutiveReconnects: 0,
      toolSeq: 0,
    };

    while (!signal.aborted && !state.terminalEmitted) {
      let client: OpenClawWsClient;
      let reused: boolean;
      try {
        const connected = await this.getOrConnectLiveWs(
          ctx,
          resolved.url.toString(),
          signal,
        );
        client = connected.client;
        reused = connected.reused;
      } catch (err) {
        if (signal.aborted) return;
        state.consecutiveReconnects += 1;
        if (state.consecutiveReconnects > this.maxReconnectAttempts) {
          throw err;
        }
        await sleepWithAbort(
          this.reconnectDelayMs * state.consecutiveReconnects,
          signal,
        );
        continue;
      }

      client.incrementWatchers();
      try {
        // Subscribe BEFORE draining buffer or querying chat.history so no frame slips through.
        let notifyEnded: (() => void) | undefined;
        const waitEnded = new Promise<void>((resolve) => {
          notifyEnded = resolve;
        });

        const unsubscribe = client.subscribe((frame) => {
          const claimed = handleOpenClawWsEvent(state, frame, onEvent);
          if (state.terminalEmitted) {
            notifyEnded?.();
          }
          return claimed;
        });
        const unsubClose = client.onClose(() => {
          notifyEnded?.();
        });
        const onAbort = () => {
          notifyEnded?.();
        };
        signal.addEventListener("abort", onAbort, { once: true });

        try {
          const buffered = client.drainRunBuffer(
            ref.externalRunId,
            ref.externalSessionId,
          );
          for (const frame of buffered) {
            handleOpenClawWsEvent(state, frame, onEvent);
            if (state.terminalEmitted) break;
          }

          if (!state.terminalEmitted && !reused) {
            await recoverOpenClawViaChatHistory(
              client,
              state,
              this.rpcTimeoutMs,
              onEvent,
            );
          }

          if (!state.terminalEmitted && !signal.aborted) {
            await waitEnded;
          }
        } finally {
          unsubscribe();
          unsubClose();
          signal.removeEventListener("abort", onAbort);
        }
      } finally {
        client.decrementWatchers();
        if (
          (state.terminalEmitted || signal.aborted) &&
          client.watcherCount === 0 &&
          !client.hasBufferedRuns()
        ) {
          client.close(1000, "watch complete");
          if (this.liveClients.get(ctx.connectionId) === client) {
            this.liveClients.delete(ctx.connectionId);
          }
        }
      }

      if (state.terminalEmitted || signal.aborted) return;

      // Socket closed mid-run; reconnect and recover via chat.history.
      state.consecutiveReconnects += 1;
      if (state.consecutiveReconnects > this.maxReconnectAttempts) {
        throw new OpenClawDriverError(
          `OpenClaw WebSocket disconnected before run ${ref.externalRunId} settled.`,
          { code: "ws_disconnected" },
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
    const resolved = resolveOpenClawTransportMode(ctx);
    const agentId = validateOpenClawAgentId(ctx.remoteConfig?.agentId);

    if (resolved.mode === "ws") {
      await this.withWsClient(
        ctx,
        resolved.url.toString(),
        "steer complete",
        async (client) => {
          await client.request(
            "chat.send",
            {
              sessionKey: ref.externalSessionId,
              message: instruction,
              idempotencyKey: `steer_${ref.externalRunId}_${Date.now()}`,
              agentId,
              options: { stream: true },
            },
            this.rpcTimeoutMs,
          );
        },
      );
      return;
    }

    await steerOpenClawHttp(
      ctx,
      { mode: resolved.mode, url: resolved.url },
      agentId,
      ref,
      instruction,
    );
  }

  async resolvePermission(
    ctx: DriverConnectionContext,
    _ref: { externalSessionId: string; externalRunId: string },
    requestId: string,
    reply: PermissionReply,
  ): Promise<void> {
    const resolved = resolveOpenClawTransportMode(ctx);
    if (resolved.mode !== "ws") {
      throw new OpenClawDriverError(
        "Interactive exec.approval.resolve requires OpenClaw Gateway WebSocket mode.",
        { code: "unsupported_in_http_mode" },
      );
    }

    const decision = mapPermissionReplyToOpenClawDecision(reply);
    await this.withWsClient(
      ctx,
      resolved.url.toString(),
      "approval resolved",
      async (client) => {
        await client.request(
          "exec.approval.resolve",
          {
            id: requestId,
            decision,
          },
          this.rpcTimeoutMs,
        );
      },
    );
  }

  async cancelRun(
    ctx: DriverConnectionContext,
    ref: { externalSessionId: string; externalRunId: string },
  ): Promise<void> {
    const resolved = resolveOpenClawTransportMode(ctx);
    if (resolved.mode !== "ws") {
      const active = this.activeHttpRuns.get(ref.externalRunId);
      active?.controller.abort();
      this.activeHttpRuns.delete(ref.externalRunId);
      return;
    }

    await this.withWsClient(
      ctx,
      resolved.url.toString(),
      "cancel complete",
      async (client) => {
        await client.request(
          "chat.abort",
          {
            sessionKey: ref.externalSessionId,
            runId: ref.externalRunId,
          },
          this.rpcTimeoutMs,
        );
      },
    );
  }

  async disposeConnection(connectionId: string): Promise<void> {
    const client = this.liveClients.get(connectionId);
    if (client) {
      client.close(1000, "disposed");
      this.liveClients.delete(connectionId);
    }
    for (const [runId, active] of this.activeHttpRuns.entries()) {
      if (active.connectionId === connectionId) {
        active.controller.abort();
        this.activeHttpRuns.delete(runId);
      }
    }
    this.cachedDeviceTokens.delete(connectionId);
    this.ephemeralIdentities.delete(connectionId);
  }
}

export function createOpenClawGatewayDriver(
  opts?: OpenClawDriverOptions,
): OpenClawGatewayDriver {
  return new OpenClawGatewayDriver(opts);
}
