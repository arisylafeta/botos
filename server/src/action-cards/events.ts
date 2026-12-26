import type {
  ActionCard,
  AwaySummaryCounts,
} from "@openbot/shared/action-card";
import { createKeyedEventHub } from "../lib/event-hub";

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
  const hub = createKeyedEventHub<ActionCardEvent>({
    maxSubscribersPerKey: maxSubscribers,
  });

  return {
    subscribe(ownerUserId, listener) {
      if (hub.subscriberCount(ownerUserId) >= maxSubscribers) {
        throw new ActionCardSubscriberLimitError(ownerUserId);
      }
      try {
        return hub.subscribe(ownerUserId, listener);
      } catch (error) {
        if (error instanceof RangeError) {
          throw new ActionCardSubscriberLimitError(ownerUserId);
        }
        throw error;
      }
    },

    publish(ownerUserId, event) {
      hub.publish(ownerUserId, event);
    },

    subscriberCount(ownerUserId) {
      return hub.subscriberCount(ownerUserId);
    },
  };
}
