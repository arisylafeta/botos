import { randomUUID } from "node:crypto";
import {
  ACTION_CARD_LIMITS,
  type ActionCard,
} from "@openbot/shared/action-card";
import { ACTIVE_RUN_STATUSES } from "@openbot/shared/background-agents";
import { redactSecrets } from "@openbot/shared/run-error";
import { and, eq, inArray, sql } from "drizzle-orm";
import { recordAuditEvent } from "../../audit";
import {
  type BackgroundAgentRow,
  type BackgroundAgentRunRow,
  type BackgroundAgentSessionRow,
  backgroundAgentRuns,
  backgroundAgentSessions,
} from "../../db/schema";
import type { BgAgentEvent, PermissionReply } from "../drivers/types";
import type { BudgetAndLimitsOps } from "./budget-and-limits";
import {
  clipText,
  formatUsd,
  MICROS_PER_USD,
  parseLimits,
  type RecordEventInput,
  type RecordEventResult,
  type RuntimeCore,
} from "./types";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function createInteractiveEventHandlers(
  core: RuntimeCore,
  budget: BudgetAndLimitsOps,
) {
  const { database, auditStore, permissionPolicy, streamBus } = core;

  async function handlePermissionRequested(
    session: BackgroundAgentSessionRow,
    agent: BackgroundAgentRow,
    run: BackgroundAgentRunRow,
    event: Extract<BgAgentEvent, { type: "permission.requested" }>,
    input: RecordEventInput,
    timestamp: Date,
  ): Promise<RecordEventResult> {
    const verdict = permissionPolicy.evaluatePermission({
      permissionMode: session.permissionMode,
      worktreePath: session.worktreePath,
      event,
      autoReviewed: input.autoReviewed,
    });

    const { inserted } = await budget.appendMessage({
      sessionId: session.id,
      runId: run.id,
      direction: "agent_to_bot",
      kind: "permission_request",
      externalEventId:
        input.externalEventId ?? `perm:${run.id}:${event.requestId}`,
      contentText: `${event.title}${event.command ? `\nCommand: ${event.command}` : ""}${event.filePath ? `\nFile: ${event.filePath}` : ""}`,
      payload: {
        requestId: event.requestId,
        toolName: event.toolName,
        kind: event.kind,
        command: event.command,
        filePath: event.filePath,
        diff: event.diff,
        options: event.options,
        tier: verdict.tier,
      },
      ownerUserId: session.ownerUserId,
    });

    if (!inserted) {
      return { handled: true, deduplicated: true, permissionVerdict: verdict };
    }

    if (verdict.tier === 0) {
      const allowOption =
        event.options.find((opt) => opt.kind === "allow_once") ??
        event.options[0];
      const reply: PermissionReply = {
        decision: "allow_once",
        ...(allowOption ? { optionId: allowOption.id } : {}),
        note: verdict.reason,
      };

      const { message: decisionMsg } = await budget.appendMessage({
        sessionId: session.id,
        runId: run.id,
        direction: "system",
        kind: "permission_decision",
        contentText: `Auto-allowed (Tier 0): ${event.title} — ${verdict.reason}`,
        payload: { requestId: event.requestId, reply, tier: 0 },
        ownerUserId: session.ownerUserId,
      });

      await budget.enqueueControl(session.id, decisionMsg?.id ?? randomUUID(), {
        op: "permission_reply",
        sessionId: session.id,
        runId: run.id,
        requestId: event.requestId,
        reply,
      });

      await recordAuditEvent(auditStore, {
        eventType: "bg_agent.permission_decided",
        targetType: "background_agent_session",
        targetId: session.id,
        actorUserId: session.ownerUserId,
        initiator: {
          kind: "background_agent",
          id: agent.id,
          sessionId: session.id,
        },
        payload: {
          backgroundAgentId: agent.id,
          runId: run.id,
          requestId: event.requestId,
          decision: "allow_once",
          tier: 0,
          reason: verdict.reason,
        },
      });

      streamBus.publish(session.ownerUserId, {
        type: "permission.resolved",
        sessionId: session.id,
        runId: run.id,
        requestId: event.requestId,
        decision: "allow_once",
        tier: 0,
        ts: timestamp.toISOString(),
      });

      return { handled: true, permissionVerdict: verdict };
    }

    const nextMeta = {
      ...(isRecord(session.metadata) ? session.metadata : {}),
      pendingPermissionRequestId: event.requestId,
    };
    await database
      .update(backgroundAgentRuns)
      .set({
        status: "waiting_permission",
        heartbeatAt: timestamp,
        updatedAt: timestamp,
      })
      .where(
        and(
          eq(backgroundAgentRuns.id, run.id),
          inArray(backgroundAgentRuns.status, [...ACTIVE_RUN_STATUSES]),
        ),
      );
    await database
      .update(backgroundAgentSessions)
      .set({
        status: "waiting_permission",
        pendingPermissionId: event.requestId,
        metadata: nextMeta,
        updatedAt: timestamp,
      })
      .where(eq(backgroundAgentSessions.id, session.id));

    const detailRows: ActionCard["rows"] = [
      {
        key: event.kind === "command" ? "Command" : "Target",
        lead:
          clipText(
            event.command ?? event.filePath ?? event.title,
            ACTION_CARD_LIMITS.rowLeadMax,
          ) || "Requested action",
        tone: "danger",
        details: [
          { k: "Agent", v: clipText(agent.name, 100) || "Background agent" },
          { k: "Tool", v: clipText(event.toolName, 100) || "tool" },
          ...(session.worktreeBranch?.trim()
            ? [{ k: "Branch", v: clipText(session.worktreeBranch, 100) }]
            : []),
        ],
        ...(event.diff?.trim()
          ? {
              body: clipText(
                redactSecrets(event.diff),
                ACTION_CARD_LIMITS.rowBodyMax,
              ),
            }
          : {}),
      },
    ];

    const card = await budget.upsertBackgroundActionCard({
      session,
      agent,
      sourceRef: `bg-perm:${session.id}:${event.requestId}`,
      kind: "steps",
      status: "needs_you",
      stopReason: "decision",
      headline: `${agent.name} requests approval: ${event.title}`,
      summary: verdict.reason,
      ctaLabel: "Slide to approve",
      safetyFloor: verdict.safetyFloor,
      icons: [event.kind === "command" ? "terminal" : "approval", "warning"],
      rows: detailRows,
    });

    streamBus.publish(session.ownerUserId, {
      type: "permission.requested",
      sessionId: session.id,
      runId: run.id,
      requestId: event.requestId,
      title: event.title,
      kind: event.kind,
      ...(event.command ? { command: event.command } : {}),
      ...(event.filePath ? { filePath: event.filePath } : {}),
      actionCardId: card?.id ?? null,
      ts: timestamp.toISOString(),
    });

    return {
      handled: true,
      permissionVerdict: verdict,
      actionCardId: card?.id ?? null,
    };
  }

  async function handleInputRequested(
    session: BackgroundAgentSessionRow,
    agent: BackgroundAgentRow,
    run: BackgroundAgentRunRow,
    event: Extract<BgAgentEvent, { type: "input.requested" }>,
    input: RecordEventInput,
    timestamp: Date,
  ): Promise<RecordEventResult> {
    const verdict = permissionPolicy.evaluateInputRequest({ event });
    const { message, inserted } = await budget.appendMessage({
      sessionId: session.id,
      runId: run.id,
      direction: "agent_to_bot",
      kind: "question",
      externalEventId:
        input.externalEventId ?? `input:${run.id}:${event.requestId}`,
      contentText: event.prompt,
      payload: {
        requestId: event.requestId,
        inputKind: event.inputKind,
        ...(event.choices ? { choices: event.choices } : {}),
      },
      ownerUserId: session.ownerUserId,
    });

    if (!inserted || !message) return { handled: true, deduplicated: true };

    await database
      .update(backgroundAgentRuns)
      .set({
        status: "waiting_input",
        heartbeatAt: timestamp,
        updatedAt: timestamp,
      })
      .where(
        and(
          eq(backgroundAgentRuns.id, run.id),
          inArray(backgroundAgentRuns.status, [...ACTIVE_RUN_STATUSES]),
        ),
      );

    if (verdict.tier === 2) {
      await database
        .update(backgroundAgentSessions)
        .set({
          status: "waiting_human",
          pendingQuestionId: message.id,
          updatedAt: timestamp,
        })
        .where(eq(backgroundAgentSessions.id, session.id));

      const card = await budget.upsertBackgroundActionCard({
        session,
        agent,
        sourceRef: `bg-session:${session.id}`,
        kind: "steps",
        status: "needs_you",
        stopReason: "decision",
        headline: `${agent.name} needs your authentication`,
        summary: event.prompt,
        ctaLabel: "Confirm & Continue",
        safetyFloor: "Authentication prompts require direct human input.",
        icons: ["warning", "bot"],
      });
      return { handled: true, actionCardId: card?.id ?? null };
    }

    const [updatedSession] = await database
      .update(backgroundAgentSessions)
      .set({
        status: "waiting_bot",
        pendingQuestionId: message.id,
        updatedAt: timestamp,
      })
      .where(eq(backgroundAgentSessions.id, session.id))
      .returning();

    await budget.scheduleBotWakeupOrTripBreaker({
      session: updatedSession ?? session,
      agent,
      reason: `input.requested:${event.requestId}`,
    });
    return { handled: true };
  }

  async function handleUsage(
    session: BackgroundAgentSessionRow,
    agent: BackgroundAgentRow,
    run: BackgroundAgentRunRow,
    event: Extract<BgAgentEvent, { type: "usage" }>,
    input: RecordEventInput,
    timestamp: Date,
  ): Promise<RecordEventResult> {
    const limits = parseLimits(agent.limitsConfig);
    const deltaCost = Math.max(0, Math.round(event.costUsdMicros ?? 0));
    const deltaIn = Math.max(0, Math.round(event.inputTokens ?? 0));
    const deltaOut = Math.max(0, Math.round(event.outputTokens ?? 0));
    const deltaCached = Math.max(0, Math.round(event.cachedTokens ?? 0));
    const deltaReason = Math.max(0, Math.round(event.reasoningTokens ?? 0));

    if (input.externalEventId) {
      const { inserted } = await budget.appendMessage({
        sessionId: session.id,
        runId: run.id,
        direction: "system",
        kind: "usage_snapshot",
        externalEventId: input.externalEventId,
        contentText: `Usage snapshot: in=${deltaIn} out=${deltaOut} cost=${formatUsd(deltaCost)}`,
        payload: {
          inputTokens: deltaIn,
          outputTokens: deltaOut,
          cachedTokens: deltaCached,
          reasoningTokens: deltaReason,
          costUsdMicros: deltaCost,
          ...(event.model ? { model: event.model } : {}),
        },
        ownerUserId: session.ownerUserId,
      });
      if (!inserted) return { handled: true, deduplicated: true };
    }

    const [updatedRun] = await database
      .update(backgroundAgentRuns)
      .set({
        inputTokens: sql`${backgroundAgentRuns.inputTokens} + ${deltaIn}`,
        outputTokens: sql`${backgroundAgentRuns.outputTokens} + ${deltaOut}`,
        cachedTokens: sql`${backgroundAgentRuns.cachedTokens} + ${deltaCached}`,
        reasoningTokens: sql`${backgroundAgentRuns.reasoningTokens} + ${deltaReason}`,
        costUsdMicros: sql`${backgroundAgentRuns.costUsdMicros} + ${deltaCost}`,
        ...(event.model ? { modelUsed: event.model } : {}),
        heartbeatAt: timestamp,
        updatedAt: timestamp,
      })
      .where(eq(backgroundAgentRuns.id, run.id))
      .returning();

    const [updatedSession] = await database
      .update(backgroundAgentSessions)
      .set({
        totalInputTokens: sql`${backgroundAgentSessions.totalInputTokens} + ${deltaIn}`,
        totalOutputTokens: sql`${backgroundAgentSessions.totalOutputTokens} + ${deltaOut}`,
        totalCostUsdMicros: sql`${backgroundAgentSessions.totalCostUsdMicros} + ${deltaCost}`,
        updatedAt: timestamp,
      })
      .where(eq(backgroundAgentSessions.id, session.id))
      .returning();

    const runCostMicros =
      updatedRun?.costUsdMicros ?? run.costUsdMicros + deltaCost;
    const runLimitMicros =
      updatedRun?.budgetLimitUsdMicros ??
      run.budgetLimitUsdMicros ??
      Math.round(limits.maxRunCostUsd * MICROS_PER_USD);

    if (runCostMicros >= runLimitMicros) {
      await budget.tripBudgetBreaker({
        session: updatedSession ?? session,
        run: updatedRun ?? run,
        agent,
        reason: `Per-run USD budget exceeded (${formatUsd(runCostMicros)} >= ${formatUsd(runLimitMicros)}).`,
        runCostMicros,
        dailyCostMicros: await budget.rollingDailySpendMicros(
          session.ownerUserId,
        ),
        limitUsd: runLimitMicros / MICROS_PER_USD,
      });
      return { handled: true };
    }

    const dailyCostMicros = await budget.rollingDailySpendMicros(
      session.ownerUserId,
    );
    const dailyLimitMicros = Math.round(
      limits.maxDailyCostUsd * MICROS_PER_USD,
    );
    if (dailyCostMicros >= dailyLimitMicros) {
      await budget.tripBudgetBreaker({
        session: updatedSession ?? session,
        run: updatedRun ?? run,
        agent,
        reason: `Rolling 24h USD spend exceeded (${formatUsd(dailyCostMicros)} >= $${limits.maxDailyCostUsd}).`,
        runCostMicros,
        dailyCostMicros,
        limitUsd: limits.maxDailyCostUsd,
      });
    }
    return { handled: true };
  }

  return { handlePermissionRequested, handleInputRequested, handleUsage };
}
