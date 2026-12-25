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
  connected?: boolean;
  connectedAt?: string | null;
  connectedBy?: string | null;
  accountName?: string | null;
  accountLabel?: string | null;
  canDisconnect?: boolean;
  displayName?: string | null;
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

function isSharedHolder(row: V1ConnectionRow): boolean {
  return row.holder === "shared" || row.holder === "deployment";
}

function buildReturnToQuery(
  body: Record<string, unknown> | null,
  opts: { allowAnother?: boolean } = {},
): URLSearchParams {
  const query = new URLSearchParams();
  const returnTo = body?.returnTo;
  if (returnTo === "desktop") {
    query.set("from", "desktop");
  } else if (returnTo === "apps") {
    query.set("returnTo", "admin");
  } else if (returnTo === "popup") {
    query.set("returnTo", "popup");
  } else if (returnTo === "connections") {
    query.set("returnTo", "settings");
  }
  if (opts.allowAnother && body?.anotherAccount === true) {
    query.set("another", "1");
  }
  return query;
}

/**
 * Translates v1 `POST /api/plugins/servers/:id/connect` payloads into the v2
 * `ConnectionStart` discriminated union (`next: "consent" | "form" | "connected"`).
 * Without this, `{ authorizationUrl }` arrives without `next: "consent"` and the
 * frontend falls through to treating OAuth apps (e.g. GitHub) as key-only apps.
 */
function mapConnectStartPayload(raw: Record<string, unknown> | null) {
  if (!raw || typeof raw !== "object") return raw;
  if (
    raw.next === "consent" ||
    raw.next === "form" ||
    raw.next === "connected"
  ) {
    return raw;
  }
  if (typeof raw.authorizationUrl === "string") {
    return {
      next: "consent" as const,
      authorizationUrl: raw.authorizationUrl,
    };
  }
  if (Array.isArray(raw.fields)) {
    const fields = raw.fields.map((entry) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        return entry;
      }
      const field = entry as Record<string, unknown>;
      return {
        ...field,
        default: typeof field.default === "string" ? field.default : null,
      };
    });
    const rawGuide = raw.guide;
    const guide =
      rawGuide && typeof rawGuide === "object" && !Array.isArray(rawGuide)
        ? {
            steps:
              typeof (rawGuide as Record<string, unknown>).steps === "string"
                ? ((rawGuide as Record<string, unknown>).steps as string)
                : "",
            url:
              typeof (rawGuide as Record<string, unknown>).url === "string"
                ? ((rawGuide as Record<string, unknown>).url as string)
                : null,
          }
        : null;
    return {
      next: "form" as const,
      fields,
      guide,
    };
  }
  if (raw.connected === true) {
    return {
      next: "connected" as const,
      verified: typeof raw.verified === "boolean" ? raw.verified : null,
      checkedAction:
        typeof raw.checkedAction === "string"
          ? raw.checkedAction
          : typeof raw.probe === "string"
            ? raw.probe
            : null,
    };
  }
  return raw;
}

function mapDisconnectPreview(raw: Record<string, unknown> | null) {
  if (!raw || typeof raw !== "object") {
    return { alsoEnds: [], uncheckedCount: 0 };
  }
  return {
    alsoEnds: Array.isArray(raw.alsoEnds)
      ? raw.alsoEnds
      : Array.isArray(raw.siblings)
        ? raw.siblings
        : [],
    uncheckedCount:
      typeof raw.uncheckedCount === "number"
        ? raw.uncheckedCount
        : typeof raw.unanswered === "number"
          ? raw.unanswered
          : 0,
  };
}

function mapActionAuthorization(entry: unknown): unknown {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    return entry;
  }
  const record = entry as Record<string, unknown>;
  if (record.state === "needs-operator") {
    return { ...record, state: "needs-admin" };
  }
  return record;
}

function mapActionAuthorizations(raw: Record<string, unknown> | null) {
  if (!raw || typeof raw !== "object") {
    return {
      readable: false,
      reason:
        "Couldn't read what this account allows right now. Try again in a moment.",
      actions: [],
    };
  }
  const actions = Array.isArray(raw.actions)
    ? raw.actions.map(mapActionAuthorization)
    : [];
  if (typeof raw.readable === "boolean") {
    return {
      readable: raw.readable,
      reason: typeof raw.reason === "string" ? raw.reason : null,
      actions,
    };
  }
  if (actions.length === 1) {
    const only = actions[0] as Record<string, unknown> | undefined;
    if (
      only &&
      only.state === "unknown" &&
      typeof only.action === "string" &&
      !only.action.includes(".")
    ) {
      return {
        readable: false,
        reason:
          typeof only.reason === "string"
            ? only.reason
            : "Couldn't read what this account allows right now. Try again in a moment.",
        actions: [],
      };
    }
  }
  return {
    readable: true,
    reason: null,
    actions,
  };
}

function mapAccountDisconnectPayload(raw: Record<string, unknown> | null) {
  if (!raw || typeof raw !== "object") {
    return { remaining: 0, connectionEnded: true, revocationRequested: false };
  }
  const revocationRequested =
    typeof raw.revocationRequested === "boolean"
      ? raw.revocationRequested
      : typeof raw.vendorRevocationRequested === "boolean"
        ? raw.vendorRevocationRequested
        : typeof raw.remaining === "number";
  if (typeof raw.connectionEnded === "boolean") {
    return {
      remaining: typeof raw.remaining === "number" ? raw.remaining : 0,
      connectionEnded: raw.connectionEnded,
      revocationRequested,
    };
  }
  if (typeof raw.remaining === "number") {
    return {
      remaining: raw.remaining,
      connectionEnded: raw.remaining === 0,
      revocationRequested,
    };
  }
  return {
    remaining: 0,
    connectionEnded: true,
    revocationRequested,
  };
}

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
    accountLabel:
      typeof row.accountLabel === "string" && row.accountLabel.trim()
        ? row.accountLabel.trim()
        : null,
    canDisconnect:
      typeof row.canDisconnect === "boolean" ? row.canDisconnect : !row.revoked,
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
    connected:
      typeof row.connected === "boolean"
        ? row.connected
        : !row.revoked && Boolean(row.connectedAt),
    connectedAt: row.connectedAt ?? null,
    connectedBy: row.connectedBy ?? null,
    accountName:
      row.accountName ??
      (typeof row.displayName === "string" ? row.displayName : null),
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
      query.get("view") === "all" ? "/api/models/available" : "/api/models";
    const res = await delegateV1Json<Record<string, unknown>>(c, deps, v1Path);
    if (!res.ok) return res.response;
    const data = res.data ?? {};
    const models = Array.isArray(data.models) ? data.models : [];
    return c.json({
      ...data,
      choosable:
        typeof data.choosable === "boolean"
          ? data.choosable
          : models.length > 1,
      listed:
        typeof data.listed === "boolean"
          ? data.listed
          : typeof data.choosable === "boolean"
            ? data.choosable || models.length > 1
            : models.length > 1,
    });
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
      .filter((row) => !isSharedHolder(row))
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
      (row) => !isSharedHolder(row) && row.serverId === appId,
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
    const rawBody = await c.req.json().catch(() => null);
    const body =
      rawBody && typeof rawBody === "object" && !Array.isArray(rawBody)
        ? (rawBody as Record<string, unknown>)
        : null;
    const query = buildReturnToQuery(body, { allowAnother: true });
    const v1Body =
      body && "values" in body && body.values !== undefined
        ? { values: body.values }
        : undefined;
    const res = await delegateV1Json<Record<string, unknown>>(
      c,
      deps,
      `/api/plugins/servers/${encodeURIComponent(appId)}/connect`,
      {
        method: "POST",
        ...(query.size > 0 ? { query } : {}),
        ...(v1Body !== undefined ? { body: v1Body } : {}),
      },
    );
    if (!res.ok) return res.response;
    return c.json(mapConnectStartPayload(res.data));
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
      const res = await delegateV1Json<Record<string, unknown>>(
        c,
        deps,
        `/api/plugins/servers/${encodeURIComponent(appId)}/connection/siblings`,
      );
      if (!res.ok) return res.response;
      return c.json(mapDisconnectPreview(res.data));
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
      const res = await delegateV1Json<Record<string, unknown>>(
        c,
        deps,
        `/api/plugins/servers/${encodeURIComponent(appId)}/grants`,
      );
      if (!res.ok) return res.response;
      return c.json(mapActionAuthorizations(res.data));
    },
  );

  // POST /people/:personId/connections/:appId/authorize
  routes.post("/people/:personId/connections/:appId/authorize", async (c) => {
    const resolved = resolvePersonId(c, c.req.param("personId"), {
      selfOnly: true,
    });
    if (!resolved.ok) return resolved.response;
    const appId = c.req.param("appId");
    const rawBody = await c.req.json().catch(() => null);
    const body =
      rawBody && typeof rawBody === "object" && !Array.isArray(rawBody)
        ? (rawBody as Record<string, unknown>)
        : null;
    const query = buildReturnToQuery(body);
    const v1Body = body && "action" in body ? { action: body.action } : rawBody;
    const res = await delegateV1Json(
      c,
      deps,
      `/api/plugins/servers/${encodeURIComponent(appId)}/authorize`,
      {
        method: "POST",
        ...(query.size > 0 ? { query } : {}),
        body: v1Body,
      },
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
      const res = await delegateV1Json<Record<string, unknown>>(
        c,
        deps,
        `/api/plugins/servers/${encodeURIComponent(appId)}/accounts/${encodeURIComponent(accountId)}`,
        { method: "DELETE" },
      );
      if (!res.ok) return res.response;
      return c.json(mapAccountDisconnectPayload(res.data));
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
      (row) => isSharedHolder(row) && row.serverId === appId,
    );
    return c.json(mapSharedConnection(appId, found));
  });

  // POST /apps/:appId/shared-connection/connect
  routes.post("/apps/:appId/shared-connection/connect", async (c) => {
    const appId = c.req.param("appId");
    const rawBody = await c.req.json().catch(() => null);
    const body =
      rawBody && typeof rawBody === "object" && !Array.isArray(rawBody)
        ? (rawBody as Record<string, unknown>)
        : null;
    const query = buildReturnToQuery(body);
    const v1Body =
      body && "values" in body && body.values !== undefined
        ? { values: body.values }
        : undefined;
    const res = await delegateV1Json<Record<string, unknown>>(
      c,
      deps,
      `/api/plugins/servers/${encodeURIComponent(appId)}/connect`,
      {
        method: "POST",
        ...(query.size > 0 ? { query } : {}),
        ...(v1Body !== undefined ? { body: v1Body } : {}),
      },
    );
    if (!res.ok) return res.response;
    return c.json(mapConnectStartPayload(res.data));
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
    const res = await delegateV1Json<Record<string, unknown>>(
      c,
      deps,
      `/api/plugins/servers/${encodeURIComponent(appId)}/grants`,
    );
    if (!res.ok) return res.response;
    return c.json(mapActionAuthorizations(res.data));
  });

  // POST /apps/:appId/shared-connection/authorize
  routes.post("/apps/:appId/shared-connection/authorize", async (c) => {
    const appId = c.req.param("appId");
    const rawBody = await c.req.json().catch(() => null);
    const body =
      rawBody && typeof rawBody === "object" && !Array.isArray(rawBody)
        ? (rawBody as Record<string, unknown>)
        : null;
    const query = buildReturnToQuery(body);
    const v1Body = body && "action" in body ? { action: body.action } : rawBody;
    const res = await delegateV1Json(
      c,
      deps,
      `/api/plugins/servers/${encodeURIComponent(appId)}/authorize`,
      {
        method: "POST",
        ...(query.size > 0 ? { query } : {}),
        body: v1Body,
      },
    );
    if (!res.ok) return res.response;
    return c.json(res.data);
  });

  return routes;
}
