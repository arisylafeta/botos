import { and, desc, eq, inArray, or } from "drizzle-orm";
import {
  conversationCalled,
  conversationName,
} from "../automation/channel-port";
import type { Database } from "../db/client";
import {
  channels,
  responsibilities,
  routineRuns,
  routines,
} from "../db/schema";
import { goalShownFor } from "../responsibilities/types";
import { describeCron } from "./schedule";
import {
  conversationTitle,
  type RoutineRunOutcome,
  type RoutineSummary,
} from "./types";

/** Lists an owner's routines with live channel titles, last run outcome, and linked goal. */
export async function listRoutinesForOwner(
  database: Database,
  ownerUserId: string,
): Promise<RoutineSummary[]> {
  const rows = await database
    .select({
      routine: routines,
      channelName: conversationName,
      channelSummary: conversationCalled,
      channelOpening: channels.opening,
      channelLastMessage: channels.lastMessage,
      channelDeletedAt: channels.deletedAt,
      channelExists: channels.id,
    })
    .from(routines)
    .leftJoin(channels, eq(channels.id, routines.channelId))
    .where(eq(routines.ownerUserId, ownerUserId))
    .orderBy(desc(routines.createdAt), desc(routines.id));

  const routineIds = rows.map((r) => r.routine.id);
  const lastRuns = new Map<
    string,
    { status: RoutineRunOutcome | null; finishedAt: Date | null }
  >();
  if (routineIds.length > 0) {
    const runRows = await database
      .selectDistinctOn([routineRuns.routineId], {
        routineId: routineRuns.routineId,
        status: routineRuns.status,
        finishedAt: routineRuns.finishedAt,
      })
      .from(routineRuns)
      .where(inArray(routineRuns.routineId, routineIds))
      .orderBy(
        routineRuns.routineId,
        desc(routineRuns.startedAt),
        desc(routineRuns.id),
      );
    for (const run of runRows) {
      lastRuns.set(run.routineId, {
        status: run.status,
        finishedAt: run.finishedAt,
      });
    }
  }

  const recorded = [
    ...new Set(
      rows.flatMap(({ routine }) => (routine.goalId ? [routine.goalId] : [])),
    ),
  ];
  const byTitle = [
    ...new Set(
      rows.flatMap(({ routine }) =>
        !routine.goalId && routine.goalByTitle ? [routine.agentId] : [],
      ),
    ),
  ];
  const goals =
    recorded.length > 0 || byTitle.length > 0
      ? await database
          .select({
            id: responsibilities.id,
            title: responsibilities.title,
            agentId: responsibilities.agentId,
            status: responsibilities.status,
          })
          .from(responsibilities)
          .where(
            and(
              eq(responsibilities.ownerUserId, ownerUserId),
              or(
                recorded.length > 0
                  ? inArray(responsibilities.id, recorded)
                  : undefined,
                byTitle.length > 0
                  ? inArray(responsibilities.agentId, byTitle)
                  : undefined,
              ),
            ),
          )
      : [];
  const goalsOfBot = new Map<string, (typeof goals)[number][]>();
  for (const goal of goals)
    goalsOfBot.set(goal.agentId, [
      ...(goalsOfBot.get(goal.agentId) ?? []),
      goal,
    ]);

  return rows.map(
    ({
      routine,
      channelName,
      channelSummary,
      channelOpening,
      channelLastMessage,
      channelDeletedAt,
      channelExists,
    }) => ({
      id: routine.id,
      agentId: routine.agentId,
      instruction: routine.instruction,
      title: routine.title,
      schedule: describeCron(routine.cron),
      timezone: routine.timezone,
      enabled: routine.enabled,
      nextRunAt: routine.nextRunAt,
      channelId: routine.channelId,
      channelName,
      channelTitle:
        channelExists === null
          ? null
          : conversationTitle({
              summary: channelSummary,
              opening: channelOpening,
              lastMessage: channelLastMessage,
            }),
      channelDeleted: channelExists === null || channelDeletedAt !== null,
      lastRun: lastRuns.get(routine.id) ?? null,
      goalId:
        goalShownFor(routine, goalsOfBot.get(routine.agentId) ?? [])?.id ??
        null,
    }),
  );
}
