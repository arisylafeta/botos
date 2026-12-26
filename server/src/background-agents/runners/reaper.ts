import { randomUUID } from "node:crypto";
import { ACTIVE_RUN_STATUSES } from "@openbot/shared/background-agents";
import { and, eq, inArray, isNull, lt, lte, or } from "drizzle-orm";
import {
  backgroundAgentHostCommands,
  backgroundAgentRuns,
  backgroundAgentSessions,
  backgroundAgents,
} from "../../db/schema";
import {
  BG_AGENT_CONTROL_KIND,
  BG_AGENT_REAP_KIND,
} from "../runtime/constants";
import type { ControlWorkPayload } from "../runtime/types";
import type { RunnerContext } from "./helpers";

async function timeoutOverdueRuns(
  ctx: RunnerContext,
  currentNow: Date,
): Promise<number> {
  const { runtime, queue } = ctx;
  const overdue = await runtime.database
    .select()
    .from(backgroundAgentRuns)
    .where(
      and(
        inArray(backgroundAgentRuns.status, [...ACTIVE_RUN_STATUSES]),
        lte(backgroundAgentRuns.timeoutAt, currentNow),
      ),
    )
    .limit(50);

  let timedOutRuns = 0;
  for (const run of overdue) {
    const [latched] = await runtime.database
      .update(backgroundAgentRuns)
      .set({
        status: "timed_out",
        callbackNonceHash: null,
        error: "Background agent run exceeded its timeout limit.",
        finishedAt: currentNow,
        updatedAt: currentNow,
      })
      .where(
        and(
          eq(backgroundAgentRuns.id, run.id),
          inArray(backgroundAgentRuns.status, [...ACTIVE_RUN_STATUSES]),
        ),
      )
      .returning();

    if (!latched) continue;
    timedOutRuns += 1;

    const loaded = await runtime.loadSessionAndAgent(run.sessionId);
    if (!loaded) continue;

    const { message } = await runtime.appendMessage({
      sessionId: loaded.session.id,
      runId: run.id,
      direction: "agent_to_bot",
      kind: "failed",
      externalEventId: `timeout:${run.id}`,
      contentText: `Run #${run.runNumber} timed out after exceeding its deadline.`,
      payload: { outcome: "timed_out" },
      ownerUserId: loaded.session.ownerUserId,
    });

    const [updatedSession] = await runtime.database
      .update(backgroundAgentSessions)
      .set({
        status: "failed",
        pendingPermissionId: null,
        pendingQuestionId: null,
        closedAt: currentNow,
        updatedAt: currentNow,
      })
      .where(eq(backgroundAgentSessions.id, loaded.session.id))
      .returning();

    const targetSession = updatedSession ?? loaded.session;

    await queue.offer({
      kind: BG_AGENT_CONTROL_KIND,
      key: `ctrl:${loaded.session.id}:${message?.id ?? randomUUID()}`,
      payload: {
        op: "cancel",
        sessionId: loaded.session.id,
        runId: run.id,
        reason: "Run timed out.",
      } satisfies ControlWorkPayload,
    });

    await runtime.clearGoalWaitBarrierIfDone(targetSession);

    if (loaded.session.callbackMode === "wake_bot") {
      await runtime.scheduleBotWakeupOrTripBreaker({
        session: targetSession,
        agent: loaded.agent,
        reason: `timed_out:${run.id}`,
      });
    } else if (loaded.session.callbackMode === "action_card_only") {
      await runtime.upsertBackgroundActionCard({
        session: targetSession,
        agent: loaded.agent,
        sourceRef: `bg-session:${loaded.session.id}`,
        kind: "error",
        status: "failed",
        stopReason: "failed",
        headline: `${loaded.agent.name} timed out: ${loaded.session.title}`,
        summary: `Run #${run.runNumber} exceeded its configured timeout and was cancelled.`,
        ctaLabel: "Acknowledge",
        icons: ["error", "bot"],
      });
    }
  }
  return timedOutRuns;
}

async function parkStaleDesktopSessions(
  ctx: RunnerContext,
  currentNow: Date,
): Promise<number> {
  const { runtime, config } = ctx;
  const staleCutoff = new Date(
    currentNow.getTime() - config.desktopStaleHeartbeatMs,
  );
  const rows = await runtime.database
    .select({ session: backgroundAgentSessions })
    .from(backgroundAgentSessions)
    .innerJoin(
      backgroundAgents,
      eq(backgroundAgents.id, backgroundAgentSessions.backgroundAgentId),
    )
    .where(
      and(
        eq(backgroundAgents.executionLocality, "desktop_bridge"),
        inArray(backgroundAgentSessions.status, ["active", "running"]),
        or(
          lt(backgroundAgents.lastHeartbeatAt, staleCutoff),
          and(
            isNull(backgroundAgents.lastHeartbeatAt),
            lt(backgroundAgentSessions.updatedAt, staleCutoff),
          ),
        ),
      ),
    )
    .limit(50);

  let parkedCount = 0;
  for (const row of rows) {
    const [parked] = await runtime.database
      .update(backgroundAgentSessions)
      .set({ status: "waiting_human", updatedAt: currentNow })
      .where(
        and(
          eq(backgroundAgentSessions.id, row.session.id),
          inArray(backgroundAgentSessions.status, ["active", "running"]),
        ),
      )
      .returning();
    if (parked) parkedCount += 1;
  }
  return parkedCount;
}

async function gcRetainedWorktrees(
  ctx: RunnerContext,
  currentNow: Date,
): Promise<number> {
  const { runtime, config } = ctx;
  const gcCutoff = new Date(currentNow.getTime() - config.worktreeGcTtlMs);
  const candidates = await runtime.database
    .select()
    .from(backgroundAgentSessions)
    .where(
      and(
        eq(backgroundAgentSessions.worktreeState, "retained_for_review"),
        lt(backgroundAgentSessions.updatedAt, gcCutoff),
      ),
    )
    .limit(25);

  let cleaned = 0;
  for (const session of candidates) {
    if (!session.workspacePath || !session.worktreePath) continue;
    const cleanAndMerged = await runtime.worktreeManager
      .isWorktreeCleanAndMerged({
        repoRoot: session.workspacePath,
        worktreePath: session.worktreePath,
        branch: session.worktreeBranch,
        baseCommit: session.worktreeBaseCommit,
      })
      .catch(() => false);
    if (!cleanAndMerged) continue;

    const { removed } = await runtime.worktreeManager
      .cleanupWorktree({
        repoRoot: session.workspacePath,
        worktreePath: session.worktreePath,
        branch: session.worktreeBranch,
        force: false,
      })
      .catch(() => ({ removed: false }));
    if (removed) {
      cleaned += 1;
      await runtime.database
        .update(backgroundAgentSessions)
        .set({ worktreeState: "cleaned", updatedAt: currentNow })
        .where(eq(backgroundAgentSessions.id, session.id));
    }
  }
  return cleaned;
}

/** Leaderless reaper pass: run timeouts, stale Desktop hosts, 7-day worktree GC, expired host leases. */
export async function reapOnce(ctx: RunnerContext): Promise<{
  timedOutRuns: number;
  staleDesktopSessions: number;
  cleanedWorktrees: number;
  requeuedHostCommands: number;
}> {
  const currentNow = ctx.runtime.now();
  const timedOutRuns = await timeoutOverdueRuns(ctx, currentNow);
  const staleDesktopSessions = await parkStaleDesktopSessions(ctx, currentNow);
  const cleanedWorktrees = await gcRetainedWorktrees(ctx, currentNow);
  const requeued = await ctx.runtime.database
    .update(backgroundAgentHostCommands)
    .set({ status: "pending", leasedUntil: null, updatedAt: currentNow })
    .where(
      and(
        eq(backgroundAgentHostCommands.status, "leased"),
        lte(backgroundAgentHostCommands.leasedUntil, currentNow),
      ),
    )
    .returning({ id: backgroundAgentHostCommands.id });

  return {
    timedOutRuns,
    staleDesktopSessions,
    cleanedWorktrees,
    requeuedHostCommands: requeued.length,
  };
}

/** 30s-keyed leaderless singleton reap (`bg_agent.reap`). */
export async function sweepReap(ctx: RunnerContext): Promise<boolean> {
  const { runtime, queue, owner } = ctx;
  const slotKey = `reap:${Math.floor(runtime.now().getTime() / 30_000)}`;
  const offered = await queue.offer({
    kind: BG_AGENT_REAP_KIND,
    key: slotKey,
    payload: {},
  });

  const claimed = await queue.claim({
    kind: BG_AGENT_REAP_KIND,
    owner,
    leaseMs: 30_000,
    limit: 1,
    maxAttempts: 1,
  });
  if (claimed.length === 0) return false;

  try {
    await reapOnce(ctx);
    if (offered === "queued") {
      await queue
        .purge({
          kind: BG_AGENT_REAP_KIND,
          olderThanMs: 10 * 60_000,
          maxAttempts: 1,
        })
        .catch(() => 0);
    }
  } finally {
    for (const item of claimed) {
      await queue.finish({ kind: BG_AGENT_REAP_KIND, key: item.key, owner });
    }
  }
  return true;
}
