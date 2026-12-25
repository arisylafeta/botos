import type {
  BackgroundAgentStatus,
  RunStatus,
  SessionStatus,
} from "@openbot/shared/background-agents";

export const MAX_BG_STREAM_SUBSCRIBERS = 32;

export class BgStreamSubscriberLimitError extends Error {
  constructor(ownerUserId: string) {
    super(
      `Background Agents event stream for ${ownerUserId} reached the maximum of ${MAX_BG_STREAM_SUBSCRIBERS} live subscribers.`,
    );
    this.name = "BgStreamSubscriberLimitError";
  }
}

export type BgStreamEvent =
  | { type: "connected"; ts: string }
  | {
      type: "session.updated";
      sessionId: string;
      backgroundAgentId: string;
      botId: string;
      status: SessionStatus;
      title: string;
      wakeupCount?: number;
      totalCostUsdMicros?: number;
      ts: string;
    }
  | {
      type: "run.updated";
      sessionId: string;
      runId: string;
      backgroundAgentId: string;
      status: RunStatus;
      costUsdMicros?: number;
      ts: string;
    }
  | {
      type: "message.appended";
      sessionId: string;
      runId: string | null;
      messageId: string;
      direction: string;
      kind: string;
      contentText: string;
      ts: string;
    }
  | {
      type: "progress";
      sessionId: string;
      runId: string | null;
      summary: string;
      step?: number;
      totalSteps?: number;
      percent?: number;
      ts: string;
    }
  | {
      type: "permission.requested";
      sessionId: string;
      runId: string;
      requestId: string;
      title: string;
      kind: string;
      command?: string;
      filePath?: string;
      actionCardId?: string | null;
      ts: string;
    }
  | {
      type: "permission.resolved";
      sessionId: string;
      runId: string | null;
      requestId: string;
      decision: string;
      tier: 0 | 2;
      ts: string;
    }
  | {
      type: "agent.status";
      backgroundAgentId: string;
      status: BackgroundAgentStatus;
      ts: string;
    };

export type BgStreamListener = (event: BgStreamEvent) => void;

export type BgStreamBus = {
  subscribe: (ownerUserId: string, listener: BgStreamListener) => () => void;
  publish: (ownerUserId: string, event: BgStreamEvent) => void;
  /** Debounced progress publisher so rapid token/step deltas do not flood SSE subscribers. */
  publishProgressDebounced: (
    ownerUserId: string,
    event: Extract<BgStreamEvent, { type: "progress" }>,
    debounceMs?: number,
  ) => void;
  subscriberCount: (ownerUserId: string) => number;
  dispose: () => void;
};

export function createBgStreamBus(
  maxSubscribers = MAX_BG_STREAM_SUBSCRIBERS,
): BgStreamBus {
  const subscribers = new Map<string, Set<BgStreamListener>>();
  const pendingProgress = new Map<
    string,
    {
      ownerUserId: string;
      event: Extract<BgStreamEvent, { type: "progress" }>;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  const publish = (ownerUserId: string, event: BgStreamEvent) => {
    const bucket = subscribers.get(ownerUserId);
    if (!bucket || bucket.size === 0) return;
    for (const listener of [...bucket]) {
      try {
        listener(event);
      } catch {
        // Isolate one failing subscriber from every other subscriber for this owner.
      }
    }
  };

  return {
    subscribe(ownerUserId, listener) {
      let bucket = subscribers.get(ownerUserId);
      if (!bucket) {
        bucket = new Set();
        subscribers.set(ownerUserId, bucket);
      }
      if (bucket.size >= maxSubscribers) {
        throw new BgStreamSubscriberLimitError(ownerUserId);
      }
      bucket.add(listener);
      return () => {
        const current = subscribers.get(ownerUserId);
        if (!current) return;
        current.delete(listener);
        if (current.size === 0) {
          subscribers.delete(ownerUserId);
        }
      };
    },

    publish,

    publishProgressDebounced(ownerUserId, event, debounceMs = 250) {
      const key = `${ownerUserId}:${event.sessionId}`;
      const existing = pendingProgress.get(key);
      if (existing) {
        existing.event = event;
        return;
      }
      const timer = setTimeout(() => {
        const entry = pendingProgress.get(key);
        pendingProgress.delete(key);
        if (entry) {
          publish(entry.ownerUserId, entry.event);
        }
      }, debounceMs);
      pendingProgress.set(key, { ownerUserId, event, timer });
    },

    subscriberCount(ownerUserId) {
      return subscribers.get(ownerUserId)?.size ?? 0;
    },

    dispose() {
      for (const entry of pendingProgress.values()) {
        clearTimeout(entry.timer);
      }
      pendingProgress.clear();
      subscribers.clear();
    },
  };
}
