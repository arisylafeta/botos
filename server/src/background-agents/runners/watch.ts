import { eq } from "drizzle-orm";
import { backgroundAgentRuns } from "../../db/schema";
import type { WorkItem } from "../../work/queue";
import { BG_AGENT_WATCH_KIND } from "../runtime/constants";
import {
  finishSlotted,
  isActiveRunStatus,
  isHostSubprocessBlocked,
  loadSessionAgentAndRun,
  type RunnerContext,
  releaseSlotted,
  safeErrorReason,
  sweepQueueKind,
  WATCH_MAX_ATTEMPTS,
  WatchWorkPayloadSchema,
} from "./helpers";

function persistWatchCursor(
  ctx: RunnerContext,
  runId: string,
  cursor: string,
): Promise<unknown> {
  return ctx
    .withDbSlot(() =>
      ctx.runtime.database
        .update(backgroundAgentRuns)
        .set({
          watchCursor: cursor,
          heartbeatAt: ctx.runtime.now(),
          updatedAt: ctx.runtime.now(),
        })
        .where(eq(backgroundAgentRuns.id, runId)),
    )
    .catch(() => {});
}

/** P4: `bg_agent.watch` (SSE/WS stream attachment & cross-replica failover). */
export async function handleWatchItem(
  ctx: RunnerContext,
  item: WorkItem,
): Promise<void> {
  const { runtime, queue, owner, config, activeWatches, state, withDbSlot } =
    ctx;
  if (state.crashed) return;

  const parsedPayload = WatchWorkPayloadSchema.safeParse(item.payload);
  if (!parsedPayload.success) {
    await finishSlotted(ctx, BG_AGENT_WATCH_KIND, item.key);
    return;
  }
  const payload = parsedPayload.data;

  const { loaded, run } = await loadSessionAgentAndRun(
    ctx,
    payload.sessionId,
    payload.runId,
  );
  if (state.crashed) return;

  if (!loaded || !run || !isActiveRunStatus(run.status)) {
    await finishSlotted(ctx, BG_AGENT_WATCH_KIND, item.key);
    return;
  }

  const { session, agent } = loaded;
  if (isHostSubprocessBlocked(runtime, agent)) {
    await finishSlotted(ctx, BG_AGENT_WATCH_KIND, item.key);
    return;
  }

  const driver = runtime.driverRegistry.get(agent.driver);
  if (!driver?.reattachWatch) {
    await finishSlotted(ctx, BG_AGENT_WATCH_KIND, item.key);
    return;
  }

  const controller = new AbortController();
  const watchEntry = { controller, crashed: false };
  if (state.stopped) {
    if (state.crashed) return;
    controller.abort(new Error("Background Agent runner stopping."));
  }
  activeWatches.set(item.key, watchEntry);

  let pendingCursor: string | null = null;
  let leaseLost = false;
  let eventChain: Promise<unknown> = Promise.resolve();

  const renewTimer = setInterval(() => {
    if (state.crashed || watchEntry.crashed) return;
    void withDbSlot(() =>
      queue.renew({
        kind: BG_AGENT_WATCH_KIND,
        key: item.key,
        owner,
        leaseMs: config.watchLeaseMs,
      }),
    )
      .then((kept) => {
        if (!kept) {
          leaseLost = true;
          controller.abort(new Error("Watch lease lost to another replica."));
        }
      })
      .catch(() => {});
  }, config.watchRenewMs);

  const cursorTimer = setInterval(() => {
    if (state.crashed || watchEntry.crashed || !pendingCursor) return;
    const toFlush = pendingCursor;
    pendingCursor = null;
    void persistWatchCursor(ctx, run.id, toFlush);
  }, config.watchCursorCheckpointMs);

  try {
    const driverCtx = await withDbSlot(() =>
      runtime.resolveDriverConnectionContext(agent, {
        actorUserId: session.ownerUserId,
      }),
    );
    if (state.crashed || watchEntry.crashed) return;

    await driver.reattachWatch(
      driverCtx,
      {
        sessionId: session.id,
        runId: run.id,
        externalSessionId: payload.externalSessionId,
        externalRunId: payload.externalRunId,
        ...(run.watchCursor ? { cursor: run.watchCursor } : {}),
      },
      (event) => {
        if (event.type === "cursor") {
          pendingCursor = event.cursor;
        }
        eventChain = eventChain.then(() =>
          runtime
            .recordEvent({ sessionId: session.id, runId: run.id, event })
            .catch(() => {}),
        );
      },
      controller.signal,
    );

    await eventChain;

    if (pendingCursor && !state.crashed && !watchEntry.crashed) {
      const finalCursor = pendingCursor;
      pendingCursor = null;
      await persistWatchCursor(ctx, run.id, finalCursor);
    }

    if (leaseLost || watchEntry.crashed || state.crashed) return;

    const [latestRun] = await withDbSlot(() =>
      runtime.database
        .select({ status: backgroundAgentRuns.status })
        .from(backgroundAgentRuns)
        .where(eq(backgroundAgentRuns.id, run.id))
        .limit(1),
    );

    if (!latestRun || !isActiveRunStatus(latestRun.status)) {
      await finishSlotted(ctx, BG_AGENT_WATCH_KIND, item.key);
    } else {
      await releaseSlotted(ctx, BG_AGENT_WATCH_KIND, item.key, {
        delayMs: controller.signal.aborted ? 0 : 2_000,
        reason: "Watch stream ended while run still active; reattaching.",
        uncounted: true,
      });
    }
  } catch (error) {
    await eventChain;
    if (leaseLost || watchEntry.crashed || state.crashed) return;
    await releaseSlotted(ctx, BG_AGENT_WATCH_KIND, item.key, {
      delayMs: Math.min(30_000, 1_000 * 2 ** Math.min(item.attempts, 5)),
      reason: safeErrorReason(error),
    });
  } finally {
    clearInterval(renewTimer);
    clearInterval(cursorTimer);
    activeWatches.delete(item.key);
  }
}

export async function sweepWatch(ctx: RunnerContext): Promise<number> {
  const availableSlots = Math.max(
    0,
    ctx.config.watchConcurrency - ctx.activeWatches.size,
  );
  if (availableSlots === 0) return 0;
  return sweepQueueKind(
    ctx,
    {
      kind: BG_AGENT_WATCH_KIND,
      leaseMs: ctx.config.watchLeaseMs,
      concurrency: ctx.config.watchConcurrency,
      limit: availableSlots,
      maxAttempts: WATCH_MAX_ATTEMPTS,
    },
    handleWatchItem,
  );
}
