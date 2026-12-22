import { Hono } from "hono";
import {
  emptyPage,
  isUnmounted,
  notAvailable,
  readJson,
  relay,
  requireAdmin,
  seg,
} from "./extension-kit";
import {
  delegateV1,
  problem,
  resolvePersonId,
  toProblemResponse,
  type V2Context,
  type V2Deps,
  type V2Variables,
} from "./org";

/**
 * Adapters for the five V2 modules backed by real v1 Postgres routes in `server/src/app.ts`:
 *
 * - Audit events      → `/api/admin/audit-events*` (`auditReader` + `createAuditAskRoutes`)
 * - Identity providers → `/api/admin/identity-providers*` + Better Auth `/api/auth/sso/register`
 * - Reviewer guidance → `/api/approvals/team/guidance*` (`createReviewerGuidanceRoutes`)
 * - Team Bots         → `/api/team-bots*` (`createTeamBotRoutes`)
 * - What-if           → `/api/admin/what-if*` (`createWhatIfRoutes`)
 *
 * Teams (`/teams*`) has no mounted v1 backend yet and stays cleanly stubbed.
 *
 * When a backing store is absent in a deployment (unmounted 404 or unconfigured 503), reads answer
 * typed, schema-conforming empty values and writes answer RFC-9457 503 problems (never a raw 404).
 * Admin-only operations still refuse a member with 403 `admin_only` before delegating.
 */

const ENTERPRISE_ONLY = "enterprise_only";

const EMPTY_AUDIT_CSV =
  "id,createdAt,eventType,actorUserId,initiatorKind,initiatorId,targetType,targetId,decisionAllowed,decisionRule,bot,payload\n";

function enterpriseOnly(context: V2Context, what: string): Response {
  return notAvailable(
    context,
    `Not available in Supabots: ${what}.`,
    ENTERPRISE_ONLY,
  );
}

function notFound(context: V2Context, detail: string, code: string) {
  return problem(context, 404, detail, { code });
}

// ── v1 payload shapes ────────────────────────────────────────────────────────

type V1AuditPage = {
  events?: unknown[];
  nextCursor?: string | null;
};

type V1IdentityProvider = {
  providerId: string;
  issuer: string;
  domain: string;
  protocol: "saml" | "oidc";
  registeredBy: string | null;
};

type V1TeamBot = {
  id: string;
  name: string;
  title: string;
  roleDescription: string;
  mine: boolean;
  audience: "team" | "people";
  publishedAt: string;
  assigned: boolean;
  visibleToTeam: boolean;
  people?: string[];
  groups?: string[];
  assignments?: string[];
};

type V1TeamBotsList = {
  teamBots?: V1TeamBot[];
  publishable?: unknown[];
};

type V1WhatIfVocabulary = {
  bots: unknown[];
  people: unknown[];
  groups: unknown[];
  teams?: unknown[];
  apps: unknown[];
};

// ── Mapping helpers ──────────────────────────────────────────────────────────

function mapIdentityProvider(provider: V1IdentityProvider) {
  return {
    id: provider.providerId,
    issuer: provider.issuer,
    domain: provider.domain,
    protocol: provider.protocol,
    registeredBy: provider.registeredBy ?? null,
  };
}

function mapTeamBot(bot: V1TeamBot) {
  return {
    botId: bot.id,
    name: bot.name,
    title: bot.title,
    roleDescription: bot.roleDescription,
    mine: Boolean(bot.mine),
    audience: bot.audience,
    publishedAt: bot.publishedAt,
    assigned: Boolean(bot.assigned),
    visibleToTeam: Boolean(bot.visibleToTeam),
    ...(bot.people !== undefined ? { people: bot.people } : {}),
    ...(bot.groups !== undefined ? { groups: bot.groups } : {}),
    ...(bot.assignments !== undefined
      ? { assignedGroups: bot.assignments }
      : {}),
  };
}

function isUnavailable(response: Response): boolean {
  return isUnmounted(response) || response.status === 503;
}

/** Converts a v1 404 JSON response into an RFC-9457 problem carrying `code`. */
async function problemWithNotFoundCode(
  context: V2Context,
  response: Response,
  fallbackDetail: string,
  code: string,
): Promise<Response> {
  if (response.status === 404) {
    const parsed = (await response
      .clone()
      .json()
      .catch(() => null)) as { error?: unknown; detail?: unknown } | null;
    const detail =
      typeof parsed?.detail === "string"
        ? parsed.detail
        : typeof parsed?.error === "string"
          ? parsed.error
          : fallbackDetail;
    return notFound(context, detail, code);
  }
  return toProblemResponse(context, response);
}

/** Reads the filtered v1 Team Bots list and returns the matching mapped bot, if visible. */
async function findTeamBot(
  context: V2Context,
  deps: Pick<V2Deps, "v1Fetch">,
  botId: string,
): Promise<
  | { ok: true; teamBot: ReturnType<typeof mapTeamBot> }
  | { ok: false; response: Response }
> {
  const response = await delegateV1(context, deps, "/api/team-bots", {
    method: "GET",
  });
  if (isUnmounted(response)) {
    return {
      ok: false,
      response: notFound(context, "Team Bot not found.", "team_bot_not_found"),
    };
  }
  if (response.status >= 400) {
    return { ok: false, response: await toProblemResponse(context, response) };
  }
  const data = (await response
    .json()
    .catch(() => null)) as V1TeamBotsList | null;
  const match = data?.teamBots?.find((row) => row.id === botId);
  if (!match) {
    return {
      ok: false,
      response: notFound(context, "Team Bot not found.", "team_bot_not_found"),
    };
  }
  return { ok: true, teamBot: mapTeamBot(match) };
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

export function createV2EnterpriseStubRoutes(deps: V2Deps) {
  const routes = new Hono<{ Variables: V2Variables }>();

  // ── Audit events (admin) ─────────────────────────────────────────────────

  routes.get("/audit-events", async (c) => {
    const refused = requireAdmin(c, "Only an admin can read the audit trail.");
    if (refused) return refused;
    const query = new URLSearchParams(new URL(c.req.url).searchParams);
    query.delete("format");
    const response = await delegateV1(c, deps, "/api/admin/audit-events", {
      method: "GET",
      query,
    });
    if (isUnavailable(response)) {
      return c.json(emptyPage("auditEvents"));
    }
    if (response.status >= 400) {
      return toProblemResponse(c, response);
    }
    const data = (await response
      .json()
      .catch(() => null)) as V1AuditPage | null;
    c.header("cache-control", "private, no-store");
    return c.json({
      auditEvents: Array.isArray(data?.events) ? data.events : [],
      nextCursor: data?.nextCursor ?? null,
    });
  });

  routes.get("/audit-events/export", async (c) => {
    const refused = requireAdmin(
      c,
      "Only an admin can export the audit trail.",
    );
    if (refused) return refused;
    const query = new URLSearchParams(new URL(c.req.url).searchParams);
    query.delete("cursor");
    query.delete("limit");
    query.set("format", "csv");
    const response = await delegateV1(c, deps, "/api/admin/audit-events", {
      method: "GET",
      query,
    });
    if (isUnavailable(response)) {
      return c.body(EMPTY_AUDIT_CSV, 200, {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": 'attachment; filename="audit-events.csv"',
        "cache-control": "private, no-store",
      });
    }
    if (response.status >= 400) {
      return toProblemResponse(c, response);
    }
    const body = await response.text();
    const headers: Record<string, string> = {
      "content-type":
        response.headers.get("content-type") ?? "text/csv; charset=utf-8",
      "content-disposition":
        response.headers.get("content-disposition") ??
        'attachment; filename="audit-events.csv"',
      "cache-control": "private, no-store",
    };
    const truncated = response.headers.get("x-audit-export-truncated");
    if (truncated) {
      headers["openbot-export-truncated"] = truncated;
    }
    return c.body(body, 200, headers);
  });

  routes.get("/audit-events/vocabulary", async (c) => {
    const refused = requireAdmin(c, "Only an admin can read the audit trail.");
    if (refused) return refused;
    const response = await delegateV1(
      c,
      deps,
      "/api/admin/audit-events/vocabulary",
      { method: "GET" },
    );
    if (isUnavailable(response)) {
      return c.json({ bots: [], people: [], apps: [], tools: [], rules: [] });
    }
    if (response.status >= 400) {
      return toProblemResponse(c, response);
    }
    const data = (await response.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    c.header("cache-control", "private, no-store");
    return c.json(
      data ?? { bots: [], people: [], apps: [], tools: [], rules: [] },
    );
  });

  routes.post("/audit-events/ask", async (c) => {
    const refused = requireAdmin(
      c,
      "Only an admin can ask about the audit trail.",
    );
    if (refused) return refused;
    const body = (await readJson(c)) ?? {};
    return relay(c, deps, "/api/admin/audit-events/ask", {
      method: "POST",
      body,
      fallback: (ctx) =>
        notAvailable(
          ctx,
          "Asking the audit trail is not configured on this deployment.",
          "audit_ask_not_configured",
          503,
        ),
    });
  });

  // ── Identity providers (admin) ───────────────────────────────────────────

  routes.get("/identity-providers", async (c) => {
    const refused = requireAdmin(
      c,
      "Only an admin can see identity providers.",
    );
    if (refused) return refused;
    const response = await delegateV1(
      c,
      deps,
      "/api/admin/identity-providers",
      { method: "GET" },
    );
    if (isUnavailable(response)) {
      return c.json(emptyPage("identityProviders"));
    }
    if (response.status >= 400) {
      return toProblemResponse(c, response);
    }
    const data = (await response.json().catch(() => null)) as {
      providers?: V1IdentityProvider[];
    } | null;
    c.header("cache-control", "private, no-store");
    return c.json({
      identityProviders: Array.isArray(data?.providers)
        ? data.providers.map(mapIdentityProvider)
        : [],
      nextCursor: null,
    });
  });

  routes.post("/identity-providers", async (c) => {
    const refused = requireAdmin(
      c,
      "Only an admin can add an identity provider.",
    );
    if (refused) return refused;
    const raw = (await readJson<Record<string, unknown>>(c)) ?? {};
    const protocol = raw.protocol;
    const id = nonEmptyString(raw.id);
    const domain = nonEmptyString(raw.domain);
    const issuer = nonEmptyString(raw.issuer);

    let payload: Record<string, unknown> | null = null;
    if (protocol === "saml") {
      const entryPoint = nonEmptyString(raw.entryPoint);
      const metadata = nonEmptyString(raw.metadata);
      if (id && domain && issuer && entryPoint && metadata) {
        payload = {
          providerId: id,
          domain,
          issuer,
          samlConfig: {
            entryPoint,
            idpMetadata: { metadata },
          },
        };
      }
    } else if (protocol === "oidc") {
      const clientId = nonEmptyString(raw.clientId);
      const clientSecret = nonEmptyString(raw.clientSecret);
      if (id && domain && issuer && clientId && clientSecret) {
        payload = {
          providerId: id,
          domain,
          issuer,
          oidcConfig: {
            clientId,
            clientSecret,
          },
        };
      }
    }

    if (
      !id ||
      !domain ||
      !issuer ||
      !payload ||
      (protocol !== "saml" && protocol !== "oidc")
    ) {
      return problem(c, 400, "Supply a valid SAML or OIDC identity provider.", {
        code: "invalid_request",
      });
    }

    const response = await delegateV1(c, deps, "/api/auth/sso/register", {
      method: "POST",
      body: payload,
    });
    if (isUnmounted(response)) {
      return notAvailable(
        c,
        "Single sign-on is not configured on this deployment.",
        "identity_providers_not_configured",
        503,
      );
    }
    if (response.status >= 400) {
      return toProblemResponse(c, response);
    }

    const created = (await response.json().catch(() => null)) as {
      providerId?: string;
      issuer?: string;
      domain?: string;
      userId?: string | null;
      samlConfig?: unknown;
    } | null;

    // Project strictly so client secrets and signing certificates never leave the server.
    const identityProvider = {
      id: typeof created?.providerId === "string" ? created.providerId : id,
      issuer: typeof created?.issuer === "string" ? created.issuer : issuer,
      domain: typeof created?.domain === "string" ? created.domain : domain,
      protocol: created?.samlConfig ? ("saml" as const) : protocol,
      registeredBy:
        typeof created?.userId === "string" ? created.userId : c.var.actor.id,
    };

    c.header(
      "location",
      `/api/v2/organizations/${seg(c.var.organizationId)}/identity-providers/${seg(identityProvider.id)}`,
    );
    c.header("cache-control", "private, no-store");
    return c.json({ identityProvider }, 201);
  });

  routes.delete("/identity-providers/:identityProviderId", async (c) => {
    const refused = requireAdmin(
      c,
      "Only an admin can remove an identity provider.",
    );
    if (refused) return refused;
    const id = c.req.param("identityProviderId");
    const response = await delegateV1(
      c,
      deps,
      `/api/admin/identity-providers/${seg(id)}`,
      { method: "DELETE" },
    );
    if (isUnmounted(response)) {
      return notFound(
        c,
        "Identity provider not found.",
        "identity_provider_not_found",
      );
    }
    if (response.status >= 400) {
      return problemWithNotFoundCode(
        c,
        response,
        "Identity provider not found.",
        "identity_provider_not_found",
      );
    }
    return c.body(null, 204);
  });

  // ── Reviewer guidance (admin) ────────────────────────────────────────────

  routes.get("/reviewer-guidance", async (c) => {
    const refused = requireAdmin(
      c,
      "Only an admin can read auto-review guidance.",
    );
    if (refused) return refused;
    const response = await delegateV1(c, deps, "/api/approvals/team/guidance", {
      method: "GET",
    });
    if (isUnavailable(response)) {
      return c.json({ guidance: null });
    }
    if (response.status >= 400) {
      return toProblemResponse(c, response);
    }
    const data = (await response.json().catch(() => null)) as {
      guidance?: string | null;
    } | null;
    c.header("cache-control", "private, no-store");
    return c.json({ guidance: data?.guidance ?? null });
  });

  routes.put("/reviewer-guidance", async (c) => {
    const refused = requireAdmin(
      c,
      "Only an admin can save auto-review guidance.",
    );
    if (refused) return refused;
    const body = (await readJson(c)) ?? {};
    return relay(c, deps, "/api/approvals/team/guidance", {
      method: "PUT",
      body,
      fallback: (ctx) =>
        notAvailable(
          ctx,
          "Auto-review guidance is not configured on this deployment.",
          "reviewer_guidance_not_configured",
          503,
        ),
    });
  });

  routes.delete("/reviewer-guidance", async (c) => {
    const refused = requireAdmin(
      c,
      "Only an admin can remove auto-review guidance.",
    );
    if (refused) return refused;
    return relay(c, deps, "/api/approvals/team/guidance", {
      method: "DELETE",
      status: 204,
      fallback: (ctx) => ctx.body(null, 204),
    });
  });

  routes.post("/reviewer-guidance/check", async (c) => {
    const refused = requireAdmin(
      c,
      "Only an admin can check auto-review guidance.",
    );
    if (refused) return refused;
    const body = (await readJson(c)) ?? {};
    return relay(c, deps, "/api/approvals/team/guidance/check", {
      method: "POST",
      body,
      fallback: (ctx) =>
        notAvailable(
          ctx,
          "Auto-review guidance is not configured on this deployment.",
          "reviewer_guidance_not_configured",
          503,
        ),
    });
  });

  routes.get("/reviewer-guidance/replay", async (c) => {
    const refused = requireAdmin(
      c,
      "Only an admin can replay auto-review guidance.",
    );
    if (refused) return refused;
    const query = new URL(c.req.url).searchParams;
    const response = await delegateV1(
      c,
      deps,
      "/api/approvals/team/guidance/backtest",
      { method: "GET", query },
    );
    if (isUnavailable(response)) {
      return c.json({ calls: 0, skippedSafety: 0 });
    }
    if (response.status >= 400) {
      return toProblemResponse(c, response);
    }
    const data = (await response.json().catch(() => null)) as {
      calls?: number;
      skippedSafety?: number;
    } | null;
    c.header("cache-control", "private, no-store");
    return c.json({
      calls: data?.calls ?? 0,
      skippedSafety: data?.skippedSafety ?? 0,
    });
  });

  routes.post("/reviewer-guidance/replay", async (c) => {
    const refused = requireAdmin(
      c,
      "Only an admin can replay auto-review guidance.",
    );
    if (refused) return refused;
    const body = (await readJson(c)) ?? {};
    return relay(c, deps, "/api/approvals/team/guidance/backtest", {
      method: "POST",
      body,
      fallback: (ctx) =>
        notAvailable(
          ctx,
          "Auto-review guidance is not configured on this deployment.",
          "reviewer_guidance_not_configured",
          503,
        ),
    });
  });

  // ── Team Bots ────────────────────────────────────────────────────────────

  routes.get("/team-bots", async (c) => {
    const response = await delegateV1(c, deps, "/api/team-bots", {
      method: "GET",
    });
    if (isUnavailable(response)) {
      return c.json(emptyPage("teamBots"));
    }
    if (response.status >= 400) {
      return toProblemResponse(c, response);
    }
    const data = (await response
      .json()
      .catch(() => null)) as V1TeamBotsList | null;
    c.header("cache-control", "private, no-store");
    return c.json({
      teamBots: Array.isArray(data?.teamBots)
        ? data.teamBots.map(mapTeamBot)
        : [],
      nextCursor: null,
    });
  });

  routes.get("/team-bots/:botId", async (c) => {
    const found = await findTeamBot(c, deps, c.req.param("botId"));
    if (!found.ok) return found.response;
    c.header("cache-control", "private, no-store");
    return c.json({ teamBot: found.teamBot });
  });

  routes.put("/team-bots/:botId", async (c) => {
    const botId = c.req.param("botId");
    const raw = (await readJson<Record<string, unknown>>(c)) ?? {};
    if (Array.isArray(raw.teams) && raw.teams.length > 0) {
      return problem(c, 400, "Teams are not available in this deployment.", {
        code: "invalid_request",
      });
    }
    const body: Record<string, unknown> = {
      ...(raw.audience !== undefined ? { audience: raw.audience } : {}),
      ...(raw.emails !== undefined ? { emails: raw.emails } : {}),
      ...(raw.groups !== undefined ? { groups: raw.groups } : {}),
    };
    const response = await delegateV1(
      c,
      deps,
      `/api/team-bots/${seg(botId)}/publication`,
      { method: "PUT", body },
    );
    if (isUnmounted(response)) {
      return notAvailable(
        c,
        "Team Bots are not configured on this deployment.",
        "team_bots_not_configured",
        503,
      );
    }
    if (response.status >= 400) {
      return problemWithNotFoundCode(
        c,
        response,
        "Team Bot not found.",
        "team_bot_not_found",
      );
    }
    const result = (await response.json().catch(() => null)) as {
      sharedApps?: unknown;
    } | null;
    const found = await findTeamBot(c, deps, botId);
    if (!found.ok) return found.response;
    c.header("cache-control", "private, no-store");
    return c.json({
      teamBot: found.teamBot,
      sharedApps: result?.sharedApps ?? { approved: [], needsApproval: [] },
    });
  });

  routes.delete("/team-bots/:botId", async (c) => {
    const botId = c.req.param("botId");
    const response = await delegateV1(
      c,
      deps,
      `/api/team-bots/${seg(botId)}/publication`,
      { method: "DELETE" },
    );
    if (isUnmounted(response)) {
      return notFound(c, "Team Bot not found.", "team_bot_not_found");
    }
    if (response.status >= 400) {
      return problemWithNotFoundCode(
        c,
        response,
        "Team Bot not found.",
        "team_bot_not_found",
      );
    }
    return c.body(null, 204);
  });

  routes.put("/team-bots/:botId/group-assignments/:group", async (c) => {
    const refused = requireAdmin(c, "Only an admin can assign a Team Bot.");
    if (refused) return refused;
    const botId = c.req.param("botId");
    const group = c.req.param("group");
    const response = await delegateV1(
      c,
      deps,
      `/api/team-bots/${seg(botId)}/assignments`,
      { method: "POST", body: { group } },
    );
    if (isUnmounted(response)) {
      return notAvailable(
        c,
        "Team Bots are not configured on this deployment.",
        "team_bots_not_configured",
        503,
      );
    }
    if (response.status >= 400) {
      return problemWithNotFoundCode(
        c,
        response,
        "Team Bot not found.",
        "team_bot_not_found",
      );
    }
    const result = (await response.json().catch(() => null)) as {
      sharedApps?: unknown;
    } | null;
    const found = await findTeamBot(c, deps, botId);
    if (!found.ok) return found.response;
    c.header("cache-control", "private, no-store");
    return c.json({
      teamBot: found.teamBot,
      sharedApps: result?.sharedApps ?? { approved: [], needsApproval: [] },
    });
  });

  routes.delete("/team-bots/:botId/group-assignments/:group", async (c) => {
    const refused = requireAdmin(c, "Only an admin can unassign a Team Bot.");
    if (refused) return refused;
    const botId = c.req.param("botId");
    const group = c.req.param("group");
    const response = await delegateV1(
      c,
      deps,
      `/api/team-bots/${seg(botId)}/assignments/${seg(group)}`,
      { method: "DELETE" },
    );
    if (isUnmounted(response)) {
      return notFound(c, "Team Bot not found.", "team_bot_not_found");
    }
    if (response.status >= 400) {
      return problemWithNotFoundCode(
        c,
        response,
        "Team Bot not found.",
        "team_bot_not_found",
      );
    }
    return c.body(null, 204);
  });

  routes.post("/team-bots/:botId/answer-consent", async (c) => {
    const botId = c.req.param("botId");
    const body = (await readJson(c)) ?? {};
    const response = await delegateV1(
      c,
      deps,
      `/api/team-bots/${seg(botId)}/consents`,
      { method: "POST", body },
    );
    if (isUnmounted(response)) {
      return notFound(c, "Team Bot not found.", "team_bot_not_found");
    }
    if (response.status >= 400) {
      return problemWithNotFoundCode(
        c,
        response,
        "Team Bot not found.",
        "team_bot_not_found",
      );
    }
    return c.body(null, 204);
  });

  routes.post("/people/:personId/clear-team-bot-consents", async (c) => {
    const resolved = resolvePersonId(c, c.req.param("personId"), {
      selfOnly: true,
    });
    if (!resolved.ok) return resolved.response;
    return relay(c, deps, "/api/team-bots/consents", {
      method: "DELETE",
      status: 204,
      fallback: (ctx) => ctx.body(null, 204),
    });
  });

  // ── Teams (no mounted v1 backend yet — stays stubbed) ────────────────────

  routes.get("/teams", (c) => c.json(emptyPage("teams", { canCreate: false })));

  routes.post("/teams", (c) => {
    const refused = requireAdmin(c, "Only an admin can create teams.");
    if (refused) return refused;
    return enterpriseOnly(c, "Teams");
  });

  routes.get("/teams/:teamId", (c) =>
    notFound(c, "Team not found.", "team_not_found"),
  );

  routes.patch("/teams/:teamId", (c) =>
    notFound(c, "Team not found.", "team_not_found"),
  );

  routes.delete("/teams/:teamId", (c) => {
    const refused = requireAdmin(c, "Only an admin can delete teams.");
    if (refused) return refused;
    return notFound(c, "Team not found.", "team_not_found");
  });

  routes.get("/teams/:teamId/members", (c) =>
    notFound(c, "Team not found.", "team_not_found"),
  );

  routes.put("/teams/:teamId/members/:memberId", (c) =>
    notFound(c, "Team not found.", "team_not_found"),
  );

  routes.delete("/teams/:teamId/members/:memberId", (c) =>
    notFound(c, "Team not found.", "team_not_found"),
  );

  // ── What-if (admin) ──────────────────────────────────────────────────────

  routes.get("/what-if/vocabulary", async (c) => {
    const refused = requireAdmin(c, "Only an admin can ask what-if questions.");
    if (refused) return refused;
    const response = await delegateV1(
      c,
      deps,
      "/api/admin/what-if/vocabulary",
      {
        method: "GET",
      },
    );
    if (isUnavailable(response)) {
      return c.json({ bots: [], people: [], groups: [], teams: [], apps: [] });
    }
    if (response.status >= 400) {
      return toProblemResponse(c, response);
    }
    const data = (await response
      .json()
      .catch(() => null)) as V1WhatIfVocabulary | null;
    c.header("cache-control", "private, no-store");
    return c.json({
      bots: data?.bots ?? [],
      people: data?.people ?? [],
      groups: data?.groups ?? [],
      teams: data?.teams ?? [],
      apps: data?.apps ?? [],
    });
  });

  routes.post("/what-if/ask", async (c) => {
    const refused = requireAdmin(c, "Only an admin can ask what-if questions.");
    if (refused) return refused;
    const body = (await readJson(c)) ?? {};
    return relay(c, deps, "/api/admin/what-if/ask", {
      method: "POST",
      body,
      fallback: (ctx) =>
        notAvailable(
          ctx,
          "What-if simulation is not configured on this deployment.",
          "what_if_not_configured",
          503,
        ),
    });
  });

  routes.post("/what-if/check", async (c) => {
    const refused = requireAdmin(c, "Only an admin can ask what-if questions.");
    if (refused) return refused;
    const body = (await readJson(c)) ?? {};
    return relay(c, deps, "/api/admin/what-if/check", {
      method: "POST",
      body,
      fallback: (ctx) =>
        notAvailable(
          ctx,
          "What-if simulation is not configured on this deployment.",
          "what_if_not_configured",
          503,
        ),
    });
  });

  routes.get("/what-if/explanations/:auditEventId", async (c) => {
    const refused = requireAdmin(c, "Only an admin can ask what-if questions.");
    if (refused) return refused;
    const id = c.req.param("auditEventId");
    const response = await delegateV1(
      c,
      deps,
      `/api/admin/what-if/explain/${seg(id)}`,
      { method: "GET" },
    );
    if (isUnmounted(response)) {
      return notFound(c, "Audit event not found.", "audit_event_not_found");
    }
    if (response.status >= 400) {
      return problemWithNotFoundCode(
        c,
        response,
        "Audit event not found.",
        "audit_event_not_found",
      );
    }
    const data = (await response.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    c.header("cache-control", "private, no-store");
    return c.json(data ?? {});
  });

  return routes;
}
