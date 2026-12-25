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

type V1Lifecycle = {
  agentId: string;
  paused: boolean;
  pausedAt: string | null;
  notify: string;
};

function mapLifecycle(raw: V1Lifecycle) {
  return {
    botId: raw.agentId,
    paused: raw.paused,
    pausedAt: raw.pausedAt ?? null,
    notify: raw.notify,
  };
}

/**
 * Org-scoped `/bots/*` and `/people/:personId/bot-attention` routes
 * mounted under `/api/v2/organizations/:organizationId`.
 */
export function createV2BotRoutes(deps: V2Deps) {
  const routes = new Hono<{ Variables: V2Variables }>();

  // GET /bots
  routes.get("/bots", async (c) => {
    const query = new URL(c.req.url).searchParams;
    const res = await delegateV1Json<{ agents: unknown[] }>(
      c,
      deps,
      "/api/agents",
      { query },
    );
    if (!res.ok) return res.response;
    return c.json({
      bots: res.data?.agents ?? [],
      nextCursor: null,
    });
  });

  // POST /bots
  routes.post("/bots", async (c) => {
    const body = await c.req.json().catch(() => null);
    const res = await delegateV1Json<{ agent: unknown }>(
      c,
      deps,
      "/api/agents",
      { method: "POST", body },
    );
    if (!res.ok) return res.response;
    return c.json({ bot: res.data.agent }, 201);
  });

  // GET /bots/:botId
  routes.get("/bots/:botId", async (c) => {
    const botId = c.req.param("botId");
    const res = await delegateV1Json<{ agent: unknown }>(
      c,
      deps,
      `/api/agents/${encodeURIComponent(botId)}`,
    );
    if (!res.ok) return res.response;
    return c.json({ bot: res.data.agent });
  });

  // PATCH /bots/:botId
  routes.patch("/bots/:botId", async (c) => {
    const botId = c.req.param("botId");
    const body = await c.req.json().catch(() => null);
    const res = await delegateV1Json<{
      agent: unknown;
      sharedApps?: unknown;
    }>(c, deps, `/api/agents/${encodeURIComponent(botId)}`, {
      method: "PATCH",
      body,
    });
    if (!res.ok) return res.response;
    return c.json({
      bot: res.data.agent,
      ...(res.data.sharedApps !== undefined
        ? { sharedApps: res.data.sharedApps }
        : {}),
    });
  });

  // PATCH /bots/:botId/avatar
  routes.patch("/bots/:botId/avatar", async (c) => {
    const botId = c.req.param("botId");
    const body = await c.req.json().catch(() => null);
    const res = await delegateV1Json<{ agent: unknown }>(
      c,
      deps,
      `/api/agents/${encodeURIComponent(botId)}/avatar`,
      { method: "PATCH", body },
    );
    if (!res.ok) return res.response;
    return c.json({ bot: res.data.agent });
  });

  // DELETE /bots/:botId
  routes.delete("/bots/:botId", async (c) => {
    const botId = c.req.param("botId");
    const res = await delegateV1(
      c,
      deps,
      `/api/agents/${encodeURIComponent(botId)}`,
      { method: "DELETE" },
    );
    if (!res.ok) return toProblemResponse(c, res);
    return c.body(null, 204);
  });

  // POST /bots/:botId/duplicate
  routes.post("/bots/:botId/duplicate", async (c) => {
    const botId = c.req.param("botId");
    const body = await c.req.json().catch(() => undefined);
    const res = await delegateV1Json<{ agent: unknown }>(
      c,
      deps,
      `/api/agents/${encodeURIComponent(botId)}/duplicate`,
      { method: "POST", ...(body !== undefined ? { body } : {}) },
    );
    if (!res.ok) return res.response;
    return c.json({ bot: res.data.agent }, 201);
  });

  // POST /bots/:botId/hide
  routes.post("/bots/:botId/hide", async (c) => {
    const botId = c.req.param("botId");
    const res = await delegateV1Json<{ agent?: unknown }>(
      c,
      deps,
      `/api/agents/${encodeURIComponent(botId)}/hide`,
      { method: "POST" },
    );
    if (!res.ok) return res.response;
    if (res.data?.agent) return c.json({ bot: res.data.agent });
    const fetched = await delegateV1Json<{ agent: unknown }>(
      c,
      deps,
      `/api/agents/${encodeURIComponent(botId)}`,
      { method: "GET" },
    );
    if (!fetched.ok) return fetched.response;
    return c.json({ bot: fetched.data.agent });
  });

  // POST /bots/:botId/unhide
  routes.post("/bots/:botId/unhide", async (c) => {
    const botId = c.req.param("botId");
    const res = await delegateV1Json<{ agent?: unknown }>(
      c,
      deps,
      `/api/agents/${encodeURIComponent(botId)}/unhide`,
      { method: "POST" },
    );
    if (!res.ok) return res.response;
    if (res.data?.agent) return c.json({ bot: res.data.agent });
    const fetched = await delegateV1Json<{ agent: unknown }>(
      c,
      deps,
      `/api/agents/${encodeURIComponent(botId)}`,
      { method: "GET" },
    );
    if (!fetched.ok) return fetched.response;
    return c.json({ bot: fetched.data.agent });
  });

  // POST /bots/:botId/pin
  routes.post("/bots/:botId/pin", async (c) => {
    const botId = c.req.param("botId");
    const res = await delegateV1Json<{ agent?: unknown }>(
      c,
      deps,
      `/api/agents/${encodeURIComponent(botId)}/pin`,
      { method: "POST" },
    );
    if (!res.ok) return res.response;
    if (res.data?.agent) return c.json({ bot: res.data.agent });
    const fetched = await delegateV1Json<{ agent: unknown }>(
      c,
      deps,
      `/api/agents/${encodeURIComponent(botId)}`,
      { method: "GET" },
    );
    if (!fetched.ok) return fetched.response;
    return c.json({ bot: fetched.data.agent });
  });

  // POST /bots/:botId/unpin
  routes.post("/bots/:botId/unpin", async (c) => {
    const botId = c.req.param("botId");
    const res = await delegateV1Json<{ agent?: unknown }>(
      c,
      deps,
      `/api/agents/${encodeURIComponent(botId)}/unpin`,
      { method: "POST" },
    );
    if (!res.ok) return res.response;
    if (res.data?.agent) return c.json({ bot: res.data.agent });
    const fetched = await delegateV1Json<{ agent: unknown }>(
      c,
      deps,
      `/api/agents/${encodeURIComponent(botId)}`,
      { method: "GET" },
    );
    if (!fetched.ok) return fetched.response;
    return c.json({ bot: fetched.data.agent });
  });

  // POST /bots/:botId/report-decline
  routes.post("/bots/:botId/report-decline", async (c) => {
    const botId = c.req.param("botId");
    const body = await c.req.json().catch(() => null);
    const res = await delegateV1(
      c,
      deps,
      `/api/agents/${encodeURIComponent(botId)}/declined`,
      { method: "POST", body },
    );
    if (!res.ok) return toProblemResponse(c, res);
    return c.body(null, 204);
  });

  // GET /bots/:botId/handoff
  routes.get("/bots/:botId/handoff", async (c) => {
    const botId = c.req.param("botId");
    const res = await delegateV1Json(
      c,
      deps,
      `/api/agents/${encodeURIComponent(botId)}/handoff`,
    );
    if (!res.ok) return res.response;
    return c.json(res.data);
  });

  // GET /bots/:botId/lifecycle
  routes.get("/bots/:botId/lifecycle", async (c) => {
    const botId = c.req.param("botId");
    const res = await delegateV1Json<{ lifecycle: V1Lifecycle }>(
      c,
      deps,
      `/api/bots/${encodeURIComponent(botId)}/lifecycle`,
    );
    if (!res.ok) return res.response;
    return c.json(mapLifecycle(res.data.lifecycle));
  });

  // POST /bots/:botId/pause
  routes.post("/bots/:botId/pause", async (c) => {
    const botId = c.req.param("botId");
    const res = await delegateV1Json<{
      lifecycle: V1Lifecycle;
      stoppedTurns: number;
    }>(c, deps, `/api/bots/${encodeURIComponent(botId)}/pause`, {
      method: "POST",
    });
    if (!res.ok) return res.response;
    return c.json({
      lifecycle: mapLifecycle(res.data.lifecycle),
      stoppedTurns: res.data.stoppedTurns,
    });
  });

  // POST /bots/:botId/resume
  routes.post("/bots/:botId/resume", async (c) => {
    const botId = c.req.param("botId");
    const res = await delegateV1Json<{ lifecycle: V1Lifecycle }>(
      c,
      deps,
      `/api/bots/${encodeURIComponent(botId)}/resume`,
      { method: "POST" },
    );
    if (!res.ok) return res.response;
    return c.json(mapLifecycle(res.data.lifecycle));
  });

  // POST /bots/:botId/reset
  routes.post("/bots/:botId/reset", async (c) => {
    const botId = c.req.param("botId");
    const body = (await c.req.json().catch(() => null)) as {
      validateOnly?: unknown;
    } | null;
    if (typeof body?.validateOnly !== "boolean") {
      return problem(c, 400, "Send validateOnly: true or false.");
    }
    if (body.validateOnly) {
      const res = await delegateV1Json<{ plan: unknown }>(
        c,
        deps,
        `/api/bots/${encodeURIComponent(botId)}/reset`,
        { method: "GET" },
      );
      if (!res.ok) return res.response;
      return c.json({ validateOnly: true, deleted: res.data.plan });
    }
    const res = await delegateV1Json<{ deleted: unknown }>(
      c,
      deps,
      `/api/bots/${encodeURIComponent(botId)}/reset`,
      { method: "POST", body: { confirm: true } },
    );
    if (!res.ok) return res.response;
    return c.json({ validateOnly: false, deleted: res.data.deleted });
  });

  // GET /bots/:botId/activity
  routes.get("/bots/:botId/activity", async (c) => {
    const botId = c.req.param("botId");
    const res = await delegateV1Json<
      { activity?: unknown } & Record<string, unknown>
    >(c, deps, `/api/bots/${encodeURIComponent(botId)}/activity`);
    if (!res.ok) return res.response;
    return c.json(res.data?.activity ?? res.data);
  });

  // POST /bots/:botId/stop-handoff
  routes.post("/bots/:botId/stop-handoff", async (c) => {
    const botId = c.req.param("botId");
    const body = (await c.req.json().catch(() => null)) as {
      handoffId?: unknown;
    } | null;
    if (typeof body?.handoffId !== "string" || !body.handoffId.trim()) {
      return problem(c, 400, "handoffId is required.");
    }
    const res = await delegateV1(
      c,
      deps,
      `/api/bots/${encodeURIComponent(botId)}/activity/handoffs/stop`,
      { method: "POST", body: { id: body.handoffId } },
    );
    if (res.status >= 400) return toProblemResponse(c, res);
    return c.body(null, 204);
  });

  // GET /people/:personId/bot-attention
  routes.get("/people/:personId/bot-attention", async (c) => {
    const resolved = resolvePersonId(c, c.req.param("personId"), {
      selfOnly: true,
    });
    if (!resolved.ok) return resolved.response;
    const res = await delegateV1Json<{
      bots: Array<{ agentId: string; [key: string]: unknown }>;
      lastPingId: string | null;
    }>(c, deps, "/api/bots/attention");
    if (!res.ok) {
      // When lifecycle service isn't mounted, return an empty attention page
      if (res.response.status === 404) {
        return c.json({ attention: [], lastPingId: null, nextCursor: null });
      }
      return res.response;
    }
    return c.json({
      attention: (res.data?.bots ?? []).map(({ agentId, ...rest }) => ({
        botId: agentId,
        ...rest,
      })),
      lastPingId: res.data?.lastPingId ?? null,
      nextCursor: null,
    });
  });

  return routes;
}
