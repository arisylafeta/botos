import type { TurnRunner } from "@openbot/toolkit/turn-types";
import type { AgentActor } from "../agents/profile-types";
import {
  type ChannelActivityPort,
  createAutomationRunner,
  recordActivitySafe,
} from "../automation/runner";
import type { RoutineStore } from "./store";

export type RoutineRunner = { run(routineRunId: string): Promise<void> };

const MAX_NOTIFIED_REASON = 160;
const FATIGUE_LIMIT = 10;
const SWITCHED_OFF =
  "This routine has failed ten times in a row, so I have switched it off. Ask me to turn it back on when whatever it needs is working.";

function shorten(reason: string): string {
  const codePoints = Array.from(reason);
  if (codePoints.length <= MAX_NOTIFIED_REASON) return reason;
  return `${codePoints.slice(0, MAX_NOTIFIED_REASON - 1).join("")}…`;
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Routine execution facade over `server/src/automation/runner.ts`.
 * Preserves the consecutive-failure fatigue rule, channel courtesy recording, and non-throwing `run`.
 */
export function createRoutineRunner(options: {
  routineStore: RoutineStore;
  channelStore: ChannelActivityPort;
  runTurn: TurnRunner;
  onRoutineCompleted?: (event: {
    ownerUserId: string;
    botId: string;
    channelId: string;
    routineId: string;
    routineRunId: string;
    instruction: string;
    replyText: string;
  }) => void;
}): RoutineRunner {
  const { routineStore, channelStore, runTurn, onRoutineCompleted } = options;
  const automation = createAutomationRunner({
    runTurn,
    channelActivity: channelStore,
  });

  async function runOnce(routineRunId: string): Promise<void> {
    const context = await routineStore.runContext(routineRunId);
    if (!context) return;
    if (context.enabled === false) {
      await routineStore.finishRun(
        routineRunId,
        "skipped",
        "the routine is paused",
      );
      return;
    }

    const { routineId, ownerUserId, agentId, channelId, instruction, source } =
      context;
    const owner: AgentActor = { id: ownerUserId, role: "user" };

    const say = (text: string) =>
      recordActivitySafe(
        channelStore,
        owner,
        channelId,
        { text, agentId },
        {
          onError: (error) => {
            console.error(
              JSON.stringify({
                type: "routine-activity-unrecorded",
                routineId,
                routineRunId,
                reason: reasonOf(error),
              }),
            );
          },
        },
      );

    const outcome = await automation.executeTurn({
      initiator: "routine",
      ownerUserId,
      botId: agentId,
      channelId,
      prompt: instruction,
      readOnly: false,
      routineId,
      telemetry: {
        trigger: source === "run_now" ? "human" : "routine",
        surface: source === "run_now" ? "web" : "unknown",
        rootTaskId: routineRunId,
      },
      onOutcome: async (settled) => {
        if (settled.status === "waiting") {
          await routineStore.finishRun(
            routineRunId,
            "waiting",
            settled.message,
            settled.waiting,
          );
          await say(settled.message);
          return;
        }
        if (settled.status === "failed") {
          await routineStore.finishRun(routineRunId, "failed", settled.reason);
          try {
            const failures = await routineStore.consecutiveFailures(routineId);
            if (failures === 1) {
              await say(`This routine failed: ${shorten(settled.reason)}`);
            } else if (failures >= FATIGUE_LIMIT) {
              await routineStore.setEnabled(ownerUserId, routineId, false);
              await say(SWITCHED_OFF);
            }
          } catch (fatigueError) {
            console.error(
              JSON.stringify({
                type: "routine-fatigue-rule-failed",
                routineId,
                routineRunId,
                reason: reasonOf(fatigueError),
              }),
            );
          }
          return;
        }
        await say(settled.replyText);
        await routineStore.finishRun(routineRunId, "succeeded");
        try {
          onRoutineCompleted?.({
            ownerUserId,
            botId: agentId,
            channelId,
            routineId,
            routineRunId,
            instruction,
            replyText: settled.replyText,
          });
        } catch {
          // Non-blocking post-completion hook.
        }
      },
    });

    if (outcome.status === "skipped") {
      await routineStore.finishRun(routineRunId, "skipped", outcome.reason);
    }
  }

  return {
    async run(routineRunId) {
      try {
        await runOnce(routineRunId);
      } catch (error) {
        console.error(
          JSON.stringify({
            type: "routine-run-crashed",
            routineRunId,
            reason: reasonOf(error),
          }),
        );
      }
    },
  };
}
