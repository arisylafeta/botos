/**
 * PWA Web Push service (VAPID) + Hono routes.
 *
 * Graceful no-op when `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` are unset.
 * Strictly excludes background B2B handoff and subagent turns so users are only notified
 * for direct, user-facing turns (replies and `waiting_input` pauses).
 */
import { randomUUID } from "node:crypto";
import { isIP } from "node:net";
import { and, count, eq, sql } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { sendNotification, setVapidDetails } from "web-push";
import { z } from "zod";
import { signBotAvatarUrl } from "../agents/avatar-png";
import type { AppVariables } from "../auth/guards";
import type { RunContext, TerminalRunStatus } from "../chat/types";
import type { Database } from "../db/client";
import { users, webPushSubscriptions } from "../db/schema";

export const DEFAULT_VAPID_SUBJECT = "mailto:hello@supabots.si";
export const MAX_PUSH_ENDPOINT_LENGTH = 2048;
export const MAX_PUSH_PREVIEW_CHARS = 180;
export const DEFAULT_PUSH_COOLDOWN_SECONDS = 60;
export const MAX_PUSH_COOLDOWN_SECONDS = 3600;
const MAX_COOLDOWN_ENTRIES = 1000;

export function normalizePushCooldownSeconds(value: unknown): number {
  if (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= MAX_PUSH_COOLDOWN_SECONDS
  ) {
    return value;
  }
  return DEFAULT_PUSH_COOLDOWN_SECONDS;
}

export type WebPushConfig = {
  enabled: boolean;
  publicKey: string | null;
  privateKey: string | null;
  subject: string;
};

export type WebPushPayload = {
  title: string;
  body: string;
  icon: string;
  badge: string;
  tag: string;
  url: string;
};

export type WebPushSubscriptionRecord = {
  id: string;
  userId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  userAgent: string | null;
  createdAt: Date;
  lastUsedAt: Date | null;
  lastError: string | null;
};

export type WebPushStore = {
  listForUser(userId: string): Promise<WebPushSubscriptionRecord[]>;
  countForUser(userId: string): Promise<number>;
  upsert(input: {
    id: string;
    userId: string;
    endpoint: string;
    p256dh: string;
    auth: string;
    userAgent: string | null;
  }): Promise<WebPushSubscriptionRecord>;
  deleteForUser(userId: string, endpoint: string): Promise<boolean>;
  deleteById(id: string): Promise<void>;
  markUsed(id: string, at?: Date): Promise<void>;
  markError(id: string, error: string): Promise<void>;
  getCooldownSeconds(userId: string): Promise<number>;
  setCooldownSeconds(userId: string, seconds: number): Promise<number>;
};

export type WebPushSender = (
  subscription: {
    endpoint: string;
    keys: { p256dh: string; auth: string };
  },
  payload: string,
) => Promise<unknown>;

export type WebPushNotifyOptions = {
  cooldownKey?: string;
  cooldownMs?: number;
};

export type WebPushNotifyResult = {
  sent: number;
  failed: number;
  pruned: number;
  throttled?: boolean;
};

export function readWebPushConfig(
  env: Record<string, string | undefined> = process.env,
): WebPushConfig {
  const publicKey = env.VAPID_PUBLIC_KEY?.trim() || null;
  const privateKey = env.VAPID_PRIVATE_KEY?.trim() || null;
  const subject = env.VAPID_SUBJECT?.trim() || DEFAULT_VAPID_SUBJECT;
  return {
    enabled: Boolean(publicKey && privateKey),
    publicKey,
    privateKey,
    subject,
  };
}

function isPrivateIpv4(host: string): boolean {
  const parts = host.split(".").map((segment) => Number.parseInt(segment, 10));
  if (
    parts.length !== 4 ||
    parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)
  ) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b !== undefined && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b !== undefined && b >= 64 && b <= 127) return true;
  if (a !== undefined && a >= 224) return true;
  return false;
}

function isPrivateIpv6(host: string): boolean {
  const lower = host.toLowerCase();
  if (lower === "::" || lower === "::1") return true;
  if (lower.startsWith("fc") || lower.startsWith("fd")) return true;
  if (
    lower.startsWith("fe8") ||
    lower.startsWith("fe9") ||
    lower.startsWith("fea") ||
    lower.startsWith("feb")
  ) {
    return true;
  }
  if (lower.startsWith("ff")) return true;
  if (lower.startsWith("::ffff:")) {
    const mapped = lower.slice("::ffff:".length);
    if (isIP(mapped) === 4) return isPrivateIpv4(mapped);
    const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(mapped);
    if (hexMatch?.[1] && hexMatch[2]) {
      const hi = Number.parseInt(hexMatch[1], 16);
      const lo = Number.parseInt(hexMatch[2], 16);
      const ipv4 = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
      return isPrivateIpv4(ipv4);
    }
    return true;
  }
  return false;
}

/** Validate that a browser push endpoint is a public HTTPS URL without credentials or private IPs. */
export function validatePushEndpoint(
  raw: string,
): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_PUSH_ENDPOINT_LENGTH) {
    return { ok: false, error: "Push endpoint is missing or too long." };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "Push endpoint must be a valid URL." };
  }
  if (parsed.protocol !== "https:") {
    return { ok: false, error: "Push endpoint must use HTTPS." };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: "Push endpoint must not include credentials." };
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return { ok: false, error: "Push endpoint host is not allowed." };
  }
  const ipVersion = isIP(host);
  if (ipVersion === 4 && isPrivateIpv4(host)) {
    return { ok: false, error: "Push endpoint must not target a private IP." };
  }
  if (ipVersion === 6 && isPrivateIpv6(host)) {
    return { ok: false, error: "Push endpoint must not target a private IP." };
  }
  return { ok: true, url: parsed.toString() };
}

const base64UrlPattern = /^[A-Za-z0-9+/=_-]+$/;

const subscribeBodySchema = z.object({
  endpoint: z.string().min(1).max(MAX_PUSH_ENDPOINT_LENGTH),
  keys: z.object({
    p256dh: z.string().min(16).max(256).regex(base64UrlPattern),
    auth: z.string().min(8).max(128).regex(base64UrlPattern),
  }),
  userAgent: z.string().max(512).optional(),
});

const deleteBodySchema = z.object({
  endpoint: z.string().min(1).max(MAX_PUSH_ENDPOINT_LENGTH),
});

const patchConfigBodySchema = z.strictObject({
  cooldownSeconds: z.number().int().min(0).max(MAX_PUSH_COOLDOWN_SECONDS),
});

export function validatePushSubscriptionInput(raw: unknown):
  | {
      ok: true;
      data: {
        endpoint: string;
        p256dh: string;
        auth: string;
        userAgent: string | null;
      };
    }
  | { ok: false; error: string } {
  const parsed = subscribeBodySchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, error: "Supply a valid push subscription." };
  }
  const endpointCheck = validatePushEndpoint(parsed.data.endpoint);
  if (!endpointCheck.ok) return endpointCheck;
  return {
    ok: true,
    data: {
      endpoint: endpointCheck.url,
      p256dh: parsed.data.keys.p256dh,
      auth: parsed.data.keys.auth,
      userAgent: parsed.data.userAgent?.trim() || null,
    },
  };
}

/**
 * Decide whether a finished or paused chat turn may trigger a browser push notification.
 * Strictly excludes background B2B handoff and subagent turns.
 */
export function shouldNotifyForTurn(
  ctx: RunContext,
  status: TerminalRunStatus,
): boolean {
  if (status !== "completed" && status !== "waiting_input") return false;
  if (!ctx.actorUserId) return false;
  if (ctx.kind === "handoff" || ctx.kind === "subagent") return false;
  if (ctx.initiator.kind === "handoff") return false;
  return true;
}

export function truncatePushPreview(
  text: string,
  maxChars = MAX_PUSH_PREVIEW_CHARS,
): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) return "";
  const chars = Array.from(normalized);
  if (chars.length <= maxChars) return normalized;
  return `${chars
    .slice(0, Math.max(1, maxChars - 1))
    .join("")
    .trimEnd()}…`;
}

export function buildTurnPushPayload(input: {
  ctx: RunContext;
  status: TerminalRunStatus;
  botName: string;
  assistantText: string;
  secret: string;
}): WebPushPayload | null {
  if (!shouldNotifyForTurn(input.ctx, input.status)) return null;
  const channelId = input.ctx.channelId ?? input.ctx.threadId;
  const icon = signBotAvatarUrl(input.ctx.agentId, input.secret);
  const badge = "/icon-192.png";
  const tag = `supabots-${channelId}`;
  const url = `/channel/${encodeURIComponent(channelId)}`;

  if (input.status === "waiting_input") {
    return {
      title: input.botName,
      body: "Needs your input",
      icon,
      badge,
      tag,
      url,
    };
  }

  const body = truncatePushPreview(input.assistantText, MAX_PUSH_PREVIEW_CHARS);
  if (!body) return null;
  return {
    title: input.botName,
    body,
    icon,
    badge,
    tag,
    url,
  };
}

export function buildActionCardPushPayload(input: {
  cardId: string;
  botId: string;
  botName: string;
  headline: string;
  summary: string;
  secret: string;
}): WebPushPayload {
  const icon = signBotAvatarUrl(input.botId, input.secret);
  const badge = "/icon-192.png";
  const body = truncatePushPreview(
    input.headline || input.summary || "New item on your Action Board",
    MAX_PUSH_PREVIEW_CHARS,
  );
  return {
    title: input.botName,
    body,
    icon,
    badge,
    tag: `supabots-card-${input.cardId}`,
    url: `/board?card=${encodeURIComponent(input.cardId)}`,
  };
}

export function createWebPushStore(database: Database): WebPushStore {
  return {
    async listForUser(userId) {
      return database
        .select()
        .from(webPushSubscriptions)
        .where(eq(webPushSubscriptions.userId, userId));
    },
    async countForUser(userId) {
      const [row] = await database
        .select({ value: count() })
        .from(webPushSubscriptions)
        .where(eq(webPushSubscriptions.userId, userId));
      return Number(row?.value ?? 0);
    },
    async upsert(input) {
      const [row] = await database
        .insert(webPushSubscriptions)
        .values({
          id: input.id,
          userId: input.userId,
          endpoint: input.endpoint,
          p256dh: input.p256dh,
          auth: input.auth,
          userAgent: input.userAgent,
          lastError: null,
        })
        .onConflictDoUpdate({
          target: webPushSubscriptions.endpoint,
          set: {
            userId: input.userId,
            p256dh: input.p256dh,
            auth: input.auth,
            userAgent: input.userAgent,
            lastError: null,
          },
        })
        .returning();
      if (!row) {
        throw new Error("Failed to upsert web push subscription.");
      }
      return row;
    },
    async deleteForUser(userId, endpoint) {
      const deleted = await database
        .delete(webPushSubscriptions)
        .where(
          and(
            eq(webPushSubscriptions.userId, userId),
            eq(webPushSubscriptions.endpoint, endpoint),
          ),
        )
        .returning({ id: webPushSubscriptions.id });
      return deleted.length > 0;
    },
    async deleteById(id) {
      await database
        .delete(webPushSubscriptions)
        .where(eq(webPushSubscriptions.id, id));
    },
    async markUsed(id, at = new Date()) {
      await database
        .update(webPushSubscriptions)
        .set({ lastUsedAt: at, lastError: null })
        .where(eq(webPushSubscriptions.id, id));
    },
    async markError(id, error) {
      await database
        .update(webPushSubscriptions)
        .set({ lastError: error.slice(0, 500) })
        .where(eq(webPushSubscriptions.id, id));
    },
    async getCooldownSeconds(userId) {
      const [row] = await database
        .select({
          cooldown: sql<unknown>`${users.preferences}->'webPushCooldownSeconds'`,
        })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);
      return normalizePushCooldownSeconds(row?.cooldown);
    },
    async setCooldownSeconds(userId, seconds) {
      const next = normalizePushCooldownSeconds(seconds);
      await database
        .update(users)
        .set({
          preferences: sql`coalesce(${users.preferences}, '{}'::jsonb) || ${JSON.stringify({ webPushCooldownSeconds: next })}::text::jsonb`,
          updatedAt: new Date(),
        })
        .where(eq(users.id, userId));
      return next;
    },
  };
}

function errorStatusCode(error: unknown): number | null {
  if (error && typeof error === "object" && "statusCode" in error) {
    const code = (error as { statusCode?: unknown }).statusCode;
    return typeof code === "number" ? code : null;
  }
  return null;
}

export function createWebPushService(deps: {
  config: WebPushConfig;
  store: WebPushStore;
  avatarSecret: string;
  sender?: WebPushSender;
  now?: () => number;
}) {
  const { config, store, avatarSecret } = deps;
  const now = deps.now ?? Date.now;
  const lastSentByKey = new Map<string, number>();
  let sender: WebPushSender | null = deps.sender ?? null;

  const pruneCooldownMap = (ts: number) => {
    const maxAgeMs = MAX_PUSH_COOLDOWN_SECONDS * 1000;
    for (const [entryKey, entryTs] of lastSentByKey) {
      if (ts - entryTs >= maxAgeMs) {
        lastSentByKey.delete(entryKey);
      }
    }
    while (lastSentByKey.size >= MAX_COOLDOWN_ENTRIES) {
      const oldestKey = lastSentByKey.keys().next().value;
      if (oldestKey === undefined) break;
      lastSentByKey.delete(oldestKey);
    }
  };

  if (config.enabled && !sender && config.publicKey && config.privateKey) {
    setVapidDetails(config.subject, config.publicKey, config.privateKey);
    sender = (subscription, payload) =>
      sendNotification(subscription, payload, { TTL: 86_400 });
  }

  return {
    enabled: config.enabled,
    publicKey: config.enabled ? config.publicKey : null,
    countForUser: (userId: string) => store.countForUser(userId),
    getCooldownSeconds: (userId: string) => store.getCooldownSeconds(userId),
    setCooldownSeconds: (userId: string, seconds: number) =>
      store.setCooldownSeconds(userId, seconds),
    upsertSubscription: (
      userId: string,
      input: {
        endpoint: string;
        p256dh: string;
        auth: string;
        userAgent: string | null;
      },
    ) =>
      store.upsert({
        id: randomUUID(),
        userId,
        ...input,
      }),
    deleteSubscription: (userId: string, endpoint: string) =>
      store.deleteForUser(userId, endpoint),
    async notifyUser(
      userId: string,
      payload: WebPushPayload,
      options?: WebPushNotifyOptions,
    ): Promise<WebPushNotifyResult> {
      if (!config.enabled || !sender) {
        return { sent: 0, failed: 0, pruned: 0 };
      }
      const cooldownKey = options?.cooldownKey
        ? `${userId}:${options.cooldownKey}`
        : null;
      const cooldownMs = options?.cooldownMs ?? 0;
      if (cooldownKey && cooldownMs > 0) {
        const lastSent = lastSentByKey.get(cooldownKey);
        if (lastSent !== undefined && now() - lastSent < cooldownMs) {
          return { sent: 0, failed: 0, pruned: 0, throttled: true };
        }
      }
      const subscriptions = await store.listForUser(userId);
      if (subscriptions.length === 0) {
        return { sent: 0, failed: 0, pruned: 0 };
      }
      const serialized = JSON.stringify(payload);
      let sent = 0;
      let failed = 0;
      let pruned = 0;

      for (const sub of subscriptions) {
        try {
          await sender(
            {
              endpoint: sub.endpoint,
              keys: { p256dh: sub.p256dh, auth: sub.auth },
            },
            serialized,
          );
          await store.markUsed(sub.id);
          sent += 1;
        } catch (error) {
          const status = errorStatusCode(error);
          if (status === 404 || status === 410) {
            await store.deleteById(sub.id);
            pruned += 1;
          } else {
            const message =
              error instanceof Error ? error.message : String(error);
            await store.markError(sub.id, message.slice(0, 500));
            failed += 1;
          }
        }
      }

      if (sent > 0 && cooldownKey) {
        const ts = now();
        if (lastSentByKey.size > MAX_COOLDOWN_ENTRIES) {
          pruneCooldownMap(ts);
        }
        lastSentByKey.delete(cooldownKey);
        lastSentByKey.set(cooldownKey, ts);
      }

      return { sent, failed, pruned };
    },
    async sendTestNotification(
      userId: string,
      firstBot?: { id: string; name: string } | null,
    ): Promise<WebPushNotifyResult> {
      const icon = firstBot
        ? signBotAvatarUrl(firstBot.id, avatarSecret)
        : "/icon-192.png";
      return this.notifyUser(userId, {
        title: firstBot?.name ?? "Supabots",
        body: "Push notifications are working on this device.",
        icon,
        badge: "/icon-192.png",
        tag: "supabots-test",
        url: "/settings/notifications",
      });
    },
  };
}

export type WebPushService = ReturnType<typeof createWebPushService>;

export function createWebPushRoutes(deps: {
  service: WebPushService;
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  findFirstBot?: (
    actor: AppVariables["actor"],
  ) => Promise<{ id: string; name: string } | null>;
  getCooldownSeconds?: (userId: string) => Promise<number>;
  setCooldownSeconds?: (userId: string, seconds: number) => Promise<number>;
}) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.use("*", deps.requireUser, bodyLimit({ maxSize: 32 * 1024 }));

  routes.get("/config", async (c) => {
    const subscriptionCount = await deps.service.countForUser(c.var.actor.id);
    const rawCooldown = deps.getCooldownSeconds
      ? await deps.getCooldownSeconds(c.var.actor.id)
      : await deps.service.getCooldownSeconds(c.var.actor.id);
    return c.json({
      enabled: deps.service.enabled,
      publicKey: deps.service.publicKey,
      subscriptionCount,
      cooldownSeconds: normalizePushCooldownSeconds(rawCooldown),
    });
  });

  routes.patch("/config", async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = patchConfigBodySchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        {
          error: `Cooldown must be a whole number of seconds between 0 and ${MAX_PUSH_COOLDOWN_SECONDS}.`,
        },
        400,
      );
    }
    const cooldownSeconds = deps.setCooldownSeconds
      ? await deps.setCooldownSeconds(
          c.var.actor.id,
          parsed.data.cooldownSeconds,
        )
      : await deps.service.setCooldownSeconds(
          c.var.actor.id,
          parsed.data.cooldownSeconds,
        );
    return c.json({
      cooldownSeconds: normalizePushCooldownSeconds(cooldownSeconds),
    });
  });

  routes.post("/subscriptions", async (c) => {
    const body = await c.req.json().catch(() => null);
    const validated = validatePushSubscriptionInput(body);
    if (!validated.ok) {
      return c.json({ error: validated.error }, 400);
    }
    const userAgent =
      validated.data.userAgent ??
      c.req.header("user-agent")?.slice(0, 512) ??
      null;
    const saved = await deps.service.upsertSubscription(c.var.actor.id, {
      ...validated.data,
      userAgent,
    });
    return c.json({ ok: true, id: saved.id }, 201);
  });

  routes.delete("/subscriptions", async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = deleteBodySchema.safeParse(
      body ?? { endpoint: c.req.query("endpoint") ?? "" },
    );
    if (!parsed.success) {
      return c.json({ error: "Supply a valid push endpoint." }, 400);
    }
    const deleted = await deps.service.deleteSubscription(
      c.var.actor.id,
      parsed.data.endpoint.trim(),
    );
    return c.json({ ok: true, deleted });
  });

  routes.post("/test", async (c) => {
    if (!deps.service.enabled) {
      return c.json({ sent: 0, failed: 0, pruned: 0, enabled: false }, 200);
    }
    const firstBot = deps.findFirstBot
      ? await deps.findFirstBot(c.var.actor).catch(() => null)
      : null;
    const result = await deps.service.sendTestNotification(
      c.var.actor.id,
      firstBot,
    );
    return c.json(result);
  });

  return routes;
}
