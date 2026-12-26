import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, ne } from "drizzle-orm";
import type { Database } from "../db/client";
import { routines } from "../db/schema/coworker";
import {
  responsibilities,
  responsibilityRuns,
  responsibilityTriggers,
} from "../db/schema/responsibilities";
import {
  enabledRoutines,
  loadOwnedResponsibility,
  type ResponsibilityTargetResolver,
  repeatsOfGoal,
  routinesDeletedWith,
  routinesRunning,
  switchOffRoutinesOf,
} from "./store-helpers";
import {
  ENDS_WITHOUT_OUTCOME,
  type GoalRepeats,
  parseResponsibilityInput,
  parseResponsibilityPatch,
  RECURS_AND_ENDS,
  ResponsibilityNotFoundError,
  ResponsibilityRefusedError,
  type ResponsibilityStore,
  whyItRepeats,
} from "./types";

type GoalStoreMethods = Pick<
  ResponsibilityStore,
  | "create"
  | "list"
  | "get"
  | "update"
  | "transition"
  | "delete"
  | "recordProgress"
  | "repeats"
  | "renameUnlinksRoutine"
  | "repeatingGoals"
>;

export function createResponsibilityGoalsStore(
  database: Database,
  options: { resolveTarget: ResponsibilityTargetResolver },
): GoalStoreMethods {
  return {
    async create(ownerUserId, input) {
      const value = parseResponsibilityInput(input);
      const target = await options.resolveTarget(
        ownerUserId,
        value.agentId,
        value.channelId,
      );
      if (!target)
        throw new ResponsibilityRefusedError(
          "Choose an accessible Bot and conversation you belong to.",
        );
      const [row] = await database
        .insert(responsibilities)
        .values({
          id: randomUUID(),
          ownerUserId,
          threadId: target.threadId,
          ...value,
        })
        .returning();
      if (!row) throw new Error("Responsibility creation returned no row.");
      return row;
    },
    list: (ownerUserId) =>
      database
        .select()
        .from(responsibilities)
        .where(eq(responsibilities.ownerUserId, ownerUserId))
        .orderBy(desc(responsibilities.updatedAt))
        .limit(100),
    get: (ownerUserId, id) =>
      loadOwnedResponsibility(database, ownerUserId, id),
    async update(ownerUserId, id, input) {
      const patch = parseResponsibilityPatch(input);
      return database.transaction(async (transaction) => {
        const existing = await loadOwnedResponsibility(
          transaction,
          ownerUserId,
          id,
          true,
        );
        if (
          (patch.recurring ?? existing.recurring) &&
          (patch.endsWhenMet ?? existing.endsWhenMet)
        )
          throw new ResponsibilityRefusedError(RECURS_AND_ENDS);
        if (
          (patch.endsWhenMet ?? existing.endsWhenMet) &&
          !(patch.successCriteria ?? existing.successCriteria)
        )
          throw new ResponsibilityRefusedError(ENDS_WITHOUT_OUTCOME);
        const [row] = await transaction
          .update(responsibilities)
          .set({ ...patch, updatedAt: new Date() })
          .where(eq(responsibilities.id, id))
          .returning();
        if (!row) throw new ResponsibilityNotFoundError();
        return row;
      });
    },
    async transition(ownerUserId, id, status) {
      if (!["active", "paused", "completed"].includes(status))
        throw new ResponsibilityRefusedError(
          "Choose active, paused or completed.",
        );
      return database.transaction(async (transaction) => {
        const existing = await loadOwnedResponsibility(
          transaction,
          ownerUserId,
          id,
          true,
        );
        if (existing.status === "completed" && status !== "completed")
          throw new ResponsibilityRefusedError(
            "A completed goal can't be resumed. Create a new goal.",
          );
        const [row] = await transaction
          .update(responsibilities)
          .set({
            status,
            completedAt:
              status === "completed"
                ? (existing.completedAt ?? new Date())
                : null,
            updatedAt: new Date(),
          })
          .where(eq(responsibilities.id, id))
          .returning();
        if (!row) throw new ResponsibilityNotFoundError();
        if (status === "completed") await switchOffRoutinesOf(transaction, row);
        return row;
      });
    },
    async delete(ownerUserId, id) {
      await database.transaction(async (transaction) => {
        const goal = await loadOwnedResponsibility(
          transaction,
          ownerUserId,
          id,
          true,
        );
        const ids = await routinesDeletedWith(transaction, goal);
        await transaction
          .update(routines)
          .set({ goalId: null, goalLinkedByRun: false, updatedAt: new Date() })
          .where(
            and(
              eq(routines.ownerUserId, ownerUserId),
              eq(routines.goalId, id),
              eq(routines.goalLinkedByRun, true),
            ),
          );
        if (ids.length > 0)
          await transaction.delete(routines).where(inArray(routines.id, ids));
        await transaction
          .delete(responsibilities)
          .where(eq(responsibilities.id, id));
      });
    },
    async recordProgress(ownerUserId, id, input, agentId) {
      const summary = input.summary.trim();
      if (!summary || summary.length > 6000)
        throw new ResponsibilityRefusedError(
          "Progress must contain 1–6000 characters.",
        );
      return database.transaction(async (transaction) => {
        const existing = await loadOwnedResponsibility(
          transaction,
          ownerUserId,
          id,
          true,
        );
        if (agentId && existing.agentId !== agentId)
          throw new ResponsibilityNotFoundError();
        if (existing.status !== "active")
          throw new ResponsibilityRefusedError(
            "Only an active goal can make progress.",
          );
        if (input.sourceRunId) {
          const [run] = await transaction
            .select()
            .from(responsibilityRuns)
            .where(
              and(
                eq(responsibilityRuns.id, input.sourceRunId),
                eq(responsibilityRuns.responsibilityId, id),
                eq(responsibilityRuns.status, "running"),
              ),
            );
          if (!run)
            throw new ResponsibilityRefusedError(
              "Progress must come from the goal's current run.",
            );
          const repeats = input.complete
            ? await repeatsOfGoal(transaction, existing)
            : null;
          if (repeats)
            throw new ResponsibilityRefusedError(
              `This goal repeats because ${whyItRepeats(repeats)}, so a run can't complete it. Record this run's progress without complete, and the goal stays active. Only the person ends it.`,
            );
        }
        const [row] = await transaction
          .update(responsibilities)
          .set({
            progress: summary,
            ...(input.complete
              ? { status: "completed" as const, completedAt: new Date() }
              : {}),
            updatedAt: new Date(),
          })
          .where(eq(responsibilities.id, id))
          .returning();
        if (!row) throw new ResponsibilityNotFoundError();
        if (input.complete) await switchOffRoutinesOf(transaction, row);
        return row;
      });
    },
    repeats: async (ownerUserId, id) =>
      repeatsOfGoal(
        database,
        await loadOwnedResponsibility(database, ownerUserId, id),
      ),
    async renameUnlinksRoutine(ownerUserId, id, title) {
      const goal = await loadOwnedResponsibility(database, ownerUserId, id);
      const enabled = await enabledRoutines(
        database,
        ownerUserId,
        goal.agentId,
        [id],
      );
      const renamed = new Set(
        await routinesRunning(database, { ...goal, title }, enabled),
      );
      return (await routinesRunning(database, goal, enabled)).some(
        (routine) => !renamed.has(routine),
      );
    },
    async repeatingGoals(ownerUserId, agentId) {
      const goals = await database
        .select({
          id: responsibilities.id,
          ownerUserId: responsibilities.ownerUserId,
          agentId: responsibilities.agentId,
          title: responsibilities.title,
          recurring: responsibilities.recurring,
          endsWhenMet: responsibilities.endsWhenMet,
          subscriptions: responsibilities.subscriptions,
        })
        .from(responsibilities)
        .where(
          and(
            eq(responsibilities.ownerUserId, ownerUserId),
            eq(responsibilities.agentId, agentId),
            ne(responsibilities.status, "completed"),
          ),
        );
      const ids = goals.map((goal) => goal.id);
      const [enabled, triggered] = await Promise.all([
        enabledRoutines(database, ownerUserId, agentId, ids),
        ids.length > 0
          ? database
              .selectDistinct({ id: responsibilityTriggers.responsibilityId })
              .from(responsibilityTriggers)
              .where(
                and(
                  inArray(responsibilityTriggers.responsibilityId, ids),
                  eq(responsibilityTriggers.enabled, true),
                ),
              )
          : [],
      ]);
      const known = {
        enabled,
        triggered: new Set(triggered.map((trigger) => trigger.id)),
      };
      const repeating = new Map<string, GoalRepeats>();
      for (const goal of goals) {
        const repeats = await repeatsOfGoal(database, goal, known);
        if (repeats) repeating.set(goal.id, repeats);
      }
      return repeating;
    },
  };
}
