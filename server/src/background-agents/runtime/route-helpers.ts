import { randomUUID, timingSafeEqual } from "node:crypto";
import {
  AuthModeSchema,
  BackgroundAgentCommandConfigSchema,
  BackgroundAgentDriverSchema,
  BackgroundAgentRemoteConfigSchema,
  driverRunsHostSubprocess,
  ExecutionLocalitySchema,
  getBuiltinBackgroundAgentManifest,
  isDriverLocalityCompatible,
} from "@openbot/shared/background-agents";
import { isLoopbackHost } from "@openbot/shared/this-machine";
import type { Context } from "hono";
import { z } from "zod";
import {
  checkAgentEndpointDns,
  checkAgentWsEndpointDns,
  type createAgentFetch,
  type createAgentWebSocketFactory,
  type DnsLookup,
  EndpointNotAllowedError,
} from "../../agents/endpoint";
import type { AppVariables } from "../../auth/guards";
import type { Edition } from "../../edition";
import {
  type DetectLocalOptions,
  detectLocalBackgroundAgents as detectLocalClis,
  type DetectedLocalAgent as RawDetectedLocalAgent,
} from "../drivers/detect-local";
import {
  BgAgentConflictError,
  BgAgentEndpointError,
  BgAgentForbiddenError,
  BgAgentNotFoundError,
  BgAgentTosViolationError,
  BgAgentValidationError,
} from "../errors";
import { type BgStreamEvent, BgStreamSubscriberLimitError } from "../events";
import type { BackgroundAgentRuntime } from "../runtime";
import type { BgAgentRegistryStore } from "../store";

export const OFFICIAL_ACP_REGISTRY_PREFIX =
  "https://cdn.agentclientprotocol.com/registry/";

export const MAX_BODY_BYTES = 256 * 1024;
const MAX_PINNED_REDIRECTS = 3;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
export const REGISTRY_FETCH_TIMEOUT_MS = 10_000;
export const DEFAULT_SSE_KEEPALIVE_MS = 8_000;
export const DEFAULT_DETECT_LOCAL_CACHE_TTL_MS = 30_000;
const MAX_PENDING_SSE_FRAMES = 64;
const sseEncoder = new TextEncoder();

export interface DetectedLocalCliDto {
  id: string;
  manifestId: string;
  name: string;
  driver: RawDetectedLocalAgent["driver"];
  nativeUpgradeDriver?: RawDetectedLocalAgent["nativeUpgradeDriver"];
  mark: string | null;
  binaryPath: string;
  command: string;
  args: string[];
  version: string | null;
  authStatus: RawDetectedLocalAgent["authStatus"];
  authSource?: RawDetectedLocalAgent["authSource"];
  authHint: string;
  loginCommand?: string;
  alreadyEnabled: boolean;
  registeredAgentId: string | null;
  worktreeSupported: boolean;
}

export const ImportRequestSchema = z
  .object({
    url: z.string().trim().min(1).max(2048).optional(),
    agentId: z.string().trim().min(1).max(64).optional(),
    manifest: z.unknown().optional(),
  })
  .refine((data) => data.url !== undefined || data.manifest !== undefined, {
    message: "Provide either a manifest JSON object or an import URL.",
  });

export const TokenActionSchema = z.object({
  action: z.enum(["rotate", "revoke"]),
  target: z.enum(["callback_token", "webhook_secret"]),
  secret: z.string().min(1).max(8192).optional(),
});

export const ReplaceBotGrantsSchema = z.object({
  backgroundAgentIds: z.array(z.string().trim().min(1)).max(100),
});

export const GrantBotBodySchema = z.object({
  policy: z.enum(["auto", "ask"]).default("auto"),
});

export const SessionActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("steer"),
    text: z.string().trim().min(1).max(8_000),
    mode: z.enum(["auto", "steer", "follow_up"]).default("steer"),
  }),
  z.object({
    action: z.literal("cancel"),
    reason: z.string().max(400).optional(),
    cleanupWorktree: z.boolean().default(false),
  }),
  z.object({
    action: z.literal("permission"),
    requestId: z.string().trim().min(1),
    decision: z.enum([
      "allow_once",
      "allow_session",
      "allow_always",
      "deny",
      "cancel",
    ]),
    optionId: z.string().trim().min(1).optional(),
    note: z.string().max(400).optional(),
  }),
  z.object({
    action: z.literal("approve"),
    requestId: z.string().trim().min(1).optional(),
    optionId: z.string().trim().min(1).optional(),
    decision: z
      .enum(["allow_once", "allow_session", "allow_always"])
      .default("allow_once"),
    note: z.string().max(400).optional(),
    text: z.string().max(400).optional(),
  }),
  z.object({
    action: z.literal("deny"),
    requestId: z.string().trim().min(1).optional(),
    optionId: z.string().trim().min(1).optional(),
    note: z.string().max(400).optional(),
    text: z.string().max(400).optional(),
  }),
  z.object({
    action: z.literal("input"),
    requestId: z.string().trim().min(1),
    text: z.string().trim().min(1).max(8_000).optional(),
    answer: z.string().trim().min(1).max(8_000).optional(),
    optionId: z.string().trim().min(1).optional(),
  }),
  z.object({
    action: z.literal("cleanup_worktree"),
    force: z.boolean().default(true),
  }),
]);

export const BgAgentEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("session.bound"),
    externalSessionId: z.string().min(1),
    externalRunId: z.string().min(1),
    model: z.string().optional(),
    sessionFilePath: z.string().optional(),
    ts: z.number(),
  }),
  z.object({
    type: z.literal("status"),
    status: z.enum([
      "running",
      "waiting_permission",
      "waiting_input",
      "completed",
      "failed",
      "cancelled",
    ]),
    label: z.string().optional(),
    ts: z.number(),
  }),
  z.object({
    type: z.literal("text.delta"),
    channel: z.enum(["output", "thought"]),
    delta: z.string(),
    ts: z.number(),
  }),
  z.object({
    type: z.literal("tool.activity"),
    callId: z.string().min(1),
    name: z.string().min(1),
    kind: z.string().optional(),
    phase: z.enum(["started", "updated", "completed", "failed"]),
    input: z.unknown().optional(),
    output: z.string().optional(),
    diff: z
      .object({
        path: z.string(),
        oldText: z.string().optional(),
        newText: z.string().optional(),
        unified: z.string().optional(),
      })
      .optional(),
    autoReviewed: z.boolean().optional(),
    ts: z.number(),
  }),
  z.object({
    type: z.literal("plan.updated"),
    steps: z.array(
      z.object({
        id: z.string(),
        title: z.string(),
        status: z.enum(["pending", "in_progress", "completed", "failed"]),
      }),
    ),
    ts: z.number(),
  }),
  z.object({
    type: z.literal("permission.requested"),
    requestId: z.string().min(1),
    toolName: z.string().min(1),
    kind: z.enum(["command", "edit", "network", "mcp", "other"]),
    title: z.string().min(1),
    command: z.string().optional(),
    filePath: z.string().optional(),
    diff: z.string().optional(),
    rawInput: z.unknown().optional(),
    options: z.array(
      z.object({
        id: z.string(),
        label: z.string(),
        kind: z.enum(["allow_once", "allow_always", "deny"]),
      }),
    ),
    ts: z.number(),
  }),
  z.object({
    type: z.literal("input.requested"),
    requestId: z.string().min(1),
    prompt: z.string().min(1),
    choices: z.array(z.string()).optional(),
    inputKind: z.enum(["question", "select", "confirm", "text", "auth"]),
    ts: z.number(),
  }),
  z.object({
    type: z.literal("artifact"),
    kind: z.enum(["pr", "commit", "diff", "file", "url"]),
    title: z.string().min(1),
    uri: z.string().optional(),
    meta: z.record(z.string(), z.unknown()).optional(),
    ts: z.number(),
  }),
  z.object({
    type: z.literal("usage"),
    inputTokens: z.number().optional(),
    outputTokens: z.number().optional(),
    cachedTokens: z.number().optional(),
    reasoningTokens: z.number().optional(),
    costUsdMicros: z.number().optional(),
    contextWindow: z.number().optional(),
    model: z.string().optional(),
    ts: z.number(),
  }),
  z.object({
    type: z.literal("cursor"),
    cursor: z.string(),
    ts: z.number(),
  }),
  z.object({
    type: z.literal("run.terminal"),
    outcome: z.enum(["completed", "failed", "cancelled"]),
    summary: z.string().optional(),
    error: z.string().optional(),
    exitCode: z.number().optional(),
    structuredOutput: z.unknown().optional(),
    ts: z.number(),
  }),
]);

export const DesktopEventSchema = z.object({
  hostId: z.string().trim().min(1).max(128),
  commandId: z.string().trim().min(1).optional(),
  commandStatus: z.enum(["acked", "failed"]).optional(),
  result: z.record(z.string(), z.unknown()).optional(),
  sessionId: z.string().trim().min(1).optional(),
  runId: z.string().trim().min(1).optional(),
  event: BgAgentEventSchema.optional(),
});

export const PreSaveProbeSchema = z.object({
  driver: BackgroundAgentDriverSchema,
  executionLocality: ExecutionLocalitySchema,
  name: z.string().trim().min(1).max(80).default("Draft Agent"),
  slug: z.string().trim().min(1).max(64).default("draft-agent"),
  authMode: AuthModeSchema.default("api_key"),
  endpointUrl: z
    .preprocess(
      (value) =>
        typeof value === "string" && value.trim() === "" ? null : value,
      z.string().trim().min(1).max(2048).nullable().optional(),
    )
    .optional(),
  commandConfig: BackgroundAgentCommandConfigSchema.nullable().optional(),
  remoteConfig: BackgroundAgentRemoteConfigSchema.nullable().optional(),
  outboundSecret: z.string().min(1).max(8192).optional(),
  webhookSecret: z.string().min(1).max(8192).optional(),
  deviceKey: z.string().min(1).max(16_384).optional(),
});

export class ResponseTooLargeError extends Error {
  constructor() {
    super("Fetched manifest exceeds the 256 KiB limit.");
    this.name = "ResponseTooLargeError";
  }
}

export async function readBoundedResponseBytes(
  response: Response,
  maxBytes: number,
): Promise<Uint8Array> {
  const headerLen = response.headers.get("content-length");
  if (headerLen !== null) {
    const parsed = Number(headerLen);
    if (Number.isFinite(parsed) && parsed > maxBytes) {
      await response.body?.cancel().catch(() => undefined);
      throw new ResponseTooLargeError();
    }
  }

  if (!response.body) {
    return new Uint8Array(0);
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new ResponseTooLargeError();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * Feature flag resolver: reads `SUPABOTS_BACKGROUND_AGENTS_ENABLED`, defaulting to `true` in
 * `personal` edition and `false` in `team` edition when unset.
 */
export function parseBackgroundAgentsEnabled(
  edition: Edition,
  env: Record<string, string | undefined> = process.env,
): boolean {
  const raw = env.SUPABOTS_BACKGROUND_AGENTS_ENABLED?.trim().toLowerCase();
  if (raw === "true" || raw === "1") return true;
  if (raw === "false" || raw === "0") return false;
  return edition === "personal";
}

/**
 * Strict prefix & parsed URL pinning for non-admin `/registry/import` URL fetches.
 * Blocks host-suffix spoofing (`cdn.agentclientprotocol.com.evil.com`), path traversal
 * (`/registry/../secret`), custom ports, and non-HTTPS schemes.
 */
export function isPinnedOfficialAcpRegistryUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed.startsWith(OFFICIAL_ACP_REGISTRY_PREFIX)) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  if (parsed.hostname.toLowerCase() !== "cdn.agentclientprotocol.com") {
    return false;
  }
  if (parsed.port !== "") return false;
  if (parsed.username !== "" || parsed.password !== "") return false;
  if (!parsed.pathname.startsWith("/registry/")) return false;
  if (trimmed.includes("..") || parsed.pathname.includes("..")) return false;
  return true;
}

export function isLoopbackCallbackBaseUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    return isLoopbackHost(host) || host === "0.0.0.0" || host === "::";
  } catch {
    return false;
  }
}

export function verifyDesktopHostToken(
  expectedToken: string | undefined,
  offeredHeader: string | undefined,
): boolean {
  const expected = expectedToken?.trim();
  if (!expected || !offeredHeader) return false;
  const a = Buffer.from(offeredHeader);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function handleRouteError(
  context: Context<{ Variables: AppVariables }>,
  error: unknown,
): Response {
  context.header("Cache-Control", "no-store");
  if (error instanceof BgAgentValidationError) {
    return context.json({ error: error.message }, 400);
  }
  if (error instanceof BgAgentTosViolationError) {
    return context.json({ error: error.message, code: error.code }, 422);
  }
  if (error instanceof BgAgentEndpointError) {
    return context.json({ error: error.message, code: error.code }, 422);
  }
  if (error instanceof BgAgentForbiddenError) {
    return context.json({ error: error.message }, 403);
  }
  if (error instanceof BgAgentNotFoundError) {
    return context.json({ error: error.message }, 404);
  }
  if (error instanceof BgAgentConflictError) {
    return context.json({ error: error.message }, 409);
  }
  if (error instanceof BgStreamSubscriberLimitError) {
    return context.json({ error: error.message }, 429);
  }
  if (error instanceof EndpointNotAllowedError) {
    return context.json(
      { error: error.message, code: "endpoint_not_allowed" },
      422,
    );
  }
  throw error;
}

export async function readJsonBody(
  context: Context<{ Variables: AppVariables }>,
): Promise<unknown> {
  try {
    return await context.req.json();
  } catch {
    throw new BgAgentValidationError("Request body must be valid JSON.");
  }
}

export async function readOptionalJsonBody(
  context: Context<{ Variables: AppVariables }>,
): Promise<unknown> {
  const raw = await context.req.text();
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new BgAgentValidationError("Request body must be valid JSON.");
  }
}

function extractLoginCommand(
  loginHint: string | undefined,
  binary: string,
): string {
  if (loginHint) {
    const match = /`([^`]+)`/.exec(loginHint);
    if (match?.[1]?.trim()) {
      return match[1].trim();
    }
  }
  return `${binary} login`;
}

function buildAuthHint(entry: RawDetectedLocalAgent): string {
  if (entry.authStatus === "ready") {
    switch (entry.authSource) {
      case "cli_status":
        return "Signed in locally (CLI auth verified)";
      case "config_file":
        return "Local credentials detected";
      case "env_var":
        return "API key configured in environment";
      default:
        return "Ready to connect";
    }
  }
  return entry.loginHint ?? "Sign in locally to enable this agent.";
}

function toDetectedLocalCliDto(
  entry: RawDetectedLocalAgent,
  registeredByKey: ReadonlyMap<string, string>,
): DetectedLocalCliDto | null {
  if (!entry.installed || !entry.binary || !entry.binaryPath) {
    return null;
  }
  const manifest = getBuiltinBackgroundAgentManifest(entry.id);
  const spawnCmd = manifest?.local?.spawn.command;
  const command =
    spawnCmd && spawnCmd !== "$DETECTED" ? spawnCmd : entry.binary;
  const args = manifest?.local?.spawn.args
    ? [...manifest.local.spawn.args]
    : [...entry.defaultArgs];
  const registeredAgentId = registeredByKey.get(entry.id) ?? null;

  return {
    id: entry.id,
    manifestId: entry.id,
    name: entry.name,
    driver: entry.driver,
    ...(entry.nativeUpgradeDriver
      ? { nativeUpgradeDriver: entry.nativeUpgradeDriver }
      : {}),
    mark: manifest?.mark ?? null,
    binaryPath: entry.binaryPath,
    command,
    args,
    version: entry.version ?? null,
    authStatus: entry.authStatus,
    ...(entry.authSource ? { authSource: entry.authSource } : {}),
    authHint: buildAuthHint(entry),
    loginCommand: extractLoginCommand(entry.loginHint, entry.binary),
    alreadyEnabled: registeredAgentId !== null,
    registeredAgentId,
    worktreeSupported: manifest?.local?.worktree?.supported ?? true,
  };
}

export function createDetectLocalResolver(deps: {
  store: BgAgentRegistryStore;
  isLocalHostDetectAllowed: () => boolean;
  detectLocalFn?: (
    options?: DetectLocalOptions,
  ) => Promise<RawDetectedLocalAgent[]>;
  detectLocalCacheTtlMs?: number;
}) {
  const detectLocalFn = deps.detectLocalFn ?? detectLocalClis;
  const detectLocalCacheTtlMs =
    deps.detectLocalCacheTtlMs ?? DEFAULT_DETECT_LOCAL_CACHE_TTL_MS;
  let detectLocalCache: {
    results: RawDetectedLocalAgent[];
    scannedAt: string;
    expiresAt: number;
  } | null = null;
  let detectLocalInFlight: Promise<{
    results: RawDetectedLocalAgent[];
    scannedAt: string;
  }> | null = null;

  return async (
    actor: Context<{ Variables: AppVariables }>["var"]["actor"],
    options: {
      forceRescan: boolean;
      knownAgents?: readonly {
        id: string;
        manifestId: string | null;
        slug: string;
      }[];
    },
  ): Promise<{
    detected: DetectedLocalCliDto[];
    scope: "local_host" | "desktop_only";
    cached: boolean;
    scannedAt: string | null;
  }> => {
    if (!deps.isLocalHostDetectAllowed()) {
      return {
        detected: [],
        scope: "desktop_only",
        cached: false,
        scannedAt: null,
      };
    }

    const nowMs = Date.now();
    let rawResults: RawDetectedLocalAgent[];
    let scannedAt: string;
    let cached = false;

    if (
      !options.forceRescan &&
      detectLocalCache &&
      nowMs < detectLocalCache.expiresAt
    ) {
      rawResults = detectLocalCache.results;
      scannedAt = detectLocalCache.scannedAt;
      cached = true;
    } else if (!options.forceRescan && detectLocalInFlight) {
      const shared = await detectLocalInFlight;
      rawResults = shared.results;
      scannedAt = shared.scannedAt;
      cached = true;
    } else {
      const scanPromise = (async () => {
        const results = await detectLocalFn();
        const completedAt = Date.now();
        const ts = new Date(completedAt).toISOString();
        detectLocalCache = {
          results,
          scannedAt: ts,
          expiresAt: completedAt + Math.max(0, detectLocalCacheTtlMs),
        };
        return { results, scannedAt: ts };
      })();
      if (!options.forceRescan) {
        detectLocalInFlight = scanPromise;
      }
      try {
        const fresh = await scanPromise;
        rawResults = fresh.results;
        scannedAt = fresh.scannedAt;
      } finally {
        if (detectLocalInFlight === scanPromise) {
          detectLocalInFlight = null;
        }
      }
    }

    const registeredAgents =
      options.knownAgents ?? (await deps.store.list(actor));
    const registeredByKey = new Map<string, string>();
    for (const agent of registeredAgents) {
      if (agent.manifestId && !registeredByKey.has(agent.manifestId)) {
        registeredByKey.set(agent.manifestId, agent.id);
      }
      if (!registeredByKey.has(agent.slug)) {
        registeredByKey.set(agent.slug, agent.id);
      }
    }

    const detected: DetectedLocalCliDto[] = [];
    for (const entry of rawResults) {
      const mapped = toDetectedLocalCliDto(entry, registeredByKey);
      if (mapped) detected.push(mapped);
    }

    return {
      detected,
      scope: "local_host",
      cached,
      scannedAt,
    };
  };
}

export type RegistryFetchOptions = {
  allowPrivateHosts?: boolean;
  allowedHosts?: ReadonlySet<string>;
  thisMachineHost?: string;
  fetchImpl?: typeof fetch;
  createWebSocketImpl?: (
    url: string,
    headers?: Record<string, string>,
  ) => WebSocket;
  dnsLookup?: DnsLookup;
};

export function createPinnedRegistryFetcher(
  registryFetchOptions?: RegistryFetchOptions,
) {
  return async (initialUrl: string): Promise<Response> => {
    const doFetch = registryFetchOptions?.fetchImpl ?? fetch;
    let current = initialUrl;

    for (let hop = 0; hop <= MAX_PINNED_REDIRECTS; hop += 1) {
      if (!isPinnedOfficialAcpRegistryUrl(current)) {
        throw new BgAgentForbiddenError(
          `Only official ACP Registry URLs (${OFFICIAL_ACP_REGISTRY_PREFIX}...) may be fetched directly. Paste custom manifest JSON instead.`,
        );
      }

      // Non-admin pinned imports never inherit allowPrivateHosts or allowedHosts.
      const dnsVerdict = await checkAgentEndpointDns(current, {
        allowPrivateHosts: false,
        ...(registryFetchOptions?.dnsLookup
          ? { dnsLookup: registryFetchOptions.dnsLookup }
          : {}),
      });
      if (!dnsVerdict.allowed) {
        throw new EndpointNotAllowedError(dnsVerdict.reason);
      }

      const response = await doFetch(dnsVerdict.url, {
        method: "GET",
        headers: { Accept: "application/json" },
        redirect: "manual",
        signal: AbortSignal.timeout(REGISTRY_FETCH_TIMEOUT_MS),
      });

      if (!REDIRECT_STATUSES.has(response.status)) {
        return response;
      }

      await response.body?.cancel().catch(() => undefined);
      const location = response.headers.get("location");
      if (!location) {
        throw new BgAgentForbiddenError(
          "Registry redirect missing Location header.",
        );
      }

      let next: string;
      try {
        next = new URL(location, dnsVerdict.url).toString();
      } catch {
        throw new BgAgentForbiddenError(
          "Registry redirect carried a malformed Location header.",
        );
      }

      if (!isPinnedOfficialAcpRegistryUrl(next)) {
        throw new BgAgentForbiddenError(
          `Registry redirect left the official ACP Registry prefix (${OFFICIAL_ACP_REGISTRY_PREFIX}) and was refused.`,
        );
      }
      current = next;
    }

    throw new BgAgentForbiddenError(
      `Registry URL redirected more than ${MAX_PINNED_REDIRECTS} times.`,
    );
  };
}

export function createSseStreamHandler(deps: {
  runtime?: BackgroundAgentRuntime;
  keepaliveMs: number;
}) {
  return (context: Context<{ Variables: AppVariables }>) => {
    if (!deps.runtime) {
      return context.json({ error: "Runtime not configured." }, 503);
    }
    const ownerUserId = context.var.actor.id;
    const signal = context.req.raw.signal;
    const streamBus = deps.runtime.streamBus;

    let closed = false;
    let pingTimer: ReturnType<typeof setInterval> | null = null;
    let controllerRef: ReadableStreamDefaultController<Uint8Array> | null =
      null;
    const queued: Uint8Array[] = [];
    let unsubscribe = () => {};

    const cleanup = () => {
      if (closed) return;
      closed = true;
      if (pingTimer) {
        clearInterval(pingTimer);
        pingTimer = null;
      }
      unsubscribe();
      signal.removeEventListener("abort", cleanup);
      if (controllerRef) {
        try {
          controllerRef.close();
        } catch {
          // Stream already closed.
        }
        controllerRef = null;
      }
    };

    const enqueueEvent = (event: BgStreamEvent) => {
      if (closed) return;
      const frame = sseEncoder.encode(
        `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
      );
      if (!controllerRef) {
        if (queued.length >= MAX_PENDING_SSE_FRAMES) {
          cleanup();
          return;
        }
        queued.push(frame);
        return;
      }
      try {
        controllerRef.enqueue(frame);
      } catch {
        cleanup();
      }
    };

    try {
      unsubscribe = streamBus.subscribe(ownerUserId, enqueueEvent);
    } catch (error) {
      return handleRouteError(context, error);
    }

    signal.addEventListener("abort", cleanup);

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controllerRef = controller;
        enqueueEvent({
          type: "connected",
          ts: deps.runtime?.now().toISOString() ?? new Date().toISOString(),
        });
        for (const frame of queued.splice(0)) {
          try {
            controller.enqueue(frame);
          } catch {
            cleanup();
            return;
          }
        }
        pingTimer = setInterval(() => {
          if (closed || !controllerRef) return;
          try {
            controllerRef.enqueue(sseEncoder.encode(": ping\n\n"));
          } catch {
            cleanup();
          }
        }, deps.keepaliveMs);
      },
      cancel() {
        cleanup();
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-store, no-transform",
        Connection: "keep-alive",
      },
    });
  };
}

export function createPreSaveProbeHandler(deps: {
  runtime?: BackgroundAgentRuntime;
  isLocalHostDetectAllowed: () => boolean;
  registryFetchOptions?: RegistryFetchOptions;
  adminGuardedFetch: ReturnType<typeof createAgentFetch>;
  probeGuardedWsFactory: ReturnType<typeof createAgentWebSocketFactory>;
}) {
  return async (context: Context<{ Variables: AppVariables }>) => {
    try {
      if (!deps.runtime) {
        return context.json({ error: "Runtime not configured." }, 503);
      }
      const body = await readJsonBody(context);
      const parsed = PreSaveProbeSchema.safeParse(body);
      if (!parsed.success) {
        return context.json(
          {
            error: parsed.error.issues[0]?.message ?? "Invalid probe request.",
          },
          400,
        );
      }
      const data = parsed.data;
      if (!isDriverLocalityCompatible(data.driver, data.executionLocality)) {
        throw new BgAgentValidationError(
          `Driver "${data.driver}" is not compatible with executionLocality "${data.executionLocality}".`,
        );
      }
      if (
        !deps.isLocalHostDetectAllowed() &&
        driverRunsHostSubprocess(data.driver, data.executionLocality)
      ) {
        throw new BgAgentForbiddenError(
          "Local host Background Agent probes are disabled on hosted team deployments. Use a Desktop bridge or remote gateway instead.",
        );
      }
      let normalizedEndpoint: string | null = null;
      if (data.endpointUrl) {
        const trimmed = data.endpointUrl.trim();
        const isWs = /^wss?:/i.test(trimmed);
        const verdict = isWs
          ? await checkAgentWsEndpointDns(trimmed, {
              allowPrivateHosts:
                deps.registryFetchOptions?.allowPrivateHosts ?? false,
              allowedHosts: deps.registryFetchOptions?.allowedHosts,
              thisMachineHost: deps.registryFetchOptions?.thisMachineHost,
              dnsLookup: deps.registryFetchOptions?.dnsLookup,
            })
          : await checkAgentEndpointDns(trimmed, {
              allowPrivateHosts:
                deps.registryFetchOptions?.allowPrivateHosts ?? false,
              allowedHosts: deps.registryFetchOptions?.allowedHosts,
              dnsLookup: deps.registryFetchOptions?.dnsLookup,
            });
        if (!verdict.allowed) {
          throw new EndpointNotAllowedError(verdict.reason);
        }
        normalizedEndpoint = verdict.url;
      } else if (data.executionLocality === "remote_http") {
        throw new BgAgentValidationError(
          "Remote background agents require an endpointUrl to probe.",
        );
      }

      const driver = deps.runtime.driverRegistry.require(data.driver);
      const probeConnectionId = `probe-draft-${randomUUID()}`;
      let ssrfRefusal: EndpointNotAllowedError | null = null;
      const probeFetch = (async (
        input: Parameters<typeof fetch>[0],
        init?: Parameters<typeof fetch>[1],
      ) => {
        try {
          const targetUrl =
            typeof input === "string"
              ? input
              : input instanceof URL
                ? input.toString()
                : input.url;
          return await deps.adminGuardedFetch(targetUrl, init);
        } catch (err) {
          if (err instanceof EndpointNotAllowedError) {
            ssrfRefusal = err;
          }
          throw err;
        }
      }) as typeof fetch;
      const probeCreateWebSocket = async (
        wsUrl: string,
        headers?: Record<string, string>,
      ): Promise<WebSocket> => {
        try {
          return await deps.probeGuardedWsFactory(wsUrl, headers);
        } catch (err) {
          if (err instanceof EndpointNotAllowedError) {
            ssrfRefusal = err;
          }
          throw err;
        }
      };
      const startedAt = Date.now();
      let rawResult: Awaited<ReturnType<typeof driver.probe>>;
      try {
        rawResult = await driver.probe({
          connectionId: probeConnectionId,
          slug: data.slug,
          name: data.name,
          driver: data.driver,
          executionLocality: data.executionLocality,
          authMode: data.authMode,
          endpointUrl: normalizedEndpoint,
          commandConfig: data.commandConfig ?? null,
          remoteConfig: data.remoteConfig
            ? {
                profile: data.remoteConfig.profile,
                agentId: data.remoteConfig.agentId,
                ...(data.remoteConfig.sessionKeyPrefix !== undefined
                  ? { sessionKeyPrefix: data.remoteConfig.sessionKeyPrefix }
                  : {}),
                ...(data.remoteConfig.transportMode !== undefined
                  ? { transportMode: data.remoteConfig.transportMode }
                  : {}),
                ...(data.remoteConfig.modelOverride !== undefined
                  ? { modelOverride: data.remoteConfig.modelOverride }
                  : {}),
                ...(data.remoteConfig.permissionMode !== undefined
                  ? { permissionMode: data.remoteConfig.permissionMode }
                  : {}),
                allowTokenOnlyPush: data.remoteConfig.allowTokenOnlyPush,
                ...(data.remoteConfig.endpoints !== undefined
                  ? { endpoints: data.remoteConfig.endpoints }
                  : {}),
                ...(data.remoteConfig.a2aVersion !== undefined
                  ? { a2aVersion: data.remoteConfig.a2aVersion }
                  : {}),
                ...(data.remoteConfig.httpFallbackOnly !== undefined
                  ? { httpFallbackOnly: data.remoteConfig.httpFallbackOnly }
                  : data.remoteConfig.transportMode === "http_responses" ||
                      data.remoteConfig.transportMode === "hooks_agent"
                    ? { httpFallbackOnly: true }
                    : {}),
                ...(data.remoteConfig.customHeaders !== undefined
                  ? { customHeaders: data.remoteConfig.customHeaders }
                  : {}),
              }
            : null,
          secrets: {
            outboundToken: data.outboundSecret ?? null,
            webhookSecret: data.webhookSecret ?? null,
            devicePrivateKeyPem: data.deviceKey ?? null,
          },
          fetchFn: probeFetch,
          createWebSocket: probeCreateWebSocket,
        });
      } finally {
        await driver.disposeConnection?.(probeConnectionId).catch(() => {});
      }
      if (ssrfRefusal) {
        throw ssrfRefusal;
      }
      const latencyMs = Math.max(0, Date.now() - startedAt);
      return context.json({
        ...rawResult,
        latencyMs: rawResult.latencyMs ?? latencyMs,
      });
    } catch (error) {
      return handleRouteError(context, error);
    }
  };
}
