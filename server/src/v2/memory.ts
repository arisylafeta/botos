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
 * Org-scoped Memory and Learning routes mounted under `/api/v2/organizations/:organizationId`.
 *
 * Memory (`/people/:personId/memories`, `/memory-sources`, `/bots/:botId/memory-source-tools`)
 * delegates to the v1 `/api/memory` routes and maps their records into the OpenAPI envelopes.
 * A person's memory is their own: another person's id is refused.
 *
 * Learning answers clean, schema-valid "learning is off" responses and refuses writes with
 * `learning_unavailable`. It never delegates to the v1 learning routes, so nothing here can reach
 * the CopilotKit CLI (`copilotkit-auth` in learning/ensure-container.ts) or CopilotKit Cloud: on
 * embedded threads there is no Learning backend to talk to.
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

/** The person's own memory only: `me` or their own id. */
function self(context: V2Context) {
  return resolvePersonId(context, context.req.param("personId") ?? "", {
    selfOnly: true,
  });
}

/** The person themselves, or an administrator. */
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

const LEARNING_OFF =
  "Learning is not available on this deployment. Bots still remember what people tell them.";

function learningUnavailable(context: V2Context): Response {
  return notAvailable(context, LEARNING_OFF, "learning_unavailable");
}

export function createV2MemoryRoutes(deps: V2Deps) {
  const routes = new Hono<{ Variables: V2Variables }>();

  // ── Memory ─────────────────────────────────────────────────────────────────

  // GET /people/:personId/memories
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

  // POST /people/:personId/memories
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

  // PATCH /people/:personId/memories/:memoryId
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

  // DELETE /people/:personId/memories/:memoryId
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

  // GET /people/:personId/memory-sources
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

  // POST /people/:personId/memory-sources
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

  // PATCH /people/:personId/memory-sources/:memorySourceId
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

  // DELETE /people/:personId/memory-sources/:memorySourceId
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

  // POST /people/:personId/memory-sources/:memorySourceId/sync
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

  // GET /bots/:botId/memory-source-tools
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

  // ── Learning (disabled on embedded threads; never reaches the CopilotKit CLI) ──

  const adminOnly = (c: V2Context) =>
    requireAdmin(c, "Only an admin can manage Learning.");

  // GET /settings/learning
  routes.get("/settings/learning", (c) => {
    const refused = adminOnly(c);
    if (refused) return refused;
    return c.json({
      settings: {
        enabled: false,
        defaultTarget: null,
        bots: {},
        personalReview: "admins",
      },
      automatic: { state: "unavailable", canCreate: false },
      organizationSpaceId: null,
    });
  });

  // PATCH /settings/learning
  routes.patch("/settings/learning", (c) => {
    const refused = adminOnly(c);
    if (refused) return refused;
    return learningUnavailable(c);
  });

  // POST /settings/learning/create-container
  routes.post("/settings/learning/create-container", (c) => {
    const refused = adminOnly(c);
    if (refused) return refused;
    return learningUnavailable(c);
  });

  // GET /settings/learning/overview
  routes.get("/settings/learning/overview", (c) => {
    const refused = adminOnly(c);
    if (refused) return refused;
    return c.json({
      configuration: "not_configured",
      pendingThreadCount: null,
      pendingCandidateCount: 0,
      publishedSkillCount: null,
      insightCount: null,
      hasActiveRun: false,
      latestRunStatus: null,
      links: { learning: null, candidates: null, runs: null },
    });
  });

  // GET /settings/learning/skills
  routes.get("/settings/learning/skills", (c) => {
    const refused = adminOnly(c);
    if (refused) return refused;
    return c.json({ containerId: null, skills: [], nextCursor: null });
  });

  // GET /settings/learning/skills/:skillName
  routes.get("/settings/learning/skills/:skillName", (c) => {
    const refused = adminOnly(c);
    if (refused) return refused;
    return problem(c, 404, "This skill has not been published.", {
      code: "learning_skill_not_found",
    });
  });

  // GET /settings/learning/proposals
  routes.get("/settings/learning/proposals", (c) => {
    const refused = adminOnly(c);
    if (refused) return refused;
    return c.json(emptyPage("proposals"));
  });

  // GET /settings/learning/proposals/:proposalId
  routes.get("/settings/learning/proposals/:proposalId", (c) => {
    const refused = adminOnly(c);
    if (refused) return refused;
    return problem(c, 404, "This proposal could not be found.", {
      code: "learning_proposal_not_found",
    });
  });

  // POST /settings/learning/proposals/:proposalId/{approve,reject}
  routes.post(
    "/settings/learning/proposals/:proposalId/:action{approve|reject}",
    (c) => {
      const refused = adminOnly(c);
      if (refused) return refused;
      return learningUnavailable(c);
    },
  );

  // GET /settings/learning/insights/:insightId/evidence
  routes.get("/settings/learning/insights/:insightId/evidence", (c) => {
    const refused = adminOnly(c);
    if (refused) return refused;
    return problem(c, 404, "This insight could not be found.", {
      code: "learning_insight_not_found",
    });
  });

  // GET /settings/learning/runs
  routes.get("/settings/learning/runs", (c) => {
    const refused = adminOnly(c);
    if (refused) return refused;
    return c.json(emptyPage("runs"));
  });

  // POST /settings/learning/runs
  routes.post("/settings/learning/runs", (c) => {
    const refused = adminOnly(c);
    if (refused) return refused;
    return learningUnavailable(c);
  });

  // GET /personal-learning-proposals
  routes.get("/personal-learning-proposals", (c) => {
    const refused = adminOnly(c);
    if (refused) return refused;
    return c.json(emptyPage("people"));
  });

  // GET /bots/:botId/learning-status
  routes.get("/bots/:botId/learning-status", (c) => {
    const refused = adminOnly(c);
    if (refused) return refused;
    return c.json({ configured: false, initialized: false, stale: false });
  });

  // GET /skill-sharing-requests
  routes.get("/skill-sharing-requests", (c) => {
    const refused = adminOnly(c);
    if (refused) return refused;
    return c.json(emptyPage("requests"));
  });

  // POST /skill-sharing-requests/:id/{approve,decline}
  routes.post(
    "/skill-sharing-requests/:skillSharingRequestId/:action{approve|decline}",
    (c) => {
      const refused = adminOnly(c);
      if (refused) return refused;
      return learningUnavailable(c);
    },
  );

  // GET /people/:personId/learning-settings
  routes.get("/people/:personId/learning-settings", (c) => {
    const refused = selfOrAdmin(c);
    if (refused) return refused;
    return c.json({
      mode: "closed",
      sharingAllowed: false,
      autoApprove: null,
      skills: null,
      unavailable: "unavailable",
    });
  });

  // PATCH /people/:personId/learning-settings
  routes.patch("/people/:personId/learning-settings", (c) => {
    const refused = selfOrAdmin(c);
    if (refused) return refused;
    return learningUnavailable(c);
  });

  // GET /people/:personId/learning-review
  routes.get("/people/:personId/learning-review", (c) => {
    const refused = selfOrAdmin(c);
    if (refused) return refused;
    return c.json({
      canReview: false,
      autoApprove: null,
      approved: 0,
      spaces: [],
    });
  });

  // GET /people/:personId/learning-proposals
  routes.get("/people/:personId/learning-proposals", (c) => {
    const refused = selfOrAdmin(c);
    if (refused) return refused;
    return c.json(emptyPage("skills"));
  });

  // GET /people/:personId/learning-proposals/:proposalId
  routes.get("/people/:personId/learning-proposals/:proposalId", (c) => {
    const refused = selfOrAdmin(c);
    if (refused) return refused;
    return problem(c, 404, "This proposal could not be found.", {
      code: "learning_proposal_not_found",
    });
  });

  // POST /people/:personId/learning-proposals/:proposalId/{approve,reject}
  routes.post(
    "/people/:personId/learning-proposals/:proposalId/:action{approve|reject}",
    (c) => {
      const refused = selfOrAdmin(c);
      if (refused) return refused;
      return learningUnavailable(c);
    },
  );

  // GET /people/:personId/learning-insights/:insightId/evidence
  routes.get("/people/:personId/learning-insights/:insightId/evidence", (c) => {
    const refused = selfOrAdmin(c);
    if (refused) return refused;
    return problem(c, 404, "This insight could not be found.", {
      code: "learning_insight_not_found",
    });
  });

  // POST /people/:personId/learning-runs
  routes.post("/people/:personId/learning-runs", (c) => {
    const refused = selfOrAdmin(c);
    if (refused) return refused;
    return learningUnavailable(c);
  });

  // GET /people/:personId/recording-titles
  routes.get("/people/:personId/recording-titles", (c) => {
    const refused = selfOrAdmin(c);
    if (refused) return refused;
    return c.json({ recordings: [] });
  });

  // GET /people/:personId/learned-skills/:skillName
  routes.get("/people/:personId/learned-skills/:skillName", (c) => {
    const refused = selfOrAdmin(c);
    if (refused) return refused;
    return problem(c, 404, "This skill has not been learned.", {
      code: "learning_skill_not_found",
    });
  });

  // PATCH /people/:personId/learned-skills/:skillName
  routes.patch("/people/:personId/learned-skills/:skillName", (c) => {
    const refused = selfOrAdmin(c);
    if (refused) return refused;
    return learningUnavailable(c);
  });

  // POST /people/:personId/learned-skills/:skillName/share
  routes.post("/people/:personId/learned-skills/:skillName/share", (c) => {
    const refused = selfOrAdmin(c);
    if (refused) return refused;
    return learningUnavailable(c);
  });

  return routes;
}
