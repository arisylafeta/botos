import { Hono } from "hono";
import {
  delegateV1,
  delegateV1Json,
  problem,
  resolvePersonId,
  toPersonRole,
  toProblemResponse,
  type V2Deps,
  type V2Variables,
} from "./org";

type V1MeUser = {
  id: string;
  email: string;
  name?: string | null;
  image?: string | null;
  roles?: string[];
  role?: string;
  needsName?: boolean;
  onboarding?: unknown;
  providers?: string[];
  lastSignedInAt?: string | null;
  revoked?: boolean;
  configuredAdmin?: boolean;
};

type V1AdminPerson = {
  id: string;
  email: string;
  name?: string | null;
  image?: string | null;
  role?: string;
  roles?: string[];
  providers?: string[];
  lastSignedInAt?: string | null;
  revoked?: boolean;
  configuredAdmin?: boolean;
};

export type V2Person = {
  id: string;
  email: string;
  name: string | null;
  image: string | null;
  role: "admin" | "member";
  needsName: boolean;
  onboarding: unknown;
  providers: string[];
  lastSignedInAt: string | null;
  revoked: boolean;
  configuredAdmin: boolean;
};

export function mapPerson(raw: V1MeUser | V1AdminPerson): V2Person {
  const role = raw.roles
    ? toPersonRole(raw.roles)
    : toPersonRole(raw.role ?? "member");
  return {
    id: raw.id,
    email: raw.email,
    name: raw.name ?? null,
    image: raw.image ?? null,
    role,
    needsName:
      "needsName" in raw && typeof raw.needsName === "boolean"
        ? raw.needsName
        : false,
    onboarding: "onboarding" in raw ? (raw.onboarding ?? null) : null,
    providers: Array.isArray(raw.providers) ? raw.providers : [],
    lastSignedInAt: raw.lastSignedInAt ?? null,
    revoked: Boolean(raw.revoked),
    configuredAdmin: Boolean(raw.configuredAdmin),
  };
}

/**
 * Org-scoped `/people/*` routes mounted under `/api/v2/organizations/:organizationId`.
 */
export function createV2PeopleRoutes(deps: V2Deps) {
  const routes = new Hono<{ Variables: V2Variables }>();

  // GET /people
  routes.get("/people", async (c) => {
    const query = new URL(c.req.url).searchParams;
    const res = await delegateV1Json<{
      people: V1AdminPerson[];
      nextCursor?: string | null;
    }>(c, deps, "/api/admin/people", { query });
    if (!res.ok) return res.response;
    return c.json({
      people: (res.data?.people ?? []).map(mapPerson),
      nextCursor: res.data?.nextCursor ?? null,
    });
  });

  // GET /people/:personId
  routes.get("/people/:personId", async (c) => {
    const rawId = c.req.param("personId");
    const actor = c.var.actor;
    if (rawId === "me" || rawId === actor.id) {
      const res = await delegateV1Json<{
        user: V1MeUser;
        version?: string | null;
      }>(c, deps, "/api/me");
      if (!res.ok) return res.response;
      return c.json({
        person: mapPerson(res.data.user),
        openbotVersion: res.data.version ?? null,
      });
    }

    // Lookup another person (admin only via v1 /api/admin/people)
    const list = await delegateV1Json<{ people: V1AdminPerson[] }>(
      c,
      deps,
      "/api/admin/people",
      { query: new URLSearchParams({ limit: "200" }) },
    );
    if (!list.ok) return list.response;
    const found = (list.data?.people ?? []).find((p) => p.id === rawId);
    if (!found) {
      return problem(c, 404, "Person not found.", { code: "person_not_found" });
    }
    return c.json({
      person: mapPerson(found),
      openbotVersion: null,
    });
  });

  // PATCH /people/:personId
  routes.patch("/people/:personId", async (c) => {
    const rawId = c.req.param("personId");
    const actor = c.var.actor;
    const targetId = rawId === "me" ? actor.id : rawId;
    const body = (await c.req.json().catch(() => null)) as {
      name?: unknown;
      role?: unknown;
    } | null;

    if (!body || typeof body !== "object") {
      return problem(c, 400, "Send a JSON object with name or role.");
    }

    if (body.name === undefined && body.role === undefined) {
      return problem(c, 400, "Send name or role to update.");
    }

    if (body.name !== undefined) {
      if (targetId !== actor.id) {
        return problem(c, 403, "You can only update your own display name.");
      }
      const res = await delegateV1Json(c, deps, "/api/me/profile", {
        method: "PATCH",
        body: { name: body.name },
      });
      if (!res.ok) return res.response;
    }

    if (body.role !== undefined) {
      const v1Role =
        body.role === "admin" || body.role === "owner"
          ? "admin"
          : body.role === "member" || body.role === "user"
            ? "user"
            : body.role;
      const res = await delegateV1Json<{ person: V1AdminPerson }>(
        c,
        deps,
        `/api/admin/people/${encodeURIComponent(targetId)}/role`,
        {
          method: "POST",
          body: { role: v1Role },
        },
      );
      if (!res.ok) return res.response;
      if (body.name === undefined && res.data?.person) {
        return c.json({ person: mapPerson(res.data.person) });
      }
    }

    // Re-read current person representation
    if (targetId === actor.id) {
      const me = await delegateV1Json<{ user: V1MeUser }>(c, deps, "/api/me", {
        method: "GET",
      });
      if (!me.ok) return me.response;
      return c.json({ person: mapPerson(me.data.user) });
    }

    const list = await delegateV1Json<{ people: V1AdminPerson[] }>(
      c,
      deps,
      "/api/admin/people",
      { method: "GET" },
    );
    if (!list.ok) return list.response;
    const found = (list.data?.people ?? []).find((p) => p.id === targetId);
    if (!found) {
      return problem(c, 404, "Person not found.", { code: "person_not_found" });
    }
    return c.json({ person: mapPerson(found) });
  });

  // POST /people/:personId/revoke-access
  routes.post("/people/:personId/revoke-access", async (c) => {
    const targetId = c.req.param("personId");
    const res = await delegateV1Json<{ person: V1AdminPerson }>(
      c,
      deps,
      `/api/admin/people/${encodeURIComponent(targetId)}/access`,
      { method: "POST", body: { revoked: true } },
    );
    if (!res.ok) return res.response;
    return c.json({ person: mapPerson(res.data.person) });
  });

  // POST /people/:personId/restore-access
  routes.post("/people/:personId/restore-access", async (c) => {
    const targetId = c.req.param("personId");
    const res = await delegateV1Json<{ person: V1AdminPerson }>(
      c,
      deps,
      `/api/admin/people/${encodeURIComponent(targetId)}/access`,
      { method: "POST", body: { revoked: false } },
    );
    if (!res.ok) return res.response;
    return c.json({ person: mapPerson(res.data.person) });
  });

  // POST /people/:personId/onboarding/advance
  routes.post("/people/:personId/onboarding/advance", async (c) => {
    const resolved = resolvePersonId(c, c.req.param("personId"), {
      selfOnly: true,
    });
    if (!resolved.ok) return resolved.response;
    const body = (await c.req.json().catch(() => null)) as {
      step?: unknown;
    } | null;
    const res = await delegateV1Json<{ onboarding: unknown }>(
      c,
      deps,
      "/api/me/onboarding",
      { method: "POST", body: { step: body?.step } },
    );
    if (!res.ok) return res.response;
    return c.json({ onboarding: res.data.onboarding });
  });

  // POST /people/:personId/onboarding/complete
  routes.post("/people/:personId/onboarding/complete", async (c) => {
    const resolved = resolvePersonId(c, c.req.param("personId"), {
      selfOnly: true,
    });
    if (!resolved.ok) return resolved.response;
    const res = await delegateV1Json<{ onboarding: unknown }>(
      c,
      deps,
      "/api/me/onboarding",
      { method: "POST", body: { completed: true } },
    );
    if (!res.ok) return res.response;
    return c.json({ onboarding: res.data.onboarding });
  });

  // GET /people/:personId/instructions
  routes.get("/people/:personId/instructions", async (c) => {
    const resolved = resolvePersonId(c, c.req.param("personId"), {
      selfOnly: true,
    });
    if (!resolved.ok) return resolved.response;
    const res = await delegateV1Json<{ instructions: string }>(
      c,
      deps,
      "/api/settings/instructions",
    );
    if (!res.ok) return res.response;
    return c.json({ instructions: res.data.instructions });
  });

  // PATCH /people/:personId/instructions
  routes.patch("/people/:personId/instructions", async (c) => {
    const resolved = resolvePersonId(c, c.req.param("personId"), {
      selfOnly: true,
    });
    if (!resolved.ok) return resolved.response;
    const body = await c.req.json().catch(() => null);
    const res = await delegateV1Json<{ instructions: string }>(
      c,
      deps,
      "/api/settings/instructions",
      { method: "PUT", body },
    );
    if (!res.ok) return res.response;
    return c.json({ instructions: res.data.instructions });
  });

  // GET /people/:personId/preferences
  routes.get("/people/:personId/preferences", async (c) => {
    const resolved = resolvePersonId(c, c.req.param("personId"), {
      selfOnly: true,
    });
    if (!resolved.ok) return resolved.response;
    const res = await delegateV1Json<{ preferences: Record<string, unknown> }>(
      c,
      deps,
      "/api/settings/preferences",
    );
    if (!res.ok) return res.response;
    return c.json(res.data.preferences);
  });

  // PATCH /people/:personId/preferences
  routes.patch("/people/:personId/preferences", async (c) => {
    const resolved = resolvePersonId(c, c.req.param("personId"), {
      selfOnly: true,
    });
    if (!resolved.ok) return resolved.response;
    const body = await c.req.json().catch(() => null);
    const res = await delegateV1Json<{ preferences: Record<string, unknown> }>(
      c,
      deps,
      "/api/settings/preferences",
      { method: "PATCH", body },
    );
    if (!res.ok) return res.response;
    return c.json(res.data.preferences);
  });

  // GET /people/:personId/api-keys
  routes.get("/people/:personId/api-keys", async (c) => {
    const resolved = resolvePersonId(c, c.req.param("personId"), {
      selfOnly: true,
    });
    if (!resolved.ok) return resolved.response;
    return c.json({ apiKeys: [], nextCursor: null });
  });

  // POST /people/:personId/api-keys
  routes.post("/people/:personId/api-keys", async (c) => {
    const resolved = resolvePersonId(c, c.req.param("personId"), {
      selfOnly: true,
    });
    if (!resolved.ok) return resolved.response;
    return problem(
      c,
      501,
      "Personal API keys are not enabled on this deployment.",
      { code: "api_keys_unavailable" },
    );
  });

  // DELETE /people/:personId/api-keys/:apiKeyId
  routes.delete("/people/:personId/api-keys/:apiKeyId", async (c) => {
    const resolved = resolvePersonId(c, c.req.param("personId"), {
      selfOnly: true,
    });
    if (!resolved.ok) return resolved.response;
    return problem(c, 404, "API key not found.", { code: "api_key_not_found" });
  });

  // GET /people/:personId/sessions
  routes.get("/people/:personId/sessions", async (c) => {
    const resolved = resolvePersonId(c, c.req.param("personId"), {
      selfOnly: true,
    });
    if (!resolved.ok) return resolved.response;
    return c.json({ sessions: [], nextCursor: null });
  });

  // DELETE /people/:personId/sessions/:sessionId
  routes.delete("/people/:personId/sessions/:sessionId", async (c) => {
    const resolved = resolvePersonId(c, c.req.param("personId"), {
      selfOnly: true,
    });
    if (!resolved.ok) return resolved.response;
    return problem(c, 404, "Session not found.", { code: "session_not_found" });
  });

  // GET /people/:personId/linked-accounts
  routes.get("/people/:personId/linked-accounts", async (c) => {
    const resolved = resolvePersonId(c, c.req.param("personId"), {
      selfOnly: true,
    });
    if (!resolved.ok) return resolved.response;
    const res = await delegateV1Json<{ links: unknown[] }>(
      c,
      deps,
      "/api/identity/links",
    );
    if (!res.ok) return res.response;
    return c.json({
      linkedAccounts: res.data?.links ?? [],
      nextCursor: null,
    });
  });

  // POST /people/:personId/linked-accounts/link
  routes.post("/people/:personId/linked-accounts/link", async (c) => {
    const resolved = resolvePersonId(c, c.req.param("personId"), {
      selfOnly: true,
    });
    if (!resolved.ok) return resolved.response;
    const body = (await c.req.json().catch(() => null)) as {
      provider?: unknown;
    } | null;

    if (body?.provider === "slack") {
      const res = await delegateV1Json<{
        challenge: { code: string; expiresAt: string; instruction: string };
      }>(c, deps, "/api/identity/challenges", {
        method: "POST",
        body: { provider: "slack" },
      });
      if (!res.ok) return res.response;
      return c.json({
        provider: "slack",
        ...res.data.challenge,
      });
    }

    if (body?.provider === "github") {
      const res = await delegateV1Json<{
        connect: { authorizationUrl: string };
      }>(c, deps, "/api/identity/github/connect", { method: "POST" });
      if (!res.ok) return res.response;
      return c.json({
        provider: "github",
        authorizationUrl: res.data.connect.authorizationUrl,
      });
    }

    return problem(c, 400, "Choose a supported provider (slack or github).", {
      code: "identity_invalid_request",
    });
  });

  // DELETE /people/:personId/linked-accounts/:linkedAccountId
  routes.delete(
    "/people/:personId/linked-accounts/:linkedAccountId",
    async (c) => {
      const resolved = resolvePersonId(c, c.req.param("personId"), {
        selfOnly: true,
      });
      if (!resolved.ok) return resolved.response;
      const linkId = c.req.param("linkedAccountId");
      const res = await delegateV1(
        c,
        deps,
        `/api/identity/links/${encodeURIComponent(linkId)}`,
        { method: "DELETE" },
      );
      if (!res.ok) return toProblemResponse(c, res);
      return c.body(null, 204);
    },
  );

  return routes;
}
