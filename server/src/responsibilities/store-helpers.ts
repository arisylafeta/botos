import { and, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import { routines } from "../db/schema/coworker";
import {
  responsibilities,
  responsibilityTriggers,
} from "../db/schema/responsibilities";
import {
  type GoalRepeats,
  goalRoutinesLockKey,
  type Responsibility,
  ResponsibilityNotFoundError,
  type RoutineGoalLink,
  routineRunsGoal,
} from "./types";

export type ResponsibilityTransaction = Parameters<
  Parameters<Database["transaction"]>[0]
>[0];
export type ResponsibilityConnection = Database | ResponsibilityTransaction;

export type EnabledRoutine = RoutineGoalLink & {
  id: string;
  agentId: string;
  goalLinkedByRun: boolean;
};

export type ResponsibilityTargetResolver = (
  ownerUserId: string,
  agentId: string,
  channelId: string,
) => Promise<{ threadId: string } | null>;

export async function loadOwnedResponsibility(
  connection: ResponsibilityConnection,
  ownerUserId: string,
  id: string,
  lock = false,
): Promise<Responsibility> {
  const query = connection
    .select()
    .from(responsibilities)
    .where(
      and(
        eq(responsibilities.id, id),
        eq(responsibilities.ownerUserId, ownerUserId),
      ),
    );
  const [row] = await (lock ? query.for("update") : query);
  if (!row) throw new ResponsibilityNotFoundError();
  return row;
}

export function enabledRoutines(
  connection: ResponsibilityConnection,
  ownerUserId: string,
  agentId: string,
  goalIds: readonly string[],
): Promise<EnabledRoutine[]> {
  return connection
    .select({
      id: routines.id,
      agentId: routines.agentId,
      goalId: routines.goalId,
      goalByTitle: routines.goalByTitle,
      goalLinkedByRun: routines.goalLinkedByRun,
      instruction: routines.instruction,
    })
    .from(routines)
    .where(
      and(
        eq(routines.ownerUserId, ownerUserId),
        eq(routines.enabled, true),
        goalIds.length > 0
          ? or(
              eq(routines.agentId, agentId),
              inArray(routines.goalId, [...goalIds]),
            )
          : eq(routines.agentId, agentId),
      ),
    );
}

export async function routinesRunning(
  connection: ResponsibilityConnection,
  goal: Pick<Responsibility, "id" | "ownerUserId" | "agentId" | "title">,
  enabled?: readonly EnabledRoutine[],
): Promise<string[]> {
  const candidates =
    enabled ??
    (await enabledRoutines(connection, goal.ownerUserId, goal.agentId, [
      goal.id,
    ]));
  return candidates
    .filter(
      (routine) =>
        (routine.agentId === goal.agentId || routine.goalId === goal.id) &&
        routineRunsGoal(routine, goal),
    )
    .map((routine) => routine.id);
}

export async function switchOffRoutinesOf(
  transaction: ResponsibilityTransaction,
  goal: Pick<Responsibility, "id" | "ownerUserId" | "agentId" | "title">,
) {
  await transaction.execute(
    sql`select pg_advisory_xact_lock(hashtext(${goalRoutinesLockKey(goal.ownerUserId, goal.agentId)}))`,
  );
  const enabled = await enabledRoutines(
    transaction,
    goal.ownerUserId,
    goal.agentId,
    [goal.id],
  );
  const running = new Set(await routinesRunning(transaction, goal, enabled));
  await transaction
    .update(routines)
    .set({ goalId: null, goalLinkedByRun: false, updatedAt: new Date() })
    .where(
      and(
        eq(routines.ownerUserId, goal.ownerUserId),
        eq(routines.goalId, goal.id),
        eq(routines.goalLinkedByRun, true),
      ),
    );
  const runs = enabled.filter(
    (routine) =>
      running.has(routine.id) &&
      !(routine.goalId === goal.id && routine.goalLinkedByRun),
  );
  const stillOpen = runs.some((routine) => !routine.goalId)
    ? await transaction
        .select({ id: responsibilities.id, title: responsibilities.title })
        .from(responsibilities)
        .where(
          and(
            eq(responsibilities.ownerUserId, goal.ownerUserId),
            eq(responsibilities.agentId, goal.agentId),
            ne(responsibilities.status, "completed"),
            ne(responsibilities.id, goal.id),
          ),
        )
    : [];
  const ids = runs
    .filter(
      (routine) => !stillOpen.some((other) => routineRunsGoal(routine, other)),
    )
    .map((routine) => routine.id);
  if (ids.length === 0) return;
  await transaction
    .update(routines)
    .set({ enabled: false, updatedAt: new Date() })
    .where(inArray(routines.id, ids));
}

export async function routinesDeletedWith(
  transaction: ResponsibilityTransaction,
  goal: Pick<Responsibility, "id" | "ownerUserId" | "agentId" | "title">,
): Promise<string[]> {
  await transaction.execute(
    sql`select pg_advisory_xact_lock(hashtext(${goalRoutinesLockKey(goal.ownerUserId, goal.agentId)}))`,
  );
  const candidates = await transaction
    .select({
      id: routines.id,
      goalId: routines.goalId,
      goalByTitle: routines.goalByTitle,
      goalLinkedByRun: routines.goalLinkedByRun,
      instruction: routines.instruction,
    })
    .from(routines)
    .where(
      and(
        eq(routines.ownerUserId, goal.ownerUserId),
        or(
          eq(routines.goalId, goal.id),
          and(
            eq(routines.agentId, goal.agentId),
            isNull(routines.goalId),
            eq(routines.goalByTitle, true),
          ),
        ),
      ),
    );
  const runs = candidates.filter(
    (routine) => !routine.goalLinkedByRun && routineRunsGoal(routine, goal),
  );
  const stillOpen = runs.some((routine) => !routine.goalId)
    ? await transaction
        .select({ id: responsibilities.id, title: responsibilities.title })
        .from(responsibilities)
        .where(
          and(
            eq(responsibilities.ownerUserId, goal.ownerUserId),
            eq(responsibilities.agentId, goal.agentId),
            ne(responsibilities.status, "completed"),
            ne(responsibilities.id, goal.id),
          ),
        )
    : [];
  return runs
    .filter(
      (routine) => !stillOpen.some((other) => routineRunsGoal(routine, other)),
    )
    .map((routine) => routine.id);
}

export async function repeatsOfGoal(
  connection: ResponsibilityConnection,
  goal: Pick<
    Responsibility,
    | "id"
    | "ownerUserId"
    | "agentId"
    | "title"
    | "recurring"
    | "endsWhenMet"
    | "subscriptions"
  >,
  known?: {
    enabled: readonly EnabledRoutine[];
    triggered: ReadonlySet<string>;
  },
): Promise<GoalRepeats | null> {
  if (goal.recurring) return "recurring";
  if (goal.endsWhenMet) return null;
  if ((await routinesRunning(connection, goal, known?.enabled)).length > 0)
    return "routine";
  if (goal.subscriptions.length > 0) return "event";
  if (known) return known.triggered.has(goal.id) ? "event" : null;
  const [trigger] = await connection
    .select({ id: responsibilityTriggers.id })
    .from(responsibilityTriggers)
    .where(
      and(
        eq(responsibilityTriggers.responsibilityId, goal.id),
        eq(responsibilityTriggers.enabled, true),
      ),
    )
    .limit(1);
  return trigger ? "event" : null;
}
