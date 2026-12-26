/**
 * Pure keyed publish/subscribe event hub shared by streaming subsystems.
 *
 * Zero external dependencies; cleans up empty key buckets on unsubscribe and
 * isolates listener errors so one faulty consumer cannot disrupt fan-out.
 */

export interface KeyedEventHub<TEvent> {
  subscribe(key: string, listener: (event: TEvent) => void): () => void;
  publish(key: string, event: TEvent): void;
  subscriberCount(key: string): number;
}

export interface KeyedEventHubOptions {
  readonly maxSubscribersPerKey?: number;
  readonly onListenerError?: (error: unknown, key: string) => void;
}

export function createKeyedEventHub<TEvent>(
  opts: KeyedEventHubOptions = {},
): KeyedEventHub<TEvent> {
  const { maxSubscribersPerKey, onListenerError } = opts;
  if (
    maxSubscribersPerKey !== undefined &&
    (!Number.isInteger(maxSubscribersPerKey) || maxSubscribersPerKey < 1)
  ) {
    throw new RangeError("maxSubscribersPerKey must be a positive integer.");
  }

  const buckets = new Map<string, Set<(event: TEvent) => void>>();

  return {
    subscribe(key, listener) {
      let listeners = buckets.get(key);
      if (!listeners) {
        listeners = new Set();
        buckets.set(key, listeners);
      }
      if (
        maxSubscribersPerKey !== undefined &&
        !listeners.has(listener) &&
        listeners.size >= maxSubscribersPerKey
      ) {
        throw new RangeError(
          `Subscriber limit (${maxSubscribersPerKey}) reached for key "${key}".`,
        );
      }
      listeners.add(listener);

      let active = true;
      return () => {
        if (!active) return;
        active = false;
        const current = buckets.get(key);
        if (!current) return;
        current.delete(listener);
        if (current.size === 0) {
          buckets.delete(key);
        }
      };
    },

    publish(key, event) {
      const listeners = buckets.get(key);
      if (!listeners || listeners.size === 0) return;
      for (const listener of [...listeners]) {
        try {
          listener(event);
        } catch (error) {
          onListenerError?.(error, key);
        }
      }
    },

    subscriberCount(key) {
      return buckets.get(key)?.size ?? 0;
    },
  };
}
