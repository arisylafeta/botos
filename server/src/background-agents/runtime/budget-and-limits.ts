import { randomUUID } from "node:crypto";
import { ACTION_CARD_LIMITS } from "@openbot/shared/action-card";
import {
  ACTIVE_RUN_STATUSES,
  type MessageDirection,
  type MessageKind,
} from "@openbot/shared/background-agents";
import { and, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import { recordAuditEvent } from "../../audit";
import {
  type BackgroundAgentMessageRow,
  type BackgroundAgentRow,
  type BackgroundAgentRunRow,
  type BackgroundAgentSessionRow,
  backgroundAgentMessages,
  backgroundAgentRuns,
  backgroundAgentSessions,
  backgroundAgents,
} from "../../db/schema";
import { createBudgetCardOps } from "./budget-cards";
import { createGoalBarrierOps } from "./goal-barrier";
import {
  BG_AGENT_CALLBACK_KIND,
  BG_AGENT_CONTROL_KIND,
  type CallbackWorkPayload,
  type ControlWorkPayload,
  clipText,
  DAY_MS,
  formatUsd,
  MAX_MESSAGE_CONTENT_CHARS,
  parseLimits,
  type RuntimeCore,
} from "./types";

export type BudgetAndLimitsOps = ReturnType<typeof createBudgetAndLimits>;

export function createBudgetAndLimits(core: RuntimeCore) {
  const { database, queue, auditStore, streamBus, now } = core;
  const cards = createBudgetCardOps(core);
  const goalBarriers = createGoalBarrierOps(core);

  async function rollingDailySpendMicros(ownerUserId: string): Promise<number> {
    const since = new Date(now().getTime() - DAY_MS);
    const [row] = await database
      .select({
        total: sql<string>`coalesce(sum(${backgroundAgentRuns.costUsdMicros}), 0)::text`,
      })
      .from(backgroundAgentRuns)
      .where(
        and(
          eq(backgroundAgentRuns.ownerUserId, ownerUserId),
          gte(backgroundAgentRuns.createdAt, since),
        ),
      );
    const parsed = Number(row?.total ?? 0);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  async function autoBindDefaultBotIfUnset(
    agent: BackgroundAgentRow,
    botId: string,
  ): Promise<void> {
    if (!agent.allowProactiveNotify || agent.defaultBotId !== null) return;
    await database
      .update(backgroundAgents)
      .set({ defaultBotId: botId, updatedAt: now() })
      .where(
        and(
          eq(backgroundAgents.id, agent.id),
          isNull(backgroundAgents.defaultBotId),
          eq(backgroundAgents.allowProactiveNotify, true),
          isNull(backgroundAgents.deletedAt),
        ),
      );
  }

  async function appendMessage(input: {
    sessionId: string;
    runId?: string | null;
    direction: MessageDirection;
    kind: MessageKind;
    contentText: string;
    externalEventId?: string | null;
    inReplyToId?: string | null;
    inlineWaitSeconds?: number | null;
    payload?: Record<string, unknown>;
    botWakeupWorkKey?: string | null;
    ownerUserId?: string;
  }): Promise<{
    message: BackgroundAgentMessageRow | null;
    inserted: boolean;
  }> {
    const id = `bgm_${randomUUID()}`;
    const boundedContent = input.contentText.slice(
      0,
      MAX_MESSAGE_CONTENT_CHARS,
    );
    const inlineWaitExpr =
      input.inlineWaitSeconds && input.inlineWaitSeconds > 0
        ? sql`now() + make_interval(secs => ${input.inlineWaitSeconds})`
        : null;

    const [inserted] = await database
      .insert(backgroundAgentMessages)
      .values({
        id,
        sessionId: input.sessionId,
        runId: input.runId ?? null,
        direction: input.direction,
        kind: input.kind,
        externalEventId: input.externalEventId ?? null,
        inReplyToId: input.inReplyToId ?? null,
        ...(inlineWaitExpr ? { inlineWaitExpiresAt: inlineWaitExpr } : {}),
        contentText: boundedContent,
        payload: input.payload ?? {},
        botWakeupWorkKey: input.botWakeupWorkKey ?? null,
      })
      .onConflictDoNothing()
      .returning();

    if (!inserted) return { message: null, inserted: false };

    if (input.ownerUserId) {
      streamBus.publish(input.ownerUserId, {
        type: "message.appended",
        sessionId: input.sessionId,
        runId: inserted.runId,
        messageId: inserted.id,
        direction: inserted.direction,
        kind: inserted.kind,
        contentText: inserted.contentText.slice(0, 500),
        ts: now().toISOString(),
      });
    }

    return { message: inserted, inserted: true };
  }

  async function scheduleBotWakeupOrTripBreaker(input: {
    session: BackgroundAgentSessionRow;
    agent: BackgroundAgentRow;
    reason: string;
  }): Promise<{ woken: boolean; breakerTripped: boolean; workKey?: string }> {
    const limits = parseLimits(input.agent.limitsConfig);
    const maxWakeups = limits.maxWakeupsPerSession;

    // Atomic conditional increment so concurrent callbacks cannot bypass `maxWakeups`.
    const [incremented] = await database
      .update(backgroundAgentSessions)
      .set({
        wakeupCount: sql`${backgroundAgentSessions.wakeupCount} + 1`,
        lastCallbackAt: now(),
        updatedAt: now(),
      })
      .where(
        and(
          eq(backgroundAgentSessions.id, input.session.id),
          sql`${backgroundAgentSessions.wakeupCount} < ${maxWakeups}`,
        ),
      )
      .returning();

    if (!incremented) {
      const [current] = await database
        .update(backgroundAgentSessions)
        .set({
          status: "waiting_human",
          lastCallbackAt: now(),
          updatedAt: now(),
        })
        .where(eq(backgroundAgentSessions.id, input.session.id))
        .returning();

      await recordAuditEvent(auditStore, {
        eventType: "bg_agent.loop_breaker_tripped",
        targetType: "background_agent_session",
        targetId: input.session.id,
        actorUserId: input.session.ownerUserId,
        initiator: {
          kind: "background_agent",
          id: input.agent.id,
          sessionId: input.session.id,
        },
        payload: {
          backgroundAgentId: input.agent.id,
          botId: input.session.botId,
          wakeupCount: current?.wakeupCount ?? maxWakeups,
          maxWakeups,
          reason: input.reason,
        },
      });

      await cards.upsertBackgroundActionCard({
        session: current ?? input.session,
        agent: input.agent,
        sourceRef: `bg-session:${input.session.id}`,
        kind: "steps",
        status: "needs_you",
        stopReason: "decision",
        headline: `${input.agent.name} paused — loop limit reached (${maxWakeups}/${maxWakeups} wakeups)`,
        summary: `Session "${input.session.title}" reached the automatic Bot wakeup limit (${maxWakeups}). Review progress and approve to reset the budget and continue, or dismiss to stop.`,
        ctaLabel: "Reset & Continue",
        safetyFloor:
          "Loop circuit breaker resets only after explicit human confirmation.",
        icons: ["warning", "bot"],
        rows: [
          {
            key: "Session",
            lead:
              clipText(input.session.title, ACTION_CARD_LIMITS.rowLeadMax) ||
              "Background session",
            tone: "warn",
            details: [
              {
                k: "Agent",
                v:
                  clipText(
                    input.agent.name,
                    ACTION_CARD_LIMITS.rowDetailValueMax,
                  ) || "Background agent",
              },
              {
                k: "Wakeups",
                v: `${current?.wakeupCount ?? maxWakeups}/${maxWakeups}`,
              },
              {
                k: "Spend",
                v: formatUsd(
                  current?.totalCostUsdMicros ??
                    input.session.totalCostUsdMicros,
                ),
              },
            ],
          },
        ],
      });

      cards.publishSessionUpdated(current ?? input.session, input.agent.id, {
        status: "waiting_human",
        wakeupCount: current?.wakeupCount ?? maxWakeups,
      });

      return { woken: false, breakerTripped: true };
    }

    const workKey = `cb:${input.session.id}:${randomUUID()}`;
    await queue.offer({
      kind: BG_AGENT_CALLBACK_KIND,
      key: workKey,
      payload: {
        sessionId: input.session.id,
        busyRetries: 0,
      } satisfies CallbackWorkPayload,
    });

    cards.publishSessionUpdated(incremented, input.agent.id, {
      wakeupCount: incremented.wakeupCount,
    });

    return { woken: true, breakerTripped: false, workKey };
  }

  async function enqueueControl(
    sessionId: string,
    msgId: string,
    payload: ControlWorkPayload,
  ): Promise<void> {
    await queue.offer({
      kind: BG_AGENT_CONTROL_KIND,
      key: `ctrl:${sessionId}:${msgId}`,
      payload: { ...payload },
    });
  }

  async function tripBudgetBreaker(input: {
    session: BackgroundAgentSessionRow;
    run: BackgroundAgentRunRow;
    agent: BackgroundAgentRow;
    reason: string;
    runCostMicros: number;
    dailyCostMicros: number;
    limitUsd: number;
  }): Promise<boolean> {
    const timestamp = now();
    const [latched] = await database
      .update(backgroundAgentRuns)
      .set({
        status: "budget_exceeded",
        callbackNonceHash: null,
        error: input.reason,
        finishedAt: timestamp,
        updatedAt: timestamp,
      })
      .where(
        and(
          eq(backgroundAgentRuns.id, input.run.id),
          inArray(backgroundAgentRuns.status, [...ACTIVE_RUN_STATUSES]),
        ),
      )
      .returning();

    if (!latched) return false;

    const [updatedSession] = await database
      .update(backgroundAgentSessions)
      .set({
        status: "waiting_human",
        pendingPermissionId: null,
        pendingQuestionId: null,
        updatedAt: timestamp,
      })
      .where(eq(backgroundAgentSessions.id, input.session.id))
      .returning();

    const { message } = await appendMessage({
      sessionId: input.session.id,
      runId: input.run.id,
      direction: "system",
      kind: "decision_needed",
      contentText: input.reason,
      payload: {
        budgetBreaker: true,
        runCostMicros: input.runCostMicros,
        dailyCostMicros: input.dailyCostMicros,
        limitUsd: input.limitUsd,
      },
      ownerUserId: input.session.ownerUserId,
    });

    await enqueueControl(input.session.id, message?.id ?? randomUUID(), {
      op: "cancel",
      sessionId: input.session.id,
      runId: input.run.id,
      reason: input.reason,
    });

    await recordAuditEvent(auditStore, {
      eventType: "bg_agent.budget_breaker_tripped",
      targetType: "background_agent_run",
      targetId: input.run.id,
      actorUserId: input.session.ownerUserId,
      initiator: {
        kind: "background_agent",
        id: input.agent.id,
        sessionId: input.session.id,
      },
      payload: {
        sessionId: input.session.id,
        backgroundAgentId: input.agent.id,
        botId: input.session.botId,
        runCostMicros: input.runCostMicros,
        dailyCostMicros: input.dailyCostMicros,
        limitUsd: input.limitUsd,
        reason: input.reason,
      },
    });

    await cards.upsertBackgroundActionCard({
      session: updatedSession ?? input.session,
      agent: input.agent,
      sourceRef: `bg-session:${input.session.id}`,
      kind: "choice",
      status: "needs_you",
      stopReason: "decision",
      headline: `${input.agent.name} stopped — USD budget cap reached`,
      summary: input.reason,
      ctaLabel: "Confirm decision",
      safetyFloor:
        "Spend circuit breaker halted execution automatically. Choose whether to raise budget or keep partial work.",
      icons: ["payment", "warning"],
      preview: {
        type: "choices",
        options: [
          {
            id: "raise_budget_resume",
            title: "Raise Budget & Resume",
            meta: "Raise the daily cap, reset wakeup counter, and resume this session",
          },
          {
            id: "keep_partial_close",
            title: "Keep Partial Diff & Close",
            meta: "Preserve current worktree changes for review without spending more",
          },
        ],
      },
      rows: [
        {
          key: "Spend",
          lead: `Run ${formatUsd(input.runCostMicros)} · 24h ${formatUsd(input.dailyCostMicros)}`,
          tone: "danger",
        },
      ],
    });

    streamBus.publish(input.session.ownerUserId, {
      type: "run.updated",
      sessionId: input.session.id,
      runId: input.run.id,
      backgroundAgentId: input.agent.id,
      status: "budget_exceeded",
      costUsdMicros: input.runCostMicros,
      ts: timestamp.toISOString(),
    });
    cards.publishSessionUpdated(
      updatedSession ?? input.session,
      input.agent.id,
      { status: "waiting_human" },
      timestamp,
    );

    return true;
  }

  return {
    rollingDailySpendMicros,
    autoBindDefaultBotIfUnset,
    appendMessage,
    upsertBackgroundActionCard: cards.upsertBackgroundActionCard,
    upsertProactiveBackgroundActionCard:
      cards.upsertProactiveBackgroundActionCard,
    scheduleBotWakeupOrTripBreaker,
    getActiveGoalId: goalBarriers.getActiveGoalId,
    syncGoalWaitBarrierOnSessionOpen:
      goalBarriers.syncGoalWaitBarrierOnSessionOpen,
    clearGoalWaitBarrierIfDone: goalBarriers.clearGoalWaitBarrierIfDone,
    publishSessionUpdated: cards.publishSessionUpdated,
    enqueueControl,
    tripBudgetBreaker,
  };
}
