import {
  type BotDockState,
  CreateBotGoalInputSchema,
  type GoalSnapshot,
  PatchBotGoalInputSchema,
} from "@openbot/shared/bot-dock";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { AppVariables } from "../auth/guards";
import {
  BotGoalNotFoundError,
  type BotGoalsStore,
  BotGoalValidationError,
} from "./goals-store";
import type { BotTodosStore } from "./todos-store";

const CHAT_CSRF_HEADER = "X-BotOS-Chat";
const CHAT_CSRF_VALUE = "1";
const MAX_GOAL_BODY_BYTES = 16 * 1024;
const MUTATING_METHODS = new Set(["POST", "PATCH", "PUT", "DELETE"]);

export type BotDockRouteDeps = {
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  todosStore: BotTodosStore;
  goalsStore: BotGoalsStore;
  /** Verify the signed-in user can access `botId` (fail closed with 404 when false). */
  canAccessBot: (
    actor: AppVariables["actor"],
    botId: string,
  ) => Promise<boolean>;
  resolveOrganizationId: (
    context: Context<{ Variables: AppVariables }>,
  ) => string;
  onGoalUpdated?: (userId: string, botId: string, goal: GoalSnapshot) => void;
  /** Optional hook invoked when `goal.resume` or `goal.unwait` leaves the goal active with no wait barrier. */
  onGoalResumed?: (
    userId: string,
    botId: string,
    goal: GoalSnapshot,
  ) => void | Promise<void>;
};

export function createBotDockRoutes(deps: BotDockRouteDeps) {
  const app = new Hono<{ Variables: AppVariables }>();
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
        orgId: deps.resolveOrganizationId(context),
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
      if (
        (parsed.data.action === "goal.resume" ||
          parsed.data.action === "goal.unwait") &&
        goal.status === "active" &&
        !goal.wait_barrier
      ) {
        void Promise.resolve(deps.onGoalResumed?.(actor.id, botId, goal)).catch(
          () => {},
        );
      }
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
