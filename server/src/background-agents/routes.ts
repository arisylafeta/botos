import {
  BackgroundAgentDriverSchema,
  driverRunsHostSubprocess,
  ExecutionLocalitySchema,
  isDriverLocalityCompatible,
  listBuiltinBackgroundAgentManifests,
  OPEN_SESSION_STATUSES,
  parseOrAdaptBackgroundAgentManifest,
  SessionStatusSchema,
} from "@openbot/shared/background-agents";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { z } from "zod";
import {
  createAgentFetch,
  createAgentWebSocketFactory,
} from "../agents/endpoint";
import { type AppVariables, requireAdmin } from "../auth/guards";
import { currentEdition, type Edition } from "../edition";
import type { BgCallbackIngress } from "./callbacks";
import type {
  DetectLocalOptions,
  DetectedLocalAgent as RawDetectedLocalAgent,
} from "./drivers/detect-local";
import type { BgAgentEvent } from "./drivers/types";
import {
  BgAgentForbiddenError,
  BgAgentNotFoundError,
  BgAgentValidationError,
} from "./errors";
import type { McpCallbackServer } from "./mcp-callback";
import type { BackgroundAgentRuntime } from "./runtime";
import {
  createDetectLocalResolver,
  createPinnedRegistryFetcher,
  createPreSaveProbeHandler,
  createSseStreamHandler,
  DEFAULT_SSE_KEEPALIVE_MS,
  DesktopEventSchema,
  type DetectedLocalCliDto,
  GrantBotBodySchema,
  handleRouteError,
  ImportRequestSchema,
  isLoopbackCallbackBaseUrl,
  isPinnedOfficialAcpRegistryUrl,
  MAX_BODY_BYTES,
  OFFICIAL_ACP_REGISTRY_PREFIX,
  parseBackgroundAgentsEnabled,
  REGISTRY_FETCH_TIMEOUT_MS,
  type RegistryFetchOptions,
  ReplaceBotGrantsSchema,
  ResponseTooLargeError,
  readBoundedResponseBytes,
  readJsonBody,
  readOptionalJsonBody,
  SessionActionSchema,
  TokenActionSchema,
  verifyDesktopHostToken,
} from "./runtime/route-helpers";
import { parseAllowLocalHostDetect } from "./runtime/types";
import type {
  BgAgentRegistryStore,
  CreateBackgroundAgentInput,
  UpdateBackgroundAgentInput,
} from "./store";

export {
  type DetectedLocalCliDto,
  isPinnedOfficialAcpRegistryUrl,
  OFFICIAL_ACP_REGISTRY_PREFIX,
  parseAllowLocalHostDetect,
  parseBackgroundAgentsEnabled,
};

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
  registryFetchOptions?: RegistryFetchOptions;
};

const CONNECTION_INVALIDATING_PATCH_KEYS = [
  "outboundSecret",
  "webhookSecret",
  "deviceKey",
  "endpointUrl",
  "commandConfig",
  "remoteConfig",
  "driver",
  "executionLocality",
  "authMode",
  "enabled",
  "status",
] as const;

function patchInvalidatesDriverConnection(body: unknown): boolean {
  if (!body || typeof body !== "object") return false;
  const record = body as Record<string, unknown>;
  return CONNECTION_INVALIDATING_PATCH_KEYS.some(
    (key) => record[key] !== undefined,
  );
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
      return handleRouteError(context, error);
    }
  });

  // ===========================================================================
  // USER-AUTHENTICATED ROUTES (explicit `deps.requireUser` on every route)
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
    ...(deps.registryFetchOptions?.fetchImpl
      ? { fetchImpl: deps.registryFetchOptions.fetchImpl }
      : {}),
    ...(deps.registryFetchOptions?.createWebSocketImpl
      ? { createWebSocketImpl: deps.registryFetchOptions.createWebSocketImpl }
      : {}),
    ...(deps.registryFetchOptions?.dnsLookup
      ? { dnsLookup: deps.registryFetchOptions.dnsLookup }
      : {}),
  });

  const isLocalHostDetectAllowed = (): boolean => {
    const edition = deps.edition ?? currentEdition();
    return deps.allowLocalHostDetect ?? parseAllowLocalHostDetect(edition);
  };

  const resolveDetectedLocalClis = createDetectLocalResolver({
    store: deps.store,
    isLocalHostDetectAllowed,
    detectLocalFn: deps.detectLocalFn,
    detectLocalCacheTtlMs: deps.detectLocalCacheTtlMs,
  });

  const fetchPinnedOfficialUrl = createPinnedRegistryFetcher(
    deps.registryFetchOptions,
  );

  // Shared SSE stream handler for `GET /events` and `GET /stream`.
  const handleSseStream = createSseStreamHandler({
    runtime: deps.runtime,
    keepaliveMs,
  });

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
      return handleRouteError(context, error);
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
      return handleRouteError(context, error);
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
        return handleRouteError(context, error);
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
            { error: `Registry URL returned HTTP ${response.status}.` },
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
      return handleRouteError(context, error);
    }
  });

  // GET /api/background-agents/detect-local
  app.get("/detect-local", deps.requireUser, async (context) => {
    try {
      const payload = await resolveDetectedLocalClis(context.var.actor, {
        forceRescan: false,
      });
      return context.json(payload);
    } catch (error) {
      return handleRouteError(context, error);
    }
  });

  // POST /api/background-agents/detect-local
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
        return handleRouteError(context, error);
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
      return handleRouteError(context, error);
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
        return handleRouteError(context, error);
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
      return handleRouteError(context, error);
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
      if (!isLocalHostDetectAllowed() && body && typeof body === "object") {
        const driverParsed = BackgroundAgentDriverSchema.safeParse(
          (body as { driver?: unknown }).driver,
        );
        const localityParsed = ExecutionLocalitySchema.safeParse(
          (body as { executionLocality?: unknown }).executionLocality,
        );
        const authMode = (body as { authMode?: unknown }).authMode;
        const visibility = (body as { visibility?: unknown }).visibility;
        const isConsumerOauthPublic =
          authMode === "consumer_oauth" && visibility === "public";
        if (
          !isConsumerOauthPublic &&
          driverParsed.success &&
          localityParsed.success &&
          isDriverLocalityCompatible(driverParsed.data, localityParsed.data) &&
          driverRunsHostSubprocess(driverParsed.data, localityParsed.data)
        ) {
          throw new BgAgentForbiddenError(
            "Local host Background Agents are disabled on hosted team deployments. Use a Desktop bridge or remote gateway instead.",
          );
        }
      }
      const created = await deps.store.create(context.var.actor, body);
      if (
        created.agent.executionLocality === "remote_http" &&
        isLoopbackCallbackBaseUrl(deps.runtime?.callbackBaseUrl)
      ) {
        console.warn(
          `[background-agents] Registered remote_http agent "${created.agent.slug}" while callbackBaseUrl is loopback (${deps.runtime?.callbackBaseUrl}). Set PUBLIC_URL to a reachable origin so remote callbacks and MCP tool calls can reach this server.`,
        );
      }
      return context.json(
        {
          ...created,
          mcpConnectionPath: `/api/background-agents/mcp/connections/${created.agent.id}`,
        },
        201,
      );
    } catch (error) {
      return handleRouteError(context, error);
    }
  });

  // POST /api/background-agents/probe (pre-save live driver.probe() handshake)
  app.post(
    "/probe",
    deps.requireUser,
    limitBody,
    createPreSaveProbeHandler({
      runtime: deps.runtime,
      isLocalHostDetectAllowed,
      registryFetchOptions: deps.registryFetchOptions,
      adminGuardedFetch,
      probeGuardedWsFactory,
    }),
  );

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
      return handleRouteError(context, error);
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
      return handleRouteError(context, error);
    }
  });

  // PATCH /api/background-agents/:id
  app.patch("/:id", deps.requireUser, limitBody, async (context) => {
    try {
      const id = context.req.param("id");
      const body = (await readJsonBody(context)) as UpdateBackgroundAgentInput;
      if (
        body &&
        typeof body === "object" &&
        (body as { visibility?: unknown }).visibility === "public"
      ) {
        const denied = requireAdmin(context);
        if (denied) return denied;
      }
      if (!isLocalHostDetectAllowed() && body && typeof body === "object") {
        const existing = await deps.store.get(context.var.actor, id);
        const driverParsed = BackgroundAgentDriverSchema.safeParse(
          (body as { driver?: unknown }).driver,
        );
        const localityParsed = ExecutionLocalitySchema.safeParse(
          (body as { executionLocality?: unknown }).executionLocality,
        );
        const nextDriver = driverParsed.success
          ? driverParsed.data
          : existing.driver;
        const nextLocality = localityParsed.success
          ? localityParsed.data
          : existing.executionLocality;
        if (
          isDriverLocalityCompatible(nextDriver, nextLocality) &&
          driverRunsHostSubprocess(nextDriver, nextLocality)
        ) {
          throw new BgAgentForbiddenError(
            "Local host Background Agents are disabled on hosted team deployments. Use a Desktop bridge or remote gateway instead.",
          );
        }
      }
      const agent = await deps.store.update(context.var.actor, id, body);
      if (patchInvalidatesDriverConnection(body)) {
        await deps.runtime?.driverRegistry
          .disposeConnection(id)
          .catch(() => {});
      }
      return context.json({ agent });
    } catch (error) {
      return handleRouteError(context, error);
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
      return handleRouteError(context, error);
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
      return handleRouteError(context, error);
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
        const result = await deps.store.rotateWebhookSecret(
          context.var.actor,
          id,
          secret,
        );
        await deps.runtime?.driverRegistry
          .disposeConnection(id)
          .catch(() => {});
        return context.json(result);
      }
      await deps.store.revokeWebhookSecret(context.var.actor, id);
      await deps.runtime?.driverRegistry.disposeConnection(id).catch(() => {});
      return context.json({ revoked: true, target });
    } catch (error) {
      return handleRouteError(context, error);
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
      return handleRouteError(context, error);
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
      return handleRouteError(context, error);
    }
  });

  // PUT /api/background-agents/:id/grants/:botId
  app.put(
    "/:id/grants/:botId",
    deps.requireUser,
    limitBody,
    async (context) => {
      try {
        const body = await readOptionalJsonBody(context);
        const parsed = GrantBotBodySchema.safeParse(body);
        if (!parsed.success) {
          return context.json(
            {
              error:
                parsed.error.issues[0]?.message ?? "Invalid grant payload.",
            },
            400,
          );
        }
        const grant = await deps.store.grantBot(
          context.var.actor,
          context.req.param("id"),
          context.req.param("botId"),
          { policy: parsed.data.policy },
        );
        return context.json({ granted: true, grant });
      } catch (error) {
        return handleRouteError(context, error);
      }
    },
  );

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
      return handleRouteError(context, error);
    }
  });

  return app;
}

/**
 * Companion Bot-centric routes mounted at `/api/bots` (`GET|PUT /api/bots/:botId/background-agents`).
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
      return handleRouteError(context, error);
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
      return handleRouteError(context, error);
    }
  });

  return app;
}
