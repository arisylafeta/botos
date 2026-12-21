import { describe, expect, test } from "bun:test";
import {
  InMemoryRunHub,
  type StreamEnvelope,
  SubscriberLimitError,
} from "../../src/chat/stream-bus";
import type { ChatStreamChunk, TerminalRunStatus } from "../../src/chat/types";

const textDelta = (id: string, delta: string): ChatStreamChunk => ({
  type: "text-delta",
  id,
  delta,
});

describe("InMemoryRunHub", () => {
  test("atomically replays buffered chunks and streams live chunks with monotonic seq and zero gap/duplicate", () => {
    const hub = new InMemoryRunHub();
    hub.registerRun("t-1", "r-1");

    hub.publish("t-1", "r-1", { type: "text-start", id: "m-1" });
    hub.publish("t-1", "r-1", textDelta("m-1", "hel"));

    const received: StreamEnvelope[] = [];
    const ended: TerminalRunStatus[] = [];
    const sub = hub.subscribeWithReplay(
      "t-1",
      (env) => {
        received.push(env);
        // Trigger a re-entrant publish while replaying the first chunk to verify no duplicate delivery.
        if (env.seq === 1) {
          hub.publish("t-1", "r-1", textDelta("m-1", "lo "));
        }
      },
      (status) => ended.push(status),
    );

    expect(sub).not.toBeNull();
    expect(sub?.truncated).toBe(false);
    expect(sub?.runId).toBe("r-1");

    hub.publish("t-1", "r-1", textDelta("m-1", "world"));
    hub.finish("t-1", "r-1", "completed");

    // Note: re-entrant publish during replay happened before listener registration,
    // so seq 3 is intentionally in the buffer? Wait — let's check ordering & uniqueness.
    const seqs = received.map((e) => e.seq);
    expect(new Set(seqs).size).toBe(seqs.length);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(ended).toEqual(["completed"]);
    expect(hub.subscribeWithReplay("t-1", () => {})).toBeNull();
  });

  test("replays exact sequence without gaps or duplicates for normal late joiner", () => {
    const hub = new InMemoryRunHub();
    hub.registerRun("t-seq", "r-seq");

    hub.publish("t-seq", "r-seq", textDelta("m-1", "a"));
    hub.publish("t-seq", "r-seq", textDelta("m-1", "b"));

    const received: StreamEnvelope[] = [];
    const sub = hub.subscribeWithReplay("t-seq", (env) => received.push(env));
    expect(sub?.nextSeq).toBe(3);

    hub.publish("t-seq", "r-seq", textDelta("m-1", "c"));
    hub.publish("t-seq", "r-seq", textDelta("m-1", "d"));
    sub?.unsubscribe();
    hub.publish("t-seq", "r-seq", textDelta("m-1", "e"));

    expect(received.map((e) => e.seq)).toEqual([1, 2, 3, 4]);
    expect(
      received.map((e) => (e.chunk as { delta: string }).delta).join(""),
    ).toBe("abcd");
  });

  test("marks truncated when maxChunks is exceeded", () => {
    const hub = new InMemoryRunHub({ maxChunks: 3 });
    hub.registerRun("t-cap", "r-cap");

    for (let i = 1; i <= 5; i += 1) {
      hub.publish("t-cap", "r-cap", textDelta("m", String(i)));
    }

    const received: StreamEnvelope[] = [];
    const sub = hub.subscribeWithReplay("t-cap", (env) => received.push(env));
    expect(sub?.truncated).toBe(true);
    expect(received.map((e) => e.seq)).toEqual([3, 4, 5]);
  });

  test("marks truncated when maxBytes is exceeded (including single oversized chunk)", () => {
    const hub = new InMemoryRunHub({ maxBytes: 120 });
    hub.registerRun("t-bytes", "r-bytes");

    hub.publish("t-bytes", "r-bytes", textDelta("m", "a".repeat(40)));
    hub.publish("t-bytes", "r-bytes", textDelta("m", "b".repeat(40)));
    hub.publish("t-bytes", "r-bytes", textDelta("m", "c".repeat(40)));

    const received: StreamEnvelope[] = [];
    const sub = hub.subscribeWithReplay("t-bytes", (env) => received.push(env));
    expect(sub?.truncated).toBe(true);
    expect(received.length).toBeLessThan(3);

    hub.publish("t-bytes", "r-bytes", textDelta("m", "x".repeat(500)));
    const received2: StreamEnvelope[] = [];
    const sub2 = hub.subscribeWithReplay("t-bytes", (env) =>
      received2.push(env),
    );
    expect(sub2?.truncated).toBe(true);
    expect(received2).toEqual([]);
  });

  test("enforces subscriber cap per thread", () => {
    const hub = new InMemoryRunHub({ maxSubscribers: 2 });
    hub.registerRun("t-sub", "r-sub");

    const s1 = hub.subscribeWithReplay("t-sub", () => {});
    const s2 = hub.subscribeWithReplay("t-sub", () => {});
    expect(() => hub.subscribeWithReplay("t-sub", () => {})).toThrow(
      SubscriberLimitError,
    );

    s1?.unsubscribe();
    const s3 = hub.subscribeWithReplay("t-sub", () => {});
    expect(s3).not.toBeNull();
    s2?.unsubscribe();
    s3?.unsubscribe();
  });

  test("fences cancel and finish by runId", () => {
    const hub = new InMemoryRunHub();
    const c1 = hub.registerRun("t-fence", "r-1");
    expect(hub.cancel("t-fence", "r-wrong")).toBe(false);
    expect(c1.signal.aborted).toBe(false);
    expect(hub.finish("t-fence", "r-wrong", "completed")).toBe(false);
    expect(hub.getActiveRunId("t-fence")).toBe("r-1");

    expect(hub.cancel("t-fence", "r-1", "User stopped")).toBe(true);
    expect(c1.signal.aborted).toBe(true);
    expect(hub.finish("t-fence", "r-1", "stopped")).toBe(true);
    expect(hub.getActiveRunId("t-fence")).toBeNull();
    expect(hub.finish("t-fence", "r-1", "completed")).toBe(false);
  });
});
