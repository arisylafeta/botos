import { randomUUID } from "node:crypto";
import {
  ACTION_CARD_LIMITS,
  type ActionCard,
} from "@openbot/shared/action-card";
import {
  ACTIVE_RUN_STATUSES,
  type MessageDirection,
  type MessageKind,
  OPEN_SESSION_STATUSES,
} from "@openbot/shared/background-agents";
import { redactSecrets } from "@openbot/shared/run-error";
import { and, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import { recordAuditEvent } from "../../audit";
import {
  agentProfiles,
  agents,
  type BackgroundAgentMessageRow,
  type BackgroundAgentRow,
  type BackgroundAgentRunRow,
  type BackgroundAgentSessionRow,
  backgroundAgentMessages,
  backgroundAgentRuns,
  backgroundAgentSessions,
  backgroundAgents,
} from "../../db/schema";
import { BgAgentForbiddenError } from "../errors";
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
  const {
    database,
    queue,
    auditStore,
    actionCards,
    goalsStore,
    streamBus,
    onGoalWaitBarrierCleared,
    now,
  } = core;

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
      .set({
        defaultBotId: botId,
        updatedAt: now(),
      })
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

    if (!inserted) {
      return { message: null, inserted: false };
    }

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

  function sanitizeBackgroundCardRows(
    rows: ActionCard["rows"] | undefined,
  ): ActionCard["rows"] {
    if (!rows || rows.length === 0) return [];
    return rows.slice(0, ACTION_CARD_LIMITS.rowsMax).map((row) => ({
      key: clipText(row.key, ACTION_CARD_LIMITS.rowKeyMax) || "Detail",
      lead:
        clipText(redactSecrets(row.lead), ACTION_CARD_LIMITS.rowLeadMax) ||
        "See details",
      ...(row.tone ? { tone: row.tone } : {}),
      ...(row.details && row.details.length > 0
        ? {
            details: row.details
              .slice(0, ACTION_CARD_LIMITS.rowDetailsMax)
              .map((detail) => ({
                k:
                  clipText(detail.k, ACTION_CARD_LIMITS.rowDetailKeyMax) ||
                  "Item",
                v:
                  clipText(
                    redactSecrets(detail.v),
                    ACTION_CARD_LIMITS.rowDetailValueMax,
                  ) || "-",
                ...(detail.full !== undefined ? { full: detail.full } : {}),
              })),
          }
        : {}),
      ...(row.body?.trim()
        ? {
            body: clipText(
              redactSecrets(row.body),
              ACTION_CARD_LIMITS.rowBodyMax,
            ),
          }
        : {}),
      ...(row.table ? { table: row.table } : {}),
    }));
  }

  async function upsertBackgroundActionCard(input: {
    session: BackgroundAgentSessionRow;
    agent: BackgroundAgentRow;
    sourceRef: string;
    kind: ActionCard["kind"];
    status: ActionCard["status"];
    stopReason: ActionCard["stopReason"];
    headline: string;
    summary: string;
    ctaLabel: string;
    safetyFloor?: string;
    recommendation?: string;
    rows?: ActionCard["rows"];
    preview?: ActionCard["preview"];
    icons?: ActionCard["icons"];
  }): Promise<ActionCard | null> {
    if (!actionCards) return null;
    const { card, created } = await actionCards.store.upsertCard({
      ownerUserId: input.session.ownerUserId,
      botId: input.session.botId,
      channelId: input.session.originChannelId,
      sourceKind: "background_agent",
      sourceRef: clipText(input.sourceRef, ACTION_CARD_LIMITS.sourceRefMax),
      kind: input.kind,
      status: input.status,
      stopReason: input.stopReason,
      headline:
        clipText(input.headline, ACTION_CARD_LIMITS.headlineMax) ||
        clipText(
          `${input.agent.name} update`,
          ACTION_CARD_LIMITS.headlineMax,
        ) ||
        "Background agent update",
      summary:
        clipText(redactSecrets(input.summary), ACTION_CARD_LIMITS.summaryMax) ||
        "Review update.",
      ctaLabel:
        clipText(input.ctaLabel, ACTION_CARD_LIMITS.ctaLabelMax) ||
        "Slide to confirm",
      ...(input.safetyFloor?.trim()
        ? {
            safetyFloor: clipText(
              input.safetyFloor,
              ACTION_CARD_LIMITS.safetyFloorMax,
            ),
          }
        : {}),
      ...(input.recommendation?.trim()
        ? {
            recommendation: clipText(
              input.recommendation,
              ACTION_CARD_LIMITS.recommendationMax,
            ),
          }
        : {}),
      rows: sanitizeBackgroundCardRows(input.rows),
      ...(input.preview ? { preview: input.preview } : {}),
      ...(input.icons && input.icons.length > 0
        ? { icons: input.icons.slice(0, ACTION_CARD_LIMITS.iconsMax) }
        : {}),
    });

    await database
      .update(backgroundAgentSessions)
      .set({
        actionCardId: card.id,
        updatedAt: now(),
      })
      .where(eq(backgroundAgentSessions.id, input.session.id));

    actionCards.events.publish(input.session.ownerUserId, {
      type: created ? "card.created" : "card.updated",
      card,
    });
    return card;
  }

  async function upsertProactiveBackgroundActionCard(input: {
    agent: BackgroundAgentRow;
    sourceRefToken?: string;
    kind:
      | "briefing"
      | "decision"
      | "questions"
      | "approval"
      | "merge"
      | "media";
    status: ActionCard["status"];
    stopReason: ActionCard["stopReason"];
    headline: string;
    summary: string;
    ctaLabel: string;
    safetyFloor?: string;
    recommendation?: string;
    rows?: ActionCard["rows"];
    preview?: ActionCard["preview"];
    icons?: ActionCard["icons"];
  }): Promise<{ card: ActionCard; created: boolean } | null> {
    if (!actionCards) return null;
    if (!input.agent.ownerUserId || !input.agent.defaultBotId) {
      throw new Error(
        "Background Agent is missing ownerUserId or defaultBotId.",
      );
    }

    const ownerUserId = input.agent.ownerUserId;
    const botId = input.agent.defaultBotId;

    const [bot] = await database
      .select({
        id: agents.id,
        type: agents.type,
        ownerUserId: agentProfiles.ownerUserId,
        visibility: agentProfiles.visibility,
        deletedAt: agentProfiles.deletedAt,
      })
      .from(agents)
      .leftJoin(agentProfiles, eq(agentProfiles.agentId, agents.id))
      .where(eq(agents.id, botId))
      .limit(1);

    if (bot?.type !== "built_in" || bot.deletedAt !== null) {
      throw new BgAgentForbiddenError(
        "The default Bot bound to this Background Agent is unavailable or has been deleted.",
      );
    }
    if (bot.visibility === "private" && bot.ownerUserId !== ownerUserId) {
      throw new BgAgentForbiddenError(
        "The default Bot bound to this Background Agent is not accessible to the owner.",
      );
    }

    let channelId: string | null = null;
    if (core.resolveDirectThread) {
      const direct = await core
        .resolveDirectThread(ownerUserId, botId)
        .catch(() => null);
      if (!direct) {
        throw new BgAgentForbiddenError(
          "Could not resolve the canonical direct conversation for default_bot_id.",
        );
      }
      channelId = direct.channelId;
    }

    const rawToken = input.sourceRefToken?.trim() ?? "";
    const safeToken =
      rawToken.replace(/[^A-Za-z0-9._-]/g, "").slice(0, 80) || randomUUID();
    // Security invariant: NEVER allow bg-perm: or bg-session: prefixes on proactive remote cards.
    const forcedSourceRef = clipText(
      `bg-proactive:${input.agent.id}:${safeToken}`,
      ACTION_CARD_LIMITS.sourceRefMax,
    );

    const { card, created } = await actionCards.store.upsertCard({
      ownerUserId,
      botId,
      channelId,
      sourceKind: "background_agent",
      sourceRef: forcedSourceRef,
      kind: input.kind,
      status: input.status,
      stopReason: input.stopReason,
      headline:
        clipText(input.headline, ACTION_CARD_LIMITS.headlineMax) ||
        clipText(
          `${input.agent.name} update`,
          ACTION_CARD_LIMITS.headlineMax,
        ) ||
        "Background agent update",
      summary:
        clipText(redactSecrets(input.summary), ACTION_CARD_LIMITS.summaryMax) ||
        "Review update.",
      ctaLabel:
        clipText(input.ctaLabel, ACTION_CARD_LIMITS.ctaLabelMax) ||
        "Acknowledge",
      ...(input.safetyFloor?.trim()
        ? {
            safetyFloor: clipText(
              input.safetyFloor,
              ACTION_CARD_LIMITS.safetyFloorMax,
            ),
          }
        : {}),
      ...(input.recommendation?.trim()
        ? {
            recommendation: clipText(
              input.recommendation,
              ACTION_CARD_LIMITS.recommendationMax,
            ),
          }
        : {}),
      rows: sanitizeBackgroundCardRows(input.rows),
      ...(input.preview ? { preview: input.preview } : {}),
      ...(input.icons && input.icons.length > 0
        ? { icons: input.icons.slice(0, ACTION_CARD_LIMITS.iconsMax) }
        : {}),
    });

    actionCards.events.publish(ownerUserId, {
      type: created ? "card.created" : "card.updated",
      card,
    });

    if (actionCards.notifyPush) {
      try {
        actionCards.notifyPush(card, ownerUserId);
      } catch {
        // Non-blocking: push errors must never fail proactive card delivery.
      }
    }

    return { card, created };
  }

  /**
   * Attempts to increment `wakeup_count` and enqueue `bg_agent.callback`.
   * If `wakeup_count >= limits.maxWakeupsPerSession`, trips the loop circuit breaker:
   * transitions session -> `waiting_human`, audits `bg_agent.loop_breaker_tripped`,
   * upserts a Tier-2 `/board` Action Card, and does NOT wake the Bot.
   */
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

      await upsertBackgroundActionCard({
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

      streamBus.publish(input.session.ownerUserId, {
        type: "session.updated",
        sessionId: input.session.id,
        backgroundAgentId: input.agent.id,
        botId: input.session.botId,
        status: "waiting_human",
        title: input.session.title,
        wakeupCount: current?.wakeupCount ?? maxWakeups,
        totalCostUsdMicros:
          current?.totalCostUsdMicros ?? input.session.totalCostUsdMicros,
        ts: now().toISOString(),
      });

      return { woken: false, breakerTripped: true };
    }

    // Strictly monotonic unique key so human resets (`wakeupCount = 0`) never collide
    // with retained finished `work_items` rows from prior wakeups.
    const workKey = `cb:${input.session.id}:${randomUUID()}`;
    await queue.offer({
      kind: BG_AGENT_CALLBACK_KIND,
      key: workKey,
      payload: {
        sessionId: input.session.id,
        busyRetries: 0,
      } satisfies CallbackWorkPayload,
    });

    streamBus.publish(input.session.ownerUserId, {
      type: "session.updated",
      sessionId: input.session.id,
      backgroundAgentId: input.agent.id,
      botId: input.session.botId,
      status: incremented.status,
      title: incremented.title,
      wakeupCount: incremented.wakeupCount,
      totalCostUsdMicros: incremented.totalCostUsdMicros,
      ts: now().toISOString(),
    });

    return { woken: true, breakerTripped: false, workKey };
  }

  async function syncGoalWaitBarrierOnSessionOpen(input: {
    ownerUserId: string;
    botId: string;
    sessionId: string;
    agentName: string;
  }): Promise<string | null> {
    if (!goalsStore) return null;
    const goal = await goalsStore
      .getLatestForOwner(input.ownerUserId, input.botId)
      .catch(() => null);
    if (goal?.status !== "active") return null;

    const openSessions = await database
      .select({ id: backgroundAgentSessions.id })
      .from(backgroundAgentSessions)
      .where(
        and(
          eq(backgroundAgentSessions.ownerUserId, input.ownerUserId),
          eq(backgroundAgentSessions.botId, input.botId),
          eq(backgroundAgentSessions.botGoalId, goal.id),
          inArray(backgroundAgentSessions.status, [...OPEN_SESSION_STATUSES]),
        ),
      );

    const hasMultiple =
      openSessions.filter((row) => row.id !== input.sessionId).length > 0;
    const target = hasMultiple
      ? "background_agents"
      : `bg-session:${input.sessionId}`;
    const reason = hasMultiple
      ? "Waiting for active Background Agents to finish."
      : `Waiting for Background Agent ${input.agentName} (${input.sessionId}).`;

    await goalsStore
      .setWaitBarrierForOwner(input.ownerUserId, input.botId, {
        type: "session",
        target,
        reason,
      })
      .catch(() => null);

    return goal.id;
  }

  async function clearGoalWaitBarrierIfDone(
    session: BackgroundAgentSessionRow,
  ): Promise<void> {
    if (!goalsStore || !session.botGoalId) return;
    const remaining = await database
      .select({ id: backgroundAgentSessions.id })
      .from(backgroundAgentSessions)
      .where(
        and(
          eq(backgroundAgentSessions.botGoalId, session.botGoalId),
          inArray(backgroundAgentSessions.status, [...OPEN_SESSION_STATUSES]),
        ),
      )
      .limit(1);

    if (remaining.length > 0) return;

    const clearedSingle = await goalsStore
      .clearWaitBarrierIfMatches(
        session.ownerUserId,
        session.botId,
        `bg-session:${session.id}`,
      )
      .catch(() => null);
    const clearedMulti = clearedSingle
      ? null
      : await goalsStore
          .clearWaitBarrierIfMatches(
            session.ownerUserId,
            session.botId,
            "background_agents",
          )
          .catch(() => null);

    if (clearedSingle || clearedMulti) {
      await onGoalWaitBarrierCleared?.({
        userId: session.ownerUserId,
        botId: session.botId,
        threadId: session.originThreadId,
        channelId: session.originChannelId,
      }).catch(() => {});
    }
  }

  async function enqueueControl(
    sessionId: string,
    msgId: string,
    payload: ControlWorkPayload,
  ): Promise<void> {
    const serialized: Record<string, unknown> = { ...payload };
    await queue.offer({
      kind: BG_AGENT_CONTROL_KIND,
      key: `ctrl:${sessionId}:${msgId}`,
      payload: serialized,
    });
  }

  /**
   * Executes a per-run atomic budget circuit breaker when `cost_usd_micros` exceeds
   * `budget_limit_usd_micros` or the owner's rolling 24h spend exceeds `maxDailyCostUsd`.
   */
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

    await upsertBackgroundActionCard({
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
    streamBus.publish(input.session.ownerUserId, {
      type: "session.updated",
      sessionId: input.session.id,
      backgroundAgentId: input.agent.id,
      botId: input.session.botId,
      status: "waiting_human",
      title: input.session.title,
      totalCostUsdMicros:
        updatedSession?.totalCostUsdMicros ?? input.session.totalCostUsdMicros,
      ts: timestamp.toISOString(),
    });

    return true;
  }

  return {
    rollingDailySpendMicros,
    autoBindDefaultBotIfUnset,
    appendMessage,
    upsertBackgroundActionCard,
    upsertProactiveBackgroundActionCard,
    scheduleBotWakeupOrTripBreaker,
    syncGoalWaitBarrierOnSessionOpen,
    clearGoalWaitBarrierIfDone,
    enqueueControl,
    tripBudgetBreaker,
  };
}
