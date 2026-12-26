import { randomUUID } from "node:crypto";
import {
  ACTION_CARD_LIMITS,
  type ActionCard,
} from "@openbot/shared/action-card";
import {
  ACTIVE_RUN_STATUSES,
  type MessageKind,
  type SessionStatus,
} from "@openbot/shared/background-agents";
import { redactSecrets, sanitizeRunError } from "@openbot/shared/run-error";
import { and, eq, inArray, sql } from "drizzle-orm";
import { backgroundRunAssertionTtlMs } from "../../agents/callback-token";
import { recordAuditEvent } from "../../audit";
import {
  type BackgroundAgentDiffSummary,
  type BackgroundAgentRow,
  type BackgroundAgentRunRow,
  type BackgroundAgentSessionRow,
  backgroundAgentRuns,
  backgroundAgentSessions,
} from "../../db/schema";
import type { BgAgentEvent, PermissionReply } from "../drivers/types";
import type { BgPermissionPolicy } from "../permission-policy";
import type { BudgetAndLimitsOps } from "./budget-and-limits";
import type { SessionQueries } from "./session-queries";
import {
  clipText,
  DAY_MS,
  formatUsd,
  MAX_MESSAGE_CONTENT_CHARS,
  MICROS_PER_USD,
  parseLimits,
  type RuntimeCore,
} from "./types";

export type RecordEventInput = {
  sessionId: string;
  runId: string;
  event: BgAgentEvent;
  externalEventId?: string | null;
  autoReviewed?: boolean;
};

export type RecordEventResult = {
  handled: boolean;
  deduplicated?: boolean;
  latched?: boolean;
  permissionVerdict?: ReturnType<BgPermissionPolicy["evaluatePermission"]>;
  actionCardId?: string | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function createEventProjector(
  core: RuntimeCore,
  queries: SessionQueries,
  budget: BudgetAndLimitsOps,
) {
  const {
    database,
    auditStore,
    worktreeManager,
    permissionPolicy,
    streamBus,
    onThreadWorkChanged,
    now,
    withSessionEventQueue,
    withEventWriteSlot,
  } = core;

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
      return {
        handled: true,
        deduplicated: true,
        permissionVerdict: verdict,
      };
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
        payload: {
          requestId: event.requestId,
          reply,
          tier: 0,
        },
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

    // Tier 2: Park run + session and create `/board` Action Card with SlideToConfirm.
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

    if (!inserted || !message) {
      return { handled: true, deduplicated: true };
    }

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

    // Deduplicate replayable usage events BEFORE mutating spend counters.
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
      if (!inserted) {
        return { handled: true, deduplicated: true };
      }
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

  async function handleTerminal(
    session: BackgroundAgentSessionRow,
    agent: BackgroundAgentRow,
    run: BackgroundAgentRunRow,
    event: Extract<BgAgentEvent, { type: "run.terminal" }>,
    input: RecordEventInput,
    timestamp: Date,
  ): Promise<RecordEventResult> {
    const sanitizedError = event.error ? sanitizeRunError(event.error) : null;
    const sanitizedSummary = event.summary
      ? redactSecrets(event.summary).slice(0, MAX_MESSAGE_CONTENT_CHARS)
      : null;

    // Per-run terminal latch guarantees simultaneous MCP deliver_result, Claude Stop hook,
    // and stream completion wake the Bot exactly once.
    const [latched] = await database
      .update(backgroundAgentRuns)
      .set({
        status: event.outcome,
        resultSummary: sanitizedSummary,
        ...(event.structuredOutput !== undefined
          ? {
              resultPayload: isRecord(event.structuredOutput)
                ? event.structuredOutput
                : { value: event.structuredOutput },
            }
          : {}),
        error: sanitizedError,
        callbackNonceHash: null,
        finishedAt: timestamp,
        updatedAt: timestamp,
      })
      .where(
        and(
          eq(backgroundAgentRuns.id, run.id),
          inArray(backgroundAgentRuns.status, [...ACTIVE_RUN_STATUSES]),
        ),
      )
      .returning();

    if (!latched) {
      return { handled: true, latched: false };
    }

    // Independent ground-truth git diff verification on local worktrees.
    let diffSummary = session.diffSummary ?? null;
    let nextWorktreeState = session.worktreeState;
    if (
      agent.executionLocality === "local_host" &&
      session.worktreePath &&
      session.worktreeState === "active"
    ) {
      diffSummary = await worktreeManager
        .snapshotDiff({
          worktreePath: session.worktreePath,
          baseCommit: session.worktreeBaseCommit,
          prUrl: session.diffSummary?.prUrl,
        })
        .catch(() => diffSummary);
      if (
        diffSummary &&
        (diffSummary.dirty ||
          diffSummary.filesChanged > 0 ||
          diffSummary.commits.length > 0)
      ) {
        nextWorktreeState = "retained_for_review";
      }
    }

    const msgKind: MessageKind =
      event.outcome === "completed"
        ? "completed"
        : event.outcome === "cancelled"
          ? "cancelled"
          : "failed";
    const bodyText =
      sanitizedSummary ||
      sanitizedError ||
      `Run #${run.runNumber} ${event.outcome}.`;

    await budget.appendMessage({
      sessionId: session.id,
      runId: run.id,
      direction: "agent_to_bot",
      kind: msgKind,
      externalEventId:
        input.externalEventId ?? `terminal:${run.id}:${event.outcome}`,
      contentText: bodyText,
      payload: {
        outcome: event.outcome,
        ...(event.exitCode !== undefined ? { exitCode: event.exitCode } : {}),
        ...(diffSummary ? { diffSummary } : {}),
        ...(event.structuredOutput !== undefined
          ? { structuredOutput: event.structuredOutput }
          : {}),
      },
      ownerUserId: session.ownerUserId,
    });

    const [updatedSession] = await database
      .update(backgroundAgentSessions)
      .set({
        status: event.outcome,
        pendingPermissionId: null,
        pendingQuestionId: null,
        diffSummary,
        worktreeState: nextWorktreeState,
        lastCallbackAt: timestamp,
        closedAt: timestamp,
        updatedAt: timestamp,
      })
      .where(eq(backgroundAgentSessions.id, session.id))
      .returning();

    await budget.clearGoalWaitBarrierIfDone(updatedSession ?? session);

    const recommendActionCard = Boolean(
      isRecord(event.structuredOutput) &&
        event.structuredOutput.recommendActionCard === true,
    );

    let actionCardId: string | null = null;
    if (session.callbackMode === "action_card_only" || recommendActionCard) {
      const diffLine = diffSummary
        ? `Ground-truth git diff: ${diffSummary.filesChanged} file(s), +${diffSummary.insertions}/-${diffSummary.deletions}, ${diffSummary.commits.length} commit(s)`
        : "No local git diff";
      const card = await budget.upsertBackgroundActionCard({
        session: updatedSession ?? session,
        agent,
        sourceRef: `bg-session:${session.id}`,
        kind: event.outcome === "failed" ? "error" : "artifact",
        status: event.outcome === "failed" ? "failed" : "ready",
        stopReason: event.outcome === "failed" ? "failed" : "review",
        headline: `${agent.name}: ${session.title}`,
        summary: bodyText,
        ctaLabel:
          event.outcome === "failed" ? "Acknowledge" : "Approve & Finish",
        icons: [event.outcome === "failed" ? "error" : "code", "bot"],
        rows: [
          {
            key: "Ground Truth",
            lead: clipText(diffLine, ACTION_CARD_LIMITS.rowLeadMax),
            tone: event.outcome === "failed" ? "danger" : "good",
            details: [
              { k: "Status", v: event.outcome },
              {
                k: "Spend",
                v: formatUsd(
                  updatedSession?.totalCostUsdMicros ??
                    session.totalCostUsdMicros,
                ),
              },
              ...(session.worktreeBranch?.trim()
                ? [
                    {
                      k: "Branch",
                      v: clipText(
                        session.worktreeBranch,
                        ACTION_CARD_LIMITS.rowDetailValueMax,
                      ),
                    },
                  ]
                : []),
            ],
            ...(diffSummary?.patchPreview?.trim()
              ? {
                  body: clipText(
                    redactSecrets(diffSummary.patchPreview),
                    ACTION_CARD_LIMITS.rowBodyMax,
                  ),
                }
              : {}),
          },
        ],
      });
      actionCardId = card?.id ?? null;
    }

    if (session.callbackMode === "wake_bot") {
      await budget.scheduleBotWakeupOrTripBreaker({
        session: updatedSession ?? session,
        agent,
        reason: `run.terminal:${event.outcome}`,
      });
    }

    streamBus.publish(session.ownerUserId, {
      type: "run.updated",
      sessionId: session.id,
      runId: run.id,
      backgroundAgentId: agent.id,
      status: event.outcome,
      costUsdMicros: latched.costUsdMicros,
      ts: timestamp.toISOString(),
    });
    streamBus.publish(session.ownerUserId, {
      type: "session.updated",
      sessionId: session.id,
      backgroundAgentId: agent.id,
      botId: session.botId,
      status: event.outcome,
      title: session.title,
      totalCostUsdMicros:
        updatedSession?.totalCostUsdMicros ?? session.totalCostUsdMicros,
      ts: timestamp.toISOString(),
    });
    void onThreadWorkChanged?.(session.originThreadId).catch(() => {});

    return { handled: true, latched: true, actionCardId };
  }

  async function recordEventInner(
    input: RecordEventInput,
  ): Promise<RecordEventResult> {
    const loaded = await queries.loadSessionAndAgent(input.sessionId);
    if (!loaded) {
      return { handled: false };
    }
    const { session, agent } = loaded;
    const [run] = await database
      .select()
      .from(backgroundAgentRuns)
      .where(
        and(
          eq(backgroundAgentRuns.id, input.runId),
          eq(backgroundAgentRuns.sessionId, session.id),
        ),
      )
      .limit(1);

    if (!run) {
      return { handled: false };
    }

    const timestamp = now();
    const limits = parseLimits(agent.limitsConfig);

    // Renew callback lease on valid heartbeat (capped at 24h from creation).
    const maxCallbackExpiry = new Date(run.createdAt.getTime() + DAY_MS);
    const desiredExpiry = new Date(
      Math.min(
        maxCallbackExpiry.getTime(),
        timestamp.getTime() +
          backgroundRunAssertionTtlMs(limits.defaultTimeoutSec * 1_000),
      ),
    );

    const { event } = input;

    switch (event.type) {
      case "session.bound": {
        const nextMeta = {
          ...(isRecord(session.metadata) ? session.metadata : {}),
          ...(event.sessionFilePath
            ? { piSessionFile: event.sessionFilePath }
            : {}),
        };
        await database
          .update(backgroundAgentSessions)
          .set({
            externalSessionId: event.externalSessionId,
            metadata: nextMeta,
            updatedAt: timestamp,
          })
          .where(eq(backgroundAgentSessions.id, session.id));

        await database
          .update(backgroundAgentRuns)
          .set({
            externalRunId: event.externalRunId,
            ...(event.model ? { modelUsed: event.model } : {}),
            heartbeatAt: timestamp,
            updatedAt: timestamp,
          })
          .where(eq(backgroundAgentRuns.id, run.id));
        return { handled: true };
      }

      case "status": {
        if (
          !ACTIVE_RUN_STATUSES.includes(
            run.status as (typeof ACTIVE_RUN_STATUSES)[number],
          )
        ) {
          return { handled: true, latched: false };
        }
        if (
          event.status === "completed" ||
          event.status === "failed" ||
          event.status === "cancelled"
        ) {
          return recordEventInner({
            sessionId: input.sessionId,
            runId: input.runId,
            externalEventId: input.externalEventId,
            event: {
              type: "run.terminal",
              outcome: event.status,
              summary: event.label,
              ts: event.ts,
            },
          });
        }
        const sessionStatus: SessionStatus =
          event.status === "waiting_permission"
            ? "waiting_permission"
            : event.status === "waiting_input"
              ? "waiting_bot"
              : "running";
        await database
          .update(backgroundAgentRuns)
          .set({
            status: event.status,
            heartbeatAt: timestamp,
            callbackExpiresAt: desiredExpiry,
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
            status: sessionStatus,
            updatedAt: timestamp,
          })
          .where(eq(backgroundAgentSessions.id, session.id));

        streamBus.publish(session.ownerUserId, {
          type: "run.updated",
          sessionId: session.id,
          runId: run.id,
          backgroundAgentId: agent.id,
          status: event.status,
          ts: timestamp.toISOString(),
        });
        return { handled: true };
      }

      case "text.delta": {
        streamBus.publishProgressDebounced(session.ownerUserId, {
          type: "progress",
          sessionId: session.id,
          runId: run.id,
          summary: event.delta.slice(0, 400),
          ts: timestamp.toISOString(),
        });
        return { handled: true };
      }

      case "tool.activity": {
        if (event.phase === "completed" || event.phase === "failed") {
          await budget.appendMessage({
            sessionId: session.id,
            runId: run.id,
            direction: "system",
            kind: "progress",
            externalEventId: input.externalEventId,
            contentText: `${event.name} (${event.phase})${event.output ? `: ${event.output.slice(0, 400)}` : ""}`,
            payload: {
              callId: event.callId,
              toolName: event.name,
              phase: event.phase,
              ...(event.diff ? { diff: event.diff } : {}),
              ...(event.autoReviewed !== undefined
                ? { autoReviewed: event.autoReviewed }
                : {}),
            },
            ownerUserId: session.ownerUserId,
          });
        } else {
          streamBus.publishProgressDebounced(session.ownerUserId, {
            type: "progress",
            sessionId: session.id,
            runId: run.id,
            summary: `Running ${event.name}…`,
            ts: timestamp.toISOString(),
          });
        }
        return { handled: true };
      }

      case "plan.updated": {
        const nextMeta = {
          ...(isRecord(session.metadata) ? session.metadata : {}),
          plan: event.steps,
        };
        await database
          .update(backgroundAgentSessions)
          .set({ metadata: nextMeta, updatedAt: timestamp })
          .where(eq(backgroundAgentSessions.id, session.id));
        streamBus.publishProgressDebounced(session.ownerUserId, {
          type: "progress",
          sessionId: session.id,
          runId: run.id,
          summary:
            event.steps.find((s) => s.status === "in_progress")?.title ??
            `Plan updated (${event.steps.length} steps)`,
          step: event.steps.filter((s) => s.status === "completed").length + 1,
          totalSteps: event.steps.length,
          ts: timestamp.toISOString(),
        });
        return { handled: true };
      }

      case "permission.requested":
        return handlePermissionRequested(
          session,
          agent,
          run,
          event,
          input,
          timestamp,
        );

      case "input.requested":
        return handleInputRequested(
          session,
          agent,
          run,
          event,
          input,
          timestamp,
        );

      case "artifact": {
        const { inserted } = await budget.appendMessage({
          sessionId: session.id,
          runId: run.id,
          direction: "agent_to_bot",
          kind: "artifact",
          externalEventId: input.externalEventId,
          contentText: `${event.title}${event.uri ? ` (${event.uri})` : ""}`,
          payload: {
            kind: event.kind,
            title: event.title,
            ...(event.uri ? { uri: event.uri } : {}),
            ...(event.meta ? { meta: event.meta } : {}),
          },
          ownerUserId: session.ownerUserId,
        });
        if (!inserted) return { handled: true, deduplicated: true };

        if (event.kind === "pr" && event.uri) {
          const nextDiff: BackgroundAgentDiffSummary = {
            filesChanged: session.diffSummary?.filesChanged ?? 0,
            insertions: session.diffSummary?.insertions ?? 0,
            deletions: session.diffSummary?.deletions ?? 0,
            commits: session.diffSummary?.commits ?? [],
            dirty: session.diffSummary?.dirty ?? false,
            ...(session.diffSummary?.patchPreview
              ? { patchPreview: session.diffSummary.patchPreview }
              : {}),
            prUrl: event.uri,
          };
          await database
            .update(backgroundAgentSessions)
            .set({ diffSummary: nextDiff, updatedAt: timestamp })
            .where(eq(backgroundAgentSessions.id, session.id));
        }
        return { handled: true };
      }

      case "usage":
        return handleUsage(session, agent, run, event, input, timestamp);

      case "cursor": {
        await database
          .update(backgroundAgentRuns)
          .set({
            watchCursor: event.cursor,
            heartbeatAt: timestamp,
            callbackExpiresAt: desiredExpiry,
            updatedAt: timestamp,
          })
          .where(eq(backgroundAgentRuns.id, run.id));
        return { handled: true };
      }

      case "run.terminal":
        return handleTerminal(session, agent, run, event, input, timestamp);
    }
  }

  async function recordEvent(
    input: RecordEventInput,
  ): Promise<RecordEventResult> {
    return withSessionEventQueue(input.sessionId, () =>
      withEventWriteSlot(() => recordEventInner(input)),
    );
  }

  return { recordEvent };
}
