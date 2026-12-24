import { BOT_DOCK_LIMITS, type GoalSnapshot } from "@openbot/shared/bot-dock";
import { sanitizeRunError } from "@openbot/shared/run-error";
import { z } from "zod";
import {
  type BotGoalsStore,
  BotGoalValidationError,
} from "../bot-dock/goals-store";
import type { PiRuntimeTool } from "./pi-agent";

export const START_BOT_GOAL_TOOL = "start_bot_goal";

export const StartBotGoalToolInputSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, "Goal title is required.")
    .max(BOT_DOCK_LIMITS.maxGoalTitleChars),
  outcome: z
    .string()
    .trim()
    .min(1, "Goal outcome is required.")
    .max(BOT_DOCK_LIMITS.maxGoalContractFieldChars),
  verification: z
    .string()
    .trim()
    .max(BOT_DOCK_LIMITS.maxGoalContractFieldChars)
    .optional(),
  constraints: z
    .string()
    .trim()
    .max(BOT_DOCK_LIMITS.maxGoalContractFieldChars)
    .optional(),
  boundaries: z
    .string()
    .trim()
    .max(BOT_DOCK_LIMITS.maxGoalContractFieldChars)
    .optional(),
  stop_when: z
    .string()
    .trim()
    .max(BOT_DOCK_LIMITS.maxGoalContractFieldChars)
    .optional(),
  subgoals: z
    .array(z.string().trim().min(1).max(BOT_DOCK_LIMITS.maxSubgoalChars))
    .max(BOT_DOCK_LIMITS.maxSubgoals)
    .optional(),
  maxTurns: z
    .number()
    .int()
    .min(BOT_DOCK_LIMITS.minGoalTurns)
    .max(25)
    .default(BOT_DOCK_LIMITS.defaultGoalTurns),
});

export type StartBotGoalToolInput = z.infer<typeof StartBotGoalToolInputSchema>;

export const START_BOT_GOAL_GUIDANCE = `You hold \`${START_BOT_GOAL_TOOL}\` to start an active, multi-turn standing goal docked above the user's composer in this direct chat.
- When the user asks for a goal (via \`[Goal request]\` / \`/goal ...\` or naturally like "make this a goal" / "start a goal to..."):
  1. **Assess completeness first**: If the request is missing a clear target outcome, verification criteria, or key constraints/boundaries, ask **2–3 short, concrete clarifying questions** before calling \`${START_BOT_GOAL_TOOL}\`.
  2. **Once fully detailed** (either right away or after the user answers): call \`${START_BOT_GOAL_TOOL}\` with:
     - a **crisp, clean, short title you craft yourself** (3–7 words, e.g. \`"LiveAct MVP in Sandbox"\` — NEVER paste the user's raw rambling prompt),
     - a filled-out contract with concrete deliverables (\`outcome\`, \`verification\`, \`constraints\`, \`boundaries\`, \`stop_when\`, and concise \`subgoals\`).
  3. Immediately create the initial step plan with \`todo_list\` and start executing right away.
- Never confuse \`${START_BOT_GOAL_TOOL}\` (an active multi-turn standing goal in this chat) with \`create_goal\` (recurring scheduled background routines).`;

export function createStartBotGoalTool(deps: {
  store: BotGoalsStore;
  botId: string;
  orgId: string;
  userId: string;
  onGoalUpdated?: (userId: string, botId: string, goal: GoalSnapshot) => void;
}): PiRuntimeTool {
  return {
    name: START_BOT_GOAL_TOOL,
    description:
      "Start an active multi-turn standing goal docked above the composer in this direct chat. Craft a crisp, short 3–7 word title yourself (never paste raw rambling prompts) and populate concrete outcome, verification, constraints, boundaries, stop_when, and subgoals.",
    parameters: {
      type: "object",
      required: ["title", "outcome"],
      additionalProperties: false,
      properties: {
        title: {
          type: "string",
          description:
            'Crisp, clean, short title you craft yourself (3–7 words, e.g. "LiveAct MVP in Sandbox"). Never paste the raw user prompt.',
        },
        outcome: {
          type: "string",
          description: "Concrete, observable target deliverable when done.",
        },
        verification: {
          type: "string",
          description:
            "How completion will be verified (tests, checks, URLs, or artifacts).",
        },
        constraints: {
          type: "string",
          description: "Key technical, scope, time, or quality constraints.",
        },
        boundaries: {
          type: "string",
          description:
            "What to avoid or leave untouched (out-of-scope boundaries).",
        },
        stop_when: {
          type: "string",
          description: "Explicit stop condition for ending the goal loop.",
        },
        subgoals: {
          type: "array",
          description: "Concrete milestone deliverables for the goal.",
          items: { type: "string" },
        },
        maxTurns: {
          type: "integer",
          minimum: 1,
          maximum: 25,
          description:
            "Turn budget for autonomous continuation (1–25, default 15).",
        },
      },
    },
    execute: async (rawArgs, execution) => {
      const parsed = StartBotGoalToolInputSchema.safeParse(rawArgs ?? {});
      if (!parsed.success) {
        return {
          ok: false,
          error:
            parsed.error.issues[0]?.message ??
            "Invalid start_bot_goal arguments.",
        };
      }

      try {
        const goal = await deps.store.createForOwner({
          userId: deps.userId,
          orgId: deps.orgId,
          botId: deps.botId,
          goal: {
            title: parsed.data.title,
            maxTurns: parsed.data.maxTurns,
            outcome: parsed.data.outcome,
            ...(parsed.data.verification
              ? { verification: parsed.data.verification }
              : {}),
            ...(parsed.data.constraints
              ? { constraints: parsed.data.constraints }
              : {}),
            ...(parsed.data.boundaries
              ? { boundaries: parsed.data.boundaries }
              : {}),
            ...(parsed.data.stop_when
              ? { stopWhen: parsed.data.stop_when }
              : {}),
            ...(parsed.data.subgoals ? { subgoals: parsed.data.subgoals } : {}),
          },
        });
        deps.onGoalUpdated?.(deps.userId, deps.botId, goal);
        execution?.emitCustomEvent?.("goal.updated", {
          botId: deps.botId,
          goal,
        });
        return { ok: true, goal };
      } catch (error) {
        if (error instanceof BotGoalValidationError) {
          return { ok: false, error: error.message };
        }
        return {
          ok: false,
          error: sanitizeRunError(
            error instanceof Error ? error.message : String(error),
          ),
        };
      }
    },
  };
}
