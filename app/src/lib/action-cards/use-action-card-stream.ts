import type {
  ActionCard,
  AwaySummaryCounts,
} from "@openbot/shared/action-card";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { type ActionCardListResponse, actionCardsStreamUrl } from "./api";
import {
  actionCardKeys,
  removeCardFromList,
  upsertCardInList,
} from "./queries";

export interface LiveSteerState {
  active: boolean;
  steerId?: string;
  prompt: string;
  text: string;
  error?: string;
}

type StreamEventPayload =
  | { type: "card.connected"; summary: AwaySummaryCounts }
  | { type: "card.created"; card: ActionCard }
  | { type: "card.updated"; card: ActionCard }
  | { type: "card.resolved"; card: ActionCard }
  | { type: "card.deleted"; cardId: string }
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

const SSE_EVENT_TYPES = [
  "card.connected",
  "card.created",
  "card.updated",
  "card.resolved",
  "card.deleted",
  "card.steer.start",
  "card.steer.delta",
  "card.steer.done",
] as const;

const MIN_RECONNECT_MS = 1_500;
const MAX_RECONNECT_MS = 20_000;

/**
 * Live owner-scoped SSE subscription for `/api/action-cards/stream`.
 * Keeps TanStack Query caches and per-card live rolling steer text synchronized in real time.
 */
export function useActionCardStream(enabled = true) {
  const queryClient = useQueryClient();
  const [liveSteers, setLiveSteers] = useState<Record<string, LiveSteerState>>(
    {},
  );
  const [connected, setConnected] = useState(false);
  const retryDelayRef = useRef(MIN_RECONNECT_MS);

  const setOptimisticSteer = useCallback((cardId: string, prompt: string) => {
    setLiveSteers((prev) => ({
      ...prev,
      [cardId]: {
        active: true,
        prompt,
        text: "",
      },
    }));
  }, []);

  const setSteerError = useCallback((cardId: string, error: string) => {
    setLiveSteers((prev) => ({
      ...prev,
      [cardId]: {
        active: false,
        prompt: prev[cardId]?.prompt ?? "",
        text: prev[cardId]?.text ?? "",
        error,
      },
    }));
  }, []);

  const clearSteer = useCallback((cardId: string) => {
    setLiveSteers((prev) => {
      if (!(cardId in prev)) return prev;
      const next = { ...prev };
      delete next[cardId];
      return next;
    });
  }, []);

  useEffect(() => {
    const EventSourceCtor =
      typeof window !== "undefined" ? window.EventSource : undefined;
    if (!enabled || !EventSourceCtor) return;

    let disposed = false;
    let source: InstanceType<typeof EventSourceCtor> | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const handleParsed = (payload: StreamEventPayload) => {
      switch (payload.type) {
        case "card.connected": {
          setConnected(true);
          retryDelayRef.current = MIN_RECONNECT_MS;
          queryClient.setQueriesData<ActionCardListResponse>(
            { queryKey: actionCardKeys.all },
            (prev) => (prev ? { ...prev, summary: payload.summary } : prev),
          );
          break;
        }
        case "card.created":
        case "card.updated":
        case "card.resolved": {
          queryClient.setQueriesData<ActionCardListResponse>(
            { queryKey: actionCardKeys.all },
            (prev) => upsertCardInList(prev, payload.card),
          );
          void queryClient.invalidateQueries({ queryKey: actionCardKeys.all });
          break;
        }
        case "card.deleted": {
          queryClient.setQueriesData<ActionCardListResponse>(
            { queryKey: actionCardKeys.all },
            (prev) => removeCardFromList(prev, payload.cardId),
          );
          setLiveSteers((prev) => {
            if (!(payload.cardId in prev)) return prev;
            const next = { ...prev };
            delete next[payload.cardId];
            return next;
          });
          void queryClient.invalidateQueries({ queryKey: actionCardKeys.all });
          break;
        }
        case "card.steer.start": {
          setLiveSteers((prev) => ({
            ...prev,
            [payload.cardId]: {
              active: true,
              steerId: payload.steerId,
              prompt: payload.prompt,
              text: "",
            },
          }));
          break;
        }
        case "card.steer.delta": {
          setLiveSteers((prev) => {
            const existing = prev[payload.cardId];
            return {
              ...prev,
              [payload.cardId]: {
                active: true,
                steerId: payload.steerId,
                prompt: existing?.prompt ?? "",
                text: `${existing?.text ?? ""}${payload.delta}`,
              },
            };
          });
          break;
        }
        case "card.steer.done": {
          setLiveSteers((prev) => {
            const existing = prev[payload.cardId];
            return {
              ...prev,
              [payload.cardId]: {
                active: false,
                steerId: payload.steerId,
                prompt: existing?.prompt ?? "",
                text: payload.text || existing?.text || "",
                error: payload.error,
              },
            };
          });
          void queryClient.invalidateQueries({ queryKey: actionCardKeys.all });
          break;
        }
      }
    };

    const connect = () => {
      if (disposed) return;
      const es = new EventSourceCtor(actionCardsStreamUrl(), {
        withCredentials: true,
      });
      source = es;

      const onEvent = (event: MessageEvent<string>) => {
        if (disposed) return;
        try {
          const parsed = JSON.parse(event.data) as StreamEventPayload;
          handleParsed(parsed);
        } catch {
          // Ignore malformed SSE frames.
        }
      };

      for (const type of SSE_EVENT_TYPES) {
        es.addEventListener(type, onEvent as EventListener);
      }

      es.onerror = () => {
        setConnected(false);
        es.close();
        if (source === es) source = null;
        if (disposed) return;
        const delay = retryDelayRef.current;
        retryDelayRef.current = Math.min(MAX_RECONNECT_MS, delay * 2);
        reconnectTimer = setTimeout(connect, delay);
      };
    };

    connect();

    return () => {
      disposed = true;
      setConnected(false);
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (source) {
        source.close();
        source = null;
      }
    };
  }, [enabled, queryClient]);

  return {
    connected,
    liveSteers,
    setOptimisticSteer,
    setSteerError,
    clearSteer,
  };
}
