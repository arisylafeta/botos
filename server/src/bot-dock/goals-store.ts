import { randomUUID } from "node:crypto";
import {
  BOT_DOCK_LIMITS,
  type CreateBotGoalInput,
  type GoalContract,
  type GoalSnapshot,
  type GoalStatus,
  type GoalVerdict,
  type GoalWaitBarrier,
  type PatchBotGoalInput,
} from "@openbot/shared/bot-dock";
import { redactSecrets } from "@openbot/shared/run-error";
import { and, desc, eq, ne } from "drizzle-orm";
import type { Database } from "../db/client";
import { type BotGoalRow, botGoals } from "../db/schema/bot-dock";

export class BotGoalNotFoundError extends Error {
  constructor(message = "No active goal found for this Bot.") {
    super(message);
    this.name = "BotGoalNotFoundError";
  }
}

export class BotGoalValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BotGoalValidationError";
  }
}

export type BotGoalsStore = {
  getLatestForOwner(
    userId: string,
    botId: string,
  ): Promise<GoalSnapshot | null>;
  createForOwner(input: {
    userId: string;
    orgId: string;
    botId: string;
    goal: CreateBotGoalInput;
  }): Promise<GoalSnapshot>;
  patchForOwner(
    userId: string,
    botId: string,
    patch: PatchBotGoalInput,
  ): Promise<GoalSnapshot>;
  /**
   * CAS-guarded turn outcome writer: only updates when `status = 'active'` AND
   * `turns_used = expectedTurnsUsed` so a concurrent pause/clear/turn can never be overwritten.
   */
  recordTurnOutcome(
    userId: string,
    goalId: string,
    outcome: {
      expectedTurnsUsed: number;
      turnsUsed: number;
      status: GoalStatus;
      lastVerdict?: GoalVerdict | null;
      lastReason?: string;
      pausedReason?: string | null;
      waitBarrier?: GoalWaitBarrier | null;
    },
  ): Promise<GoalSnapshot | null>;
  /** Lifts any active wait barrier for `(userId, botId)` without touching `turns_used`. */
  clearWaitBarrierForOwner(
    userId: string,
    botId: string,
  ): Promise<GoalSnapshot | null>;
  /** Sets a wait barrier on the active goal for `(userId, botId)` without consuming `turns_used`. */
  setWaitBarrierForOwner(
    userId: string,
    botId: string,
    barrier: GoalWaitBarrier,
  ): Promise<GoalSnapshot | null>;
  /**
   * Lifts the active wait barrier ONLY when `wait_barrier.target === target`, so unrelated
   * `"until"`, `"approval"`, or `"subagents"` barriers are never clobbered.
   */
  clearWaitBarrierIfMatches(
    userId: string,
    botId: string,
    target: string,
  ): Promise<GoalSnapshot | null>;
};

export function emptyContract(partial?: Partial<GoalContract>): GoalContract {
  return {
    outcome: redactSecrets(partial?.outcome?.trim() ?? ""),
    verification: redactSecrets(partial?.verification?.trim() ?? ""),
    constraints: redactSecrets(partial?.constraints?.trim() ?? ""),
    boundaries: redactSecrets(partial?.boundaries?.trim() ?? ""),
    stop_when: redactSecrets(partial?.stop_when?.trim() ?? ""),
  };
}

function toGoalSnapshot(row: BotGoalRow): GoalSnapshot {
  return {
    id: row.id,
    botId: row.botId,
    title: row.title,
    status: row.status,
    turns_used: row.turnsUsed,
    max_turns: row.maxTurns,
    contract: emptyContract(row.contract),
    subgoals: Array.isArray(row.subgoals) ? row.subgoals : [],
    gates: [],
    paused_reason: row.pausedReason ?? undefined,
    last_verdict: row.lastVerdict ?? undefined,
    last_reason: row.lastReason ?? undefined,
    wait_barrier: row.waitBarrier ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function createBotGoalsStore(
  database: Database,
  options: { now?: () => Date; generateId?: () => string } = {},
): BotGoalsStore {
  const now = options.now ?? (() => new Date());
  const generateId = options.generateId ?? (() => randomUUID());

  return {
    async getLatestForOwner(userId, botId) {
      const [row] = await database
        .select()
        .from(botGoals)
        .where(
          and(
            eq(botGoals.userId, userId),
            eq(botGoals.botId, botId),
            ne(botGoals.status, "cleared"),
          ),
        )
        .orderBy(desc(botGoals.updatedAt))
        .limit(1);
      return row ? toGoalSnapshot(row) : null;
    },

    async createForOwner(input) {
      const timestamp = now();
      const id = generateId();
      const title = redactSecrets(input.goal.title.trim()).slice(
        0,
        BOT_DOCK_LIMITS.maxGoalTitleChars,
      );
      const maxTurns = input.goal.maxTurns ?? BOT_DOCK_LIMITS.defaultGoalTurns;
      const contract = emptyContract({
        outcome: input.goal.outcome,
        verification: input.goal.verification,
        constraints: input.goal.constraints,
        boundaries: input.goal.boundaries,
        stop_when: input.goal.stopWhen,
      });
      const subgoals = (input.goal.subgoals ?? [])
        .map((s) =>
          redactSecrets(s.trim()).slice(0, BOT_DOCK_LIMITS.maxSubgoalChars),
        )
        .filter(Boolean)
        .slice(0, BOT_DOCK_LIMITS.maxSubgoals);

      return database.transaction(async (tx) => {
        // Mark any prior non-cleared goal for this (user, bot) as cleared before inserting.
        await tx
          .update(botGoals)
          .set({ status: "cleared", updatedAt: timestamp })
          .where(
            and(
              eq(botGoals.userId, input.userId),
              eq(botGoals.botId, input.botId),
              ne(botGoals.status, "cleared"),
            ),
          );

        const [inserted] = await tx
          .insert(botGoals)
          .values({
            id,
            botId: input.botId,
            orgId: input.orgId,
            userId: input.userId,
            title,
            status: "active",
            turnsUsed: 0,
            maxTurns,
            lastVerdict: null,
            lastReason: "",
            pausedReason: null,
            contract,
            subgoals,
            gate: null,
            waitBarrier: null,
            createdAt: timestamp,
            updatedAt: timestamp,
          })
          .returning();

        if (!inserted) {
          throw new Error("Failed to persist bot goal.");
        }
        return toGoalSnapshot(inserted);
      });
    },

    async patchForOwner(userId, botId, patch) {
      const [current] = await database
        .select()
        .from(botGoals)
        .where(
          and(
            eq(botGoals.userId, userId),
            eq(botGoals.botId, botId),
            ne(botGoals.status, "cleared"),
          ),
        )
        .orderBy(desc(botGoals.updatedAt))
        .limit(1);

      if (!current) {
        throw new BotGoalNotFoundError();
      }

      const timestamp = now();
      const updates: Partial<typeof botGoals.$inferInsert> = {
        updatedAt: timestamp,
      };

      switch (patch.action) {
        case "goal.pause":
          updates.status = "paused";
          updates.pausedReason = redactSecrets(
            patch.reason?.trim() || "Paused by you",
          ).slice(0, 400);
          break;
        case "goal.resume":
          updates.status = "active";
          updates.pausedReason = null;
          updates.waitBarrier = null;
          if (patch.maxTurns !== undefined) {
            updates.maxTurns = Math.max(current.turnsUsed + 1, patch.maxTurns);
          } else if (current.turnsUsed >= current.maxTurns) {
            updates.maxTurns = Math.min(
              BOT_DOCK_LIMITS.maxGoalTurns,
              current.maxTurns + 5,
            );
          }
          break;
        case "goal.clear":
          updates.status = "cleared";
          updates.waitBarrier = null;
          break;
        case "goal.unwait":
          updates.waitBarrier = null;
          if (current.status === "paused") {
            updates.status = "active";
            updates.pausedReason = null;
          }
          break;
        case "subgoal.add": {
          const existing = Array.isArray(current.subgoals)
            ? current.subgoals
            : [];
          if (existing.length >= BOT_DOCK_LIMITS.maxSubgoals) {
            throw new BotGoalValidationError(
              `Goal already has the maximum of ${BOT_DOCK_LIMITS.maxSubgoals} requirements.`,
            );
          }
          const safeText = redactSecrets(patch.text.trim()).slice(
            0,
            BOT_DOCK_LIMITS.maxSubgoalChars,
          );
          updates.subgoals = [...existing, safeText];
          break;
        }
        case "subgoal.remove": {
          const existing = Array.isArray(current.subgoals)
            ? current.subgoals
            : [];
          if (patch.index < 0 || patch.index >= existing.length) {
            throw new BotGoalValidationError("Requirement index out of range.");
          }
          updates.subgoals = existing.filter((_, idx) => idx !== patch.index);
          break;
        }
      }

      const [updated] = await database
        .update(botGoals)
        .set(updates)
        .where(and(eq(botGoals.id, current.id), eq(botGoals.userId, userId)))
        .returning();

      if (!updated) {
        throw new BotGoalNotFoundError();
      }
      return toGoalSnapshot(updated);
    },

    async recordTurnOutcome(userId, goalId, outcome) {
      const [updated] = await database
        .update(botGoals)
        .set({
          turnsUsed: outcome.turnsUsed,
          status: outcome.status,
          ...(outcome.lastVerdict !== undefined
            ? { lastVerdict: outcome.lastVerdict }
            : {}),
          ...(outcome.lastReason !== undefined
            ? { lastReason: redactSecrets(outcome.lastReason).slice(0, 600) }
            : {}),
          ...(outcome.pausedReason !== undefined
            ? {
                pausedReason:
                  outcome.pausedReason === null
                    ? null
                    : redactSecrets(outcome.pausedReason).slice(0, 400),
              }
            : {}),
          ...(outcome.waitBarrier !== undefined
            ? { waitBarrier: outcome.waitBarrier }
            : {}),
          updatedAt: now(),
        })
        .where(
          and(
            eq(botGoals.id, goalId),
            eq(botGoals.userId, userId),
            eq(botGoals.status, "active"),
            eq(botGoals.turnsUsed, outcome.expectedTurnsUsed),
          ),
        )
        .returning();

      return updated ? toGoalSnapshot(updated) : null;
    },

    async clearWaitBarrierForOwner(userId, botId) {
      const [current] = await database
        .select()
        .from(botGoals)
        .where(
          and(
            eq(botGoals.userId, userId),
            eq(botGoals.botId, botId),
            eq(botGoals.status, "active"),
          ),
        )
        .orderBy(desc(botGoals.updatedAt))
        .limit(1);

      if (!current?.waitBarrier) return null;

      const [updated] = await database
        .update(botGoals)
        .set({ waitBarrier: null, updatedAt: now() })
        .where(
          and(
            eq(botGoals.id, current.id),
            eq(botGoals.userId, userId),
            eq(botGoals.status, "active"),
          ),
        )
        .returning();

      return updated ? toGoalSnapshot(updated) : null;
    },

    async setWaitBarrierForOwner(userId, botId, barrier) {
      const [current] = await database
        .select()
        .from(botGoals)
        .where(
          and(
            eq(botGoals.userId, userId),
            eq(botGoals.botId, botId),
            eq(botGoals.status, "active"),
          ),
        )
        .orderBy(desc(botGoals.updatedAt))
        .limit(1);

      if (!current) return null;

      const [updated] = await database
        .update(botGoals)
        .set({
          waitBarrier: barrier,
          lastVerdict: "wait",
          lastReason: redactSecrets(barrier.reason).slice(0, 600),
          updatedAt: now(),
        })
        .where(
          and(
            eq(botGoals.id, current.id),
            eq(botGoals.userId, userId),
            eq(botGoals.status, "active"),
          ),
        )
        .returning();

      return updated ? toGoalSnapshot(updated) : null;
    },

    async clearWaitBarrierIfMatches(userId, botId, target) {
      const [current] = await database
        .select()
        .from(botGoals)
        .where(
          and(
            eq(botGoals.userId, userId),
            eq(botGoals.botId, botId),
            eq(botGoals.status, "active"),
          ),
        )
        .orderBy(desc(botGoals.updatedAt))
        .limit(1);

      if (!current?.waitBarrier) return null;
      if (
        current.waitBarrier.type !== "session" ||
        current.waitBarrier.target !== target
      ) {
        return null;
      }

      const [updated] = await database
        .update(botGoals)
        .set({ waitBarrier: null, updatedAt: now() })
        .where(
          and(
            eq(botGoals.id, current.id),
            eq(botGoals.userId, userId),
            eq(botGoals.status, "active"),
          ),
        )
        .returning();

      return updated ? toGoalSnapshot(updated) : null;
    },
  };
}
