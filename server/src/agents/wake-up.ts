import { randomUUID } from "node:crypto";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import type { TurnRunner } from "@openbot/toolkit/turn-types";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import {
  type AuditInitiator,
  type AuditStore,
  recordAuditEvent,
} from "../audit";
import type { AgentChannel } from "../channels/routes";
import type { Database } from "../db/client";
import { workItems } from "../db/schema/work";
import {
  buildWakeUpGrantedTools,
  WAKE_UP_MAX_DELAY_MS,
  WAKE_UP_MAX_PENDING,
  WAKE_UP_MIN_DELAY_MS,
} from "../tools/bots/wake_up.tool";
import type { WorkQueue } from "../work/queue";
import { BotPausedError } from "./lifecycle";
import type { AgentActor } from "./profile-types";

export const WAKE_UP_KIND = "bot.wakeup";
export { WAKE_UP_MAX_DELAY_MS, WAKE_UP_MAX_PENDING, WAKE_UP_MIN_DELAY_MS };
export const WAKE_UP_MAX_PER_DAY = 20;

export type WakeUpPayload = {
  ownerUserId: string;
  agentId: string;
  reason: string;
  instruction?: string;
  channelId?: string;
  dueAt: string;
  scheduledAt: string;
  outcome?: {
    status: "succeeded" | "failed" | "waiting" | "skipped" | "cancelled";
    at: string;
    detail?: string;
  };
};

export type WakeUpRecord = WakeUpPayload & {
  id: string;
  state: "scheduled" | "running" | "done";
};

export class WakeUpRefusedError extends Error {
  override name = "WakeUpRefusedError";
}

function parseWakeUpPayload(raw: unknown): WakeUpPayload | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const p = raw as Record<string, unknown>;
  const s = (k: string) => (typeof p[k] === "string" ? p[k] : undefined);
  const [ownerUserId, agentId] = [s("ownerUserId"), s("agentId")];
  if (!ownerUserId || !agentId) return null;
  return {
    ownerUserId,
    agentId,
    reason: s("reason") ?? "",
    ...(s("instruction") ? { instruction: s("instruction") } : {}),
    ...(s("channelId") ? { channelId: s("channelId") } : {}),
    dueAt: s("dueAt") ?? "",
    scheduledAt: s("scheduledAt") ?? "",
    ...(p.outcome && typeof p.outcome === "object"
      ? { outcome: p.outcome as WakeUpPayload["outcome"] }
      : {}),
  };
}

const owned = (u: string, a: string) =>
  and(
    eq(workItems.kind, WAKE_UP_KIND),
    sql`${workItems.payload}->>'ownerUserId' = ${u}`,
    sql`${workItems.payload}->>'agentId' = ${a}`,
  );

const toRecord = (row: typeof workItems.$inferSelect): WakeUpRecord => ({
  ...(row.payload as WakeUpPayload),
  id: row.key,
  state: row.finishedAt
    ? "done"
    : row.claimedBy !== null &&
        row.leaseUntil !== null &&
        row.leaseUntil.getTime() > Date.now()
      ? "running"
      : "scheduled",
});

export type WakeUpStore = ReturnType<typeof createWakeUpStore>;

export function createWakeUpStore(
  database: Database,
  options: { auditStore?: AuditStore; now?: () => Date } = {},
) {
  const now = options.now ?? (() => new Date());

  const audit = async (
    eventType: "bot.follow_up_scheduled" | "bot.follow_up_cancelled",
    p: WakeUpPayload & { id: string },
    initiator?: AuditInitiator,
  ) => {
    if (!options.auditStore) return;
    await recordAuditEvent(options.auditStore, {
      eventType,
      targetType: "agent",
      targetId: p.agentId,
      actorUserId: p.ownerUserId,
      ...(initiator ? { initiator } : {}),
      payload: {
        bot: p.agentId,
        followUp: p.id,
        reason: p.reason.slice(0, 500),
        dueAt: p.dueAt,
      },
    }).catch((error) =>
      console.error(
        JSON.stringify({
          type: "follow-up-audit-write-failed",
          eventType,
          error: String(error),
        }),
      ),
    );
  };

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
      const id = `wake:${JSON.stringify([input.ownerUserId, input.agentId])}:${randomUUID()}`;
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
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtext(${`${WAKE_UP_KIND}:${input.ownerUserId}:${input.agentId}`}))`,
        );
        const [counts] = await tx
          .select({
            pending: sql<number>`count(*) filter (where ${workItems.finishedAt} is null)::int`,
            today: sql<number>`count(*) filter (where ${workItems.createdAt} > now() - interval '1 day')::int`,
          })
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
        await tx
          .insert(workItems)
          .values({ kind: WAKE_UP_KIND, key: id, runAt: input.dueAt, payload });
      });
      await audit(
        "bot.follow_up_scheduled",
        { ...payload, id },
        input.initiator,
      );
      return { ...payload, id, state: "scheduled" };
    },

    list: (ownerUserId: string, agentId: string) =>
      database
        .select()
        .from(workItems)
        .where(owned(ownerUserId, agentId))
        .orderBy(asc(workItems.runAt))
        .limit(100)
        .then((rows) => rows.map(toRecord)),

    async cancel(
      ownerUserId: string,
      agentId: string,
      id: string,
      initiator?: AuditInitiator,
    ): Promise<boolean> {
      const [row] = await database
        .select()
        .from(workItems)
        .where(and(owned(ownerUserId, agentId), eq(workItems.key, id)))
        .limit(1);
      if (!row || row.finishedAt) return false;
      const payload = row.payload as WakeUpPayload;
      const [updated] = await database
        .update(workItems)
        .set({
          finishedAt: sql`now()`,
          claimedBy: null,
          leaseUntil: null,
          lastError: "Cancelled",
          payload: {
            ...payload,
            outcome: { status: "cancelled", at: now().toISOString() },
          },
          updatedAt: sql`now()`,
        })
        .where(
          and(
            owned(ownerUserId, agentId),
            eq(workItems.key, id),
            isNull(workItems.finishedAt),
          ),
        )
        .returning({ key: workItems.key });
      if (!updated) return false;
      await audit("bot.follow_up_cancelled", { ...payload, id }, initiator);
      return true;
    },

    cancelAll: (ownerUserId: string, agentId: string) =>
      database
        .update(workItems)
        .set({
          finishedAt: sql`now()`,
          claimedBy: null,
          leaseUntil: null,
          lastError: "Cancelled by reset",
          updatedAt: sql`now()`,
        })
        .where(and(owned(ownerUserId, agentId), isNull(workItems.finishedAt)))
        .returning({ key: workItems.key })
        .then((rows) => rows.length),

    async settle(id: string, outcome: NonNullable<WakeUpPayload["outcome"]>) {
      await database
        .update(workItems)
        .set({
          payload: sql`${workItems.payload} || ${JSON.stringify({ outcome })}::jsonb`,
          updatedAt: sql`now()`,
        })
        .where(and(eq(workItems.kind, WAKE_UP_KIND), eq(workItems.key, id)));
    },
  };
}

export const wakeUpTools = (options: {
  store: WakeUpStore;
  ownerUserId: string;
  agentId: string;
  initiator?: AuditInitiator;
  now?: () => Date;
}): GrantedTool[] => buildWakeUpGrantedTools(options);

export function wakeUpInstruction(payload: WakeUpPayload): string {
  return [
    `You scheduled this follow-up for yourself on ${payload.scheduledAt}. Your reason: ${payload.reason}`,
    ...(payload.instruction
      ? [`What you meant to do: ${payload.instruction}`]
      : []),
    "Pick it up now. Tell the person what you found or did, in a sentence or two.",
  ].join("\n");
}

export type WakeUpTurn = (input: {
  telemetry?: Parameters<TurnRunner>[0]["telemetry"];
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
      activity: { text: string; agentId: string | null; at: Date },
      source?: { id: string },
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
      const claimed = await queue.claim({
        kind: WAKE_UP_KIND,
        owner,
        leaseMs,
        limit: 1,
        maxAttempts: 1,
      });
      for (const item of claimed) {
        const payload = parseWakeUpPayload(item.payload);
        const finish = async (
          status: NonNullable<WakeUpPayload["outcome"]>["status"],
          detail?: string,
        ) => {
          await store.settle(item.key, {
            status,
            at: new Date().toISOString(),
            ...(detail ? { detail: detail.slice(0, 500) } : {}),
          });
          await queue.finish({ kind: WAKE_UP_KIND, key: item.key, owner });
        };
        const record = (
          actor: AgentActor,
          channelId: string,
          agentId: string,
          text: string,
          id: string,
        ) =>
          channels.recordActivity(
            actor,
            channelId,
            { text, agentId, at: new Date() },
            { id },
          );
        try {
          if (!payload) {
            await finish("skipped", "not a follow-up");
            report.skipped.push(item.key);
            continue;
          }
          const actor = await actorFor(payload.ownerUserId);
          const ch =
            (payload.channelId
              ? await channels.get(actor, payload.channelId)
              : null) ?? (await channels.direct(actor, payload.agentId));
          const id = `follow-up:${item.key}`;
          try {
            const { replyText } = await runTurn({
              ownerUserId: payload.ownerUserId,
              routineId: id,
              telemetry: {
                trigger: "followup",
                rootTaskId: id,
                attempt: item.attempts,
              },
              agentId: payload.agentId,
              threadId: ch.threadId,
              instruction: wakeUpInstruction(payload),
              initiator: { kind: "routine", id },
            });
            await record(actor, ch.id, payload.agentId, replyText, id);
            await finish("succeeded");
            report.ran.push(item.key);
            await notify?.(
              {
                ownerUserId: payload.ownerUserId,
                channelId: ch.id,
                agentId: payload.agentId,
                threadId: ch.threadId,
              },
              { id, text: replyText, kind: "reply" },
            ).catch((e: unknown) =>
              console.warn("Could not notify about a follow-up.", e),
            );
          } catch (error) {
            if (error instanceof BotPausedError) {
              await finish("skipped", error.message);
              report.skipped.push(item.key);
            } else if (error instanceof HeadlessToolSuspension) {
              await record(
                actor,
                ch.id,
                payload.agentId,
                error.message,
                id,
              ).catch(() => {});
              await finish("waiting", error.message);
              report.ran.push(item.key);
            } else {
              await finish(
                "failed",
                error instanceof Error ? error.message : String(error),
              );
              report.skipped.push(item.key);
            }
          }
        } catch (error) {
          await finish(
            "failed",
            error instanceof Error ? error.message : String(error),
          ).catch(() => {});
          report.skipped.push(item.key);
        }
      }
      return report;
    },
    reap: () =>
      queue.purge({
        kind: WAKE_UP_KIND,
        olderThanMs: 7 * 24 * 60 * 60_000,
        maxAttempts: 1,
      }),
  };
}
