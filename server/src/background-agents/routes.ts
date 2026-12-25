import { randomUUID, timingSafeEqual } from "node:crypto";
import {
  BackgroundAgentCommandConfigSchema,
  BackgroundAgentDriverSchema,
  BackgroundAgentRemoteConfigSchema,
  driverRunsHostSubprocess,
  ExecutionLocalitySchema,
  getBuiltinBackgroundAgentManifest,
  isDriverLocalityCompatible,
  listBuiltinBackgroundAgentManifests,
  OPEN_SESSION_STATUSES,
  parseOrAdaptBackgroundAgentManifest,
  SessionStatusSchema,
} from "@openbot/shared/background-agents";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import {
  checkAgentEndpointDns,
  checkAgentWsEndpointDns,
  createAgentFetch,
  createAgentWebSocketFactory,
  type DnsLookup,
  EndpointNotAllowedError,
} from "../agents/endpoint";
import { type AppVariables, requireAdmin } from "../auth/guards";
import { currentEdition, type Edition } from "../edition";
import type { BgCallbackIngress } from "./callbacks";
import {
  type DetectLocalOptions,
  detectLocalBackgroundAgents as detectLocalClis,
  type DetectedLocalAgent as RawDetectedLocalAgent,
} from "./drivers/detect-local";
import type { BgAgentEvent } from "./drivers/types";
import {
  BgAgentConflictError,
  BgAgentEndpointError,
  BgAgentForbiddenError,
  BgAgentNotFoundError,
  BgAgentTosViolationError,
  BgAgentValidationError,
} from "./errors";
import { type BgStreamEvent, BgStreamSubscriberLimitError } from "./events";
import type { McpCallbackServer } from "./mcp-callback";
import type { BackgroundAgentRuntime } from "./runtime";
import type {
  BgAgentRegistryStore,
  CreateBackgroundAgentInput,
  UpdateBackgroundAgentInput,
} from "./store";

export const OFFICIAL_ACP_REGISTRY_PREFIX =
  "https://cdn.agentclientprotocol.com/registry/";

const MAX_BODY_BYTES = 256 * 1024;
const MAX_PINNED_REDIRECTS = 3;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const REGISTRY_FETCH_TIMEOUT_MS = 10_000;
const DEFAULT_SSE_KEEPALIVE_MS = 8_000;
const DEFAULT_DETECT_LOCAL_CACHE_TTL_MS = 30_000;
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

/**
 * Edition boundary resolver for local-host CLI scanning:
 * enabled in `personal` edition or when explicitly opted in via
 * `SUPABOTS_ALLOW_LOCAL_BACKGROUND_AGENTS=true|1`.
 * Hosted `team` deployments NEVER scan server host binaries by default.
 */
export function parseAllowLocalHostDetect(
  edition: Edition,
  env: Record<string, string | undefined> = process.env,
): boolean {
  const raw = env.SUPABOTS_ALLOW_LOCAL_BACKGROUND_AGENTS?.trim().toLowerCase();
  if (raw === "true" || raw === "1") return true;
  if (raw === "false" || raw === "0") return false;
  return edition === "personal";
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

class ResponseTooLargeError extends Error {
  constructor() {
    super("Fetched manifest exceeds the 256 KiB limit.");
    this.name = "ResponseTooLargeError";
  }
}

async function readBoundedResponseBytes(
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

export type BackgroundAgentRouteDeps = {
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  store: BgAgentRegistryStore;
  /** Optional deep runtime (enables sessions, actions, SSE stream, probe, and desktop outbox). */
  runtime?: BackgroundAgentRuntime;
  /** Optional triple-channel callback ingress (enables Claude hooks & signed webhooks). */
  ingress?: BgCallbackIngress;
  /** Optional Streamable HTTP MCP callback server (enables `/mcp/:sessionId` & `/mcp/connections/:id`). */
  mcp?: McpCallbackServer;
  /** Optional Desktop host shared secret for `GET /desktop/next` & `POST /desktop/event`. */
  desktopHostToken?: string;
  /** SSE keepalive interval in ms (injectable for tests). */
  sseKeepaliveMs?: number;
  /** Explicit feature flag override (defaults to `parseBackgroundAgentsEnabled(currentEdition())`). */
  enabled?: boolean;
  /** Optional edition override for local-CLI detection boundary checks (defaults to `currentEdition()`). */
  edition?: Edition;
  /** Explicit local-host CLI detection opt-in override (defaults to `parseAllowLocalHostDetect(edition)`). */
  allowLocalHostDetect?: boolean;
  /** Injectable local CLI detector (defaults to `detectLocalClis`). */
  detectLocalFn?: (
    options?: DetectLocalOptions,
  ) => Promise<RawDetectedLocalAgent[]>;
  /** TTL for in-memory `GET /detect-local` cache in ms (default 30s). */
  detectLocalCacheTtlMs?: number;
  /** Optional origin guard middleware applied to `POST /detect-local` when mounted standalone. */
  originGuard?: MiddlewareHandler;
  /** Optional SSRF fetch & WS options for `/registry/import` and `/probe` (injectable in tests). */
  registryFetchOptions?: {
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
};

const ImportRequestSchema = z
  .object({
    url: z.string().trim().min(1).max(2048).optional(),
    agentId: z.string().trim().min(1).max(64).optional(),
    manifest: z.unknown().optional(),
  })
  .refine((data) => data.url !== undefined || data.manifest !== undefined, {
    message: "Provide either a manifest JSON object or an import URL.",
  });

const TokenActionSchema = z.object({
  action: z.enum(["rotate", "revoke"]),
  target: z.enum(["callback_token", "webhook_secret"]),
  secret: z.string().min(1).max(8192).optional(),
});

const ReplaceBotGrantsSchema = z.object({
  backgroundAgentIds: z.array(z.string().trim().min(1)).max(100),
});

const SessionActionSchema = z.discriminatedUnion("action", [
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

const BgAgentEventSchema = z.discriminatedUnion("type", [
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

const DesktopEventSchema = z.object({
  hostId: z.string().trim().min(1).max(128),
  commandId: z.string().trim().min(1).optional(),
  commandStatus: z.enum(["acked", "failed"]).optional(),
  result: z.record(z.string(), z.unknown()).optional(),
  sessionId: z.string().trim().min(1).optional(),
  runId: z.string().trim().min(1).optional(),
  event: BgAgentEventSchema.optional(),
});

const PreSaveProbeSchema = z.object({
  driver: BackgroundAgentDriverSchema,
  executionLocality: ExecutionLocalitySchema,
  name: z.string().trim().min(1).max(80).default("Draft Agent"),
  slug: z.string().trim().min(1).max(64).default("draft-agent"),
  authMode: z
    .enum([
      "consumer_oauth",
      "api_key",
      "enterprise_cloud",
      "service_token",
      "none",
    ])
    .default("api_key"),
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

function verifyDesktopHostToken(
  expectedToken: string | undefined,
  offeredHeader: string | undefined,
): boolean {
  const expected = expectedToken?.trim();
  if (!expected || !offeredHeader) return false;
  const a = Buffer.from(offeredHeader);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function handleError(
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

async function readJsonBody(
  context: Context<{ Variables: AppVariables }>,
): Promise<unknown> {
  try {
    return await context.req.json();
  } catch {
    throw new BgAgentValidationError("Request body must be valid JSON.");
  }
}

export function createBackgroundAgentRoutes(deps: BackgroundAgentRouteDeps) {
  const app = new Hono<{ Variables: AppVariables }>();
  const keepaliveMs = deps.sseKeepaliveMs ?? DEFAULT_SSE_KEEPALIVE_MS;

  app.use("*", async (context, next) => {
    context.header("Cache-Control", "no-store");
    const enabled =
      deps.enabled ?? parseBackgroundAgentsEnabled(currentEdition());
    if (!enabled) {
      return context.json(
        { error: "Background Agents are not enabled on this deployment." },
        404,
      );
    }
    await next();
  });

  const limitBody = bodyLimit({
    maxSize: MAX_BODY_BYTES,
    onError: (context) => {
      context.header("Cache-Control", "no-store");
      return context.json(
        { error: "Request body exceeds the 256 KiB limit." },
        413,
      );
    },
  });

  // ===========================================================================
  // MACHINE-AUTHENTICATED ROUTES (NO `requireUser` — dual-factor / token / desktopHostToken)
  // ===========================================================================

  // POST /api/background-agents/mcp/connections/:backgroundAgentId
  app.post(
    "/mcp/connections/:backgroundAgentId",
    limitBody,
    async (context) => {
      if (!deps.mcp) {
        return context.json(
          { error: "MCP callback server is not configured." },
          503,
        );
      }
      const rawBody = await context.req.text();
      const res = await deps.mcp.handleConnectionMcp({
        backgroundAgentId: context.req.param("backgroundAgentId"),
        rawBody,
        headers: context.req.raw.headers,
      });
      if (res.retryAfterSec) {
        context.header("Retry-After", String(res.retryAfterSec));
      }
      return context.json(res.body, res.status as 200 | 400 | 401 | 413 | 429);
    },
  );

  // POST /api/background-agents/mcp/:sessionId
  app.post("/mcp/:sessionId", limitBody, async (context) => {
    if (!deps.mcp) {
      return context.json(
        { error: "MCP callback server is not configured." },
        503,
      );
    }
    const rawBody = await context.req.text();
    const res = await deps.mcp.handleSessionMcp({
      sessionId: context.req.param("sessionId"),
      rawBody,
      headers: context.req.raw.headers,
      signal: context.req.raw.signal,
    });
    if (res.retryAfterSec) {
      context.header("Retry-After", String(res.retryAfterSec));
    }
    return context.json(res.body, res.status as 200 | 400 | 401 | 413 | 429);
  });

  // POST /api/background-agents/hooks/claude/:sessionId/:event
  app.post("/hooks/claude/:sessionId/:event", limitBody, async (context) => {
    if (!deps.ingress) {
      return context.json(
        { error: "Callback ingress is not configured." },
        503,
      );
    }
    const rawBody = await context.req.text();
    const res = await deps.ingress.handleClaudeHook({
      sessionId: context.req.param("sessionId"),
      eventName: context.req.param("event"),
      rawBody,
      headers: context.req.raw.headers,
    });
    if (res.retryAfterSec) {
      context.header("Retry-After", String(res.retryAfterSec));
    }
    return context.json(res.body, res.status as 200 | 400 | 401 | 413 | 429);
  });

  // POST /api/background-agents/callbacks/connections/:backgroundAgentId
  app.post(
    "/callbacks/connections/:backgroundAgentId",
    limitBody,
    async (context) => {
      if (!deps.ingress) {
        return context.json(
          { error: "Callback ingress is not configured." },
          503,
        );
      }
      const rawBody = await context.req.text();
      const res = await deps.ingress.handleConnectionWebhook({
        backgroundAgentId: context.req.param("backgroundAgentId"),
        rawBody,
        headers: context.req.raw.headers,
      });
      if (res.retryAfterSec) {
        context.header("Retry-After", String(res.retryAfterSec));
      }
      return context.json(
        res.body,
        res.status as 200 | 400 | 401 | 403 | 413 | 422 | 429,
      );
    },
  );

  // POST /api/background-agents/callbacks/:sessionId
  app.post("/callbacks/:sessionId", limitBody, async (context) => {
    if (!deps.ingress) {
      return context.json(
        { error: "Callback ingress is not configured." },
        503,
      );
    }
    const rawBody = await context.req.text();
    const res = await deps.ingress.handleSessionWebhook({
      sessionId: context.req.param("sessionId"),
      rawBody,
      headers: context.req.raw.headers,
    });
    if (res.retryAfterSec) {
      context.header("Retry-After", String(res.retryAfterSec));
    }
    return context.json(res.body, res.status as 200 | 400 | 401 | 413 | 429);
  });

  // GET /api/background-agents/desktop/next (behind `desktopHostToken`)
  app.get("/desktop/next", async (context) => {
    if (
      !verifyDesktopHostToken(
        deps.desktopHostToken,
        context.req.header("x-openbot-desktop-host-token"),
      )
    ) {
      return context.json({ error: "Unauthorized desktop host." }, 401);
    }
    if (!deps.runtime) {
      return context.json({ error: "Runtime not configured." }, 503);
    }
    const hostId = context.req.query("hostId")?.trim();
    if (!hostId) {
      return context.json(
        { error: "hostId query parameter is required." },
        400,
      );
    }
    const limitRaw = Number.parseInt(context.req.query("limit") ?? "5", 10);
    const commands = await deps.runtime.leaseNextHostCommand({
      hostId,
      limit: Number.isFinite(limitRaw) ? limitRaw : 5,
    });
    return context.json({ commands });
  });

  // POST /api/background-agents/desktop/event (behind `desktopHostToken`)
  app.post("/desktop/event", limitBody, async (context) => {
    if (
      !verifyDesktopHostToken(
        deps.desktopHostToken,
        context.req.header("x-openbot-desktop-host-token"),
      )
    ) {
      return context.json({ error: "Unauthorized desktop host." }, 401);
    }
    if (!deps.runtime) {
      return context.json({ error: "Runtime not configured." }, 503);
    }
    let body: unknown;
    try {
      body = await context.req.json();
    } catch {
      return context.json({ error: "Request body must be valid JSON." }, 400);
    }
    const parsed = DesktopEventSchema.safeParse(body);
    if (!parsed.success) {
      return context.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid desktop event.",
        },
        400,
      );
    }
    try {
      const result = await deps.runtime.recordHostEvent({
        hostId: parsed.data.hostId,
        commandId: parsed.data.commandId,
        commandStatus: parsed.data.commandStatus,
        result: parsed.data.result,
        sessionId: parsed.data.sessionId,
        runId: parsed.data.runId,
        event: parsed.data.event as BgAgentEvent | undefined,
      });
      return context.json(result);
    } catch (error) {
      return handleError(context, error);
    }
  });

  // ===========================================================================
  // USER-AUTHENTICATED ROUTES (explicit `deps.requireUser` on every route!)
  // ===========================================================================

  const adminGuardedFetch = createAgentFetch({
    allowPrivateHosts: deps.registryFetchOptions?.allowPrivateHosts ?? false,
    ...(deps.registryFetchOptions?.allowedHosts
      ? { allowedHosts: deps.registryFetchOptions.allowedHosts }
      : {}),
    ...(deps.registryFetchOptions?.thisMachineHost
      ? { thisMachineHost: deps.registryFetchOptions.thisMachineHost }
      : {}),
    ...(deps.registryFetchOptions?.fetchImpl
      ? { fetchImpl: deps.registryFetchOptions.fetchImpl }
      : {}),
    ...(deps.registryFetchOptions?.dnsLookup
      ? { dnsLookup: deps.registryFetchOptions.dnsLookup }
      : {}),
  });

  const probeGuardedWsFactory = createAgentWebSocketFactory({
    allowPrivateHosts: deps.registryFetchOptions?.allowPrivateHosts ?? false,
    ...(deps.registryFetchOptions?.allowedHosts
      ? { allowedHosts: deps.registryFetchOptions.allowedHosts }
      : {}),
    ...(deps.registryFetchOptions?.thisMachineHost
      ? { thisMachineHost: deps.registryFetchOptions.thisMachineHost }
      : {}),
    ...(deps.registryFetchOptions?.createWebSocketImpl
      ? { createWebSocketImpl: deps.registryFetchOptions.createWebSocketImpl }
      : {}),
    ...(deps.registryFetchOptions?.dnsLookup
      ? { dnsLookup: deps.registryFetchOptions.dnsLookup }
      : {}),
  });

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

  const isLocalHostDetectAllowed = (): boolean => {
    const edition = deps.edition ?? currentEdition();
    return deps.allowLocalHostDetect ?? parseAllowLocalHostDetect(edition);
  };

  const resolveDetectedLocalClis = async (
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
    if (!isLocalHostDetectAllowed()) {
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

  const fetchPinnedOfficialUrl = async (
    initialUrl: string,
  ): Promise<Response> => {
    const doFetch = deps.registryFetchOptions?.fetchImpl ?? fetch;
    let current = initialUrl;

    for (let hop = 0; hop <= MAX_PINNED_REDIRECTS; hop += 1) {
      if (!isPinnedOfficialAcpRegistryUrl(current)) {
        throw new BgAgentForbiddenError(
          `Only official ACP Registry URLs (${OFFICIAL_ACP_REGISTRY_PREFIX}...) may be fetched directly. Paste custom manifest JSON instead.`,
        );
      }

      // Non-admin pinned imports NEVER inherit allowPrivateHosts or allowedHosts.
      const dnsVerdict = await checkAgentEndpointDns(current, {
        allowPrivateHosts: false,
        ...(deps.registryFetchOptions?.dnsLookup
          ? { dnsLookup: deps.registryFetchOptions.dnsLookup }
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

  // SSE stream handler shared by `GET /events` and `GET /stream` (§7).
  const handleSseStream = (context: Context<{ Variables: AppVariables }>) => {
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
      return handleError(context, error);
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
        }, keepaliveMs);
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

  // GET /api/background-agents/events & /stream
  app.get("/events", deps.requireUser, handleSseStream);
  app.get("/stream", deps.requireUser, handleSseStream);

  // GET /api/background-agents/sessions
  app.get("/sessions", deps.requireUser, async (context) => {
    try {
      if (!deps.runtime) {
        return context.json({
          sessions: [],
          counts: { needsDecision: 0, running: 0, completed: 0, total: 0 },
        });
      }
      const statusRaw = context.req.query("status");
      let status: z.infer<typeof SessionStatusSchema> | undefined;
      if (statusRaw) {
        const parsedStatus = SessionStatusSchema.safeParse(statusRaw);
        if (!parsedStatus.success) {
          throw new BgAgentValidationError(`Invalid status "${statusRaw}".`);
        }
        status = parsedStatus.data;
      }
      const limitRaw = context.req.query("limit");
      const limit = limitRaw ? Number.parseInt(limitRaw, 10) : undefined;
      const sessions = await deps.runtime.listSessions(context.var.actor, {
        botId: context.req.query("botId") || undefined,
        backgroundAgentId: context.req.query("backgroundAgentId") || undefined,
        threadId: context.req.query("threadId") || undefined,
        status,
        openOnly: context.req.query("openOnly") === "true",
        limit: Number.isFinite(limit) ? limit : undefined,
      });
      const openSet = new Set<string>(OPEN_SESSION_STATUSES);
      let needsDecision = 0;
      let running = 0;
      let completed = 0;
      for (const s of sessions) {
        const needs =
          Boolean(s.pendingDecision) ||
          s.status === "waiting_permission" ||
          s.status === "waiting_human" ||
          s.runStatus === "waiting_permission" ||
          s.runStatus === "waiting_input";
        if (needs) {
          needsDecision += 1;
        } else if (openSet.has(s.status)) {
          running += 1;
        } else {
          completed += 1;
        }
      }
      return context.json({
        sessions,
        counts: {
          needsDecision,
          running,
          completed,
          total: sessions.length,
        },
      });
    } catch (error) {
      return handleError(context, error);
    }
  });

  // GET /api/background-agents/sessions/:sessionId
  app.get("/sessions/:sessionId", deps.requireUser, async (context) => {
    try {
      if (!deps.runtime) {
        throw new BgAgentNotFoundError("Background agent session not found.");
      }
      const tailRaw = context.req.query("tail");
      const tailMessages = tailRaw ? Number.parseInt(tailRaw, 10) : undefined;
      const detail = await deps.runtime.getSessionDetail(
        context.var.actor,
        context.req.param("sessionId"),
        {
          tailMessages: Number.isFinite(tailMessages)
            ? tailMessages
            : undefined,
        },
      );
      return context.json(detail);
    } catch (error) {
      return handleError(context, error);
    }
  });

  // POST /api/background-agents/sessions/:sessionId/action
  app.post(
    "/sessions/:sessionId/action",
    deps.requireUser,
    limitBody,
    async (context) => {
      try {
        if (!deps.runtime) {
          throw new BgAgentNotFoundError("Background agent session not found.");
        }
        const sessionId = context.req.param("sessionId");
        const body = await readJsonBody(context);
        const parsed = SessionActionSchema.safeParse(body);
        if (!parsed.success) {
          return context.json(
            {
              error:
                parsed.error.issues[0]?.message ?? "Invalid session action.",
            },
            400,
          );
        }

        const actor = context.var.actor;
        const data = parsed.data;
        switch (data.action) {
          case "steer": {
            const result = await deps.runtime.steerSession({
              actor,
              sessionId,
              instruction: data.text,
              mode: data.mode,
              fromHuman: true,
            });
            return context.json({ ok: true, ...result });
          }
          case "cancel": {
            const result = await deps.runtime.cancelSession({
              actor,
              sessionId,
              reason: data.reason,
              cleanupWorktree: data.cleanupWorktree,
              fromHuman: true,
            });
            return context.json({ ok: true, ...result });
          }
          case "permission": {
            const result = await deps.runtime.resolvePermission({
              actor,
              sessionId,
              requestId: data.requestId,
              reply: {
                decision: data.decision,
                ...(data.optionId ? { optionId: data.optionId } : {}),
                ...(data.note ? { note: data.note } : {}),
              },
              fromHuman: true,
            });
            return context.json({ ok: true, ...result });
          }
          case "approve": {
            const requestId =
              data.requestId ??
              (await deps.runtime.getSessionDetail(actor, sessionId)).session
                .pendingPermissionId ??
              undefined;
            if (!requestId) {
              throw new BgAgentValidationError(
                "Permission approval requires a requestId.",
              );
            }
            const note = data.note ?? data.text;
            const result = await deps.runtime.resolvePermission({
              actor,
              sessionId,
              requestId,
              reply: {
                decision: data.decision,
                ...(data.optionId ? { optionId: data.optionId } : {}),
                ...(note ? { note } : {}),
              },
              fromHuman: true,
            });
            return context.json({ ok: true, ...result });
          }
          case "deny": {
            const requestId =
              data.requestId ??
              (await deps.runtime.getSessionDetail(actor, sessionId)).session
                .pendingPermissionId ??
              undefined;
            if (!requestId) {
              throw new BgAgentValidationError(
                "Permission denial requires a requestId.",
              );
            }
            const note = data.note ?? data.text;
            const result = await deps.runtime.resolvePermission({
              actor,
              sessionId,
              requestId,
              reply: {
                decision: "deny",
                ...(data.optionId ? { optionId: data.optionId } : {}),
                ...(note ? { note } : {}),
              },
              fromHuman: true,
            });
            return context.json({ ok: true, ...result });
          }
          case "input": {
            const answer = (data.answer ?? data.text ?? "").trim();
            if (!answer) {
              throw new BgAgentValidationError(
                "Input reply requires a non-empty answer or text.",
              );
            }
            const result = await deps.runtime.respondInput({
              actor,
              sessionId,
              requestId: data.requestId,
              answer,
              fromHuman: true,
            });
            return context.json({ ok: true, ...result });
          }
          case "cleanup_worktree": {
            const result = await deps.runtime.cleanupSessionWorktree({
              actor,
              sessionId,
              force: data.force,
            });
            return context.json({ ok: true, ...result });
          }
        }
      } catch (error) {
        return handleError(context, error);
      }
    },
  );

  // GET /api/background-agents/registry
  app.get("/registry", deps.requireUser, (context) => {
    const manifests = listBuiltinBackgroundAgentManifests();
    return context.json({
      schemaVersion: 1,
      count: manifests.length,
      manifests,
    });
  });

  // POST /api/background-agents/registry/import
  app.post("/registry/import", deps.requireUser, limitBody, async (context) => {
    try {
      const actor = context.var.actor;
      const body = await readJsonBody(context);
      const parsedReq = ImportRequestSchema.safeParse(body);
      if (!parsedReq.success) {
        return context.json(
          {
            error:
              parsedReq.error.issues[0]?.message ?? "Invalid import payload.",
          },
          400,
        );
      }

      const { url, agentId, manifest } = parsedReq.data;
      let candidate: unknown = manifest;

      if (url !== undefined) {
        const response =
          actor.role === "admin"
            ? await adminGuardedFetch(url, {
                method: "GET",
                headers: { Accept: "application/json" },
                signal: AbortSignal.timeout(REGISTRY_FETCH_TIMEOUT_MS),
              })
            : await fetchPinnedOfficialUrl(url);

        if (!response.ok) {
          await response.body?.cancel().catch(() => undefined);
          return context.json(
            {
              error: `Registry URL returned HTTP ${response.status}.`,
            },
            502,
          );
        }

        let rawBytes: Uint8Array;
        try {
          rawBytes = await readBoundedResponseBytes(response, MAX_BODY_BYTES);
        } catch (err) {
          if (err instanceof ResponseTooLargeError) {
            return context.json({ error: err.message }, 413);
          }
          throw err;
        }
        try {
          candidate = JSON.parse(new TextDecoder().decode(rawBytes));
        } catch {
          return context.json(
            { error: "Fetched registry response is not valid JSON." },
            422,
          );
        }

        // Support upstream registry index (`{ agents: [...] }`) when `agentId` is given.
        if (
          candidate &&
          typeof candidate === "object" &&
          !Array.isArray(candidate) &&
          Array.isArray((candidate as { agents?: unknown }).agents)
        ) {
          const list = (candidate as { agents: unknown[] }).agents;
          if (agentId) {
            const matched = list.find(
              (entry) =>
                entry &&
                typeof entry === "object" &&
                (entry as { id?: unknown }).id === agentId,
            );
            if (!matched) {
              return context.json(
                {
                  error: `Manifest "${agentId}" was not found in that registry.`,
                },
                404,
              );
            }
            candidate = matched;
          } else {
            const adapted: unknown[] = [];
            for (const entry of list) {
              const res = parseOrAdaptBackgroundAgentManifest(entry);
              if (res.ok) adapted.push(res.manifest);
            }
            return context.json({
              valid: true,
              source: "registry_index",
              count: adapted.length,
              manifests: adapted,
            });
          }
        }
      }

      const result = parseOrAdaptBackgroundAgentManifest(candidate);
      if (!result.ok) {
        return context.json({ error: result.error }, 422);
      }

      return context.json({
        valid: true,
        adaptedFromAcp: result.adaptedFromAcp,
        manifest: result.manifest,
      });
    } catch (error) {
      return handleError(context, error);
    }
  });

  // GET /api/background-agents/detect-local (read TTL-cached local CLI discovery; team -> empty/desktop_only)
  app.get("/detect-local", deps.requireUser, async (context) => {
    try {
      const payload = await resolveDetectedLocalClis(context.var.actor, {
        forceRescan: false,
      });
      return context.json(payload);
    } catch (error) {
      return handleError(context, error);
    }
  });

  // POST /api/background-agents/detect-local (force fresh local CLI rescan behind originGuard + requireUser)
  const detectLocalOriginGuard: MiddlewareHandler<{
    Variables: AppVariables;
  }> = deps.originGuard
    ? (deps.originGuard as MiddlewareHandler<{ Variables: AppVariables }>)
    : async (_context, next) => {
        await next();
      };
  app.post(
    "/detect-local",
    detectLocalOriginGuard,
    deps.requireUser,
    async (context) => {
      try {
        const payload = await resolveDetectedLocalClis(context.var.actor, {
          forceRescan: true,
        });
        return context.json(payload);
      } catch (error) {
        return handleError(context, error);
      }
    },
  );

  // GET /api/background-agents/bots/:botId/grants
  app.get("/bots/:botId/grants", deps.requireUser, async (context) => {
    try {
      const botId = context.req.param("botId");
      const agents = await deps.store.listGrantsForBot(
        context.var.actor,
        botId,
      );
      return context.json({ botId, agents });
    } catch (error) {
      return handleError(context, error);
    }
  });

  // PUT /api/background-agents/bots/:botId/grants
  app.put(
    "/bots/:botId/grants",
    deps.requireUser,
    limitBody,
    async (context) => {
      try {
        const botId = context.req.param("botId");
        const body = await readJsonBody(context);
        const parsed = ReplaceBotGrantsSchema.safeParse(body);
        if (!parsed.success) {
          return context.json(
            {
              error:
                parsed.error.issues[0]?.message ?? "Invalid grants payload.",
            },
            400,
          );
        }
        const agents = await deps.store.replaceGrantsForBot(
          context.var.actor,
          botId,
          parsed.data.backgroundAgentIds,
        );
        return context.json({ botId, agents });
      } catch (error) {
        return handleError(context, error);
      }
    },
  );

  // GET /api/background-agents
  app.get("/", deps.requireUser, async (context) => {
    try {
      const agents = await deps.store.list(context.var.actor);
      const include = (context.req.query("include") ?? "")
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean);
      const detectedPayload = include.includes("detected")
        ? await resolveDetectedLocalClis(context.var.actor, {
            forceRescan: false,
            knownAgents: agents,
          })
        : null;
      return context.json({
        agents,
        ...(include.includes("catalog")
          ? { catalog: listBuiltinBackgroundAgentManifests() }
          : {}),
        ...(detectedPayload ? { detected: detectedPayload.detected } : {}),
      });
    } catch (error) {
      return handleError(context, error);
    }
  });

  // POST /api/background-agents
  app.post("/", deps.requireUser, limitBody, async (context) => {
    try {
      const body = (await readJsonBody(context)) as CreateBackgroundAgentInput;
      if (
        body &&
        typeof body === "object" &&
        (body as { visibility?: unknown }).visibility === "public"
      ) {
        const denied = requireAdmin(context);
        if (denied) return denied;
      }
      const created = await deps.store.create(context.var.actor, body);
      return context.json(created, 201);
    } catch (error) {
      return handleError(context, error);
    }
  });

  // POST /api/background-agents/probe (pre-save live driver.probe() handshake)
  app.post("/probe", deps.requireUser, limitBody, async (context) => {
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
        !isLocalHostDetectAllowed() &&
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
          return await adminGuardedFetch(targetUrl, init);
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
          return await probeGuardedWsFactory(wsUrl, headers);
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
      return handleError(context, error);
    }
  });

  // POST /api/background-agents/:id/probe & /:id/test
  const handleSavedProbe = async (
    context: Context<{ Variables: AppVariables }>,
  ) => {
    try {
      if (!deps.runtime) {
        return context.json({ error: "Runtime not configured." }, 503);
      }
      const id = context.req.param("id");
      if (!id) {
        throw new BgAgentNotFoundError("Background agent not found.");
      }
      const savedAgent = await deps.store.get(context.var.actor, id);
      if (
        !isDriverLocalityCompatible(
          savedAgent.driver,
          savedAgent.executionLocality,
        )
      ) {
        throw new BgAgentValidationError(
          `Driver "${savedAgent.driver}" is not compatible with executionLocality "${savedAgent.executionLocality}".`,
        );
      }
      if (
        !isLocalHostDetectAllowed() &&
        driverRunsHostSubprocess(
          savedAgent.driver,
          savedAgent.executionLocality,
        )
      ) {
        throw new BgAgentForbiddenError(
          "Local host Background Agent probes are disabled on hosted team deployments. Use a Desktop bridge or remote gateway instead.",
        );
      }
      const result = await deps.runtime.probeAgent(context.var.actor, id);
      return context.json(result);
    } catch (error) {
      return handleError(context, error);
    }
  };
  app.post("/:id/probe", deps.requireUser, handleSavedProbe);
  app.post("/:id/test", deps.requireUser, handleSavedProbe);

  // GET /api/background-agents/:id
  app.get("/:id", deps.requireUser, async (context) => {
    try {
      const agent = await deps.store.get(
        context.var.actor,
        context.req.param("id"),
      );
      return context.json({ agent });
    } catch (error) {
      return handleError(context, error);
    }
  });

  // PATCH /api/background-agents/:id
  app.patch("/:id", deps.requireUser, limitBody, async (context) => {
    try {
      const body = (await readJsonBody(context)) as UpdateBackgroundAgentInput;
      if (
        body &&
        typeof body === "object" &&
        (body as { visibility?: unknown }).visibility === "public"
      ) {
        const denied = requireAdmin(context);
        if (denied) return denied;
      }
      const agent = await deps.store.update(
        context.var.actor,
        context.req.param("id"),
        body,
      );
      return context.json({ agent });
    } catch (error) {
      return handleError(context, error);
    }
  });

  // DELETE /api/background-agents/:id
  app.delete("/:id", deps.requireUser, async (context) => {
    try {
      const id = context.req.param("id");
      const result = await deps.store.delete(context.var.actor, id);
      await deps.runtime?.driverRegistry.disposeConnection(id).catch(() => {});
      return context.json(result);
    } catch (error) {
      return handleError(context, error);
    }
  });

  // POST /api/background-agents/:id/rotate-callback-token
  app.post("/:id/rotate-callback-token", deps.requireUser, async (context) => {
    try {
      const rotated = await deps.store.rotateCallbackToken(
        context.var.actor,
        context.req.param("id"),
      );
      return context.json(rotated);
    } catch (error) {
      return handleError(context, error);
    }
  });

  // POST /api/background-agents/:id/token
  app.post("/:id/token", deps.requireUser, limitBody, async (context) => {
    try {
      const id = context.req.param("id");
      const body = await readJsonBody(context);
      const parsed = TokenActionSchema.safeParse(body);
      if (!parsed.success) {
        return context.json(
          { error: parsed.error.issues[0]?.message ?? "Invalid token action." },
          400,
        );
      }
      const { action, target, secret } = parsed.data;
      if (target === "callback_token") {
        if (action === "rotate") {
          return context.json(
            await deps.store.rotateCallbackToken(context.var.actor, id),
          );
        }
        await deps.store.revokeCallbackToken(context.var.actor, id);
        return context.json({ revoked: true, target });
      }
      if (action === "rotate") {
        return context.json(
          await deps.store.rotateWebhookSecret(context.var.actor, id, secret),
        );
      }
      await deps.store.revokeWebhookSecret(context.var.actor, id);
      return context.json({ revoked: true, target });
    } catch (error) {
      return handleError(context, error);
    }
  });

  // GET /api/background-agents/:id/grants
  app.get("/:id/grants", deps.requireUser, async (context) => {
    try {
      const grants = await deps.store.listGrantsForAgent(
        context.var.actor,
        context.req.param("id"),
      );
      return context.json({ grants });
    } catch (error) {
      return handleError(context, error);
    }
  });

  // GET /api/background-agents/:id/grants/:botId
  app.get("/:id/grants/:botId", deps.requireUser, async (context) => {
    try {
      const result = await deps.store.getGrant(
        context.var.actor,
        context.req.param("id"),
        context.req.param("botId"),
      );
      return context.json(result);
    } catch (error) {
      return handleError(context, error);
    }
  });

  // PUT /api/background-agents/:id/grants/:botId
  app.put("/:id/grants/:botId", deps.requireUser, async (context) => {
    try {
      const grant = await deps.store.grantBot(
        context.var.actor,
        context.req.param("id"),
        context.req.param("botId"),
      );
      return context.json({ granted: true, grant });
    } catch (error) {
      return handleError(context, error);
    }
  });

  // DELETE /api/background-agents/:id/grants/:botId
  app.delete("/:id/grants/:botId", deps.requireUser, async (context) => {
    try {
      const result = await deps.store.revokeBot(
        context.var.actor,
        context.req.param("id"),
        context.req.param("botId"),
      );
      return context.json(result);
    } catch (error) {
      return handleError(context, error);
    }
  });

  return app;
}

/**
 * Companion Bot-centric routes mounted at `/api/bots` (`GET|PUT /api/bots/:botId/background-agents`)
 * matching §7 of the architecture plan.
 */
export function createBotBackgroundAgentRoutes(deps: {
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  store: BgAgentRegistryStore;
  enabled?: boolean;
}) {
  const app = new Hono<{ Variables: AppVariables }>();

  const enabledGuard: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    context.header("Cache-Control", "no-store");
    const enabled =
      deps.enabled ?? parseBackgroundAgentsEnabled(currentEdition());
    if (!enabled) {
      return context.json(
        { error: "Background Agents are not enabled on this deployment." },
        404,
      );
    }
    await next();
  };

  // Scope middleware strictly to `/:botId/background-agents` so sibling `/api/bots/*` mounts
  // (such as `createBotLifecycleRoutes`) are never shadowed when disabled or unauthenticated.
  app.use("/:botId/background-agents", enabledGuard, deps.requireUser);

  const limitBody = bodyLimit({
    maxSize: MAX_BODY_BYTES,
    onError: (context) => {
      context.header("Cache-Control", "no-store");
      return context.json(
        { error: "Request body exceeds the 256 KiB limit." },
        413,
      );
    },
  });

  app.get("/:botId/background-agents", async (context) => {
    try {
      const botId = context.req.param("botId");
      const agents = await deps.store.listGrantsForBot(
        context.var.actor,
        botId,
      );
      return context.json({ botId, agents });
    } catch (error) {
      return handleError(context, error);
    }
  });

  app.put("/:botId/background-agents", limitBody, async (context) => {
    try {
      const botId = context.req.param("botId");
      const body = await readJsonBody(context);
      const parsed = ReplaceBotGrantsSchema.safeParse(body);
      if (!parsed.success) {
        return context.json(
          {
            error: parsed.error.issues[0]?.message ?? "Invalid grants payload.",
          },
          400,
        );
      }
      const agents = await deps.store.replaceGrantsForBot(
        context.var.actor,
        botId,
        parsed.data.backgroundAgentIds,
      );
      return context.json({ botId, agents });
    } catch (error) {
      return handleError(context, error);
    }
  });

  return app;
}
