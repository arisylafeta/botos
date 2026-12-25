import { createHash, randomUUID } from "node:crypto";
import {
  ACTIVE_RUN_STATUSES,
  type CallbackMode,
  type PermissionMode,
  type SessionStatus,
} from "@openbot/shared/background-agents";
import { sanitizeRunError } from "@openbot/shared/run-error";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import {
  backgroundRunAssertionTtlMs,
  hashCallbackToken,
} from "../../agents/callback-token";
import { PERSON_INITIATOR, recordAuditEvent } from "../../audit";
import { encryptSecret } from "../../credentials";
import {
  agentProfiles,
  type BackgroundAgentMessageRow,
  type BackgroundAgentSessionRow,
  backgroundAgentMessages,
  backgroundAgentRuns,
  backgroundAgentSessions,
  pluginGrants,
} from "../../db/schema";
import { currentEdition } from "../../edition";
import type { PermissionReply } from "../drivers/types";
import {
  BgAgentConflictError,
  BgAgentForbiddenError,
  BgAgentNotFoundError,
  BgAgentValidationError,
} from "../errors";
import { BG_AGENT_PLUGIN_GRANT_KIND, type BgAgentActor } from "../store";
import type { BudgetAndLimitsOps } from "./budget-and-limits";
import type { DriverContextOps } from "./driver-context";
import {
  type SessionQueries,
  toRunDto,
  toSessionSummaryDto,
} from "./session-queries";
import {
  assertLocalHostSubprocessAllowed,
  BG_AGENT_DISPATCH_KIND,
  BG_REPLY_NOTIFY_CHANNEL,
  type BgRunDto,
  type BgSessionSummaryDto,
  type CreateSessionInput,
  type DispatchFromBotInput,
  type DispatchFromBotResult,
  type DispatchWorkPayload,
  deriveTitle,
  getBotGrantPolicy,
  MAX_MESSAGE_CONTENT_CHARS,
  MICROS_PER_USD,
  mintEphemeralCallbackToken,
  parseLimits,
  type RuntimeCore,
  type StartRunInput,
} from "./types";

export type SessionLifecycleOps = ReturnType<typeof createSessionLifecycle>;

export function createSessionLifecycle(
  core: RuntimeCore,
  queries: SessionQueries,
  budget: BudgetAndLimitsOps,
  driverCtx: DriverContextOps,
) {
  const {
    database,
    queue,
    encryptionKey,
    auditStore,
    worktreeManager,
    actionCards,
    goalsStore,
    streamBus,
    onThreadWorkChanged,
    now,
    withLocalAgentTxQueue,
    trackConnectionId,
  } = core;

  /**
   * Attempts a cross-replica atomic inline-reply CAS for a blocking MCP `ask_bot` question.
   * Returns `{ delivered: true, replyId }` only if this transaction cleared `inline_wait_expires_at`
   * before DB `now()`.
   */
  async function tryInlineReplyCas(input: {
    sessionId: string;
    questionId: string;
    direction: "bot_to_agent" | "human_to_agent";
    contentText: string;
    actorUserId: string;
    fromHuman: boolean;
  }): Promise<{ delivered: true; replyId: string } | { delivered: false }> {
    return database.transaction(async (tx) => {
      const [claimed] = await tx
        .update(backgroundAgentMessages)
        .set({ inlineWaitExpiresAt: null })
        .where(
          and(
            eq(backgroundAgentMessages.id, input.questionId),
            eq(backgroundAgentMessages.sessionId, input.sessionId),
            sql`${backgroundAgentMessages.inlineWaitExpiresAt} > now()`,
          ),
        )
        .returning({
          id: backgroundAgentMessages.id,
          runId: backgroundAgentMessages.runId,
        });

      if (!claimed) {
        return { delivered: false };
      }

      const replyId = `bgm_${randomUUID()}`;
      await tx.insert(backgroundAgentMessages).values({
        id: replyId,
        sessionId: input.sessionId,
        runId: claimed.runId,
        direction: input.direction,
        kind: "reply",
        inReplyToId: claimed.id,
        contentText: input.contentText.slice(0, MAX_MESSAGE_CONTENT_CHARS),
        payload: { inline: true },
      });

      await tx
        .update(backgroundAgentSessions)
        .set({
          pendingQuestionId: null,
          status: "running",
          ...(input.fromHuman ? { wakeupCount: 0 } : {}),
          updatedAt: now(),
        })
        .where(eq(backgroundAgentSessions.id, input.sessionId));

      if (claimed.runId) {
        await tx
          .update(backgroundAgentRuns)
          .set({ status: "running", updatedAt: now() })
          .where(
            and(
              eq(backgroundAgentRuns.id, claimed.runId),
              eq(backgroundAgentRuns.status, "waiting_input"),
            ),
          );
      }

      const notifyPayload = JSON.stringify({
        sessionId: input.sessionId,
        questionId: claimed.id,
        replyId,
      });
      await tx.execute(
        sql`select pg_notify(${BG_REPLY_NOTIFY_CHANNEL}, ${notifyPayload})`,
      );

      return { delivered: true, replyId };
    });
  }

  async function createSession(
    input: CreateSessionInput,
  ): Promise<BgSessionSummaryDto> {
    const agent = await queries.loadAgentById(input.backgroundAgentId);
    if (!agent || !queries.canAccessAgent(input.actor, agent)) {
      throw new BgAgentNotFoundError("Background agent not found.");
    }
    if (!agent.enabled || agent.status === "paused") {
      throw new BgAgentConflictError(
        `Background agent "${agent.name}" is currently paused or disabled.`,
      );
    }

    assertLocalHostSubprocessAllowed(agent.driver, agent.executionLocality, {
      allowLocalHostSubprocess: core.isLocalHostAllowed(),
      actionLabel: "Local host Background Agent sessions",
    });

    const limits = parseLimits(agent.limitsConfig);
    const depth = input.handoffDepth ?? 1;
    if (depth > limits.maxDepth) {
      throw new BgAgentConflictError(
        `Handoff depth ${depth} exceeds maxDepth ${limits.maxDepth} for "${agent.name}".`,
      );
    }

    if (
      input.permissionMode === "full_auto_sandbox" &&
      agent.executionLocality !== "sandbox"
    ) {
      throw new BgAgentForbiddenError(
        'permissionMode "full_auto_sandbox" is only permitted for sandbox executionLocality.',
      );
    }

    const configuredPermissionMode =
      agent.remoteConfig?.permissionMode === "full_auto_sandbox" &&
      agent.executionLocality !== "sandbox"
        ? undefined
        : agent.remoteConfig?.permissionMode;

    const sessionId = `bgs_${randomUUID()}`;
    const permissionMode: PermissionMode =
      input.permissionMode ??
      configuredPermissionMode ??
      (agent.executionLocality === "sandbox"
        ? "full_auto_sandbox"
        : "worktree_auto");
    const callbackMode: CallbackMode = input.callbackMode ?? "wake_bot";

    let workspacePath: string | null = null;
    let worktreePath: string | null = null;
    let worktreeBranch: string | null = null;
    let worktreeBaseCommit: string | null = null;
    let worktreeState: BackgroundAgentSessionRow["worktreeState"] = "none";

    // Only probe & confine on the server host filesystem for `local_host`.
    // For `remote_http`, `desktop_bridge`, and `sandbox`, preserve workspace as opaque metadata.
    if (agent.executionLocality === "local_host") {
      workspacePath = worktreeManager.resolveConfinedWorkspace(
        input.workspace,
        agent.commandConfig,
      );
    } else if (input.workspace !== undefined) {
      const trimmed = input.workspace.trim();
      if (trimmed.includes("\0")) {
        throw new BgAgentValidationError(
          "Workspace path contains an illegal NUL byte.",
        );
      }
      workspacePath = trimmed || null;
    }

    const wantsWorktree =
      agent.executionLocality === "local_host" &&
      workspacePath !== null &&
      agent.commandConfig?.worktreeEnabled !== false &&
      agent.capabilities?.gitWorktree !== false;

    if (wantsWorktree && workspacePath) {
      const isRepo = await worktreeManager.isGitRepo(workspacePath);
      if (isRepo) {
        const provisioned = await worktreeManager.createWorktree({
          repoDir: workspacePath,
          agentSlug: agent.slug,
          sessionId,
          allowedWorkspaces: agent.commandConfig?.allowedWorkspaces,
        });
        workspacePath = provisioned.repoRoot;
        worktreePath = provisioned.worktreePath;
        worktreeBranch = provisioned.branch;
        worktreeBaseCommit = provisioned.baseCommit;
        worktreeState = "active";
      }
    }

    let botGoalId = input.botGoalId ?? null;
    if (!botGoalId && goalsStore) {
      const activeGoal = await goalsStore
        .getLatestForOwner(input.actor.id, input.botId)
        .catch(() => null);
      if (activeGoal && activeGoal.status === "active") {
        botGoalId = activeGoal.id;
      }
    }

    const [created] = await database
      .insert(backgroundAgentSessions)
      .values({
        id: sessionId,
        backgroundAgentId: agent.id,
        ownerUserId: input.actor.id,
        botId: input.botId,
        originChannelId: input.originChannelId ?? null,
        originThreadId: input.originThreadId,
        originRunId: input.originRunId ?? null,
        originInitiator: input.originInitiator ?? PERSON_INITIATOR,
        handoffDepth: depth,
        parentSessionId: input.parentSessionId ?? null,
        workspacePath,
        worktreePath,
        worktreeBranch,
        worktreeBaseCommit,
        worktreeState,
        title: deriveTitle(input.title),
        status: "active",
        callbackMode,
        permissionMode,
        botGoalId,
        ...(input.metadata ? { metadata: input.metadata } : {}),
      })
      .returning();

    if (!created) {
      throw new Error("Failed to create background agent session.");
    }

    await budget.autoBindDefaultBotIfUnset(agent, input.botId);

    if (botGoalId) {
      await budget.syncGoalWaitBarrierOnSessionOpen({
        ownerUserId: input.actor.id,
        botId: input.botId,
        sessionId: created.id,
        agentName: agent.name,
      });
    }

    streamBus.publish(input.actor.id, {
      type: "session.updated",
      sessionId: created.id,
      backgroundAgentId: agent.id,
      botId: created.botId,
      status: created.status,
      title: created.title,
      wakeupCount: created.wakeupCount,
      totalCostUsdMicros: created.totalCostUsdMicros,
      ts: now().toISOString(),
    });
    void onThreadWorkChanged?.(created.originThreadId).catch(() => {});

    const botName = await queries.resolveBotName(created.botId);
    return toSessionSummaryDto(created, agent, { botName });
  }

  async function startRun(input: StartRunInput): Promise<{
    run: BgRunDto;
    session: BgSessionSummaryDto;
    ephemeralToken: string;
    runAssertion: string;
    deduplicated: boolean;
  }> {
    const loaded = await queries.loadSessionAndAgent(input.sessionId);
    if (!loaded) {
      throw new BgAgentNotFoundError("Background agent session not found.");
    }
    const { session, agent } = loaded;
    queries.assertCanAccessSession(input.actor, session);

    if (
      !agent.enabled ||
      agent.deletedAt !== null ||
      agent.status === "paused"
    ) {
      throw new BgAgentConflictError(
        `Background agent "${agent.name}" is paused or disabled.`,
      );
    }

    assertLocalHostSubprocessAllowed(agent.driver, agent.executionLocality, {
      allowLocalHostSubprocess: core.isLocalHostAllowed(),
      actionLabel: "Local host Background Agent runs",
    });
    trackConnectionId(agent.id);

    const limits = parseLimits(agent.limitsConfig);
    if (session.handoffDepth > limits.maxDepth) {
      throw new BgAgentConflictError(
        `Handoff depth ${session.handoffDepth} exceeds maxDepth ${limits.maxDepth}.`,
      );
    }

    const dailySpend = await budget.rollingDailySpendMicros(
      session.ownerUserId,
    );
    const maxDailyMicros = Math.round(limits.maxDailyCostUsd * MICROS_PER_USD);
    if (dailySpend >= maxDailyMicros) {
      await recordAuditEvent(auditStore, {
        eventType: "bg_agent.budget_breaker_tripped",
        targetType: "background_agent",
        targetId: agent.id,
        actorUserId: session.ownerUserId,
        payload: {
          sessionId: session.id,
          dailyCostMicros: dailySpend,
          maxDailyCostUsd: limits.maxDailyCostUsd,
          reason: "daily_budget_exceeded_before_dispatch",
        },
      });
      throw new BgAgentConflictError(
        `Daily Background Agent spend limit ($${limits.maxDailyCostUsd}) reached.`,
      );
    }

    const maxRunMicros = Math.round(limits.maxRunCostUsd * MICROS_PER_USD);
    const requestedMicros =
      input.maxBudgetUsd !== undefined
        ? Math.round(input.maxBudgetUsd * MICROS_PER_USD)
        : maxRunMicros;
    const budgetLimitUsdMicros = Math.min(requestedMicros, maxRunMicros);

    const envelope = {
      prompt: input.prompt,
      ...(input.constraints ? { constraints: input.constraints } : {}),
      ...(input.expecting ? { expecting: input.expecting } : {}),
      ...(input.model ? { model: input.model } : {}),
      ...(input.effort ? { effort: input.effort } : {}),
      ...(input.attachments ? { attachments: input.attachments } : {}),
    };

    const idempotencyKey = createHash("sha256")
      .update(
        JSON.stringify([
          input.actor.id,
          input.originRunId ?? session.originRunId ?? "",
          session.id,
          agent.id,
          envelope,
          input.idempotencySalt ?? "",
        ]),
      )
      .digest("hex");

    const ephemeralToken = mintEphemeralCallbackToken();
    const callbackNonceHash = hashCallbackToken(ephemeralToken);
    const encryptedCallbackToken = await encryptSecret(
      encryptionKey,
      ephemeralToken,
    );
    const timeoutMs = limits.defaultTimeoutSec * 1_000;
    const assertionTtlMs = backgroundRunAssertionTtlMs(timeoutMs);
    const currentNow = now();
    const timeoutAt = new Date(currentNow.getTime() + timeoutMs);
    const callbackExpiresAt = new Date(currentNow.getTime() + assertionTtlMs);

    const txResult = await withLocalAgentTxQueue(agent.id, () =>
      database.transaction(async (tx) => {
        // Serialize per-agent concurrency checks across all replicas.
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtext(${`bg_agent_conc:${agent.id}`}))`,
        );

        const [existingByKey] = await tx
          .select()
          .from(backgroundAgentRuns)
          .where(
            and(
              eq(backgroundAgentRuns.ownerUserId, session.ownerUserId),
              eq(backgroundAgentRuns.idempotencyKey, idempotencyKey),
            ),
          )
          .limit(1);

        if (existingByKey) {
          return { run: existingByKey, deduplicated: true };
        }

        const [activeCountRow] = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(backgroundAgentRuns)
          .where(
            and(
              eq(backgroundAgentRuns.backgroundAgentId, agent.id),
              inArray(backgroundAgentRuns.status, [...ACTIVE_RUN_STATUSES]),
            ),
          );

        if ((activeCountRow?.count ?? 0) >= limits.maxConcurrentRuns) {
          throw new BgAgentConflictError(
            `Background agent "${agent.name}" is already at its concurrency limit (${limits.maxConcurrentRuns} active runs).`,
          );
        }

        const [maxRunRow] = await tx
          .select({
            maxNum: sql<number>`coalesce(max(${backgroundAgentRuns.runNumber}), 0)::int`,
          })
          .from(backgroundAgentRuns)
          .where(eq(backgroundAgentRuns.sessionId, session.id));

        const nextRunNumber = (maxRunRow?.maxNum ?? 0) + 1;
        const runId = `bgr_${randomUUID()}`;

        const [insertedRun] = await tx
          .insert(backgroundAgentRuns)
          .values({
            id: runId,
            sessionId: session.id,
            backgroundAgentId: agent.id,
            ownerUserId: session.ownerUserId,
            botId: session.botId,
            runNumber: nextRunNumber,
            idempotencyKey,
            status: "queued",
            inputEnvelope: envelope,
            budgetLimitUsdMicros,
            callbackNonceHash,
            callbackExpiresAt,
            timeoutAt,
          })
          .returning();

        if (!insertedRun) {
          throw new Error("Failed to insert background agent run.");
        }

        await tx.insert(backgroundAgentMessages).values({
          id: `bgm_${randomUUID()}`,
          sessionId: session.id,
          runId: insertedRun.id,
          direction: "bot_to_agent",
          kind: "dispatch",
          contentText: input.prompt.slice(0, MAX_MESSAGE_CONTENT_CHARS),
          payload: {
            runNumber: nextRunNumber,
            ...(input.constraints ? { constraints: input.constraints } : {}),
            ...(input.expecting ? { expecting: input.expecting } : {}),
          },
        });

        await tx
          .update(backgroundAgentSessions)
          .set({
            status: "active",
            closedAt: null,
            updatedAt: currentNow,
          })
          .where(eq(backgroundAgentSessions.id, session.id));

        return { run: insertedRun, deduplicated: false };
      }),
    );

    await budget.autoBindDefaultBotIfUnset(agent, session.botId);

    const dispatchKey = input.originRunId
      ? `disp:${input.originRunId}:${txResult.run.id}`
      : `disp:${txResult.run.id}`;

    if (!txResult.deduplicated) {
      const offerOutcome = await queue.offer({
        kind: BG_AGENT_DISPATCH_KIND,
        key: dispatchKey,
        payload: {
          sessionId: session.id,
          runId: txResult.run.id,
          encryptedCallbackToken,
          ...(input.forkFromExternalSessionId
            ? { forkFromExternalSessionId: input.forkFromExternalSessionId }
            : {}),
        } satisfies DispatchWorkPayload,
        ...(input.originRunId && input.maxPerOriginRun !== undefined
          ? {
              atMost: {
                keyPrefix: `disp:${input.originRunId}:`,
                max: input.maxPerOriginRun,
              },
            }
          : {}),
      });

      if (offerOutcome === "refused") {
        await database
          .update(backgroundAgentRuns)
          .set({
            status: "cancelled",
            callbackNonceHash: null,
            error: "Per-turn Background Agent fan-out cap reached.",
            finishedAt: now(),
            updatedAt: now(),
          })
          .where(eq(backgroundAgentRuns.id, txResult.run.id));

        await recordAuditEvent(auditStore, {
          eventType: "bg_agent.dispatch_refused",
          targetType: "background_agent",
          targetId: agent.id,
          actorUserId: session.ownerUserId,
          payload: {
            sessionId: session.id,
            botId: session.botId,
            reason: "fan_out_cap",
            maxPerOriginRun: input.maxPerOriginRun,
          },
        });
        throw new BgAgentConflictError(
          `This turn has already dispatched the maximum of ${input.maxPerOriginRun} Background Agents.`,
        );
      }

      await recordAuditEvent(auditStore, {
        eventType: "bg_agent.dispatched",
        targetType: "background_agent_run",
        targetId: txResult.run.id,
        actorUserId: session.ownerUserId,
        initiator: session.originInitiator,
        payload: {
          sessionId: session.id,
          backgroundAgentId: agent.id,
          botId: session.botId,
          runNumber: txResult.run.runNumber,
          depth: session.handoffDepth,
        },
      });
    }

    const callbacks = driverCtx.buildCallbacksForRun({
      sessionId: session.id,
      runId: txResult.run.id,
      backgroundAgentId: agent.id,
      botId: session.botId,
      actorId: session.ownerUserId,
      threadId: session.originThreadId,
      depth: session.handoffDepth,
      originInitiator: session.originInitiator,
      ephemeralToken,
      timeoutMs,
    });

    streamBus.publish(session.ownerUserId, {
      type: "run.updated",
      sessionId: session.id,
      runId: txResult.run.id,
      backgroundAgentId: agent.id,
      status: txResult.run.status,
      ts: now().toISOString(),
    });
    void onThreadWorkChanged?.(session.originThreadId).catch(() => {});

    const botName = await queries.resolveBotName(session.botId);
    return {
      run: toRunDto(txResult.run),
      session: toSessionSummaryDto(session, agent, {
        botName,
        latestRun: txResult.run,
      }),
      ephemeralToken,
      runAssertion: callbacks.runAssertion,
      deduplicated: txResult.deduplicated,
    };
  }

  async function steerSession(input: {
    actor: BgAgentActor;
    sessionId: string;
    instruction: string;
    mode?: "auto" | "steer" | "follow_up";
    fromHuman?: boolean;
    clearPendingQuestion?: boolean;
  }): Promise<{
    sessionId: string;
    runId: string;
    messageId: string;
    startedNewRun: boolean;
  }> {
    const loaded = await queries.loadSessionAndAgent(input.sessionId);
    if (!loaded) {
      throw new BgAgentNotFoundError("Background agent session not found.");
    }
    const { session, agent } = loaded;
    queries.assertCanAccessSession(input.actor, session);

    const [activeRun] = await database
      .select()
      .from(backgroundAgentRuns)
      .where(
        and(
          eq(backgroundAgentRuns.sessionId, session.id),
          inArray(backgroundAgentRuns.status, [...ACTIVE_RUN_STATUSES]),
        ),
      )
      .orderBy(desc(backgroundAgentRuns.runNumber))
      .limit(1);

    const shouldClearQuestion = Boolean(
      input.clearPendingQuestion ||
        session.status === "waiting_bot" ||
        session.pendingQuestionId,
    );
    if (input.fromHuman || shouldClearQuestion) {
      await database
        .update(backgroundAgentSessions)
        .set({
          ...(input.fromHuman ? { wakeupCount: 0 } : {}),
          ...(shouldClearQuestion
            ? {
                pendingQuestionId: null,
                ...(session.status === "waiting_bot"
                  ? { status: activeRun ? "running" : "active" }
                  : {}),
              }
            : {}),
          updatedAt: now(),
        })
        .where(eq(backgroundAgentSessions.id, session.id));
    }

    const mode = input.mode ?? "auto";

    if (!activeRun || mode === "follow_up") {
      const started = await startRun({
        actor: input.actor,
        sessionId: session.id,
        prompt: input.instruction,
        idempotencySalt: `steer-${randomUUID()}`,
      });
      return {
        sessionId: session.id,
        runId: started.run.id,
        messageId: started.run.id,
        startedNewRun: true,
      };
    }

    const { message } = await budget.appendMessage({
      sessionId: session.id,
      runId: activeRun.id,
      direction: input.fromHuman ? "human_to_agent" : "bot_to_agent",
      kind: "steer",
      contentText: input.instruction,
      payload: { mode, consumedByHook: false },
      ownerUserId: session.ownerUserId,
    });
    const messageId = message?.id ?? `bgm_${randomUUID()}`;

    await budget.enqueueControl(session.id, messageId, {
      op: "steer",
      sessionId: session.id,
      runId: activeRun.id,
      instruction: input.instruction,
      mode,
    });

    await recordAuditEvent(auditStore, {
      eventType: "bg_agent.steered",
      targetType: "background_agent_session",
      targetId: session.id,
      actorUserId: input.actor.id,
      initiator: input.fromHuman ? PERSON_INITIATOR : session.originInitiator,
      payload: {
        backgroundAgentId: agent.id,
        runId: activeRun.id,
        mode,
        fromHuman: Boolean(input.fromHuman),
      },
    });

    return {
      sessionId: session.id,
      runId: activeRun.id,
      messageId,
      startedNewRun: false,
    };
  }

  async function replyToSession(input: {
    actor: BgAgentActor;
    sessionId: string;
    message: string;
    inReplyTo?: string;
    mode?: "auto" | "steer" | "follow_up";
    fromHuman?: boolean;
  }): Promise<
    | { delivered: "inline"; sessionId: string; replyId: string }
    | {
        delivered: "input_reply";
        sessionId: string;
        runId: string;
        messageId: string;
      }
    | {
        delivered: "steer" | "new_run";
        sessionId: string;
        runId: string;
        messageId: string;
      }
  > {
    const loaded = await queries.loadSessionAndAgent(input.sessionId);
    if (!loaded) {
      throw new BgAgentNotFoundError("Background agent session not found.");
    }
    const { session, agent } = loaded;
    queries.assertCanAccessSession(input.actor, session);

    const fromHuman = Boolean(input.fromHuman);
    const questionId =
      input.inReplyTo ?? session.pendingQuestionId ?? undefined;

    if (questionId) {
      const cas = await tryInlineReplyCas({
        sessionId: session.id,
        questionId,
        direction: fromHuman ? "human_to_agent" : "bot_to_agent",
        contentText: input.message,
        actorUserId: input.actor.id,
        fromHuman,
      });

      if (cas.delivered) {
        await recordAuditEvent(auditStore, {
          eventType: "bg_agent.replied",
          targetType: "background_agent_session",
          targetId: session.id,
          actorUserId: input.actor.id,
          initiator: fromHuman ? PERSON_INITIATOR : session.originInitiator,
          payload: {
            backgroundAgentId: agent.id,
            questionId,
            replyId: cas.replyId,
            inline: true,
          },
        });
        return {
          delivered: "inline",
          sessionId: session.id,
          replyId: cas.replyId,
        };
      }
    }

    if (fromHuman) {
      await database
        .update(backgroundAgentSessions)
        .set({ wakeupCount: 0, updatedAt: now() })
        .where(eq(backgroundAgentSessions.id, session.id));
    }

    const [waitingRun] = await database
      .select()
      .from(backgroundAgentRuns)
      .where(
        and(
          eq(backgroundAgentRuns.sessionId, session.id),
          eq(backgroundAgentRuns.status, "waiting_input"),
        ),
      )
      .orderBy(desc(backgroundAgentRuns.runNumber))
      .limit(1);

    if (waitingRun && questionId) {
      const { message } = await budget.appendMessage({
        sessionId: session.id,
        runId: waitingRun.id,
        direction: fromHuman ? "human_to_agent" : "bot_to_agent",
        kind: "reply",
        inReplyToId: questionId,
        contentText: input.message,
        ownerUserId: session.ownerUserId,
      });
      const messageId = message?.id ?? `bgm_${randomUUID()}`;

      const [questionRow] = await database
        .select({ payload: backgroundAgentMessages.payload })
        .from(backgroundAgentMessages)
        .where(eq(backgroundAgentMessages.id, questionId))
        .limit(1);
      const rawRequestId = (
        questionRow?.payload as { requestId?: unknown } | undefined
      )?.requestId;
      const requestId =
        typeof rawRequestId === "string" && rawRequestId
          ? rawRequestId
          : questionId;

      await database
        .update(backgroundAgentSessions)
        .set({
          pendingQuestionId: null,
          status: "running",
          updatedAt: now(),
        })
        .where(eq(backgroundAgentSessions.id, session.id));

      await database
        .update(backgroundAgentRuns)
        .set({ status: "running", updatedAt: now() })
        .where(eq(backgroundAgentRuns.id, waitingRun.id));

      await budget.enqueueControl(session.id, messageId, {
        op: "input_reply",
        sessionId: session.id,
        runId: waitingRun.id,
        requestId,
        answer: input.message,
      });

      await recordAuditEvent(auditStore, {
        eventType: "bg_agent.replied",
        targetType: "background_agent_session",
        targetId: session.id,
        actorUserId: input.actor.id,
        initiator: fromHuman ? PERSON_INITIATOR : session.originInitiator,
        payload: {
          backgroundAgentId: agent.id,
          runId: waitingRun.id,
          questionId,
          requestId,
          inline: false,
        },
      });

      return {
        delivered: "input_reply",
        sessionId: session.id,
        runId: waitingRun.id,
        messageId,
      };
    }

    const steered = await steerSession({
      actor: input.actor,
      sessionId: session.id,
      instruction: input.message,
      mode: input.mode ?? "auto",
      fromHuman,
      clearPendingQuestion: Boolean(questionId || session.pendingQuestionId),
    });
    return {
      delivered: steered.startedNewRun ? "new_run" : "steer",
      sessionId: steered.sessionId,
      runId: steered.runId,
      messageId: steered.messageId,
    };
  }

  async function dispatchFromBot(
    input: DispatchFromBotInput,
  ): Promise<DispatchFromBotResult> {
    const agent = await queries.loadAgentById(input.backgroundAgentId);
    if (!agent || !queries.canAccessAgent(input.actor, agent)) {
      return {
        ok: false,
        reason: "not_found",
        refusal:
          "That Background Agent was not found or is not available to you.",
      };
    }
    if (!agent.enabled || agent.status === "paused") {
      return {
        ok: false,
        reason: "paused",
        refusal: `${agent.name} is currently paused or disabled, so nothing was dispatched.`,
      };
    }

    // Re-verify active Bot grant at dispatch time (guards against revocation while approval was pending).
    const [grantRow] = await database
      .select({ ref: pluginGrants.ref })
      .from(pluginGrants)
      .where(
        and(
          eq(pluginGrants.kind, BG_AGENT_PLUGIN_GRANT_KIND),
          eq(pluginGrants.ref, agent.id),
          eq(pluginGrants.agentId, input.botId),
        ),
      )
      .limit(1);
    if (!grantRow) {
      await recordAuditEvent(auditStore, {
        eventType: "bg_agent.dispatch_refused",
        targetType: "background_agent",
        targetId: agent.id,
        actorUserId: input.actor.id,
        payload: {
          botId: input.botId,
          reason: "grant_revoked",
        },
      });
      return {
        ok: false,
        reason: "grant_revoked",
        refusal: `This Bot is no longer granted access to ${agent.name}.`,
      };
    }

    // Re-verify consumer OAuth Bot-visibility ToS at dispatch time (guards against Bot made public post-grant).
    if (agent.authMode === "consumer_oauth") {
      const [botProfile] = await database
        .select({
          visibility: agentProfiles.visibility,
          ownerUserId: agentProfiles.ownerUserId,
        })
        .from(agentProfiles)
        .where(eq(agentProfiles.agentId, input.botId))
        .limit(1);
      const isPublicBot = botProfile?.visibility === "public";
      const isDifferentOwner =
        currentEdition() !== "personal" &&
        (!botProfile?.ownerUserId ||
          botProfile.ownerUserId !== agent.ownerUserId);
      if (isPublicBot || isDifferentOwner) {
        await recordAuditEvent(auditStore, {
          eventType: "bg_agent.tos_refused",
          targetType: "background_agent",
          targetId: agent.id,
          actorUserId: input.actor.id,
          payload: {
            botId: input.botId,
            authMode: agent.authMode,
            reason: isPublicBot
              ? "consumer_oauth_public_bot_at_dispatch"
              : "consumer_oauth_other_owner_bot_at_dispatch",
          },
        });
        return {
          ok: false,
          reason: "tos_refused",
          refusal:
            "Consumer OAuth Background Agents can only be dispatched from private Bots owned by the same user.",
        };
      }
    }

    // Enforce per-Bot `"ask"` grant policy whenever human approval was not explicitly obtained.
    const grantPolicy = getBotGrantPolicy(agent.limitsConfig, input.botId);
    if (grantPolicy === "ask" && !input.humanApprovedDispatch) {
      await recordAuditEvent(auditStore, {
        eventType: "bg_agent.dispatch_refused",
        targetType: "background_agent",
        targetId: agent.id,
        actorUserId: input.actor.id,
        payload: {
          botId: input.botId,
          grantPolicy,
          reason: "grant_policy_ask_requires_approval",
        },
      });
      return {
        ok: false,
        reason: "approval_required",
        refusal: `${agent.name} requires explicit human approval ("Ask before dispatch") before this Bot may dispatch runs.`,
      };
    }

    const limits = parseLimits(agent.limitsConfig);
    if (input.handoffDepth > limits.maxDepth) {
      await recordAuditEvent(auditStore, {
        eventType: "bg_agent.dispatch_refused",
        targetType: "background_agent",
        targetId: agent.id,
        actorUserId: input.actor.id,
        payload: {
          botId: input.botId,
          depth: input.handoffDepth,
          maxDepth: limits.maxDepth,
          reason: "depth_cap",
        },
      });
      return {
        ok: false,
        reason: "depth_cap",
        refusal: `Delegation depth ${input.handoffDepth} exceeds the maximum allowed depth (${limits.maxDepth}).`,
      };
    }

    if (input.sessionId) {
      try {
        const existing = await queries.loadSessionAndAgent(input.sessionId);
        if (
          !existing ||
          existing.session.ownerUserId !== input.actor.id ||
          existing.session.botId !== input.botId
        ) {
          return {
            ok: false,
            reason: "session_not_found",
            refusal: `Session "${input.sessionId}" was not found for this Bot.`,
          };
        }

        const outcome = await replyToSession({
          actor: input.actor,
          sessionId: input.sessionId,
          message: input.message,
          inReplyTo: input.inReplyTo,
          mode: input.mode ?? "auto",
          fromHuman: false,
        });

        if (outcome.delivered === "inline") {
          return {
            ok: true,
            action: "delivered_inline",
            sessionId: outcome.sessionId,
            replyId: outcome.replyId,
            agentName: existing.agent.name,
          };
        }
        if (
          outcome.delivered === "steer" ||
          outcome.delivered === "input_reply"
        ) {
          return {
            ok: true,
            action: "steered",
            sessionId: outcome.sessionId,
            runId: outcome.runId,
            messageId: outcome.messageId,
            branch: existing.session.worktreeBranch,
            agentName: existing.agent.name,
          };
        }
        return {
          ok: true,
          action: "dispatched",
          sessionId: outcome.sessionId,
          runId: outcome.runId,
          branch: existing.session.worktreeBranch,
          agentName: existing.agent.name,
        };
      } catch (error) {
        return {
          ok: false,
          reason: "dispatch_error",
          refusal: sanitizeRunError(
            error instanceof Error ? error.message : String(error),
          ),
        };
      }
    }

    let forkExternalSessionId: string | undefined;
    let parentSessionId: string | undefined;
    if (input.forkFromSessionId) {
      const parent = await queries.loadSessionAndAgent(input.forkFromSessionId);
      if (
        !parent ||
        parent.session.ownerUserId !== input.actor.id ||
        parent.session.botId !== input.botId
      ) {
        return {
          ok: false,
          reason: "parent_session_not_found",
          refusal: `Cannot fork: session "${input.forkFromSessionId}" was not found.`,
        };
      }
      parentSessionId = parent.session.id;
      forkExternalSessionId = parent.session.externalSessionId ?? undefined;
    }

    let createdSessionId: string | null = null;
    try {
      const created = await createSession({
        actor: input.actor,
        backgroundAgentId: agent.id,
        botId: input.botId,
        originThreadId: input.originThreadId,
        originChannelId: input.originChannelId,
        originRunId: input.originRunId,
        originInitiator: input.originInitiator,
        handoffDepth: input.handoffDepth,
        parentSessionId,
        title: deriveTitle(input.message, input.title),
        workspace: input.workspace,
        callbackMode: input.callbackMode ?? "wake_bot",
      });
      createdSessionId = created.id;

      const started = await startRun({
        actor: input.actor,
        sessionId: created.id,
        prompt: input.message,
        constraints: input.constraints,
        expecting: input.expecting,
        maxBudgetUsd: input.maxBudgetUsd,
        attachments: input.attachments,
        originRunId: input.originRunId,
        maxPerOriginRun: input.maxPerOriginRun,
        forkFromExternalSessionId: forkExternalSessionId,
      });

      return {
        ok: true,
        action: "dispatched",
        sessionId: created.id,
        runId: started.run.id,
        branch: created.worktreeBranch,
        agentName: agent.name,
        ephemeralToken: started.ephemeralToken,
        runAssertion: started.runAssertion,
      };
    } catch (error) {
      if (createdSessionId) {
        await (async () => {
          const orphan = await queries.loadSessionAndAgent(createdSessionId);
          if (!orphan) return;
          let cleaned = false;
          if (
            orphan.session.workspacePath &&
            orphan.session.worktreePath &&
            orphan.session.worktreeState !== "cleaned"
          ) {
            const res = await worktreeManager
              .cleanupWorktree({
                repoRoot: orphan.session.workspacePath,
                worktreePath: orphan.session.worktreePath,
                branch: orphan.session.worktreeBranch,
                force: true,
              })
              .catch(() => ({ removed: false }));
            cleaned = res.removed;
          }
          const ts = now();
          await database
            .update(backgroundAgentSessions)
            .set({
              status: "cancelled",
              ...(cleaned ? { worktreeState: "cleaned" as const } : {}),
              closedAt: ts,
              updatedAt: ts,
            })
            .where(eq(backgroundAgentSessions.id, orphan.session.id));
          await budget.clearGoalWaitBarrierIfDone(orphan.session);
        })().catch(() => {});
      }
      return {
        ok: false,
        reason:
          error instanceof BgAgentConflictError
            ? "conflict"
            : error instanceof BgAgentForbiddenError
              ? "forbidden"
              : "validation",
        refusal: sanitizeRunError(
          error instanceof Error ? error.message : String(error),
        ),
      };
    }
  }

  async function cancelSession(input: {
    actor: BgAgentActor;
    sessionId: string;
    reason?: string;
    cleanupWorktree?: boolean;
    fromHuman?: boolean;
  }): Promise<{
    sessionId: string;
    status: "cancelled";
    cancelledRunIds: string[];
    worktreeCleaned: boolean;
  }> {
    const loaded = await queries.loadSessionAndAgent(input.sessionId);
    if (!loaded) {
      throw new BgAgentNotFoundError("Background agent session not found.");
    }
    const { session, agent } = loaded;
    queries.assertCanAccessSession(input.actor, session);

    const timestamp = now();
    const cancelReason = input.reason?.trim() || "Cancelled by request.";

    const { cancelledRunIds, messageId } = await database.transaction(
      async (tx) => {
        const cancelledRuns = await tx
          .update(backgroundAgentRuns)
          .set({
            status: "cancelled",
            callbackNonceHash: null,
            error: cancelReason,
            finishedAt: timestamp,
            updatedAt: timestamp,
          })
          .where(
            and(
              eq(backgroundAgentRuns.sessionId, session.id),
              inArray(backgroundAgentRuns.status, [...ACTIVE_RUN_STATUSES]),
            ),
          )
          .returning({ id: backgroundAgentRuns.id });

        await tx
          .update(backgroundAgentSessions)
          .set({
            status: "cancelled",
            pendingQuestionId: null,
            pendingPermissionId: null,
            ...(input.fromHuman ? { wakeupCount: 0 } : {}),
            closedAt: timestamp,
            updatedAt: timestamp,
          })
          .where(eq(backgroundAgentSessions.id, session.id));

        const msgId = `bgm_${randomUUID()}`;
        await tx.insert(backgroundAgentMessages).values({
          id: msgId,
          sessionId: session.id,
          runId: cancelledRuns[0]?.id ?? null,
          direction: input.fromHuman ? "human_to_agent" : "bot_to_agent",
          kind: "cancelled",
          contentText: cancelReason,
          payload: {
            cancelledRunIds: cancelledRuns.map((r) => r.id),
            fromHuman: Boolean(input.fromHuman),
          },
        });

        return {
          cancelledRunIds: cancelledRuns.map((r) => r.id),
          messageId: msgId,
        };
      },
    );

    for (const runId of cancelledRunIds) {
      await budget.enqueueControl(session.id, `${messageId}:${runId}`, {
        op: "cancel",
        sessionId: session.id,
        runId,
        reason: cancelReason,
      });
    }

    let worktreeCleaned = false;
    if (
      input.cleanupWorktree &&
      session.workspacePath &&
      session.worktreePath &&
      session.worktreeState !== "cleaned"
    ) {
      const cleaned = await worktreeManager
        .cleanupWorktree({
          repoRoot: session.workspacePath,
          worktreePath: session.worktreePath,
          branch: session.worktreeBranch,
          force: true,
        })
        .catch(() => ({ removed: false }));
      if (cleaned.removed) {
        worktreeCleaned = true;
        await database
          .update(backgroundAgentSessions)
          .set({ worktreeState: "cleaned", updatedAt: now() })
          .where(eq(backgroundAgentSessions.id, session.id));
      }
    }

    await budget.clearGoalWaitBarrierIfDone(session);

    await recordAuditEvent(auditStore, {
      eventType: "bg_agent.cancelled",
      targetType: "background_agent_session",
      targetId: session.id,
      actorUserId: input.actor.id,
      initiator: input.fromHuman ? PERSON_INITIATOR : session.originInitiator,
      payload: {
        backgroundAgentId: agent.id,
        botId: session.botId,
        cancelledRunIds,
        reason: cancelReason,
        worktreeCleaned,
      },
    });

    streamBus.publish(session.ownerUserId, {
      type: "session.updated",
      sessionId: session.id,
      backgroundAgentId: agent.id,
      botId: session.botId,
      status: "cancelled",
      title: session.title,
      ts: now().toISOString(),
    });
    void onThreadWorkChanged?.(session.originThreadId).catch(() => {});

    return {
      sessionId: session.id,
      status: "cancelled",
      cancelledRunIds,
      worktreeCleaned,
    };
  }

  async function resolvePermission(input: {
    actor: BgAgentActor;
    sessionId: string;
    requestId: string;
    reply: PermissionReply;
    fromHuman: true;
    /** Set true when invoked from `action-cards/wiring.ts` to avoid double-resolving. */
    skipActionCardReconcile?: boolean;
  }): Promise<{
    sessionId: string;
    requestId: string;
    decision: PermissionReply["decision"];
  }> {
    const loaded = await queries.loadSessionAndAgent(input.sessionId);
    if (!loaded) {
      throw new BgAgentNotFoundError("Background agent session not found.");
    }
    const { session, agent } = loaded;
    queries.assertCanAccessSession(input.actor, session);

    const [activeRun] = await database
      .select()
      .from(backgroundAgentRuns)
      .where(
        and(
          eq(backgroundAgentRuns.sessionId, session.id),
          inArray(backgroundAgentRuns.status, [...ACTIVE_RUN_STATUSES]),
        ),
      )
      .orderBy(desc(backgroundAgentRuns.runNumber))
      .limit(1);

    const timestamp = now();
    const { message } = await budget.appendMessage({
      sessionId: session.id,
      runId: activeRun?.id ?? null,
      direction: "human_to_agent",
      kind: "permission_decision",
      contentText: `Permission ${input.requestId}: ${input.reply.decision}${input.reply.note ? ` (${input.reply.note})` : ""}`,
      payload: {
        requestId: input.requestId,
        reply: input.reply,
        tier: 2,
      },
      ownerUserId: session.ownerUserId,
    });

    const nextStatus: SessionStatus =
      input.reply.decision === "cancel" ? "cancelled" : "running";

    await database
      .update(backgroundAgentSessions)
      .set({
        pendingPermissionId:
          session.pendingPermissionId === input.requestId
            ? null
            : session.pendingPermissionId,
        status: nextStatus,
        wakeupCount: 0,
        ...(nextStatus === "cancelled" ? { closedAt: timestamp } : {}),
        updatedAt: timestamp,
      })
      .where(eq(backgroundAgentSessions.id, session.id));

    if (activeRun) {
      await database
        .update(backgroundAgentRuns)
        .set({
          status: input.reply.decision === "cancel" ? "cancelled" : "running",
          ...(input.reply.decision === "cancel"
            ? { callbackNonceHash: null, finishedAt: timestamp }
            : {}),
          updatedAt: timestamp,
        })
        .where(eq(backgroundAgentRuns.id, activeRun.id));

      await budget.enqueueControl(session.id, message?.id ?? randomUUID(), {
        op: "permission_reply",
        sessionId: session.id,
        runId: activeRun.id,
        requestId: input.requestId,
        reply: input.reply,
      });
    }

    if (actionCards && !input.skipActionCardReconcile) {
      const card = await actionCards.store
        .findBySource(
          session.ownerUserId,
          "background_agent",
          `bg-perm:${session.id}:${input.requestId}`,
        )
        .catch(() => null);
      if (card && card.status !== "done") {
        const outcome =
          input.reply.decision === "deny" || input.reply.decision === "cancel"
            ? "rejected"
            : "approved";
        const resolvedCard = await actionCards.store
          .resolveCard(session.ownerUserId, card.id, { outcome })
          .catch(() => null);
        if (resolvedCard) {
          actionCards.events.publish(session.ownerUserId, {
            type: "card.resolved",
            card: resolvedCard,
          });
        }
      }
    }

    await recordAuditEvent(auditStore, {
      eventType: "bg_agent.permission_decided",
      targetType: "background_agent_session",
      targetId: session.id,
      actorUserId: input.actor.id,
      initiator: PERSON_INITIATOR,
      payload: {
        backgroundAgentId: agent.id,
        runId: activeRun?.id ?? null,
        requestId: input.requestId,
        decision: input.reply.decision,
        tier: 2,
      },
    });

    streamBus.publish(session.ownerUserId, {
      type: "permission.resolved",
      sessionId: session.id,
      runId: activeRun?.id ?? null,
      requestId: input.requestId,
      decision: input.reply.decision,
      tier: 2,
      ts: timestamp.toISOString(),
    });

    return {
      sessionId: session.id,
      requestId: input.requestId,
      decision: input.reply.decision,
    };
  }

  async function respondInput(input: {
    actor: BgAgentActor;
    sessionId: string;
    requestId: string;
    answer: string;
    fromHuman?: boolean;
  }) {
    return replyToSession({
      actor: input.actor,
      sessionId: input.sessionId,
      message: input.answer,
      inReplyTo: input.requestId,
      fromHuman: input.fromHuman ?? true,
    });
  }

  async function cleanupSessionWorktree(input: {
    actor: BgAgentActor;
    sessionId: string;
    force?: boolean;
  }): Promise<{ cleaned: boolean }> {
    const loaded = await queries.loadSessionAndAgent(input.sessionId);
    if (!loaded) {
      throw new BgAgentNotFoundError("Background agent session not found.");
    }
    queries.assertCanAccessSession(input.actor, loaded.session);
    if (
      !loaded.session.workspacePath ||
      !loaded.session.worktreePath ||
      loaded.session.worktreeState === "cleaned"
    ) {
      return { cleaned: false };
    }
    const { removed } = await worktreeManager.cleanupWorktree({
      repoRoot: loaded.session.workspacePath,
      worktreePath: loaded.session.worktreePath,
      branch: loaded.session.worktreeBranch,
      force: input.force ?? true,
    });
    if (removed) {
      await database
        .update(backgroundAgentSessions)
        .set({ worktreeState: "cleaned", updatedAt: now() })
        .where(eq(backgroundAgentSessions.id, loaded.session.id));
    }
    return { cleaned: removed };
  }

  async function findStalePendingSteers(
    sessionId: string,
  ): Promise<BackgroundAgentMessageRow | null> {
    const [row] = await database
      .select()
      .from(backgroundAgentMessages)
      .where(
        and(
          eq(backgroundAgentMessages.sessionId, sessionId),
          inArray(backgroundAgentMessages.direction, [
            "bot_to_agent",
            "human_to_agent",
          ]),
          eq(backgroundAgentMessages.kind, "steer"),
          sql`coalesce((${backgroundAgentMessages.payload}->>'consumedByHook')::boolean, false) = false`,
        ),
      )
      .orderBy(asc(backgroundAgentMessages.seq))
      .limit(1);
    return row ?? null;
  }

  async function markSteerConsumedByHook(messageId: string): Promise<void> {
    await database
      .update(backgroundAgentMessages)
      .set({
        payload: sql`${backgroundAgentMessages.payload} || '{"consumedByHook":true}'::jsonb`,
      })
      .where(eq(backgroundAgentMessages.id, messageId));
  }

  return {
    createSession,
    startRun,
    dispatchFromBot,
    replyToSession,
    steerSession,
    cancelSession,
    resolvePermission,
    respondInput,
    cleanupSessionWorktree,
    findStalePendingSteers,
    markSteerConsumedByHook,
  };
}
