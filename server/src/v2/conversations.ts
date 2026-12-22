import { MAX_IMAGE_BYTES } from "@openbot/shared/attachments";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
  delegateV1,
  delegateV1Json,
  problem,
  toProblemResponse,
  type V2Deps,
  type V2Variables,
} from "./org";

const ATTACHMENT_UPLOAD_LIMIT_BYTES = MAX_IMAGE_BYTES + 64 * 1024;
const TRANSCRIPTION_UPLOAD_LIMIT_BYTES = 25 * 1024 * 1024;

type V1Channel = {
  id: string;
  name: string;
  agentIds?: string[];
  botIds?: string[];
  threadId: string;
  active: boolean;
  lastMessageAt: string | null;
  summary?: string | null;
  title?: string | null;
  opening?: string | null;
  lastMessage?: string | null;
  lastMessagePreview?: string | null;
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
  const { agentIds, lastMessageAgentId, botIds, lastMessageBotId, ...rest } =
    raw;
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
    const hasSearch =
      query.has("q") && (query.get("q") ?? "").trim().length > 0;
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
      title?: unknown;
      name?: unknown;
    } | null;
    if (!body || typeof body !== "object") {
      return problem(c, 400, "Send a JSON object with botIds.");
    }
    const agentIds = body.botIds ?? body.agentIds;
    const rawTitle = body.title !== undefined ? body.title : body.name;
    const v1Path = body.group === true ? "/api/groups" : "/api/channels";
    const res = await delegateV1Json<{ channel: V1Channel }>(c, deps, v1Path, {
      method: "POST",
      body: {
        agentIds,
        ...(rawTitle !== undefined ? { title: rawTitle } : {}),
      },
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
      name?: unknown;
      pinned?: unknown;
    } | null;
    if (!body || typeof body !== "object") {
      return problem(c, 400, "Send title or pinned to update.");
    }
    const hasTitle = body.title !== undefined || body.name !== undefined;
    if (!hasTitle && body.pinned === undefined) {
      return problem(c, 400, "Send title or pinned to update.");
    }

    const result: { summary?: string | null; pinned?: boolean } = {};

    if (hasTitle) {
      const res = await delegateV1Json<{ summary: string | null }>(
        c,
        deps,
        `/api/channels/${encodeURIComponent(id)}/title`,
        {
          method: "PUT",
          body: { title: body.title !== undefined ? body.title : body.name },
        },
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
    const res = await delegateV1Json<{
      bots?: Array<{ id: string; name: string }>;
      people?: Array<{
        id: string;
        name?: string | null;
        email: string;
        creator?: boolean;
      }>;
      members?: unknown[];
    }>(c, deps, `/api/groups/${encodeURIComponent(id)}`);
    if (!res.ok) return res.response;
    const members =
      Array.isArray(res.data?.bots) || Array.isArray(res.data?.people)
        ? [
            ...(res.data?.bots ?? []).map((b) => ({
              kind: "bot" as const,
              id: b.id,
              name: b.name,
            })),
            ...(res.data?.people ?? []).map((p) => ({
              kind: "person" as const,
              id: p.id,
              name: p.name ?? null,
              email: p.email,
              creator: Boolean(p.creator),
            })),
          ]
        : (res.data?.members ?? []);
    return c.json({
      members,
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
    const res = await delegateV1Json<{
      messages?: Array<{
        ownerUserId?: string | null;
        agentId?: string | null;
        personId?: string | null;
        botId?: string | null;
        role?: string;
        [key: string]: unknown;
      }>;
    }>(c, deps, `/api/groups/${encodeURIComponent(id)}`);
    if (!res.ok) return res.response;
    // v1 `/api/groups/:id` returns messages oldest-first; v2 `/conversations/:id/messages`
    // is defined newest-first (the app reverses the page to render oldest-first).
    const messages = (res.data?.messages ?? [])
      .map((msg) => {
        const { ownerUserId, agentId, personId, botId, role, ...rest } = msg;
        const resolvedBotId = botId !== undefined ? botId : (agentId ?? null);
        const resolvedPersonId =
          personId !== undefined ? personId : (ownerUserId ?? null);
        return {
          ...rest,
          personId: resolvedPersonId,
          botId: resolvedBotId,
          role: role ?? (resolvedBotId ? "bot" : "person"),
        };
      })
      .reverse();
    return c.json({
      messages,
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
      attachments?: unknown;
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
          ...(body.text !== undefined ? { text: body.text } : {}),
          ...(body.botId !== undefined
            ? { agentId: body.botId }
            : body.agentId !== undefined
              ? { agentId: body.agentId }
              : {}),
          ...(body.attachments !== undefined
            ? { attachments: body.attachments }
            : {}),
        },
      },
    );
    if (!res.ok) return res.response;
    return c.json(res.data, res.status);
  });

  // POST /conversations/:conversationId/attachments
  routes.post(
    "/conversations/:conversationId/attachments",
    bodyLimit({
      maxSize: ATTACHMENT_UPLOAD_LIMIT_BYTES,
      onError: (c) =>
        problem(c, 413, "Attachment upload exceeds the maximum allowed size.", {
          code: "payload_too_large",
        }),
    }),
    async (c) => {
      const id = c.req.param("conversationId");
      const res = await delegateV1Json<
        { attachment?: unknown } & Record<string, unknown>
      >(c, deps, `/api/channels/${encodeURIComponent(id)}/attachments`, {
        method: "POST",
        rawBody: c.req.raw.body,
      });
      if (!res.ok) return res.response;
      const payload =
        res.data && typeof res.data === "object" && "attachment" in res.data
          ? res.data.attachment
          : res.data;
      return c.json(payload, 201);
    },
  );

  // GET /attachments/:attachmentId
  routes.get("/attachments/:attachmentId", async (c) => {
    const attachmentId = c.req.param("attachmentId");
    const res = await delegateV1(
      c,
      deps,
      `/api/attachments/${encodeURIComponent(attachmentId)}`,
    );
    if (res.status >= 400) return toProblemResponse(c, res);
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
  routes.post(
    "/transcriptions",
    bodyLimit({
      maxSize: TRANSCRIPTION_UPLOAD_LIMIT_BYTES,
      onError: (c) =>
        problem(c, 413, "Audio upload exceeds the maximum allowed size.", {
          code: "payload_too_large",
        }),
    }),
    async (c) => {
      const res = await delegateV1Json<{ text: string }>(
        c,
        deps,
        "/api/audio/transcriptions",
        {
          method: "POST",
          rawBody: c.req.raw.body,
          headers: { "x-openbot-dictation": "1" },
        },
      );
      if (!res.ok) return res.response;
      return c.json({ text: res.data.text });
    },
  );

  // GET /reactions
  routes.get("/reactions", async (c) =>
    c.json({ reactions: [], nextCursor: null }),
  );

  return routes;
}
