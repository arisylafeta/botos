import * as Dock from "@openbot/shared/bot-dock";
import { sanitizeRunError } from "@openbot/shared/run-error";
import { z } from "zod";
import * as Store from "../bot-dock/goals-store";
import type { PiRuntimeTool } from "./pi-agent";

export const START_BOT_GOAL_TOOL = "start_bot_goal";
const L = Dock.BOT_DOCK_LIMITS;
const f = z.string().trim().max(L.maxGoalContractFieldChars);
export const StartBotGoalToolInputSchema = Dock.CreateBotGoalInputSchema.omit({
  stopWhen: true,
}).extend({
  outcome: f.min(1, "Goal outcome is required."),
  stop_when: f.optional(),
  maxTurns: z
    .number()
    .int()
    .min(L.minGoalTurns)
    .max(25)
    .default(L.defaultGoalTurns),
});
export const START_BOT_GOAL_GUIDANCE = `You hold \`${START_BOT_GOAL_TOOL}\` to start an active standing goal docked above the composer.
- Ask 2–3 clarifying questions if outcome, verification, or constraints are missing.
- Call \`${START_BOT_GOAL_TOOL}\` with a crisp title and contract, then plan with \`todo_list\`. Never confuse with \`create_goal\`.`;

export function createStartBotGoalTool(d: {
  store: Store.BotGoalsStore;
  botId: string;
  orgId: string;
  userId: string;
  onGoalUpdated?: (u: string, b: string, g: Dock.GoalSnapshot) => void;
}): PiRuntimeTool {
  const { store, botId, orgId, userId, onGoalUpdated } = d;
  return {
    name: START_BOT_GOAL_TOOL,
    description: "Start an active multi-turn standing goal above the composer.",
    parameters: StartBotGoalToolInputSchema,
    execute: async (raw, ex) => {
      const p = StartBotGoalToolInputSchema.safeParse(raw ?? {});
      if (!p.success)
        return { ok: false, error: p.error.issues[0]?.message ?? "Bad args." };
      const { stop_when: stopWhen, ...rest } = p.data;
      const g = stopWhen ? { ...rest, stopWhen } : rest;
      try {
        const goal = await store.createForOwner({
          userId,
          orgId,
          botId,
          goal: g,
        });
        onGoalUpdated?.(userId, botId, goal);
        ex?.emitCustomEvent?.("goal.updated", { botId, goal });
        return { ok: true, goal };
      } catch (e) {
        const isV = e instanceof Store.BotGoalValidationError;
        const m = e instanceof Error ? e.message : String(e);
        return { ok: false, error: isV ? e.message : sanitizeRunError(m) };
      }
    },
  };
}
