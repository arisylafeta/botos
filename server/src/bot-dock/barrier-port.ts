import type { GoalWaitBarrier } from "@openbot/shared/bot-dock";
import type { BotGoalsStore } from "./goals-store";

/**
 * Narrow boundary between interactive session goals (`bot-dock/`) and external async
 * orchestrators (subagents, background-agents, automation turns).
 */
export interface GoalBarrierPort {
  setWaitBarrier(
    userId: string,
    botId: string,
    barrier: GoalWaitBarrier,
  ): Promise<void>;
  clearWaitBarrierIfMatches(
    userId: string,
    botId: string,
    target: string,
  ): Promise<void>;
  /** Returns the active goal id for `(userId, botId)`, or null when none is active. */
  getActiveGoalId?(userId: string, botId: string): Promise<string | null>;
  /** Clears a matching wait barrier and reports whether a barrier was actually lifted. */
  clearWaitBarrierAndReport?(
    userId: string,
    botId: string,
    target: string,
  ): Promise<boolean>;
}

/** Adapts `BotGoalsStore` onto the narrow `GoalBarrierPort` contract. */
export function createGoalBarrierPort(
  store: Pick<
    BotGoalsStore,
    "getLatestForOwner" | "setWaitBarrierForOwner" | "clearWaitBarrierIfMatches"
  >,
): GoalBarrierPort {
  return {
    async setWaitBarrier(userId, botId, barrier) {
      await store.setWaitBarrierForOwner(userId, botId, barrier);
    },
    async clearWaitBarrierIfMatches(userId, botId, target) {
      await store.clearWaitBarrierIfMatches(userId, botId, target);
    },
    async getActiveGoalId(userId, botId) {
      const goal = await store.getLatestForOwner(userId, botId);
      return goal?.status === "active" ? goal.id : null;
    },
    async clearWaitBarrierAndReport(userId, botId, target) {
      const cleared = await store.clearWaitBarrierIfMatches(
        userId,
        botId,
        target,
      );
      return cleared !== null;
    },
  };
}
