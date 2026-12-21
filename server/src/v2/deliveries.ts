import { Hono } from "hono";
import { emptyPage, notAvailable, readJson, relay, seg } from "./extension-kit";
import {
  delegateV1Json,
  problem,
  resolvePersonId,
  type V2Context,
  type V2Deps,
  type V2Variables,
} from "./org";

/** `/api/delivery` GET payload (v1 `createDeliveryRoutes`). */
type V1DeliveryOverview = {
  bindings?: V1Binding[];
  devices?: V1Device[];
  deliveries?: V1Outbox[];
  available?: Partial<Record<Transport, boolean>>;
};

type V1Binding = {
  id: string;
  transport: "slack" | "teams" | "sms";
  channelId: string;
  agentId: string;
  address: string;
  enabled?: boolean;
  optedOutAt?: string | null;
  createdAt?: string | null;
};

type V1Device = {
  id: string;
  platform: "ios" | "android";
  enabled?: boolean;
  createdAt?: string | null;
};

type V1Outbox = {
  id: string;
  transport: Transport;
  kind: "reply" | "question" | "approval" | "attention";
  state: string;
  error: string | null;
  channelId: string;
  agentId: string;
  createdAt?: string | null;
};

type V1VoiceSession = {
  id: string;
  channelId: string;
  anchorMessageId: string | null;
  startedAt: string;
  endedAt: string;
  transcript: unknown[];
  durationSeconds: number;
  summary: string | null;
  summaryStatus: "ready" | "failed";
};

type Transport = "push" | "slack" | "teams" | "sms";
type RoutingValue = "all" | Transport[];
type Routing = Record<UpdateKind, RoutingValue>;
type UpdateKind = "progress" | "decision" | "question" | "attention";

const UPDATE_KINDS: readonly UpdateKind[] = [
  "progress",
  "decision",
  "question",
  "attention",
];

const TRANSPORT_TITLES: Record<Transport, string> = {
  push: "Push notifications",
  slack: "Slack",
  teams: "Microsoft Teams",
  sms: "Text messages",
};

/** A chat link code and a phone verification both last ten minutes (v1 delivery store). */
const CHALLENGE_MINUTES = 10;

const EPOCH = new Date(0).toISOString();

const iso = (value: string | null | undefined) =>
  value ? new Date(value).toISOString() : EPOCH;

const minutesFromNow = (minutes: number) =>
  new Date(Date.now() + minutes * 60_000).toISOString();

function toDestination(row: V1Binding) {
  return {
    id: row.id,
    transport: row.transport,
    conversationId: row.channelId,
    botId: row.agentId,
    address: row.address,
    optedOutAt: row.optedOutAt ? iso(row.optedOutAt) : null,
    createdAt: iso(row.createdAt),
  };
}

function toDevice(row: V1Device) {
  return { id: row.id, platform: row.platform, createdAt: iso(row.createdAt) };
}

function toDelivery(row: V1Outbox) {
  return {
    id: row.id,
    transport: row.transport,
    kind: row.kind,
    state: row.state,
    error: row.error ?? null,
    conversationId: row.channelId,
    botId: row.agentId,
    createdAt: iso(row.createdAt),
  };
}

function toVoiceSession(row: V1VoiceSession) {
  const { channelId, ...rest } = row;
  return { ...rest, conversationId: channelId };
}

function toRouting(raw: Partial<Routing> | undefined): Routing {
  return Object.fromEntries(
    UPDATE_KINDS.map((kind) => [kind, raw?.[kind] ?? "all"]),
  ) as Routing;
}

const deliveryNotConfigured = (context: V2Context) =>
  notAvailable(
    context,
    "Sending updates outside Supabots isn't set up on this deployment.",
    "delivery_not_configured",
    503,
  );

const notificationsNotConfigured = (context: V2Context) =>
  notAvailable(
    context,
    "Notification settings aren't available on this deployment.",
    "notifications_not_configured",
    503,
  );

/** Self-only `:personId` guard shared by every person-scoped route below. */
function self(context: V2Context): Response | null {
  const resolved = resolvePersonId(
    context,
    context.req.param("personId") ?? "",
    {
      selfOnly: true,
    },
  );
  return resolved.ok ? null : resolved.response;
}

/**
 * Org-scoped Deliveries, Destinations, Devices, Notification settings, Voice and Product events
 * routes mounted under `/api/v2/organizations/:organizationId`.
 *
 * Delegates to v1 `/api/delivery` (bindings, devices, outbox history, Slack/Teams/SMS linking),
 * `/api/bots/routing` + `/api/bots/:id/{lifecycle,notifications}` (notification routing),
 * `/api/voice` (calls, configuration, saved sessions) and `/api/telemetry` (product events).
 * A store this deployment does not configure answers empty reads and clean 503 refusals.
 */
export function createV2DeliveryRoutes(deps: V2Deps) {
  const routes = new Hono<{ Variables: V2Variables }>();

  // ── Deliveries ────────────────────────────────────────────────────────────

  // GET /people/:personId/deliveries
  routes.get("/people/:personId/deliveries", async (c) => {
    const refused = self(c);
    if (refused) return refused;
    return relay<V1DeliveryOverview>(c, deps, "/api/delivery", {
      map: (data) => ({
        deliveries: (data?.deliveries ?? []).map(toDelivery),
        nextCursor: null,
      }),
      fallback: (ctx) => ctx.json(emptyPage("deliveries")),
    });
  });

  // ── Destinations ──────────────────────────────────────────────────────────

  // GET /people/:personId/destinations
  routes.get("/people/:personId/destinations", async (c) => {
    const refused = self(c);
    if (refused) return refused;
    return relay<V1DeliveryOverview>(c, deps, "/api/delivery", {
      map: (data) => ({
        destinations: (data?.bindings ?? [])
          .filter((row) => row.enabled !== false)
          .map(toDestination),
        nextCursor: null,
      }),
      fallback: (ctx) => ctx.json(emptyPage("destinations")),
    });
  });

  // POST /people/:personId/destinations/link-chat
  routes.post("/people/:personId/destinations/link-chat", async (c) => {
    const refused = self(c);
    if (refused) return refused;
    const body =
      (await readJson<{
        platform?: string;
        conversationId?: string;
        botId?: string;
      }>(c)) ?? {};
    return relay<{
      platform: string;
      code: string;
      command: string;
      expiresInMinutes?: number;
    }>(c, deps, "/api/delivery/opentag/start", {
      method: "POST",
      body: {
        channelId: body.conversationId,
        agentId: body.botId,
        ...(body.platform !== undefined ? { platform: body.platform } : {}),
      },
      map: (data) => ({
        platform: data.platform,
        code: data.code,
        command: data.command,
        expiresAt: minutesFromNow(data.expiresInMinutes ?? CHALLENGE_MINUTES),
      }),
      fallback: deliveryNotConfigured,
    });
  });

  // POST /people/:personId/destinations/verify-phone
  routes.post("/people/:personId/destinations/verify-phone", async (c) => {
    const refused = self(c);
    if (refused) return refused;
    const body =
      (await readJson<{
        phone?: string;
        conversationId?: string;
        botId?: string;
      }>(c)) ?? {};
    return relay<{ challengeId: string }>(c, deps, "/api/delivery/sms/start", {
      method: "POST",
      body: {
        channelId: body.conversationId,
        agentId: body.botId,
        phone: body.phone,
      },
      map: (data) => ({
        verificationId: data.challengeId,
        expiresAt: minutesFromNow(CHALLENGE_MINUTES),
      }),
      fallback: deliveryNotConfigured,
    });
  });

  // POST /people/:personId/destinations/confirm-phone
  routes.post("/people/:personId/destinations/confirm-phone", async (c) => {
    const refused = self(c);
    if (refused) return refused;
    const body =
      (await readJson<{ verificationId?: string; code?: string }>(c)) ?? {};
    return relay<{ binding: V1Binding }>(c, deps, "/api/delivery/sms/confirm", {
      method: "POST",
      body: { challengeId: body.verificationId, code: body.code },
      map: (data) => ({ destination: toDestination(data.binding) }),
      fallback: deliveryNotConfigured,
      status: 201,
    });
  });

  // DELETE /people/:personId/destinations/:destinationId
  routes.delete("/people/:personId/destinations/:destinationId", async (c) => {
    const refused = self(c);
    if (refused) return refused;
    return relay(
      c,
      deps,
      `/api/delivery/bindings/${seg(c.req.param("destinationId"))}`,
      {
        method: "DELETE",
        status: 204,
        fallback: (ctx) =>
          problem(ctx, 404, "Destination not found.", {
            code: "destination_not_found",
          }),
      },
    );
  });

  // ── Devices ───────────────────────────────────────────────────────────────

  // GET /people/:personId/devices
  routes.get("/people/:personId/devices", async (c) => {
    const refused = self(c);
    if (refused) return refused;
    return relay<V1DeliveryOverview>(c, deps, "/api/delivery", {
      map: (data) => ({
        devices: (data?.devices ?? [])
          .filter((row) => row.enabled !== false)
          .map(toDevice),
        nextCursor: null,
      }),
      fallback: (ctx) => ctx.json(emptyPage("devices")),
    });
  });

  // PUT /people/:personId/devices/:deviceId
  routes.put("/people/:personId/devices/:deviceId", async (c) => {
    const refused = self(c);
    if (refused) return refused;
    const deviceId = c.req.param("deviceId");
    const body =
      (await readJson<{
        token?: string;
        projectId?: string;
        platform?: "ios" | "android";
      }>(c)) ?? {};
    const registered = await relay<{ device: { id: string } }>(
      c,
      deps,
      "/api/delivery/devices",
      {
        method: "POST",
        body: {
          id: deviceId,
          token: body.token,
          projectId: body.projectId,
          platform: body.platform,
        },
        fallback: deliveryNotConfigured,
      },
    );
    if (registered.status >= 400) return registered;
    // v1 answers only `{ id, enabled }`; read the stored row back for `createdAt`.
    const overview = await delegateV1Json<V1DeliveryOverview>(
      c,
      deps,
      "/api/delivery",
      { method: "GET" },
    );
    const stored = overview.ok
      ? overview.data?.devices?.find((row) => row.id === deviceId)
      : undefined;
    return c.json({
      device: stored
        ? toDevice(stored)
        : {
            id: deviceId,
            platform: body.platform ?? "ios",
            createdAt: new Date().toISOString(),
          },
    });
  });

  // DELETE /people/:personId/devices/:deviceId
  routes.delete("/people/:personId/devices/:deviceId", async (c) => {
    const refused = self(c);
    if (refused) return refused;
    return relay(
      c,
      deps,
      `/api/delivery/devices/${seg(c.req.param("deviceId"))}`,
      {
        method: "DELETE",
        status: 204,
        fallback: (ctx) =>
          problem(ctx, 404, "Device not found.", { code: "device_not_found" }),
      },
    );
  });

  // ── Notification settings ─────────────────────────────────────────────────

  // GET /notification-transports
  routes.get("/notification-transports", async (c) =>
    relay<V1DeliveryOverview>(c, deps, "/api/delivery", {
      map: (data) => ({
        notificationTransports: (Object.keys(TRANSPORT_TITLES) as Transport[])
          .filter((id) => Boolean(data?.available?.[id]))
          .map((id) => ({ id, title: TRANSPORT_TITLES[id] })),
        nextCursor: null,
      }),
      fallback: (ctx) => ctx.json(emptyPage("notificationTransports")),
    }),
  );

  // GET /people/:personId/notification-settings
  routes.get("/people/:personId/notification-settings", async (c) => {
    const refused = self(c);
    if (refused) return refused;
    return relay<{ routing?: Partial<Routing> }>(c, deps, "/api/bots/routing", {
      map: (data) => ({ routing: toRouting(data?.routing) }),
      fallback: (ctx) => ctx.json({ routing: toRouting(undefined) }),
    });
  });

  // PATCH /people/:personId/notification-settings
  routes.patch("/people/:personId/notification-settings", async (c) => {
    const refused = self(c);
    if (refused) return refused;
    const body = (await readJson<{ routing?: Partial<Routing> }>(c)) ?? {};
    const routing = body.routing ?? {};
    if (typeof routing !== "object" || Array.isArray(routing)) {
      return problem(c, 400, "Supply routing as an object of update kinds.", {
        code: "invalid_routing",
      });
    }
    for (const kind of UPDATE_KINDS) {
      if (routing[kind] === undefined) continue;
      const res = await relay(c, deps, `/api/bots/routing/${kind}`, {
        method: "PUT",
        body: { transports: routing[kind] },
        fallback: notificationsNotConfigured,
      });
      if (res.status >= 400) return res;
    }
    return relay<{ routing?: Partial<Routing> }>(c, deps, "/api/bots/routing", {
      method: "GET",
      map: (data) => ({ routing: toRouting(data?.routing) }),
      fallback: (ctx) => ctx.json({ routing: toRouting(undefined) }),
    });
  });

  // GET /people/:personId/bot-notification-settings/:botId
  routes.get(
    "/people/:personId/bot-notification-settings/:botId",
    async (c) => {
      const refused = self(c);
      if (refused) return refused;
      const botId = c.req.param("botId");
      return relay<{ lifecycle?: { notify?: string } }>(
        c,
        deps,
        `/api/bots/${seg(botId)}/lifecycle`,
        {
          map: (data) => ({ botId, notify: data?.lifecycle?.notify ?? "all" }),
          fallback: (ctx) => ctx.json({ botId, notify: "all" }),
        },
      );
    },
  );

  // PATCH /people/:personId/bot-notification-settings/:botId
  routes.patch(
    "/people/:personId/bot-notification-settings/:botId",
    async (c) => {
      const refused = self(c);
      if (refused) return refused;
      const botId = c.req.param("botId");
      const body = (await readJson<{ notify?: string }>(c)) ?? {};
      return relay<{ lifecycle?: { notify?: string } }>(
        c,
        deps,
        `/api/bots/${seg(botId)}/notifications`,
        {
          method: "PUT",
          body: { notify: body.notify },
          map: (data) => ({
            botId,
            notify: data?.lifecycle?.notify ?? body.notify,
          }),
          fallback: notificationsNotConfigured,
        },
      );
    },
  );

  // ── Voice ─────────────────────────────────────────────────────────────────

  const voiceNotConfigured = (context: V2Context, response: Response) =>
    response.status === 503
      ? response
          .clone()
          .json()
          .catch(() => ({}))
          .then((raw: { detail?: string }) =>
            notAvailable(
              context,
              raw.detail ?? "Voice calls aren't set up yet.",
              "voice_not_configured",
              503,
            ),
          )
      : response;

  // GET /voice-configuration
  routes.get("/voice-configuration", async (c) => {
    const res = await relay<{ transport: "webrtc" | "websocket" }>(
      c,
      deps,
      "/api/voice/config",
      {
        map: (data) => ({ transport: data.transport }),
        fallback: (ctx) =>
          notAvailable(
            ctx,
            "Voice calls aren't set up yet.",
            "voice_not_configured",
            503,
          ),
      },
    );
    return voiceNotConfigured(c, res);
  });

  // POST /conversations/:conversationId/voice-calls
  routes.post("/conversations/:conversationId/voice-calls", async (c) => {
    const body = (await readJson<{ sdp?: string }>(c)) ?? {};
    const res = await relay(c, deps, "/api/voice/calls", {
      method: "POST",
      headers: { "x-openbot-voice": "1" },
      body: {
        channelId: c.req.param("conversationId"),
        ...(body.sdp !== undefined ? { sdp: body.sdp } : {}),
      },
      fallback: (ctx) =>
        notAvailable(
          ctx,
          "Voice calls aren't set up yet.",
          "voice_not_configured",
          503,
        ),
    });
    return voiceNotConfigured(c, res);
  });

  // GET /conversations/:conversationId/voice-sessions
  routes.get("/conversations/:conversationId/voice-sessions", async (c) => {
    const query = new URLSearchParams({
      channelId: c.req.param("conversationId"),
    });
    const cursor = c.req.query("cursor");
    if (cursor) query.set("cursor", cursor);
    return relay<{ sessions?: V1VoiceSession[]; nextCursor?: string | null }>(
      c,
      deps,
      "/api/voice/sessions",
      {
        query,
        map: (data) => ({
          sessions: (data?.sessions ?? []).map(toVoiceSession),
          nextCursor: data?.nextCursor ?? null,
        }),
        fallback: (ctx) => ctx.json(emptyPage("sessions")),
      },
    );
  });

  // POST /conversations/:conversationId/voice-sessions
  routes.post("/conversations/:conversationId/voice-sessions", async (c) => {
    const body = (await readJson<Record<string, unknown>>(c)) ?? {};
    return relay<{ session: V1VoiceSession; notice?: string }>(
      c,
      deps,
      "/api/voice/sessions",
      {
        method: "POST",
        headers: { "x-openbot-voice": "1" },
        body: { ...body, channelId: c.req.param("conversationId") },
        map: (data) => ({
          session: toVoiceSession(data.session),
          ...(data.notice ? { notice: data.notice } : {}),
        }),
        fallback: (ctx) =>
          notAvailable(
            ctx,
            "Saving voice chats isn't set up yet.",
            "voice_not_configured",
            503,
          ),
      },
    );
  });

  // ── Product events ────────────────────────────────────────────────────────
  // Best effort: where product telemetry is switched off the event is accepted and dropped.

  const requireObjectBody = async (c: V2Context) => {
    const body = await readJson(c);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return {
        body: undefined,
        refused: problem(c, 400, "Supply the event as a JSON object.", {
          code: "invalid_event",
        }),
      };
    }
    return { body, refused: null };
  };

  // POST /product-events
  routes.post("/product-events", async (c) => {
    const { body, refused } = await requireObjectBody(c);
    if (refused) return refused;
    return relay(c, deps, "/api/telemetry/product-events", {
      method: "POST",
      body,
      status: 204,
      fallback: (ctx) => ctx.body(null, 204),
    });
  });

  // POST /app-errors — no v1 sink; accepted and dropped.
  routes.post("/app-errors", async (c) => {
    const { refused } = await requireObjectBody(c);
    if (refused) return refused;
    return c.body(null, 204);
  });

  // POST /nudge-events — no v1 sink; accepted and dropped.
  routes.post("/nudge-events", async (c) => {
    const { refused } = await requireObjectBody(c);
    if (refused) return refused;
    return c.body(null, 204);
  });

  return routes;
}
