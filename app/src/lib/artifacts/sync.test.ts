import { describe, expect, test } from "bun:test";
import { ClientError } from "@/lib/client";
import {
  type ArtifactDbBridgeEvent,
  createArtifactSyncController,
  EVENT_SOURCE_CLOSED,
  type EventSourceLike,
} from "./sync";
import type { ArtifactSnapshot, PatchArtifactStateResponse } from "./types";

class FakeEventSource implements EventSourceLike {
  readonly url: string;
  readyState = 1;
  onopen: ((ev: Event) => unknown) | null = null;
  onmessage: ((ev: MessageEvent) => unknown) | null = null;
  onerror: ((ev: Event) => unknown) | null = null;
  closed = false;

  constructor(url: string) {
    this.url = url;
  }

  emitOpen() {
    this.readyState = 1;
    this.onopen?.(new Event("open"));
  }

  emitError(nextReadyState = 0) {
    this.readyState = nextReadyState;
    this.onerror?.(new Event("error"));
  }

  emitData(payload: unknown) {
    this.onmessage?.({ data: JSON.stringify(payload) } as MessageEvent);
  }

  close() {
    this.readyState = EVENT_SOURCE_CLOSED;
    this.closed = true;
  }
}

function makeSnapshot(
  overrides: Partial<ArtifactSnapshot> = {},
): ArtifactSnapshot {
  return {
    id: "art-1",
    organizationId: "default",
    ownerUserId: "user-1",
    originChannelId: "chan-1",
    originBotId: "bot-1",
    kind: "widget",
    title: "CRM Board",
    icon: null,
    visibility: "private",
    latestVersion: 1,
    version: 1,
    sourceText: "<div>hello</div>",
    state: { count: 0 },
    stateRevision: 1,
    errorCount: 0,
    errors: [],
    collections: [],
    archivedAt: null,
    createdAt: "2026-12-22T00:00:00.000Z",
    updatedAt: "2026-12-22T00:00:00.000Z",
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("ArtifactSyncController (optimistic ACK barrier & SSE resync)", () => {
  test("defers incoming SSE artifact.state while local batchId is in flight and releases cleanly after ACK", async () => {
    let es!: FakeEventSource;
    const patchGate = deferred<PatchArtifactStateResponse>();
    const observedStates: Array<{
      state: Record<string, unknown>;
      revision: number;
    }> = [];

    const controller = createArtifactSyncController({
      artifactId: "art-1",
      initialState: { count: 1, label: "init" },
      initialRevision: 1,
      createEventSource: (url) => {
        es = new FakeEventSource(url);
        return es;
      },
      patchState: () => patchGate.promise,
      onStateChange: (state, revision) => {
        observedStates.push({ state: { ...state }, revision });
      },
    });

    controller.start();
    es.emitOpen();
    es.emitData({
      type: "artifact.connected",
      artifactId: "art-1",
      latestVersion: 1,
      revision: 1,
    });

    // Local optimistic patch enters ACK barrier.
    const patchPromise = controller.patchState({ count: 2 }, "batch-local-1");
    expect(controller.getState()).toEqual({
      state: { count: 2, label: "init" },
      revision: 1,
    });
    expect(controller.getSnapshot().pendingCount).toBe(1);

    // An SSE event from another tab/bot arrives while local batch is still in flight.
    // The ACK barrier MUST hold it so optimistic local state is not overwritten.
    es.emitData({
      type: "artifact.state",
      artifactId: "art-1",
      revision: 3,
      batchId: "batch-remote-9",
      state: { count: 2, label: "from-bot", extra: true },
    });
    expect(controller.getState()).toEqual({
      state: { count: 2, label: "init" },
      revision: 1,
    });

    // Server ACKs our local batch at revision 2. Barrier drains and flushes deferred rev 3.
    patchGate.resolve({
      state: { count: 2, label: "init" },
      revision: 2,
      batchId: "batch-local-1",
      deduplicated: false,
    });
    const ack = await patchPromise;

    expect(controller.getSnapshot().pendingCount).toBe(0);
    expect(controller.getState()).toEqual({
      state: { count: 2, label: "from-bot", extra: true },
      revision: 3,
    });
    expect(ack.revision).toBe(3);
    expect(observedStates.at(-1)).toEqual({
      state: { count: 2, label: "from-bot", extra: true },
      revision: 3,
    });

    controller.dispose();
    expect(es.closed).toBe(true);
  });

  test("reverts optimistic state cleanly and surfaces error when server refuses patch", async () => {
    let es!: FakeEventSource;
    const patchGate = deferred<PatchArtifactStateResponse>();
    const errors: string[] = [];
    const states: Array<Record<string, unknown>> = [];

    const controller = createArtifactSyncController({
      artifactId: "art-1",
      initialState: { count: 10 },
      initialRevision: 4,
      createEventSource: (url) => {
        es = new FakeEventSource(url);
        return es;
      },
      patchState: () => patchGate.promise,
      onStateChange: (state) => states.push({ ...state }),
      onError: (err) => errors.push(err.message),
    });

    controller.start();
    const patchPromise = controller.patchState({ count: 99 }, "batch-bad");
    expect(controller.getState().state).toEqual({ count: 99 });

    patchGate.reject(new Error("State payload exceeds 512 KiB limit."));
    await expect(patchPromise).rejects.toThrow(
      "State payload exceeds 512 KiB limit.",
    );

    // Reverted cleanly back to confirmed server state.
    expect(controller.getState()).toEqual({
      state: { count: 10 },
      revision: 4,
    });
    expect(controller.getSnapshot().pendingCount).toBe(0);
    expect(controller.getSnapshot().lastError).toBe(
      "State payload exceeds 512 KiB limit.",
    );
    expect(errors).toEqual(["State payload exceeds 512 KiB limit."]);
    expect(states.at(-1)).toEqual({ count: 10 });

    controller.dispose();
  });

  test("forces fresh GET /api/artifacts/:id snapshot resync on SSE reconnect and holds ACK barrier until resolved", async () => {
    let es!: FakeEventSource;
    let snapshotCalls = 0;
    const snapshotGate = deferred<ArtifactSnapshot>();
    const bumpedVersions: number[] = [];

    const controller = createArtifactSyncController({
      artifactId: "art-1",
      initialState: { stage: "draft" },
      initialRevision: 1,
      initialLatestVersion: 1,
      createEventSource: (url) => {
        es = new FakeEventSource(url);
        return es;
      },
      fetchSnapshot: () => {
        snapshotCalls += 1;
        return snapshotGate.promise;
      },
      onVersionBump: (ver) => bumpedVersions.push(ver),
    });

    controller.start();

    // First connection with matching revision/version should NOT trigger redundant snapshot fetch.
    es.emitOpen();
    es.emitData({
      type: "artifact.connected",
      artifactId: "art-1",
      latestVersion: 1,
      revision: 1,
    });
    expect(snapshotCalls).toBe(0);

    // Connection drops and reconnects -> MUST trigger snapshot resync and hold ACK barrier.
    es.emitError();
    es.emitOpen();
    expect(snapshotCalls).toBe(1);
    expect(controller.getSnapshot().resyncing).toBe(true);

    // SSE event arriving mid-resync is deferred until snapshot finishes.
    es.emitData({
      type: "artifact.state",
      artifactId: "art-1",
      revision: 7,
      batchId: "b-7",
      state: { stage: "live", afterResync: true },
    });
    expect(controller.getState().state).toEqual({ stage: "draft" });

    // Resolve snapshot at revision 5, version 2 -> then deferred rev 7 flushes cleanly.
    snapshotGate.resolve(
      makeSnapshot({
        state: { stage: "synced" },
        stateRevision: 5,
        latestVersion: 2,
      }),
    );
    await Promise.resolve();
    await Promise.resolve();

    expect(controller.getSnapshot().resyncing).toBe(false);
    expect(controller.getState()).toEqual({
      state: { stage: "live", afterResync: true },
      revision: 7,
    });
    expect(bumpedVersions).toEqual([2]);

    controller.dispose();
  });

  test("triggers snapshot resync on truncated marker and forwards DB + version events", async () => {
    let es!: FakeEventSource;
    let snapshotCalls = 0;
    const dbEvents: Array<{
      collection: string;
      event: ArtifactDbBridgeEvent;
    }> = [];
    const versions: number[] = [];

    const controller = createArtifactSyncController({
      artifactId: "art-1",
      initialState: { v: 1 },
      initialRevision: 1,
      initialLatestVersion: 1,
      createEventSource: (url) => {
        es = new FakeEventSource(url);
        return es;
      },
      fetchSnapshot: async () => {
        snapshotCalls += 1;
        return makeSnapshot({ state: { v: 42 }, stateRevision: 10 });
      },
      onDbEvent: (collection, event) => dbEvents.push({ collection, event }),
      onVersionBump: (v) => versions.push(v),
    });

    controller.start();
    es.emitOpen();

    es.emitData({
      type: "artifact.version",
      artifactId: "art-1",
      version: 3,
      updatedAt: "2026-12-22T01:00:00.000Z",
    });
    expect(versions).toEqual([3]);

    es.emitData({
      type: "artifact.record_deleted",
      artifactId: "art-1",
      collectionName: "leads",
      recordId: "rec-9",
    });
    expect(dbEvents).toEqual([
      {
        collection: "leads",
        event: { type: "deleted", collection: "leads", recordId: "rec-9" },
      },
    ]);

    // Truncated marker forces a fresh snapshot resync.
    es.emitData({
      type: "artifact.truncated",
      artifactId: "art-1",
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(snapshotCalls).toBe(1);
    expect(controller.getState()).toEqual({
      state: { v: 42 },
      revision: 10,
    });

    controller.dispose();
  });

  test("M3: readyState === CLOSED + 404/403 revokes cleanly via onDeleted() without reconnecting", async () => {
    const sources: FakeEventSource[] = [];
    let deletedCount = 0;
    let scheduledReconnects = 0;

    const controller = createArtifactSyncController({
      artifactId: "art-revoked",
      createEventSource: (url) => {
        const es = new FakeEventSource(url);
        sources.push(es);
        return es;
      },
      fetchSnapshot: async () => {
        throw new ClientError("Artifact not found.", 404);
      },
      scheduleTimeout: (_fn, _ms) => {
        scheduledReconnects += 1;
        return 1 as unknown as ReturnType<typeof setTimeout>;
      },
      onDeleted: () => {
        deletedCount += 1;
      },
    });

    controller.start();
    sources[0]?.emitOpen();
    sources[0]?.emitError(EVENT_SOURCE_CLOSED);

    await Promise.resolve();
    await Promise.resolve();

    expect(deletedCount).toBe(1);
    expect(scheduledReconnects).toBe(0);
    expect(sources[0]?.closed).toBe(true);
  });

  test("M3: readyState === CLOSED + transient 502 recreates EventSource with exponential backoff and clears timer on dispose()", async () => {
    const sources: FakeEventSource[] = [];
    const scheduled: Array<{
      id: number;
      delay: number;
      fn: () => void;
      cleared: boolean;
    }> = [];
    let nextTimerId = 1;
    let shouldFailSnapshot = true;

    const controller = createArtifactSyncController({
      artifactId: "art-transient",
      createEventSource: (url) => {
        const es = new FakeEventSource(url);
        sources.push(es);
        return es;
      },
      fetchSnapshot: async () => {
        if (shouldFailSnapshot) {
          throw new ClientError("Bad gateway", 502);
        }
        return makeSnapshot({
          id: "art-transient",
          state: { recovered: true },
          stateRevision: 9,
        });
      },
      scheduleTimeout: (fn, delay) => {
        const id = nextTimerId++;
        scheduled.push({ id, delay, fn, cleared: false });
        return id as unknown as ReturnType<typeof setTimeout>;
      },
      clearScheduledTimeout: (id) => {
        const entry = scheduled.find((item) => item.id === (id as unknown));
        if (entry) entry.cleared = true;
      },
      reconnectBaseMs: 1_000,
      reconnectMaxMs: 15_000,
    });

    controller.start();
    expect(sources).toHaveLength(1);
    sources[0]?.emitOpen();

    // First permanent close with 502 -> schedules 1000ms reconnect.
    sources[0]?.emitError(EVENT_SOURCE_CLOSED);
    await Promise.resolve();
    await Promise.resolve();
    expect(scheduled.map((s) => s.delay)).toEqual([1_000]);

    // Fire 1st reconnect -> creates 2nd EventSource; fail it too -> schedules 2000ms reconnect.
    scheduled[0]?.fn();
    expect(sources).toHaveLength(2);
    sources[1]?.emitError(EVENT_SOURCE_CLOSED);
    await Promise.resolve();
    await Promise.resolve();
    expect(scheduled.map((s) => s.delay)).toEqual([1_000, 2_000]);

    // Fire 2nd reconnect -> succeeds and opens -> triggers resync() and resets backoff!
    shouldFailSnapshot = false;
    scheduled[1]?.fn();
    expect(sources).toHaveLength(3);
    sources[2]?.emitOpen();
    await Promise.resolve();
    await Promise.resolve();
    expect(controller.getState()).toEqual({
      state: { recovered: true },
      revision: 9,
    });

    // If a new close schedules a timer and dispose() runs, the timer MUST be cleared.
    shouldFailSnapshot = true;
    sources[2]?.emitError(EVENT_SOURCE_CLOSED);
    await Promise.resolve();
    await Promise.resolve();
    expect(scheduled).toHaveLength(3);
    expect(scheduled[2]?.delay).toBe(1_000); // Backoff was reset on successful open!

    controller.dispose();
    expect(scheduled[2]?.cleared).toBe(true);
  });

  test("M4: resync() emits { type: 'resync', collection } to db listeners for every collection in snapshot", async () => {
    let es!: FakeEventSource;
    const dbEvents: Array<{
      collection: string;
      event: ArtifactDbBridgeEvent;
    }> = [];

    const controller = createArtifactSyncController({
      artifactId: "art-1",
      initialState: { v: 1 },
      initialRevision: 1,
      createEventSource: (url) => {
        es = new FakeEventSource(url);
        return es;
      },
      fetchSnapshot: async () =>
        makeSnapshot({
          state: { v: 2 },
          stateRevision: 2,
          collections: [
            {
              id: "c1",
              artifactId: "art-1",
              name: "contacts",
              label: "Contacts",
              schema: {},
              createdAt: "2026-12-22T00:00:00.000Z",
              updatedAt: "2026-12-22T00:00:00.000Z",
            },
            {
              id: "c2",
              artifactId: "art-1",
              name: "deals",
              label: "Deals",
              schema: {},
              createdAt: "2026-12-22T00:00:00.000Z",
              updatedAt: "2026-12-22T00:00:00.000Z",
            },
          ],
        }),
      onDbEvent: (collection, event) => dbEvents.push({ collection, event }),
    });

    controller.start();
    await controller.resync();

    expect(dbEvents).toEqual([
      {
        collection: "contacts",
        event: { type: "resync", collection: "contacts" },
      },
      {
        collection: "deals",
        event: { type: "resync", collection: "deals" },
      },
    ]);

    controller.dispose();
  });
});
