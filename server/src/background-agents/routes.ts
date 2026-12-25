import {
  listBuiltinBackgroundAgentManifests,
  parseOrAdaptBackgroundAgentManifest,
} from "@openbot/shared/background-agents";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import {
  checkAgentEndpointDns,
  createAgentFetch,
  type DnsLookup,
  EndpointNotAllowedError,
} from "../agents/endpoint";
import { type AppVariables, requireAdmin } from "../auth/guards";
import { currentEdition, type Edition } from "../edition";
import {
  BgAgentConflictError,
  BgAgentEndpointError,
  BgAgentForbiddenError,
  BgAgentNotFoundError,
  BgAgentTosViolationError,
  BgAgentValidationError,
} from "./errors";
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
  /** Explicit feature flag override (defaults to `parseBackgroundAgentsEnabled(currentEdition())`). */
  enabled?: boolean;
  /** Optional SSRF fetch options for `/registry/import` URL fetches (injectable in tests). */
  registryFetchOptions?: {
    allowPrivateHosts?: boolean;
    allowedHosts?: ReadonlySet<string>;
    fetchImpl?: typeof fetch;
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

  app.use("*", deps.requireUser);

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

  const adminGuardedFetch = createAgentFetch({
    allowPrivateHosts: deps.registryFetchOptions?.allowPrivateHosts ?? false,
    ...(deps.registryFetchOptions?.allowedHosts
      ? { allowedHosts: deps.registryFetchOptions.allowedHosts }
      : {}),
    ...(deps.registryFetchOptions?.fetchImpl
      ? { fetchImpl: deps.registryFetchOptions.fetchImpl }
      : {}),
    ...(deps.registryFetchOptions?.dnsLookup
      ? { dnsLookup: deps.registryFetchOptions.dnsLookup }
      : {}),
  });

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

  // GET /api/background-agents/registry
  app.get("/registry", (context) => {
    const manifests = listBuiltinBackgroundAgentManifests();
    return context.json({
      schemaVersion: 1,
      count: manifests.length,
      manifests,
    });
  });

  // POST /api/background-agents/registry/import
  app.post("/registry/import", limitBody, async (context) => {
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

  // GET /api/background-agents/bots/:botId/grants
  app.get("/bots/:botId/grants", async (context) => {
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
  app.put("/bots/:botId/grants", limitBody, async (context) => {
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

  // GET /api/background-agents
  app.get("/", async (context) => {
    try {
      const agents = await deps.store.list(context.var.actor);
      const include = (context.req.query("include") ?? "")
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean);
      return context.json({
        agents,
        ...(include.includes("catalog")
          ? { catalog: listBuiltinBackgroundAgentManifests() }
          : {}),
      });
    } catch (error) {
      return handleError(context, error);
    }
  });

  // POST /api/background-agents
  app.post("/", limitBody, async (context) => {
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

  // GET /api/background-agents/:id
  app.get("/:id", async (context) => {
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
  app.patch("/:id", limitBody, async (context) => {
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
  app.delete("/:id", async (context) => {
    try {
      const result = await deps.store.delete(
        context.var.actor,
        context.req.param("id"),
      );
      return context.json(result);
    } catch (error) {
      return handleError(context, error);
    }
  });

  // POST /api/background-agents/:id/rotate-callback-token
  app.post("/:id/rotate-callback-token", async (context) => {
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
  app.post("/:id/token", limitBody, async (context) => {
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
  app.get("/:id/grants", async (context) => {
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
  app.get("/:id/grants/:botId", async (context) => {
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
  app.put("/:id/grants/:botId", async (context) => {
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
  app.delete("/:id/grants/:botId", async (context) => {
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
