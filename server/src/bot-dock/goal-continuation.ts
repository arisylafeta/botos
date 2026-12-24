import { randomUUID } from "node:crypto";
import type { GoalSnapshot } from "@openbot/shared/bot-dock";
import { sanitizeRunError } from "@openbot/shared/run-error";
import { type ChatRunnerDeps, runChannelTurn } from "../chat/runner";
import { type ChatStore, RunAlreadyActiveError } from "../chat/store";
import { isInMemoryRunHub, type StreamBus } from "../chat/stream-bus";
import type { RunContext } from "../chat/types";
import type { createBotGoalController } from "./goal-controller";

type BotGoalController = ReturnType<typeof createBotGoalController>;

type ThreadTarget = {
  threadId: string;
  channelId?: string;
};

type ActiveContinuation = {
  runId: string;
  userId: string;
  botId: string;
};

export type GoalContinuationServiceDeps = {
  chatStore: ChatStore;
  streamBus: StreamBus;
  workerId: string;
  goalController: BotGoalController;
  /** Lazily resolves the interactive chat `ChatRunnerDeps` so continuation turns reuse the full chat pipeline. */
  getChatRunnerDeps: () => ChatRunnerDeps;
  /** Publishes a `CHANNEL_ACTIVITY_TOPIC` notification so idle browsers wake up, refetch, and attach to the live SSE stream. */
  notifyChannelActivity: (input: {
    channelId: string;
    userId: string;
    botId: string;
    busy: boolean;
  }) => Promise<void> | void;
  /** Optional hook called whenever a non-autonomous turn finishes (e.g. web push notifications). */
  onTurnComplete?: ChatRunnerDeps["onTurnComplete"];
  /** Injectable turn runner for deterministic unit tests (defaults to `runChannelTurn`). */
  runTurnFn?: typeof runChannelTurn;
  generateId?: () => string;
};

function continuationKey(userId: string, botId: string): string {
  return `${userId}:${botId}`;
}

function buildResumeContinuationMessage(goal: GoalSnapshot): string {
  const nextTurn = Math.min(goal.max_turns, goal.turns_used + 1);
  return `[Continuing toward your standing goal] "${goal.title}" (turn ${nextTurn} of ${goal.max_turns}). Review your progress against the goal contract and continue working toward completion.`;
}

/**
 * Coordinates autonomous standing-goal continuations outside `server/src/index.ts`:
 * - Tracks last `(threadId, channelId)` per `(userId, botId)` for SSE dock updates & resume kickoffs
 * - Publishes `{ botId, goal }` on `data-goal.updated` for live in-flight SSE subscribers
 * - Launches autonomous continuations fail-closed on DB errors (never running with empty history)
 * - Registers runs on `StreamBus` and publishes `CHANNEL_ACTIVITY_TOPIC` so browsers stream & can Stop
 * - Tracks active autonomous continuation runs so a real user message preempts cleanly instead of 409
 */
export function createGoalContinuationService(
  deps: GoalContinuationServiceDeps,
) {
  const lastThreadForBot = new Map<string, ThreadTarget>();
  const activeContinuations = new Map<string, ActiveContinuation>();
  const runTurn = deps.runTurnFn ?? runChannelTurn;
  const generateId = deps.generateId ?? randomUUID;

  const rememberThread = (
    userId: string,
    botId: string,
    threadId: string,
    channelId?: string,
  ) => {
    const key = continuationKey(userId, botId);
    const prev = lastThreadForBot.get(key);
    lastThreadForBot.set(key, {
      threadId,
      channelId: channelId ?? prev?.channelId,
    });
  };

  const publishGoalUpdated = (
    userId: string,
    botId: string,
    goal: GoalSnapshot,
  ) => {
    const target = lastThreadForBot.get(continuationKey(userId, botId));
    if (!target) return;
    if (isInMemoryRunHub(deps.streamBus)) {
      const activeRunId = deps.streamBus.getActiveRunId(target.threadId);
      if (activeRunId) {
        deps.streamBus.publish(target.threadId, activeRunId, {
          type: "data-goal.updated",
          data: { botId, goal },
          transient: true,
        });
      }
    }
    if (target.channelId) {
      void Promise.resolve(
        deps.notifyChannelActivity({
          channelId: target.channelId,
          userId,
          botId,
          busy: false,
        }),
      ).catch(() => {});
    }
  };

  const isAutonomousContinuation = (
    threadId: string,
    runId?: string,
  ): boolean => {
    const active = activeContinuations.get(threadId);
    if (!active) return false;
    return runId ? active.runId === runId : true;
  };

  const preemptAutonomousContinuation = async (
    threadId: string,
  ): Promise<boolean> => {
    const active = activeContinuations.get(threadId);
    if (!active) return false;
    activeContinuations.delete(threadId);
    const reason = "Preempted by user message.";
    deps.streamBus.cancel(threadId, active.runId, reason);
    await deps.chatStore
      .finishRunCas(active.runId, "stopped", reason)
      .catch(() => {});
    deps.streamBus.finish(threadId, active.runId, "stopped");
    return true;
  };

  const launchContinuation = async (input: {
    ctx: RunContext;
    userId: string;
    botId: string;
    continuationMessage: string;
  }): Promise<string | null> => {
    const { ctx, userId, botId, continuationMessage } = input;
    const threadId = ctx.threadId;
    const channelId =
      ctx.channelId ??
      lastThreadForBot.get(continuationKey(userId, botId))?.channelId;

    let nextRun: Awaited<ReturnType<ChatStore["startRun"]>>;
    try {
      nextRun = await deps.chatStore.startRun({
        threadId,
        agentId: botId,
        actorUserId: userId,
        workerId: deps.workerId,
      });
    } catch (error) {
      if (error instanceof RunAlreadyActiveError) {
        // A real user message or another run already claimed this thread.
        return null;
      }
      return null;
    }

    // Fail closed on DB errors: never run a continuation with missing/empty history.
    let nextMessages: Awaited<ReturnType<ChatStore["listMessages"]>>;
    try {
      await deps.chatStore.appendMessage({
        id: generateId(),
        threadId,
        runId: nextRun.id,
        role: "user",
        parts: [
          {
            type: "text",
            text: continuationMessage,
            state: "done",
          },
        ],
      });
      nextMessages = await deps.chatStore.listMessages(threadId);
    } catch (error) {
      const reason = sanitizeRunError(
        error instanceof Error
          ? error.message
          : "Failed to prepare goal continuation turn.",
      );
      await deps.chatStore
        .finishRunCas(nextRun.id, "failed", reason)
        .catch(() => {});
      return null;
    }

    const controller = new AbortController();
    if (isInMemoryRunHub(deps.streamBus)) {
      deps.streamBus.registerRun(threadId, nextRun.id, controller);
    }

    activeContinuations.set(threadId, {
      runId: nextRun.id,
      userId,
      botId,
    });

    if (channelId) {
      void Promise.resolve(
        deps.notifyChannelActivity({
          channelId,
          userId,
          botId,
          busy: true,
        }),
      ).catch(() => {});
    }

    const continuationCtx: RunContext = {
      kind: "chat",
      threadId,
      ...(channelId ? { channelId } : {}),
      agentId: botId,
      actorUserId: userId,
      initiator: { kind: "person" },
      ...(ctx.modelOverride ? { modelOverride: ctx.modelOverride } : {}),
      ...(ctx.effort ? { effort: ctx.effort } : {}),
    };

    void runTurn(
      continuationCtx,
      {
        runId: nextRun.id,
        workerId: deps.workerId,
        messages: nextMessages,
        abortController: controller,
      },
      deps.getChatRunnerDeps(),
    )
      .catch(() => {})
      .finally(() => {
        if (activeContinuations.get(threadId)?.runId === nextRun.id) {
          activeContinuations.delete(threadId);
        }
      });

    return nextRun.id;
  };

  const handleTurnComplete: NonNullable<
    ChatRunnerDeps["onTurnComplete"]
  > = async (event) => {
    if (deps.onTurnComplete) {
      void Promise.resolve(deps.onTurnComplete(event)).catch(() => {});
    }
    if (!event.ctx.actorUserId) return;
    const userId = event.ctx.actorUserId;
    const botId = event.ctx.agentId;
    rememberThread(userId, botId, event.ctx.threadId, event.ctx.channelId);

    if (event.status !== "completed" && event.status !== "waiting_input") {
      return;
    }

    const activeRun = await deps.chatStore
      .getActiveRun(event.ctx.threadId)
      .catch(() => null);
    const channelId =
      event.ctx.channelId ??
      lastThreadForBot.get(continuationKey(userId, botId))?.channelId ??
      null;

    const result = await deps.goalController
      .evaluateTurn({
        userId,
        botId,
        channelId,
        assistantText: event.assistantText,
        hasPendingApprovals:
          event.status === "waiting_input" || event.interrupted === true,
        // M2: Only a live `running` run represents a preempting user message;
        // a `waiting_input` question card must never permanently stall the goal loop.
        hasPreemptingUserMessage: activeRun?.status === "running",
      })
      .catch(() => null);

    if (!result?.shouldContinue || !result.continuationMessage) {
      return;
    }

    await launchContinuation({
      ctx: event.ctx,
      userId,
      botId,
      continuationMessage: result.continuationMessage,
    });
  };

  /** Kick off an autonomous continuation when a user resumes or unwaits an active goal on an idle thread. */
  const kickoffIfIdle = async (
    userId: string,
    botId: string,
    goal: GoalSnapshot,
  ): Promise<string | null> => {
    if (goal.status !== "active" || goal.wait_barrier) return null;
    if (goal.turns_used >= goal.max_turns) return null;
    const target = lastThreadForBot.get(continuationKey(userId, botId));
    if (!target) return null;

    const activeRun = await deps.chatStore
      .getActiveRun(target.threadId)
      .catch(() => null);
    if (activeRun?.status === "running") {
      return null;
    }

    return launchContinuation({
      ctx: {
        kind: "chat",
        threadId: target.threadId,
        ...(target.channelId ? { channelId: target.channelId } : {}),
        agentId: botId,
        actorUserId: userId,
        initiator: { kind: "person" },
      },
      userId,
      botId,
      continuationMessage: buildResumeContinuationMessage(goal),
    });
  };

  return {
    rememberThread,
    publishGoalUpdated,
    isAutonomousContinuation,
    preemptAutonomousContinuation,
    handleTurnComplete,
    kickoffIfIdle,
  };
}
