import { describe, expect, test } from "bun:test";
import { ALREADY_FETCHED, runCalls } from "../src/plugins/run-calls";

describe("runCalls FIFO concurrency queue and read deduplication", () => {
  test("enforces concurrency cap in FIFO order and releases slot on rejection", async () => {
    const calls = runCalls(2);
    let inFlight = 0;
    let peak = 0;
    const started: number[] = [];

    const task = (id: number, shouldFail = false) =>
      calls.call(null, async () => {
        started.push(id);
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await new Promise((r) => setTimeout(r, 15));
        inFlight -= 1;
        if (shouldFail) throw new Error(`boom-${id}`);
        return { text: `ok-${id}`, reusable: false };
      });

    const results = await Promise.allSettled([
      task(1),
      task(2, true),
      task(3),
      task(4),
    ]);

    expect(peak).toBe(2);
    expect(started).toEqual([1, 2, 3, 4]);
    expect(results[0]).toEqual({ status: "fulfilled", value: "ok-1" });
    expect(results[1]?.status).toBe("rejected");
    expect(results[2]).toEqual({ status: "fulfilled", value: "ok-3" });
    expect(results[3]).toEqual({ status: "fulfilled", value: "ok-4" });
  });

  test("deduplicates concurrent and subsequent reusable reads", async () => {
    const calls = runCalls(4);
    let executions = 0;
    const work = async () => {
      executions += 1;
      await new Promise((r) => setTimeout(r, 10));
      return { text: "payload", reusable: true };
    };

    const [a, b] = await Promise.all([
      calls.call("read:1", work),
      calls.call("read:1", work),
    ]);
    const c = await calls.call("read:1", work);

    expect(executions).toBe(1);
    expect(a).toBe("payload");
    expect(b).toContain(ALREADY_FETCHED);
    expect(c).toContain(ALREADY_FETCHED);
  });

  test("preserves FIFO and max=1 cap when a new call arrives synchronously during slot handoff", async () => {
    const calls = runCalls(1);
    let inFlight = 0;
    let peak = 0;
    const started: number[] = [];
    let releaseFirst: (() => void) | undefined;

    const first = calls.call(null, async () => {
      started.push(1);
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      inFlight -= 1;
      return { text: "1", reusable: false };
    });

    const second = calls.call(null, async () => {
      started.push(2);
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await Promise.resolve();
      inFlight -= 1;
      return { text: "2", reusable: false };
    });

    // Release task 1 while task 2 is waiting, then immediately submit task 3 in the same tick
    // as task 1's completion microtask to exercise direct slot transfer.
    releaseFirst?.();
    const thirdPromise = first.then(() =>
      calls.call(null, async () => {
        started.push(3);
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await Promise.resolve();
        inFlight -= 1;
        return { text: "3", reusable: false };
      }),
    );

    const out = await Promise.all([first, second, thirdPromise]);
    expect(peak).toBe(1);
    expect(started).toEqual([1, 2, 3]);
    expect(out).toEqual(["1", "2", "3"]);
  });
});
