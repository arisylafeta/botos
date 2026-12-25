import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
  sign as signCrypto,
} from "node:crypto";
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

export const OPENCLAW_CLIENT_ID = "supabots-adapter";
export const OPENCLAW_CLIENT_VERSION = "1.0.0";
export const OPENCLAW_CLIENT_MODE = "operator";
export const OPENCLAW_ROLE = "operator";
export const OPENCLAW_SCOPES = ["operator.read", "operator.write"] as const;
export const OPENCLAW_PLATFORM = process.platform || "linux";
export const OPENCLAW_DEVICE_FAMILY = "server";

/** Reserved OpenClaw agent ID prefixes rejected with HTTP 400 by /v1/responses. */
const RESERVED_AGENT_ID_PREFIXES = ["subagent:", "cron:", "acp:"] as const;

/** ASN.1 DER SPKI header for 32-byte raw Ed25519 public keys. */
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

export const OPENCLAW_WS_CAPABILITIES: DriverCapabilities = {
  streaming: true,
  nativeMidTurnSteer: true,
  sessionResume: true,
  sessionFork: false,
  gitWorktree: false,
  interactivePermissions: true,
  structuredDiffs: false,
  mcpInjection: false,
  httpPushHooks: false,
  pushWebhooks: false,
  costTelemetry: "tokens_only",
  resumableWatchCursor: true,
};

export const OPENCLAW_HTTP_CAPABILITIES: DriverCapabilities = {
  streaming: true,
  nativeMidTurnSteer: false,
  sessionResume: true,
  sessionFork: false,
  gitWorktree: false,
  interactivePermissions: false,
  structuredDiffs: false,
  mcpInjection: false,
  httpPushHooks: false,
  pushWebhooks: false,
  costTelemetry: "tokens_only",
  resumableWatchCursor: false,
};

export interface OpenClawDeviceIdentity {
  deviceId: string;
  publicKeyBase64Url: string;
  publicKeyPem: string;
  privateKeyPem: string;
  privateKey: KeyObject;
}

export interface OpenClawV3SignatureInput {
  deviceId: string;
  clientId?: string;
  clientMode?: string;
  role?: string;
  scopes?: readonly string[];
  /** MUST strictly match `connect.challenge` payload `ts`. */
  signedAt: number;
  token: string;
  nonce: string;
  platform?: string;
  deviceFamily?: string;
}

export interface OpenClawDriverOptions {
  /** Timeout for WS connect handshake / single RPC calls (ms). */
  rpcTimeoutMs?: number;
  /** Delay between WS reconnect attempts inside `reattachWatch` (ms). */
  reconnectDelayMs?: number;
  /** Max consecutive reconnect attempts before giving up inside `reattachWatch`. */
  maxReconnectAttempts?: number;
}

export class OpenClawDriverError extends Error {
  readonly code?: string;
  readonly status?: number;
  readonly pairingRequestId?: string;

  constructor(
    message: string,
    opts?: { code?: string; status?: number; pairingRequestId?: string },
  ) {
    super(message);
    this.name = "OpenClawDriverError";
    this.code = opts?.code;
    this.status = opts?.status;
    this.pairingRequestId = opts?.pairingRequestId;
  }
}

function extractRawEd25519PublicKey(publicKey: KeyObject): Buffer {
  const spki = publicKey.export({ type: "spki", format: "der" });
  if (
    spki.length !== ED25519_SPKI_PREFIX.length + 32 ||
    !spki.subarray(0, ED25519_SPKI_PREFIX.length).equals(ED25519_SPKI_PREFIX)
  ) {
    throw new OpenClawDriverError(
      "Device key must be a valid Ed25519 keypair.",
      { code: "invalid_device_key" },
    );
  }
  return spki.subarray(ED25519_SPKI_PREFIX.length);
}

/**
 * Generates a fresh Ed25519 device identity for OpenClaw Gateway V3 pairing.
 */
export function generateOpenClawDeviceIdentity(): OpenClawDeviceIdentity {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const rawPublicKey = extractRawEd25519PublicKey(publicKey);
  const deviceId = createHash("sha256").update(rawPublicKey).digest("hex");
  return {
    deviceId,
    publicKeyBase64Url: rawPublicKey.toString("base64url"),
    publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
    privateKeyPem: privateKey
      .export({ type: "pkcs8", format: "pem" })
      .toString(),
    privateKey,
  };
}

/**
 * Derives the OpenClaw device identity (`deviceId = hex(SHA-256(rawPublicKey))`)
 * from an existing PKCS#8 Ed25519 private key PEM.
 */
export function deriveOpenClawDeviceIdentity(
  privateKeyPem: string,
): OpenClawDeviceIdentity {
  const privateKey = createPrivateKey(privateKeyPem);
  const publicKey = createPublicKey(privateKey);
  const rawPublicKey = extractRawEd25519PublicKey(publicKey);
  const deviceId = createHash("sha256").update(rawPublicKey).digest("hex");
  return {
    deviceId,
    publicKeyBase64Url: rawPublicKey.toString("base64url"),
    publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
    privateKeyPem,
    privateKey,
  };
}

/**
 * Canonical OpenClaw V3 challenge-response signing string:
 * `v3|<deviceId>|<clientId>|<clientMode>|<role>|<scopesCsv>|<signedAtMs>|<token>|<nonce>|<platform>|<deviceFamily>`
 */
export function buildOpenClawV3SigningPayload(
  input: OpenClawV3SignatureInput,
): string {
  const clientId = input.clientId ?? OPENCLAW_CLIENT_ID;
  const clientMode = input.clientMode ?? OPENCLAW_CLIENT_MODE;
  const role = input.role ?? OPENCLAW_ROLE;
  const scopesCsv = (input.scopes ?? OPENCLAW_SCOPES).join(",");
  const platform = input.platform ?? OPENCLAW_PLATFORM;
  const deviceFamily = input.deviceFamily ?? OPENCLAW_DEVICE_FAMILY;
  return [
    "v3",
    input.deviceId,
    clientId,
    clientMode,
    role,
    scopesCsv,
    String(input.signedAt),
    input.token,
    input.nonce,
    platform,
    deviceFamily,
  ].join("|");
}

/**
 * Signs an OpenClaw V3 challenge payload using the Ed25519 private key.
 * Returns base64url-encoded 64-byte signature and canonical payload.
 */
export function signOpenClawV3Challenge(
  identity: OpenClawDeviceIdentity,
  input: Omit<OpenClawV3SignatureInput, "deviceId">,
): { payload: string; signature: string } {
  const payload = buildOpenClawV3SigningPayload({
    ...input,
    deviceId: identity.deviceId,
  });
  const sig = signCrypto(
    null,
    Buffer.from(payload, "utf8"),
    identity.privateKey,
  );
  return {
    payload,
    signature: sig.toString("base64url"),
  };
}

/**
 * Builds the deterministic OpenClaw `sessionKey`:
 * `"supabots:<botId>:<sessionId>"` (or `"supabots:bg:<sessionId>"` when bot is absent).
 */
export function buildOpenClawSessionKey(
  sessionId: string,
  botId?: string,
): string {
  const scope = botId && botId.trim().length > 0 ? botId.trim() : "bg";
  return `supabots:${scope}:${sessionId}`;
}

/**
 * Generates the copyable OpenClaw MCP configuration snippet with mandatory
 * `"transport": "streamable-http"` (omitting it defaults OpenClaw to legacy SSE).
 */
export function buildOpenClawMcpSnippet(opts: {
  mcpUrl: string;
  callbackToken: string;
  serverName?: string;
  connectionTimeoutMs?: number;
  requestTimeoutMs?: number;
}): {
  config: {
    mcp: {
      servers: Record<
        string,
        {
          url: string;
          transport: "streamable-http";
          headers: { Authorization: string };
          connectionTimeoutMs: number;
          requestTimeoutMs: number;
        }
      >;
    };
  };
  json: string;
  cliCommand: string;
} {
  const serverName = opts.serverName?.trim() || "supabots";
  const entry = {
    url: opts.mcpUrl,
    transport: "streamable-http" as const,
    headers: {
      Authorization: `Bearer ${opts.callbackToken}`,
    },
    connectionTimeoutMs: opts.connectionTimeoutMs ?? 5_000,
    requestTimeoutMs: opts.requestTimeoutMs ?? 20_000,
  };
  const config = {
    mcp: {
      servers: {
        [serverName]: entry,
      },
    },
  };
  const json = JSON.stringify(config, null, 2);
  const cliCommand = [
    `openclaw mcp set ${serverName} '${JSON.stringify(entry)}'`,
    `openclaw mcp doctor ${serverName} --probe`,
  ].join("\n");
  return { config, json, cliCommand };
}

/**
 * Generates the OpenClaw `hooks` config snippet required when using `/hooks/agent`
 * with deterministic `"supabots:*"` session keys.
 */
export function buildOpenClawHooksConfigSnippet(opts?: {
  allowedAgentIds?: string[];
}): string {
  const tokenPlaceholder = "$" + "{OPENCLAW_HOOKS_TOKEN}";
  return JSON.stringify(
    {
      hooks: {
        enabled: true,
        token: tokenPlaceholder,
        allowedAgentIds: opts?.allowedAgentIds ?? ["main"],
        allowRequestSessionKey: true,
        allowedSessionKeyPrefixes: ["supabots:"],
      },
    },
    null,
    2,
  );
}

function buildOpenClawPromptEnvelope(input: DriverStartInput): string {
  const botLabel = input.bot
    ? `${input.bot.name} (id: ${input.bot.id})`
    : "SupaBots (background session)";
  const lines = [
    "[SupaBots Background Context]",
    `session_id: ${input.sessionId}`,
    `run_id: ${input.runId}`,
    `caller_bot: ${botLabel}`,
  ];
  if (input.bot) {
    lines.push(`bot_id: ${input.bot.id}`);
    lines.push(`bot_name: ${input.bot.name}`);
  }
  lines.push(
    `Reply instructions: You were messaged by ${botLabel}. Use the SupaBots MCP tools (report_progress, ask_bot, deliver_result, notify_bot) with session_id="${input.sessionId}" to reply directly to ${input.bot?.name ?? "the calling Bot"}.`,
  );
  const base = lines.join("\n");
  const extra = input.instructions?.trim();
  return extra ? `${base}\n\n${extra}` : base;
}

function buildOpenClawMessageText(input: DriverStartInput): string {
  return `${buildOpenClawPromptEnvelope(input)}\n\n${input.prompt}`;
}

function validateAgentId(raw?: string): string {
  const agentId = raw?.trim() || "main";
  const lower = agentId.toLowerCase();
  for (const prefix of RESERVED_AGENT_ID_PREFIXES) {
    if (lower.startsWith(prefix)) {
      throw new OpenClawDriverError(
        `OpenClaw agentId "${agentId}" uses reserved prefix "${prefix}".`,
        { code: "invalid_agent_id" },
      );
    }
  }
  return agentId;
}

function resolveTransportMode(ctx: DriverConnectionContext): {
  mode: "ws" | "http_responses" | "http_hooks";
  url: URL;
} {
  const raw = ctx.endpointUrl?.trim();
  if (!raw) {
    throw new OpenClawDriverError("OpenClaw Gateway endpointUrl is required.", {
      code: "missing_endpoint",
    });
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new OpenClawDriverError(`Invalid OpenClaw endpointUrl: "${raw}".`, {
      code: "invalid_endpoint",
    });
  }

  const httpFallbackOnly = Boolean(ctx.remoteConfig?.httpFallbackOnly);
  if (parsed.protocol === "ws:" || parsed.protocol === "wss:") {
    if (!httpFallbackOnly) {
      return { mode: "ws", url: parsed };
    }
    parsed.protocol = parsed.protocol === "wss:" ? "https:" : "http:";
  } else if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new OpenClawDriverError(
      `OpenClaw endpointUrl must use ws://, wss://, http://, or https:// (got "${parsed.protocol}").`,
      { code: "invalid_scheme" },
    );
  }

  const normalizedPath = parsed.pathname.replace(/\/+$/, "");
  if (normalizedPath.endsWith("/hooks/agent")) {
    return { mode: "http_hooks", url: parsed };
  }
  return { mode: "http_responses", url: parsed };
}

function buildHttpEndpointUrl(base: URL, path: string): string {
  const next = new URL(base.toString());
  let basePath = next.pathname.replace(/\/+$/, "");
  // Strip known endpoint suffixes so callers can pass either the gateway root or a direct route.
  for (const suffix of [
    "/v1/responses",
    "/hooks/agent",
    "/healthz",
    "/health",
  ]) {
    if (basePath.endsWith(suffix)) {
      basePath = basePath.slice(0, -suffix.length);
      break;
    }
  }
  next.pathname = `${basePath}${path.startsWith("/") ? path : `/${path}`}`;
  next.search = "";
  next.hash = "";
  return next.toString();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function extractMessageText(message: unknown): string | undefined {
  if (typeof message === "string") return message;
  if (!isRecord(message)) return undefined;
  if (typeof message.text === "string") return message.text;
  if (typeof message.content === "string") return message.content;
  if (Array.isArray(message.content)) {
    const parts: string[] = [];
    for (const block of message.content) {
      if (typeof block === "string") {
        parts.push(block);
      } else if (isRecord(block) && typeof block.text === "string") {
        parts.push(block.text);
      }
    }
    if (parts.length > 0) return parts.join("");
  }
  return undefined;
}

function stringifyCompact(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function mapPermissionReplyToOpenClawDecision(
  reply: PermissionReply,
): "allow-once" | "allow-always" | "deny" {
  if (reply.decision === "deny" || reply.decision === "cancel") {
    return "deny";
  }
  if (
    reply.optionId === "allow-once" ||
    reply.optionId === "allow-always" ||
    reply.optionId === "deny"
  ) {
    return reply.optionId;
  }
  switch (reply.decision) {
    case "allow_once":
      return "allow-once";
    case "allow_session":
    case "allow_always":
      return "allow-always";
  }
}

function parsePairingRequestId(reason: string): string | undefined {
  if (!reason) return undefined;
  try {
    const parsed = JSON.parse(reason) as unknown;
    if (isRecord(parsed)) {
      const id =
        asString(parsed.requestId) ??
        asString(parsed.pairingRequestId) ??
        (isRecord(parsed.details)
          ? asString(parsed.details.requestId)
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

function buildPairingInstructions(deviceId: string, requestId: string): string {
  return [
    `OpenClaw Gateway requires one-time device pairing (deviceId: ${deviceId}).`,
    "Approve this device on the OpenClaw host:",
    `openclaw devices approve ${requestId}`,
    "(Inspect pending requests with: openclaw devices list)",
  ].join("\n");
}

function defaultCreateWebSocket(
  url: string,
  headers?: Record<string, string>,
): WebSocket {
  if (headers && Object.keys(headers).length > 0) {
    return new WebSocket(url, { headers } as never);
  }
  return new WebSocket(url);
}

interface WsEventFrame {
  event: string;
  payload: Record<string, unknown>;
}

interface HandshakeResult {
  ok: true;
  deviceId: string;
  deviceToken?: string;
  serverVersion?: string;
  pairingRequestId?: undefined;
}

interface HandshakePairingFailure {
  ok: false;
  kind: "pending_pairing" | "needs_auth" | "offline" | "error";
  deviceId: string;
  pairingRequestId?: string;
  error: string;
}

type HandshakeOutcome = HandshakeResult | HandshakePairingFailure;

/**
 * Full-duplex OpenClaw Gateway WebSocket RPC client with V3 Ed25519 challenge-response.
 */
class OpenClawWsClient {
  private readonly socket: WebSocket;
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

  constructor(socket: WebSocket) {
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
      const fRunId = asString(frame.payload.runId);
      const fSessionKey = asString(frame.payload.sessionKey);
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
        const type = asString(frame.type);

        if (type === "event") {
          const eventName = asString(frame.event) ?? "";
          const payload = isRecord(frame.payload) ? frame.payload : {};

          if (eventName === "connect.challenge" && !settled && !connectReqId) {
            const nonce = asString(payload.nonce);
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
              asString(payload.requestId) ??
              asString(payload.id) ??
              observedPairRequestId;
            return;
          }

          const eventFrame: WsEventFrame = { event: eventName, payload };
          const frameRunId = asString(payload.runId);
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
            // Buffer frames for runs not yet attached via reattachWatch (including concurrent runs on a shared WS).
            if (this.unclaimedEvents.length >= 256) {
              this.unclaimedEvents.shift();
            }
            this.unclaimedEvents.push(eventFrame);
          }
          return;
        }

        if (type === "res") {
          const id = asString(frame.id);
          if (!settled && id && id === connectReqId) {
            if (frame.ok === true) {
              const payload = isRecord(frame.payload) ? frame.payload : {};
              const authObj = isRecord(payload.auth) ? payload.auth : {};
              const serverObj = isRecord(payload.server) ? payload.server : {};
              finish({
                ok: true,
                deviceId: opts.identity.deviceId,
                deviceToken: asString(authObj.deviceToken),
                serverVersion:
                  asString(serverObj.version) ?? asString(payload.version),
              });
              return;
            }
            const errObj = isRecord(frame.error) ? frame.error : {};
            observedErrorCode = asString(errObj.code);
            observedErrorMessage =
              asString(errObj.message) ??
              (typeof frame.error === "string" ? frame.error : undefined);
            const errDetails = isRecord(errObj.details) ? errObj.details : {};
            observedPairRequestId =
              asString(errDetails.requestId) ??
              asString(errObj.requestId) ??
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
                  asString(errObj.message) ??
                  (typeof frame.error === "string"
                    ? frame.error
                    : "OpenClaw RPC error");
                waiter.reject(
                  new OpenClawDriverError(msg, {
                    code: asString(errObj.code),
                  }),
                );
              }
            }
          }
        }
      };

      this.socket.onerror = () => {
        if (!settled) {
          // Wait briefly for onclose to carry code 1008 if closing cleanly; otherwise reject offline.
        }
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

interface ParsedSseFrame {
  id?: string;
  event?: string;
  data: string;
}

async function* readSseFrames(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncGenerator<ParsedSseFrame> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let frameId: string | undefined;
  let frameEvent: string | undefined;
  let dataLines: string[] = [];

  const flushFrame = (): ParsedSseFrame | null => {
    if (dataLines.length === 0) {
      frameId = undefined;
      frameEvent = undefined;
      return null;
    }
    const frame: ParsedSseFrame = {
      id: frameId,
      event: frameEvent,
      data: dataLines.join("\n"),
    };
    frameId = undefined;
    frameEvent = undefined;
    dataLines = [];
    return frame;
  };

  const onAbort = () => {
    void reader.cancel().catch(() => {});
  };
  if (signal) {
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
  }

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        buffer += decoder.decode();
        break;
      }
      buffer += decoder.decode(value, { stream: true });

      let newlineIdx = buffer.indexOf("\n");
      while (newlineIdx !== -1) {
        let line = buffer.slice(0, newlineIdx);
        buffer = buffer.slice(newlineIdx + 1);
        if (line.endsWith("\r")) line = line.slice(0, -1);

        if (line === "") {
          const frame = flushFrame();
          if (frame) yield frame;
        } else if (!line.startsWith(":")) {
          const colonIdx = line.indexOf(":");
          const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
          let val = colonIdx === -1 ? "" : line.slice(colonIdx + 1);
          if (val.startsWith(" ")) val = val.slice(1);
          if (field === "id") frameId = val;
          else if (field === "event") frameEvent = val;
          else if (field === "data") dataLines.push(val);
        }
        newlineIdx = buffer.indexOf("\n");
      }
    }

    if (buffer.length > 0) {
      let line = buffer;
      if (line.endsWith("\r")) line = line.slice(0, -1);
      if (line.startsWith("data:")) {
        let val = line.slice(5);
        if (val.startsWith(" ")) val = val.slice(1);
        dataLines.push(val);
      }
    }
    const trailing = flushFrame();
    if (trailing) yield trailing;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    reader.releaseLock();
  }
}

function buildHttpHeaders(
  ctx: DriverConnectionContext,
  extra?: Record<string, string>,
): Record<string, string> {
  const headers: Record<string, string> = {};
  const token = ctx.secrets?.outboundToken?.trim();
  const reservedLower = new Set<string>();
  if (token) {
    reservedLower.add("authorization");
  }
  if (extra) {
    for (const k of Object.keys(extra)) {
      reservedLower.add(k.toLowerCase());
    }
  }
  if (ctx.remoteConfig?.customHeaders) {
    for (const [k, v] of Object.entries(ctx.remoteConfig.customHeaders)) {
      if (
        typeof k === "string" &&
        typeof v === "string" &&
        !reservedLower.has(k.toLowerCase())
      ) {
        headers[k] = v;
      }
    }
  }
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (extra) {
    for (const [k, v] of Object.entries(extra)) {
      headers[k] = v;
    }
  }
  return headers;
}

async function readErrorText(res: Response): Promise<string> {
  try {
    const text = await res.text();
    if (!text) return `${res.status} ${res.statusText}`;
    try {
      const parsed = JSON.parse(text) as unknown;
      if (isRecord(parsed)) {
        if (
          isRecord(parsed.error) &&
          typeof parsed.error.message === "string"
        ) {
          return parsed.error.message;
        }
        if (typeof parsed.message === "string") return parsed.message;
        if (typeof parsed.error === "string") return parsed.error;
      }
    } catch {
      // Plain text
    }
    return text.slice(0, 300);
  } catch {
    return `${res.status} ${res.statusText}`;
  }
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted || ms <= 0) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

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
    const socket = await wsFactory(wsUrl, ctx.remoteConfig?.customHeaders);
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
          buildPairingInstructions(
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

  async probe(ctx: DriverConnectionContext): Promise<DriverProbeResult> {
    let resolved: ReturnType<typeof resolveTransportMode>;
    try {
      resolved = resolveTransportMode(ctx);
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
              authInstructions: buildPairingInstructions(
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

    // Zero-pairing HTTP fallback probe (/healthz -> /health + /v1/models).
    const fetchFn = ctx.fetchFn ?? fetch;
    const headers = buildHttpHeaders(ctx, { Accept: "application/json" });
    const healthzUrl = buildHttpEndpointUrl(resolved.url, "/healthz");
    const healthUrl = buildHttpEndpointUrl(resolved.url, "/health");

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
        error: `HTTP ${healthRes.status}: ${await readErrorText(healthRes)}`,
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
        error: `OpenClaw health check failed (HTTP ${healthRes.status}): ${await readErrorText(healthRes)}`,
      };
    }

    const capabilities: DriverCapabilities = { ...OPENCLAW_HTTP_CAPABILITIES };
    if (resolved.mode === "http_responses") {
      try {
        const modelsUrl = buildHttpEndpointUrl(resolved.url, "/v1/models");
        const modelsRes = await fetchFn(modelsUrl, { method: "GET", headers });
        if (modelsRes.status === 401 || modelsRes.status === 403) {
          return {
            ok: false,
            status: "needs_auth",
            capabilities,
            authInstructions:
              "OpenClaw /v1/models rejected Bearer token. Verify gateway.auth.token.",
            error: `HTTP ${modelsRes.status}: ${await readErrorText(modelsRes)}`,
          };
        }
        if (modelsRes.ok) {
          const parsed = (await modelsRes.json()) as unknown;
          if (isRecord(parsed) && Array.isArray(parsed.data)) {
            const models = parsed.data
              .filter(isRecord)
              .map((m) => asString(m.id))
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

  async startOrResumeRun(
    ctx: DriverConnectionContext,
    input: DriverStartInput,
    onEvent: (e: BgAgentEvent) => void,
  ): Promise<DriverRunHandle> {
    const resolved = resolveTransportMode(ctx);
    const agentId = validateAgentId(ctx.remoteConfig?.agentId);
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
          message: buildOpenClawMessageText(input),
          idempotencyKey: input.idempotencyKey,
          agentId,
          ...(input.model ? { model: input.model } : {}),
          options: { stream: true },
        },
        this.rpcTimeoutMs,
      );

      const externalRunId =
        asString(response.runId) ?? asString(response.id) ?? input.runId;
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

    return this.runViaHttpResponses(
      ctx,
      resolved.url,
      agentId,
      sessionKey,
      input,
      onEvent,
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
    const resolved = resolveTransportMode(ctx);
    const agentId = validateAgentId(ctx.remoteConfig?.agentId);
    const sessionKey =
      input.externalSessionId?.trim() ||
      buildOpenClawSessionKey(input.sessionId, input.bot?.id);
    const fetchFn = ctx.fetchFn ?? fetch;
    const url = buildHttpEndpointUrl(resolved.url, "/hooks/agent");

    const res = await fetchFn(url, {
      method: "POST",
      headers: buildHttpHeaders(ctx, {
        "Content-Type": "application/json",
        Accept: "application/json",
        "Idempotency-Key": input.idempotencyKey,
      }),
      body: JSON.stringify({
        message: buildOpenClawMessageText(input),
        name: input.bot?.name ? `SupaBots (${input.bot.name})` : "SupaBots",
        agentId,
        sessionKey,
        wakeMode: "now",
        deliver: false,
      }),
      signal: input.signal,
    });

    if (!res.ok) {
      const detail = await readErrorText(res);
      throw new OpenClawDriverError(
        `OpenClaw POST /hooks/agent failed (HTTP ${res.status}): ${detail}`,
        { status: res.status },
      );
    }

    let externalRunId = input.runId;
    try {
      const parsed = (await res.json()) as unknown;
      if (isRecord(parsed)) {
        externalRunId =
          asString(parsed.runId) ??
          asString(parsed.run_id) ??
          asString(parsed.id) ??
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

  private async runViaHttpResponses(
    ctx: DriverConnectionContext,
    baseUrl: URL,
    agentId: string,
    sessionKey: string,
    input: DriverStartInput,
    onEvent: (e: BgAgentEvent) => void,
  ): Promise<DriverRunHandle> {
    const fetchFn = ctx.fetchFn ?? fetch;
    const url = buildHttpEndpointUrl(baseUrl, "/v1/responses");
    const runAbort = new AbortController();
    const onParentAbort = () => runAbort.abort();
    if (input.signal.aborted) {
      runAbort.abort();
    } else {
      input.signal.addEventListener("abort", onParentAbort, { once: true });
    }

    let externalRunId = input.runId;
    this.activeHttpRuns.set(externalRunId, {
      connectionId: ctx.connectionId,
      controller: runAbort,
    });

    try {
      const body: Record<string, unknown> = {
        model: input.model || "openclaw",
        input: input.prompt,
        instructions: buildOpenClawPromptEnvelope(input),
        stream: true,
      };
      if (input.externalSessionId?.startsWith("resp_")) {
        body.previous_response_id = input.externalSessionId;
      }

      const res = await fetchFn(url, {
        method: "POST",
        headers: buildHttpHeaders(ctx, {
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
        this.activeHttpRuns.delete(externalRunId);
        return await this.triggerHookAgent(ctx, input, onEvent);
      }

      if (!res.ok) {
        const detail = await readErrorText(res);
        throw new OpenClawDriverError(
          `OpenClaw POST /v1/responses failed (HTTP ${res.status}): ${detail}`,
          { status: res.status },
        );
      }

      const contentType = res.headers.get("content-type") ?? "";
      if (!contentType.includes("text/event-stream") || !res.body) {
        const parsed = (await res.json()) as unknown;
        const obj = isRecord(parsed) ? parsed : {};
        const respId = asString(obj.id) ?? externalRunId;
        externalRunId = respId;
        const now = Date.now();
        onEvent({
          type: "session.bound",
          externalSessionId: sessionKey,
          externalRunId,
          model: asString(obj.model) ?? input.model,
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
        emitOpenResponsesUsage(obj.usage, asString(obj.model), now, onEvent);
        onEvent({
          type: "run.terminal",
          outcome: obj.status === "failed" ? "failed" : "completed",
          summary: outputText,
          error:
            obj.status === "failed"
              ? isRecord(obj.error)
                ? (asString(obj.error.message) ?? "OpenClaw response failed")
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

      for await (const frame of readSseFrames(res.body, runAbort.signal)) {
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

        const eventType = asString(parsed.type) ?? frame.event ?? "";
        const ts = Date.now();
        if (frame.id && frame.id !== lastCursor) {
          lastCursor = frame.id;
          onEvent({ type: "cursor", cursor: lastCursor, ts });
        }

        if (eventType === "response.created") {
          const resp = isRecord(parsed.response) ? parsed.response : parsed;
          const respId = asString(resp.id);
          if (respId && respId !== externalRunId) {
            this.activeHttpRuns.delete(externalRunId);
            externalRunId = respId;
            this.activeHttpRuns.set(externalRunId, {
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
              model: asString(resp.model) ?? input.model,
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
            onEvent({
              type: "text.delta",
              channel: "output",
              delta,
              ts,
            });
          }
          continue;
        }

        if (
          eventType === "response.reasoning_summary_text.delta" ||
          eventType === "response.reasoning.delta"
        ) {
          const delta = typeof parsed.delta === "string" ? parsed.delta : "";
          if (delta) {
            onEvent({
              type: "text.delta",
              channel: "thought",
              delta,
              ts,
            });
          }
          continue;
        }

        if (eventType === "response.output_item.added") {
          const item = isRecord(parsed.item) ? parsed.item : undefined;
          if (item && item.type === "function_call") {
            onEvent({
              type: "tool.activity",
              callId: asString(item.call_id) ?? asString(item.id) ?? "tool",
              name: asString(item.name) ?? "tool",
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
              callId: asString(item.call_id) ?? asString(item.id) ?? "tool",
              name: asString(item.name) ?? "tool",
              phase: "completed",
              output: asString(item.arguments),
              ts,
            });
          }
          continue;
        }

        if (eventType === "response.completed") {
          const resp = isRecord(parsed.response) ? parsed.response : parsed;
          const respId = asString(resp.id);
          if (respId) externalRunId = respId;
          const summary =
            extractOpenResponsesOutputText(resp) ||
            accumulatedText ||
            undefined;
          emitOpenResponsesUsage(resp.usage, asString(resp.model), ts, onEvent);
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
            asString(errObj.message) ??
            asString(parsed.error) ??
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
      input.signal.removeEventListener("abort", onParentAbort);
      this.activeHttpRuns.delete(externalRunId);
    }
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
    const resolved = resolveTransportMode(ctx);
    if (resolved.mode !== "ws") {
      // HTTP modes are single-stream or push-only; nothing to reattach.
      return;
    }

    let lastCursor = ref.cursor;
    let accumulatedText = "";
    let terminalEmitted = false;
    let consecutiveReconnects = 0;
    let toolSeq = 0;

    const advanceCursor = (candidate: string | undefined, ts: number) => {
      if (candidate && candidate !== lastCursor) {
        lastCursor = candidate;
        onEvent({ type: "cursor", cursor: lastCursor, ts });
      }
    };

    const handleWsEvent = (frame: WsEventFrame): boolean => {
      const { event, payload } = frame;
      const frameRunId = asString(payload.runId);
      const frameSessionKey = asString(payload.sessionKey);

      if (frameRunId && frameRunId !== ref.externalRunId) {
        return false;
      }
      if (frameSessionKey && frameSessionKey !== ref.externalSessionId) {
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

      consecutiveReconnects = 0;

      const ts = asNumber(payload.ts) ?? Date.now();
      const cursorCandidate =
        payload.seq !== undefined && payload.seq !== null
          ? String(payload.seq)
          : payload.ts !== undefined && payload.ts !== null
            ? String(payload.ts)
            : asString(payload.id);
      advanceCursor(cursorCandidate, ts);

      if (event === "chat") {
        const state = (
          asString(payload.state) ??
          asString(payload.kind) ??
          asString(payload.status) ??
          ""
        ).toLowerCase();

        if (state === "delta") {
          const delta =
            (typeof payload.delta === "string" ? payload.delta : undefined) ??
            (typeof payload.text === "string" ? payload.text : undefined) ??
            extractMessageText(payload.message) ??
            "";
          if (delta) {
            accumulatedText += delta;
            onEvent({
              type: "text.delta",
              channel: "output",
              delta,
              ts,
            });
          }
          return true;
        }

        if (state === "final" || state === "completed") {
          const finalText =
            (typeof payload.text === "string" ? payload.text : undefined) ??
            extractMessageText(payload.message) ??
            (accumulatedText || undefined);
          emitOpenResponsesUsage(
            payload.usage,
            asString(payload.model),
            ts,
            onEvent,
          );
          onEvent({
            type: "run.terminal",
            outcome: "completed",
            summary: finalText,
            ts,
          });
          terminalEmitted = true;
          return true;
        }

        if (state === "aborted" || state === "cancelled") {
          onEvent({
            type: "run.terminal",
            outcome: "cancelled",
            error: asString(payload.reason) ?? asString(payload.error),
            ts,
          });
          terminalEmitted = true;
          return true;
        }

        if (state === "error" || state === "failed") {
          onEvent({
            type: "run.terminal",
            outcome: "failed",
            error:
              asString(payload.errorMessage) ??
              asString(payload.error) ??
              "OpenClaw chat run failed",
            ts,
          });
          terminalEmitted = true;
          return true;
        }
        return true;
      }

      if (event === "agent") {
        const stream = (asString(payload.stream) ?? "").toLowerCase();
        const data = isRecord(payload.data) ? payload.data : payload;

        if (stream === "assistant") {
          const delta =
            (typeof data.delta === "string" ? data.delta : undefined) ??
            (typeof data.text === "string" ? data.text : undefined) ??
            "";
          if (delta) {
            accumulatedText += delta;
            onEvent({
              type: "text.delta",
              channel: "output",
              delta,
              ts,
            });
          }
          return true;
        }

        if (stream === "thinking" || stream === "reasoning") {
          const delta =
            (typeof data.delta === "string" ? data.delta : undefined) ??
            (typeof data.text === "string" ? data.text : undefined) ??
            "";
          if (delta) {
            onEvent({
              type: "text.delta",
              channel: "thought",
              delta,
              ts,
            });
          }
          return true;
        }

        if (stream === "tool") {
          const rawPhase = (
            asString(data.phase) ??
            asString(data.state) ??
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
            asString(data.toolCallId) ??
            asString(data.callId) ??
            asString(data.id) ??
            `openclaw-tool-${++toolSeq}`;
          const outputVal =
            data.output !== undefined ? data.output : data.result;
          onEvent({
            type: "tool.activity",
            callId,
            name: asString(data.name) ?? asString(data.tool) ?? "tool",
            kind: asString(data.kind),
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
            asString(data.phase) ??
            asString(payload.phase) ??
            ""
          ).toLowerCase();
          if (phase === "start" || phase === "started") {
            onEvent({ type: "status", status: "running", ts });
          } else if (phase === "error" || phase === "failed") {
            onEvent({
              type: "run.terminal",
              outcome: "failed",
              error:
                asString(data.error) ??
                asString(payload.error) ??
                "OpenClaw agent lifecycle error",
              ts,
            });
            terminalEmitted = true;
          } else if (phase === "aborted" || phase === "cancelled") {
            onEvent({
              type: "run.terminal",
              outcome: "cancelled",
              error: asString(data.reason) ?? asString(data.error),
              ts,
            });
            terminalEmitted = true;
          } else if (phase === "end" && data.terminal === true) {
            onEvent({
              type: "run.terminal",
              outcome: "completed",
              summary:
                asString(data.summary) ??
                asString(data.output) ??
                (accumulatedText || undefined),
              ts,
            });
            terminalEmitted = true;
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
          asString(payload.id) ??
          asString(payload.requestId) ??
          asString(payload.approvalId) ??
          `openclaw-approval-${++toolSeq}`;
        const command = asString(payload.command);
        const title =
          asString(payload.title) ??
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
            asString(payload.toolName) ?? asString(payload.tool) ?? "exec",
          kind: "command",
          title,
          command,
          filePath: asString(payload.cwd) ?? asString(payload.filePath),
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
    };

    const recoverViaChatHistory = async (
      client: OpenClawWsClient,
    ): Promise<boolean> => {
      const historyParams: Record<string, unknown> = {
        sessionKey: ref.externalSessionId,
      };
      if (lastCursor) {
        historyParams.after = lastCursor;
      }
      let history: Record<string, unknown>;
      try {
        history = await client.request(
          "chat.history",
          historyParams,
          this.rpcTimeoutMs,
        );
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

      const cursorNum = lastCursor ? Number(lastCursor) : Number.NaN;
      let matchedText: string | undefined;
      let matchedStatus: string | undefined;
      let matchedError: string | undefined;
      let matchedTs = Date.now();

      for (const entry of rawItems) {
        if (!isRecord(entry)) continue;
        const role = asString(entry.role)?.toLowerCase();
        if (role && role !== "assistant") continue;

        const entryRunId = asString(entry.runId);
        const entryTs = asNumber(entry.ts) ?? asNumber(entry.timestamp);
        const isMatchingRun = entryRunId === ref.externalRunId;
        const isNewerThanCursor =
          !entryRunId &&
          !Number.isNaN(cursorNum) &&
          entryTs !== undefined &&
          entryTs > cursorNum;
        const isLatestWithoutCursor = !entryRunId && !lastCursor;

        if (!isMatchingRun && !isNewerThanCursor && !isLatestWithoutCursor) {
          continue;
        }

        const text = extractMessageText(entry);
        if (text) {
          matchedText = text;
        }
        matchedStatus =
          asString(entry.status) ??
          asString(entry.state) ??
          (entry.final === true ? "completed" : matchedStatus);
        matchedError = asString(entry.error) ?? matchedError;
        if (entryTs !== undefined) {
          matchedTs = entryTs;
          advanceCursor(String(entryTs), entryTs);
        }
      }

      const topStatus = asString(history.status)?.toLowerCase();
      const effectiveStatus = (matchedStatus ?? topStatus ?? "").toLowerCase();

      if (effectiveStatus === "failed" || effectiveStatus === "error") {
        onEvent({
          type: "run.terminal",
          outcome: "failed",
          error:
            matchedError ??
            asString(history.error) ??
            "OpenClaw run failed (recovered via chat.history)",
          summary: matchedText,
          ts: matchedTs,
        });
        terminalEmitted = true;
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
        terminalEmitted = true;
        return true;
      }

      if (
        matchedText &&
        (effectiveStatus === "" ||
          effectiveStatus === "completed" ||
          effectiveStatus === "final" ||
          effectiveStatus === "idle")
      ) {
        if (matchedText !== accumulatedText) {
          const delta = matchedText.startsWith(accumulatedText)
            ? matchedText.slice(accumulatedText.length)
            : matchedText;
          if (delta) {
            accumulatedText = matchedText;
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
        terminalEmitted = true;
        return true;
      }

      return false;
    };

    while (!signal.aborted && !terminalEmitted) {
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
        consecutiveReconnects += 1;
        if (consecutiveReconnects > this.maxReconnectAttempts) {
          throw err;
        }
        await sleepWithAbort(
          this.reconnectDelayMs * consecutiveReconnects,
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
          const claimed = handleWsEvent(frame);
          if (terminalEmitted) {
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
          // 1. Drain any frames buffered on the live socket between chat.send and reattachWatch.
          const buffered = client.drainRunBuffer(
            ref.externalRunId,
            ref.externalSessionId,
          );
          for (const frame of buffered) {
            handleWsEvent(frame);
            if (terminalEmitted) break;
          }

          // 2. If we reconnected (not reusing the original live socket), recover missed turns via chat.history.
          if (!terminalEmitted && !reused) {
            await recoverViaChatHistory(client);
          }

          if (!terminalEmitted && !signal.aborted) {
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
          (terminalEmitted || signal.aborted) &&
          client.watcherCount === 0 &&
          !client.hasBufferedRuns()
        ) {
          client.close(1000, "watch complete");
          if (this.liveClients.get(ctx.connectionId) === client) {
            this.liveClients.delete(ctx.connectionId);
          }
        }
      }

      if (terminalEmitted || signal.aborted) {
        return;
      }

      // Socket closed mid-run; reconnect and recover via chat.history.
      consecutiveReconnects += 1;
      if (consecutiveReconnects > this.maxReconnectAttempts) {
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
    const resolved = resolveTransportMode(ctx);
    const agentId = validateAgentId(ctx.remoteConfig?.agentId);

    if (resolved.mode === "ws") {
      const existing = this.liveClients.get(ctx.connectionId);
      let temporaryClient: OpenClawWsClient | undefined;
      let client: OpenClawWsClient;

      if (existing?.isOpen) {
        client = existing;
      } else {
        const opened = await this.openWsClient(ctx, resolved.url.toString());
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
      } finally {
        temporaryClient?.close(1000, "steer complete");
      }
      return;
    }

    // HTTP fallback steer sends follow-up turn on the same x-openclaw-session-key.
    const fetchFn = ctx.fetchFn ?? fetch;
    if (resolved.mode === "http_hooks") {
      const url = buildHttpEndpointUrl(resolved.url, "/hooks/agent");
      const res = await fetchFn(url, {
        method: "POST",
        headers: buildHttpHeaders(ctx, {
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
          `OpenClaw HTTP hook steer failed (HTTP ${res.status}): ${await readErrorText(res)}`,
          { status: res.status },
        );
      }
      return;
    }

    const url = buildHttpEndpointUrl(resolved.url, "/v1/responses");
    const res = await fetchFn(url, {
      method: "POST",
      headers: buildHttpHeaders(ctx, {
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
        `OpenClaw HTTP steer failed (HTTP ${res.status}): ${await readErrorText(res)}`,
        { status: res.status },
      );
    }
  }

  async resolvePermission(
    ctx: DriverConnectionContext,
    _ref: { externalSessionId: string; externalRunId: string },
    requestId: string,
    reply: PermissionReply,
  ): Promise<void> {
    const resolved = resolveTransportMode(ctx);
    if (resolved.mode !== "ws") {
      throw new OpenClawDriverError(
        "Interactive exec.approval.resolve requires OpenClaw Gateway WebSocket mode.",
        { code: "unsupported_in_http_mode" },
      );
    }

    const decision = mapPermissionReplyToOpenClawDecision(reply);
    const existing = this.liveClients.get(ctx.connectionId);
    let temporaryClient: OpenClawWsClient | undefined;
    let client: OpenClawWsClient;

    if (existing?.isOpen) {
      client = existing;
    } else {
      const opened = await this.openWsClient(ctx, resolved.url.toString());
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
      await client.request(
        "exec.approval.resolve",
        {
          id: requestId,
          decision,
        },
        this.rpcTimeoutMs,
      );
    } finally {
      temporaryClient?.close(1000, "approval resolved");
    }
  }

  async cancelRun(
    ctx: DriverConnectionContext,
    ref: { externalSessionId: string; externalRunId: string },
  ): Promise<void> {
    const resolved = resolveTransportMode(ctx);
    if (resolved.mode !== "ws") {
      const active = this.activeHttpRuns.get(ref.externalRunId);
      active?.controller.abort();
      this.activeHttpRuns.delete(ref.externalRunId);
      return;
    }

    const existing = this.liveClients.get(ctx.connectionId);
    let temporaryClient: OpenClawWsClient | undefined;
    let client: OpenClawWsClient;

    if (existing?.isOpen) {
      client = existing;
    } else {
      const opened = await this.openWsClient(ctx, resolved.url.toString());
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
      await client.request(
        "chat.abort",
        {
          sessionKey: ref.externalSessionId,
          runId: ref.externalRunId,
        },
        this.rpcTimeoutMs,
      );
    } finally {
      temporaryClient?.close(1000, "cancel complete");
    }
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

function extractOpenResponsesOutputText(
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

function emitOpenResponsesUsage(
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

export function createOpenClawGatewayDriver(
  opts?: OpenClawDriverOptions,
): OpenClawGatewayDriver {
  return new OpenClawGatewayDriver(opts);
}

export const openClawGatewayDriver = new OpenClawGatewayDriver();
