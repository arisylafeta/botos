import { useEffect, useRef, useState } from "react";
import { ClientError } from "@/lib/client";
import { artifactEventsUrl, getArtifact, patchArtifactState } from "./api";
import type {
  ArtifactCollectionRecord,
  ArtifactEvent,
  ArtifactRecordRow,
  ArtifactSnapshot,
  ArtifactVisibility,
  PatchArtifactStateResponse,
} from "./types";

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export const EVENT_SOURCE_CLOSED = 2;
const DEFAULT_RECONNECT_BASE_MS = 1_000;
const DEFAULT_RECONNECT_MAX_MS = 15_000;

export type ArtifactDbBridgeEvent =
  | {
      type: "changed";
      collection: string;
      record: ArtifactRecordRow;
    }
  | {
      type: "deleted";
      collection: string;
      recordId: string;
    }
  | {
      type: "collection_defined";
      collection: string;
      schema: ArtifactCollectionRecord;
    }
  | {
      type: "resync";
      collection: string;
    };

export type ArtifactSyncMetadata = {
  title: string;
  icon: string | null;
  visibility: ArtifactVisibility;
  archivedAt: string | null;
  updatedAt: string;
};

export type ArtifactSyncState = {
  state: Record<string, unknown>;
  revision: number;
  latestVersion: number;
  pendingCount: number;
  resyncing: boolean;
  lastError: string | null;
};

/** Minimal EventSource-compatible interface so tests can inject a deterministic stub. */
export type EventSourceLike = {
  readonly readyState?: number;
  onopen: ((ev: Event) => unknown) | null;
  onmessage: ((ev: MessageEvent) => unknown) | null;
  onerror: ((ev: Event) => unknown) | null;
  close: () => void;
};

export type ArtifactSyncControllerDeps = {
  artifactId: string;
  initialState?: Record<string, unknown>;
  initialRevision?: number;
  initialLatestVersion?: number;
  fetchSnapshot?: (artifactId: string) => Promise<ArtifactSnapshot>;
  patchState?: (
    artifactId: string,
    input: { patch: Record<string, unknown>; batchId?: string },
  ) => Promise<PatchArtifactStateResponse>;
  createEventSource?: (url: string) => EventSourceLike;
  scheduleTimeout?: (
    fn: () => void,
    ms: number,
  ) => ReturnType<typeof setTimeout>;
  clearScheduledTimeout?: (id: ReturnType<typeof setTimeout>) => void;
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
  onStateChange?: (state: Record<string, unknown>, revision: number) => void;
  onDbEvent?: (collection: string, event: ArtifactDbBridgeEvent) => void;
  onVersionBump?: (version: number) => void;
  onMetadataUpdated?: (meta: ArtifactSyncMetadata) => void;
  onDeleted?: () => void;
  onError?: (error: Error) => void;
};

export type ArtifactSyncController = {
  start: () => void;
  dispose: () => void;
  getSnapshot: () => ArtifactSyncState;
  getState: () => { state: Record<string, unknown>; revision: number };
  applySnapshot: (snapshot: ArtifactSnapshot) => void;
  patchState: (
    patch: Record<string, unknown>,
    batchId?: string,
  ) => Promise<PatchArtifactStateResponse>;
  resync: () => Promise<void>;
  subscribe: (listener: () => void) => () => void;
};

function clonePlainObject(
  input: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return out;
  }
  for (const key of Object.keys(input)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    const value = input[key];
    if (value !== undefined) {
      out[key] = value;
    }
  }
  return out;
}

function mergeSafePatch(
  base: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const next = clonePlainObject(base);
  for (const key of Object.keys(patch)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    const value = patch[key];
    if (value !== undefined) {
      next[key] = value;
    }
  }
  return next;
}

function parseArtifactEvent(raw: unknown): ArtifactEvent | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      Array.isArray(parsed) ||
      typeof (parsed as { type?: unknown }).type !== "string"
    ) {
      return null;
    }
    return parsed as ArtifactEvent;
  } catch {
    return null;
  }
}

let batchCounter = 0;
function nextLocalBatchId(): string {
  batchCounter += 1;
  return `local-${Date.now().toString(36)}-${batchCounter.toString(36)}`;
}

/**
 * Pure, testable Optimistic State & DB Sync Controller with an in-flight ACK barrier:
 * - Local `patchState()` updates optimistic state immediately and queues its `batchId`.
 * - Incoming SSE `artifact.state` events are deferred while ANY local `batchId` is in flight
 *   or while a snapshot resync is running, preventing flicker and stale overwrites.
 * - On server ACK, advances authoritative state/revision; once all local batches settle,
 *   releases any newer deferred SSE state cleanly.
 * - On server refusal (409 / 4xx / 5xx), removes the refused batch so optimistic state
 *   reverts cleanly and notifies both listeners and callers.
 * - On SSE reconnect (after initial open) or `truncated` marker, forces a fresh
 *   `GET /api/artifacts/:id` snapshot resync before releasing the ACK barrier.
 */
function httpStatusOf(err: unknown): number | undefined {
  if (err instanceof ClientError) return err.status;
  if (err && typeof err === "object" && "status" in err) {
    const status = (err as { status?: unknown }).status;
    if (typeof status === "number") return status;
  }
  return undefined;
}

export function createArtifactSyncController(
  deps: ArtifactSyncControllerDeps,
): ArtifactSyncController {
  const fetchSnapshotFn =
    deps.fetchSnapshot ?? ((id: string) => getArtifact(id));
  const patchStateFn =
    deps.patchState ??
    ((
      id: string,
      input: { patch: Record<string, unknown>; batchId?: string },
    ) => patchArtifactState(id, input));
  const createEventSourceFn =
    deps.createEventSource ??
    ((url: string) =>
      // biome-ignore lint/style/noRestrictedGlobals: ART-1B artifact live sync subscribes to GET /api/artifacts/:id/events SSE via EventSource.
      new EventSource(url, { withCredentials: true }));
  const scheduleTimeoutFn =
    deps.scheduleTimeout ??
    ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimeoutFn =
    deps.clearScheduledTimeout ??
    ((id: ReturnType<typeof setTimeout>) => clearTimeout(id));
  const reconnectBaseMs = deps.reconnectBaseMs ?? DEFAULT_RECONNECT_BASE_MS;
  const reconnectMaxMs = deps.reconnectMaxMs ?? DEFAULT_RECONNECT_MAX_MS;

  let confirmedState = clonePlainObject(deps.initialState);
  let confirmedRevision = deps.initialRevision ?? 0;
  let latestVersion = deps.initialLatestVersion ?? 1;
  let pendingBatches: Array<{
    batchId: string;
    patch: Record<string, unknown>;
  }> = [];
  let deferredSseState: {
    revision: number;
    batchId: string | null;
    state: Record<string, unknown>;
  } | null = null;
  let resyncing = false;
  let resyncPromise: Promise<void> | null = null;
  let lastError: string | null = null;
  let eventSource: EventSourceLike | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectAttempts = 0;
  let closedRecoveryInFlight = false;
  let started = false;
  let disposed = false;
  let openCount = 0;
  let connectedEventCount = 0;
  let needsReconnectResync = false;

  const listeners = new Set<() => void>();

  const computeEffectiveState = (): Record<string, unknown> => {
    let effective = clonePlainObject(confirmedState);
    for (const pending of pendingBatches) {
      effective = mergeSafePatch(effective, pending.patch);
    }
    return effective;
  };

  let cachedSnapshot: ArtifactSyncState = {
    state: computeEffectiveState(),
    revision: confirmedRevision,
    latestVersion,
    pendingCount: 0,
    resyncing: false,
    lastError: null,
  };

  const emitChange = (notifyStateListeners: boolean) => {
    const effective = computeEffectiveState();
    cachedSnapshot = {
      state: effective,
      revision: confirmedRevision,
      latestVersion,
      pendingCount: pendingBatches.length,
      resyncing,
      lastError,
    };
    if (notifyStateListeners) {
      deps.onStateChange?.(effective, confirmedRevision);
    }
    for (const listener of [...listeners]) {
      listener();
    }
  };

  const flushDeferredSseIfReady = (): boolean => {
    if (pendingBatches.length > 0 || resyncing || !deferredSseState) {
      return false;
    }
    const deferred = deferredSseState;
    deferredSseState = null;
    if (deferred.revision >= confirmedRevision) {
      confirmedState = clonePlainObject(deferred.state);
      confirmedRevision = deferred.revision;
      return true;
    }
    return false;
  };

  const resync = async (): Promise<void> => {
    if (disposed) return;
    if (resyncPromise) return resyncPromise;

    resyncing = true;
    emitChange(false);

    const run = (async () => {
      try {
        const snapshot = await fetchSnapshotFn(deps.artifactId);
        if (disposed) return;

        if (snapshot.stateRevision >= confirmedRevision) {
          confirmedState = clonePlainObject(snapshot.state);
          confirmedRevision = snapshot.stateRevision;
        }
        const prevVersion = latestVersion;
        if (snapshot.latestVersion > latestVersion) {
          latestVersion = snapshot.latestVersion;
        }
        lastError = null;
        resyncing = false;

        // Release any SSE state newer than the snapshot once no local batches are in flight.
        if (
          deferredSseState &&
          deferredSseState.revision <= confirmedRevision
        ) {
          deferredSseState = null;
        }
        flushDeferredSseIfReady();
        emitChange(true);

        if (latestVersion > prevVersion) {
          deps.onVersionBump?.(latestVersion);
        }
        deps.onMetadataUpdated?.({
          title: snapshot.title,
          icon: snapshot.icon,
          visibility: snapshot.visibility,
          archivedAt: snapshot.archivedAt,
          updatedAt: snapshot.updatedAt,
        });
        for (const col of snapshot.collections) {
          deps.onDbEvent?.(col.name, {
            type: "resync",
            collection: col.name,
          });
        }
      } catch (err) {
        if (disposed) return;
        resyncing = false;
        const status = httpStatusOf(err);
        if (status === 403 || status === 404) {
          disposeInternal();
          deps.onDeleted?.();
          return;
        }
        const error =
          err instanceof Error
            ? err
            : new Error("Couldn't resync artifact state.");
        lastError = error.message;
        flushDeferredSseIfReady();
        emitChange(false);
        deps.onError?.(error);
      } finally {
        resyncPromise = null;
      }
    })();

    resyncPromise = run;
    return run;
  };

  const handleEvent = (event: ArtifactEvent) => {
    if (disposed) return;
    if (event.artifactId && event.artifactId !== deps.artifactId) return;

    if (event.type === "artifact.truncated") {
      void resync();
      return;
    }

    if (event.type === "artifact.connected") {
      connectedEventCount += 1;
      const isReconnect = connectedEventCount > 1 || needsReconnectResync;
      needsReconnectResync = false;

      if (
        isReconnect ||
        event.truncated === true ||
        event.revision > confirmedRevision ||
        event.latestVersion > latestVersion
      ) {
        void resync();
      }
      return;
    }

    if (event.type === "artifact.state") {
      if (event.truncated === true) {
        void resync();
        return;
      }

      // ACK barrier: defer incoming SSE state while any local batch is in flight or resyncing.
      if (pendingBatches.length > 0 || resyncing) {
        if (!deferredSseState || event.revision >= deferredSseState.revision) {
          deferredSseState = {
            revision: event.revision,
            batchId: event.batchId,
            state: clonePlainObject(event.state),
          };
        }
        return;
      }

      if (event.revision >= confirmedRevision) {
        confirmedState = clonePlainObject(event.state);
        confirmedRevision = event.revision;
        emitChange(true);
      }
      return;
    }

    if (event.type === "artifact.version") {
      if (event.version > latestVersion) {
        latestVersion = event.version;
        emitChange(false);
        deps.onVersionBump?.(event.version);
      }
      return;
    }

    if (event.type === "artifact.updated") {
      deps.onMetadataUpdated?.({
        title: event.title,
        icon: event.icon,
        visibility: event.visibility,
        archivedAt: event.archivedAt,
        updatedAt: event.updatedAt,
      });
      return;
    }

    if (event.type === "artifact.record_changed") {
      deps.onDbEvent?.(event.collectionName, {
        type: "changed",
        collection: event.collectionName,
        record: event.record,
      });
      return;
    }

    if (event.type === "artifact.record_deleted") {
      deps.onDbEvent?.(event.collectionName, {
        type: "deleted",
        collection: event.collectionName,
        recordId: event.recordId,
      });
      return;
    }

    if (event.type === "artifact.collection_defined") {
      deps.onDbEvent?.(event.collection.name, {
        type: "collection_defined",
        collection: event.collection.name,
        schema: event.collection,
      });
      return;
    }

    if (event.type === "artifact.deleted") {
      deps.onDeleted?.();
    }
  };

  const detachEventSource = () => {
    if (!eventSource) return;
    eventSource.onopen = null;
    eventSource.onmessage = null;
    eventSource.onerror = null;
    eventSource.close();
    eventSource = null;
  };

  const clearReconnectTimer = () => {
    if (reconnectTimer !== null) {
      clearTimeoutFn(reconnectTimer);
      reconnectTimer = null;
    }
  };

  const disposeInternal = () => {
    if (disposed) return;
    disposed = true;
    clearReconnectTimer();
    detachEventSource();
    listeners.clear();
  };

  const scheduleReconnect = () => {
    if (disposed || reconnectTimer !== null) return;
    const delay = Math.min(
      reconnectMaxMs,
      reconnectBaseMs * 2 ** reconnectAttempts,
    );
    reconnectAttempts += 1;
    reconnectTimer = scheduleTimeoutFn(() => {
      reconnectTimer = null;
      if (disposed) return;
      connectEventSource();
    }, delay);
  };

  const handleClosedEventSource = async () => {
    if (disposed || closedRecoveryInFlight) return;
    closedRecoveryInFlight = true;
    needsReconnectResync = true;
    detachEventSource();

    try {
      const snapshot = await fetchSnapshotFn(deps.artifactId);
      if (disposed) return;
      if (snapshot.stateRevision >= confirmedRevision) {
        confirmedState = clonePlainObject(snapshot.state);
        confirmedRevision = snapshot.stateRevision;
      }
      const prevVersion = latestVersion;
      if (snapshot.latestVersion > latestVersion) {
        latestVersion = snapshot.latestVersion;
      }
      lastError = null;
      flushDeferredSseIfReady();
      emitChange(true);
      if (latestVersion > prevVersion) {
        deps.onVersionBump?.(latestVersion);
      }
      for (const col of snapshot.collections) {
        deps.onDbEvent?.(col.name, {
          type: "resync",
          collection: col.name,
        });
      }
      scheduleReconnect();
    } catch (err) {
      if (disposed) return;
      const status = httpStatusOf(err);
      if (status === 403 || status === 404) {
        disposeInternal();
        deps.onDeleted?.();
        return;
      }
      const error =
        err instanceof Error ? err : new Error("Lost artifact event stream.");
      lastError = error.message;
      emitChange(false);
      deps.onError?.(error);
      scheduleReconnect();
    } finally {
      closedRecoveryInFlight = false;
    }
  };

  const connectEventSource = () => {
    if (disposed) return;
    detachEventSource();
    const es = createEventSourceFn(artifactEventsUrl(deps.artifactId));
    eventSource = es;

    es.onopen = () => {
      if (disposed || eventSource !== es) return;
      reconnectAttempts = 0;
      openCount += 1;
      if (openCount > 1 || needsReconnectResync) {
        needsReconnectResync = false;
        void resync();
      }
    };

    es.onmessage = (message) => {
      if (disposed || eventSource !== es) return;
      const parsed = parseArtifactEvent(message.data);
      if (parsed) handleEvent(parsed);
    };

    es.onerror = () => {
      if (disposed || eventSource !== es) return;
      if (openCount > 0 || connectedEventCount > 0) {
        needsReconnectResync = true;
      }
      if (es.readyState === EVENT_SOURCE_CLOSED) {
        void handleClosedEventSource();
      }
    };
  };

  return {
    start() {
      if (started || disposed) return;
      started = true;
      connectEventSource();
    },

    dispose() {
      disposeInternal();
    },

    getSnapshot() {
      return cachedSnapshot;
    },

    getState() {
      return {
        state: cachedSnapshot.state,
        revision: cachedSnapshot.revision,
      };
    },

    applySnapshot(snapshot) {
      if (disposed) return;
      let changed = false;
      if (snapshot.stateRevision >= confirmedRevision) {
        confirmedState = clonePlainObject(snapshot.state);
        confirmedRevision = snapshot.stateRevision;
        changed = true;
      }
      if (snapshot.latestVersion > latestVersion) {
        latestVersion = snapshot.latestVersion;
      }
      emitChange(changed);
    },

    async patchState(patch, providedBatchId) {
      if (disposed) {
        throw new Error("Artifact sync controller is disposed.");
      }
      const batchId =
        typeof providedBatchId === "string" && providedBatchId.trim()
          ? providedBatchId.trim()
          : nextLocalBatchId();
      const safePatch = clonePlainObject(patch);

      // Optimistic apply + enter ACK barrier.
      pendingBatches = [...pendingBatches, { batchId, patch: safePatch }];
      lastError = null;
      emitChange(true);

      try {
        const ack = await patchStateFn(deps.artifactId, {
          patch: safePatch,
          batchId,
        });
        if (disposed) return ack;

        pendingBatches = pendingBatches.filter((b) => b.batchId !== batchId);

        if (ack.revision >= confirmedRevision) {
          confirmedState = clonePlainObject(ack.state);
          confirmedRevision = ack.revision;
        }
        flushDeferredSseIfReady();
        emitChange(true);

        return {
          ...ack,
          state: cachedSnapshot.state,
          revision: confirmedRevision,
        };
      } catch (err) {
        const error =
          err instanceof Error
            ? err
            : new Error("Couldn't update artifact state.");
        if (!disposed) {
          // Revert this optimistic mutation cleanly and release barrier if drained.
          pendingBatches = pendingBatches.filter((b) => b.batchId !== batchId);
          lastError = error.message;
          flushDeferredSseIfReady();
          emitChange(true);
          deps.onError?.(error);
        }
        throw error;
      }
    },

    resync,

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** React hook binding an `ArtifactSyncController` to the lifecycle of an open artifact. */
export function useArtifactSync(options: {
  artifactId: string | null;
  initialSnapshot?: ArtifactSnapshot | null;
  patchState?: ArtifactSyncControllerDeps["patchState"];
  createEventSource?: ArtifactSyncControllerDeps["createEventSource"];
  onStateChange?: (state: Record<string, unknown>, revision: number) => void;
  onDbEvent?: (collection: string, event: ArtifactDbBridgeEvent) => void;
  onVersionBump?: (version: number) => void;
  onMetadataUpdated?: (meta: ArtifactSyncMetadata) => void;
  onDeleted?: () => void;
  onError?: (error: Error) => void;
}): {
  controller: ArtifactSyncController | null;
  syncState: ArtifactSyncState | null;
} {
  const { artifactId, initialSnapshot } = options;
  const [controller, setController] = useState<ArtifactSyncController | null>(
    null,
  );
  const [syncState, setSyncState] = useState<ArtifactSyncState | null>(null);

  const callbacksRef = useRef({
    patchState: options.patchState,
    createEventSource: options.createEventSource,
    onStateChange: options.onStateChange,
    onDbEvent: options.onDbEvent,
    onVersionBump: options.onVersionBump,
    onMetadataUpdated: options.onMetadataUpdated,
    onDeleted: options.onDeleted,
    onError: options.onError,
  });
  callbacksRef.current = {
    patchState: options.patchState,
    createEventSource: options.createEventSource,
    onStateChange: options.onStateChange,
    onDbEvent: options.onDbEvent,
    onVersionBump: options.onVersionBump,
    onMetadataUpdated: options.onMetadataUpdated,
    onDeleted: options.onDeleted,
    onError: options.onError,
  };

  const initialSnapshotRef = useRef(initialSnapshot);
  initialSnapshotRef.current = initialSnapshot;

  useEffect(() => {
    if (!artifactId) {
      setController(null);
      setSyncState(null);
      return;
    }

    const seed = initialSnapshotRef.current;
    const ctrl = createArtifactSyncController({
      artifactId,
      initialState: seed?.id === artifactId ? seed.state : undefined,
      initialRevision: seed?.id === artifactId ? seed.stateRevision : undefined,
      initialLatestVersion:
        seed?.id === artifactId ? seed.latestVersion : undefined,
      ...(callbacksRef.current.patchState
        ? {
            patchState: (id, input) => {
              const fn = callbacksRef.current.patchState;
              if (!fn) return patchArtifactState(id, input);
              return fn(id, input);
            },
          }
        : {}),
      ...(callbacksRef.current.createEventSource
        ? { createEventSource: callbacksRef.current.createEventSource }
        : {}),
      onStateChange: (state, rev) =>
        callbacksRef.current.onStateChange?.(state, rev),
      onDbEvent: (col, ev) => callbacksRef.current.onDbEvent?.(col, ev),
      onVersionBump: (ver) => callbacksRef.current.onVersionBump?.(ver),
      onMetadataUpdated: (meta) =>
        callbacksRef.current.onMetadataUpdated?.(meta),
      onDeleted: () => callbacksRef.current.onDeleted?.(),
      onError: (err) => callbacksRef.current.onError?.(err),
    });

    setController(ctrl);
    setSyncState(ctrl.getSnapshot());
    const unsub = ctrl.subscribe(() => {
      setSyncState(ctrl.getSnapshot());
    });
    ctrl.start();

    return () => {
      unsub();
      ctrl.dispose();
    };
  }, [artifactId]);

  useEffect(() => {
    if (controller && initialSnapshot && initialSnapshot.id === artifactId) {
      controller.applySnapshot(initialSnapshot);
    }
  }, [controller, initialSnapshot, artifactId]);

  return { controller, syncState };
}
