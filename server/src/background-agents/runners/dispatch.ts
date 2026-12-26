import { and, eq, inArray, sql } from "drizzle-orm";
import { recordAuditEvent } from "../../audit";
import { backgroundAgentRuns, backgroundAgentSessions } from "../../db/schema";
import type { WorkItem } from "../../work/queue";
import {
  BG_AGENT_DISPATCH_KIND,
  BG_AGENT_WATCH_KIND,
} from "../runtime/constants";
import type { WatchWorkPayload } from "../runtime/types";
import {
  DISPATCH_MAX_ATTEMPTS,
  DispatchWorkPayloadSchema,
  finishSlotted,
  isActiveRunStatus,
  isHostSubprocessBlocked,
  loadSessionAgentAndRun,
  type RunnerContext,
  releaseSlotted,
  safeErrorReason,
  startLeaseHeartbeat,
  sweepQueueKind,
} from "./helpers";

/** P3: `bg_agent.dispatch` (`startOrResumeRun` + offer `bg_agent.watch`). */
export async function handleDispatchItem(
  ctx: RunnerContext,
  item: WorkItem,
): Promise<void> {
  const { runtime, queue, owner, config, withDbSlot } = ctx;
  const parsedPayload = DispatchWorkPayloadSchema.safeParse(item.payload);
  if (!parsedPayload.success) {
    await finishSlotted(ctx, BG_AGENT_DISPATCH_KIND, item.key);
    return;
  }
  const payload = parsedPayload.data;

  const { loaded, run } = await loadSessionAgentAndRun(
    ctx,
    payload.sessionId,
    payload.runId,
  );
  if (!loaded || !run || !isActiveRunStatus(run.status)) {
    await finishSlotted(ctx, BG_AGENT_DISPATCH_KIND, item.key);
    return;
  }
  const { session, agent } = loaded;

  if (isHostSubprocessBlocked(runtime, agent)) {
    await runtime.recordEvent({
      sessionId: session.id,
      runId: run.id,
      event: {
        type: "run.terminal",
        outcome: "failed",
        error:
          "Local host Background Agents are disabled on hosted team deployments.",
        ts: runtime.now().getTime(),
      },
    });
    await finishSlotted(ctx, BG_AGENT_DISPATCH_KIND, item.key);
    return;
  }

  const nowTs = runtime.now();
  await withDbSlot(() =>
    runtime.database
      .update(backgroundAgentRuns)
      .set({
        status: "dispatching",
        workerOwner: owner,
        startedAt: run.startedAt ?? nowTs,
        heartbeatAt: nowTs,
        updatedAt: nowTs,
      })
      .where(
        and(
          eq(backgroundAgentRuns.id, run.id),
          inArray(backgroundAgentRuns.status, ["queued", "dispatching"]),
        ),
      ),
  );

  const controller = new AbortController();
  const heartbeat = startLeaseHeartbeat(
    ctx,
    BG_AGENT_DISPATCH_KIND,
    item.key,
    config.dispatchLeaseMs,
  );

  try {
    const driver = runtime.driverRegistry.require(agent.driver);
    const { driverCtx, startInput } = await withDbSlot(async () => {
      const resolvedCtx = await runtime.resolveDriverConnectionContext(agent, {
        actorUserId: session.ownerUserId,
      });
      const ephemeralToken = await runtime.decryptWorkToken(
        payload.encryptedCallbackToken,
      );
      const input = await runtime.buildDriverStartInput({
        session,
        run,
        agent,
        ephemeralToken,
        signal: controller.signal,
        forkFromExternalSessionId: payload.forkFromExternalSessionId,
      });
      return { driverCtx: resolvedCtx, startInput: input };
    });

    let startupChain: Promise<unknown> = Promise.resolve();
    const handle = await driver.startOrResumeRun(
      driverCtx,
      startInput,
      (event) => {
        startupChain = startupChain.then(() =>
          runtime
            .recordEvent({ sessionId: session.id, runId: run.id, event })
            .catch(() => {}),
        );
      },
    );
    await startupChain;

    const boundTs = runtime.now();
    await withDbSlot(async () => {
      await runtime.database
        .update(backgroundAgentSessions)
        .set({
          externalSessionId: handle.externalSessionId,
          status: sql`CASE WHEN ${backgroundAgentSessions.status} = 'active' THEN 'running' ELSE ${backgroundAgentSessions.status} END`,
          updatedAt: boundTs,
        })
        .where(eq(backgroundAgentSessions.id, session.id));

      const [boundRun] = await runtime.database
        .update(backgroundAgentRuns)
        .set({
          externalRunId: handle.externalRunId,
          ...(handle.watchCursor ? { watchCursor: handle.watchCursor } : {}),
          status: sql`CASE WHEN ${backgroundAgentRuns.status} IN ('queued', 'dispatching') THEN 'running' ELSE ${backgroundAgentRuns.status} END`,
          heartbeatAt: boundTs,
          updatedAt: boundTs,
        })
        .where(eq(backgroundAgentRuns.id, run.id))
        .returning({ status: backgroundAgentRuns.status });

      if (
        handle.attachRequired &&
        boundRun &&
        isActiveRunStatus(boundRun.status)
      ) {
        await queue.offer({
          kind: BG_AGENT_WATCH_KIND,
          key: `watch:${run.id}`,
          payload: {
            sessionId: session.id,
            runId: run.id,
            externalSessionId: handle.externalSessionId,
            externalRunId: handle.externalRunId,
          } satisfies WatchWorkPayload,
        });
      }

      await queue.finish({
        kind: BG_AGENT_DISPATCH_KIND,
        key: item.key,
        owner,
      });
    });
  } catch (error) {
    const safeErr = safeErrorReason(error);
    await withDbSlot(() =>
      recordAuditEvent(runtime.auditStore, {
        eventType: "bg_agent.dispatch_failed",
        targetType: "background_agent_run",
        targetId: run.id,
        actorUserId: session.ownerUserId,
        payload: {
          sessionId: session.id,
          backgroundAgentId: agent.id,
          attempt: item.attempts,
          error: safeErr,
        },
      }),
    ).catch(() => {});

    if (item.attempts >= DISPATCH_MAX_ATTEMPTS) {
      await runtime.recordEvent({
        sessionId: session.id,
        runId: run.id,
        event: {
          type: "run.terminal",
          outcome: "failed",
          error: safeErr,
          ts: runtime.now().getTime(),
        },
      });
      await finishSlotted(ctx, BG_AGENT_DISPATCH_KIND, item.key);
    } else {
      await releaseSlotted(ctx, BG_AGENT_DISPATCH_KIND, item.key, {
        delayMs: Math.min(30_000, 2_000 * 2 ** item.attempts),
        reason: safeErr,
      });
    }
  } finally {
    clearInterval(heartbeat);
  }
}

export function sweepDispatch(ctx: RunnerContext): Promise<number> {
  return sweepQueueKind(
    ctx,
    {
      kind: BG_AGENT_DISPATCH_KIND,
      leaseMs: ctx.config.dispatchLeaseMs,
      concurrency: ctx.config.dispatchConcurrency,
      maxAttempts: DISPATCH_MAX_ATTEMPTS,
    },
    handleDispatchItem,
  );
}
