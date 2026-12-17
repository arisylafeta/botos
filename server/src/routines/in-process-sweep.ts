import { repeatAfterEach, type Repeating } from "../work/loop";
import type { WorkQueue } from "../work/queue";
import type { RoutineStore } from "./store";
import {
  dispatchClaimedRoutines,
  offerDueRoutines,
  ROUTINE_FIRE_KIND,
  type RoutineSweepOptions,
} from "./sweep";

const DEFAULT_TICK_MS = 30_000;
const DEFAULT_PURGE_EVERY_N_TICKS = 120;
const DEFAULT_PURGE_OLDER_THAN_MS = 24 * 60 * 60 * 1000;

export type InProcessRoutineSweepOptions = {
  routineStore: RoutineStore;
  queue: WorkQueue;
  dispatch: (routineRunId: string) => Promise<void>;
  owner: string;
  tickMs?: number;
  purgeEveryNTicks?: number;
  purgeOlderThanMs?: number;
  schedule?: Parameters<typeof repeatAfterEach>[2];
};

/**
 * In-process routine sweeper, replacing the standalone `worker/` process.
 *
 * Uses the exact same `offerDueRoutines`, `dispatchClaimedRoutines`, and `queue.purge` primitives
 * on the shared `work_items` queue, scheduled via `repeatAfterEach` so two sweeps never overlap
 * and a transient database hiccup logs and retries on the next tick rather than crashing the server.
 */
export function startInProcessRoutineSweep(
  input: InProcessRoutineSweepOptions,
): Repeating {
  const tickMs = input.tickMs ?? DEFAULT_TICK_MS;
  const purgeEveryNTicks =
    input.purgeEveryNTicks ?? DEFAULT_PURGE_EVERY_N_TICKS;
  const purgeOlderThanMs =
    input.purgeOlderThanMs ?? DEFAULT_PURGE_OLDER_THAN_MS;
  const sweepOptions: RoutineSweepOptions = {
    routineStore: input.routineStore,
    queue: input.queue,
    dispatch: input.dispatch,
    owner: input.owner,
  };

  let tick = 0;

  const runOneTick = async () => {
    tick += 1;
    try {
      const { offered } = await offerDueRoutines(sweepOptions);
      const report = await dispatchClaimedRoutines(sweepOptions);
      if (
        offered.length > 0 ||
        report.considered > 0 ||
        report.fired.length > 0
      ) {
        console.info(
          JSON.stringify({
            type: "routine-sweep",
            offered,
            considered: report.considered,
            fired: report.fired,
            skipped: report.skipped,
          }),
        );
      }
    } catch (error) {
      console.warn(
        JSON.stringify({
          type: "routine-sweep-tick-failed",
          reason: error instanceof Error ? error.message : String(error),
        }),
      );
    }

    if (tick === 1 || tick % purgeEveryNTicks === 0) {
      try {
        const purged = await input.queue.purge({
          kind: ROUTINE_FIRE_KIND,
          olderThanMs: purgeOlderThanMs,
        });
        if (purged > 0) {
          console.info(
            JSON.stringify({ type: "routine-sweep-purge", purged }),
          );
        }
      } catch (error) {
        console.warn(
          JSON.stringify({
            type: "routine-sweep-purge-failed",
            reason: error instanceof Error ? error.message : String(error),
          }),
        );
      }
    }
  };

  return repeatAfterEach(runOneTick, tickMs, input.schedule);
}
