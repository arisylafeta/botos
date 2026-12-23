import { describe, expect, test } from "bun:test";
import { Hono, type MiddlewareHandler } from "hono";
import {
  clearBotAvatarCache,
  createBotAvatarRoutes,
  renderBotAvatarPng,
  renderFlatBloubSvg,
  signBotAvatarSignature,
  signBotAvatarUrl,
  verifyBotAvatarSignature,
} from "../src/agents/avatar-png";
import type { AppVariables } from "../src/auth/guards";
import { runChannelTurn } from "../src/chat/runner";
import type { ChatStore } from "../src/chat/store";
import { InMemoryRunHub } from "../src/chat/stream-bus";
import type { RunContext } from "../src/chat/types";
import {
  buildTurnPushPayload,
  createWebPushRoutes,
  createWebPushService,
  DEFAULT_PUSH_COOLDOWN_SECONDS,
  DEFAULT_VAPID_SUBJECT,
  MAX_PUSH_COOLDOWN_SECONDS,
  readWebPushConfig,
  shouldNotifyForTurn,
  truncatePushPreview,
  validatePushEndpoint,
  validatePushSubscriptionInput,
  type WebPushStore,
  type WebPushSubscriptionRecord,
} from "../src/delivery/web-push";

const TEST_SECRET = "test-better-auth-secret-1234567890";
const VALID_ENDPOINT = "https://fcm.googleapis.com/fcm/send/abc123token";
const VALID_P256DH =
  "BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U";
const VALID_AUTH = "tBHItJI5svbpez7KI4CCXg";

function createMemoryPushStore(): WebPushStore & {
  rows: WebPushSubscriptionRecord[];
  cooldowns: Map<string, number>;
} {
  const rows: WebPushSubscriptionRecord[] = [];
  const cooldowns = new Map<string, number>();
  return {
    rows,
    cooldowns,
    async listForUser(userId) {
      return rows.filter((r) => r.userId === userId);
    },
    async countForUser(userId) {
      return rows.filter((r) => r.userId === userId).length;
    },
    async upsert(input) {
      const existing = rows.find((r) => r.endpoint === input.endpoint);
      if (existing) {
        existing.userId = input.userId;
        existing.p256dh = input.p256dh;
        existing.auth = input.auth;
        existing.userAgent = input.userAgent;
        existing.lastError = null;
        return existing;
      }
      const created: WebPushSubscriptionRecord = {
        ...input,
        createdAt: new Date(),
        lastUsedAt: null,
        lastError: null,
      };
      rows.push(created);
      return created;
    },
    async deleteForUser(userId, endpoint) {
      const idx = rows.findIndex(
        (r) => r.userId === userId && r.endpoint === endpoint,
      );
      if (idx === -1) return false;
      rows.splice(idx, 1);
      return true;
    },
    async deleteById(id) {
      const idx = rows.findIndex((r) => r.id === id);
      if (idx !== -1) rows.splice(idx, 1);
    },
    async markUsed(id, at = new Date()) {
      const row = rows.find((r) => r.id === id);
      if (row) {
        row.lastUsedAt = at;
        row.lastError = null;
      }
    },
    async markError(id, error) {
      const row = rows.find((r) => r.id === id);
      if (row) row.lastError = error;
    },
    async getCooldownSeconds(userId) {
      return cooldowns.get(userId) ?? DEFAULT_PUSH_COOLDOWN_SECONDS;
    },
    async setCooldownSeconds(userId, seconds) {
      cooldowns.set(userId, seconds);
      return seconds;
    },
  };
}

function makeFakeAuth(userId: string | null): MiddlewareHandler<{
  Variables: AppVariables;
}> {
  return async (c, next) => {
    if (!userId) {
      return c.json({ error: "Authentication required." }, 401);
    }
    c.set("actor", {
      id: userId,
      email: `${userId}@example.com`,
      role: "user",
    });
    await next();
  };
}

function makeBaseChatStore(): ChatStore {
  return {
    resolveThreadAccess: async () => null,
    listMessages: async () => [],
    appendMessage: async (msg) => ({ ...msg, seq: 1, createdAt: new Date() }),
    getActiveRun: async () => null,
    startRun: async (input) => ({
      id: "run-1",
      threadId: input.threadId,
      agentId: input.agentId,
      actorUserId: input.actorUserId,
      workerId: input.workerId,
      heartbeatAt: new Date(),
      status: "running",
      error: null,
      startedAt: new Date(),
      finishedAt: null,
    }),
    heartbeatRun: async () => true,
    finishRunCas: async (runId, status, error) => ({
      id: runId,
      threadId: "t-1",
      agentId: "bot-1",
      actorUserId: "user-1",
      workerId: "w-1",
      heartbeatAt: new Date(),
      status,
      error: error ?? null,
      startedAt: new Date(),
      finishedAt: new Date(),
    }),
    submitToolOutputCas: async () => {
      throw new Error("unused");
    },
    sweepStaleRuns: async () => [],
  };
}

describe("Web Push config & validation", () => {
  test("reads disabled config gracefully when VAPID keys are unset", () => {
    const cfg = readWebPushConfig({});
    expect(cfg.enabled).toBe(false);
    expect(cfg.publicKey).toBeNull();
    expect(cfg.privateKey).toBeNull();
    expect(cfg.subject).toBe(DEFAULT_VAPID_SUBJECT);
  });

  test("reads enabled config with custom subject", () => {
    const cfg = readWebPushConfig({
      VAPID_PUBLIC_KEY: "pub",
      VAPID_PRIVATE_KEY: "priv",
      VAPID_SUBJECT: "mailto:ops@example.com",
    });
    expect(cfg.enabled).toBe(true);
    expect(cfg.publicKey).toBe("pub");
    expect(cfg.privateKey).toBe("priv");
    expect(cfg.subject).toBe("mailto:ops@example.com");
  });

  test("validates HTTPS endpoints and rejects insecure/private/oversized targets", () => {
    expect(validatePushEndpoint(VALID_ENDPOINT).ok).toBe(true);
    expect(validatePushEndpoint("http://fcm.googleapis.com/send").ok).toBe(
      false,
    );
    expect(validatePushEndpoint("https://user:pass@example.com/push").ok).toBe(
      false,
    );
    expect(validatePushEndpoint("https://localhost/push").ok).toBe(false);
    expect(validatePushEndpoint("https://service.local/push").ok).toBe(false);
    expect(validatePushEndpoint("https://internal.internal/push").ok).toBe(
      false,
    );
    expect(validatePushEndpoint("https://127.0.0.1/push").ok).toBe(false);
    expect(validatePushEndpoint("https://10.0.0.5/push").ok).toBe(false);
    expect(validatePushEndpoint("https://172.16.4.2/push").ok).toBe(false);
    expect(validatePushEndpoint("https://192.168.1.10/push").ok).toBe(false);
    expect(validatePushEndpoint("https://169.254.169.254/latest").ok).toBe(
      false,
    );
    expect(validatePushEndpoint("https://[::1]/push").ok).toBe(false);
    expect(validatePushEndpoint("https://[fd00::1]/push").ok).toBe(false);
    expect(validatePushEndpoint("https://[::ffff:127.0.0.1]/push").ok).toBe(
      false,
    );
    expect(
      validatePushEndpoint(`https://example.com/${"a".repeat(2100)}`).ok,
    ).toBe(false);
  });

  test("validates full subscription payload", () => {
    expect(
      validatePushSubscriptionInput({
        endpoint: VALID_ENDPOINT,
        keys: { p256dh: VALID_P256DH, auth: VALID_AUTH },
      }).ok,
    ).toBe(true);

    expect(
      validatePushSubscriptionInput({
        endpoint: VALID_ENDPOINT,
        keys: { p256dh: "bad!", auth: VALID_AUTH },
      }).ok,
    ).toBe(false);
  });
});

describe("Web Push service & routes", () => {
  test("no-ops cleanly when disabled", async () => {
    const store = createMemoryPushStore();
    await store.upsert({
      id: "sub-1",
      userId: "user-1",
      endpoint: VALID_ENDPOINT,
      p256dh: VALID_P256DH,
      auth: VALID_AUTH,
      userAgent: null,
    });
    const service = createWebPushService({
      config: readWebPushConfig({}),
      store,
      avatarSecret: TEST_SECRET,
      sender: async () => {
        throw new Error("should never be called when disabled");
      },
    });
    const result = await service.notifyUser("user-1", {
      title: "Bot",
      body: "Hi",
      icon: "/icon-192.png",
      badge: "/icon-192.png",
      tag: "supabots-c1",
      url: "/channel/c1",
    });
    expect(result).toEqual({ sent: 0, failed: 0, pruned: 0 });
  });

  test("upserts, lists config, deletes scoped to actor, and sends test with signed Bot icon", async () => {
    const store = createMemoryPushStore();
    const sentPayloads: Array<{ endpoint: string; payload: string }> = [];
    const service = createWebPushService({
      config: {
        enabled: true,
        publicKey: "test-pub-key",
        privateKey: "test-priv-key",
        subject: DEFAULT_VAPID_SUBJECT,
      },
      store,
      avatarSecret: TEST_SECRET,
      sender: async (sub, payload) => {
        sentPayloads.push({ endpoint: sub.endpoint, payload });
      },
    });

    const app = new Hono<{ Variables: AppVariables }>();
    app.route(
      "/api/push",
      createWebPushRoutes({
        service,
        requireUser: makeFakeAuth("user-1"),
        findFirstBot: async () => ({ id: "bot-alpha", name: "Alpha" }),
      }),
    );

    const subRes = await app.request("/api/push/subscriptions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        endpoint: VALID_ENDPOINT,
        keys: { p256dh: VALID_P256DH, auth: VALID_AUTH },
      }),
    });
    expect(subRes.status).toBe(201);
    expect(store.rows.length).toBe(1);

    // Upsert same endpoint updates rather than duplicates
    const subRes2 = await app.request("/api/push/subscriptions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        endpoint: VALID_ENDPOINT,
        keys: { p256dh: VALID_P256DH, auth: VALID_AUTH },
      }),
    });
    expect(subRes2.status).toBe(201);
    expect(store.rows.length).toBe(1);

    const cfgRes = await app.request("/api/push/config");
    expect(cfgRes.status).toBe(200);
    expect(await cfgRes.json()).toEqual({
      enabled: true,
      publicKey: "test-pub-key",
      subscriptionCount: 1,
      cooldownSeconds: DEFAULT_PUSH_COOLDOWN_SECONDS,
    });

    const testRes = await app.request("/api/push/test", { method: "POST" });
    expect(testRes.status).toBe(200);
    expect(await testRes.json()).toEqual({ sent: 1, failed: 0, pruned: 0 });
    expect(sentPayloads.length).toBe(1);
    const parsedPayload = JSON.parse(sentPayloads[0]!.payload) as {
      title: string;
      icon: string;
      badge: string;
    };
    expect(parsedPayload.title).toBe("Alpha");
    expect(parsedPayload.icon).toBe(signBotAvatarUrl("bot-alpha", TEST_SECRET));
    expect(parsedPayload.badge).toBe("/icon-192.png");

    // Deleting as a different user leaves user-1's subscription intact
    const otherApp = new Hono<{ Variables: AppVariables }>();
    otherApp.route(
      "/api/push",
      createWebPushRoutes({
        service,
        requireUser: makeFakeAuth("user-2"),
      }),
    );
    const wrongDel = await otherApp.request("/api/push/subscriptions", {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ endpoint: VALID_ENDPOINT }),
    });
    expect(wrongDel.status).toBe(200);
    expect(await wrongDel.json()).toEqual({ ok: true, deleted: false });
    expect(store.rows.length).toBe(1);

    // Deleting as owner removes the row
    const ownerDel = await app.request("/api/push/subscriptions", {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ endpoint: VALID_ENDPOINT }),
    });
    expect(ownerDel.status).toBe(200);
    expect(await ownerDel.json()).toEqual({ ok: true, deleted: true });
    expect(store.rows.length).toBe(0);
  });

  test("auto-prunes 410 and 404 subscriptions and records other errors", async () => {
    const store = createMemoryPushStore();
    await store.upsert({
      id: "sub-410",
      userId: "user-1",
      endpoint: "https://push.example.com/gone",
      p256dh: VALID_P256DH,
      auth: VALID_AUTH,
      userAgent: null,
    });
    await store.upsert({
      id: "sub-404",
      userId: "user-1",
      endpoint: "https://push.example.com/missing",
      p256dh: VALID_P256DH,
      auth: VALID_AUTH,
      userAgent: null,
    });
    await store.upsert({
      id: "sub-500",
      userId: "user-1",
      endpoint: "https://push.example.com/error",
      p256dh: VALID_P256DH,
      auth: VALID_AUTH,
      userAgent: null,
    });
    await store.upsert({
      id: "sub-ok",
      userId: "user-1",
      endpoint: "https://push.example.com/ok",
      p256dh: VALID_P256DH,
      auth: VALID_AUTH,
      userAgent: null,
    });

    const service = createWebPushService({
      config: {
        enabled: true,
        publicKey: "pub",
        privateKey: "priv",
        subject: DEFAULT_VAPID_SUBJECT,
      },
      store,
      avatarSecret: TEST_SECRET,
      sender: async (sub) => {
        if (sub.endpoint.endsWith("/gone")) {
          throw Object.assign(new Error("Gone"), { statusCode: 410 });
        }
        if (sub.endpoint.endsWith("/missing")) {
          throw Object.assign(new Error("Not Found"), { statusCode: 404 });
        }
        if (sub.endpoint.endsWith("/error")) {
          throw Object.assign(new Error("Provider boom"), { statusCode: 500 });
        }
      },
    });

    const res = await service.notifyUser("user-1", {
      title: "Nova",
      body: "Done!",
      icon: signBotAvatarUrl("bot-1", TEST_SECRET),
      badge: "/icon-192.png",
      tag: "supabots-c1",
      url: "/channel/c1",
    });

    expect(res).toEqual({ sent: 1, failed: 1, pruned: 2 });
    expect(store.rows.map((r) => r.id).sort()).toEqual(["sub-500", "sub-ok"]);
    expect(store.rows.find((r) => r.id === "sub-500")?.lastError).toBe(
      "Provider boom",
    );
    expect(
      store.rows.find((r) => r.id === "sub-ok")?.lastUsedAt,
    ).toBeInstanceOf(Date);
  });

  test("enforces per-(userId, botId) cooldown, allows other Bots, resumes after expiry, and bypasses when cooldownKey is omitted", async () => {
    const store = createMemoryPushStore();
    await store.upsert({
      id: "sub-1",
      userId: "user-1",
      endpoint: VALID_ENDPOINT,
      p256dh: VALID_P256DH,
      auth: VALID_AUTH,
      userAgent: null,
    });
    let nowMs = 1_700_000_000_000;
    const sentTitles: string[] = [];
    const service = createWebPushService({
      config: {
        enabled: true,
        publicKey: "pub",
        privateKey: "priv",
        subject: DEFAULT_VAPID_SUBJECT,
      },
      store,
      avatarSecret: TEST_SECRET,
      now: () => nowMs,
      sender: async (_sub, payload) => {
        sentTitles.push((JSON.parse(payload) as { title: string }).title);
      },
    });
    const makePayload = (title: string) => ({
      title,
      body: "Update",
      icon: "/icon-192.png",
      badge: "/icon-192.png",
      tag: `supabots-${title}`,
      url: "/channel/c1",
    });
    const cooldownMs = DEFAULT_PUSH_COOLDOWN_SECONDS * 1000;

    // First push from Bot A sends.
    expect(
      await service.notifyUser("user-1", makePayload("Bot A"), {
        cooldownKey: "bot-a",
        cooldownMs,
      }),
    ).toEqual({ sent: 1, failed: 0, pruned: 0 });

    // Rapid repeat from Bot A within 60s is throttled.
    nowMs += 30_000;
    expect(
      await service.notifyUser("user-1", makePayload("Bot A"), {
        cooldownKey: "bot-a",
        cooldownMs,
      }),
    ).toEqual({ sent: 0, failed: 0, pruned: 0, throttled: true });

    // Different Bot for the same user is NOT blocked.
    expect(
      await service.notifyUser("user-1", makePayload("Bot B"), {
        cooldownKey: "bot-b",
        cooldownMs,
      }),
    ).toEqual({ sent: 1, failed: 0, pruned: 0 });

    // waiting_input / sendTestNotification (no cooldownKey) always bypasses cooldown.
    expect(
      await service.notifyUser("user-1", makePayload("Bot A urgent")),
    ).toEqual({ sent: 1, failed: 0, pruned: 0 });
    expect(
      await service.sendTestNotification("user-1", {
        id: "bot-a",
        name: "Bot A test",
      }),
    ).toEqual({ sent: 1, failed: 0, pruned: 0 });

    // After full 60s elapses, Bot A resumes cleanly.
    nowMs += 30_000;
    expect(
      await service.notifyUser("user-1", makePayload("Bot A resumed"), {
        cooldownKey: "bot-a",
        cooldownMs,
      }),
    ).toEqual({ sent: 1, failed: 0, pruned: 0 });

    expect(sentTitles).toEqual([
      "Bot A",
      "Bot B",
      "Bot A urgent",
      "Bot A test",
      "Bot A resumed",
    ]);
  });

  test("PATCH /api/push/config validates cooldownSeconds bounds and persists per user", async () => {
    const store = createMemoryPushStore();
    const cooldowns = new Map<string, number>();
    const service = createWebPushService({
      config: {
        enabled: true,
        publicKey: "pub",
        privateKey: "priv",
        subject: DEFAULT_VAPID_SUBJECT,
      },
      store,
      avatarSecret: TEST_SECRET,
      sender: async () => {},
    });
    const app = new Hono<{ Variables: AppVariables }>();
    app.route(
      "/api/push",
      createWebPushRoutes({
        service,
        requireUser: makeFakeAuth("user-1"),
        getCooldownSeconds: async (userId) =>
          cooldowns.get(userId) ?? DEFAULT_PUSH_COOLDOWN_SECONDS,
        setCooldownSeconds: async (userId, seconds) => {
          cooldowns.set(userId, seconds);
          return seconds;
        },
      }),
    );

    const patchJson = async (body: unknown) =>
      app.request("/api/push/config", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    // Rejects negative, non-integer, > 3600, wrong type, unknown keys
    expect((await patchJson({ cooldownSeconds: -1 })).status).toBe(400);
    expect((await patchJson({ cooldownSeconds: 1.5 })).status).toBe(400);
    expect(
      (await patchJson({ cooldownSeconds: MAX_PUSH_COOLDOWN_SECONDS + 1 }))
        .status,
    ).toBe(400);
    expect((await patchJson({ cooldownSeconds: "60" })).status).toBe(400);
    expect((await patchJson({ cooldownSeconds: 60, extra: true })).status).toBe(
      400,
    );

    // Accepts 0 (off) and valid integers up to 3600
    const offRes = await patchJson({ cooldownSeconds: 0 });
    expect(offRes.status).toBe(200);
    expect(await offRes.json()).toEqual({ cooldownSeconds: 0 });

    const maxRes = await patchJson({
      cooldownSeconds: MAX_PUSH_COOLDOWN_SECONDS,
    });
    expect(maxRes.status).toBe(200);
    expect(await maxRes.json()).toEqual({
      cooldownSeconds: MAX_PUSH_COOLDOWN_SECONDS,
    });

    const getRes = await app.request("/api/push/config");
    expect(getRes.status).toBe(200);
    expect(await getRes.json()).toEqual({
      enabled: true,
      publicKey: "pub",
      subscriptionCount: 0,
      cooldownSeconds: MAX_PUSH_COOLDOWN_SECONDS,
    });
  });
});

describe("Push trigger gating & B2B handoff exclusion", () => {
  const baseChat: RunContext = {
    kind: "chat",
    threadId: "t-1",
    channelId: "ch-1",
    agentId: "bot-1",
    actorUserId: "user-1",
    initiator: { kind: "person" },
  };
  const handoffCtx: RunContext = {
    kind: "handoff",
    threadId: "t-2",
    channelId: "ch-2",
    agentId: "bot-2",
    actorUserId: "user-1",
    fromAgentId: "bot-1",
    handoffDepth: 1,
    sourceThreadId: "t-1",
    initiator: { kind: "handoff", id: "h-1", origin: { kind: "person" } },
  };
  const subagentCtx: RunContext = {
    kind: "subagent",
    threadId: "t-3",
    agentId: "bot-1",
    actorUserId: "user-1",
    parentAgentId: "bot-1",
    parentRunId: "run-0",
    handoffDepth: 1,
    initiator: { kind: "person" },
  };
  const routineCtx: RunContext = {
    kind: "routine",
    threadId: "t-4",
    channelId: "ch-4",
    agentId: "bot-1",
    actorUserId: "user-1",
    routineId: "rt-1",
    initiator: { kind: "routine", id: "rt-1" },
  };

  test("excludes handoff and subagent turns strictly while allowing chat and routine", () => {
    expect(shouldNotifyForTurn(handoffCtx, "completed")).toBe(false);
    expect(shouldNotifyForTurn(handoffCtx, "waiting_input")).toBe(false);
    expect(shouldNotifyForTurn(subagentCtx, "completed")).toBe(false);
    expect(shouldNotifyForTurn(subagentCtx, "waiting_input")).toBe(false);
    expect(
      buildTurnPushPayload({
        ctx: handoffCtx,
        status: "completed",
        botName: "Bot 2",
        assistantText: "Background B2B reply",
        secret: TEST_SECRET,
      }),
    ).toBeNull();

    // Direct chat reply payload with truncation
    const longText = "A".repeat(250);
    expect(truncatePushPreview(longText).length).toBe(180);
    const chatPayload = buildTurnPushPayload({
      ctx: baseChat,
      status: "completed",
      botName: "Nova",
      assistantText: longText,
      secret: TEST_SECRET,
    });
    expect(chatPayload).not.toBeNull();
    expect(chatPayload?.title).toBe("Nova");
    expect(chatPayload?.body.length).toBe(180);
    expect(chatPayload?.icon).toBe(signBotAvatarUrl("bot-1", TEST_SECRET));
    expect(chatPayload?.badge).toBe("/icon-192.png");
    expect(chatPayload?.tag).toBe("supabots-ch-1");
    expect(chatPayload?.url).toBe("/channel/ch-1");

    // Empty reply produces no push
    expect(
      buildTurnPushPayload({
        ctx: baseChat,
        status: "completed",
        botName: "Nova",
        assistantText: "   ",
        secret: TEST_SECRET,
      }),
    ).toBeNull();

    // waiting_input pause produces "Needs your input"
    const pausePayload = buildTurnPushPayload({
      ctx: baseChat,
      status: "waiting_input",
      botName: "Nova",
      assistantText: "",
      secret: TEST_SECRET,
    });
    expect(pausePayload?.body).toBe("Needs your input");

    // Routine completion produces push
    const routinePayload = buildTurnPushPayload({
      ctx: routineCtx,
      status: "completed",
      botName: "Briefing",
      assistantText: "Your morning digest is ready.",
      secret: TEST_SECRET,
    });
    expect(routinePayload?.title).toBe("Briefing");
    expect(routinePayload?.body).toBe("Your morning digest is ready.");
  });

  test("runChannelTurn invokes onTurnComplete and skips push for handoffs", async () => {
    const notifications: Array<{ title: string; body: string }> = [];
    const onTurnComplete = ({
      ctx,
      status,
      assistantText,
    }: {
      ctx: RunContext;
      status: "waiting_input" | "completed" | "stopped" | "failed";
      assistantText: string;
    }) => {
      const payload = buildTurnPushPayload({
        ctx,
        status,
        botName: "Nova",
        assistantText,
        secret: TEST_SECRET,
      });
      if (payload)
        notifications.push({ title: payload.title, body: payload.body });
    };

    const makeStream = (text: string) => ({
      kind: "chunks" as const,
      stream: (async function* () {
        yield { type: "text-start" as const, id: "t1" };
        yield { type: "text-delta" as const, id: "t1", delta: text };
        yield { type: "text-end" as const, id: "t1" };
      })(),
    });

    await runChannelTurn(
      handoffCtx,
      { runId: "run-h", workerId: "w-1", messages: [] },
      {
        store: makeBaseChatStore(),
        streamBus: new InMemoryRunHub(),
        resolveExecution: async () => makeStream("Secret B2B chatter"),
        onTurnComplete,
      },
    );
    await Promise.resolve();
    expect(notifications).toEqual([]);

    await runChannelTurn(
      baseChat,
      { runId: "run-c", workerId: "w-1", messages: [] },
      {
        store: makeBaseChatStore(),
        streamBus: new InMemoryRunHub(),
        resolveExecution: async () => makeStream("Hello from Nova"),
        onTurnComplete,
      },
    );
    await Promise.resolve();
    expect(notifications).toEqual([{ title: "Nova", body: "Hello from Nova" }]);
  });
});

describe("Per-Bot PNG avatar endpoint", () => {
  const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47];

  test("signs and verifies bot avatar URLs with timing-safe HMAC", () => {
    const url = signBotAvatarUrl("bot-123", TEST_SECRET);
    const sig = signBotAvatarSignature("bot-123", TEST_SECRET);
    expect(url).toBe(`/api/bots/bot-123/avatar.png?sig=${sig}`);
    expect(verifyBotAvatarSignature("bot-123", sig, TEST_SECRET)).toBe(true);
    expect(verifyBotAvatarSignature("bot-999", sig, TEST_SECRET)).toBe(false);
    expect(verifyBotAvatarSignature("bot-123", "deadbeef", TEST_SECRET)).toBe(
      false,
    );
    expect(verifyBotAvatarSignature("bot-123", undefined, TEST_SECRET)).toBe(
      false,
    );
  });

  test("renders valid 192x192 PNG bytes with LRU cache", () => {
    clearBotAvatarCache();
    const first = renderBotAvatarPng("bot-1", "seed-alpha");
    const second = renderBotAvatarPng("bot-1", "seed-alpha");
    expect([...first.slice(0, 4)]).toEqual(PNG_MAGIC);
    expect(second).toBe(first);
  });

  test("renders consistent #14151D pill eyes with #FFFFFF catchlights across seeds", () => {
    for (const seed of [
      "stoki",
      "knowledge",
      "researcher",
      "builder",
      "writer",
    ]) {
      const svg = renderFlatBloubSvg(seed);
      expect(svg).toContain('fill="#14151D"');
      expect(svg).toContain('fill="#FFFFFF"');
      expect((svg.match(/<circle /g) ?? []).length).toBe(2);
      expect(svg).not.toContain("NaN");
    }
  });

  test("serves signed PNG with zero cookies and rejects missing/invalid sig when unauthenticated", async () => {
    const makeApp = (authUserId: string | null) => {
      const app = new Hono<{ Variables: AppVariables }>();
      app.route(
        "/api/bots",
        createBotAvatarRoutes({
          secret: TEST_SECRET,
          requireUser: makeFakeAuth(authUserId),
          resolveAvatarSeed: async (botId) =>
            botId === "bot-nova" ? "nova-seed" : null,
        }),
      );
      return app;
    };

    const unauthApp = makeApp(null);

    // Valid signature: 200 image/png with public no-cache + ETag revalidation
    const signedRes = await unauthApp.request(
      signBotAvatarUrl("bot-nova", TEST_SECRET),
    );
    expect(signedRes.status).toBe(200);
    expect(signedRes.headers.get("content-type")).toBe("image/png");
    expect(signedRes.headers.get("cache-control")).toBe("public, no-cache");
    const signedBytes = new Uint8Array(await signedRes.arrayBuffer());
    expect([...signedBytes.slice(0, 4)]).toEqual(PNG_MAGIC);

    // Missing sig without auth: 401
    expect(
      (await unauthApp.request("/api/bots/bot-nova/avatar.png")).status,
    ).toBe(401);

    // Invalid sig without auth: 401
    expect(
      (
        await unauthApp.request(
          `/api/bots/bot-nova/avatar.png?sig=${"0".repeat(64)}`,
        )
      ).status,
    ).toBe(401);

    // Wrong bot sig without auth: 401
    const otherSig = signBotAvatarSignature("other-bot", TEST_SECRET);
    expect(
      (await unauthApp.request(`/api/bots/bot-nova/avatar.png?sig=${otherSig}`))
        .status,
    ).toBe(401);

    // Authenticated session without sig: 200 private no-cache
    const authApp = makeApp("user-1");
    const authedRes = await authApp.request("/api/bots/bot-nova/avatar.png");
    expect(authedRes.status).toBe(200);
    expect(authedRes.headers.get("content-type")).toBe("image/png");
    expect(authedRes.headers.get("cache-control")).toBe("private, no-cache");

    // Unknown bot: 404
    const missingRes = await authApp.request(
      "/api/bots/does-not-exist/avatar.png",
    );
    expect(missingRes.status).toBe(404);
  });
});
