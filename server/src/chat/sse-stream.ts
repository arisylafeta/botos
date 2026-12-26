import { sanitizeRunError } from "@openbot/shared/run-error";
import type { StreamBus } from "./stream-bus";
import type { ChatStreamChunk } from "./types";

const encoder = new TextEncoder();

export const UI_MESSAGE_STREAM_HEADERS: Readonly<Record<string, string>> = {
  "content-type": "text/event-stream",
  "cache-control": "no-cache",
  connection: "keep-alive",
  "x-vercel-ai-ui-message-stream": "v1",
  "x-accel-buffering": "no",
};

export const SSE_DONE_FRAME = encoder.encode("data: [DONE]\n\n");
export const SSE_PING_FRAME = encoder.encode(": ping\n\n");

export function encodeSseData(chunk: unknown): Uint8Array {
  return encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`);
}

function mergeHeaders(extra?: HeadersInit): Headers {
  const headers = new Headers(UI_MESSAGE_STREAM_HEADERS);
  if (extra) {
    for (const [key, value] of new Headers(extra).entries()) {
      headers.set(key, value);
    }
  }
  return headers;
}

function toAsyncIterator<T>(source: ReadableStream<T> | AsyncIterable<T>): {
  next: () => Promise<IteratorResult<T, unknown>>;
  cancel: (reason?: unknown) => Promise<void>;
} {
  if ("getReader" in source && typeof source.getReader === "function") {
    const reader = source.getReader();
    return {
      next: async () => {
        const res = await reader.read();
        return res.done
          ? { done: true, value: undefined }
          : { done: false, value: res.value };
      },
      cancel: async (reason) => {
        await reader.cancel(reason).catch(() => {});
      },
    };
  }
  const iter = (source as AsyncIterable<T>)[Symbol.asyncIterator]();
  return {
    next: () => iter.next(),
    cancel: async () => {
      await iter.return?.().catch(() => {});
    },
  };
}

export interface UiMessageSseOptions {
  status?: number;
  statusText?: string;
  headers?: HeadersInit;
  signal?: AbortSignal;
  keepaliveMs?: number;
  onClose?: () => void;
}

export function createUiMessageSseResponse(
  chunks: AsyncIterable<ChatStreamChunk> | ReadableStream<ChatStreamChunk>,
  options?: UiMessageSseOptions,
): Response {
  const source = toAsyncIterator(chunks);
  const signal = options?.signal;
  const keepaliveMs = options?.keepaliveMs;
  const onClose = options?.onClose;
  let closed = false;
  let pingTimer: ReturnType<typeof setInterval> | undefined;
  let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearInterval(pingTimer);
    signal?.removeEventListener("abort", onAbort);
    onClose?.();
  };

  const onAbort = () => {
    cleanup();
    void source.cancel("aborted");
    try {
      controllerRef?.close();
    } catch {}
    controllerRef = null;
  };

  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controllerRef = controller;
      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener("abort", onAbort, { once: true });
      if (keepaliveMs && keepaliveMs > 0) {
        pingTimer = setInterval(() => {
          if (closed) return;
          try {
            controller.enqueue(SSE_PING_FRAME);
          } catch {
            onAbort();
          }
        }, keepaliveMs);
      }
    },
    async pull(controller) {
      if (closed) return;
      try {
        const next = await source.next();
        if (closed) return;
        if (next.done) {
          controller.enqueue(SSE_DONE_FRAME);
          cleanup();
          controller.close();
          controllerRef = null;
          return;
        }
        controller.enqueue(encodeSseData(next.value));
      } catch (error) {
        if (closed) return;
        const raw =
          error instanceof Error ? error.message : "Stream execution failed.";
        const errorText = sanitizeRunError(raw);
        try {
          controller.enqueue(encodeSseData({ type: "error", errorText }));
          controller.enqueue(SSE_DONE_FRAME);
        } catch {}
        cleanup();
        try {
          controller.close();
        } catch {}
        controllerRef = null;
      }
    },
    async cancel(reason) {
      cleanup();
      controllerRef = null;
      await source.cancel(reason);
    },
  });

  return new Response(body, {
    status: options?.status ?? 200,
    statusText: options?.statusText,
    headers: mergeHeaders(options?.headers),
  });
}

export function createSseReplayResponse(
  streamBus: StreamBus,
  threadId: string,
  keepaliveMs: number,
  signal: AbortSignal,
  onClose?: () => void,
): Response | null {
  let closed = false;
  let pingTimer: ReturnType<typeof setInterval> | undefined;
  let unsubscribe = () => {};
  let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null;
  const queued: Uint8Array[] = [];

  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearInterval(pingTimer);
    signal.removeEventListener("abort", cleanup);
    unsubscribe();
    onClose?.();
    try {
      controllerRef?.close();
    } catch {}
    controllerRef = null;
  };

  const enqueueFrame = (frame: Uint8Array) => {
    if (closed) return;
    if (!controllerRef) {
      queued.push(frame);
      return;
    }
    try {
      controllerRef.enqueue(frame);
    } catch {
      cleanup();
    }
  };

  const subscription = streamBus.subscribeWithReplay(
    threadId,
    (envelope) => {
      enqueueFrame(encodeSseData(envelope.chunk));
    },
    () => {
      enqueueFrame(SSE_DONE_FRAME);
      cleanup();
    },
  );

  if (!subscription) return null;
  unsubscribe = subscription.unsubscribe;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controllerRef = controller;
      if (subscription.truncated) {
        enqueueFrame(
          encodeSseData({ type: "data-truncated", data: { refetch: true } }),
        );
      }
      for (const frame of queued.splice(0)) {
        if (closed) return;
        try {
          controller.enqueue(frame);
        } catch {
          cleanup();
          return;
        }
      }
      if (closed || signal.aborted) {
        cleanup();
        return;
      }
      pingTimer = setInterval(() => {
        if (closed) return;
        try {
          controller.enqueue(SSE_PING_FRAME);
        } catch {
          cleanup();
        }
      }, keepaliveMs);
      signal.addEventListener("abort", cleanup, { once: true });
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: mergeHeaders({ "cache-control": "no-store" }),
  });
}
