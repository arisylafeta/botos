import { TURN_LIMITS } from "@openbot/toolkit/limits";
import { ROUTINE_WORK_KIND } from "../automation/triggers";
import { DEFAULT_MAX_ATTEMPTS, type WorkQueue } from "../work/queue";
import { RoutineRefusedError, type RoutineStore } from "./store";

export const ROUTINE_FIRE_KIND = ROUTINE_WORK_KIND;

const DEFAULT_LIMIT = 50;
const DEFAULT_LEASE_MS = 60_000;
const DISPATCH_RETRY_DELAY_MS = 60_000;
export const DEFAULT_GRACE_MS = 10 * 60_000;
const ABANDONED_RUN_MS = 2 * TURN_LIMITS.turnTimeoutMs;

export type RoutineSweepOptions = {
  routineStore: RoutineStore;
  queue: WorkQueue;
  dispatch: (routineRunId: string) => Promise<void>;
  owner: string;
  leaseMs?: number;
  maxAttempts?: number;
  limit?: number;
  graceMs?: number;
  now?: () => Date;
};

export type RoutineSweepReport = {
  considered: number;
  fired: string[];
  skipped: { routineId: string; reason: string }[];
};

/** UTC minute stamp (`2026-08-26T09:30Z`) used in the idempotent `work_items` offer key. */
function minuteKey(due: Date): string {
  return `${due.toISOString().slice(0, 16)}Z`;
}

/** Phase 1: offer due routines to `work_items` before advancing `next_run_at` via CAS. */
export async function offerDueRoutines(
  options: RoutineSweepOptions,
): Promise<{ offered: string[] }> {
  const now = options.now?.() ?? new Date();
  const graceMs = options.graceMs ?? DEFAULT_GRACE_MS;

  try {
    await options.routineStore.recordSweep(options.owner);
  } catch (error) {
    console.warn(
      JSON.stringify({
        type: "routine-sweep-heartbeat-failed",
        reason: error instanceof Error ? error.message : String(error),
      }),
    );
  }

  const due = await options.routineStore.dueRoutines(
    options.limit ?? DEFAULT_LIMIT,
  );
  const offered: string[] = [];

  for (const routine of due) {
    try {
      const lateBy = now.getTime() - routine.nextRunAt.getTime();
      if (lateBy <= graceMs) {
        await options.queue.offer({
          kind: ROUTINE_FIRE_KIND,
          key: `${routine.id}:${minuteKey(routine.nextRunAt)}`,
          payload: {
            routineId: routine.id,
            scheduledFor: routine.nextRunAt.toISOString(),
          },
        });
        offered.push(routine.id);
        await options.routineStore.advanceNextRun(
          routine.id,
          routine.nextRunAt,
        );
      } else {
        await options.routineStore.advanceNextRun(
          routine.id,
          routine.nextRunAt,
          now,
        );
      }
    } catch (error) {
      if (error instanceof RoutineRefusedError) {
        try {
          await options.routineStore.markUnschedulable(
            routine.id,
            error.message,
          );
        } catch (markError) {
          console.warn(
            JSON.stringify({
              type: "routine-sweep-disable-failed",
              routineId: routine.id,
              reason: String(markError),
            }),
          );
        }
      }
      console.warn(
        JSON.stringify({
          type: "routine-sweep-offer-failed",
          routineId: routine.id,
          scheduledFor: routine.nextRunAt.toISOString(),
          reason:
            error instanceof Error ? error.message : "could not be offered",
        }),
      );
    }
  }

  return { offered };
}

/** Phase 2: claim due items, re-verify routine & grace window, open run row, and dispatch. */
export async function dispatchClaimedRoutines(
  options: RoutineSweepOptions,
): Promise<RoutineSweepReport> {
  const leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS;
  const graceMs = options.graceMs ?? DEFAULT_GRACE_MS;
  const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const claimed = await options.queue.claim({
    kind: ROUTINE_FIRE_KIND,
    owner: options.owner,
    leaseMs,
    limit: options.limit ?? DEFAULT_LIMIT,
    ...(options.maxAttempts === undefined
      ? {}
      : { maxAttempts: options.maxAttempts }),
  });

  const report: RoutineSweepReport = {
    considered: claimed.length,
    fired: [],
    skipped: [],
  };

  try {
    const reaped = await options.routineStore.reapAbandonedRuns(
      ABANDONED_RUN_MS,
      "the server never finished this run; it may have restarted mid-turn, or the run may never have been dispatched",
    );
    if (reaped > 0) {
      console.warn(JSON.stringify({ type: "routine-runs-reaped", reaped }));
    }
  } catch (error) {
    console.warn(
      JSON.stringify({
        type: "routine-run-reap-failed",
        reason: String(error),
      }),
    );
  }

  for (const item of claimed) {
    const routineId = String(item.payload.routineId ?? item.key);
    if (
      !(await options.queue.renew({
        kind: ROUTINE_FIRE_KIND,
        key: item.key,
        owner: options.owner,
        leaseMs,
      }))
    ) {
      report.skipped.push({
        routineId,
        reason: "the lease went to another replica",
      });
      continue;
    }

    try {
      const routine = await options.routineStore.routineForFiring(routineId);
      if (!routine?.enabled) {
        const reason = routine
          ? "switched off between the offer and the firing"
          : "deleted between the offer and the firing";
        await finishOrSay(options, item.key, routineId, reason);
        report.skipped.push({ routineId, reason });
        continue;
      }

      const now = options.now?.() ?? new Date();
      const stamp = item.payload.scheduledFor;
      const scheduledFor =
        typeof stamp === "string" ? new Date(stamp) : undefined;
      if (
        scheduledFor &&
        !Number.isNaN(scheduledFor.getTime()) &&
        now.getTime() - scheduledFor.getTime() > graceMs
      ) {
        const reason = "claimed too long after the occurrence it was due for";
        await finishOrSay(options, item.key, routineId, reason);
        report.skipped.push({ routineId, reason });
        continue;
      }

      const { runId } = await options.routineStore.insertRun(routineId);
      await options.dispatch(runId);
      if (
        !(await options.queue.finish({
          kind: ROUTINE_FIRE_KIND,
          key: item.key,
          owner: options.owner,
        }))
      ) {
        console.warn(
          JSON.stringify({
            type: "routine-fire-redelivery-possible",
            routineId,
            runId,
            reason:
              "the lease had gone by the time the dispatch came back, so the firing may be redelivered",
          }),
        );
      }
      report.fired.push(routineId);
    } catch (error) {
      const reason =
        error instanceof Error ? error.message : "could not be dispatched";
      let released = false;
      try {
        released = await options.queue.release({
          kind: ROUTINE_FIRE_KIND,
          key: item.key,
          owner: options.owner,
          delayMs: DISPATCH_RETRY_DELAY_MS,
          reason,
        });
      } catch (releaseError) {
        console.warn(
          JSON.stringify({
            type: "routine-fire-release-failed",
            routineId,
            reason: String(releaseError),
          }),
        );
      }
      if (item.attempts >= maxAttempts) {
        console.warn(
          JSON.stringify({
            type: "routine-fire-gave-up",
            routineId,
            key: item.key,
            attempts: item.attempts,
            reason,
          }),
        );
      } else if (!released) {
        console.warn(
          JSON.stringify({
            type: "routine-fire-release-lost",
            routineId,
            key: item.key,
            reason,
          }),
        );
      }
      report.skipped.push({ routineId, reason });
    }
  }

  return report;
}

async function finishOrSay(
  options: RoutineSweepOptions,
  key: string,
  routineId: string,
  reason: string,
): Promise<void> {
  const finished = await options.queue.finish({
    kind: ROUTINE_FIRE_KIND,
    key,
    owner: options.owner,
  });
  if (!finished) {
    console.warn(
      JSON.stringify({
        type: "routine-fire-finish-lost",
        routineId,
        key,
        reason,
      }),
    );
  }
}
