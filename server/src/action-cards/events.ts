import type {
  ActionCard,
  AwaySummaryCounts,
} from "@openbot/shared/action-card";

export const MAX_ACTION_CARD_SUBSCRIBERS = 32;

export class ActionCardSubscriberLimitError extends Error {
  constructor(ownerUserId: string) {
    super(
      `Action board for ${ownerUserId} reached the maximum of ${MAX_ACTION_CARD_SUBSCRIBERS} live subscribers.`,
    );
    this.name = "ActionCardSubscriberLimitError";
  }
}

export type ActionCardEvent =
  | {
      type: "card.connected";
      summary: AwaySummaryCounts;
    }
  | {
      type: "card.created";
      card: ActionCard;
    }
  | {
      type: "card.updated";
      card: ActionCard;
    }
  | {
      type: "card.resolved";
      card: ActionCard;
    }
  | {
      type: "card.deleted";
      cardId: string;
    }
  | {
      type: "card.steer.start";
      cardId: string;
      steerId: string;
      prompt: string;
    }
  | {
      type: "card.steer.delta";
      cardId: string;
      steerId: string;
      delta: string;
    }
  | {
      type: "card.steer.done";
      cardId: string;
      steerId: string;
      text: string;
      error?: string;
    };

export type ActionCardEventListener = (event: ActionCardEvent) => void;

export type ActionCardEventHub = {
  subscribe: (
    ownerUserId: string,
    listener: ActionCardEventListener,
  ) => () => void;
  publish: (ownerUserId: string, event: ActionCardEvent) => void;
  subscriberCount: (ownerUserId: string) => number;
};

export function createActionCardEventHub(
  maxSubscribers = MAX_ACTION_CARD_SUBSCRIBERS,
): ActionCardEventHub {
  const subscribers = new Map<string, Set<ActionCardEventListener>>();

  return {
    subscribe(ownerUserId, listener) {
      let bucket = subscribers.get(ownerUserId);
      if (!bucket) {
        bucket = new Set();
        subscribers.set(ownerUserId, bucket);
      }
      if (bucket.size >= maxSubscribers) {
        throw new ActionCardSubscriberLimitError(ownerUserId);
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

    publish(ownerUserId, event) {
      const bucket = subscribers.get(ownerUserId);
      if (!bucket || bucket.size === 0) return;
      for (const listener of [...bucket]) {
        try {
          listener(event);
        } catch {
          // Isolate one failing subscriber from every other subscriber for this owner.
        }
      }
    },

    subscriberCount(ownerUserId) {
      return subscribers.get(ownerUserId)?.size ?? 0;
    },
  };
}
