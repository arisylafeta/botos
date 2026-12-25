import { asNonEmptyString, asNumber, isRecord } from "../shared/json-utils";
import type { BgAgentEvent } from "../types";
import {
  extractOpenClawMessageText,
  OPENCLAW_CLIENT_ID,
  OPENCLAW_CLIENT_MODE,
  OPENCLAW_CLIENT_VERSION,
  OPENCLAW_DEVICE_FAMILY,
  OPENCLAW_PLATFORM,
  OPENCLAW_ROLE,
  OPENCLAW_SCOPES,
  type OpenClawDeviceIdentity,
  OpenClawDriverError,
  signOpenClawV3Challenge,
  stringifyCompact,
} from "./crypto";
import { emitOpenResponsesUsage } from "./http-transport";

/**
 * Minimal typed WebSocket contract satisfied by Bun's global `WebSocket` and
 * injected SSRF-hardened WebSocket factories without unsafe type assertions.
 */
export interface WebSocketLike {
  readonly readyState: number;
  onmessage: ((event: MessageEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

interface BunWebSocketInit {
  headers?: Record<string, string>;
}

/**
 * Opens a Bun WebSocket with optional upgrade headers via typed `Reflect.construct`.
 */
export function defaultCreateWebSocket(
  url: string,
  headers?: Record<string, string>,
): WebSocketLike {
  if (headers && Object.keys(headers).length > 0) {
    const init: BunWebSocketInit = { headers };
    return Reflect.construct(WebSocket, [url, init]) as WebSocketLike;
  }
  return new WebSocket(url);
}

export interface WsEventFrame {
  event: string;
  payload: Record<string, unknown>;
}

export interface HandshakeResult {
  ok: true;
  deviceId: string;
  deviceToken?: string;
  serverVersion?: string;
  pairingRequestId?: undefined;
}

export interface HandshakePairingFailure {
  ok: false;
  kind: "pending_pairing" | "needs_auth" | "offline" | "error";
  deviceId: string;
  pairingRequestId?: string;
  error: string;
}

export type HandshakeOutcome = HandshakeResult | HandshakePairingFailure;

function parsePairingRequestId(reason: string): string | undefined {
  if (!reason) return undefined;
  try {
    const parsed: unknown = JSON.parse(reason);
    if (isRecord(parsed)) {
      const id =
        asNonEmptyString(parsed.requestId) ??
        asNonEmptyString(parsed.pairingRequestId) ??
        (isRecord(parsed.details)
          ? asNonEmptyString(parsed.details.requestId)
          : undefined);
      if (id) return id;
    }
  } catch {
    // Not JSON
  }
  const match =
    reason.match(/request[_-]?id[=:\s]+([a-zA-Z0-9._-]+)/i) ??
    reason.match(/approve\s+([a-zA-Z0-9._-]+)/i);
  return match?.[1];
}

function isAuthOnlyFailure(code?: string, reason?: string): boolean {
  const combined = `${code ?? ""} ${reason ?? ""}`.toLowerCase();
  if (combined.includes("pair")) return false;
  return (
    combined.includes("unauthorized") ||
    combined.includes("invalid_token") ||
    combined.includes("invalid token") ||
    combined.includes("auth_failed") ||
    combined.includes("bad token") ||
    combined.includes("forbidden")
  );
}

/**
 * Full-duplex OpenClaw Gateway WebSocket RPC client with V3 Ed25519 challenge-response.
 */
export class OpenClawWsClient {
  private readonly socket: WebSocketLike;
  private readonly pending = new Map<
    string,
    {
      resolve: (payload: Record<string, unknown>) => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  private readonly eventListeners = new Set<(frame: WsEventFrame) => boolean>();
  private readonly closeListeners = new Set<
    (code: number, reason: string) => void
  >();
  private reqCounter = 0;
  private closed = false;
  private closeNotified = false;
  private ready = false;
  private activeWatchers = 0;
  private readonly unclaimedEvents: WsEventFrame[] = [];
  private readonly trackedRunIds = new Set<string>();

  constructor(socket: WebSocketLike) {
    this.socket = socket;
  }

  get isOpen(): boolean {
    return (
      !this.closed && this.ready && this.socket.readyState === WebSocket.OPEN
    );
  }

  incrementWatchers(): void {
    this.activeWatchers += 1;
  }

  decrementWatchers(): void {
    this.activeWatchers = Math.max(0, this.activeWatchers - 1);
  }

  get watcherCount(): number {
    return this.activeWatchers;
  }

  startBufferingRun(runId: string): void {
    this.trackedRunIds.add(runId);
  }

  drainRunBuffer(runId: string, sessionKey: string): WsEventFrame[] {
    this.trackedRunIds.delete(runId);
    if (this.unclaimedEvents.length === 0) return [];
    const matched: WsEventFrame[] = [];
    const remaining: WsEventFrame[] = [];
    for (const frame of this.unclaimedEvents) {
      const fRunId = asNonEmptyString(frame.payload.runId);
      const fSessionKey = asNonEmptyString(frame.payload.sessionKey);
      const runMatches = !fRunId || fRunId === runId;
      const sessionMatches = !fSessionKey || fSessionKey === sessionKey;
      if (runMatches && sessionMatches) {
        matched.push(frame);
      } else {
        remaining.push(frame);
      }
    }
    this.unclaimedEvents.length = 0;
    this.unclaimedEvents.push(...remaining);
    return matched;
  }

  hasBufferedRuns(): boolean {
    return this.trackedRunIds.size > 0 || this.unclaimedEvents.length > 0;
  }

  subscribe(listener: (frame: WsEventFrame) => boolean): () => void {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  onClose(listener: (code: number, reason: string) => void): () => void {
    this.closeListeners.add(listener);
    return () => {
      this.closeListeners.delete(listener);
    };
  }

  async handshake(opts: {
    identity: OpenClawDeviceIdentity;
    authToken: string;
    deviceToken?: string;
    timeoutMs: number;
    signal?: AbortSignal;
  }): Promise<HandshakeOutcome> {
    return new Promise<HandshakeOutcome>((resolve) => {
      let settled = false;
      let connectReqId: string | null = null;
      let observedPairRequestId: string | undefined;
      let observedErrorCode: string | undefined;
      let observedErrorMessage: string | undefined;

      const finish = (outcome: HandshakeOutcome) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        opts.signal?.removeEventListener("abort", onAbort);
        if (outcome.ok) {
          this.ready = true;
        }
        resolve(outcome);
      };

      const onAbort = () => {
        this.close(1000, "aborted");
        finish({
          ok: false,
          kind: "error",
          deviceId: opts.identity.deviceId,
          error: "OpenClaw Gateway handshake aborted.",
        });
      };

      const timer = setTimeout(() => {
        this.close(1000, "handshake timeout");
        finish({
          ok: false,
          kind: "offline",
          deviceId: opts.identity.deviceId,
          error:
            "Timed out waiting for OpenClaw Gateway connect.challenge / hello-ok.",
        });
      }, opts.timeoutMs);

      if (opts.signal) {
        if (opts.signal.aborted) {
          onAbort();
          return;
        }
        opts.signal.addEventListener("abort", onAbort, { once: true });
      }

      this.socket.onmessage = (msgEvent) => {
        const raw =
          typeof msgEvent.data === "string"
            ? msgEvent.data
            : msgEvent.data instanceof ArrayBuffer
              ? new TextDecoder().decode(msgEvent.data)
              : String(msgEvent.data);

        let frame: unknown;
        try {
          frame = JSON.parse(raw);
        } catch {
          return;
        }
        if (!isRecord(frame)) return;
        const type = asNonEmptyString(frame.type);

        if (type === "event") {
          const eventName = asNonEmptyString(frame.event) ?? "";
          const payload = isRecord(frame.payload) ? frame.payload : {};

          if (eventName === "connect.challenge" && !settled && !connectReqId) {
            const nonce = asNonEmptyString(payload.nonce);
            const ts = asNumber(payload.ts);
            if (!nonce || ts === undefined) {
              finish({
                ok: false,
                kind: "error",
                deviceId: opts.identity.deviceId,
                error:
                  "OpenClaw connect.challenge missing nonce or numeric ts.",
              });
              return;
            }
            const { signature } = signOpenClawV3Challenge(opts.identity, {
              signedAt: ts,
              token: opts.authToken,
              nonce,
            });
            connectReqId = `req_${++this.reqCounter}`;
            const authPayload: Record<string, string> = {};
            if (opts.authToken) authPayload.token = opts.authToken;
            if (opts.deviceToken) authPayload.deviceToken = opts.deviceToken;

            this.sendRaw({
              type: "req",
              id: connectReqId,
              method: "connect",
              params: {
                minProtocol: 3,
                maxProtocol: 3,
                client: {
                  id: OPENCLAW_CLIENT_ID,
                  version: OPENCLAW_CLIENT_VERSION,
                  platform: OPENCLAW_PLATFORM,
                  deviceFamily: OPENCLAW_DEVICE_FAMILY,
                  mode: OPENCLAW_CLIENT_MODE,
                },
                role: OPENCLAW_ROLE,
                scopes: [...OPENCLAW_SCOPES],
                auth: authPayload,
                device: {
                  id: opts.identity.deviceId,
                  publicKey: opts.identity.publicKeyBase64Url,
                  signature,
                  signedAt: ts,
                  nonce,
                },
              },
            });
            return;
          }

          if (
            eventName === "node.pair.requested" ||
            eventName === "device.pair.requested"
          ) {
            observedPairRequestId =
              asNonEmptyString(payload.requestId) ??
              asNonEmptyString(payload.id) ??
              observedPairRequestId;
            return;
          }

          const eventFrame: WsEventFrame = { event: eventName, payload };
          const frameRunId = asNonEmptyString(payload.runId);
          const isTrackedPendingRun = Boolean(
            frameRunId && this.trackedRunIds.has(frameRunId),
          );
          let claimed = false;
          for (const listener of this.eventListeners) {
            if (listener(eventFrame)) {
              claimed = true;
            }
          }
          if (isTrackedPendingRun || !claimed) {
            if (this.unclaimedEvents.length >= 256) {
              this.unclaimedEvents.shift();
            }
            this.unclaimedEvents.push(eventFrame);
          }
          return;
        }

        if (type === "res") {
          const id = asNonEmptyString(frame.id);
          if (!settled && id && id === connectReqId) {
            if (frame.ok === true) {
              const payload = isRecord(frame.payload) ? frame.payload : {};
              const authObj = isRecord(payload.auth) ? payload.auth : {};
              const serverObj = isRecord(payload.server) ? payload.server : {};
              finish({
                ok: true,
                deviceId: opts.identity.deviceId,
                deviceToken: asNonEmptyString(authObj.deviceToken),
                serverVersion:
                  asNonEmptyString(serverObj.version) ??
                  asNonEmptyString(payload.version),
              });
              return;
            }
            const errObj = isRecord(frame.error) ? frame.error : {};
            observedErrorCode = asNonEmptyString(errObj.code);
            observedErrorMessage =
              asNonEmptyString(errObj.message) ??
              (typeof frame.error === "string" ? frame.error : undefined);
            const errDetails = isRecord(errObj.details) ? errObj.details : {};
            observedPairRequestId =
              asNonEmptyString(errDetails.requestId) ??
              asNonEmptyString(errObj.requestId) ??
              observedPairRequestId;

            if (isAuthOnlyFailure(observedErrorCode, observedErrorMessage)) {
              finish({
                ok: false,
                kind: "needs_auth",
                deviceId: opts.identity.deviceId,
                error:
                  observedErrorMessage ??
                  "OpenClaw Gateway rejected authentication token.",
              });
              return;
            }
            const combined =
              `${observedErrorCode ?? ""} ${observedErrorMessage ?? ""}`.toLowerCase();
            if (combined.includes("pair") || observedPairRequestId) {
              finish({
                ok: false,
                kind: "pending_pairing",
                deviceId: opts.identity.deviceId,
                pairingRequestId:
                  observedPairRequestId ?? opts.identity.deviceId,
                error:
                  observedErrorMessage ??
                  "OpenClaw Gateway requires device pairing.",
              });
              return;
            }
            finish({
              ok: false,
              kind: "error",
              deviceId: opts.identity.deviceId,
              error:
                observedErrorMessage ??
                `OpenClaw connect failed (${observedErrorCode ?? "unknown"}).`,
            });
            return;
          }

          if (id) {
            const waiter = this.pending.get(id);
            if (waiter) {
              this.pending.delete(id);
              clearTimeout(waiter.timer);
              if (frame.ok === true) {
                waiter.resolve(isRecord(frame.payload) ? frame.payload : {});
              } else {
                const errObj = isRecord(frame.error) ? frame.error : {};
                const msg =
                  asNonEmptyString(errObj.message) ??
                  (typeof frame.error === "string"
                    ? frame.error
                    : "OpenClaw RPC error");
                waiter.reject(
                  new OpenClawDriverError(msg, {
                    code: asNonEmptyString(errObj.code),
                  }),
                );
              }
            }
          }
        }
      };

      this.socket.onerror = () => {
        // Wait for onclose to carry code 1008 or finalize offline.
      };

      this.socket.onclose = (closeEvent) => {
        this.closed = true;
        this.ready = false;
        const code = closeEvent.code;
        const reason = closeEvent.reason ?? "";

        if (!settled) {
          if (code === 1008) {
            if (
              isAuthOnlyFailure(
                observedErrorCode,
                reason || observedErrorMessage,
              )
            ) {
              finish({
                ok: false,
                kind: "needs_auth",
                deviceId: opts.identity.deviceId,
                error:
                  reason ||
                  observedErrorMessage ||
                  "OpenClaw Gateway closed connection (1008): authentication failed.",
              });
            } else {
              const reqId =
                observedPairRequestId ??
                parsePairingRequestId(reason) ??
                opts.identity.deviceId;
              finish({
                ok: false,
                kind: "pending_pairing",
                deviceId: opts.identity.deviceId,
                pairingRequestId: reqId,
                error:
                  reason ||
                  observedErrorMessage ||
                  "OpenClaw Gateway requires device pairing (WS 1008).",
              });
            }
          } else {
            finish({
              ok: false,
              kind: "offline",
              deviceId: opts.identity.deviceId,
              error: `OpenClaw WebSocket closed before handshake completed (code ${code}${reason ? `: ${reason}` : ""}).`,
            });
          }
        }

        this.finalizeClose(code, reason);
      };
    });
  }

  private finalizeClose(code: number, reason: string): void {
    this.closed = true;
    this.ready = false;

    for (const [id, waiter] of this.pending.entries()) {
      clearTimeout(waiter.timer);
      waiter.reject(
        new OpenClawDriverError(
          `OpenClaw WebSocket closed (code ${code}${reason ? `: ${reason}` : ""}) while waiting for ${id}.`,
          { code: "ws_closed" },
        ),
      );
    }
    this.pending.clear();
    this.unclaimedEvents.length = 0;
    this.trackedRunIds.clear();

    if (!this.closeNotified) {
      this.closeNotified = true;
      const listeners = [...this.closeListeners];
      this.closeListeners.clear();
      this.eventListeners.clear();
      for (const listener of listeners) {
        listener(code, reason);
      }
    }
  }

  request(
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<Record<string, unknown>> {
    if (!this.isOpen) {
      return Promise.reject(
        new OpenClawDriverError("OpenClaw WebSocket is not connected.", {
          code: "ws_not_open",
        }),
      );
    }
    const id = `req_${++this.reqCounter}`;
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new OpenClawDriverError(
            `OpenClaw RPC "${method}" timed out after ${timeoutMs}ms.`,
            { code: "rpc_timeout" },
          ),
        );
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.sendRaw({ type: "req", id, method, params });
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  close(code = 1000, reason = ""): void {
    const alreadyClosed = this.closed;
    this.closed = true;
    this.ready = false;
    if (!alreadyClosed) {
      try {
        this.socket.close(code, reason);
      } catch {
        // Ignore already-closed socket errors
      }
    }
    this.finalizeClose(code, reason);
  }

  private sendRaw(frame: Record<string, unknown>): void {
    this.socket.send(JSON.stringify(frame));
  }
}

export interface OpenClawWsWatchState {
  externalSessionId: string;
  externalRunId: string;
  lastCursor?: string;
  accumulatedText: string;
  terminalEmitted: boolean;
  consecutiveReconnects: number;
  toolSeq: number;
}

export function advanceOpenClawCursor(
  state: OpenClawWsWatchState,
  candidate: string | undefined,
  ts: number,
  onEvent: (e: BgAgentEvent) => void,
): void {
  if (candidate && candidate !== state.lastCursor) {
    state.lastCursor = candidate;
    onEvent({ type: "cursor", cursor: state.lastCursor, ts });
  }
}

export function handleOpenClawWsEvent(
  state: OpenClawWsWatchState,
  frame: WsEventFrame,
  onEvent: (e: BgAgentEvent) => void,
): boolean {
  const { event, payload } = frame;
  const frameRunId = asNonEmptyString(payload.runId);
  const frameSessionKey = asNonEmptyString(payload.sessionKey);

  if (frameRunId && frameRunId !== state.externalRunId) return false;
  if (frameSessionKey && frameSessionKey !== state.externalSessionId) {
    return false;
  }

  if (
    event !== "chat" &&
    event !== "agent" &&
    event !== "exec.approval" &&
    event !== "exec.approval.requested" &&
    event !== "exec.approval.request"
  ) {
    return false;
  }

  state.consecutiveReconnects = 0;

  const ts = asNumber(payload.ts) ?? Date.now();
  const cursorCandidate =
    payload.seq !== undefined && payload.seq !== null
      ? String(payload.seq)
      : payload.ts !== undefined && payload.ts !== null
        ? String(payload.ts)
        : asNonEmptyString(payload.id);
  advanceOpenClawCursor(state, cursorCandidate, ts, onEvent);

  if (event === "chat") {
    const chatState = (
      asNonEmptyString(payload.state) ??
      asNonEmptyString(payload.kind) ??
      asNonEmptyString(payload.status) ??
      ""
    ).toLowerCase();

    if (chatState === "delta") {
      const delta =
        (typeof payload.delta === "string" ? payload.delta : undefined) ??
        (typeof payload.text === "string" ? payload.text : undefined) ??
        extractOpenClawMessageText(payload.message) ??
        "";
      if (delta) {
        state.accumulatedText += delta;
        onEvent({ type: "text.delta", channel: "output", delta, ts });
      }
      return true;
    }

    if (chatState === "final" || chatState === "completed") {
      const finalText =
        (typeof payload.text === "string" ? payload.text : undefined) ??
        extractOpenClawMessageText(payload.message) ??
        (state.accumulatedText || undefined);
      emitOpenResponsesUsage(
        payload.usage,
        asNonEmptyString(payload.model),
        ts,
        onEvent,
      );
      onEvent({
        type: "run.terminal",
        outcome: "completed",
        summary: finalText,
        ts,
      });
      state.terminalEmitted = true;
      return true;
    }

    if (chatState === "aborted" || chatState === "cancelled") {
      onEvent({
        type: "run.terminal",
        outcome: "cancelled",
        error:
          asNonEmptyString(payload.reason) ?? asNonEmptyString(payload.error),
        ts,
      });
      state.terminalEmitted = true;
      return true;
    }

    if (chatState === "error" || chatState === "failed") {
      onEvent({
        type: "run.terminal",
        outcome: "failed",
        error:
          asNonEmptyString(payload.errorMessage) ??
          asNonEmptyString(payload.error) ??
          "OpenClaw chat run failed",
        ts,
      });
      state.terminalEmitted = true;
      return true;
    }
    return true;
  }

  if (event === "agent") {
    const stream = (asNonEmptyString(payload.stream) ?? "").toLowerCase();
    const data = isRecord(payload.data) ? payload.data : payload;

    if (stream === "assistant") {
      const delta =
        (typeof data.delta === "string" ? data.delta : undefined) ??
        (typeof data.text === "string" ? data.text : undefined) ??
        "";
      if (delta) {
        state.accumulatedText += delta;
        onEvent({ type: "text.delta", channel: "output", delta, ts });
      }
      return true;
    }

    if (stream === "thinking" || stream === "reasoning") {
      const delta =
        (typeof data.delta === "string" ? data.delta : undefined) ??
        (typeof data.text === "string" ? data.text : undefined) ??
        "";
      if (delta) {
        onEvent({ type: "text.delta", channel: "thought", delta, ts });
      }
      return true;
    }

    if (stream === "tool") {
      const rawPhase = (
        asNonEmptyString(data.phase) ??
        asNonEmptyString(data.state) ??
        "started"
      ).toLowerCase();
      let phase: "started" | "updated" | "completed" | "failed";
      if (
        rawPhase === "start" ||
        rawPhase === "started" ||
        rawPhase === "call"
      ) {
        phase = "started";
      } else if (
        rawPhase === "update" ||
        rawPhase === "updated" ||
        rawPhase === "progress"
      ) {
        phase = "updated";
      } else if (rawPhase === "error" || rawPhase === "failed") {
        phase = "failed";
      } else {
        phase = "completed";
      }
      const callId =
        asNonEmptyString(data.toolCallId) ??
        asNonEmptyString(data.callId) ??
        asNonEmptyString(data.id) ??
        `openclaw-tool-${++state.toolSeq}`;
      const outputVal = data.output !== undefined ? data.output : data.result;
      onEvent({
        type: "tool.activity",
        callId,
        name:
          asNonEmptyString(data.name) ?? asNonEmptyString(data.tool) ?? "tool",
        kind: asNonEmptyString(data.kind),
        phase,
        input: data.args ?? data.input,
        output:
          outputVal !== undefined ? stringifyCompact(outputVal) : undefined,
        ts,
      });
      return true;
    }

    if (stream === "lifecycle") {
      const phase = (
        asNonEmptyString(data.phase) ??
        asNonEmptyString(payload.phase) ??
        ""
      ).toLowerCase();
      if (phase === "start" || phase === "started") {
        onEvent({ type: "status", status: "running", ts });
      } else if (phase === "error" || phase === "failed") {
        onEvent({
          type: "run.terminal",
          outcome: "failed",
          error:
            asNonEmptyString(data.error) ??
            asNonEmptyString(payload.error) ??
            "OpenClaw agent lifecycle error",
          ts,
        });
        state.terminalEmitted = true;
      } else if (phase === "aborted" || phase === "cancelled") {
        onEvent({
          type: "run.terminal",
          outcome: "cancelled",
          error: asNonEmptyString(data.reason) ?? asNonEmptyString(data.error),
          ts,
        });
        state.terminalEmitted = true;
      } else if (phase === "end" && data.terminal === true) {
        onEvent({
          type: "run.terminal",
          outcome: "completed",
          summary:
            asNonEmptyString(data.summary) ??
            asNonEmptyString(data.output) ??
            (state.accumulatedText || undefined),
          ts,
        });
        state.terminalEmitted = true;
      }
    }
    return true;
  }

  if (
    event === "exec.approval" ||
    event === "exec.approval.requested" ||
    event === "exec.approval.request"
  ) {
    const requestId =
      asNonEmptyString(payload.id) ??
      asNonEmptyString(payload.requestId) ??
      asNonEmptyString(payload.approvalId) ??
      `openclaw-approval-${++state.toolSeq}`;
    const command = asNonEmptyString(payload.command);
    const title =
      asNonEmptyString(payload.title) ??
      (command ? `Run command: ${command}` : "OpenClaw exec approval");
    onEvent({
      type: "status",
      status: "waiting_permission",
      label: title,
      ts,
    });
    onEvent({
      type: "permission.requested",
      requestId,
      toolName:
        asNonEmptyString(payload.toolName) ??
        asNonEmptyString(payload.tool) ??
        "exec",
      kind: "command",
      title,
      command,
      filePath:
        asNonEmptyString(payload.cwd) ?? asNonEmptyString(payload.filePath),
      rawInput: payload,
      options: [
        { id: "allow-once", label: "Allow once", kind: "allow_once" },
        { id: "allow-always", label: "Always allow", kind: "allow_always" },
        { id: "deny", label: "Deny", kind: "deny" },
      ],
      ts,
    });
    return true;
  }

  return false;
}

export async function recoverOpenClawViaChatHistory(
  client: OpenClawWsClient,
  state: OpenClawWsWatchState,
  rpcTimeoutMs: number,
  onEvent: (e: BgAgentEvent) => void,
): Promise<boolean> {
  const historyParams: Record<string, unknown> = {
    sessionKey: state.externalSessionId,
  };
  if (state.lastCursor) {
    historyParams.after = state.lastCursor;
  }
  let history: Record<string, unknown>;
  try {
    history = await client.request("chat.history", historyParams, rpcTimeoutMs);
  } catch {
    return false;
  }

  const rawItems = Array.isArray(history.messages)
    ? history.messages
    : Array.isArray(history.history)
      ? history.history
      : Array.isArray(history.items)
        ? history.items
        : [];

  const cursorNum = state.lastCursor ? Number(state.lastCursor) : Number.NaN;
  let matchedText: string | undefined;
  let matchedStatus: string | undefined;
  let matchedError: string | undefined;
  let matchedTs = Date.now();

  for (const entry of rawItems) {
    if (!isRecord(entry)) continue;
    const role = asNonEmptyString(entry.role)?.toLowerCase();
    if (role && role !== "assistant") continue;

    const entryRunId = asNonEmptyString(entry.runId);
    const entryTs = asNumber(entry.ts) ?? asNumber(entry.timestamp);
    const isMatchingRun = entryRunId === state.externalRunId;
    const isNewerThanCursor =
      !entryRunId &&
      !Number.isNaN(cursorNum) &&
      entryTs !== undefined &&
      entryTs > cursorNum;
    const isLatestWithoutCursor = !entryRunId && !state.lastCursor;

    if (!isMatchingRun && !isNewerThanCursor && !isLatestWithoutCursor) {
      continue;
    }

    const text = extractOpenClawMessageText(entry);
    if (text) {
      matchedText = text;
    }
    matchedStatus =
      asNonEmptyString(entry.status) ??
      asNonEmptyString(entry.state) ??
      (entry.final === true ? "completed" : matchedStatus);
    matchedError = asNonEmptyString(entry.error) ?? matchedError;
    if (entryTs !== undefined) {
      matchedTs = entryTs;
      advanceOpenClawCursor(state, String(entryTs), entryTs, onEvent);
    }
  }

  const topStatus = asNonEmptyString(history.status)?.toLowerCase();
  const effectiveStatus = (matchedStatus ?? topStatus ?? "").toLowerCase();

  if (effectiveStatus === "failed" || effectiveStatus === "error") {
    onEvent({
      type: "run.terminal",
      outcome: "failed",
      error:
        matchedError ??
        asNonEmptyString(history.error) ??
        "OpenClaw run failed (recovered via chat.history)",
      summary: matchedText,
      ts: matchedTs,
    });
    state.terminalEmitted = true;
    return true;
  }

  if (effectiveStatus === "aborted" || effectiveStatus === "cancelled") {
    onEvent({
      type: "run.terminal",
      outcome: "cancelled",
      error: matchedError,
      summary: matchedText,
      ts: matchedTs,
    });
    state.terminalEmitted = true;
    return true;
  }

  if (
    matchedText &&
    (effectiveStatus === "" ||
      effectiveStatus === "completed" ||
      effectiveStatus === "final" ||
      effectiveStatus === "idle")
  ) {
    if (matchedText !== state.accumulatedText) {
      const delta = matchedText.startsWith(state.accumulatedText)
        ? matchedText.slice(state.accumulatedText.length)
        : matchedText;
      if (delta) {
        state.accumulatedText = matchedText;
        onEvent({
          type: "text.delta",
          channel: "output",
          delta,
          ts: matchedTs,
        });
      }
    }
    onEvent({
      type: "run.terminal",
      outcome: "completed",
      summary: matchedText,
      ts: matchedTs,
    });
    state.terminalEmitted = true;
    return true;
  }

  return false;
}
