/** Run-ledger persistence (`proactive_runs`) and retention pruning for proactive check-ins. */
import { and, desc, eq, gte, inArray, isNull, lte, ne, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import {
  proactivePings,
  proactiveRuns,
  proactiveSuggestions,
} from "../db/schema/proactive";
import { workItems } from "../db/schema/work";
import { lockDefaults } from "../memory/defaults";
import type {
  ProactiveRunOutcome,
  ProactiveRunTrigger,
  ProactiveSkipReason,
} from "./contracts";
import { violatesConstraint } from "./store-suggestions";
import type { ProactiveSetting } from "./types";
import type { LastCheckIn } from "./window";

/** Work queue kind for scheduled and Run-now check-ins. */
export const PROACTIVE_RUN_KIND = "proactive.run";
/** Error recorded when a check-in stays running past its lease. */
export const STOPPED_BEFORE_FINISHING =
  "This check-in stopped before it finished.";
/** Retention window in days for finished check-in runs and superseded pings. */
export const PROACTIVE_LEDGER_DAYS = 30;

const UNREACHED = "unreached:";
const UNREACHED_KEPT = 5;
const PRUNE_BATCH = 5_000;
const PRUNE_BATCHES = 20;

/** Encodes unreachable app titles into the run ledger's `error` column. */
export function unreachedError(apps: readonly string[]): string {
  return `${UNREACHED}${JSON.stringify(
    apps.slice(0, UNREACHED_KEPT).map((app) => app.slice(0, 80)),
  )}`;
}

/** Decodes unreachable app titles from a run's `error`, or null for other errors. */
export function unreachedApps(error: string | null): string[] | null {
  if (!error?.startsWith(UNREACHED)) return null;
  try {
    const apps: unknown = JSON.parse(error.slice(UNREACHED.length));
    return Array.isArray(apps) &&
      apps.length > 0 &&
      apps.every((app) => typeof app === "string")
      ? apps
      : null;
  } catch {
    return null;
  }
}

export type ProactiveRunRow = {
  id: string;
  settingId: string;
  outcome: ProactiveRunOutcome;
  skipReason: ProactiveSkipReason | null;
  trigger: ProactiveRunTrigger;
  threadId: string | null;
  itemsRaised: number;
  reads: number;
  error: string | null;
  startedAt: Date;
  finishedAt: Date | null;
};

export function createProactiveRunsStore(database: Database) {
  async function runsToday(
    ownerUserId: string,
    agentId: string,
    executor: Pick<Database, "select"> = database,
  ): Promise<number> {
    const [row] = await executor
      .select({ count: sql<number>`count(*)::int` })
      .from(proactiveRuns)
      .where(
        and(
          eq(proactiveRuns.ownerUserId, ownerUserId),
          eq(proactiveRuns.agentId, agentId),
          ne(proactiveRuns.outcome, "skipped"),
          gte(proactiveRuns.startedAt, sql`now() - interval '24 hours'`),
        ),
      );
    return row?.count ?? 0;
  }

  return {
    runsToday,
    async closeStaleRuns(leaseMs: number): Promise<number> {
      const closed = await database
        .update(proactiveRuns)
        .set({
          outcome: "failed",
          error: STOPPED_BEFORE_FINISHING,
          finishedAt: sql`now()`,
        })
        .where(
          and(
            eq(proactiveRuns.outcome, "running"),
            lte(
              proactiveRuns.startedAt,
              sql`now() - make_interval(secs => ${leaseMs / 1000})`,
            ),
          ),
        )
        .returning({ id: proactiveRuns.id });
      return closed.length;
    },
    async skipRun(input: {
      id: string;
      setting: Pick<ProactiveSetting, "id" | "ownerUserId" | "agentId">;
      trigger: ProactiveRunTrigger;
      reason: ProactiveSkipReason;
    }) {
      await database.insert(proactiveRuns).values({
        id: input.id,
        settingId: input.setting.id,
        ownerUserId: input.setting.ownerUserId,
        agentId: input.setting.agentId,
        trigger: input.trigger,
        outcome: "skipped",
        skipReason: input.reason,
        finishedAt: sql`now()`,
      });
    },
    async beginRun(input: {
      id: string;
      setting: Pick<ProactiveSetting, "id" | "ownerUserId" | "agentId">;
      trigger: ProactiveRunTrigger;
      threadId: string;
      dailyLimit: number;
    }): Promise<boolean | "capped"> {
      try {
        return await database.transaction(async (transaction) => {
          await lockDefaults(
            transaction,
            input.setting.ownerUserId,
            input.setting.agentId,
          );
          if (
            (await runsToday(
              input.setting.ownerUserId,
              input.setting.agentId,
              transaction,
            )) >= input.dailyLimit
          )
            return "capped";
          await transaction.insert(proactiveRuns).values({
            id: input.id,
            settingId: input.setting.id,
            ownerUserId: input.setting.ownerUserId,
            agentId: input.setting.agentId,
            trigger: input.trigger,
            threadId: input.threadId,
          });
          return true;
        });
      } catch (error) {
        if (violatesConstraint(error, "proactive_runs_one_running_idx"))
          return false;
        throw error;
      }
    },
    async finishRun(
      id: string,
      result: {
        outcome: "quiet" | "raised" | "failed";
        itemsRaised: number;
        reads: number;
        error?: string | null;
      },
    ) {
      await database
        .update(proactiveRuns)
        .set({
          outcome: result.outcome,
          itemsRaised: result.itemsRaised,
          reads: result.reads,
          error: result.error?.slice(0, 500) ?? null,
          finishedAt: sql`now()`,
        })
        .where(
          and(eq(proactiveRuns.id, id), eq(proactiveRuns.outcome, "running")),
        );
    },
    async windowStart(settingId: string): Promise<Date | null> {
      const [row] = await database
        .select({ startedAt: proactiveRuns.startedAt })
        .from(proactiveRuns)
        .where(
          and(
            eq(proactiveRuns.settingId, settingId),
            inArray(proactiveRuns.outcome, ["quiet", "raised"]),
            isNull(proactiveRuns.error),
          ),
        )
        .orderBy(desc(proactiveRuns.startedAt))
        .limit(1);
      return row?.startedAt ?? null;
    },
    async lastCheckIn(settingId: string): Promise<LastCheckIn | null> {
      const [row] = await database
        .select({
          outcome: proactiveRuns.outcome,
          startedAt: proactiveRuns.startedAt,
        })
        .from(proactiveRuns)
        .where(
          and(
            eq(proactiveRuns.settingId, settingId),
            inArray(proactiveRuns.outcome, ["quiet", "raised", "failed"]),
          ),
        )
        .orderBy(desc(proactiveRuns.startedAt))
        .limit(1);
      if (!row || row.outcome === "running" || row.outcome === "skipped")
        return null;
      return { outcome: row.outcome, startedAt: row.startedAt };
    },
    async latestRun(settingId: string): Promise<ProactiveRunRow | null> {
      const [row] = await database
        .select()
        .from(proactiveRuns)
        .where(eq(proactiveRuns.settingId, settingId))
        .orderBy(desc(proactiveRuns.startedAt))
        .limit(1);
      return row ?? null;
    },
    async latestRuns(owner: string): Promise<Map<string, ProactiveRunRow>> {
      const rows = await database
        .selectDistinctOn([proactiveRuns.settingId])
        .from(proactiveRuns)
        .where(eq(proactiveRuns.ownerUserId, owner))
        .orderBy(proactiveRuns.settingId, desc(proactiveRuns.startedAt));
      return new Map(rows.map((row) => [row.settingId, row]));
    },
    async runQueued(settingId: string): Promise<boolean> {
      const [row] = await database
        .select({ key: workItems.key })
        .from(workItems)
        .where(
          and(
            eq(workItems.kind, PROACTIVE_RUN_KIND),
            isNull(workItems.finishedAt),
            sql`${workItems.payload}->>'settingId' = ${settingId}`,
          ),
        )
        .limit(1);
      return Boolean(row);
    },
    /** Prunes finished check-in runs and unreferenced pings older than `days` in bounded batches. */
    async prune(
      days = PROACTIVE_LEDGER_DAYS,
    ): Promise<{ runs: number; pings: number }> {
      const cutoff = sql`now() - make_interval(days => ${days})`;
      const batches = async (remove: () => Promise<{ id: string }[]>) => {
        let removed = 0;
        for (let batch = 0; batch < PRUNE_BATCHES; batch += 1) {
          const rows = await remove();
          removed += rows.length;
          if (rows.length < PRUNE_BATCH) break;
        }
        return removed;
      };
      const runs = await batches(() =>
        database
          .delete(proactiveRuns)
          .where(
            inArray(
              proactiveRuns.id,
              database
                .select({ id: proactiveRuns.id })
                .from(proactiveRuns)
                .where(
                  and(
                    ne(proactiveRuns.outcome, "running"),
                    lte(proactiveRuns.startedAt, cutoff),
                  ),
                )
                .limit(PRUNE_BATCH),
            ),
          )
          .returning({ id: proactiveRuns.id }),
      );
      const pings = await batches(() =>
        database
          .delete(proactivePings)
          .where(
            inArray(
              proactivePings.id,
              database
                .select({ id: proactivePings.id })
                .from(proactivePings)
                .where(
                  and(
                    lte(proactivePings.createdAt, cutoff),
                    sql`not exists (select 1 from ${proactiveSuggestions} where ${proactiveSuggestions.pingId} = ${proactivePings.id} and ${proactiveSuggestions.status} = 'open')`,
                    sql`exists (select 1 from ${proactivePings} as newer where newer.owner_user_id = ${proactivePings.ownerUserId} and newer.created_at > ${proactivePings.createdAt})`,
                  ),
                )
                .limit(PRUNE_BATCH),
            ),
          )
          .returning({ id: proactivePings.id }),
      );
      return { runs, pings };
    },
    async runs(settingId: string): Promise<ProactiveRunRow[]> {
      return database
        .select()
        .from(proactiveRuns)
        .where(eq(proactiveRuns.settingId, settingId))
        .orderBy(desc(proactiveRuns.startedAt))
        .limit(50);
    },
  };
}
