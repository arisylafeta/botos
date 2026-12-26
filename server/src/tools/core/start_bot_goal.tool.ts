import * as Dock from "@openbot/shared/bot-dock";
import { sanitizeRunError } from "@openbot/shared/run-error";
import { brandOrgScope, defineTool, z } from "@openbot/toolkit/tool";
import * as Store from "../../bot-dock/goals-store";
import type { PiRuntimeTool } from "../../runtime/pi-agent";

export const START_BOT_GOAL_TOOL = "start_bot_goal";
const L = Dock.BOT_DOCK_LIMITS;
const f = z.string().trim().max(L.maxGoalContractFieldChars);

export const StartBotGoalToolInputSchema = Dock.CreateBotGoalInputSchema.omit({
  stopWhen: true,
})
  .extend({
    outcome: f.min(1, "Goal outcome is required."),
    stop_when: f.optional(),
    maxTurns: z
      .number()
      .int()
      .min(L.minGoalTurns)
      .max(25)
      .default(L.defaultGoalTurns),
  })
  .strict();

export const START_BOT_GOAL_GUIDANCE = `You hold \`${START_BOT_GOAL_TOOL}\` to start an active standing goal docked above the composer.
- Ask 2–3 clarifying questions if outcome, verification, or constraints are missing.
- Call \`${START_BOT_GOAL_TOOL}\` with a crisp title and contract, then plan with \`todo_list\`. Never confuse with \`create_goal\`.`;

export type StartBotGoalDeps = {
  readonly store: Store.BotGoalsStore;
  readonly botId: string;
  readonly orgId: string;
  readonly userId: string;
  readonly onGoalUpdated?: (
    userId: string,
    botId: string,
    goal: Dock.GoalSnapshot,
  ) => void;
};

type GoalToolOutput =
  | { ok: true; goal: Dock.GoalSnapshot }
  | { ok: false; error: string };

const startBotGoalTool = defineTool<
  typeof StartBotGoalToolInputSchema,
  StartBotGoalDeps,
  GoalToolOutput
>({
  name: "start_bot_goal",
  label: "Start a Bot goal",
  toolset: "core",
  deferred: true,
  description: "Start an active multi-turn standing goal above the composer.",
  promptSnippet: "Start a multi-turn standing goal docked above the composer.",
  promptGuidelines: [
    "Clarify outcome, verification, and constraints before starting.",
    "Pair with todo_list to track substeps; distinct from create_goal.",
  ],
  access: "write",
  actionKind: "publishing",
  input: StartBotGoalToolInputSchema,
  async execute(args, ctx) {
    const { store, botId, orgId, userId, onGoalUpdated } = ctx.deps;
    const { stop_when: stopWhen, ...rest } = args;
    const goalInput = stopWhen ? { ...rest, stopWhen } : rest;
    try {
      const goal = await store.createForOwner({
        userId,
        orgId,
        botId,
        goal: goalInput,
      });
      onGoalUpdated?.(userId, botId, goal);
      ctx.emitCustomEvent?.("goal.updated", { botId, goal });
      const details: GoalToolOutput = { ok: true, goal };
      return { content: JSON.stringify(details), details };
    } catch (e) {
      const isV = e instanceof Store.BotGoalValidationError;
      const m = e instanceof Error ? e.message : String(e);
      const details: GoalToolOutput = {
        ok: false,
        error: isV ? e.message : sanitizeRunError(m),
      };
      return { content: JSON.stringify(details), details };
    }
  },
});

export default startBotGoalTool;

export const createStartBotGoalTool = (
  deps: StartBotGoalDeps,
): PiRuntimeTool => ({
  name: START_BOT_GOAL_TOOL,
  description: startBotGoalTool.description,
  parameters: StartBotGoalToolInputSchema,
  execute: async (raw, ex) => {
    const p = StartBotGoalToolInputSchema.safeParse(raw ?? {});
    if (!p.success) {
      return { ok: false, error: p.error.issues[0]?.message ?? "Bad args." };
    }
    const res = await startBotGoalTool.execute(p.data, {
      scope: brandOrgScope({
        orgId: deps.orgId || "default",
        actorId: deps.userId || "system",
        role: "user",
      }),
      signal: ex?.abortSignal ?? new AbortController().signal,
      deps,
      safeFetch: fetch,
      emitCustomEvent: ex?.emitCustomEvent,
    });
    return res.details ?? { ok: false, error: "Goal creation failed." };
  },
});
