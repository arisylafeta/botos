import type {
  ArtifactCollectionRecord,
  ArtifactDbBridgeEvent,
  ArtifactRecordRow,
  ArtifactSyncController,
  ListArtifactRecordsOptions,
  ListArtifactRecordsResponse,
} from "@/lib/artifacts";
import {
  defineArtifactCollection,
  deleteArtifactRecord,
  insertArtifactRecord,
  listArtifactRecords,
  reportArtifactError,
  updateArtifactRecord,
} from "@/lib/artifacts/api";
import { ClientError } from "@/lib/client";

export const SEND_OUTSIDE_CHANNEL_ERROR =
  "supabots.send() is only available inside an open channel.";
export const MAX_SEND_PAYLOAD_BYTES = 64 * 1024;
export const MAX_SENDS_PER_MINUTE = 10;
const SEND_WINDOW_MS = 60_000;
const MAX_SEEN_SEND_BATCHES = 64;

const ERROR_DEDUPE_WINDOW_MS = 30_000;
const MAX_ERROR_REPORTS_PER_MOUNT = 20;
const MIN_RESIZE_HEIGHT = 120;
const MAX_RESIZE_HEIGHT = 4000;

export type PostMessageTarget = {
  postMessage: (message: unknown, targetOrigin: string) => void;
};

export type SendToChannelFn = (
  channelId: string,
  formattedMessage: string,
  meta: {
    artifactId: string;
    batchId: string;
    payload: unknown;
  },
) => Promise<void> | void;

export type WidgetBridgeApi = {
  defineCollection: (
    artifactId: string,
    input: { name: string; label: string; schema?: Record<string, unknown> },
  ) => Promise<ArtifactCollectionRecord>;
  listRecords: (
    artifactId: string,
    collectionName: string,
    options?: ListArtifactRecordsOptions,
  ) => Promise<ListArtifactRecordsResponse>;
  insertRecord: (
    artifactId: string,
    collectionName: string,
    input: { data: Record<string, unknown>; id?: string },
  ) => Promise<ArtifactRecordRow>;
  updateRecord: (
    artifactId: string,
    collectionName: string,
    recordId: string,
    input: {
      data: Record<string, unknown>;
      baseRevision: number;
      merge?: boolean;
    },
  ) => Promise<ArtifactRecordRow>;
  deleteRecord: (
    artifactId: string,
    collectionName: string,
    recordId: string,
  ) => Promise<{ deleted: true; id: string }>;
  reportError: (
    artifactId: string,
    input: {
      message: string;
      line?: number | null;
      col?: number | null;
      source?: string | null;
      stack?: string | null;
    },
  ) => Promise<unknown>;
};

export type WidgetBridgeDeps = {
  artifactId: string;
  title: string;
  mountNonce: string;
  getTargetWindow: () => PostMessageTarget | null | undefined;
  sync: Pick<ArtifactSyncController, "getState" | "patchState">;
  /**
   * Caller's currently open channel ID.
   * Strictly bound to the open channel; if absent, `supabots.send()` is rejected immediately
   * and NEVER falls back to `originChannelId`.
   */
  channelId?: string | null;
  sendToChannel?: SendToChannelFn;
  api?: Partial<WidgetBridgeApi>;
  nowMs?: () => number;
  onReady?: (info: { artifactId: string; version: number }) => void;
  onResize?: (height: number) => void;
  onRuntimeError?: (message: string) => void;
};

export type WidgetBridgeHandle = {
  handleMessageEvent: (event: {
    source: unknown;
    data: unknown;
  }) => Promise<boolean>;
  pushState: (state: Record<string, unknown>, revision: number) => void;
  pushDbEvent: (collection: string, event: ArtifactDbBridgeEvent) => void;
  dispose: () => void;
  isDisposed: () => boolean;
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function escapeXmlAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function escapeEnvelopeBody(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

export function formatArtifactSendMessage(input: {
  artifactId: string;
  title: string;
  payload: unknown;
}): { formatted: string; serializedBytes: number } {
  const rawBody =
    typeof input.payload === "string"
      ? input.payload
      : JSON.stringify(input.payload, null, 2);
  if (typeof rawBody !== "string") {
    throw new Error("supabots.send() payload must be JSON-serializable.");
  }
  // Escape untrusted body BEFORE measuring byte size so `</artifact-send>` can never break out of the envelope.
  const escapedBody = escapeEnvelopeBody(rawBody);
  const serializedBytes = utf8ByteLength(escapedBody);
  const safeId = escapeXmlAttr(input.artifactId);
  const safeTitle = escapeXmlAttr(input.title || "Artifact");
  return {
    formatted: `<artifact-send artifactId="${safeId}" title="${safeTitle}">\n${escapedBody}\n</artifact-send>`,
    serializedBytes,
  };
}

function formatRpcError(err: unknown): {
  error: string;
  code?: string;
  current?: unknown;
} {
  if (err instanceof ClientError) {
    const code =
      err.status === 409 ? "CONFLICT" : (err.code ?? `HTTP_${err.status}`);
    const hasCurrent =
      err.body !== undefined &&
      typeof err.body === "object" &&
      err.body !== null &&
      "current" in err.body;
    return {
      error: err.message,
      code,
      ...(hasCurrent ? { current: err.body.current } : {}),
    };
  }
  if (err && typeof err === "object") {
    const record = err as {
      message?: unknown;
      code?: unknown;
      current?: unknown;
    };
    return {
      error:
        typeof record.message === "string" && record.message.trim()
          ? record.message
          : "Request failed.",
      ...(typeof record.code === "string" ? { code: record.code } : {}),
      ...("current" in record ? { current: record.current } : {}),
    };
  }
  return { error: typeof err === "string" ? err : "Request failed." };
}

/**
 * Creates the hardened parent-side `postMessage` bridge for a single mounted widget iframe.
 *
 * Security invariants:
 * - Verifies `event.source === iframe.contentWindow && event.data?.channel === mountNonce`
 *   before handling ANY message.
 * - Rejects `supabots.send()` immediately when `channelId` is absent (never falls back to
 *   `originChannelId`), enforces 64 KiB payload cap, rate limit, and `batchId` deduplication.
 * - Deduplicates and throttles runtime/CSP error forwarding to `POST /api/artifacts/:id/errors`.
 */
export function createWidgetBridge(deps: WidgetBridgeDeps): WidgetBridgeHandle {
  const nowMs = deps.nowMs ?? (() => Date.now());
  const api: WidgetBridgeApi = {
    defineCollection: deps.api?.defineCollection ?? defineArtifactCollection,
    listRecords: deps.api?.listRecords ?? listArtifactRecords,
    insertRecord: deps.api?.insertRecord ?? insertArtifactRecord,
    updateRecord: deps.api?.updateRecord ?? updateArtifactRecord,
    deleteRecord: deps.api?.deleteRecord ?? deleteArtifactRecord,
    reportError: deps.api?.reportError ?? reportArtifactError,
  };

  const recentSendTimestamps: number[] = [];
  const inFlightSendBatchIds = new Set<string>();
  const seenSendBatchIds = new Set<string>();
  const recentErrors = new Map<string, number>();
  let totalErrorsReported = 0;
  let disposed = false;

  const postToIframe = (payload: Record<string, unknown>) => {
    if (disposed) return;
    const target = deps.getTargetWindow();
    if (!target) return;
    try {
      target.postMessage({ channel: deps.mountNonce, ...payload }, "*");
    } catch {
      // Frame detached or navigated away.
    }
  };

  const replyOk = (requestId: string, result: unknown) => {
    postToIframe({
      type: "supabots.rpc.result",
      requestId,
      ok: true,
      result,
    });
  };

  const replyErr = (
    requestId: string,
    error: string,
    extra?: { code?: string; current?: unknown },
  ) => {
    postToIframe({
      type: "supabots.rpc.result",
      requestId,
      ok: false,
      error,
      ...(extra?.code ? { code: extra.code } : {}),
      ...(extra && "current" in extra ? { current: extra.current } : {}),
    });
  };

  const pushState = (state: Record<string, unknown>, revision: number) => {
    postToIframe({
      type: "supabots.state.update",
      state,
      revision,
    });
  };

  const pushDbEvent = (collection: string, event: ArtifactDbBridgeEvent) => {
    postToIframe({
      type: "supabots.db.event",
      collection,
      event,
    });
  };

  const handleErrorReport = async (rawError: unknown) => {
    if (!isPlainRecord(rawError)) return;
    const message =
      typeof rawError.message === "string" && rawError.message.trim()
        ? rawError.message.trim().slice(0, 2000)
        : "Unknown widget error";
    const line =
      typeof rawError.line === "number" && Number.isFinite(rawError.line)
        ? rawError.line
        : null;
    const col =
      typeof rawError.col === "number" && Number.isFinite(rawError.col)
        ? rawError.col
        : null;
    const source =
      typeof rawError.source === "string" && rawError.source.trim()
        ? rawError.source.trim().slice(0, 256)
        : null;
    const stack =
      typeof rawError.stack === "string" && rawError.stack.trim()
        ? rawError.stack.trim().slice(0, 4000)
        : null;

    deps.onRuntimeError?.(message);

    if (totalErrorsReported >= MAX_ERROR_REPORTS_PER_MOUNT) return;
    const now = nowMs();
    const dedupeKey = `${message}|${line ?? ""}|${col ?? ""}|${source ?? ""}`;
    const lastAt = recentErrors.get(dedupeKey);
    if (lastAt !== undefined && now - lastAt < ERROR_DEDUPE_WINDOW_MS) {
      return;
    }
    recentErrors.set(dedupeKey, now);
    totalErrorsReported += 1;

    try {
      await api.reportError(deps.artifactId, {
        message,
        line,
        col,
        source,
        ...(stack ? { stack } : {}),
      });
    } catch {
      // Never cascade error-report failures back into the iframe.
    }
  };

  const handleMessageEvent = async (event: {
    source: unknown;
    data: unknown;
  }): Promise<boolean> => {
    if (disposed) {
      return false;
    }
    const targetWindow = deps.getTargetWindow();
    // Strict source & per-mount nonce verification before processing ANY message.
    if (!targetWindow || event.source !== targetWindow) {
      return false;
    }
    if (!isPlainRecord(event.data)) {
      return false;
    }
    if (event.data.channel !== deps.mountNonce) {
      return false;
    }

    const type = event.data.type;
    if (typeof type !== "string") {
      return false;
    }

    if (type === "supabots.ready") {
      const version =
        typeof event.data.version === "number" ? event.data.version : 1;
      deps.onReady?.({ artifactId: deps.artifactId, version });
      const current = deps.sync.getState();
      pushState(current.state, current.revision);
      return true;
    }

    if (type === "supabots.error") {
      await handleErrorReport(event.data.error);
      return true;
    }

    if (type === "supabots.resize") {
      const rawHeight = event.data.height;
      if (typeof rawHeight === "number" && Number.isFinite(rawHeight)) {
        const clamped = Math.min(
          MAX_RESIZE_HEIGHT,
          Math.max(MIN_RESIZE_HEIGHT, Math.ceil(rawHeight)),
        );
        deps.onResize?.(clamped);
      }
      return true;
    }

    const requestId =
      typeof event.data.requestId === "string" ? event.data.requestId : null;
    if (!requestId) {
      return false;
    }

    try {
      switch (type) {
        case "supabots.state.get": {
          replyOk(requestId, deps.sync.getState());
          return true;
        }

        case "supabots.state.set": {
          const nextState = isPlainRecord(event.data.state)
            ? event.data.state
            : isPlainRecord(event.data.patch)
              ? event.data.patch
              : null;
          if (!nextState) {
            replyErr(requestId, "State value must be a JSON object.", {
              code: "VALIDATION_ERROR",
            });
            return true;
          }
          const batchId =
            typeof event.data.batchId === "string"
              ? event.data.batchId
              : undefined;
          const result = await deps.sync.patchState(nextState, batchId);
          replyOk(requestId, result);
          return true;
        }

        case "supabots.state.patch": {
          if (!isPlainRecord(event.data.patch)) {
            replyErr(requestId, "State patch must be a JSON object.", {
              code: "VALIDATION_ERROR",
            });
            return true;
          }
          const batchId =
            typeof event.data.batchId === "string"
              ? event.data.batchId
              : undefined;
          const result = await deps.sync.patchState(event.data.patch, batchId);
          replyOk(requestId, result);
          return true;
        }

        case "supabots.db.defineCollection": {
          const name =
            typeof event.data.name === "string" ? event.data.name : "";
          const label =
            typeof event.data.label === "string" ? event.data.label : "";
          const schema = isPlainRecord(event.data.schema)
            ? event.data.schema
            : {};
          const collection = await api.defineCollection(deps.artifactId, {
            name,
            label,
            schema,
          });
          replyOk(requestId, collection);
          return true;
        }

        case "supabots.db.list": {
          const collection =
            typeof event.data.collection === "string"
              ? event.data.collection
              : "";
          const rawOpts = isPlainRecord(event.data.options)
            ? event.data.options
            : {};
          const listOptions: ListArtifactRecordsOptions = {
            ...(isPlainRecord(rawOpts.filter)
              ? { filter: rawOpts.filter }
              : {}),
            ...(typeof rawOpts.sort === "string" ? { sort: rawOpts.sort } : {}),
            ...(rawOpts.order === "asc" || rawOpts.order === "desc"
              ? { order: rawOpts.order }
              : {}),
            ...(typeof rawOpts.limit === "number"
              ? { limit: rawOpts.limit }
              : {}),
            ...(typeof rawOpts.cursor === "string"
              ? { cursor: rawOpts.cursor }
              : {}),
          };
          const result = await api.listRecords(
            deps.artifactId,
            collection,
            listOptions,
          );
          replyOk(requestId, result);
          return true;
        }

        case "supabots.db.insert": {
          const collection =
            typeof event.data.collection === "string"
              ? event.data.collection
              : "";
          if (!isPlainRecord(event.data.data)) {
            replyErr(requestId, "Record data must be a JSON object.", {
              code: "VALIDATION_ERROR",
            });
            return true;
          }
          const record = await api.insertRecord(deps.artifactId, collection, {
            data: event.data.data,
          });
          replyOk(requestId, record);
          return true;
        }

        case "supabots.db.update": {
          const collection =
            typeof event.data.collection === "string"
              ? event.data.collection
              : "";
          const recordId =
            typeof event.data.recordId === "string" ? event.data.recordId : "";
          const baseRevision = event.data.baseRevision;
          if (!isPlainRecord(event.data.data)) {
            replyErr(requestId, "Record data must be a JSON object.", {
              code: "VALIDATION_ERROR",
            });
            return true;
          }
          if (
            typeof baseRevision !== "number" ||
            !Number.isInteger(baseRevision) ||
            baseRevision < 1
          ) {
            replyErr(
              requestId,
              "baseRevision must be a positive integer for db.update().",
              { code: "VALIDATION_ERROR" },
            );
            return true;
          }
          const record = await api.updateRecord(
            deps.artifactId,
            collection,
            recordId,
            {
              data: event.data.data,
              baseRevision,
              merge: Boolean(event.data.merge),
            },
          );
          replyOk(requestId, record);
          return true;
        }

        case "supabots.db.delete": {
          const collection =
            typeof event.data.collection === "string"
              ? event.data.collection
              : "";
          const recordId =
            typeof event.data.recordId === "string" ? event.data.recordId : "";
          const result = await api.deleteRecord(
            deps.artifactId,
            collection,
            recordId,
          );
          replyOk(requestId, result);
          return true;
        }

        case "supabots.send": {
          // Security: strictly bound to caller's currently open channel; never falls back to originChannelId.
          const openChannelId =
            typeof deps.channelId === "string" && deps.channelId.trim()
              ? deps.channelId.trim()
              : null;
          if (!openChannelId || !deps.sendToChannel) {
            replyErr(requestId, SEND_OUTSIDE_CHANNEL_ERROR, {
              code: "NO_OPEN_CHANNEL",
            });
            return true;
          }

          const batchId =
            typeof event.data.batchId === "string" && event.data.batchId.trim()
              ? event.data.batchId.trim()
              : `send-${nowMs().toString(36)}`;
          if (seenSendBatchIds.has(batchId)) {
            replyOk(requestId, {
              sent: true,
              deduplicated: true,
              channelId: openChannelId,
              batchId,
            });
            return true;
          }
          if (inFlightSendBatchIds.has(batchId)) {
            replyErr(
              requestId,
              "A send with this batchId is already in flight.",
              { code: "DUPLICATE_IN_FLIGHT" },
            );
            return true;
          }

          let formatted: string;
          let serializedBytes: number;
          try {
            const prepared = formatArtifactSendMessage({
              artifactId: deps.artifactId,
              title: deps.title,
              payload: event.data.payload,
            });
            formatted = prepared.formatted;
            serializedBytes = prepared.serializedBytes;
          } catch (err) {
            replyErr(
              requestId,
              err instanceof Error
                ? err.message
                : "supabots.send() payload must be JSON-serializable.",
              { code: "VALIDATION_ERROR" },
            );
            return true;
          }

          if (serializedBytes > MAX_SEND_PAYLOAD_BYTES) {
            replyErr(
              requestId,
              `supabots.send() payload exceeds the ${MAX_SEND_PAYLOAD_BYTES} byte limit.`,
              { code: "PAYLOAD_TOO_LARGE" },
            );
            return true;
          }

          const now = nowMs();
          while (
            recentSendTimestamps.length > 0 &&
            now - (recentSendTimestamps[0] ?? 0) >= SEND_WINDOW_MS
          ) {
            recentSendTimestamps.shift();
          }
          if (recentSendTimestamps.length >= MAX_SENDS_PER_MINUTE) {
            replyErr(
              requestId,
              "Too many messages sent from this widget. Please wait a moment.",
              { code: "RATE_LIMITED" },
            );
            return true;
          }

          inFlightSendBatchIds.add(batchId);
          try {
            await deps.sendToChannel(openChannelId, formatted, {
              artifactId: deps.artifactId,
              batchId,
              payload: event.data.payload,
            });
            recentSendTimestamps.push(now);
            seenSendBatchIds.add(batchId);
            if (seenSendBatchIds.size > MAX_SEEN_SEND_BATCHES) {
              const oldest = seenSendBatchIds.values().next().value;
              if (oldest !== undefined) seenSendBatchIds.delete(oldest);
            }
          } finally {
            inFlightSendBatchIds.delete(batchId);
          }

          replyOk(requestId, {
            sent: true,
            deduplicated: false,
            channelId: openChannelId,
            batchId,
          });
          return true;
        }

        default: {
          replyErr(requestId, `Unsupported supabots method: ${type}`, {
            code: "UNSUPPORTED_METHOD",
          });
          return true;
        }
      }
    } catch (err) {
      const formatted = formatRpcError(err);
      replyErr(requestId, formatted.error, {
        ...(formatted.code ? { code: formatted.code } : {}),
        ...("current" in formatted ? { current: formatted.current } : {}),
      });
      return true;
    }
  };

  return {
    handleMessageEvent,
    pushState,
    pushDbEvent,
    dispose() {
      disposed = true;
    },
    isDisposed() {
      return disposed;
    },
  };
}
