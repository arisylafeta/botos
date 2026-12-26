import type { Query, QueryClient } from "@tanstack/react-query";
import { type BotTask, taskKeys } from "@/lib/tasks/queries";
import type {
  ChannelActivityEvent,
  ChannelResyncEvent,
  ChannelSocketMessage,
} from "./event-types";
import {
  type AgentChannel,
  type ChannelPage,
  type ChannelSummary,
  type ChannelWork,
  channelKeys,
} from "./queries";
import { type BotLine, botSaidOffTheList } from "./said-off-the-list";

/**
 * Pure socket-frame parsing and TanStack Query cache-patching rules for the channel roster.
 */

export function isResync(message: unknown): message is ChannelResyncEvent {
  return (
    typeof message === "object" &&
    message !== null &&
    (message as ChannelResyncEvent).resync === true
  );
}

/**
 * Whether a parsed socket payload has the shape of anything this roster handles.
 */
export function isChannelSocketMessage(
  value: unknown,
): value is ChannelSocketMessage {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Parse one socket frame into something the roster can act on, or `null` to drop it.
 */
export function parseChannelSocketMessage(
  data: unknown,
): ChannelSocketMessage | null {
  if (typeof data !== "string") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return null;
  }
  if (!isChannelSocketMessage(parsed)) return null;
  if (isResync(parsed)) return parsed;
  if (typeof parsed.channelId !== "string") return null;
  return parsed;
}

/** The infinite query's cache, which holds pages rather than one array. */
export type ChannelCache = { pages: ChannelPage[]; pageParams: unknown[] };

/**
 * Most recent first, where starting a conversation counts as activity.
 *
 * Deliberately the same rule the roster query uses, `coalesce(last_message_at, created_at) desc` in
 * channels/routes.ts.
 */
function byRecency(left: ChannelSummary, right: ChannelSummary) {
  const at = (channel: ChannelSummary) =>
    channel.lastMessageAt ?? channel.createdAt;
  return at(right).localeCompare(at(left));
}

/**
 * The same list, entry for entry. Compared rather than replaced so an event that changes nothing
 * leaves the cache alone and the transcript does not re-render to draw the same rows.
 */
function sameWork(
  left: readonly ChannelWork[] | undefined,
  right: readonly ChannelWork[] | undefined,
): boolean {
  const a = left ?? [];
  const b = right ?? [];
  return (
    a.length === b.length &&
    a.every(
      (entry, at) =>
        entry.key === b[at]?.key &&
        entry.since === b[at]?.since &&
        entry.botName === b[at]?.botName,
    )
  );
}

/**
 * Whether this event's work list should replace the one held.
 */
function newerWork(
  held: { workAt?: string },
  activity: ChannelActivityEvent,
): boolean {
  if (activity.work === undefined) return false;
  if (!held.workAt || !activity.workAt) return true;
  return activity.workAt >= held.workAt;
}

/**
 * Apply one event to the cached pages.
 *
 * Returns the cache it was given when nothing changed, so React re-renders nothing, and `"unknown"`
 * when the event names a channel no page holds — which the caller answers with a refetch rather
 * than a patch.
 */
export function applyChannelEvent(
  data: ChannelCache,
  activity: ChannelActivityEvent,
): ChannelCache | "unknown" {
  const holdingPage = data.pages.findIndex((page) =>
    page.channels.some((channel) => channel.id === activity.channelId),
  );

  // Must run before the patch below, which spreads the event onto the existing row.
  if (activity.deleted) {
    if (holdingPage === -1) return data;
    const page = data.pages[holdingPage] as ChannelPage;
    const pages = data.pages.slice();
    pages[holdingPage] = {
      ...page,
      channels: page.channels.filter(
        (channel) => channel.id !== activity.channelId,
      ),
    };
    return { ...data, pages };
  }

  // An unknown channel id means the roster is stale; refetch rather than patch.
  if (holdingPage === -1) return "unknown";

  const page = data.pages[holdingPage] as ChannelPage;
  const index = page.channels.findIndex(
    (channel) => channel.id === activity.channelId,
  );
  const previous = page.channels[index];
  if (!previous) return data;

  /* One field, and no re-sort: naming a conversation is not something anybody said in it. */
  if (activity.summary !== undefined) {
    if (previous.summary === activity.summary) return data;
    const channels = page.channels.slice();
    channels[index] = { ...previous, summary: activity.summary };
    const pages = data.pages.slice();
    pages[holdingPage] = { ...page, channels };
    return { ...data, pages };
  }

  /* An opening patches the one field too, for the same reason. */
  if (activity.opening !== undefined) {
    if (previous.opening === activity.opening) return data;
    const channels = page.channels.slice();
    channels[index] = { ...previous, opening: activity.opening };
    const pages = data.pages.slice();
    pages[holdingPage] = { ...page, channels };
    return { ...data, pages };
  }

  /* A pin patches the one field it is about, without re-sorting. */
  if (activity.pinned !== undefined) {
    if (previous.pinned === activity.pinned) return data;
    const channels = page.channels.slice();
    channels[index] = { ...previous, pinned: activity.pinned };
    const pages = data.pages.slice();
    pages[holdingPage] = { ...page, channels };
    return { ...data, pages };
  }

  /* A busy signal patches the one field it is about, and never re-sorts. */
  if (activity.busy !== undefined || activity.work !== undefined) {
    const busy = activity.busy ?? previous.busy;
    const fresh = newerWork(previous, activity);
    const work = fresh ? activity.work : previous.work;
    if (
      (previous.busy ?? false) === (busy ?? false) &&
      sameWork(previous.work, work)
    )
      return data;
    const channels = page.channels.slice();
    channels[index] = {
      ...previous,
      ...(busy === undefined ? {} : { busy }),
      ...(work === undefined ? {} : { work }),
      ...(fresh && activity.workAt ? { workAt: activity.workAt } : {}),
    };
    const pages = data.pages.slice();
    pages[holdingPage] = { ...page, channels };
    return { ...data, pages };
  }

  // Preserve object identity for unchanged rows so memoized rows do not re-render.
  const next = page.channels.slice();
  // A preview the server wrote for the previous message must not outlive it.
  next[index] = {
    ...previous,
    ...activity,
    lastMessagePreview: activity.lastMessagePreview ?? activity.lastMessage,
  };
  next.sort(byRecency);

  if (next.every((channel, at) => channel === page.channels[at])) return data;

  const pages = data.pages.slice();
  pages[holdingPage] = { ...page, channels: next };
  return { ...data, pages };
}

/**
 * Apply one event's work list to the open conversation's own read.
 */
export function applyChannelWork(
  channel: AgentChannel | undefined,
  activity: ChannelActivityEvent,
): AgentChannel | undefined {
  if (!channel || !newerWork(channel, activity)) return channel;
  if (sameWork(channel.work, activity.work)) return channel;
  return {
    ...channel,
    work: activity.work,
    ...(activity.workAt ? { workAt: activity.workAt } : {}),
  };
}

/** Reads waiting on a read under way, to read once more when it lands. */
const readAgainAfter = new WeakSet<Query>();

function readAgainWhenLanded(queryClient: QueryClient, query: Query): void {
  if (readAgainAfter.has(query)) return;
  readAgainAfter.add(query);
  const cache = queryClient.getQueryCache();
  const stop = cache.subscribe((event) => {
    if (event.query !== query || query.state.fetchStatus === "fetching") return;
    stop();
    readAgainAfter.delete(query);
    void queryClient.invalidateQueries(
      { queryKey: query.queryKey, exact: true },
      { cancelRefetch: false },
    );
  });
}

/**
 * Refresh task cards associated with one conversation without cancelling reads already in flight.
 */
export function readTasksOfConversation(
  queryClient: QueryClient,
  channelId: string,
): void {
  const cache = queryClient.getQueryCache();
  for (const query of cache.findAll({ queryKey: taskKeys.ones })) {
    const card = query.state.data as BotTask | undefined;
    // A task with no conversation that asked for it (a check-in's) is read on any change, as before.
    if (
      card?.originChannelId &&
      card.originChannelId !== channelId &&
      card.channelId !== channelId
    )
      continue;
    if (query.state.fetchStatus === "fetching") {
      readAgainWhenLanded(queryClient, query);
      continue;
    }
    void queryClient.invalidateQueries(
      { queryKey: query.queryKey, exact: true },
      { cancelRefetch: false },
    );
  }
}

/**
 * A conversation's work changed, so the tasks it handed out may have too: their cards read again.
 */
export function refreshTaskCards(
  queryClient: QueryClient,
  activity: ChannelActivityEvent,
): void {
  if (!activity.workAt) return;
  readTasksOfConversation(queryClient, activity.channelId);
}

/**
 * The Bot's line an event carries, when that is all it is about: null for a person's line, and for
 * an event about a name, a pin, a deletion or what the conversation waits on, which say nothing new.
 */
export function botLineOf(activity: ChannelActivityEvent): BotLine | null {
  if (
    activity.lastMessageAgentId === null ||
    activity.lastMessageAt === null ||
    activity.lastMessage === null ||
    activity.summary !== undefined ||
    activity.opening !== undefined ||
    activity.pinned !== undefined ||
    activity.deleted !== undefined ||
    activity.busy !== undefined ||
    activity.work !== undefined
  )
    return null;
  return {
    agentId: activity.lastMessageAgentId,
    at: activity.lastMessageAt,
    text: activity.lastMessage,
  };
}

/**
 * Apply one event to the list, and refetch when the list does not hold the conversation yet.
 */
export function applyToRoster(
  queryClient: QueryClient,
  activity: ChannelActivityEvent,
): void {
  let listed = true;
  queryClient.setQueryData(
    channelKeys.list(),
    (data: ChannelCache | undefined) => {
      if (!data) return data;
      const patched = applyChannelEvent(data, activity);
      if (patched !== "unknown") return patched;
      listed = false;
      return data;
    },
  );
  if (listed) {
    const list = queryClient
      .getQueryCache()
      .find({ queryKey: channelKeys.list(), exact: true });
    if (list?.state.fetchStatus === "fetching")
      readAgainWhenLanded(queryClient, list);
    return;
  }
  // An unknown channel id means the roster is stale; refetch rather than patch.
  void queryClient.invalidateQueries({ queryKey: channelKeys.list() });
  const line = botLineOf(activity);
  if (line) botSaidOffTheList(activity.channelId, line);
}
