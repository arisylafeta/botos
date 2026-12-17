import { Hono } from "hono";
import {
  delegateV1,
  delegateV1Json,
  problem,
  resolvePersonId,
  toProblemResponse,
  type V2Deps,
  type V2Variables,
} from "./org";

type V1ConnectionRow = {
  serverId: string;
  holder?: string;
  connectedAt?: string | null;
  connectedBy?: string | null;
  accountName?: string | null;
  revoked?: boolean;
  scope?: string | null;
  verified?: boolean;
  verifiedAt?: string | null;
  checkable?: boolean;
  probe?: unknown;
  check?: unknown;
  canAddAccount?: boolean;
  [key: string]: unknown;
};

function mapConnectionCheck(row: V1ConnectionRow) {
  if (row.check && typeof row.check === "object") return row.check;
  if (typeof row.verified === "boolean") {
    return {
      verified: row.verified,
      verifiedAt: row.verifiedAt ?? null,
      checkedAction: row.probe ?? null,
      checkable: Boolean(row.checkable),
    };
  }
  return null;
}

function mapRecheckPayload(raw: Record<string, unknown> | null) {
  if (!raw || typeof raw !== "object") return raw;
  const { probe, checkedAction, ...rest } = raw;
  return {
    ...rest,
    ...(checkedAction !== undefined
      ? { checkedAction }
      : probe !== undefined
        ? { checkedAction: probe }
        : {}),
  };
}

function mapDisconnectPayload(raw: Record<string, unknown> | null) {
  if (!raw || typeof raw !== "object") return { disconnected: true };
  const { vendorRevocationRequested, revocationRequested, ...rest } = raw;
  return {
    ...rest,
    ...(revocationRequested !== undefined
      ? { revocationRequested }
      : vendorRevocationRequested !== undefined
        ? { revocationRequested: vendorRevocationRequested }
        : {}),
  };
}

function mapPersonConnection(row: V1ConnectionRow) {
  return {
    appId: row.serverId,
    connectedAt: row.connectedAt ?? new Date(0).toISOString(),
    revoked: Boolean(row.revoked),
    scope: row.scope ?? null,
    check: mapConnectionCheck(row),
    canAddAccount: Boolean(row.canAddAccount),
  };
}

function mapSharedConnection(appId: string, row: V1ConnectionRow | undefined) {
  if (!row) {
    return {
      appId,
      connected: false,
      connectedAt: null,
      connectedBy: null,
      accountName: null,
      check: null,
    };
  }
  return {
    appId: row.serverId,
    connected: !row.revoked && Boolean(row.connectedAt),
    connectedAt: row.connectedAt ?? null,
    connectedBy: row.connectedBy ?? null,
    accountName: row.accountName ?? null,
    check: mapConnectionCheck(row),
  };
}

const LINKED_PROVIDER_TITLES: Record<string, string> = {
  slack: "Slack",
  github: "GitHub",
};

/**
 * Org-scoped `/model-catalogue`, `/people/:personId/model-choices/:conversationId`,
 * `/ai-connection`, `/people/:personId/connections/*`, `/apps/:appId/shared-connection/*`,
 * and `/linked-account-providers` routes mounted under `/api/v2/organizations/:organizationId`.
 */
export function createV2ModelAndConnectionRoutes(deps: V2Deps) {
  const routes = new Hono<{ Variables: V2Variables }>();

  // GET /model-catalogue
  routes.get("/model-catalogue", async (c) => {
    const query = new URL(c.req.url).searchParams;
    const v1Path =
      query.get("view") === "all"
        ? "/api/models/available"
        : "/api/models";
    const res = await delegateV1Json(c, deps, v1Path);
    if (!res.ok) return res.response;
    return c.json(res.data);
  });

  // GET /people/:personId/model-choices/:conversationId
  routes.get("/people/:personId/model-choices/:conversationId", async (c) => {
    const resolved = resolvePersonId(c, c.req.param("personId"), {
      selfOnly: true,
    });
    if (!resolved.ok) return resolved.response;
    const conversationId = c.req.param("conversationId");
    const res = await delegateV1Json(
      c,
      deps,
      `/api/channels/${encodeURIComponent(conversationId)}/model`,
    );
    if (!res.ok) return res.response;
    return c.json(res.data);
  });

  // PUT /people/:personId/model-choices/:conversationId
  routes.put("/people/:personId/model-choices/:conversationId", async (c) => {
    const resolved = resolvePersonId(c, c.req.param("personId"), {
      selfOnly: true,
    });
    if (!resolved.ok) return resolved.response;
    const conversationId = c.req.param("conversationId");
    const body = await c.req.json().catch(() => null);
    const res = await delegateV1Json(
      c,
      deps,
      `/api/channels/${encodeURIComponent(conversationId)}/model`,
      { method: "PUT", body },
    );
    if (!res.ok) return res.response;
    return c.json(res.data);
  });

  // GET /ai-connection
  routes.get("/ai-connection", async (c) => {
    if (c.var.actor.role !== "admin") {
      return problem(c, 403, "Only an admin can view AI connection settings.", {
        code: "admin_only",
      });
    }
    const catalogue = await delegateV1Json<{
      provider?: string | null;
      default?: string | null;
      listed?: boolean;
    }>(c, deps, "/api/models");
    const provider = catalogue.ok ? (catalogue.data?.provider ?? null) : null;
    const model = catalogue.ok ? (catalogue.data?.default ?? null) : null;
    const ready = Boolean(provider && model);
    return c.json({
      provider,
      login: null,
      model,
      endpointHost: null,
      keySet: ready,
      ready,
      source: "environment",
      editable: false,
      saved: [],
      changedAt: null,
    });
  });

  // PUT /ai-connection
  routes.put("/ai-connection", async (c) =>
    problem(
      c,
      501,
      "AI connection is configured via deployment environment variables.",
      { code: "ai_connection_not_editable" },
    ),
  );

  // GET /linked-account-providers
  routes.get("/linked-account-providers", async (c) => {
    const res = await delegateV1Json<{ providers: Record<string, boolean> }>(
      c,
      deps,
      "/api/identity/providers",
    );
    if (!res.ok) {
      if (res.response.status === 503) {
        return c.json({ linkedAccountProviders: [], nextCursor: null });
      }
      return res.response;
    }
    const enabled = Object.entries(res.data?.providers ?? {})
      .filter(([, isEnabled]) => Boolean(isEnabled))
      .map(([id]) => ({
        id,
        title: LINKED_PROVIDER_TITLES[id] ?? id,
      }));
    return c.json({
      linkedAccountProviders: enabled,
      nextCursor: null,
    });
  });

  // ── Personal App Connections ───────────────────────────────────────────────

  // GET /people/:personId/connections
  routes.get("/people/:personId/connections", async (c) => {
    const resolved = resolvePersonId(c, c.req.param("personId"), {
      selfOnly: true,
    });
    if (!resolved.ok) return resolved.response;
    const res = await delegateV1Json<{ connections: V1ConnectionRow[] }>(
      c,
      deps,
      "/api/plugins/connections",
    );
    if (!res.ok) return res.response;
    const personal = (res.data?.connections ?? [])
      .filter((row) => row.holder !== "shared")
      .map(mapPersonConnection);
    return c.json({
      connections: personal,
      nextCursor: null,
    });
  });

  // GET /people/:personId/connections/:appId
  routes.get("/people/:personId/connections/:appId", async (c) => {
    const resolved = resolvePersonId(c, c.req.param("personId"), {
      selfOnly: true,
    });
    if (!resolved.ok) return resolved.response;
    const appId = c.req.param("appId");
    const res = await delegateV1Json<{ connections: V1ConnectionRow[] }>(
      c,
      deps,
      "/api/plugins/connections",
    );
    if (!res.ok) return res.response;
    const found = (res.data?.connections ?? []).find(
      (row) => row.holder !== "shared" && row.serverId === appId,
    );
    if (!found) {
      return problem(c, 404, "Connection not found.", {
        code: "connection_not_found",
      });
    }
    return c.json(mapPersonConnection(found));
  });

  // POST /people/:personId/connections/:appId/connect
  routes.post("/people/:personId/connections/:appId/connect", async (c) => {
    const resolved = resolvePersonId(c, c.req.param("personId"), {
      selfOnly: true,
    });
    if (!resolved.ok) return resolved.response;
    const appId = c.req.param("appId");
    const body = await c.req.json().catch(() => undefined);
    const res = await delegateV1Json(
      c,
      deps,
      `/api/plugins/servers/${encodeURIComponent(appId)}/connect`,
      { method: "POST", ...(body !== undefined ? { body } : {}) },
    );
    if (!res.ok) return res.response;
    return c.json(res.data);
  });

  // POST /people/:personId/connections/:appId/confirm
  routes.post("/people/:personId/connections/:appId/confirm", async (c) => {
    const resolved = resolvePersonId(c, c.req.param("personId"), {
      selfOnly: true,
    });
    if (!resolved.ok) return resolved.response;
    const appId = c.req.param("appId");
    const body = await c.req.json().catch(() => undefined);
    const res = await delegateV1Json(
      c,
      deps,
      `/api/plugins/servers/${encodeURIComponent(appId)}/connection/confirm`,
      { method: "POST", ...(body !== undefined ? { body } : {}) },
    );
    if (!res.ok) return res.response;
    return c.json(res.data);
  });

  // POST /people/:personId/connections/:appId/recheck
  routes.post("/people/:personId/connections/:appId/recheck", async (c) => {
    const resolved = resolvePersonId(c, c.req.param("personId"), {
      selfOnly: true,
    });
    if (!resolved.ok) return resolved.response;
    const appId = c.req.param("appId");
    const res = await delegateV1Json<Record<string, unknown>>(
      c,
      deps,
      `/api/plugins/servers/${encodeURIComponent(appId)}/connection/recheck`,
      { method: "POST" },
    );
    if (!res.ok) return res.response;
    return c.json(mapRecheckPayload(res.data));
  });

  // POST /people/:personId/connections/:appId/disconnect
  routes.post("/people/:personId/connections/:appId/disconnect", async (c) => {
    const resolved = resolvePersonId(c, c.req.param("personId"), {
      selfOnly: true,
    });
    if (!resolved.ok) return resolved.response;
    const appId = c.req.param("appId");
    const res = await delegateV1Json<Record<string, unknown>>(
      c,
      deps,
      `/api/plugins/servers/${encodeURIComponent(appId)}/connection`,
      { method: "DELETE" },
    );
    if (!res.ok) return res.response;
    return c.json(mapDisconnectPayload(res.data));
  });

  // GET /people/:personId/connections/:appId/disconnect-preview
  routes.get(
    "/people/:personId/connections/:appId/disconnect-preview",
    async (c) => {
      const resolved = resolvePersonId(c, c.req.param("personId"), {
        selfOnly: true,
      });
      if (!resolved.ok) return resolved.response;
      const appId = c.req.param("appId");
      const res = await delegateV1Json(
        c,
        deps,
        `/api/plugins/servers/${encodeURIComponent(appId)}/connection/siblings`,
      );
      if (!res.ok) return res.response;
      return c.json(res.data);
    },
  );

  // GET /people/:personId/connections/:appId/authorizations
  routes.get(
    "/people/:personId/connections/:appId/authorizations",
    async (c) => {
      const resolved = resolvePersonId(c, c.req.param("personId"), {
        selfOnly: true,
      });
      if (!resolved.ok) return resolved.response;
      const appId = c.req.param("appId");
      const res = await delegateV1Json(
        c,
        deps,
        `/api/plugins/servers/${encodeURIComponent(appId)}/grants`,
      );
      if (!res.ok) return res.response;
      return c.json(res.data);
    },
  );

  // POST /people/:personId/connections/:appId/authorize
  routes.post("/people/:personId/connections/:appId/authorize", async (c) => {
    const resolved = resolvePersonId(c, c.req.param("personId"), {
      selfOnly: true,
    });
    if (!resolved.ok) return resolved.response;
    const appId = c.req.param("appId");
    const body = await c.req.json().catch(() => null);
    const res = await delegateV1Json(
      c,
      deps,
      `/api/plugins/servers/${encodeURIComponent(appId)}/authorize`,
      { method: "POST", body },
    );
    if (!res.ok) return res.response;
    return c.json(res.data);
  });

  // GET /people/:personId/connections/:appId/accounts
  routes.get("/people/:personId/connections/:appId/accounts", async (c) => {
    const resolved = resolvePersonId(c, c.req.param("personId"), {
      selfOnly: true,
    });
    if (!resolved.ok) return resolved.response;
    const appId = c.req.param("appId");
    const res = await delegateV1Json<{ accounts?: unknown[] }>(
      c,
      deps,
      `/api/plugins/servers/${encodeURIComponent(appId)}/accounts`,
    );
    if (!res.ok) return res.response;
    return c.json({
      accounts: res.data?.accounts ?? [],
      nextCursor: null,
    });
  });

  // POST /people/:personId/connections/:appId/accounts/:accountId/make-default
  routes.post(
    "/people/:personId/connections/:appId/accounts/:accountId/make-default",
    async (c) => {
      const resolved = resolvePersonId(c, c.req.param("personId"), {
        selfOnly: true,
      });
      if (!resolved.ok) return resolved.response;
      const appId = c.req.param("appId");
      const accountId = c.req.param("accountId");
      const res = await delegateV1(
        c,
        deps,
        `/api/plugins/servers/${encodeURIComponent(appId)}/accounts/${encodeURIComponent(accountId)}/default`,
        { method: "POST" },
      );
      if (!res.ok) return toProblemResponse(c, res);
      return c.body(null, 204);
    },
  );

  // POST /people/:personId/connections/:appId/accounts/:accountId/disconnect
  routes.post(
    "/people/:personId/connections/:appId/accounts/:accountId/disconnect",
    async (c) => {
      const resolved = resolvePersonId(c, c.req.param("personId"), {
        selfOnly: true,
      });
      if (!resolved.ok) return resolved.response;
      const appId = c.req.param("appId");
      const accountId = c.req.param("accountId");
      const res = await delegateV1Json(
        c,
        deps,
        `/api/plugins/servers/${encodeURIComponent(appId)}/accounts/${encodeURIComponent(accountId)}`,
        { method: "DELETE" },
      );
      if (!res.ok) return res.response;
      return c.json(res.data ?? { disconnected: true });
    },
  );

  // ── Shared App Connections ─────────────────────────────────────────────────

  // GET /apps/:appId/shared-connection
  routes.get("/apps/:appId/shared-connection", async (c) => {
    const appId = c.req.param("appId");
    const res = await delegateV1Json<{ connections: V1ConnectionRow[] }>(
      c,
      deps,
      "/api/plugins/connections",
    );
    if (!res.ok) return res.response;
    const found = (res.data?.connections ?? []).find(
      (row) => row.holder === "shared" && row.serverId === appId,
    );
    return c.json(mapSharedConnection(appId, found));
  });

  // POST /apps/:appId/shared-connection/connect
  routes.post("/apps/:appId/shared-connection/connect", async (c) => {
    const appId = c.req.param("appId");
    const body = await c.req.json().catch(() => undefined);
    const res = await delegateV1Json(
      c,
      deps,
      `/api/plugins/servers/${encodeURIComponent(appId)}/connect`,
      { method: "POST", ...(body !== undefined ? { body } : {}) },
    );
    if (!res.ok) return res.response;
    return c.json(res.data);
  });

  // POST /apps/:appId/shared-connection/confirm
  routes.post("/apps/:appId/shared-connection/confirm", async (c) => {
    const appId = c.req.param("appId");
    const body = await c.req.json().catch(() => undefined);
    const res = await delegateV1Json(
      c,
      deps,
      `/api/plugins/servers/${encodeURIComponent(appId)}/connection/confirm`,
      { method: "POST", ...(body !== undefined ? { body } : {}) },
    );
    if (!res.ok) return res.response;
    return c.json(res.data);
  });

  // POST /apps/:appId/shared-connection/recheck
  routes.post("/apps/:appId/shared-connection/recheck", async (c) => {
    const appId = c.req.param("appId");
    const res = await delegateV1Json<Record<string, unknown>>(
      c,
      deps,
      `/api/plugins/servers/${encodeURIComponent(appId)}/connection/recheck`,
      { method: "POST" },
    );
    if (!res.ok) return res.response;
    return c.json(mapRecheckPayload(res.data));
  });

  // POST /apps/:appId/shared-connection/disconnect
  routes.post("/apps/:appId/shared-connection/disconnect", async (c) => {
    const appId = c.req.param("appId");
    const res = await delegateV1Json<Record<string, unknown>>(
      c,
      deps,
      `/api/plugins/servers/${encodeURIComponent(appId)}/connection`,
      { method: "DELETE" },
    );
    if (!res.ok) return res.response;
    return c.json(mapDisconnectPayload(res.data));
  });

  // GET /apps/:appId/shared-connection/authorizations
  routes.get("/apps/:appId/shared-connection/authorizations", async (c) => {
    const appId = c.req.param("appId");
    const res = await delegateV1Json(
      c,
      deps,
      `/api/plugins/servers/${encodeURIComponent(appId)}/grants`,
    );
    if (!res.ok) return res.response;
    return c.json(res.data);
  });

  // POST /apps/:appId/shared-connection/authorize
  routes.post("/apps/:appId/shared-connection/authorize", async (c) => {
    const appId = c.req.param("appId");
    const body = await c.req.json().catch(() => null);
    const res = await delegateV1Json(
      c,
      deps,
      `/api/plugins/servers/${encodeURIComponent(appId)}/authorize`,
      { method: "POST", body },
    );
    if (!res.ok) return res.response;
    return c.json(res.data);
  });

  return routes;
}
