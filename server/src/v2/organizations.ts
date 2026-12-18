import { DEFAULT_ATTACHMENT_LIMITS } from "@openbot/shared/attachments";
import { Hono } from "hono";
import { deploymentCanIsolate } from "../agents/isolation";
import {
  DEFAULT_ORGANIZATION_ID,
  delegateV1Json,
  problem,
  toPersonRole,
  type V2Deps,
  type V2Variables,
} from "./org";

function defaultOrganization(deps: V2Deps, role: readonly string[] | string) {
  const personal = deps.config.edition === "personal";
  return {
    id: DEFAULT_ORGANIZATION_ID,
    slug: DEFAULT_ORGANIZATION_ID,
    name: personal ? "Personal" : "Workspace",
    personal,
    role: toPersonRole(role),
    active: true,
  };
}

/**
 * Top-level `/organizations` and `/invitations` routes
 * mounted under `/api/v2/people/me` (outside `:organizationId`).
 */
export function createV2TopLevelOrganizationRoutes(deps: V2Deps) {
  const routes = new Hono<{ Variables: V2Variables }>();

  // GET /api/v2/people/me/organizations
  routes.get("/organizations", async (c) => {
    return c.json({
      organizations: [defaultOrganization(deps, c.var.actor.role)],
      canCreate: false,
      nextCursor: null,
    });
  });

  // POST /api/v2/people/me/organizations
  routes.post("/organizations", async (c) =>
    problem(
      c,
      403,
      "Creating additional organizations is not supported on this deployment.",
      { code: "organization_creation_disabled" },
    ),
  );

  // GET /api/v2/people/me/invitations
  routes.get("/invitations", async (c) =>
    c.json({ invitations: [], nextCursor: null }),
  );

  // GET /api/v2/people/me/invitations/:invitationId
  routes.get("/invitations/:invitationId", async (c) =>
    problem(c, 404, "Invitation not found.", { code: "invitation_not_found" }),
  );

  // POST /api/v2/people/me/invitations/:invitationId/accept
  routes.post("/invitations/:invitationId/accept", async (c) =>
    problem(c, 404, "Invitation not found.", { code: "invitation_not_found" }),
  );

  // POST /api/v2/people/me/invitations/:invitationId/decline
  routes.post("/invitations/:invitationId/decline", async (c) =>
    problem(c, 404, "Invitation not found.", { code: "invitation_not_found" }),
  );

  return routes;
}

/**
 * Public `/deployment` route mounted under `/api/v2/organizations/:organizationId`
 * BEFORE `requireUser`, because the login screen queries deployment capabilities
 * before a session exists.
 */
export function createV2DeploymentRoute(deps: V2Deps) {
  const routes = new Hono<{ Variables: V2Variables }>();

  routes.get("/deployment", async (c) => {
    const res = await delegateV1Json<{
      edition: string;
      localEvaluation: boolean;
      generativeUi: boolean;
      selfHostBanner: boolean;
      transcription: boolean;
      voice: boolean;
      durableHistory: boolean;
      authProviders: string[];
      ssoConfigured: boolean;
      ssoRequired: boolean;
    }>(c, deps, "/api/capabilities");
    if (!res.ok) return res.response;
    const cap = res.data;
    const hasComputer = Boolean(deps.hasComputerGateway);
    return c.json({
      edition: cap.edition,
      localEvaluation: cap.localEvaluation,
      generativeUi: cap.generativeUi,
      selfHostBanner: cap.selfHostBanner,
      transcription: cap.transcription,
      voice: cap.voice,
      durableHistory: cap.durableHistory,
      authProviders: cap.authProviders,
      ssoConfigured: cap.ssoConfigured,
      ssoRequired: cap.ssoRequired,
      builtInBots: Boolean(deps.hasBuiltInBots),
      isolatedBots: hasComputer && deploymentCanIsolate(deps.config.computer),
      botComputers: hasComputer,
      attachmentLimits: DEFAULT_ATTACHMENT_LIMITS,
      api: ["v2"],
    });
  });

  return routes;
}

type V1EnterpriseSnapshot = {
  settings: Record<string, unknown>;
  groups?: string[];
  defaultDestinations?: string[];
  mcpServers?: Array<{ id: string; title: string; url: string }>;
  builtInModel?: string | null;
  scim?: {
    configured: boolean;
    connectionId?: string;
    baseUrl?: string | null;
    rotating?: boolean;
  };
  otel?: { configured: boolean };
  actionRecordRetentionDays?: number;
};

function mapEnterpriseToOrganizationSettings(snapshot: V1EnterpriseSnapshot) {
  const s = snapshot.settings ?? {};
  return {
    ssoRequired: Boolean(s.ssoRequired),
    actionRecording: Boolean(s.actionRecording),
    inactiveComputerDays:
      typeof s.inactiveComputerDays === "number" ? s.inactiveComputerDays : 0,
    modelAllowlist: s.modelAllowlist ?? { enabled: false, models: [] },
    mcpAllowlist: s.mcpAllowlist ?? { enabled: false, servers: [] },
    skillSharing: Boolean(s.skillSharing),
    proactiveDailyRuns:
      typeof s.proactiveDailyRuns === "number" ? s.proactiveDailyRuns : 1,
    modelSelection: Boolean(s.modelSelection),
    context: {
      builtInModel: snapshot.builtInModel ?? null,
      directoryGroups: snapshot.groups ?? [],
      apps: (snapshot.mcpServers ?? []).map((srv) => ({
        id: srv.id,
        title: srv.title,
        url: srv.url,
      })),
      defaultDestinations: snapshot.defaultDestinations ?? [],
      scim: {
        configured: Boolean(snapshot.scim?.configured),
        connectionId: snapshot.scim?.connectionId ?? "",
        baseUrl: snapshot.scim?.baseUrl ?? null,
        rotating: Boolean(snapshot.scim?.rotating),
      },
      otel: snapshot.otel ?? { configured: false },
      actionRecordRetentionDays: snapshot.actionRecordRetentionDays ?? 30,
    },
  };
}

/**
 * Authenticated org-scoped routes: `/profile`, `/members`, `/invitations`,
 * `/settings`, `/model-usage`, `/computer-actions`, `/setup-checklist`.
 */
export function createV2OrganizationRoutes(deps: V2Deps) {
  const routes = new Hono<{ Variables: V2Variables }>();

  // PATCH /profile
  routes.patch("/profile", async (c) => {
    if (c.var.actor.role !== "admin") {
      return problem(c, 403, "Only an admin can update organization profile.", {
        code: "admin_only",
      });
    }
    const body = (await c.req.json().catch(() => null)) as {
      name?: unknown;
    } | null;
    if (body?.name !== undefined && typeof body.name !== "string") {
      return problem(c, 400, "Organization name must be a string.");
    }
    const org = defaultOrganization(deps, c.var.actor.role);
    return c.json({
      organization: {
        ...org,
        ...(typeof body?.name === "string" && body.name.trim()
          ? { name: body.name.trim() }
          : {}),
      },
    });
  });

  // GET /members
  routes.get("/members", async (c) => {
    const query = new URL(c.req.url).searchParams;
    const res = await delegateV1Json<{
      people: Array<{
        id: string;
        email: string;
        name?: string | null;
        image?: string | null;
        role?: string;
        lastSignedInAt?: string | null;
      }>;
      nextCursor?: string | null;
    }>(c, deps, "/api/admin/people", { query });
    if (!res.ok) {
      // Single-user / no peopleStore fallback: return the active actor as sole member
      if (deps.config.singleUser) {
        const actor = c.var.actor;
        return c.json({
          members: [
            {
              id: actor.id,
              email: actor.email,
              name: actor.name ?? null,
              image: null,
              role: toPersonRole(actor.role),
              removable: false,
              assignableRoles: ["admin", "member"],
              joinedAt: new Date(0).toISOString(),
            },
          ],
          nextCursor: null,
        });
      }
      return res.response;
    }
    const actorId = c.var.actor.id;
    return c.json({
      members: (res.data?.people ?? []).map((p) => ({
        id: p.id,
        email: p.email,
        name: p.name ?? null,
        image: p.image ?? null,
        role: toPersonRole(p.role ?? "member"),
        removable: p.id !== actorId,
        assignableRoles: ["admin", "member"],
        joinedAt: p.lastSignedInAt ?? new Date(0).toISOString(),
      })),
      nextCursor: res.data?.nextCursor ?? null,
    });
  });

  // PATCH /members/:personId
  routes.patch("/members/:personId", async (c) => {
    const personId = c.req.param("personId");
    const body = (await c.req.json().catch(() => null)) as {
      role?: unknown;
    } | null;
    if (typeof body?.role !== "string") {
      return problem(c, 400, "Send a role to assign.");
    }
    const v1Role =
      body.role === "admin" || body.role === "owner" ? "admin" : "user";
    const res = await delegateV1Json<{
      person: {
        id: string;
        email: string;
        name?: string | null;
        image?: string | null;
        role?: string;
        lastSignedInAt?: string | null;
      };
    }>(c, deps, `/api/admin/people/${encodeURIComponent(personId)}/role`, {
      method: "POST",
      body: { role: v1Role },
    });
    if (!res.ok) return res.response;
    const p = res.data.person;
    return c.json({
      member: {
        id: p.id,
        email: p.email,
        name: p.name ?? null,
        image: p.image ?? null,
        role: toPersonRole(p.role ?? "member"),
        removable: p.id !== c.var.actor.id,
        assignableRoles: ["admin", "member"],
        joinedAt: p.lastSignedInAt ?? new Date(0).toISOString(),
      },
    });
  });

  // DELETE /members/:personId
  routes.delete("/members/:personId", async (c) => {
    const personId = c.req.param("personId");
    const res = await delegateV1Json(
      c,
      deps,
      `/api/admin/people/${encodeURIComponent(personId)}/access`,
      { method: "POST", body: { revoked: true } },
    );
    if (!res.ok) return res.response;
    return c.body(null, 204);
  });

  // GET /invitations
  routes.get("/invitations", async (c) =>
    c.json({ invitations: [], nextCursor: null }),
  );

  // POST /invitations
  routes.post("/invitations", async (c) =>
    problem(
      c,
      501,
      "Organization invitations are not enabled on this deployment.",
      {
        code: "invitations_unavailable",
      },
    ),
  );

  // DELETE /invitations/:invitationId
  routes.delete("/invitations/:invitationId", async (c) =>
    problem(c, 404, "Invitation not found.", { code: "invitation_not_found" }),
  );

  // GET /settings
  routes.get("/settings", async (c) => {
    const res = await delegateV1Json<V1EnterpriseSnapshot>(
      c,
      deps,
      "/api/admin/enterprise",
      { method: "GET" },
    );
    if (!res.ok) return res.response;
    return c.json(mapEnterpriseToOrganizationSettings(res.data));
  });

  // PATCH /settings
  routes.patch("/settings", async (c) => {
    const body = (await c.req.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return problem(c, 400, "Send a JSON object of settings to update.");
    }
    const entries = Object.entries(body).filter(
      ([key, value]) => key !== "context" && value !== undefined,
    );
    if (entries.length === 0) {
      return problem(c, 400, "Provide at least one setting to update.");
    }

    for (const [key, value] of entries) {
      const update = await delegateV1Json(
        c,
        deps,
        `/api/admin/enterprise/settings/${encodeURIComponent(key)}`,
        { method: "PUT", body: { value } },
      );
      if (!update.ok) return update.response;
    }

    const res = await delegateV1Json<V1EnterpriseSnapshot>(
      c,
      deps,
      "/api/admin/enterprise",
      { method: "GET" },
    );
    if (!res.ok) return res.response;
    return c.json(mapEnterpriseToOrganizationSettings(res.data));
  });

  // POST /settings/stop-inactive-computers
  routes.post("/settings/stop-inactive-computers", async (c) => {
    const res = await delegateV1Json(
      c,
      deps,
      "/api/admin/enterprise/computers/terminate-inactive",
      { method: "POST" },
    );
    if (!res.ok) return res.response;
    return c.json(res.data);
  });

  // GET /model-usage
  routes.get("/model-usage", async (c) => {
    const query = new URL(c.req.url).searchParams;
    const res = await delegateV1Json(
      c,
      deps,
      "/api/admin/enterprise/models/usage",
      { query },
    );
    if (!res.ok) return res.response;
    return c.json(res.data);
  });

  // GET /computer-actions
  routes.get("/computer-actions", async (c) => {
    const query = new URL(c.req.url).searchParams;
    const res = await delegateV1Json<{ actions: unknown[] }>(
      c,
      deps,
      "/api/admin/enterprise/actions",
      { query },
    );
    if (!res.ok) return res.response;
    return c.json({
      computerActions: res.data?.actions ?? [],
      nextCursor: null,
    });
  });

  // GET /setup-checklist
  routes.get("/setup-checklist", async (c) => {
    const res = await delegateV1Json<
      { checklist?: unknown } & Record<string, unknown>
    >(c, deps, "/api/setup", { method: "GET" });
    if (!res.ok) return res.response;
    return c.json(res.data?.checklist ?? res.data);
  });

  // POST /setup-checklist/check
  routes.post("/setup-checklist/check", async (c) => {
    const res = await delegateV1Json<
      { checklist?: unknown } & Record<string, unknown>
    >(c, deps, "/api/setup/check", { method: "POST" });
    if (!res.ok) return res.response;
    return c.json(res.data?.checklist ?? res.data);
  });

  return routes;
}
