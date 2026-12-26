import type {
  BackgroundAgentStatus,
  RunStatus,
  SessionStatus,
} from "@openbot/shared/background-agents";
import { createKeyedEventHub } from "../lib/event-hub";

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
  const makeHub = () =>
    createKeyedEventHub<BgStreamEvent>({
      maxSubscribersPerKey: maxSubscribers,
    });
  let hub = makeHub();
  const pendingProgress = new Map<
    string,
    {
      ownerUserId: string;
      event: Extract<BgStreamEvent, { type: "progress" }>;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  const publish = (ownerUserId: string, event: BgStreamEvent) => {
    hub.publish(ownerUserId, event);
  };

  return {
    subscribe(ownerUserId, listener) {
      if (hub.subscriberCount(ownerUserId) >= maxSubscribers) {
        throw new BgStreamSubscriberLimitError(ownerUserId);
      }
      try {
        return hub.subscribe(ownerUserId, listener);
      } catch (err) {
        if (err instanceof RangeError) {
          throw new BgStreamSubscriberLimitError(ownerUserId);
        }
        throw err;
      }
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
      return hub.subscriberCount(ownerUserId);
    },

    dispose() {
      for (const entry of pendingProgress.values()) {
        clearTimeout(entry.timer);
      }
      pendingProgress.clear();
      hub = makeHub();
    },
  };
}
