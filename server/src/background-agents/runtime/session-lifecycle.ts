import { randomUUID } from "node:crypto";
import {
  ACTIVE_RUN_STATUSES,
  type SessionStatus,
} from "@openbot/shared/background-agents";
import { and, eq, inArray } from "drizzle-orm";
import { PERSON_INITIATOR, recordAuditEvent } from "../../audit";
import {
  backgroundAgentMessages,
  backgroundAgentRuns,
  backgroundAgentSessions,
} from "../../db/schema";
import type { BgAgentActor } from "../actor-types";
import type { PermissionReply } from "../drivers/types";
import type { BudgetAndLimitsOps } from "./budget-and-limits";
import type { DriverContextOps } from "./driver-context";
import { createSessionControlOps } from "./lifecycle-control";
import { createSessionCreationOp } from "./lifecycle-create";
import { createBotDispatchOp } from "./lifecycle-dispatch";
import { createStartRunOp } from "./lifecycle-runs";
import type { SessionQueries } from "./session-queries";
import type { RuntimeCore } from "./types";

export type SessionLifecycleOps = ReturnType<typeof createSessionLifecycle>;

export function createSessionLifecycle(
  core: RuntimeCore,
  queries: SessionQueries,
  budget: BudgetAndLimitsOps,
  driverCtx: DriverContextOps,
) {
  const {
    database,
    auditStore,
    worktreeManager,
    actionCards,
    streamBus,
    onThreadWorkChanged,
    now,
  } = core;

  const createSession = createSessionCreationOp(core, queries, budget);
  const startRun = createStartRunOp(core, queries, budget, driverCtx);
  const controlOps = createSessionControlOps(core, queries, budget, startRun);
  const dispatchFromBot = createBotDispatchOp(
    core,
    queries,
    budget,
    { createSession, startRun },
    controlOps.replyToSession,
  );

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
    const { session, agent } = await queries.requireSessionForActor(
      input.actor,
      input.sessionId,
    );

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
    skipActionCardReconcile?: boolean;
  }): Promise<{
    sessionId: string;
    requestId: string;
    decision: PermissionReply["decision"];
  }> {
    const { session, agent } = await queries.requireSessionForActor(
      input.actor,
      input.sessionId,
    );

    const activeRun = await queries.findLatestActiveRun(session.id);

    const timestamp = now();
    const { message } = await budget.appendMessage({
      sessionId: session.id,
      runId: activeRun?.id ?? null,
      direction: "human_to_agent",
      kind: "permission_decision",
      contentText: `Permission ${input.requestId}: ${input.reply.decision}${input.reply.note ? ` (${input.reply.note})` : ""}`,
      payload: { requestId: input.requestId, reply: input.reply, tier: 2 },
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

  async function cleanupSessionWorktree(input: {
    actor: BgAgentActor;
    sessionId: string;
    force?: boolean;
  }): Promise<{ cleaned: boolean }> {
    const loaded = await queries.requireSessionForActor(
      input.actor,
      input.sessionId,
    );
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

  return {
    createSession,
    startRun,
    dispatchFromBot,
    replyToSession: controlOps.replyToSession,
    steerSession: controlOps.steerSession,
    cancelSession,
    resolvePermission,
    respondInput: controlOps.respondInput,
    cleanupSessionWorktree,
    findStalePendingSteers: controlOps.findStalePendingSteers,
    markSteerConsumedByHook: controlOps.markSteerConsumedByHook,
  };
}
