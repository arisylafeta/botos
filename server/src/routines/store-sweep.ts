import {
  and,
  asc,
  desc,
  eq,
  gte,
  isNotNull,
  isNull,
  lte,
  ne,
  sql,
} from "drizzle-orm";
import type { Database } from "../db/client";
import { routineRuns, routineSweeps, routines } from "../db/schema";
import {
  FAILURE_SCAN_LIMIT,
  MAX_RUN_ERROR,
  nextRunFor,
  type RoutineStore,
  SWEEP_ID,
} from "./types";

type RoutineSweepStore = Pick<
  RoutineStore,
  | "dueRoutines"
  | "advanceNextRun"
  | "insertRun"
  | "runContext"
  | "routineForFiring"
  | "finishRun"
  | "reapAbandonedRuns"
  | "recordSweep"
  | "lastSweptAt"
  | "markUnschedulable"
  | "consecutiveFailures"
>;

/** Concurrency-safe sweep ledger operations using the database clock (`now()`). */
export function createRoutineSweepStore(database: Database): RoutineSweepStore {
  return {
    async dueRoutines(limit) {
      return await database
        .select({ id: routines.id, nextRunAt: routines.nextRunAt })
        .from(routines)
        .where(
          and(eq(routines.enabled, true), lte(routines.nextRunAt, sql`now()`)),
        )
        .orderBy(asc(routines.nextRunAt), asc(routines.id))
        .limit(limit);
    },

    async advanceNextRun(id, from, computeFrom) {
      const [row] = await database
        .select({ cron: routines.cron, timezone: routines.timezone })
        .from(routines)
        .where(eq(routines.id, id))
        .limit(1);
      if (!row) return false;

      const next = nextRunFor(row.cron, row.timezone, computeFrom ?? from);
      // CAS against `from` so only one replica moves the clock for a due stamp.
      const moved = await database
        .update(routines)
        .set({ nextRunAt: next, lastRunAt: from, updatedAt: sql`now()` })
        .where(and(eq(routines.id, id), eq(routines.nextRunAt, from)))
        .returning({ id: routines.id });
      return moved.length > 0;
    },

    async insertRun(routineId) {
      const runId = `routine_run_${crypto.randomUUID()}`;
      const [row] = await database
        .insert(routineRuns)
        .values({ id: runId, routineId })
        .returning({ id: routineRuns.id });
      if (!row) throw new Error("inserting a routine run returned no row");
      return { runId: row.id };
    },

    async runContext(runId) {
      const [row] = await database
        .select({
          routineId: routines.id,
          source: routineRuns.source,
          ownerUserId: routines.ownerUserId,
          agentId: routines.agentId,
          channelId: routines.channelId,
          instruction: routines.instruction,
          enabled: routines.enabled,
        })
        .from(routineRuns)
        .innerJoin(routines, eq(routines.id, routineRuns.routineId))
        .where(eq(routineRuns.id, runId))
        .limit(1);
      return row ?? null;
    },

    async routineForFiring(id) {
      const [row] = await database
        .select({ id: routines.id, enabled: routines.enabled })
        .from(routines)
        .where(eq(routines.id, id))
        .limit(1);
      return row ?? null;
    },

    async finishRun(runId, status, error, waiting) {
      await database
        .update(routineRuns)
        .set({
          status,
          ...(waiting ? { waiting } : {}),
          finishedAt: sql`now()`,
          ...(error === undefined
            ? {}
            : { error: Array.from(error).slice(0, MAX_RUN_ERROR).join("") }),
        })
        // Finish-once guard so duplicate/late callbacks never overwrite an outcome.
        .where(and(eq(routineRuns.id, runId), isNull(routineRuns.status)));
    },

    async recordSweep(owner) {
      await database
        .insert(routineSweeps)
        .values({ id: SWEEP_ID, owner, sweptAt: sql`now()` })
        .onConflictDoUpdate({
          target: routineSweeps.id,
          set: { owner, sweptAt: sql`now()` },
        });
    },

    async lastSweptAt() {
      const [row] = await database
        .select({ sweptAt: routineSweeps.sweptAt })
        .from(routineSweeps)
        .where(eq(routineSweeps.id, SWEEP_ID))
        .limit(1);
      return row?.sweptAt ?? null;
    },

    async reapAbandonedRuns(olderThanMs, error) {
      const closed = await database
        .update(routineRuns)
        .set({
          status: "skipped",
          finishedAt: sql`now()`,
          error: Array.from(error).slice(0, MAX_RUN_ERROR).join(""),
        })
        .where(
          and(
            isNull(routineRuns.status),
            lte(
              routineRuns.startedAt,
              sql`now() - (${olderThanMs} * interval '1 millisecond')`,
            ),
          ),
        )
        .returning({ id: routineRuns.id });
      return closed.length;
    },

    async markUnschedulable(id, reason) {
      const disabled = await database
        .update(routines)
        .set({ enabled: false, updatedAt: sql`now()` })
        .where(eq(routines.id, id))
        .returning({ id: routines.id });
      if (disabled.length === 0) return;
      await database.insert(routineRuns).values({
        id: `routine_run_${crypto.randomUUID()}`,
        routineId: id,
        status: "skipped",
        finishedAt: sql`now()`,
        error: Array.from(reason).slice(0, MAX_RUN_ERROR).join(""),
      });
    },

    async consecutiveFailures(routineId) {
      const rows = await database
        .select({ status: routineRuns.status })
        .from(routineRuns)
        .where(
          and(
            eq(routineRuns.routineId, routineId),
            isNotNull(routineRuns.status),
            ne(routineRuns.status, "skipped"),
            gte(
              routineRuns.startedAt,
              sql`(select ${routines.enabledAt} from ${routines} where ${routines.id} = ${routineId})`,
            ),
          ),
        )
        .orderBy(desc(routineRuns.startedAt), desc(routineRuns.id))
        .limit(FAILURE_SCAN_LIMIT);

      let failures = 0;
      for (const run of rows) {
        if (run.status !== "failed") break;
        failures += 1;
      }
      return failures;
    },
  };
}
