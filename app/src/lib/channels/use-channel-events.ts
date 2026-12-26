import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import { nudgeMoment } from "@/lib/notices";
import {
  isBotReply,
  noticeChannelEvent,
} from "@/lib/notifications/reply-notice";
import { apiSocketPath, socketUrl as buildSocketUrl } from "@/lib/socket-url";
import { taskKeys } from "@/lib/tasks/queries";
import {
  applyChannelWork,
  applyToRoster,
  isResync,
  parseChannelSocketMessage,
  readTasksOfConversation,
  refreshTaskCards,
} from "./channel-event-patch";
import { type AgentChannel, channelKeys } from "./queries";

export {
  applyChannelEvent,
  applyChannelWork,
  applyToRoster,
  botLineOf,
  isChannelSocketMessage,
  isResync,
  parseChannelSocketMessage,
  refreshTaskCards,
} from "./channel-event-patch";
export type {
  ChannelActivityEvent,
  ChannelResyncEvent,
  ChannelSocketMessage,
} from "./event-types";

/**
 * Keep the roster live.
 *
 * The query remains the source of truth; socket events only patch its cache. Reconnects refetch the
 * list to recover events missed while disconnected.
 *
 * Two connections can drop and only one is this one. `onopen` covers this socket. The other is the
 * server's subscription to Postgres, which stays invisible here — so the server sends a resync when
 * it comes back, answered with the same refetch.
 */

const FIRST_RETRY_MS = 500;
const MAX_RETRY_MS = 30_000;

function socketUrl() {
  return buildSocketUrl(apiSocketPath("/conversation-events"));
}

export type ChannelWakeupEvent = {
  channelId: string;
  busy?: boolean;
  lastMessageAt?: string | null;
};

type WakeupListener = (event: ChannelWakeupEvent) => void;
const wakeupListeners = new Map<string, Set<WakeupListener>>();

/**
 * Subscribe an active conversation view (`useChannelChat`) to live `CHANNEL_ACTIVITY_TOPIC`
 * notifications for a specific `channelId`.
 */
export function subscribeChannelActivity(
  channelId: string,
  listener: WakeupListener,
): () => void {
  let listeners = wakeupListeners.get(channelId);
  if (!listeners) {
    listeners = new Set();
    wakeupListeners.set(channelId, listeners);
  }
  listeners.add(listener);
  return () => {
    const current = wakeupListeners.get(channelId);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) wakeupListeners.delete(channelId);
  };
}

export function emitChannelActivity(event: ChannelWakeupEvent): void {
  const listeners = wakeupListeners.get(event.channelId);
  if (!listeners) return;
  for (const listener of listeners) {
    listener(event);
  }
}

export function useChannelEvents() {
  const queryClient = useQueryClient();
  const router = useRouter();

  useEffect(() => {
    let socket: WebSocket | undefined;
    let retryTimer: number | undefined;
    let retryDelay = FIRST_RETRY_MS;
    let stopped = false;

    const connect = () => {
      if (stopped) return;
      socket = new WebSocket(socketUrl());

      socket.onopen = () => {
        retryDelay = FIRST_RETRY_MS;
        // Recover events missed while the socket was disconnected.
        void queryClient.invalidateQueries({ queryKey: channelKeys.list() });
        void queryClient.invalidateQueries({ queryKey: channelKeys.details() });
      };

      socket.onmessage = (message) => {
        const parsed = parseChannelSocketMessage(message.data);
        if (!parsed) return;

        // Refetch rather than patch: there is no delta to apply. Checked before anything reads
        // `channelId`, because this message has none.
        if (isResync(parsed)) {
          void queryClient.invalidateQueries({ queryKey: channelKeys.list() });
          void queryClient.invalidateQueries({
            queryKey: channelKeys.details(),
          });
          return;
        }

        const activity = parsed;
        if (activity.busy !== undefined || activity.lastMessageAt !== null) {
          emitChannelActivity({
            channelId: activity.channelId,
            ...(activity.busy !== undefined ? { busy: activity.busy } : {}),
            ...(activity.lastMessageAt !== undefined
              ? { lastMessageAt: activity.lastMessageAt }
              : {}),
          });
        }
        // A group conversation's shared transcript moves with the same events; refetch it if open.
        void queryClient.invalidateQueries({
          queryKey: ["groups", activity.channelId],
        });

        applyToRoster(queryClient, activity);

        // A Bot's reply, while OpenBot is out of sight: the notice, when the person allowed them.
        noticeChannelEvent(activity, queryClient, (channelId) => {
          void router.navigate({
            to: "/channel/$channelId",
            params: { channelId },
          });
        });

        refreshTaskCards(queryClient, activity);

        /*
         * A turn ended, or a Bot said something: a routine's run or a long task may just have
         * finished, which is a win a nudge may follow.
         */
        if (activity.busy === false || isBotReply(activity))
          nudgeMoment(queryClient, { afterMs: 1500 });

        if (activity.work !== undefined) {
          queryClient.setQueryData(
            channelKeys.detail(activity.channelId),
            (channel: AgentChannel | undefined) =>
              applyChannelWork(channel, activity),
          );
        }

        /*
         * What a conversation waits on moved with no turn starting or ending: a task it started
         * reported back, or the person told one something in its thread.
         */
        if (activity.work !== undefined && activity.busy === undefined) {
          readTasksOfConversation(queryClient, activity.channelId);
          // The lists (the Bots page, the sidebar's count) finish any read under way first.
          void queryClient.invalidateQueries(
            {
              queryKey: taskKeys.all,
              predicate: (query) => query.queryKey[1] !== "one",
            },
            { cancelRefetch: false },
          );
        }

        /*
         * A tab looking at the channel somebody just deleted in another tab.
         */
        if (activity.deleted) {
          const { pathname } = router.state.location;
          if (
            pathname === `/channel/${activity.channelId}` ||
            pathname === `/group/${activity.channelId}`
          ) {
            void router.navigate({ to: "/" });
          }
        }
      };

      // WebSocket needs explicit reconnect handling.
      socket.onclose = () => {
        if (stopped) return;
        retryTimer = window.setTimeout(connect, retryDelay);
        retryDelay = Math.min(retryDelay * 2, MAX_RETRY_MS);
      };
    };

    connect();

    return () => {
      stopped = true;
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
      // Cleared first: the close below must not schedule a reconnect for a screen that is gone.
      if (socket) socket.onclose = null;
      socket?.close();
    };
  }, [queryClient, router]);
}
