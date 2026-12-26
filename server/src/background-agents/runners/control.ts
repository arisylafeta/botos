import type { WorkItem } from "../../work/queue";
import { BG_AGENT_CONTROL_KIND } from "../runtime/constants";
import {
  CONTROL_MAX_ATTEMPTS,
  ControlWorkPayloadSchema,
  isActiveRunStatus,
  isHostSubprocessBlocked,
  loadRunById,
  type RunnerContext,
  safeErrorReason,
  sweepQueueKind,
} from "./helpers";

/** P1: `bg_agent.control` (steer, permission_reply, input_reply, cancel). */
export async function handleControlItem(
  ctx: RunnerContext,
  item: WorkItem,
): Promise<void> {
  const { runtime, queue, owner } = ctx;
  const finish = () =>
    queue.finish({ kind: BG_AGENT_CONTROL_KIND, key: item.key, owner });

  const parsedPayload = ControlWorkPayloadSchema.safeParse(item.payload);
  if (!parsedPayload.success) {
    await finish();
    return;
  }
  const payload = parsedPayload.data;

  const loaded = await runtime.loadSessionAndAgent(payload.sessionId);
  if (!loaded) {
    await finish();
    return;
  }
  const { session, agent } = loaded;
  const run = await loadRunById(runtime, payload.runId);

  try {
    if (agent.executionLocality === "desktop_bridge" && agent.hostId) {
      await runtime.enqueueHostCommand({
        hostId: agent.hostId,
        ownerUserId: session.ownerUserId,
        backgroundAgentId: agent.id,
        sessionId: session.id,
        runId: payload.runId,
        commandKind: payload.op,
        priority: 1,
        payload: { ...payload },
      });
      await finish();
      return;
    }

    if (isHostSubprocessBlocked(runtime, agent)) {
      await finish();
      return;
    }

    const driver = runtime.driverRegistry.get(agent.driver);
    const externalSessionId = session.externalSessionId;
    const externalRunId = run?.externalRunId;

    if (!driver || !externalSessionId || !externalRunId) {
      if (payload.op === "cancel" || !run || !isActiveRunStatus(run.status)) {
        await finish();
        return;
      }
      await queue.release({
        kind: BG_AGENT_CONTROL_KIND,
        key: item.key,
        owner,
        delayMs: 1_000,
        reason: "Waiting for external session/run binding.",
      });
      return;
    }

    const driverCtx = await runtime.resolveDriverConnectionContext(agent, {
      actorUserId: session.ownerUserId,
    });
    const ref = { externalSessionId, externalRunId };

    switch (payload.op) {
      case "steer":
        await driver.steerRun(
          driverCtx,
          ref,
          payload.instruction,
          payload.mode,
        );
        break;
      case "permission_reply":
        await driver.resolvePermission(
          driverCtx,
          ref,
          payload.requestId,
          payload.reply,
        );
        break;
      case "input_reply":
        if (driver.respondInput) {
          await driver.respondInput(
            driverCtx,
            ref,
            payload.requestId,
            payload.answer,
          );
        } else {
          await driver.steerRun(driverCtx, ref, payload.answer, "auto");
        }
        break;
      case "cancel":
        await driver.cancelRun(driverCtx, ref);
        break;
    }

    await finish();
  } catch (error) {
    await queue.release({
      kind: BG_AGENT_CONTROL_KIND,
      key: item.key,
      owner,
      delayMs: Math.min(30_000, 1_000 * 2 ** item.attempts),
      reason: safeErrorReason(error),
    });
  }
}

export function sweepControl(ctx: RunnerContext): Promise<number> {
  return sweepQueueKind(
    ctx,
    {
      kind: BG_AGENT_CONTROL_KIND,
      leaseMs: ctx.config.controlLeaseMs,
      concurrency: ctx.config.controlConcurrency,
      maxAttempts: CONTROL_MAX_ATTEMPTS,
    },
    handleControlItem,
  );
}
