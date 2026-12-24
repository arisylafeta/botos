import { randomUUID } from "node:crypto";
import {
  BOT_DOCK_LIMITS,
  type BotDockState,
  type CreateBotGoalInput,
  CreateBotGoalInputSchema,
  type GoalContract,
  type GoalSnapshot,
  type GoalVerdict,
  type GoalWaitBarrier,
  type PatchBotGoalInput,
  PatchBotGoalInputSchema,
} from "@openbot/shared/bot-dock";
import { sanitizeRunError } from "@openbot/shared/run-error";
import { and, desc, eq, inArray } from "drizzle-orm";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { AppVariables } from "../auth/guards";
import { CHAT_CSRF_HEADER, CHAT_CSRF_VALUE } from "../chat/types";
import type { Database } from "../db/client";
import { type BotGoalRow, botGoals } from "../db/schema/bot-dock";
import type { BotTodosStore } from "./todo-tool";

const MAX_GOAL_BODY_BYTES = 16_384;
const MAX_CONSECUTIVE_JUDGE_ERRORS = 3;
const MUTATING_METHODS = new Set(["POST", "PATCH", "PUT", "DELETE"]);

export class BotGoalNotFoundError extends Error {
  constructor(botId: string) {
    super(`No active goal found for Bot ${botId}.`);
    this.name = "BotGoalNotFoundError";
  }
}

export class BotGoalValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BotGoalValidationError";
  }
}

function emptyContract(): GoalContract {
  return {
    outcome: "",
    verification: "",
    constraints: "",
    boundaries: "",
    stop_when: "",
  };
}

function rowToSnapshot(row: BotGoalRow): GoalSnapshot {
  return {
    id: row.id,
    botId: row.botId,
    title: row.title,
    status: row.status,
    turns_used: row.turnsUsed,
    max_turns: row.maxTurns,
    contract: {
      ...emptyContract(),
      ...(row.contract ?? {}),
    },
    subgoals: Array.isArray(row.subgoals) ? row.subgoals : [],
    gates: [],
    ...(row.pausedReason ? { paused_reason: row.pausedReason } : {}),
    ...(row.lastVerdict ? { last_verdict: row.lastVerdict } : {}),
    ...(row.lastReason ? { last_reason: row.lastReason } : {}),
    wait_barrier: row.waitBarrier ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export type BotGoalJudgeRecordUpdate = {
  turnsUsed: number;
  status: GoalSnapshot["status"];
  lastVerdict?: GoalVerdict;
  lastReason?: string;
  pausedReason?: string | null;
  waitBarrier?: GoalWaitBarrier | null;
};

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
  recordTurnOutcome(
    userId: string,
    goalId: string,
    update: BotGoalJudgeRecordUpdate,
  ): Promise<GoalSnapshot | null>;
};

function applyGoalPatch(
  current: GoalSnapshot,
  patch: PatchBotGoalInput,
  nowIso: string,
): GoalSnapshot {
  const next: GoalSnapshot = {
    ...current,
    subgoals: [...current.subgoals],
    updatedAt: nowIso,
  };

  switch (patch.action) {
    case "goal.pause":
      next.status = "paused";
      next.paused_reason = patch.reason?.trim() || "Paused by you";
      break;
    case "goal.resume":
      next.status = "active";
      delete next.paused_reason;
      next.wait_barrier = null;
      if (patch.maxTurns !== undefined) {
        next.max_turns = patch.maxTurns;
      } else if (next.turns_used >= next.max_turns) {
        next.max_turns = Math.min(
          BOT_DOCK_LIMITS.maxGoalTurns,
          next.turns_used + BOT_DOCK_LIMITS.defaultGoalTurns,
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
        delete next.paused_reason;
      }
      break;
    case "subgoal.add":
      if (next.subgoals.length >= BOT_DOCK_LIMITS.maxSubgoals) {
        throw new BotGoalValidationError(
          `A goal can hold at most ${BOT_DOCK_LIMITS.maxSubgoals} requirements.`,
        );
      }
      next.subgoals.push(patch.text);
      break;
    case "subgoal.remove":
      if (patch.index < 0 || patch.index >= next.subgoals.length) {
        throw new BotGoalValidationError("Requirement index out of bounds.");
      }
      next.subgoals.splice(patch.index, 1);
      break;
  }

  return next;
}

export function createBotGoalsStore(
  database: Database,
  options: { now?: () => Date } = {},
): BotGoalsStore {
  const now = options.now ?? (() => new Date());

  return {
    async getLatestForOwner(userId, botId) {
      const [row] = await database
        .select()
        .from(botGoals)
        .where(
          and(
            eq(botGoals.userId, userId),
            eq(botGoals.botId, botId),
            inArray(botGoals.status, ["active", "paused", "done"]),
          ),
        )
        .orderBy(desc(botGoals.updatedAt))
        .limit(1);
      return row ? rowToSnapshot(row) : null;
    },

    async createForOwner({ userId, orgId, botId, goal }) {
      const parsed = CreateBotGoalInputSchema.safeParse(goal);
      if (!parsed.success) {
        throw new BotGoalValidationError(
          parsed.error.issues[0]?.message ?? "Invalid goal input.",
        );
      }
      const timestamp = now();
      return database.transaction(async (tx) => {
        // Clear any previous non-cleared goal for this Bot so there is one standing goal at a time.
        await tx
          .update(botGoals)
          .set({ status: "cleared", waitBarrier: null, updatedAt: timestamp })
          .where(
            and(
              eq(botGoals.userId, userId),
              eq(botGoals.botId, botId),
              inArray(botGoals.status, ["active", "paused", "done"]),
            ),
          );

        const [inserted] = await tx
          .insert(botGoals)
          .values({
            botId,
            orgId,
            userId,
            title: parsed.data.title,
            status: "active",
            turnsUsed: 0,
            maxTurns: parsed.data.maxTurns,
            contract: {
              outcome: parsed.data.outcome ?? "",
              verification: parsed.data.verification ?? "",
              constraints: parsed.data.constraints ?? "",
              boundaries: parsed.data.boundaries ?? "",
              stop_when: parsed.data.stopWhen ?? "",
            },
            subgoals: parsed.data.subgoals ?? [],
            pausedReason: null,
            lastVerdict: null,
            lastReason: null,
            waitBarrier: null,
            createdAt: timestamp,
            updatedAt: timestamp,
          })
          .returning();
        if (!inserted) throw new Error("Failed to create bot goal.");
        return rowToSnapshot(inserted);
      });
    },

    async patchForOwner(userId, botId, patch) {
      const parsed = PatchBotGoalInputSchema.safeParse(patch);
      if (!parsed.success) {
        throw new BotGoalValidationError(
          parsed.error.issues[0]?.message ?? "Invalid goal update.",
        );
      }
      const current = await this.getLatestForOwner(userId, botId);
      if (!current) throw new BotGoalNotFoundError(botId);

      const timestamp = now();
      const next = applyGoalPatch(
        current,
        parsed.data,
        timestamp.toISOString(),
      );

      const [updated] = await database
        .update(botGoals)
        .set({
          status: next.status,
          maxTurns: next.max_turns,
          subgoals: next.subgoals,
          pausedReason: next.paused_reason ?? null,
          waitBarrier: next.wait_barrier ?? null,
          updatedAt: timestamp,
        })
        .where(and(eq(botGoals.id, current.id), eq(botGoals.userId, userId)))
        .returning();

      if (!updated) throw new BotGoalNotFoundError(botId);
      return rowToSnapshot(updated);
    },

    async recordTurnOutcome(userId, goalId, update) {
      const timestamp = now();
      const [updated] = await database
        .update(botGoals)
        .set({
          turnsUsed: update.turnsUsed,
          status: update.status,
          ...(update.lastVerdict !== undefined
            ? { lastVerdict: update.lastVerdict }
            : {}),
          ...(update.lastReason !== undefined
            ? { lastReason: update.lastReason }
            : {}),
          ...(update.pausedReason !== undefined
            ? { pausedReason: update.pausedReason }
            : {}),
          ...(update.waitBarrier !== undefined
            ? { waitBarrier: update.waitBarrier }
            : {}),
          updatedAt: timestamp,
        })
        .where(and(eq(botGoals.id, goalId), eq(botGoals.userId, userId)))
        .returning();
      return updated ? rowToSnapshot(updated) : null;
    },
  };
}

export function createInMemoryBotGoalsStore(
  options: { now?: () => Date } = {},
): BotGoalsStore {
  const now = options.now ?? (() => new Date());
  const rows = new Map<string, { userId: string; goal: GoalSnapshot }>();

  return {
    async getLatestForOwner(userId, botId) {
      const candidates = [...rows.values()]
        .filter(
          (entry) =>
            entry.userId === userId &&
            entry.goal.botId === botId &&
            entry.goal.status !== "cleared",
        )
        .sort(
          (a, b) => Date.parse(b.goal.updatedAt) - Date.parse(a.goal.updatedAt),
        );
      return candidates[0] ? structuredClone(candidates[0].goal) : null;
    },

    async createForOwner({ userId, botId, goal }) {
      const parsed = CreateBotGoalInputSchema.safeParse(goal);
      if (!parsed.success) {
        throw new BotGoalValidationError(
          parsed.error.issues[0]?.message ?? "Invalid goal input.",
        );
      }
      const iso = now().toISOString();
      for (const entry of rows.values()) {
        if (entry.userId === userId && entry.goal.botId === botId) {
          entry.goal.status = "cleared";
          entry.goal.wait_barrier = null;
          entry.goal.updatedAt = iso;
        }
      }
      const id = randomUUID();
      const snapshot: GoalSnapshot = {
        id,
        botId,
        title: parsed.data.title,
        status: "active",
        turns_used: 0,
        max_turns: parsed.data.maxTurns,
        contract: {
          outcome: parsed.data.outcome ?? "",
          verification: parsed.data.verification ?? "",
          constraints: parsed.data.constraints ?? "",
          boundaries: parsed.data.boundaries ?? "",
          stop_when: parsed.data.stopWhen ?? "",
        },
        subgoals: parsed.data.subgoals ?? [],
        gates: [],
        wait_barrier: null,
        createdAt: iso,
        updatedAt: iso,
      };
      rows.set(id, { userId, goal: snapshot });
      return structuredClone(snapshot);
    },

    async patchForOwner(userId, botId, patch) {
      const parsed = PatchBotGoalInputSchema.safeParse(patch);
      if (!parsed.success) {
        throw new BotGoalValidationError(
          parsed.error.issues[0]?.message ?? "Invalid goal update.",
        );
      }
      const current = await this.getLatestForOwner(userId, botId);
      if (!current) throw new BotGoalNotFoundError(botId);
      const next = applyGoalPatch(current, parsed.data, now().toISOString());
      rows.set(current.id, { userId, goal: next });
      return structuredClone(next);
    },

    async recordTurnOutcome(userId, goalId, update) {
      const entry = rows.get(goalId);
      if (!entry || entry.userId !== userId) return null;
      const next: GoalSnapshot = {
        ...entry.goal,
        turns_used: update.turnsUsed,
        status: update.status,
        ...(update.lastVerdict !== undefined
          ? { last_verdict: update.lastVerdict }
          : {}),
        ...(update.lastReason !== undefined
          ? { last_reason: update.lastReason }
          : {}),
        ...(update.waitBarrier !== undefined
          ? { wait_barrier: update.waitBarrier }
          : {}),
        updatedAt: now().toISOString(),
      };
      if (update.pausedReason === null) delete next.paused_reason;
      else if (update.pausedReason !== undefined)
        next.paused_reason = update.pausedReason;
      rows.set(goalId, { userId, goal: next });
      return structuredClone(next);
    },
  };
}

// ── Hermes 4-Verdict Post-Turn Goal Judge ─────────────────────────────────────

export type GoalJudgeFn = (input: {
  goal: GoalSnapshot;
  assistantText: string;
}) => Promise<{ verdict: GoalVerdict; reason: string }>;

export type EvaluateBotGoalTurnResult = {
  goal: GoalSnapshot | null;
  shouldContinue: boolean;
  continuationMessage?: string;
};

export function createBotGoalController(deps: {
  goalsStore: BotGoalsStore;
  judge: GoalJudgeFn;
  onGoalUpdated?: (userId: string, botId: string, goal: GoalSnapshot) => void;
  onGoalEscalate?: (input: {
    userId: string;
    botId: string;
    channelId: string | null;
    goal: GoalSnapshot;
    verdict: "done" | "blocked";
    reason: string;
  }) => void;
}) {
  const consecutiveJudgeErrors = new Map<string, number>();

  return {
    async evaluateTurn(input: {
      userId: string;
      botId: string;
      channelId?: string | null;
      assistantText: string;
      hasActiveSubagents?: boolean;
      hasPendingApprovals?: boolean;
      hasPreemptingUserMessage?: boolean;
    }): Promise<EvaluateBotGoalTurnResult> {
      const goal = await deps.goalsStore.getLatestForOwner(
        input.userId,
        input.botId,
      );
      if (!goal || goal.status !== "active") {
        return { goal, shouldContinue: false };
      }

      const nextTurns = goal.turns_used + 1;

      // 1. Sub-agent / approval wait barrier: park cleanly on `wait` without burning judge calls.
      if (input.hasActiveSubagents || input.hasPendingApprovals) {
        const reason = input.hasPendingApprovals
          ? "Waiting for your approval before continuing."
          : "Waiting for running sub-agents to finish.";
        const updated = await deps.goalsStore.recordTurnOutcome(
          input.userId,
          goal.id,
          {
            turnsUsed: nextTurns,
            status: "active",
            lastVerdict: "wait",
            lastReason: reason,
            waitBarrier: {
              type: "session",
              target: input.hasPendingApprovals ? "approval" : "subagents",
              reason,
            },
          },
        );
        if (updated) {
          deps.onGoalUpdated?.(input.userId, input.botId, updated);
        }
        return { goal: updated, shouldContinue: false };
      }

      // 2. Real user message preempts autonomous continuation.
      if (input.hasPreemptingUserMessage) {
        const updated = await deps.goalsStore.recordTurnOutcome(
          input.userId,
          goal.id,
          {
            turnsUsed: nextTurns,
            status: "active",
            waitBarrier: null,
          },
        );
        if (updated) {
          deps.onGoalUpdated?.(input.userId, input.botId, updated);
        }
        return { goal: updated, shouldContinue: false };
      }

      // 3. Turn budget exhausted -> auto-pause cleanly.
      if (nextTurns >= goal.max_turns) {
        const reason = `Turn budget used (${nextTurns}/${goal.max_turns}).`;
        const updated = await deps.goalsStore.recordTurnOutcome(
          input.userId,
          goal.id,
          {
            turnsUsed: nextTurns,
            status: "paused",
            lastVerdict: "blocked",
            lastReason: reason,
            pausedReason: "budget used",
            waitBarrier: null,
          },
        );
        if (updated) {
          deps.onGoalUpdated?.(input.userId, input.botId, updated);
          deps.onGoalEscalate?.({
            userId: input.userId,
            botId: input.botId,
            channelId: input.channelId ?? null,
            goal: updated,
            verdict: "blocked",
            reason,
          });
        }
        return { goal: updated, shouldContinue: false };
      }

      // 4. Invoke 4-verdict aux judge (`done | blocked | continue | wait`) with 3-error auto-pause.
      let verdict: GoalVerdict;
      let reason: string;
      try {
        const judged = await deps.judge({
          goal: { ...goal, turns_used: nextTurns },
          assistantText: input.assistantText,
        });
        consecutiveJudgeErrors.delete(goal.id);
        verdict = judged.verdict;
        reason = judged.reason.trim().slice(0, 600);
      } catch (error) {
        const errCount = (consecutiveJudgeErrors.get(goal.id) ?? 0) + 1;
        consecutiveJudgeErrors.set(goal.id, errCount);
        const safeErr = sanitizeRunError(
          error instanceof Error ? error.message : String(error),
        );
        if (errCount >= MAX_CONSECUTIVE_JUDGE_ERRORS) {
          consecutiveJudgeErrors.delete(goal.id);
          const pausedReason = `Paused after ${MAX_CONSECUTIVE_JUDGE_ERRORS} consecutive judge errors: ${safeErr}`;
          const updated = await deps.goalsStore.recordTurnOutcome(
            input.userId,
            goal.id,
            {
              turnsUsed: nextTurns,
              status: "paused",
              lastVerdict: "blocked",
              lastReason: pausedReason.slice(0, 600),
              pausedReason: pausedReason.slice(0, 400),
              waitBarrier: null,
            },
          );
          if (updated) {
            deps.onGoalUpdated?.(input.userId, input.botId, updated);
            deps.onGoalEscalate?.({
              userId: input.userId,
              botId: input.botId,
              channelId: input.channelId ?? null,
              goal: updated,
              verdict: "blocked",
              reason: pausedReason,
            });
          }
          return { goal: updated, shouldContinue: false };
        }
        const updated = await deps.goalsStore.recordTurnOutcome(
          input.userId,
          goal.id,
          {
            turnsUsed: nextTurns,
            status: "active",
            lastReason:
              `Judge error (${errCount}/${MAX_CONSECUTIVE_JUDGE_ERRORS}): ${safeErr}`.slice(
                0,
                600,
              ),
          },
        );
        if (updated) {
          deps.onGoalUpdated?.(input.userId, input.botId, updated);
        }
        return { goal: updated, shouldContinue: false };
      }

      if (verdict === "done") {
        const updated = await deps.goalsStore.recordTurnOutcome(
          input.userId,
          goal.id,
          {
            turnsUsed: nextTurns,
            status: "done",
            lastVerdict: "done",
            lastReason: reason || "Goal completed.",
            pausedReason: null,
            waitBarrier: null,
          },
        );
        if (updated) {
          deps.onGoalUpdated?.(input.userId, input.botId, updated);
          deps.onGoalEscalate?.({
            userId: input.userId,
            botId: input.botId,
            channelId: input.channelId ?? null,
            goal: updated,
            verdict: "done",
            reason: reason || "Goal completed.",
          });
        }
        return { goal: updated, shouldContinue: false };
      }

      if (verdict === "blocked") {
        const updated = await deps.goalsStore.recordTurnOutcome(
          input.userId,
          goal.id,
          {
            turnsUsed: nextTurns,
            status: "paused",
            lastVerdict: "blocked",
            lastReason: reason || "Goal is blocked and needs your input.",
            pausedReason: reason || "Blocked",
            waitBarrier: null,
          },
        );
        if (updated) {
          deps.onGoalUpdated?.(input.userId, input.botId, updated);
          deps.onGoalEscalate?.({
            userId: input.userId,
            botId: input.botId,
            channelId: input.channelId ?? null,
            goal: updated,
            verdict: "blocked",
            reason: reason || "Goal is blocked and needs your input.",
          });
        }
        return { goal: updated, shouldContinue: false };
      }

      if (verdict === "wait") {
        const updated = await deps.goalsStore.recordTurnOutcome(
          input.userId,
          goal.id,
          {
            turnsUsed: nextTurns,
            status: "active",
            lastVerdict: "wait",
            lastReason: reason || "Waiting for external work to finish.",
            waitBarrier: {
              type: "session",
              target: "external",
              reason: reason || "Waiting for external work to finish.",
            },
          },
        );
        if (updated) {
          deps.onGoalUpdated?.(input.userId, input.botId, updated);
        }
        return { goal: updated, shouldContinue: false };
      }

      // `continue`: append cache-safe continuation message (never mutating the system prompt).
      const updated = await deps.goalsStore.recordTurnOutcome(
        input.userId,
        goal.id,
        {
          turnsUsed: nextTurns,
          status: "active",
          lastVerdict: "continue",
          lastReason: reason || "Continuing toward goal.",
          waitBarrier: null,
        },
      );
      if (updated) {
        deps.onGoalUpdated?.(input.userId, input.botId, updated);
      }
      const continuationMessage = [
        `[Continuing toward your standing goal] "${goal.title}" (turn ${nextTurns + 1} of ${goal.max_turns}).`,
        reason ? `Next focus: ${reason}` : "",
      ]
        .filter(Boolean)
        .join(" ");

      return {
        goal: updated,
        shouldContinue: true,
        continuationMessage,
      };
    },
  };
}

// ── Owner-Scoped REST Routes (`/api/bots/:botId/dock` & `/goal`) ──────────────

export type BotDockRouteDeps = {
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  todosStore: BotTodosStore;
  goalsStore: BotGoalsStore;
  /** Verify the signed-in user can access `botId` (fail closed with 404 when false). */
  canAccessBot: (
    actor: AppVariables["actor"],
    botId: string,
  ) => Promise<boolean>;
  resolveOrganizationId?: (
    context: Context<{ Variables: AppVariables }>,
  ) => string;
  onGoalUpdated?: (userId: string, botId: string, goal: GoalSnapshot) => void;
};

export function createBotDockRoutes(deps: BotDockRouteDeps) {
  const app = new Hono<{ Variables: AppVariables }>();
  const resolveOrg = deps.resolveOrganizationId ?? (() => "default");
  const mutationLimit = bodyLimit({
    maxSize: MAX_GOAL_BODY_BYTES,
    onError: (c) =>
      c.json({ error: "Request body exceeds 16 KiB limit." }, 413),
  });

  const csrfGuard: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    if (
      MUTATING_METHODS.has(context.req.method) &&
      context.req.header(CHAT_CSRF_HEADER) !== CHAT_CSRF_VALUE
    ) {
      return context.json({ error: "Invalid bot dock request." }, 403);
    }
    await next();
  };

  // Scope middleware strictly to dock/goal paths so other `/api/bots/*` mounts
  // (such as signed unauthenticated `/:botId/avatar.png`) are never shadowed.
  app.use("/:botId/dock", deps.requireUser, csrfGuard);
  app.use("/:botId/goal", deps.requireUser, csrfGuard);

  // GET /api/bots/:botId/dock
  app.get("/:botId/dock", async (context) => {
    context.header("Cache-Control", "no-store");
    const botId = context.req.param("botId") ?? "";
    const actor = context.var.actor;
    if (!botId.trim() || !(await deps.canAccessBot(actor, botId))) {
      return context.json({ error: "Bot not found." }, 404);
    }
    const [goal, todosState] = await Promise.all([
      deps.goalsStore.getLatestForOwner(actor.id, botId),
      deps.todosStore.getForOwner(actor.id, botId),
    ]);
    const payload: BotDockState = {
      botId,
      goal,
      todos: todosState.todos,
      revision: todosState.revision,
    };
    return context.json(payload);
  });

  // POST /api/bots/:botId/goal
  app.post("/:botId/goal", mutationLimit, async (context) => {
    context.header("Cache-Control", "no-store");
    const botId = context.req.param("botId") ?? "";
    const actor = context.var.actor;
    if (!botId.trim() || !(await deps.canAccessBot(actor, botId))) {
      return context.json({ error: "Bot not found." }, 404);
    }
    const rawBody: unknown = await context.req.json().catch(() => null);
    const parsed = CreateBotGoalInputSchema.safeParse(rawBody);
    if (!parsed.success) {
      return context.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid goal input." },
        400,
      );
    }
    try {
      const goal = await deps.goalsStore.createForOwner({
        userId: actor.id,
        orgId: resolveOrg(context),
        botId,
        goal: parsed.data,
      });
      deps.onGoalUpdated?.(actor.id, botId, goal);
      return context.json({ goal }, 201);
    } catch (error) {
      if (error instanceof BotGoalValidationError) {
        return context.json({ error: error.message }, 400);
      }
      throw error;
    }
  });

  // PATCH /api/bots/:botId/goal
  app.patch("/:botId/goal", mutationLimit, async (context) => {
    context.header("Cache-Control", "no-store");
    const botId = context.req.param("botId") ?? "";
    const actor = context.var.actor;
    if (!botId.trim() || !(await deps.canAccessBot(actor, botId))) {
      return context.json({ error: "Bot not found." }, 404);
    }
    const rawBody: unknown = await context.req.json().catch(() => null);
    const parsed = PatchBotGoalInputSchema.safeParse(rawBody);
    if (!parsed.success) {
      return context.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid goal action." },
        400,
      );
    }
    try {
      const goal = await deps.goalsStore.patchForOwner(
        actor.id,
        botId,
        parsed.data,
      );
      deps.onGoalUpdated?.(actor.id, botId, goal);
      return context.json({ goal });
    } catch (error) {
      if (error instanceof BotGoalNotFoundError) {
        return context.json({ error: error.message }, 404);
      }
      if (error instanceof BotGoalValidationError) {
        return context.json({ error: error.message }, 400);
      }
      throw error;
    }
  });

  return app;
}
