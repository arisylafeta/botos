import { and, desc, eq, isNull, ne, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import { responsibilities, routineRuns, routines } from "../db/schema";
import {
  goalRoutinesLockKey,
  instructionRunsGoal,
  routineRunsGoal,
} from "../responsibilities/types";
import {
  countEnabledRoutines,
  loadOwnedRoutine,
  refuseCompletedGoal,
  resolveRoutineChannel,
  resolveRoutineGoal,
  withEnabledCapLock,
} from "./store-channels";
import { listRoutinesForOwner } from "./store-list";
import {
  MAX_ENABLED_ROUTINES,
  nextRunFor,
  type Routine,
  RoutineNotFoundError,
  type RoutinePatch,
  RoutineRefusedError,
  type RoutineStore,
  TOO_MANY_ENABLED,
  titleFromGoal,
  toRoutine,
  validInstruction,
  validTitle,
} from "./types";

type RoutineCrudStore = Pick<
  RoutineStore,
  | "create"
  | "conversationFor"
  | "listFor"
  | "update"
  | "remove"
  | "linkGoal"
  | "setEnabled"
  | "startManualRun"
  | "listRuns"
>;

export function createRoutineCrudStore(database: Database): RoutineCrudStore {
  async function update(
    ownerUserId: string,
    id: string,
    patch: RoutinePatch,
  ): Promise<Routine> {
    const [row] = await withEnabledCapLock(
      database,
      ownerUserId,
      async (transaction) => {
        const existing = await loadOwnedRoutine(ownerUserId, id, transaction);
        const values: Partial<typeof routines.$inferInsert> = {
          updatedAt: new Date(),
        };
        if (patch.instruction !== undefined)
          values.instruction = validInstruction(patch.instruction);
        if (patch.title !== undefined) values.title = validTitle(patch.title);
        if (patch.goalId !== undefined) {
          values.goalId =
            (
              await resolveRoutineGoal(
                ownerUserId,
                existing.agentId,
                existing.instruction,
                patch.goalId,
                transaction,
              )
            )?.id ?? null;
          values.goalLinkedByRun = false;
        }
        if (patch.channelId !== undefined) {
          values.channelId = await resolveRoutineChannel(
            ownerUserId,
            existing.agentId,
            { channelId: patch.channelId },
            transaction,
          );
        }
        if (patch.enabled !== undefined) values.enabled = patch.enabled;

        const enabling = patch.enabled === true && !existing.enabled;
        const recordedGoalId =
          values.goalId !== undefined ? values.goalId : existing.goalId;
        if (enabling && recordedGoalId)
          await refuseCompletedGoal(transaction, ownerUserId, recordedGoalId);
        if (enabling && !recordedGoalId && existing.goalByTitle) {
          const goals = await transaction
            .select({
              id: responsibilities.id,
              title: responsibilities.title,
              status: responsibilities.status,
            })
            .from(responsibilities)
            .where(
              and(
                eq(responsibilities.ownerUserId, ownerUserId),
                eq(responsibilities.agentId, existing.agentId),
              ),
            )
            .for("share");
          const named = goals.filter((goal) =>
            routineRunsGoal(
              {
                ...existing,
                instruction: values.instruction ?? existing.instruction,
              },
              goal,
            ),
          );
          if (
            named.length > 0 &&
            named.every((goal) => goal.status === "completed")
          )
            throw new RoutineRefusedError(
              "The goals this routine runs are complete, so it can't run them again. Ask the person whether to set it up again as a new goal.",
              "goal_complete",
            );
        }

        const cron = patch.cron ?? existing.cron;
        const timezone = patch.timezone ?? existing.timezone;
        if (patch.cron !== undefined) values.cron = patch.cron;
        if (patch.timezone !== undefined) values.timezone = timezone;
        if (
          patch.cron !== undefined ||
          patch.timezone !== undefined ||
          enabling
        ) {
          values.nextRunAt = nextRunFor(cron, timezone, new Date());
        }
        if (
          enabling &&
          (await countEnabledRoutines(transaction, ownerUserId)) >=
            MAX_ENABLED_ROUTINES
        ) {
          throw new RoutineRefusedError(TOO_MANY_ENABLED);
        }
        return await transaction
          .update(routines)
          .set({ ...values, ...(enabling ? { enabledAt: sql`now()` } : {}) })
          .where(
            and(eq(routines.id, id), eq(routines.ownerUserId, ownerUserId)),
          )
          .returning();
      },
    );
    if (!row) throw new RoutineNotFoundError();
    return toRoutine(row);
  }

  return {
    update,
    conversationFor: (ownerUserId, agentId, wanted) =>
      resolveRoutineChannel(ownerUserId, agentId, wanted, database),
    listFor: (ownerUserId) => listRoutinesForOwner(database, ownerUserId),

    async linkGoal(ownerUserId, agentId, routineId, goalId) {
      return database.transaction(async (transaction) => {
        const [goal] = await transaction
          .select({
            id: responsibilities.id,
            title: responsibilities.title,
            status: responsibilities.status,
          })
          .from(responsibilities)
          .where(
            and(
              eq(responsibilities.id, goalId),
              eq(responsibilities.ownerUserId, ownerUserId),
              eq(responsibilities.agentId, agentId),
            ),
          )
          .for("share");
        if (goal?.status !== "active") return false;
        await transaction.execute(
          sql`select pg_advisory_xact_lock(hashtext(${goalRoutinesLockKey(ownerUserId, agentId)}))`,
        );
        const [routine] = await transaction
          .select({
            goalId: routines.goalId,
            goalByTitle: routines.goalByTitle,
            instruction: routines.instruction,
          })
          .from(routines)
          .where(
            and(
              eq(routines.id, routineId),
              eq(routines.ownerUserId, ownerUserId),
              eq(routines.agentId, agentId),
              isNull(routines.goalId),
            ),
          )
          .for("update");
        if (!routine) return false;
        if (routine.goalByTitle) {
          const open = await transaction
            .select({ id: responsibilities.id, title: responsibilities.title })
            .from(responsibilities)
            .where(
              and(
                eq(responsibilities.ownerUserId, ownerUserId),
                eq(responsibilities.agentId, agentId),
                ne(responsibilities.status, "completed"),
              ),
            );
          const runs = open.filter((g) => routineRunsGoal(routine, g));
          if (runs.some((g) => g.id !== goalId)) return false;
        }
        await transaction
          .update(routines)
          .set({
            goalId,
            goalLinkedByRun: !instructionRunsGoal(routine.instruction, goal),
          })
          .where(eq(routines.id, routineId));
        return true;
      });
    },

    async create(input) {
      const instruction = validInstruction(input.instruction);
      const goal = await resolveRoutineGoal(
        input.ownerUserId,
        input.agentId,
        instruction,
        input.goalId,
        database,
      );
      const title =
        validTitle(input.title) ?? (goal ? titleFromGoal(goal.title) : null);
      const timezone = input.timezone ?? "UTC";
      const channelId = await resolveRoutineChannel(
        input.ownerUserId,
        input.agentId,
        { channelId: input.channelId, threadId: input.threadId },
        database,
      );
      const nextRunAt = nextRunFor(input.cron, timezone, new Date());

      const [row] = await withEnabledCapLock(
        database,
        input.ownerUserId,
        async (transaction) => {
          if (goal)
            await refuseCompletedGoal(transaction, input.ownerUserId, goal.id);
          if (
            (await countEnabledRoutines(transaction, input.ownerUserId)) >=
            MAX_ENABLED_ROUTINES
          ) {
            throw new RoutineRefusedError(TOO_MANY_ENABLED);
          }
          return await transaction
            .insert(routines)
            .values({
              id: `routine_${crypto.randomUUID()}`,
              ownerUserId: input.ownerUserId,
              agentId: input.agentId,
              channelId,
              instruction,
              title,
              goalId: goal?.id ?? null,
              cron: input.cron,
              timezone,
              nextRunAt,
            })
            .returning();
        },
      );
      if (!row) throw new Error("inserting a routine returned no row");
      return toRoutine(row);
    },

    async remove(ownerUserId, id) {
      const deleted = await database
        .delete(routines)
        .where(and(eq(routines.id, id), eq(routines.ownerUserId, ownerUserId)))
        .returning({ id: routines.id });
      if (deleted.length === 0) throw new RoutineNotFoundError();
    },

    async startManualRun(ownerUserId, id) {
      const routine = await loadOwnedRoutine(ownerUserId, id, database);
      if (!routine.enabled)
        throw new RoutineRefusedError(
          "This routine is paused, and paused routines never run. Switch it on first.",
        );
      return await database.transaction(async (transaction) => {
        await transaction.execute(
          sql`select pg_advisory_xact_lock(hashtext(${`routine-run-${id}`}))`,
        );
        const [open] = await transaction
          .select({ id: routineRuns.id })
          .from(routineRuns)
          .where(
            and(
              eq(routineRuns.routineId, id),
              isNull(routineRuns.status),
              sql`${routineRuns.startedAt} > now() - interval '10 minutes'`,
            ),
          )
          .limit(1);
        if (open)
          throw new RoutineRefusedError(
            "This routine is already running. Wait for that run to finish.",
          );
        const runId = `routine_run_${crypto.randomUUID()}`;
        await transaction
          .insert(routineRuns)
          .values({ id: runId, routineId: id, source: "run_now" });
        return { runId };
      });
    },

    async listRuns(ownerUserId, id, limit = 50) {
      await loadOwnedRoutine(ownerUserId, id, database);
      return await database
        .select({
          id: routineRuns.id,
          status: routineRuns.status,
          startedAt: routineRuns.startedAt,
          finishedAt: routineRuns.finishedAt,
          error: routineRuns.error,
          source: routineRuns.source,
        })
        .from(routineRuns)
        .where(eq(routineRuns.routineId, id))
        .orderBy(desc(routineRuns.startedAt), desc(routineRuns.id))
        .limit(Math.min(Math.max(limit, 1), 100));
    },

    async setEnabled(ownerUserId, id, enabled) {
      await update(ownerUserId, id, { enabled });
    },
  };
}
