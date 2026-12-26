import type { TurnRunner } from "@openbot/toolkit/turn-types";
import type { AgentActor } from "../../agents/profile-types";
import { PERSON_INITIATOR } from "../../audit";
import type { ChannelActivityPort } from "../../automation/channel-port";
import {
  createAutomationRunner,
  recordActivitySafe,
} from "../../automation/runner";
import { ASK_LINE, FAILED_LINE, plainFailure, replyTail } from "./state";

/** A task's conversation, as its turn runs in it. */
export type TaskScope = {
  ownerUserId: string;
  channelId: string;
  agentId: string;
  threadId: string;
};

/** One execution of a task's turn (`final` indicates the last attempt before marking failed). */
export type TaskTurnInput = {
  runId: string;
  askId: string;
  text: string;
  signal: AbortSignal;
  final: boolean;
  attempt?: number;
};

export type TaskTurn = (
  scope: TaskScope,
  input: TaskTurnInput,
) => Promise<void>;

/**
 * Executes a started task's turn under `PERSON_INITIATOR` through the shared automation runner,
 * recording the ask, reply tail, waiting prompt, or final failure line on the task conversation.
 */
export function createTaskTurn(deps: {
  channels: Pick<ChannelActivityPort, "recordActivity" | "signalBusy">;
  actorFor: (ownerUserId: string) => Promise<AgentActor>;
  runTurn: TurnRunner;
}): TaskTurn {
  const automation = createAutomationRunner({
    runTurn: deps.runTurn,
    channelActivity: deps.channels,
    actorFor: deps.actorFor,
  });

  return async (scope, input) => {
    const actor = await deps.actorFor(scope.ownerUserId);
    const record = (text: string, agentId: string | null, id: string) =>
      deps.channels.recordActivity(
        actor,
        scope.channelId,
        { text, agentId, at: new Date() },
        { id },
      );

    await record(input.text, null, `${input.askId}${ASK_LINE}`);

    const outcome = await automation.executeTurn(
      {
        initiator: "approval_resume",
        ownerUserId: scope.ownerUserId,
        botId: scope.agentId,
        channelId: scope.channelId,
        threadId: scope.threadId,
        routineId: input.runId,
        prompt: input.text,
        readOnly: false,
        auditInitiator: PERSON_INITIATOR,
        userMessage: { id: input.askId, role: "user", content: input.text },
        telemetry: {
          trigger: "human",
          surface: "web",
          rootTaskId: input.askId,
          attempt: input.attempt,
        },
        skipPauseCheck: true,
        onOutcome: async (settled) => {
          if (settled.status === "succeeded") {
            if (settled.replyText) {
              await record(
                replyTail(settled.replyText) ?? settled.replyText,
                scope.agentId,
                `${input.runId}:reply`,
              );
            }
            return;
          }
          if (settled.status === "waiting") {
            await record(
              settled.message,
              scope.agentId,
              `${input.runId}:waiting`,
            );
            return;
          }
          if (input.final) {
            await recordActivitySafe(
              deps.channels,
              actor,
              scope.channelId,
              {
                text: `I couldn't finish this: ${plainFailure(settled.reason)}.`,
                agentId: scope.agentId,
              },
              { id: `${input.runId}${FAILED_LINE}` },
            );
          }
        },
      },
      input.signal,
    );

    if (outcome.status === "succeeded" || outcome.status === "waiting") return;
    if (outcome.status === "failed") throw outcome.error;
    throw new Error(outcome.reason);
  };
}
