import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
  sign as signCrypto,
} from "node:crypto";
import { buildDriverSessionKey } from "../shared/http-utils";
import { isRecord } from "../shared/json-utils";
import type {
  DriverCapabilities,
  DriverConnectionContext,
  PermissionReply,
} from "../types";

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
  return buildDriverSessionKey(sessionId, botId);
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

export function validateOpenClawAgentId(raw?: string): string {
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

export function resolveOpenClawTransportMode(ctx: DriverConnectionContext): {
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

export function buildOpenClawHttpEndpointUrl(base: URL, path: string): string {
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

export function extractOpenClawMessageText(
  message: unknown,
): string | undefined {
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

export function stringifyCompact(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function mapPermissionReplyToOpenClawDecision(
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

export function buildOpenClawPairingInstructions(
  deviceId: string,
  requestId: string,
): string {
  return [
    `OpenClaw Gateway requires one-time device pairing (deviceId: ${deviceId}).`,
    "Approve this device on the OpenClaw host:",
    `openclaw devices approve ${requestId}`,
    "(Inspect pending requests with: openclaw devices list)",
  ].join("\n");
}
