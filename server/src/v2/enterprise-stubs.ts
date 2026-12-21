import { Hono } from "hono";
import { emptyPage, notAvailable, requireAdmin } from "./extension-kit";
import {
  problem,
  resolvePersonId,
  type V2Context,
  type V2Deps,
  type V2Variables,
} from "./org";

/**
 * Enterprise-only modules BotOS's open core does not offer (Decision D1): the searchable audit
 * trail, single sign-on identity providers, auto-review guidance, Team Bots, teams and what-if.
 *
 * Each operation answers the way an organization that has none of these things would: reads are
 * typed, schema-conforming empty answers (validated against `app/src/lib/api/generated`), lookups
 * of one thing are a "not found" problem naming that thing, and writes are a 501
 * `enterprise_only` problem. Never a raw 404, so the app renders an empty state rather than an
 * error. Admin-only operations still refuse a member with 403 first, exactly as the full module
 * would, so the authorization contract does not change when the module is swapped in.
 */

const ENTERPRISE_ONLY = "enterprise_only";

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

export function createV2EnterpriseStubRoutes(_deps: V2Deps) {
  const routes = new Hono<{ Variables: V2Variables }>();

  // ── Audit events (admin) ─────────────────────────────────────────────────

  routes.get("/audit-events", (c) => {
    const refused = requireAdmin(c, "Only an admin can read the audit trail.");
    if (refused) return refused;
    return c.json(emptyPage("auditEvents"));
  });

  routes.get("/audit-events/export", (c) => {
    const refused = requireAdmin(
      c,
      "Only an admin can export the audit trail.",
    );
    if (refused) return refused;
    return c.body(
      "id,createdAt,actorUserId,initiatorKind,initiatorId,eventType,targetType,targetId,payload\n",
      200,
      {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": 'attachment; filename="audit-events.csv"',
      },
    );
  });

  routes.get("/audit-events/vocabulary", (c) => {
    const refused = requireAdmin(c, "Only an admin can read the audit trail.");
    if (refused) return refused;
    return c.json({ bots: [], people: [], apps: [], tools: [], rules: [] });
  });

  routes.post("/audit-events/ask", (c) => {
    const refused = requireAdmin(
      c,
      "Only an admin can ask about the audit trail.",
    );
    if (refused) return refused;
    return enterpriseOnly(c, "Asking the audit trail");
  });

  // ── Identity providers (admin) ───────────────────────────────────────────

  routes.get("/identity-providers", (c) => {
    const refused = requireAdmin(
      c,
      "Only an admin can see identity providers.",
    );
    if (refused) return refused;
    return c.json(emptyPage("identityProviders"));
  });

  routes.post("/identity-providers", (c) => {
    const refused = requireAdmin(
      c,
      "Only an admin can add an identity provider.",
    );
    if (refused) return refused;
    return enterpriseOnly(c, "Single sign-on");
  });

  routes.delete("/identity-providers/:identityProviderId", (c) => {
    const refused = requireAdmin(
      c,
      "Only an admin can remove an identity provider.",
    );
    if (refused) return refused;
    return notFound(
      c,
      "Identity provider not found.",
      "identity_provider_not_found",
    );
  });

  // ── Reviewer guidance (admin) ────────────────────────────────────────────

  routes.get("/reviewer-guidance", (c) => {
    const refused = requireAdmin(
      c,
      "Only an admin can read auto-review guidance.",
    );
    if (refused) return refused;
    return c.json({ guidance: null });
  });

  routes.put("/reviewer-guidance", (c) => {
    const refused = requireAdmin(
      c,
      "Only an admin can save auto-review guidance.",
    );
    if (refused) return refused;
    return enterpriseOnly(c, "Auto-review guidance");
  });

  routes.delete("/reviewer-guidance", (c) => {
    const refused = requireAdmin(
      c,
      "Only an admin can remove auto-review guidance.",
    );
    if (refused) return refused;
    // Nothing saved, so removing it leaves it as it was: removed.
    return c.body(null, 204);
  });

  routes.post("/reviewer-guidance/check", (c) => {
    const refused = requireAdmin(
      c,
      "Only an admin can check auto-review guidance.",
    );
    if (refused) return refused;
    return enterpriseOnly(c, "Auto-review guidance");
  });

  routes.get("/reviewer-guidance/replay", (c) => {
    const refused = requireAdmin(
      c,
      "Only an admin can replay auto-review guidance.",
    );
    if (refused) return refused;
    return c.json({ calls: 0, skippedSafety: 0 });
  });

  routes.post("/reviewer-guidance/replay", (c) => {
    const refused = requireAdmin(
      c,
      "Only an admin can replay auto-review guidance.",
    );
    if (refused) return refused;
    return enterpriseOnly(c, "Auto-review guidance");
  });

  // ── Team Bots ────────────────────────────────────────────────────────────

  routes.get("/team-bots", (c) => c.json(emptyPage("teamBots")));

  routes.get("/team-bots/:botId", (c) =>
    notFound(c, "Team Bot not found.", "team_bot_not_found"),
  );

  routes.put("/team-bots/:botId", (c) => {
    const refused = requireAdmin(c, "Only an admin can publish a Team Bot.");
    if (refused) return refused;
    return enterpriseOnly(c, "Team Bots");
  });

  routes.delete("/team-bots/:botId", (c) => {
    const refused = requireAdmin(c, "Only an admin can unpublish a Team Bot.");
    if (refused) return refused;
    return notFound(c, "Team Bot not found.", "team_bot_not_found");
  });

  routes.put("/team-bots/:botId/group-assignments/:group", (c) => {
    const refused = requireAdmin(c, "Only an admin can assign a Team Bot.");
    if (refused) return refused;
    return enterpriseOnly(c, "Team Bots");
  });

  routes.delete("/team-bots/:botId/group-assignments/:group", (c) => {
    const refused = requireAdmin(c, "Only an admin can unassign a Team Bot.");
    if (refused) return refused;
    return notFound(c, "Team Bot not found.", "team_bot_not_found");
  });

  routes.post("/team-bots/:botId/answer-consent", (c) =>
    notFound(c, "Team Bot not found.", "team_bot_not_found"),
  );

  routes.post("/people/:personId/clear-team-bot-consents", (c) => {
    const resolved = resolvePersonId(c, c.req.param("personId"), {
      selfOnly: true,
    });
    if (!resolved.ok) return resolved.response;
    // No Team Bots, so no answers to forget.
    return c.body(null, 204);
  });

  // ── Teams ────────────────────────────────────────────────────────────────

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

  routes.get("/what-if/vocabulary", (c) => {
    const refused = requireAdmin(c, "Only an admin can ask what-if questions.");
    if (refused) return refused;
    return c.json({ bots: [], people: [], groups: [], teams: [], apps: [] });
  });

  routes.post("/what-if/ask", (c) => {
    const refused = requireAdmin(c, "Only an admin can ask what-if questions.");
    if (refused) return refused;
    return enterpriseOnly(c, "What-if");
  });

  routes.post("/what-if/check", (c) => {
    const refused = requireAdmin(c, "Only an admin can ask what-if questions.");
    if (refused) return refused;
    return enterpriseOnly(c, "What-if");
  });

  routes.get("/what-if/explanations/:auditEventId", (c) => {
    const refused = requireAdmin(c, "Only an admin can ask what-if questions.");
    if (refused) return refused;
    return notFound(c, "Audit event not found.", "audit_event_not_found");
  });

  return routes;
}
