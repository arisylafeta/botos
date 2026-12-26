import {
  asNonEmptyString,
  asNumber,
  asString,
  isRecord,
  parseJsonObject,
} from "../shared/json-utils";
import { bindAbortSignal } from "../shared/process-utils";
import type { OpenClawDeviceIdentity } from "./crypto";
import * as ocCrypto from "./crypto";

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

/** Opens a Bun WebSocket with optional upgrade headers via typed `Reflect.construct`. */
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

export interface WsHandshakeOptions {
  identity: OpenClawDeviceIdentity;
  authToken: string;
  deviceToken?: string;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface WsHandshakeCallbacks {
  nextRequestId: () => string;
  sendRaw: (frame: Record<string, unknown>) => void;
  close: (code?: number, reason?: string) => void;
  onReady: () => void;
  onSocketClosed: (code: number, reason: string) => void;
  onAppEvent: (frame: WsEventFrame) => void;
  onRpcResponse: (id: string, frame: Record<string, unknown>) => void;
}

const AUTH_ERROR_MARKERS = [
  "unauthorized",
  "invalid_token",
  "invalid token",
  "auth_failed",
  "bad token",
  "forbidden",
];

function fail(
  kind: HandshakePairingFailure["kind"],
  deviceId: string,
  error: string,
  pairingRequestId?: string,
): HandshakePairingFailure {
  return {
    ok: false,
    kind,
    deviceId,
    ...(pairingRequestId ? { pairingRequestId } : {}),
    error,
  };
}

function decodeWsMessageData(data: unknown): string {
  if (typeof data === "string") return data;
  if (data instanceof ArrayBuffer) return new TextDecoder().decode(data);
  return String(data);
}

function parsePairingRequestId(reason: string): string | undefined {
  if (!reason) return undefined;
  const parsed = parseJsonObject(reason);
  if (parsed) {
    const details = isRecord(parsed.details) ? parsed.details : undefined;
    const id =
      asNonEmptyString(parsed.requestId) ??
      asNonEmptyString(parsed.pairingRequestId) ??
      asNonEmptyString(details?.requestId);
    if (id) return id;
  }
  const match =
    reason.match(/request[_-]?id[=:\s]+([a-zA-Z0-9._-]+)/i) ??
    reason.match(/approve\s+([a-zA-Z0-9._-]+)/i);
  return match?.[1];
}

function isAuthOnlyFailure(code?: string, reason?: string): boolean {
  const combined = `${code ?? ""} ${reason ?? ""}`.toLowerCase();
  return (
    !combined.includes("pair") &&
    AUTH_ERROR_MARKERS.some((marker) => combined.includes(marker))
  );
}

function buildConnectRequestFrame(
  reqId: string,
  opts: WsHandshakeOptions,
  nonce: string,
  ts: number,
): Record<string, unknown> {
  // V3 protocol invariant: signedAt MUST strictly equal connect.challenge payload ts.
  const { signature } = ocCrypto.signOpenClawV3Challenge(opts.identity, {
    signedAt: ts,
    token: opts.authToken,
    nonce,
  });
  const auth: Record<string, string> = {};
  if (opts.authToken) auth.token = opts.authToken;
  if (opts.deviceToken) auth.deviceToken = opts.deviceToken;

  return {
    type: "req",
    id: reqId,
    method: "connect",
    params: {
      minProtocol: 3,
      maxProtocol: 3,
      client: {
        id: ocCrypto.OPENCLAW_CLIENT_ID,
        version: ocCrypto.OPENCLAW_CLIENT_VERSION,
        platform: ocCrypto.OPENCLAW_PLATFORM,
        deviceFamily: ocCrypto.OPENCLAW_DEVICE_FAMILY,
        mode: ocCrypto.OPENCLAW_CLIENT_MODE,
      },
      role: ocCrypto.OPENCLAW_ROLE,
      scopes: [...ocCrypto.OPENCLAW_SCOPES],
      auth,
      device: {
        id: opts.identity.deviceId,
        publicKey: opts.identity.publicKeyBase64Url,
        signature,
        signedAt: ts,
        nonce,
      },
    },
  };
}

function classifyConnectResponse(
  frame: Record<string, unknown>,
  deviceId: string,
  observedPairRequestId?: string,
): HandshakeOutcome {
  if (frame.ok === true) {
    const payload = isRecord(frame.payload) ? frame.payload : {};
    const authObj = isRecord(payload.auth) ? payload.auth : {};
    const serverObj = isRecord(payload.server) ? payload.server : {};
    return {
      ok: true,
      deviceId,
      deviceToken: asNonEmptyString(authObj.deviceToken),
      serverVersion:
        asNonEmptyString(serverObj.version) ??
        asNonEmptyString(payload.version),
    };
  }

  const errObj = isRecord(frame.error) ? frame.error : {};
  const errCode = asNonEmptyString(errObj.code);
  const errMsg = asNonEmptyString(errObj.message) ?? asString(frame.error);
  const errDetails = isRecord(errObj.details) ? errObj.details : {};
  const pairId =
    asNonEmptyString(errDetails.requestId) ??
    asNonEmptyString(errObj.requestId) ??
    observedPairRequestId;

  if (isAuthOnlyFailure(errCode, errMsg)) {
    return fail(
      "needs_auth",
      deviceId,
      errMsg ?? "OpenClaw Gateway rejected authentication token.",
    );
  }
  if (
    `${errCode ?? ""} ${errMsg ?? ""}`.toLowerCase().includes("pair") ||
    pairId
  ) {
    return fail(
      "pending_pairing",
      deviceId,
      errMsg ?? "OpenClaw Gateway requires device pairing.",
      pairId ?? deviceId,
    );
  }
  return fail(
    "error",
    deviceId,
    errMsg ?? `OpenClaw connect failed (${errCode ?? "unknown"}).`,
  );
}

function classifyHandshakeClose(
  code: number,
  reason: string,
  deviceId: string,
  observedPairRequestId?: string,
): HandshakeOutcome {
  if (code === 1008) {
    if (isAuthOnlyFailure(undefined, reason)) {
      return fail(
        "needs_auth",
        deviceId,
        reason ||
          "OpenClaw Gateway closed connection (1008): authentication failed.",
      );
    }
    return fail(
      "pending_pairing",
      deviceId,
      reason || "OpenClaw Gateway requires device pairing (WS 1008).",
      observedPairRequestId ?? parsePairingRequestId(reason) ?? deviceId,
    );
  }
  return fail(
    "offline",
    deviceId,
    `OpenClaw WebSocket closed before handshake completed (code ${code}${reason ? `: ${reason}` : ""}).`,
  );
}

/**
 * Installs socket handlers and executes the OpenClaw Gateway V3 Ed25519
 * challenge-response handshake, forwarding post-handshake events and RPC replies.
 */
export function runOpenClawWsHandshake(
  socket: WebSocketLike,
  opts: WsHandshakeOptions,
  callbacks: WsHandshakeCallbacks,
): Promise<HandshakeOutcome> {
  const { deviceId } = opts.identity;
  return new Promise<HandshakeOutcome>((resolve) => {
    let settled = false;
    let connectReqId: string | null = null;
    let observedPairRequestId: string | undefined;
    let cleanupAbort: (() => void) | undefined;

    const finish = (outcome: HandshakeOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanupAbort?.();
      if (outcome.ok) callbacks.onReady();
      resolve(outcome);
    };

    const onAbort = () => {
      callbacks.close(1000, "aborted");
      finish(fail("error", deviceId, "OpenClaw Gateway handshake aborted."));
    };

    const timer = setTimeout(() => {
      callbacks.close(1000, "handshake timeout");
      finish(
        fail(
          "offline",
          deviceId,
          "Timed out waiting for OpenClaw Gateway connect.challenge / hello-ok.",
        ),
      );
    }, opts.timeoutMs);

    if (opts.signal) {
      cleanupAbort = bindAbortSignal(opts.signal, onAbort);
      if (settled) return;
    }

    socket.onmessage = (msgEvent) => {
      const frame = parseJsonObject(decodeWsMessageData(msgEvent.data));
      if (!frame) return;
      const type = asNonEmptyString(frame.type);

      if (type === "event") {
        const eventName = asNonEmptyString(frame.event) ?? "";
        const payload = isRecord(frame.payload) ? frame.payload : {};

        if (eventName === "connect.challenge" && !settled && !connectReqId) {
          const nonce = asNonEmptyString(payload.nonce);
          const ts = asNumber(payload.ts);
          if (!nonce || ts === undefined) {
            finish(
              fail(
                "error",
                deviceId,
                "OpenClaw connect.challenge missing nonce or numeric ts.",
              ),
            );
            return;
          }
          connectReqId = callbacks.nextRequestId();
          callbacks.sendRaw(
            buildConnectRequestFrame(connectReqId, opts, nonce, ts),
          );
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

        callbacks.onAppEvent({ event: eventName, payload });
      } else if (type === "res") {
        const id = asNonEmptyString(frame.id);
        if (!settled && id && id === connectReqId) {
          finish(
            classifyConnectResponse(frame, deviceId, observedPairRequestId),
          );
        } else if (id) {
          callbacks.onRpcResponse(id, frame);
        }
      }
    };

    socket.onerror = () => {
      // Wait for onclose to carry code 1008 or finalize offline.
    };

    socket.onclose = (closeEvent) => {
      const code = closeEvent.code;
      const reason = closeEvent.reason ?? "";
      if (!settled) {
        finish(
          classifyHandshakeClose(code, reason, deviceId, observedPairRequestId),
        );
      }
      callbacks.onSocketClosed(code, reason);
    };
  });
}
