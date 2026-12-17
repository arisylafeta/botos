import { describe, expect, test } from "bun:test";
import { startInProcessRoutineSweep } from "../../src/routines/in-process-sweep";
import type { RoutineStore } from "../../src/routines/store";
import type { WorkQueue } from "../../src/work/queue";

describe("startInProcessRoutineSweep", () => {
  test("runs offer, claim/dispatch, and purge on tick 1 without throwing on transient errors", async () => {
    const scheduled: (() => void)[] = [];
    let listDueCalls = 0;
    let claimCalls = 0;
    let purgeCalls = 0;

    const routineStore = {
      recordSweep: async () => {},
      dueRoutines: async () => {
        listDueCalls += 1;
        if (listDueCalls === 1) throw new Error("transient db blip");
        return [];
      },
      reapAbandonedRuns: async () => 0,
    } as unknown as RoutineStore;

    const queue = {
      claim: async () => {
        claimCalls += 1;
        return [];
      },
      purge: async () => {
        purgeCalls += 1;
        return 0;
      },
    } as unknown as WorkQueue;

    const sweep = startInProcessRoutineSweep({
      routineStore,
      queue,
      dispatch: async () => {},
      owner: "test-routines",
      tickMs: 1_000,
      purgeEveryNTicks: 2,
      schedule: (run) => {
        scheduled.push(run);
        return {};
      },
    });

    // Tick 1: listDue throws (transient error), purge still runs, next tick still scheduled.
    expect(scheduled).toHaveLength(1);
    scheduled.shift()?.();
    await Bun.sleep(10);
    expect(listDueCalls).toBe(1);
    expect(claimCalls).toBe(0);
    expect(purgeCalls).toBe(1);
    expect(scheduled).toHaveLength(1);

    // Tick 2: listDue succeeds, claim runs, purge runs again (tick % 2 === 0).
    scheduled.shift()?.();
    await Bun.sleep(10);
    expect(listDueCalls).toBe(2);
    expect(claimCalls).toBe(1);
    expect(purgeCalls).toBe(2);
    expect(scheduled).toHaveLength(1);

    // Stop prevents further ticks from running.
    sweep.stop();
    scheduled.shift()?.();
    await Bun.sleep(10);
    expect(listDueCalls).toBe(2);
  });
});
