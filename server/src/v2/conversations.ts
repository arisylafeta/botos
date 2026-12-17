import { Hono } from "hono";
import {
  delegateV1,
  delegateV1Json,
  problem,
  toProblemResponse,
  type V2Deps,
  type V2Variables,
} from "./org";

type V1Channel = {
  id: string;
  name: string;
  agentIds?: string[];
  botIds?: string[];
  threadId: string;
  active: boolean;
  lastMessageAt: string | null;
  summary?: string | null;
  opening?: string | null;
  lastMessage?: string | null;
  lastMessageAgentId?: string | null;
  lastMessageBotId?: string | null;
  createdAt?: string;
  pinned?: boolean;
  lastReadAt?: string | null;
  canRename?: boolean;
  task?: boolean;
  work?: unknown[];
  busy?: boolean;
  [key: string]: unknown;
};

function mapConversation(raw: V1Channel) {
  const {
    agentIds,
    lastMessageAgentId,
    botIds,
    lastMessageBotId,
    ...rest
  } = raw;
  return {
    ...rest,
    botIds: botIds ?? agentIds ?? [],
    ...(lastMessageBotId !== undefined || lastMessageAgentId !== undefined
      ? { lastMessageBotId: lastMessageBotId ?? lastMessageAgentId ?? null }
      : {}),
  };
}

/**
 * Org-scoped `/conversations/*`, `/attachments/*`, `/conversation-threads/*`,
 * `/transcriptions`, and `/reactions` routes mounted under
 * `/api/v2/organizations/:organizationId`.
 */
export function createV2ConversationRoutes(deps: V2Deps) {
  const routes = new Hono<{ Variables: V2Variables }>();

  // GET /conversations
  routes.get("/conversations", async (c) => {
    const query = new URL(c.req.url).searchParams;
    const hasSearch = query.has("q") && (query.get("q") ?? "").trim().length > 0;
    const v1Path = hasSearch ? "/api/channels/search" : "/api/channels";
    const res = await delegateV1Json<{
      channels: V1Channel[];
      nextCursor?: string | null;
    }>(c, deps, v1Path, { query });
    if (!res.ok) return res.response;
    return c.json({
      conversations: (res.data?.channels ?? []).map(mapConversation),
      nextCursor: res.data?.nextCursor ?? null,
    });
  });

  // POST /conversations
  routes.post("/conversations", async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      botIds?: unknown;
      agentIds?: unknown;
      group?: unknown;
    } | null;
    if (!body || typeof body !== "object") {
      return problem(c, 400, "Send a JSON object with botIds.");
    }
    const agentIds = body.botIds ?? body.agentIds;
    const v1Path = body.group === true ? "/api/groups" : "/api/channels";
    const res = await delegateV1Json<{ channel: V1Channel }>(c, deps, v1Path, {
      method: "POST",
      body: { agentIds },
    });
    if (!res.ok) return res.response;
    return c.json({ conversation: mapConversation(res.data.channel) }, 201);
  });

  // POST /conversations/route (must be before /:conversationId)
  routes.post("/conversations/route", async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      text?: unknown;
      botId?: unknown;
      agentId?: unknown;
      skillSlugs?: unknown;
    } | null;
    if (!body || typeof body !== "object") {
      return problem(c, 400, "A message is required.");
    }
    const res = await delegateV1Json<{
      agentId: string;
      name: string;
      reason: string;
      fallback: boolean;
      viaMention: boolean;
      undecided?: string | null;
    }>(c, deps, "/api/route", {
      method: "POST",
      body: {
        text: body.text,
        ...(body.botId !== undefined
          ? { agentId: body.botId }
          : body.agentId !== undefined
            ? { agentId: body.agentId }
            : {}),
        ...(body.skillSlugs !== undefined
          ? { skillSlugs: body.skillSlugs }
          : {}),
      },
    });
    if (!res.ok) return res.response;
    const { agentId, ...rest } = res.data;
    return c.json({
      botId: agentId,
      ...rest,
    });
  });

  // GET /conversations/:conversationId
  routes.get("/conversations/:conversationId", async (c) => {
    const id = c.req.param("conversationId");
    const res = await delegateV1Json<{ channel: V1Channel }>(
      c,
      deps,
      `/api/channels/${encodeURIComponent(id)}`,
    );
    if (!res.ok) return res.response;
    return c.json({ conversation: mapConversation(res.data.channel) });
  });

  // PATCH /conversations/:conversationId
  routes.patch("/conversations/:conversationId", async (c) => {
    const id = c.req.param("conversationId");
    const body = (await c.req.json().catch(() => null)) as {
      title?: unknown;
      pinned?: unknown;
    } | null;
    if (!body || typeof body !== "object") {
      return problem(c, 400, "Send title or pinned to update.");
    }
    if (body.title === undefined && body.pinned === undefined) {
      return problem(c, 400, "Send title or pinned to update.");
    }

    const result: { summary?: string | null; pinned?: boolean } = {};

    if (body.title !== undefined) {
      const res = await delegateV1Json<{ summary: string | null }>(
        c,
        deps,
        `/api/channels/${encodeURIComponent(id)}/title`,
        { method: "PUT", body: { title: body.title } },
      );
      if (!res.ok) return res.response;
      result.summary = res.data.summary;
    }

    if (body.pinned !== undefined) {
      const res = await delegateV1Json<{ pinned: boolean }>(
        c,
        deps,
        `/api/channels/${encodeURIComponent(id)}/pin`,
        { method: "PUT", body: { pinned: body.pinned } },
      );
      if (!res.ok) return res.response;
      result.pinned = res.data.pinned;
    }

    return c.json(result);
  });

  // DELETE /conversations/:conversationId
  routes.delete("/conversations/:conversationId", async (c) => {
    const id = c.req.param("conversationId");
    const query = new URL(c.req.url).searchParams;
    const res = await delegateV1(
      c,
      deps,
      `/api/channels/${encodeURIComponent(id)}`,
      { method: "DELETE", query },
    );
    if (!res.ok) return toProblemResponse(c, res);
    return c.body(null, 204);
  });

  // POST /conversations/:conversationId/mark-read
  routes.post("/conversations/:conversationId/mark-read", async (c) => {
    const id = c.req.param("conversationId");
    const res = await delegateV1(
      c,
      deps,
      `/api/channels/${encodeURIComponent(id)}/read`,
      { method: "PUT" },
    );
    if (!res.ok) return toProblemResponse(c, res);
    return c.body(null, 204);
  });

  // POST /conversations/:conversationId/activity
  routes.post("/conversations/:conversationId/activity", async (c) => {
    const id = c.req.param("conversationId");
    const body = (await c.req.json().catch(() => null)) as {
      text?: unknown;
      botId?: unknown;
      agentId?: unknown;
      at?: unknown;
    } | null;
    if (!body || typeof body !== "object") {
      return problem(c, 400, "Activity payload must be a JSON object.");
    }
    const res = await delegateV1(
      c,
      deps,
      `/api/channels/${encodeURIComponent(id)}/activity`,
      {
        method: "POST",
        body: {
          text: body.text,
          agentId: body.botId !== undefined ? body.botId : body.agentId,
          at: body.at,
        },
      },
    );
    if (!res.ok) return toProblemResponse(c, res);
    return c.body(null, 204);
  });

  // POST /conversations/:conversationId/signal-busy
  routes.post("/conversations/:conversationId/signal-busy", async (c) => {
    const id = c.req.param("conversationId");
    const body = await c.req.json().catch(() => null);
    const res = await delegateV1(
      c,
      deps,
      `/api/channels/${encodeURIComponent(id)}/busy`,
      { method: "POST", body },
    );
    if (!res.ok) return toProblemResponse(c, res);
    return c.body(null, 204);
  });

  // POST /conversations/:conversationId/join-tokens
  routes.post("/conversations/:conversationId/join-tokens", async (c) =>
    problem(
      c,
      501,
      "Conversation join tokens are not used in embedded-threads mode.",
      { code: "join_tokens_unavailable" },
    ),
  );

  // GET /conversations/:conversationId/members
  routes.get("/conversations/:conversationId/members", async (c) => {
    const id = c.req.param("conversationId");
    const res = await delegateV1Json<{ members?: unknown[] }>(
      c,
      deps,
      `/api/groups/${encodeURIComponent(id)}`,
    );
    if (!res.ok) return res.response;
    return c.json({
      members: res.data?.members ?? [],
      nextCursor: null,
    });
  });

  // POST /conversations/:conversationId/members
  routes.post("/conversations/:conversationId/members", async (c) => {
    const id = c.req.param("conversationId");
    const body = await c.req.json().catch(() => null);
    const res = await delegateV1Json<{ userId?: string; personId?: string }>(
      c,
      deps,
      `/api/groups/${encodeURIComponent(id)}/members`,
      { method: "POST", body },
    );
    if (!res.ok) return res.response;
    return c.json(
      { personId: res.data?.personId ?? res.data?.userId ?? "" },
      201,
    );
  });

  // DELETE /conversations/:conversationId/members/:memberId
  routes.delete(
    "/conversations/:conversationId/members/:memberId",
    async (c) => {
      const id = c.req.param("conversationId");
      const memberId = c.req.param("memberId");
      const res = await delegateV1(
        c,
        deps,
        `/api/groups/${encodeURIComponent(id)}/members/${encodeURIComponent(memberId)}`,
        { method: "DELETE" },
      );
      if (!res.ok) return toProblemResponse(c, res);
      return c.body(null, 204);
    },
  );

  // GET /conversations/:conversationId/messages
  routes.get("/conversations/:conversationId/messages", async (c) => {
    const id = c.req.param("conversationId");
    const res = await delegateV1Json<{ messages?: unknown[] }>(
      c,
      deps,
      `/api/groups/${encodeURIComponent(id)}`,
    );
    if (!res.ok) return res.response;
    return c.json({
      messages: res.data?.messages ?? [],
      nextCursor: null,
    });
  });

  // POST /conversations/:conversationId/messages
  routes.post("/conversations/:conversationId/messages", async (c) => {
    const id = c.req.param("conversationId");
    const body = (await c.req.json().catch(() => null)) as {
      id?: unknown;
      text?: unknown;
      botId?: unknown;
      agentId?: unknown;
    } | null;
    if (!body || typeof body !== "object") {
      return problem(c, 400, "Message payload must be a JSON object.");
    }
    const res = await delegateV1Json(
      c,
      deps,
      `/api/groups/${encodeURIComponent(id)}`,
      {
        method: "POST",
        body: {
          id: body.id,
          text: body.text,
          ...(body.botId !== undefined
            ? { agentId: body.botId }
            : body.agentId !== undefined
              ? { agentId: body.agentId }
              : {}),
        },
      },
    );
    if (!res.ok) return res.response;
    return c.json(res.data, res.status);
  });

  // POST /conversations/:conversationId/attachments
  routes.post("/conversations/:conversationId/attachments", async (c) => {
    const id = c.req.param("conversationId");
    const rawBody = await c.req.arrayBuffer();
    const res = await delegateV1Json<{ attachment?: unknown } & Record<string, unknown>>(
      c,
      deps,
      `/api/channels/${encodeURIComponent(id)}/attachments`,
      { method: "POST", rawBody },
    );
    if (!res.ok) return res.response;
    const payload =
      res.data && typeof res.data === "object" && "attachment" in res.data
        ? res.data.attachment
        : res.data;
    return c.json(payload, 201);
  });

  // GET /attachments/:attachmentId
  routes.get("/attachments/:attachmentId", async (c) => {
    const attachmentId = c.req.param("attachmentId");
    const res = await delegateV1(
      c,
      deps,
      `/api/attachments/${encodeURIComponent(attachmentId)}`,
    );
    if (!res.ok) return toProblemResponse(c, res);
    return res;
  });

  // DELETE /attachments/:attachmentId
  routes.delete("/attachments/:attachmentId", async (c) => {
    const attachmentId = c.req.param("attachmentId");
    const res = await delegateV1(
      c,
      deps,
      `/api/attachments/${encodeURIComponent(attachmentId)}`,
      { method: "DELETE" },
    );
    if (!res.ok) return toProblemResponse(c, res);
    return c.body(null, 204);
  });

  // POST /conversation-threads
  routes.post("/conversation-threads", async (c) => {
    const res = await delegateV1Json<{ threadId: string }>(
      c,
      deps,
      "/api/threads/mint",
      { method: "POST" },
    );
    if (!res.ok) return res.response;
    return c.json({ threadId: res.data.threadId }, 201);
  });

  // GET /conversation-threads/:threadId
  routes.get("/conversation-threads/:threadId", async (c) => {
    const threadId = c.req.param("threadId");
    const res = await delegateV1Json<{ known: boolean }>(
      c,
      deps,
      `/api/threads/${encodeURIComponent(threadId)}`,
    );
    if (!res.ok) return res.response;
    return c.json({ threadId, known: Boolean(res.data?.known) });
  });

  // POST /transcriptions
  routes.post("/transcriptions", async (c) => {
    const rawBody = await c.req.arrayBuffer();
    const res = await delegateV1Json<{ text: string }>(
      c,
      deps,
      "/api/audio/transcribe",
      { method: "POST", rawBody },
    );
    if (!res.ok) return res.response;
    return c.json({ text: res.data.text });
  });

  // GET /reactions
  routes.get("/reactions", async (c) =>
    c.json({ reactions: [], nextCursor: null }),
  );

  return routes;
}
