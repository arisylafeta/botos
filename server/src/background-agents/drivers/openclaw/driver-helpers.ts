import {
  sanitizeCustomHeaders,
  sleepWithAbort,
  WS_RESERVED_HTTP_HEADERS,
} from "../shared/http-utils";
import { errorMessage } from "../shared/json-utils";
import { bindAbortSignal } from "../shared/process-utils";
import type {
  BgAgentEvent,
  DriverConnectionContext,
  DriverProbeResult,
} from "../types";
import type { OpenClawDeviceIdentity, OpenClawDriverOptions } from "./crypto";
import * as ocCrypto from "./crypto";
import {
  defaultCreateWebSocket,
  type HandshakeOutcome,
  handleOpenClawWsEvent,
  OpenClawWsClient,
  type OpenClawWsWatchState,
  recoverOpenClawViaChatHistory,
} from "./ws-client";

export class OpenClawDriverState {
  readonly rpcTimeoutMs: number;
  readonly reconnectDelayMs: number;
  readonly maxReconnectAttempts: number;
  readonly ephemeralIdentities = new Map<string, OpenClawDeviceIdentity>();
  readonly cachedDeviceTokens = new Map<string, string>();
  readonly liveClients = new Map<string, OpenClawWsClient>();
  readonly activeHttpRuns = new Map<
    string,
    { connectionId: string; controller: AbortController }
  >();

  constructor(opts?: OpenClawDriverOptions) {
    this.rpcTimeoutMs = opts?.rpcTimeoutMs ?? 15_000;
    this.reconnectDelayMs = opts?.reconnectDelayMs ?? 200;
    this.maxReconnectAttempts = opts?.maxReconnectAttempts ?? 4;
  }
}

function resolveDeviceIdentity(
  state: OpenClawDriverState,
  ctx: DriverConnectionContext,
): OpenClawDeviceIdentity {
  const pem = ctx.secrets?.devicePrivateKeyPem?.trim();
  if (pem) return ocCrypto.deriveOpenClawDeviceIdentity(pem);
  const existing = state.ephemeralIdentities.get(ctx.connectionId);
  if (existing) return existing;
  const created = ocCrypto.generateOpenClawDeviceIdentity();
  state.ephemeralIdentities.set(ctx.connectionId, created);
  return created;
}

function deleteLiveClientIfSame(
  state: OpenClawDriverState,
  connectionId: string,
  client: OpenClawWsClient,
): void {
  if (state.liveClients.get(connectionId) === client) {
    state.liveClients.delete(connectionId);
  }
}

export async function openOpenClawWsClient(
  state: OpenClawDriverState,
  ctx: DriverConnectionContext,
  wsUrl: string,
  signal?: AbortSignal,
): Promise<{ client: OpenClawWsClient; outcome: HandshakeOutcome }> {
  const identity = resolveDeviceIdentity(state, ctx);
  const deviceToken =
    ctx.secrets?.deviceToken?.trim() ||
    state.cachedDeviceTokens.get(ctx.connectionId) ||
    undefined;
  const authToken = ctx.secrets?.outboundToken?.trim() || deviceToken || "";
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
    timeoutMs: state.rpcTimeoutMs,
    signal,
  });
  if (outcome.ok && outcome.deviceToken) {
    state.cachedDeviceTokens.set(ctx.connectionId, outcome.deviceToken);
  }
  return { client, outcome };
}

export async function getOrConnectOpenClawLiveWs(
  state: OpenClawDriverState,
  ctx: DriverConnectionContext,
  wsUrl: string,
  signal?: AbortSignal,
): Promise<{ client: OpenClawWsClient; reused: boolean }> {
  const existing = state.liveClients.get(ctx.connectionId);
  if (existing?.isOpen) return { client: existing, reused: true };
  if (existing) {
    existing.close();
    state.liveClients.delete(ctx.connectionId);
  }

  const { client, outcome } = await openOpenClawWsClient(
    state,
    ctx,
    wsUrl,
    signal,
  );
  if (!outcome.ok) {
    client.close();
    if (outcome.kind === "pending_pairing") {
      const reqId = outcome.pairingRequestId ?? outcome.deviceId;
      throw new ocCrypto.OpenClawDriverError(
        ocCrypto.buildOpenClawPairingInstructions(outcome.deviceId, reqId),
        { code: "pending_pairing", pairingRequestId: reqId },
      );
    }
    throw new ocCrypto.OpenClawDriverError(outcome.error, {
      code: outcome.kind,
    });
  }

  state.liveClients.set(ctx.connectionId, client);
  client.onClose(() => deleteLiveClientIfSame(state, ctx.connectionId, client));
  return { client, reused: false };
}

export async function runOpenClawWsRpc(
  state: OpenClawDriverState,
  ctx: DriverConnectionContext,
  wsUrl: string,
  closeReason: string,
  method: string,
  params: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const existing = state.liveClients.get(ctx.connectionId);
  let temporaryClient: OpenClawWsClient | undefined;
  let client: OpenClawWsClient;

  if (existing?.isOpen) {
    client = existing;
  } else {
    const opened = await openOpenClawWsClient(state, ctx, wsUrl);
    if (!opened.outcome.ok) {
      opened.client.close();
      throw new ocCrypto.OpenClawDriverError(opened.outcome.error, {
        code: opened.outcome.kind,
        pairingRequestId: opened.outcome.pairingRequestId,
      });
    }
    client = opened.client;
    temporaryClient = opened.client;
  }

  try {
    return await client.request(method, params, state.rpcTimeoutMs);
  } finally {
    temporaryClient?.close(1000, closeReason);
  }
}

export async function probeOpenClawWs(
  state: OpenClawDriverState,
  ctx: DriverConnectionContext,
  wsUrl: string,
): Promise<DriverProbeResult> {
  const capabilities = { ...ocCrypto.OPENCLAW_WS_CAPABILITIES };
  let client: OpenClawWsClient | undefined;
  try {
    const opened = await openOpenClawWsClient(state, ctx, wsUrl);
    client = opened.client;
    const { outcome } = opened;
    if (!outcome.ok) {
      if (outcome.kind === "pending_pairing") {
        const reqId = outcome.pairingRequestId ?? outcome.deviceId;
        return {
          ok: false,
          status: "pending_pairing",
          capabilities,
          pairingRequestId: reqId,
          authInstructions: ocCrypto.buildOpenClawPairingInstructions(
            outcome.deviceId,
            reqId,
          ),
          error: outcome.error,
        };
      }
      return {
        ok: false,
        status: outcome.kind,
        capabilities,
        error: outcome.error,
      };
    }
    return {
      ok: true,
      status: "online",
      version: outcome.serverVersion,
      capabilities,
    };
  } catch (err) {
    return {
      ok: false,
      status: "offline",
      capabilities,
      error: errorMessage(err),
    };
  } finally {
    client?.close(1000, "probe complete");
  }
}

export async function reattachOpenClawWsWatch(
  state: OpenClawDriverState,
  ctx: DriverConnectionContext,
  wsUrl: string,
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
  const watchState: OpenClawWsWatchState = {
    externalSessionId: ref.externalSessionId,
    externalRunId: ref.externalRunId,
    lastCursor: ref.cursor,
    accumulatedText: "",
    terminalEmitted: false,
    consecutiveReconnects: 0,
    toolSeq: 0,
  };

  while (!signal.aborted && !watchState.terminalEmitted) {
    let client: OpenClawWsClient;
    let reused: boolean;
    try {
      const connected = await getOrConnectOpenClawLiveWs(
        state,
        ctx,
        wsUrl,
        signal,
      );
      client = connected.client;
      reused = connected.reused;
    } catch (err) {
      if (signal.aborted) return;
      watchState.consecutiveReconnects += 1;
      if (watchState.consecutiveReconnects > state.maxReconnectAttempts) {
        throw err;
      }
      await sleepWithAbort(
        state.reconnectDelayMs * watchState.consecutiveReconnects,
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
        const claimed = handleOpenClawWsEvent(watchState, frame, onEvent);
        if (watchState.terminalEmitted) notifyEnded?.();
        return claimed;
      });
      const unsubClose = client.onClose(() => notifyEnded?.());
      const cleanupAbort = bindAbortSignal(signal, () => notifyEnded?.());

      try {
        for (const frame of client.drainRunBuffer(
          ref.externalRunId,
          ref.externalSessionId,
        )) {
          handleOpenClawWsEvent(watchState, frame, onEvent);
          if (watchState.terminalEmitted) break;
        }
        if (!watchState.terminalEmitted && !reused) {
          await recoverOpenClawViaChatHistory(
            client,
            watchState,
            state.rpcTimeoutMs,
            onEvent,
          );
        }
        if (!watchState.terminalEmitted && !signal.aborted) {
          await waitEnded;
        }
      } finally {
        unsubscribe();
        unsubClose();
        cleanupAbort();
      }
    } finally {
      client.decrementWatchers();
      if (
        (watchState.terminalEmitted || signal.aborted) &&
        client.watcherCount === 0 &&
        !client.hasBufferedRuns()
      ) {
        client.close(1000, "watch complete");
        deleteLiveClientIfSame(state, ctx.connectionId, client);
      }
    }

    if (watchState.terminalEmitted || signal.aborted) return;

    // Socket closed mid-run; reconnect and recover via chat.history.
    watchState.consecutiveReconnects += 1;
    if (watchState.consecutiveReconnects > state.maxReconnectAttempts) {
      throw new ocCrypto.OpenClawDriverError(
        `OpenClaw WebSocket disconnected before run ${ref.externalRunId} settled.`,
        { code: "ws_disconnected" },
      );
    }
    await sleepWithAbort(state.reconnectDelayMs, signal);
  }
}

export function disposeOpenClawConnection(
  state: OpenClawDriverState,
  connectionId: string,
): void {
  const client = state.liveClients.get(connectionId);
  if (client) {
    client.close(1000, "disposed");
    state.liveClients.delete(connectionId);
  }
  for (const [runId, active] of state.activeHttpRuns.entries()) {
    if (active.connectionId === connectionId) {
      active.controller.abort();
      state.activeHttpRuns.delete(runId);
    }
  }
  state.cachedDeviceTokens.delete(connectionId);
  state.ephemeralIdentities.delete(connectionId);
}
