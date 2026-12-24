/**
 * In-memory channel presence tracker for active user streams/views.
 *
 * Tracks ref-counted active SSE/chat stream subscriptions per `(ownerUserId, channelId)`
 * so Action Cards know whether the user is actively viewing a channel (suppressing noisy
 * push notifications and redundant away-turn cards) vs. stepped away.
 */

export type ChannelPresenceTracker = {
  /** Mark a user as actively viewing `channelId`. Returns an idempotent cleanup function. */
  enterChannel(ownerUserId: string, channelId: string): () => void;
  /** True only when `ownerUserId` has at least one active live stream on `channelId`. */
  isUserViewingChannel(
    ownerUserId: string,
    channelId: string | null | undefined,
  ): boolean;
  /** Number of active view sessions for `channelId` across all users. */
  activeViewers(channelId: string): number;
};

export function createChannelPresenceTracker(): ChannelPresenceTracker {
  // Map<ownerUserId, Map<channelId, activeStreamCount>>
  const byUser = new Map<string, Map<string, number>>();

  return {
    enterChannel(ownerUserId, channelId) {
      const user = ownerUserId.trim();
      const channel = channelId.trim();
      if (!user || !channel) return () => {};

      let channels = byUser.get(user);
      if (!channels) {
        channels = new Map();
        byUser.set(user, channels);
      }
      channels.set(channel, (channels.get(channel) ?? 0) + 1);

      let left = false;
      return () => {
        if (left) return;
        left = true;
        const currentChannels = byUser.get(user);
        if (!currentChannels) return;
        const nextCount = (currentChannels.get(channel) ?? 0) - 1;
        if (nextCount <= 0) {
          currentChannels.delete(channel);
        } else {
          currentChannels.set(channel, nextCount);
        }
        if (currentChannels.size === 0) {
          byUser.delete(user);
        }
      };
    },

    isUserViewingChannel(ownerUserId, channelId) {
      if (!ownerUserId || !channelId) return false;
      const count = byUser.get(ownerUserId)?.get(channelId) ?? 0;
      return count > 0;
    },

    activeViewers(channelId) {
      if (!channelId) return 0;
      let total = 0;
      for (const channels of byUser.values()) {
        total += channels.get(channelId) ?? 0;
      }
      return total;
    },
  };
}
