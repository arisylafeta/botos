import { randomUUID } from "node:crypto";
import { BOT_DOCK_LIMITS, type GoalSnapshot } from "@openbot/shared/bot-dock";
import { redactSecrets } from "@openbot/shared/run-error";
import {
  BotGoalNotFoundError,
  type BotGoalsStore,
  BotGoalValidationError,
  emptyContract,
} from "../../src/bot-dock/goals-store";
import {
  type BotTodosState,
  type BotTodosStore,
  normalizeTodos,
} from "../../src/bot-dock/todos-store";

/**
 * In-memory `BotTodosStore` for unit tests — strictly keyed by `${userId}:${botId}`
 * matching the composite PK `(user_id, bot_id)` in Postgres.
 */
export function createInMemoryBotTodosStore(): BotTodosStore {
  const rows = new Map<string, BotTodosState>();

  return {
    async getForOwner(userId, botId) {
      const key = `${userId}:${botId}`;
      return (
        rows.get(key) ?? {
          botId,
          revision: 0,
          todos: [],
          updatedAt: new Date().toISOString(),
        }
      );
    },

    async saveForOwner(input) {
      const key = `${input.userId}:${input.botId}`;
      const existing = rows.get(key);
      const normalized = normalizeTodos(
        existing?.todos ?? [],
        input.todos,
        input.merge === true,
      );
      const next: BotTodosState = {
        botId: input.botId,
        revision: (existing?.revision ?? 0) + 1,
        todos: normalized,
        updatedAt: new Date().toISOString(),
      };
      rows.set(key, next);
      return next;
    },
  };
}

/**
 * In-memory `BotGoalsStore` for unit tests — enforces CAS on `status === "active"`
 * and `turns_used === expectedTurnsUsed`.
 */
export function createInMemoryBotGoalsStore(): BotGoalsStore {
  const byKey = new Map<string, GoalSnapshot>();

  return {
    async getLatestForOwner(userId, botId) {
      const existing = byKey.get(`${userId}:${botId}`);
      if (!existing || existing.status === "cleared") return null;
      return { ...existing };
    },

    async createForOwner(input) {
      const now = new Date().toISOString();
      const snapshot: GoalSnapshot = {
        id: randomUUID(),
        botId: input.botId,
        title: redactSecrets(input.goal.title.trim()).slice(
          0,
          BOT_DOCK_LIMITS.maxGoalTitleChars,
        ),
        status: "active",
        turns_used: 0,
        max_turns: input.goal.maxTurns ?? BOT_DOCK_LIMITS.defaultGoalTurns,
        last_verdict: undefined,
        last_reason: "",
        paused_reason: undefined,
        contract: emptyContract({
          outcome: input.goal.outcome,
          verification: input.goal.verification,
          constraints: input.goal.constraints,
          boundaries: input.goal.boundaries,
          stop_when: input.goal.stopWhen,
        }),
        subgoals: (input.goal.subgoals ?? [])
          .map((s) =>
            redactSecrets(s.trim()).slice(0, BOT_DOCK_LIMITS.maxSubgoalChars),
          )
          .filter(Boolean)
          .slice(0, BOT_DOCK_LIMITS.maxSubgoals),
        gates: [],
        wait_barrier: null,
        createdAt: now,
        updatedAt: now,
      };
      byKey.set(`${input.userId}:${input.botId}`, snapshot);
      return { ...snapshot };
    },

    async patchForOwner(userId, botId, patch) {
      const key = `${userId}:${botId}`;
      const current = byKey.get(key);
      if (!current || current.status === "cleared") {
        throw new BotGoalNotFoundError();
      }
      const next: GoalSnapshot = {
        ...current,
        subgoals: [...current.subgoals],
        updatedAt: new Date().toISOString(),
      };
      switch (patch.action) {
        case "goal.pause":
          next.status = "paused";
          next.paused_reason = redactSecrets(
            patch.reason?.trim() || "Paused by you",
          ).slice(0, 400);
          break;
        case "goal.resume":
          next.status = "active";
          next.paused_reason = undefined;
          next.wait_barrier = null;
          if (patch.maxTurns !== undefined) {
            next.max_turns = Math.max(next.turns_used + 1, patch.maxTurns);
          } else if (next.turns_used >= next.max_turns) {
            next.max_turns = Math.min(
              BOT_DOCK_LIMITS.maxGoalTurns,
              next.max_turns + 5,
            );
          }
          break;
        case "goal.clear":
          next.status = "cleared";
          next.wait_barrier = null;
          break;
        case "goal.unwait":
          next.wait_barrier = null;
          if (next.status === "paused") {
            next.status = "active";
            next.paused_reason = undefined;
          }
          break;
        case "subgoal.add":
          if (next.subgoals.length >= BOT_DOCK_LIMITS.maxSubgoals) {
            throw new BotGoalValidationError("Max subgoals reached.");
          }
          next.subgoals.push(
            redactSecrets(patch.text.trim()).slice(
              0,
              BOT_DOCK_LIMITS.maxSubgoalChars,
            ),
          );
          break;
        case "subgoal.remove":
          if (patch.index < 0 || patch.index >= next.subgoals.length) {
            throw new BotGoalValidationError("Requirement index out of range.");
          }
          next.subgoals.splice(patch.index, 1);
          break;
      }
      byKey.set(key, next);
      return { ...next };
    },

    async recordTurnOutcome(userId, goalId, outcome) {
      for (const [key, current] of byKey.entries()) {
        if (!key.startsWith(`${userId}:`) || current.id !== goalId) continue;
        // CAS guard (M1)
        if (
          current.status !== "active" ||
          current.turns_used !== outcome.expectedTurnsUsed
        ) {
          return null;
        }
        const next: GoalSnapshot = {
          ...current,
          turns_used: outcome.turnsUsed,
          status: outcome.status,
          last_verdict:
            outcome.lastVerdict !== undefined
              ? (outcome.lastVerdict ?? undefined)
              : current.last_verdict,
          last_reason:
            outcome.lastReason !== undefined
              ? redactSecrets(outcome.lastReason).slice(0, 600)
              : current.last_reason,
          paused_reason:
            outcome.pausedReason !== undefined
              ? outcome.pausedReason === null
                ? undefined
                : redactSecrets(outcome.pausedReason).slice(0, 400)
              : current.paused_reason,
          wait_barrier:
            outcome.waitBarrier !== undefined
              ? outcome.waitBarrier
              : current.wait_barrier,
          updatedAt: new Date().toISOString(),
        };
        byKey.set(key, next);
        return { ...next };
      }
      return null;
    },

    async clearWaitBarrierForOwner(userId, botId) {
      const key = `${userId}:${botId}`;
      const current = byKey.get(key);
      if (current?.status !== "active" || !current.wait_barrier) {
        return null;
      }
      const next: GoalSnapshot = { ...current, wait_barrier: null };
      byKey.set(key, next);
      return { ...next };
    },

    async setWaitBarrierForOwner(userId, botId, barrier) {
      const key = `${userId}:${botId}`;
      const current = byKey.get(key);
      if (current?.status !== "active") {
        return null;
      }
      const next: GoalSnapshot = { ...current, wait_barrier: barrier };
      byKey.set(key, next);
      return { ...next };
    },

    async clearWaitBarrierIfMatches(userId, botId, target) {
      const key = `${userId}:${botId}`;
      const current = byKey.get(key);
      if (
        current?.status !== "active" ||
        current.wait_barrier?.type !== "session" ||
        current.wait_barrier.target !== target
      ) {
        return null;
      }
      const next: GoalSnapshot = { ...current, wait_barrier: null };
      byKey.set(key, next);
      return { ...next };
    },
  };
}
