import { randomUUID } from "node:crypto";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { AuditInitiator, AuditStore } from "../audit";
import { recordAuditEvent } from "../audit";
import type { AgentChannel } from "../channels/routes";
import type { Database } from "../db/client";
import { workItems } from "../db/schema/work";
import { REFUSAL_MARKER } from "../plugins/tools";
import type { WorkQueue } from "../work/queue";
import { BotPausedError } from "./lifecycle";
import type { AgentActor } from "./profile-types";

export const WAKE_UP_KIND = "bot.wakeup";
export const WAKE_UP_MIN_DELAY_MS = 60_000;
export const WAKE_UP_MAX_DELAY_MS = 7 * 24 * 60 * 60_000;
export const WAKE_UP_MAX_PENDING = 5;
export const WAKE_UP_MAX_PER_DAY = 20;

export type WakeUpOutcome = {
  status: "succeeded" | "failed" | "waiting" | "skipped" | "cancelled";
  at: string;
  detail?: string;
};
export type WakeUpPayload = {
  ownerUserId: string;
  agentId: string;
  reason: string;
  instruction?: string;
  channelId?: string;
  dueAt: string;
  scheduledAt: string;
  outcome?: WakeUpOutcome;
};
export type WakeUpRecord = WakeUpPayload & {
  id: string;
  state: "scheduled" | "running" | "done";
};
export class WakeUpRefusedError extends Error {
  override name = "WakeUpRefusedError";
}

const minM = WAKE_UP_MIN_DELAY_MS / 60_000;
const maxM = WAKE_UP_MAX_DELAY_MS / 60_000;
const scheduleSchema = z
  .object({
    reason: z.string().trim().min(1).max(500),
    in_minutes: z.number().int().min(minM).max(maxM).optional(),
    at: z.string().datetime({ offset: true }).optional(),
    instruction: z.string().trim().max(2000).optional(),
  })
  .strict()
  .refine((v) => (v.in_minutes === undefined) !== (v.at === undefined), {
    message: "Give exactly one of in_minutes or at.",
  });

const keyPrefix = (u: string, a: string) => `wake:${JSON.stringify([u, a])}:`;
const owned = (u: string, a: string) =>
  and(
    eq(workItems.kind, WAKE_UP_KIND),
    sql`${workItems.payload}->>'ownerUserId' = ${u}`,
    sql`${workItems.payload}->>'agentId' = ${a}`,
  );

function parseWakeUpPayload(raw: unknown): WakeUpPayload | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.ownerUserId !== "string" || typeof r.agentId !== "string")
    return null;
  return {
    ownerUserId: r.ownerUserId,
    agentId: r.agentId,
    reason: typeof r.reason === "string" ? r.reason : "",
    dueAt: typeof r.dueAt === "string" ? r.dueAt : "",
    scheduledAt: typeof r.scheduledAt === "string" ? r.scheduledAt : "",
    ...(typeof r.instruction === "string"
      ? { instruction: r.instruction }
      : {}),
    ...(typeof r.channelId === "string" ? { channelId: r.channelId } : {}),
  };
}

function toRecord(row: typeof workItems.$inferSelect): WakeUpRecord {
  const payload = row.payload as WakeUpPayload;
  const live = !row.finishedAt && row.claimedBy !== null;
  const running =
    live && row.leaseUntil !== null && row.leaseUntil.getTime() > Date.now();
  const state = row.finishedAt ? "done" : running ? "running" : "scheduled";
  return { ...payload, id: row.key, state };
}

export type WakeUpStore = ReturnType<typeof createWakeUpStore>;

export function createWakeUpStore(
  database: Database,
  options: { auditStore?: AuditStore; now?: () => Date } = {},
) {
  const now = options.now ?? (() => new Date());
  async function audit(
    eventType: "bot.follow_up_scheduled" | "bot.follow_up_cancelled",
    p: WakeUpPayload & { id: string },
    initiator?: AuditInitiator,
  ) {
    if (!options.auditStore) return;
    try {
      const payload = {
        bot: p.agentId,
        followUp: p.id,
        reason: p.reason.slice(0, 500),
        dueAt: p.dueAt,
      };
      await recordAuditEvent(options.auditStore, {
        eventType,
        targetType: "agent",
        targetId: p.agentId,
        actorUserId: p.ownerUserId,
        ...(initiator ? { initiator } : {}),
        payload,
      });
    } catch (error) {
      const log = {
        type: "follow-up-audit-write-failed",
        eventType,
        error: String(error),
      };
      console.error(JSON.stringify(log));
    }
  }

  return {
    async schedule(input: {
      ownerUserId: string;
      agentId: string;
      reason: string;
      dueAt: Date;
      instruction?: string;
      channelId?: string;
      initiator?: AuditInitiator;
    }): Promise<WakeUpRecord> {
      const delay = input.dueAt.getTime() - now().getTime();
      if (!Number.isFinite(delay) || delay < WAKE_UP_MIN_DELAY_MS - 1_000)
        throw new WakeUpRefusedError(
          "A follow-up has to be at least a minute away.",
        );
      if (delay > WAKE_UP_MAX_DELAY_MS)
        throw new WakeUpRefusedError(
          "A follow-up can be at most seven days away.",
        );
      const id = `${keyPrefix(input.ownerUserId, input.agentId)}${randomUUID()}`;
      const payload: WakeUpPayload = {
        ownerUserId: input.ownerUserId,
        agentId: input.agentId,
        reason: input.reason,
        ...(input.instruction ? { instruction: input.instruction } : {}),
        ...(input.channelId ? { channelId: input.channelId } : {}),
        dueAt: input.dueAt.toISOString(),
        scheduledAt: now().toISOString(),
      };
      await database.transaction(async (tx) => {
        const lk = `${WAKE_UP_KIND}:${input.ownerUserId}:${input.agentId}`;
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${lk}))`);
        const cols = {
          pending: sql<number>`count(*) filter (where ${workItems.finishedAt} is null)::int`,
          today: sql<number>`count(*) filter (where ${workItems.createdAt} > now() - interval '1 day')::int`,
        };
        const [counts] = await tx
          .select(cols)
          .from(workItems)
          .where(owned(input.ownerUserId, input.agentId));
        if ((counts?.pending ?? 0) >= WAKE_UP_MAX_PENDING)
          throw new WakeUpRefusedError(
            `This Bot already has ${WAKE_UP_MAX_PENDING} follow-ups waiting. Cancel one first.`,
          );
        if ((counts?.today ?? 0) >= WAKE_UP_MAX_PER_DAY)
          throw new WakeUpRefusedError(
            `This Bot has scheduled ${WAKE_UP_MAX_PER_DAY} follow-ups today, which is the most it may.`,
          );
        const row = {
          kind: WAKE_UP_KIND,
          key: id,
          runAt: input.dueAt,
          payload,
        };
        await tx.insert(workItems).values(row);
      });
      await audit(
        "bot.follow_up_scheduled",
        { ...payload, id },
        input.initiator,
      );
      return { ...payload, id, state: "scheduled" };
    },
    async list(u: string, a: string): Promise<WakeUpRecord[]> {
      const q = database.select().from(workItems).where(owned(u, a));
      return (await q.orderBy(asc(workItems.runAt)).limit(100)).map(toRecord);
    },
    async cancel(
      u: string,
      a: string,
      id: string,
      init?: AuditInitiator,
    ): Promise<boolean> {
      const cond = and(owned(u, a), eq(workItems.key, id));
      const [row] = await database
        .select()
        .from(workItems)
        .where(cond)
        .limit(1);
      if (!row || row.finishedAt) return false;
      const payload = row.payload as WakeUpPayload;
      const outcome: WakeUpOutcome = {
        status: "cancelled",
        at: now().toISOString(),
      };
      const patch = {
        finishedAt: sql`now()`,
        claimedBy: null,
        leaseUntil: null,
        lastError: "Cancelled",
        payload: { ...payload, outcome },
        updatedAt: sql`now()`,
      };
      const w = and(cond, isNull(workItems.finishedAt));
      const [upd] = await database
        .update(workItems)
        .set(patch)
        .where(w)
        .returning({ key: workItems.key });
      if (!upd) return false;
      await audit("bot.follow_up_cancelled", { ...payload, id }, init);
      return true;
    },
    cancelAll: async (u: string, a: string) => {
      const patch = {
        finishedAt: sql`now()`,
        claimedBy: null,
        leaseUntil: null,
        lastError: "Cancelled by reset",
        updatedAt: sql`now()`,
      };
      const w = and(owned(u, a), isNull(workItems.finishedAt));
      return (
        await database
          .update(workItems)
          .set(patch)
          .where(w)
          .returning({ key: workItems.key })
      ).length;
    },
    settle: async (id: string, outcome: WakeUpOutcome) => {
      const patch = {
        payload: sql`${workItems.payload} || ${JSON.stringify({ outcome })}::jsonb`,
        updatedAt: sql`now()`,
      };
      const w = and(eq(workItems.kind, WAKE_UP_KIND), eq(workItems.key, id));
      await database.update(workItems).set(patch).where(w);
    },
  };
}

export const wakeUpTools = (options: {
  store: WakeUpStore;
  ownerUserId: string;
  agentId: string;
  initiator?: AuditInitiator;
  now?: () => Date;
}): GrantedTool[] => {
  const { store, ownerUserId, agentId, initiator } = options;
  const now = options.now ?? (() => new Date());
  const make = <T>(
    name: string,
    description: string,
    parameters: z.ZodType<T>,
    run: (v: T) => Promise<unknown>,
  ): GrantedTool => ({
    name,
    ref: `lifecycle/${name}`,
    description,
    parameters,
    async execute(args) {
      const value = parameters.safeParse(args);
      if (!value.success) {
        const msg =
          value.error.issues[0]?.message ?? "Invalid follow-up arguments.";
        return `${REFUSAL_MARKER} ${msg}`;
      }
      try {
        return JSON.stringify(await run(value.data));
      } catch (error) {
        if (error instanceof WakeUpRefusedError)
          return `${REFUSAL_MARKER} ${error.message}`;
        throw error;
      }
    },
  });
  return [
    make(
      "schedule_follow_up",
      `Wake yourself up later to continue this work without the person asking: once, at one moment between 1 minute and 7 days from now. Give the reason (shown to the person) and either in_minutes or an ISO-8601 time in at. At most ${WAKE_UP_MAX_PENDING} may be waiting at once. Use it when something needs checking again later, not to repeat on a schedule (that is a routine).`,
      scheduleSchema,
      async (v) => {
        const ms = now().getTime() + (v.in_minutes ?? 0) * 60_000;
        const dueAt = v.at !== undefined ? new Date(v.at) : new Date(ms);
        const rec = await store.schedule({
          ownerUserId,
          agentId,
          reason: v.reason,
          dueAt,
          ...(v.instruction ? { instruction: v.instruction } : {}),
          ...(initiator ? { initiator } : {}),
        });
        return { scheduled: rec.id, dueAt: rec.dueAt };
      },
    ),
    make(
      "list_follow_ups",
      "List the follow-ups you have scheduled for yourself with this person.",
      z.object({}).strict(),
      async () =>
        (await store.list(ownerUserId, agentId))
          .filter((r) => r.state !== "done")
          .map(({ id, reason, dueAt, state }) => ({
            id,
            reason,
            dueAt,
            state,
          })),
    ),
    make(
      "cancel_follow_up",
      "Cancel a follow-up you scheduled that has not started yet.",
      z.object({ id: z.string().min(1).max(400) }).strict(),
      async ({ id }) => ({
        cancelled: await store.cancel(ownerUserId, agentId, id, initiator),
      }),
    ),
  ];
};

export function wakeUpInstruction(p: WakeUpPayload): string {
  const lines = [
    `You scheduled this follow-up for yourself on ${p.scheduledAt}. Your reason: ${p.reason}`,
  ];
  if (p.instruction) lines.push(`What you meant to do: ${p.instruction}`);
  lines.push(
    "Pick it up now. Tell the person what you found or did, in a sentence or two.",
  );
  return lines.join("\n");
}

export type WakeUpTurn = (input: {
  telemetry?: Parameters<
    import("@openbot/toolkit/turn-types").TurnRunner
  >[0]["telemetry"];
  ownerUserId: string;
  routineId: string;
  agentId: string;
  threadId: string;
  instruction: string;
  initiator: AuditInitiator;
}) => Promise<{ replyText: string }>;

export function createWakeUpRunner(options: {
  queue: Pick<WorkQueue, "claim" | "finish" | "purge">;
  store: WakeUpStore;
  owner: string;
  actorFor: (ownerUserId: string) => Promise<AgentActor>;
  channels: {
    get(actor: AgentActor, channelId: string): Promise<AgentChannel | null>;
    direct(actor: AgentActor, agentId: string): Promise<AgentChannel>;
    recordActivity(
      actor: AgentActor,
      channelId: string,
      a: { text: string; agentId: string | null; at: Date },
      src?: { id: string },
    ): Promise<void>;
  };
  runTurn: WakeUpTurn;
  notify?: (
    scope: {
      ownerUserId: string;
      channelId: string;
      agentId: string;
      threadId: string;
    },
    input: { id: string; text: string; kind: "reply" },
  ) => Promise<void>;
  leaseMs?: number;
}) {
  const { queue, store, owner, actorFor, channels, runTurn, notify } = options;
  const leaseMs = options.leaseMs ?? 15 * 60_000;
  return {
    async sweep(): Promise<{ ran: string[]; skipped: string[] }> {
      const report = { ran: [] as string[], skipped: [] as string[] };
      const claim = {
        kind: WAKE_UP_KIND,
        owner,
        leaseMs,
        limit: 1,
        maxAttempts: 1,
      };
      for (const item of await queue.claim(claim)) {
        const p = parseWakeUpPayload(item.payload);
        const done = async (
          status: WakeUpOutcome["status"],
          detail?: string,
        ) => {
          const out = {
            status,
            at: new Date().toISOString(),
            ...(detail ? { detail: detail.slice(0, 500) } : {}),
          };
          await store.settle(item.key, out);
          await queue.finish({ kind: WAKE_UP_KIND, key: item.key, owner });
        };
        try {
          if (!p?.ownerUserId || !p.agentId) {
            await done("skipped", "not a follow-up");
            report.skipped.push(item.key);
            continue;
          }
          const actor = await actorFor(p.ownerUserId);
          const got = p.channelId
            ? await channels.get(actor, p.channelId)
            : null;
          const ch = got ?? (await channels.direct(actor, p.agentId));
          const fid = `follow-up:${item.key}`;
          const rec = (text: string) =>
            channels.recordActivity(
              actor,
              ch.id,
              { text, agentId: p.agentId, at: new Date() },
              { id: fid },
            );
          try {
            const { replyText } = await runTurn({
              ownerUserId: p.ownerUserId,
              routineId: fid,
              telemetry: {
                trigger: "followup",
                rootTaskId: fid,
                attempt: item.attempts,
              },
              agentId: p.agentId,
              threadId: ch.threadId,
              instruction: wakeUpInstruction(p),
              initiator: { kind: "routine", id: fid },
            });
            await rec(replyText);
            await done("succeeded");
            report.ran.push(item.key);
            const scope = {
              ownerUserId: p.ownerUserId,
              channelId: ch.id,
              agentId: p.agentId,
              threadId: ch.threadId,
            };
            const msg = { id: fid, text: replyText, kind: "reply" as const };
            await notify?.(scope, msg).catch((e: unknown) =>
              console.warn("Could not notify about a follow-up.", e),
            );
          } catch (error) {
            if (error instanceof BotPausedError) {
              await done("skipped", error.message);
              report.skipped.push(item.key);
            } else if (error instanceof HeadlessToolSuspension) {
              await rec(error.message).catch(() => {});
              await done("waiting", error.message);
              report.ran.push(item.key);
            } else {
              const msg =
                error instanceof Error ? error.message : String(error);
              await done("failed", msg);
              report.skipped.push(item.key);
            }
          }
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          await done("failed", msg).catch(() => {});
          report.skipped.push(item.key);
        }
      }
      return report;
    },
    reap: () =>
      queue.purge({
        kind: WAKE_UP_KIND,
        olderThanMs: WAKE_UP_MAX_DELAY_MS,
        maxAttempts: 1,
      }),
  };
}
