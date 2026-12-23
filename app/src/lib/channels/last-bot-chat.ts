import { defaultAgentId } from "@/lib/agents/default-agent";
import type { AgentProfile } from "@/lib/agents/queries";
import type { ChannelSummary } from "@/lib/channels/queries";

/** Local storage key holding the user's last visited Bot chat route/target. */
export const LAST_BOT_CHAT_STORAGE_KEY = "supabots.lastBotChatRoute";

/**
 * A direct Bot chat destination that the app can reopen immediately on launch.
 *
 * - `channel`: a Bot's existing direct conversation (`/channel/$channelId`).
 * - `bot`: a Bot that has not opened a direct channel yet (`/bot?agent=$agentId`).
 */
export type LastBotChatTarget =
  | { kind: "channel"; channelId: string; agentId?: string }
  | { kind: "bot"; agentId: string };

/** Whether `channel` is an active 1:1 direct Bot conversation (not a group or task channel). */
export function isDirectBotChannel(channel: ChannelSummary): boolean {
  return (
    channel.active && channel.agentIds.length === 1 && channel.task !== true
  );
}

/** ISO-8601 recency timestamp used to order Bot chats (most recent activity first). */
function channelActivityAt(channel: ChannelSummary): string {
  return channel.lastMessageAt ?? channel.createdAt;
}

/**
 * Parses a persisted value from `localStorage`.
 *
 * Accepts either our JSON representation or a plain route path (`/channel/<id>` or `/bot?agent=<id>`)
 * and returns `null` for empty, malformed, or unrecognized values.
 */
export function parseLastBotChat(raw: string | null): LastBotChatTarget | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith("/channel/")) {
    const channelId = decodeURIComponent(
      trimmed.slice("/channel/".length).split(/[?#]/)[0] ?? "",
    ).trim();
    return channelId ? { kind: "channel", channelId } : null;
  }

  if (trimmed.startsWith("/bot?")) {
    const params = new URLSearchParams(trimmed.slice("/bot?".length));
    const agentId = params.get("agent")?.trim();
    return agentId ? { kind: "bot", agentId } : null;
  }

  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (typeof parsed !== "object" || parsed === null) return null;
    const candidate = parsed as {
      kind?: unknown;
      channelId?: unknown;
      agentId?: unknown;
    };
    if (
      candidate.kind === "channel" &&
      typeof candidate.channelId === "string"
    ) {
      const channelId = candidate.channelId.trim();
      if (!channelId) return null;
      const agentId =
        typeof candidate.agentId === "string" && candidate.agentId.trim()
          ? candidate.agentId.trim()
          : undefined;
      return agentId
        ? { kind: "channel", channelId, agentId }
        : { kind: "channel", channelId };
    }
    if (candidate.kind === "bot" && typeof candidate.agentId === "string") {
      const agentId = candidate.agentId.trim();
      return agentId ? { kind: "bot", agentId } : null;
    }
    return null;
  } catch {
    return null;
  }
}

function defaultStorage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

/** Reads the last visited Bot chat from `localStorage`, returning `null` if unavailable or unset. */
export function readLastBotChat(
  storage: Pick<Storage, "getItem"> | null = defaultStorage(),
): LastBotChatTarget | null {
  if (!storage) return null;
  try {
    return parseLastBotChat(storage.getItem(LAST_BOT_CHAT_STORAGE_KEY));
  } catch {
    return null;
  }
}

/** Persists the last visited Bot chat to `localStorage`. Fails silently in restricted storage modes. */
export function saveLastBotChat(
  target: LastBotChatTarget,
  storage: Pick<Storage, "setItem"> | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(LAST_BOT_CHAT_STORAGE_KEY, JSON.stringify(target));
  } catch {
    // Storage may be unavailable or full; navigation still works without persistence.
  }
}

/** Clears the saved last Bot chat from `localStorage`. */
export function clearLastBotChat(
  storage: Pick<Storage, "removeItem"> | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.removeItem(LAST_BOT_CHAT_STORAGE_KEY);
  } catch {
    // Ignore storage errors.
  }
}

/**
 * Returns the most recently active direct Bot channel among active Bots, matching sidebar recency
 * (`lastMessageAt ?? createdAt` descending).
 */
export function mostRecentDirectBotChannel(
  bots: readonly Pick<AgentProfile, "id">[],
  channels: readonly ChannelSummary[],
): ChannelSummary | undefined {
  const botIds = new Set(bots.map((bot) => bot.id));
  let best: ChannelSummary | undefined;
  for (const channel of channels) {
    if (!isDirectBotChannel(channel)) continue;
    if (!botIds.has(channel.agentIds[0])) continue;
    if (!best || channelActivityAt(channel) > channelActivityAt(best)) {
      best = channel;
    }
  }
  return best;
}

/**
 * Resolves where the app should land immediately on launch (`/`, `/bots`, or blank `/bot`):
 *
 * 1. The saved last Bot chat, if it still exists in the user's active Bots/channels.
 * 2. Otherwise, the most recently active direct Bot channel.
 * 3. Otherwise, if the user has Bots without channels yet, the default (or first) Bot's direct chat.
 * 4. Otherwise (`0` Bots), `null` so the caller renders the minimal empty state with `+ New Bot`.
 */
export function resolveLastBotChatTarget(input: {
  saved: LastBotChatTarget | null;
  bots: readonly Pick<AgentProfile, "id" | "packageBotId">[];
  channels: readonly ChannelSummary[];
}): LastBotChatTarget | null {
  const { saved, bots, channels } = input;
  if (bots.length === 0) return null;

  const botIds = new Set(bots.map((bot) => bot.id));

  if (saved?.kind === "channel") {
    const match = channels.find(
      (channel) =>
        channel.id === saved.channelId &&
        isDirectBotChannel(channel) &&
        botIds.has(channel.agentIds[0]),
    );
    if (match) {
      return {
        kind: "channel",
        channelId: match.id,
        agentId: match.agentIds[0],
      };
    }
  } else if (saved?.kind === "bot" && botIds.has(saved.agentId)) {
    let existingForBot: ChannelSummary | undefined;
    for (const channel of channels) {
      if (!isDirectBotChannel(channel)) continue;
      if (channel.agentIds[0] !== saved.agentId) continue;
      if (
        !existingForBot ||
        channelActivityAt(channel) > channelActivityAt(existingForBot)
      ) {
        existingForBot = channel;
      }
    }
    if (existingForBot) {
      return {
        kind: "channel",
        channelId: existingForBot.id,
        agentId: saved.agentId,
      };
    }
    return { kind: "bot", agentId: saved.agentId };
  }

  const mostRecent = mostRecentDirectBotChannel(bots, channels);
  if (mostRecent) {
    return {
      kind: "channel",
      channelId: mostRecent.id,
      agentId: mostRecent.agentIds[0],
    };
  }

  const fallbackBotId =
    defaultAgentId(bots as readonly AgentProfile[]) ?? bots[0]?.id;
  return fallbackBotId ? { kind: "bot", agentId: fallbackBotId } : null;
}

/** Converts a resolved {@link LastBotChatTarget} into TanStack Router `Navigate` props. */
export function lastBotChatNavigateOptions(target: LastBotChatTarget) {
  if (target.kind === "channel") {
    return {
      to: "/channel/$channelId" as const,
      params: { channelId: target.channelId },
      replace: true,
    };
  }
  return {
    to: "/bot" as const,
    search: { agent: target.agentId },
    replace: true,
  };
}
