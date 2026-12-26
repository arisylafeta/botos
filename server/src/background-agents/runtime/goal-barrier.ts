import { OPEN_SESSION_STATUSES } from "@openbot/shared/background-agents";
import { and, eq, inArray } from "drizzle-orm";
import {
  createGoalBarrierPort,
  type GoalBarrierPort,
} from "../../bot-dock/barrier-port";
import {
  type BackgroundAgentSessionRow,
  backgroundAgentSessions,
} from "../../db/schema";
import type { RuntimeCore } from "./types";

export function createGoalBarrierOps(core: RuntimeCore) {
  const { database, onGoalWaitBarrierCleared } = core;
  const port: GoalBarrierPort | undefined =
    core.goalBarrierPort ??
    (core.goalsStore ? createGoalBarrierPort(core.goalsStore) : undefined);

  async function getActiveGoalId(
    ownerUserId: string,
    botId: string,
  ): Promise<string | null> {
    if (!port?.getActiveGoalId) return null;
    return port.getActiveGoalId(ownerUserId, botId).catch(() => null);
  }

  async function syncGoalWaitBarrierOnSessionOpen(input: {
    ownerUserId: string;
    botId: string;
    sessionId: string;
    agentName: string;
  }): Promise<string | null> {
    if (!port) return null;
    const goalId = await getActiveGoalId(input.ownerUserId, input.botId);
    if (!goalId) return null;

    const openSessions = await database
      .select({ id: backgroundAgentSessions.id })
      .from(backgroundAgentSessions)
      .where(
        and(
          eq(backgroundAgentSessions.ownerUserId, input.ownerUserId),
          eq(backgroundAgentSessions.botId, input.botId),
          eq(backgroundAgentSessions.botGoalId, goalId),
          inArray(backgroundAgentSessions.status, [...OPEN_SESSION_STATUSES]),
        ),
      );

    const hasMultiple =
      openSessions.filter((row) => row.id !== input.sessionId).length > 0;
    const target = hasMultiple
      ? "background_agents"
      : `bg-session:${input.sessionId}`;
    const reason = hasMultiple
      ? "Waiting for active Background Agents to finish."
      : `Waiting for Background Agent ${input.agentName} (${input.sessionId}).`;

    await port
      .setWaitBarrier(input.ownerUserId, input.botId, {
        type: "session",
        target,
        reason,
      })
      .catch(() => null);

    return goalId;
  }

  async function clearGoalWaitBarrierIfDone(
    session: BackgroundAgentSessionRow,
  ): Promise<void> {
    if (!port || !session.botGoalId) return;
    const remaining = await database
      .select({ id: backgroundAgentSessions.id })
      .from(backgroundAgentSessions)
      .where(
        and(
          eq(backgroundAgentSessions.botGoalId, session.botGoalId),
          inArray(backgroundAgentSessions.status, [...OPEN_SESSION_STATUSES]),
        ),
      )
      .limit(1);

    if (remaining.length > 0) return;

    const singleTarget = `bg-session:${session.id}`;
    let cleared = false;
    if (port.clearWaitBarrierAndReport) {
      const clearedSingle = await port
        .clearWaitBarrierAndReport(
          session.ownerUserId,
          session.botId,
          singleTarget,
        )
        .catch(() => false);
      const clearedMulti = clearedSingle
        ? false
        : await port
            .clearWaitBarrierAndReport(
              session.ownerUserId,
              session.botId,
              "background_agents",
            )
            .catch(() => false);
      cleared = clearedSingle || clearedMulti;
    } else {
      const activeGoalId = port.getActiveGoalId
        ? await port
            .getActiveGoalId(session.ownerUserId, session.botId)
            .catch(() => null)
        : session.botGoalId;
      if (activeGoalId !== session.botGoalId) return;
      let clearedSingle = false;
      let clearedMulti = false;
      try {
        await port.clearWaitBarrierIfMatches(
          session.ownerUserId,
          session.botId,
          singleTarget,
        );
        clearedSingle = true;
      } catch {
        // Fail closed on error.
      }
      try {
        await port.clearWaitBarrierIfMatches(
          session.ownerUserId,
          session.botId,
          "background_agents",
        );
        clearedMulti = true;
      } catch {
        // Fail closed on error.
      }
      cleared = clearedSingle || clearedMulti;
    }

    if (cleared) {
      await onGoalWaitBarrierCleared?.({
        userId: session.ownerUserId,
        botId: session.botId,
        threadId: session.originThreadId,
        channelId: session.originChannelId,
      }).catch(() => {});
    }
  }

  return {
    getActiveGoalId,
    syncGoalWaitBarrierOnSessionOpen,
    clearGoalWaitBarrierIfDone,
  };
}
