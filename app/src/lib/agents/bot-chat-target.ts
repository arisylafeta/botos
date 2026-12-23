import type { ChannelSummary } from "@/lib/channels/queries";

export type BotChatTarget =
  | {
      to: "/channel/$channelId";
      params: { channelId: string };
      search: { settings: true };
    }
  | {
      to: "/channel/new";
      search: { agent: string; settings: true };
    };

function activityOf(channel: ChannelSummary): string {
  return channel.lastMessageAt ?? channel.createdAt;
}

function isDirectChannel(channel: ChannelSummary): boolean {
  return channel.agentIds.length === 1 && !channel.task;
}

/**
 * Resolves a Bot id to its in-chat destination with the Bot sidebar open.
 * Uses the Bot's most recent active direct channel when one exists, otherwise opens
 * `/channel/new?agent=<agentId>&settings=true`.
 */
export function resolveBotChatTarget(
  agentId: string,
  channels: readonly ChannelSummary[] | undefined,
): BotChatTarget {
  let best: ChannelSummary | undefined;
  if (channels) {
    for (const channel of channels) {
      if (
        !isDirectChannel(channel) ||
        !channel.active ||
        channel.agentIds[0] !== agentId
      ) {
        continue;
      }
      if (!best || activityOf(channel) > activityOf(best)) {
        best = channel;
      }
    }
  }
  if (best) {
    return {
      to: "/channel/$channelId",
      params: { channelId: best.id },
      search: { settings: true },
    };
  }
  return {
    to: "/channel/new",
    search: { agent: agentId, settings: true },
  };
}
