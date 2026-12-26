import { Hono } from "hono";
import {
  emptyPage,
  notAvailable,
  readJson,
  relay,
  requireAdmin,
  seg,
} from "./extension-kit";
import {
  problem,
  resolvePersonId,
  type V2Context,
  type V2Deps,
  type V2Variables,
} from "./org";

/**
 * Org-scoped Memory routes mounted under `/api/v2/organizations/:organizationId`.
 *
 * Memory (`/people/:personId/memories`, `/memory-sources`, `/bots/:botId/memory-source-tools`)
 * delegates to the v1 `/api/memory` routes and maps their records into the OpenAPI envelopes.
 * Removed Learning routes answer RFC-9457 `410 Gone` until Wave 4 retires `v2/`.
 */

type V1Date = string | Date | null | undefined;

type V1Memory = {
  id: string;
  content: string;
  provenance: string;
  sourceId: string | null;
  enabled: boolean;
  reviewState: "unreviewed" | "confirmed" | "edited";
  formedBy: "person" | "import" | "bot" | "intelligence";
  formedByAgentId?: string | null;
  sourceApp?: string | null;
  sourceRef?: string | null;
  sourceLink?: string | null;
  observedAt?: V1Date;
  scope?: "user_global" | "bot_private";
  kind?: "semantic" | "procedural" | "episodic";
  pinned?: boolean;
  supersededBy?: string | null;
  isActive?: boolean;
  createdAt: V1Date;
  updatedAt: V1Date;
};

type V1MemorySource = {
  id: string;
  agentId: string;
  toolRef: string;
  title: string;
  args?: Record<string, unknown>;
  enabled: boolean;
  syncStatus: string;
  syncError: string | null;
  lastSyncAt: V1Date;
  nextSyncAt: V1Date;
  createdAt: V1Date;
  updatedAt: V1Date;
};

const EPOCH = new Date(0).toISOString();

function iso(value: V1Date): string | null {
  if (value === null || value === undefined) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function toMemory(row: V1Memory) {
  return {
    id: row.id,
    content: row.content,
    provenance: row.provenance,
    sourceId: row.sourceId ?? null,
    enabled: Boolean(row.enabled),
    reviewState: row.reviewState,
    formedBy: row.formedBy,
    formedByBotId: row.formedByAgentId ?? null,
    sourceApp: row.sourceApp ?? null,
    sourceRef: row.sourceRef ?? null,
    sourceLink: row.sourceLink ?? null,
    observedAt: iso(row.observedAt),
    scope:
      row.scope ?? (row.formedBy === "person" ? "user_global" : "bot_private"),
    kind: row.kind ?? "semantic",
    pinned: Boolean(row.pinned),
    supersededBy: row.supersededBy ?? null,
    isActive: row.isActive ?? true,
    createdAt: iso(row.createdAt) ?? EPOCH,
    updatedAt: iso(row.updatedAt) ?? EPOCH,
  };
}

function toMemorySource(row: V1MemorySource) {
  return {
    id: row.id,
    botId: row.agentId,
    toolRef: row.toolRef,
    title: row.title,
    args: row.args ?? {},
    enabled: Boolean(row.enabled),
    syncStatus: row.syncStatus,
    syncError: row.syncError ?? null,
    lastSyncAt: iso(row.lastSyncAt),
    nextSyncAt: iso(row.nextSyncAt) ?? EPOCH,
    createdAt: iso(row.createdAt) ?? EPOCH,
    updatedAt: iso(row.updatedAt) ?? EPOCH,
  };
}

function toSync(data: { imported?: number; source: V1MemorySource }) {
  return {
    imported: data?.imported ?? 0,
    source: toMemorySource(data.source),
  };
}

function self(context: V2Context) {
  return resolvePersonId(context, context.req.param("personId") ?? "", {
    selfOnly: true,
  });
}

function selfOrAdmin(context: V2Context): Response | null {
  const raw = context.req.param("personId") ?? "";
  const actor = context.var.actor;
  if (raw === "me" || raw === actor.id || actor.role === "admin") return null;
  return problem(
    context,
    403,
    "Only the person themselves or an admin can do this.",
    { code: "forbidden_person_scope" },
  );
}

const LEARNING_GONE =
  "Learning has been removed. Bots still remember personal memories and standing rules.";

function learningGone(context: V2Context): Response {
  return problem(context, 410, LEARNING_GONE, { code: "learning_removed" });
}

type GoneMethod = "get" | "post" | "patch";

const ADMIN_GONE_ROUTES: readonly [GoneMethod, string][] = [
  ["get", "/settings/learning"],
  ["patch", "/settings/learning"],
  ["post", "/settings/learning/create-container"],
  ["get", "/settings/learning/overview"],
  ["get", "/settings/learning/skills"],
  ["get", "/settings/learning/skills/:skillName"],
  ["get", "/settings/learning/proposals"],
  ["get", "/settings/learning/proposals/:proposalId"],
  ["post", "/settings/learning/proposals/:proposalId/:action{approve|reject}"],
  ["get", "/settings/learning/insights/:insightId/evidence"],
  ["get", "/settings/learning/runs"],
  ["post", "/settings/learning/runs"],
  ["get", "/personal-learning-proposals"],
  ["get", "/bots/:botId/learning-status"],
  ["get", "/skill-sharing-requests"],
  [
    "post",
    "/skill-sharing-requests/:skillSharingRequestId/:action{approve|decline}",
  ],
];

const PERSON_GONE_ROUTES: readonly [GoneMethod, string][] = [
  ["get", "/people/:personId/learning-settings"],
  ["patch", "/people/:personId/learning-settings"],
  ["get", "/people/:personId/learning-review"],
  ["get", "/people/:personId/learning-proposals"],
  ["get", "/people/:personId/learning-proposals/:proposalId"],
  [
    "post",
    "/people/:personId/learning-proposals/:proposalId/:action{approve|reject}",
  ],
  ["get", "/people/:personId/learning-insights/:insightId/evidence"],
  ["post", "/people/:personId/learning-runs"],
  ["get", "/people/:personId/recording-titles"],
  ["get", "/people/:personId/learned-skills/:skillName"],
  ["patch", "/people/:personId/learned-skills/:skillName"],
  ["post", "/people/:personId/learned-skills/:skillName/share"],
];

export function createV2MemoryRoutes(deps: V2Deps) {
  const routes = new Hono<{ Variables: V2Variables }>();

  // ── Memory ─────────────────────────────────────────────────────────────────

  routes.get("/people/:personId/memories", async (c) => {
    const person = self(c);
    if (!person.ok) return person.response;
    return relay<{ memories?: V1Memory[] }>(c, deps, "/api/memory", {
      map: (data) => ({
        memories: (data?.memories ?? []).map(toMemory),
        nextCursor: null,
      }),
      fallback: (ctx) => ctx.json(emptyPage("memories")),
    });
  });

  routes.post("/people/:personId/memories", async (c) => {
    const person = self(c);
    if (!person.ok) return person.response;
    return relay<{ memory: V1Memory }>(c, deps, "/api/memory", {
      method: "POST",
      body: (await readJson(c)) ?? {},
      map: (data) => toMemory(data.memory),
      status: 201,
      fallback: (ctx) =>
        notAvailable(
          ctx,
          "Memory is not available on this deployment.",
          "memory_unavailable",
        ),
    });
  });

  routes.patch("/people/:personId/memories/:memoryId", async (c) => {
    const person = self(c);
    if (!person.ok) return person.response;
    return relay<{ memory: V1Memory }>(
      c,
      deps,
      `/api/memory/${seg(c.req.param("memoryId"))}`,
      {
        method: "PATCH",
        body: (await readJson(c)) ?? {},
        map: (data) => toMemory(data.memory),
        fallback: (ctx) =>
          problem(ctx, 404, "This memory could not be found.", {
            code: "memory_not_found",
          }),
      },
    );
  });

  routes.delete("/people/:personId/memories/:memoryId", async (c) => {
    const person = self(c);
    if (!person.ok) return person.response;
    return relay(c, deps, `/api/memory/${seg(c.req.param("memoryId"))}`, {
      method: "DELETE",
      status: 204,
      fallback: (ctx) =>
        problem(ctx, 404, "This memory could not be found.", {
          code: "memory_not_found",
        }),
    });
  });

  routes.get("/people/:personId/memory-sources", async (c) => {
    const person = self(c);
    if (!person.ok) return person.response;
    return relay<{ sources?: V1MemorySource[] }>(
      c,
      deps,
      "/api/memory/sources",
      {
        map: (data) => ({
          sources: (data?.sources ?? []).map(toMemorySource),
          nextCursor: null,
        }),
        fallback: (ctx) => ctx.json(emptyPage("sources")),
      },
    );
  });

  routes.post("/people/:personId/memory-sources", async (c) => {
    const person = self(c);
    if (!person.ok) return person.response;
    const body = ((await readJson<Record<string, unknown>>(c)) ?? {}) as Record<
      string,
      unknown
    >;
    const { botId, ...rest } = body;
    return relay<{ imported?: number; source: V1MemorySource }>(
      c,
      deps,
      "/api/memory/sources",
      {
        method: "POST",
        body: { ...rest, ...(botId !== undefined ? { agentId: botId } : {}) },
        map: toSync,
        status: 201,
        fallback: (ctx) =>
          notAvailable(
            ctx,
            "Memory sources are not available on this deployment.",
            "memory_unavailable",
          ),
      },
    );
  });

  routes.patch(
    "/people/:personId/memory-sources/:memorySourceId",
    async (c) => {
      const person = self(c);
      if (!person.ok) return person.response;
      return relay<{ source: V1MemorySource }>(
        c,
        deps,
        `/api/memory/sources/${seg(c.req.param("memorySourceId"))}`,
        {
          method: "PATCH",
          body: (await readJson(c)) ?? {},
          map: (data) => toMemorySource(data.source),
          fallback: (ctx) =>
            problem(ctx, 404, "This memory source could not be found.", {
              code: "memory_source_not_found",
            }),
        },
      );
    },
  );

  routes.delete(
    "/people/:personId/memory-sources/:memorySourceId",
    async (c) => {
      const person = self(c);
      if (!person.ok) return person.response;
      return relay(
        c,
        deps,
        `/api/memory/sources/${seg(c.req.param("memorySourceId"))}`,
        {
          method: "DELETE",
          status: 204,
          fallback: (ctx) =>
            problem(ctx, 404, "This memory source could not be found.", {
              code: "memory_source_not_found",
            }),
        },
      );
    },
  );

  routes.post(
    "/people/:personId/memory-sources/:memorySourceId/sync",
    async (c) => {
      const person = self(c);
      if (!person.ok) return person.response;
      return relay<{ imported?: number; source: V1MemorySource }>(
        c,
        deps,
        `/api/memory/sources/${seg(c.req.param("memorySourceId"))}/sync`,
        {
          method: "POST",
          map: toSync,
          fallback: (ctx) =>
            problem(ctx, 404, "This memory source could not be found.", {
              code: "memory_source_not_found",
            }),
        },
      );
    },
  );

  routes.get("/bots/:botId/memory-source-tools", async (c) =>
    relay<{ tools?: Record<string, unknown>[] }>(
      c,
      deps,
      `/api/memory/sources/available/${seg(c.req.param("botId"))}`,
      {
        map: (data) => ({
          tools: (data?.tools ?? []).map((tool) => ({
            ref: String(tool.ref ?? ""),
            title: String(tool.title ?? ""),
            description: String(tool.description ?? ""),
            inputSchema:
              tool.inputSchema && typeof tool.inputSchema === "object"
                ? tool.inputSchema
                : {},
          })),
          nextCursor: null,
        }),
        fallback: (ctx) => ctx.json(emptyPage("tools")),
      },
    ),
  );

  // ── Learning (removed; returns RFC-9457 410 Gone until v2 retirement) ──────

  const adminOnly = (c: V2Context) =>
    requireAdmin(c, "Only an admin can manage Learning.");

  for (const [method, path] of ADMIN_GONE_ROUTES) {
    routes[method](path, (c) => adminOnly(c) ?? learningGone(c));
  }

  for (const [method, path] of PERSON_GONE_ROUTES) {
    routes[method](path, (c) => selfOrAdmin(c) ?? learningGone(c));
  }

  return routes;
}
