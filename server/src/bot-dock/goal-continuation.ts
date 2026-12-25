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
  /** Checks whether `(userId, botId)` currently has open Background Agent sessions (parks goal wait-barrier). */
  hasActiveBackgroundAgents?: (
    userId: string,
    botId: string,
  ) => Promise<{ active: boolean; singleSessionId?: string | null }>;
  generateId?: () => string;
};

function continuationKey(userId: string, botId: string): string {
  return `${userId}:${botId}`;
}

function buildResumeContinuationMessage(goal: GoalSnapshot): string {
  const nextTurn = Math.min(goal.max_turns, goal.turns_used + 1);
  return `[Continuing toward your standing goal] "${goal.title}" (turn ${nextTurn} of ${goal.max_turns}). Review your progress against the goal contract and continue working toward completion.`;
}

function isDirectChatGoalEligible(ctx: RunContext): boolean {
  if (ctx.groupId) return false;
  if (ctx.kind === "chat") return true;
  if (ctx.kind === "background_agent_callback") {
    return ctx.origin?.kind === "person";
  }
  return ctx.kind === "approval_resume" && ctx.initiator.kind === "person";
}

/**
 * Coordinates autonomous standing-goal continuations outside `server/src/index.ts`:
 * - Tracks last `(threadId, channelId)` per `(userId, botId)` without ever inheriting `channelId` across threads
 * - Resolves `channelId` from Postgres via `chatStore.resolveThreadAccess` so restarts and missing metadata stay accurate
 * - Publishes `{ botId, goal }` on `data-goal.updated` for live in-flight SSE subscribers
 * - Registers `AbortController` + active tracker immediately after `startRun` to close the preemption window
 * - Fails closed on DB errors (never running with empty history)
 * - Scopes preemption strictly to `actorUserId` so one user can never cancel another user's run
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
    // Never inherit channelId across different threads.
    const sameThreadChannelId =
      prev?.threadId === threadId ? prev.channelId : undefined;
    lastThreadForBot.set(key, {
      threadId,
      channelId: channelId ?? sameThreadChannelId,
    });
  };

  const resolveThreadChannel = async (
    userId: string,
    threadId: string,
    explicitChannelId?: string,
  ): Promise<{ channelId?: string; isMultiBotGroup: boolean }> => {
    const access = await deps.chatStore
      .resolveThreadAccess?.(userId, threadId)
      .catch(() => null);
    if (access) {
      return {
        channelId: access.channelId,
        isMultiBotGroup: access.agentIds.length > 1,
      };
    }
    return {
      channelId: explicitChannelId,
      isMultiBotGroup: false,
    };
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
    const notifyForChannel = (channelId: string | undefined) => {
      if (!channelId) return;
      void Promise.resolve(
        deps.notifyChannelActivity({
          channelId,
          userId,
          botId,
          busy: false,
        }),
      ).catch(() => {});
    };
    if (target.channelId) {
      notifyForChannel(target.channelId);
    } else {
      void resolveThreadChannel(userId, target.threadId).then((resolved) => {
        if (resolved.channelId) {
          rememberThread(userId, botId, target.threadId, resolved.channelId);
          notifyForChannel(resolved.channelId);
        }
      });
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
    actorUserId: string,
  ): Promise<boolean> => {
    const active = activeContinuations.get(threadId);
    if (!active || active.userId !== actorUserId) return false;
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
    const { channelId } = await resolveThreadChannel(
      userId,
      threadId,
      ctx.channelId,
    );
    if (channelId) {
      rememberThread(userId, botId, threadId, channelId);
    }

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

    // Register AbortController and active continuation tracker immediately after `startRun`
    // so any user message/answer arriving during DB setup preempts cleanly with zero race window.
    const controller = new AbortController();
    if (isInMemoryRunHub(deps.streamBus)) {
      deps.streamBus.registerRun(threadId, nextRun.id, controller);
    }
    activeContinuations.set(threadId, {
      runId: nextRun.id,
      userId,
      botId,
    });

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
      if (activeContinuations.get(threadId)?.runId === nextRun.id) {
        activeContinuations.delete(threadId);
      }
      const reason = sanitizeRunError(
        error instanceof Error
          ? error.message
          : "Failed to prepare goal continuation turn.",
      );
      await deps.chatStore
        .finishRunCas(nextRun.id, "failed", reason)
        .catch(() => {});
      deps.streamBus.finish(threadId, nextRun.id, "failed");
      return null;
    }

    // If preempted during the DB setup calls above, clean up and do not launch the turn.
    if (controller.signal.aborted) {
      if (activeContinuations.get(threadId)?.runId === nextRun.id) {
        activeContinuations.delete(threadId);
      }
      await deps.chatStore
        .finishRunCas(nextRun.id, "stopped", "Preempted by user message.")
        .catch(() => {});
      deps.streamBus.finish(threadId, nextRun.id, "stopped");
      return null;
    }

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
      initiator:
        ctx.initiator.kind === "person" ? ctx.initiator : { kind: "person" },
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
    if (!isDirectChatGoalEligible(event.ctx)) return;

    const userId = event.ctx.actorUserId;
    const botId = event.ctx.agentId;
    const { channelId, isMultiBotGroup } = await resolveThreadChannel(
      userId,
      event.ctx.threadId,
      event.ctx.channelId,
    );
    if (isMultiBotGroup) return;

    rememberThread(userId, botId, event.ctx.threadId, channelId);

    if (event.status !== "completed" && event.status !== "waiting_input") {
      return;
    }

    const activeRun = await deps.chatStore
      .getActiveRun(event.ctx.threadId)
      .catch(() => null);

    const activeBg = deps.hasActiveBackgroundAgents
      ? await deps
          .hasActiveBackgroundAgents(userId, botId)
          .catch(() => ({ active: false, singleSessionId: null }))
      : { active: false, singleSessionId: null };

    const result = await deps.goalController
      .evaluateTurn({
        userId,
        botId,
        channelId: channelId ?? null,
        assistantText: event.assistantText,
        hasPendingApprovals:
          event.status === "waiting_input" || event.interrupted === true,
        hasActiveBackgroundAgents: activeBg.active,
        activeBackgroundSessionId: activeBg.singleSessionId ?? null,
        // M2: Only a live `running` run represents a preempting user message;
        // a `waiting_input` question card must never permanently stall the goal loop.
        hasPreemptingUserMessage: activeRun?.status === "running",
      })
      .catch(() => null);

    if (!result?.shouldContinue || !result.continuationMessage) {
      return;
    }

    await launchContinuation({
      ctx: channelId ? { ...event.ctx, channelId } : event.ctx,
      userId,
      botId,
      continuationMessage: result.continuationMessage,
    });
  };

  /**
   * Kick off an autonomous continuation when a user resumes/unwaits an active goal or when a
   * Background Agent clears its wait barrier. Accepts explicit `options.threadId` (e.g.
   * `session.origin_thread_id`) so resumption works replica-safely without relying on
   * process-local `lastThreadForBot`.
   */
  const kickoffIfIdle = async (
    userId: string,
    botId: string,
    goal: GoalSnapshot,
    options?: { threadId?: string; channelId?: string | null },
  ): Promise<string | null> => {
    if (goal.status !== "active" || goal.wait_barrier) return null;
    if (goal.turns_used >= goal.max_turns) return null;
    const target: ThreadTarget | undefined = options?.threadId
      ? {
          threadId: options.threadId,
          ...(options.channelId ? { channelId: options.channelId } : {}),
        }
      : lastThreadForBot.get(continuationKey(userId, botId));
    if (!target) return null;

    const { channelId, isMultiBotGroup } = await resolveThreadChannel(
      userId,
      target.threadId,
      target.channelId,
    );
    if (isMultiBotGroup) return null;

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
        ...(channelId ? { channelId } : {}),
        agentId: botId,
        actorUserId: userId,
        initiator: { kind: "person" },
      },
      userId,
      botId,
      continuationMessage: buildResumeContinuationMessage(goal),
    });
  };

  const getLastThreadId = (userId: string, botId: string): string | undefined =>
    lastThreadForBot.get(continuationKey(userId, botId))?.threadId;

  return {
    rememberThread,
    getLastThreadId,
    publishGoalUpdated,
    isAutonomousContinuation,
    preemptAutonomousContinuation,
    handleTurnComplete,
    kickoffIfIdle,
  };
}
