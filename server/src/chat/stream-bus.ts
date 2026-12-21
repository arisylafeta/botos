import type { ChatStreamChunk, TerminalRunStatus } from "./types";

export const DEFAULT_MAX_CHUNKS = 4096;
export const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
export const DEFAULT_MAX_SUBSCRIBERS = 32;

export type StreamEnvelope = {
  seq: number;
  runId: string;
  chunk: ChatStreamChunk;
};

export type StreamSubscription = {
  runId: string;
  truncated: boolean;
  nextSeq: number;
  unsubscribe: () => void;
};

/**
 * 4-method resumable stream bus interface.
 * Default implementation is `InMemoryRunHub`; multi-node deployments can plug in Redis.
 */
export interface StreamBus {
  publish(threadId: string, runId: string, chunk: ChatStreamChunk): void;
  subscribeWithReplay(
    threadId: string,
    onChunk: (envelope: StreamEnvelope) => void,
    onEnd?: (status: TerminalRunStatus) => void,
  ): StreamSubscription | null;
  cancel(threadId: string, runId: string, reason?: string): boolean;
  finish(
    threadId: string,
    runId: string,
    terminalStatus: TerminalRunStatus,
  ): boolean;
}

export class SubscriberLimitError extends Error {
  constructor(threadId: string, limit: number) {
    super(`Thread ${threadId} reached the maximum of ${limit} subscribers.`);
    this.name = "SubscriberLimitError";
  }
}

type Subscriber = {
  onChunk: (envelope: StreamEnvelope) => void;
  onEnd?: (status: TerminalRunStatus) => void;
};

type BufferedEntry = {
  envelope: StreamEnvelope;
  bytes: number;
};

type ActiveRunState = {
  threadId: string;
  runId: string;
  controller: AbortController;
  nextSeq: number;
  buffer: BufferedEntry[];
  bufferedBytes: number;
  truncated: boolean;
  subscribers: Set<Subscriber>;
  finished: boolean;
};

export type InMemoryRunHubOptions = {
  maxChunks?: number;
  maxBytes?: number;
  maxSubscribers?: number;
};

const encoder = new TextEncoder();

function estimateChunkBytes(chunk: ChatStreamChunk): number {
  try {
    return encoder.encode(JSON.stringify(chunk)).byteLength;
  } catch {
    return 1024;
  }
}

/**
 * In-memory single-process `StreamBus` with atomic replay-and-subscribe,
 * bounded ring buffer (chunks + bytes), subscriber cap, and `runId`-fenced cancel/finish.
 */
export class InMemoryRunHub implements StreamBus {
  private readonly active = new Map<string, ActiveRunState>();
  private readonly maxChunks: number;
  private readonly maxBytes: number;
  private readonly maxSubscribers: number;

  constructor(options: InMemoryRunHubOptions = {}) {
    this.maxChunks = options.maxChunks ?? DEFAULT_MAX_CHUNKS;
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
    this.maxSubscribers = options.maxSubscribers ?? DEFAULT_MAX_SUBSCRIBERS;
  }

  /** Register an active run and its abort controller before publishing chunks. */
  registerRun(
    threadId: string,
    runId: string,
    controller: AbortController = new AbortController(),
  ): AbortController {
    this.active.set(threadId, {
      threadId,
      runId,
      controller,
      nextSeq: 1,
      buffer: [],
      bufferedBytes: 0,
      truncated: false,
      subscribers: new Set(),
      finished: false,
    });
    return controller;
  }

  getActiveRunId(threadId: string): string | null {
    const run = this.active.get(threadId);
    return run && !run.finished ? run.runId : null;
  }

  isRunActive(threadId: string, runId: string): boolean {
    const run = this.active.get(threadId);
    return Boolean(run && !run.finished && run.runId === runId);
  }

  publish(threadId: string, runId: string, chunk: ChatStreamChunk): void {
    const run = this.active.get(threadId);
    if (!run || run.finished || run.runId !== runId) return;

    const envelope: StreamEnvelope = {
      seq: run.nextSeq,
      runId,
      chunk,
    };
    run.nextSeq += 1;

    const bytes = estimateChunkBytes(chunk);
    if (bytes > this.maxBytes) {
      // Single oversized chunk: drop older buffer entries and mark truncated
      // so late joiners fall back cleanly to GET /messages.
      run.buffer.length = 0;
      run.bufferedBytes = 0;
      run.truncated = true;
    } else {
      while (
        run.buffer.length > 0 &&
        (run.buffer.length >= this.maxChunks ||
          run.bufferedBytes + bytes > this.maxBytes)
      ) {
        const dropped = run.buffer.shift();
        if (dropped) run.bufferedBytes -= dropped.bytes;
        run.truncated = true;
      }
      run.buffer.push({ envelope, bytes });
      run.bufferedBytes += bytes;
    }

    for (const subscriber of [...run.subscribers]) {
      try {
        subscriber.onChunk(envelope);
      } catch {
        run.subscribers.delete(subscriber);
      }
    }
  }

  /**
   * Atomically replays buffered chunks and subscribes to live chunks with zero gap or duplicate.
   * Returns `null` when the thread has no active run.
   */
  subscribeWithReplay(
    threadId: string,
    onChunk: (envelope: StreamEnvelope) => void,
    onEnd?: (status: TerminalRunStatus) => void,
  ): StreamSubscription | null {
    const run = this.active.get(threadId);
    if (!run || run.finished) return null;

    if (run.subscribers.size >= this.maxSubscribers) {
      throw new SubscriberLimitError(threadId, this.maxSubscribers);
    }

    let unsubscribed = false;
    const subscriber: Subscriber = { onChunk, onEnd };
    const snapshot = run.buffer.slice();
    const truncated = run.truncated;
    const nextSeq = run.nextSeq;

    // Replay synchronously before registering so a re-entrant publish inside `onChunk`
    // cannot be delivered twice and no async turn can interleave between replay and subscribe.
    for (const entry of snapshot) {
      if (unsubscribed) break;
      onChunk(entry.envelope);
    }

    const unsubscribe = () => {
      unsubscribed = true;
      run.subscribers.delete(subscriber);
    };

    if (!unsubscribed && !run.finished && this.active.get(threadId) === run) {
      run.subscribers.add(subscriber);
    }

    return {
      runId: run.runId,
      truncated,
      nextSeq,
      unsubscribe,
    };
  }

  cancel(threadId: string, runId: string, reason = "Run stopped."): boolean {
    const run = this.active.get(threadId);
    if (!run || run.finished || run.runId !== runId) return false;
    if (!run.controller.signal.aborted) {
      run.controller.abort(new Error(reason));
    }
    return true;
  }

  finish(
    threadId: string,
    runId: string,
    terminalStatus: TerminalRunStatus,
  ): boolean {
    const run = this.active.get(threadId);
    if (!run || run.finished || run.runId !== runId) return false;

    run.finished = true;
    const subscribers = [...run.subscribers];
    run.subscribers.clear();
    this.active.delete(threadId);

    for (const subscriber of subscribers) {
      try {
        subscriber.onEnd?.(terminalStatus);
      } catch {
        // Ignore downstream teardown failures so all subscribers are notified.
      }
    }
    return true;
  }
}

export function isInMemoryRunHub(bus: StreamBus): bus is InMemoryRunHub {
  return (
    typeof (bus as Partial<InMemoryRunHub>).registerRun === "function" &&
    typeof (bus as Partial<InMemoryRunHub>).isRunActive === "function"
  );
}
