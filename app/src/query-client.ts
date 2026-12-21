import {
  type DefaultError,
  type DefaultedQueryObserverOptions,
  focusManager,
  hashKey,
  QueryClient,
  type QueryKey,
  type QueryObserverOptions,
} from "@tanstack/react-query";
import {
  holdReadsWhileConnectionLost,
  retryWhileConnectionLost,
} from "@/lib/desktop/connection-lost";
import {
  currentOrganizationId,
  onOrganizationChange,
} from "@/lib/organizations/current";

/**
 * What is the same whichever organization the person works in: the list of their organizations,
 * and what the deployment can do. Everything else is an organization's own.
 */
const EVERY_ORGANIZATION: ReadonlySet<unknown> = new Set([
  "organizations",
  "deployment",
]);

/** Whether a query's answer belongs to the organization it was asked in. */
export function belongsToOrganization(queryKey: QueryKey): boolean {
  return !EVERY_ORGANIZATION.has(queryKey[0]);
}

/**
 * Every query's cache key, with the organization the person is working in put in front.
 *
 * WHY HERE. An answer belongs to the organization it was asked in, whether the request named the
 * organization in its address or the server read it from the session. Written into each key factory,
 * the organization would be one forgotten factory away from showing one organization's rows in
 * another. Put in front of every key where the client hashes it, no factory can leave it out: the
 * same key asked in two organizations is two cache entries.
 *
 * Invalidating by a key factory's root (`agentKeys.all`) still reaches the entries it always did.
 */
export function organizationScopedHash(queryKey: QueryKey): string {
  const organization = currentOrganizationId();
  return organization === undefined || !belongsToOrganization(queryKey)
    ? hashKey(queryKey)
    : hashKey([{ organization }, ...queryKey]);
}

/**
 * A query that refetches when the person comes back to OpenBot does so when the page is shown again
 * AND when its window is focused again.
 *
 * TanStack Query 5 listens only for the page being shown (`visibilitychange`). OpenBot Desktop's
 * window stays shown while the person works in their browser beside it, so coming back to it never
 * hid or showed anything: a membership or an invitation made on the web stayed unseen in Desktop
 * until a reload. Its window being focused again is the moment that says it. A browser window
 * beside another is the same.
 */
focusManager.setEventListener((handleFocus) => {
  if (typeof window === "undefined" || !window.addEventListener) return;
  const refocused = () => handleFocus();
  window.addEventListener("visibilitychange", refocused, false);
  window.addEventListener("focus", refocused, false);
  return () => {
    window.removeEventListener("visibilitychange", refocused);
    window.removeEventListener("focus", refocused);
  };
});

/**
 * The app's client. Every query's retry rule is its own, wrapped once here so that a read failing
 * while OpenBot Desktop can't reach the OpenBot it is connected to waits for it instead of failing
 * (`lib/desktop/connection-lost.ts`). Wrapped where options are resolved, so a query that turns its
 * retries off is held the same way.
 */
class OpenBotQueryClient extends QueryClient {
  override defaultQueryOptions<
    TQueryFnData = unknown,
    TError = DefaultError,
    TData = TQueryFnData,
    TQueryData = TQueryFnData,
    TQueryKey extends QueryKey = QueryKey,
    TPageParam = never,
  >(
    options:
      | QueryObserverOptions<
          TQueryFnData,
          TError,
          TData,
          TQueryData,
          TQueryKey,
          TPageParam
        >
      | DefaultedQueryObserverOptions<
          TQueryFnData,
          TError,
          TData,
          TQueryData,
          TQueryKey
        >,
  ): DefaultedQueryObserverOptions<
    TQueryFnData,
    TError,
    TData,
    TQueryData,
    TQueryKey
  > {
    if (options._defaulted)
      return options as DefaultedQueryObserverOptions<
        TQueryFnData,
        TError,
        TData,
        TQueryData,
        TQueryKey
      >;
    const resolved = super.defaultQueryOptions(options);
    return {
      ...resolved,
      ...retryWhileConnectionLost<TError>(
        this,
        resolved.retry ?? false,
        resolved.retryDelay,
      ),
    };
  }
}

export const queryClient = new OpenBotQueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      staleTime: 30_000,
      refetchOnWindowFocus: false,
      queryKeyHashFn: organizationScopedHash,
    },
  },
});

const SWR_BOOT_CACHE_KEY = "botos.swr-cache.v1";
const SWR_BOOT_CACHE_VERSION = 1;
const SWR_BOOT_CACHE_MAX_BYTES = 250 * 1024;
const SWR_BOOT_CACHE_SAVE_DEBOUNCE_MS = 500;

type SwrBootCacheEntry = {
  queryKey: QueryKey;
  data: unknown;
};

type SwrBootCachePayload = {
  v: number;
  org?: string;
  entries: SwrBootCacheEntry[];
};

/**
 * How many conversations' own reads (`channels/detail`) the boot cache keeps: the most recently
 * read, so a reload of a conversation opened lately draws its chat at once instead of waiting on
 * `getConversation`, and the stored payload stays a few hundred bytes for them.
 */
export const SWR_BOOT_CACHE_MAX_CHANNEL_DETAILS = 5;

function isChannelDetailKey(queryKey: QueryKey): boolean {
  return (
    queryKey[0] === "channels" &&
    queryKey[1] === "detail" &&
    typeof queryKey[2] === "string"
  );
}

function isWhitelistedSwrKey(queryKey: QueryKey): boolean {
  const [root, second] = queryKey;
  if (root === "deployment") return true;
  if (root === "organizations") return second === "mine";
  if (root === "auth") return second === "current-user";
  if (root === "agents") return second === "list";
  if (root === "channels")
    return second === "list" || isChannelDetailKey(queryKey);
  if (root === "models") return second === "catalogue";
  if (root === "settings") return second === "preferences";
  return false;
}

function isInfiniteQueryData(
  data: unknown,
): data is { pages: unknown[]; pageParams: unknown[] } {
  return (
    typeof data === "object" &&
    data !== null &&
    Array.isArray((data as { pages?: unknown }).pages) &&
    Array.isArray((data as { pageParams?: unknown }).pageParams)
  );
}

/**
 * A conversation's metadata, and only that: its id, name, Bots, thread, whether it is active and
 * when it was last used. No message ever rides on `channels/detail`, and naming the fields rather
 * than copying the object keeps it so should the server add any. `work` is left out too: what a
 * conversation was waiting on at the last save is not what it waits on now, and the refetch that
 * follows a boot from this cache reads it fresh.
 */
function channelDetailMetadata(data: unknown): unknown {
  if (typeof data !== "object" || data === null) return undefined;
  const channel = data as Record<string, unknown>;
  if (
    typeof channel.id !== "string" ||
    typeof channel.name !== "string" ||
    !Array.isArray(channel.agentIds) ||
    typeof channel.threadId !== "string" ||
    typeof channel.active !== "boolean"
  ) {
    return undefined;
  }
  return {
    id: channel.id,
    name: channel.name,
    agentIds: channel.agentIds.filter((id) => typeof id === "string"),
    threadId: channel.threadId,
    active: channel.active,
    lastMessageAt:
      typeof channel.lastMessageAt === "string" ? channel.lastMessageAt : null,
  };
}

function serializeSwrData(queryKey: QueryKey, data: unknown): unknown {
  if (isChannelDetailKey(queryKey)) return channelDetailMetadata(data);
  if (
    queryKey[0] === "channels" &&
    queryKey[1] === "list" &&
    isInfiniteQueryData(data)
  ) {
    return {
      pages: data.pages.slice(0, 1),
      pageParams: data.pageParams.slice(0, 1),
    };
  }
  return data;
}

function isUnauthorizedError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { status?: unknown }).status === 401
  );
}

let swrSaveTimer: ReturnType<typeof setTimeout> | undefined;

/** Clear the persisted SWR boot cache (called on sign-out, 401 auth loss, or org switch). */
export function clearSwrBootCache(): void {
  if (swrSaveTimer !== undefined) {
    clearTimeout(swrSaveTimer);
    swrSaveTimer = undefined;
  }
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.removeItem(SWR_BOOT_CACHE_KEY);
  } catch {
    // Ignore storage errors.
  }
}

/** Exported for tests; the app hydrates its own client once, below. */
export function hydrateSwrBootCache(client: QueryClient): void {
  try {
    if (typeof localStorage === "undefined") return;
    const raw = localStorage.getItem(SWR_BOOT_CACHE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Partial<SwrBootCachePayload>;
    if (parsed.v !== SWR_BOOT_CACHE_VERSION || !Array.isArray(parsed.entries)) {
      localStorage.removeItem(SWR_BOOT_CACHE_KEY);
      return;
    }
    const org = currentOrganizationId();
    let channelDetails = 0;
    for (const entry of parsed.entries) {
      if (
        !entry ||
        !Array.isArray(entry.queryKey) ||
        entry.data === undefined ||
        entry.data === null ||
        !isWhitelistedSwrKey(entry.queryKey)
      ) {
        continue;
      }
      let data: unknown = entry.data;
      if (isChannelDetailKey(entry.queryKey)) {
        // Read back through the same narrowing and cap it was written with.
        if (channelDetails >= SWR_BOOT_CACHE_MAX_CHANNEL_DETAILS) continue;
        data = channelDetailMetadata(data);
        if (data === undefined) continue;
        channelDetails += 1;
      }
      if (
        belongsToOrganization(entry.queryKey) &&
        (org === undefined || parsed.org !== org)
      ) {
        continue;
      }
      client.setQueryData(entry.queryKey, data, { updatedAt: 0 });
    }
  } catch {
    clearSwrBootCache();
  }
}

/** Exported for tests; the app saves its own client on a debounce, below. */
export function saveSwrBootCache(client: QueryClient): void {
  try {
    if (typeof localStorage === "undefined") return;
    const org = currentOrganizationId();
    const entries: SwrBootCacheEntry[] = [];
    // Keep track of serialized payload size so we stay strictly within the ~250KB budget.
    let estimatedBytes = 64;
    const saved = client
      .getQueryCache()
      .getAll()
      .filter(
        (query) =>
          query.state.status === "success" &&
          query.state.data !== undefined &&
          query.state.data !== null &&
          isWhitelistedSwrKey(query.queryKey) &&
          !(belongsToOrganization(query.queryKey) && org === undefined),
      );
    /*
     * Only the most recently read conversations. A conversation that is opened is read again (its
     * data goes stale in 30s and every visit refetches it), so its last update is its last visit.
     * The sort is stable, so ones hydrated at `updatedAt: 0` keep the order they were saved in.
     */
    const recentChannelDetails = saved
      .filter((query) => isChannelDetailKey(query.queryKey))
      .sort((a, b) => b.state.dataUpdatedAt - a.state.dataUpdatedAt)
      .slice(0, SWR_BOOT_CACHE_MAX_CHANNEL_DETAILS);
    for (const query of [
      ...saved.filter((query) => !isChannelDetailKey(query.queryKey)),
      // Newest first, so a later boot that keeps fewer keeps the newest.
      ...recentChannelDetails,
    ]) {
      const data = serializeSwrData(query.queryKey, query.state.data);
      if (data === undefined) continue;
      const entry: SwrBootCacheEntry = { queryKey: query.queryKey, data };
      const entryJson = JSON.stringify(entry);
      if (estimatedBytes + entryJson.length + 1 > SWR_BOOT_CACHE_MAX_BYTES) {
        continue;
      }
      estimatedBytes += entryJson.length + 1;
      entries.push(entry);
    }
    if (entries.length === 0) return;
    const payload: SwrBootCachePayload = {
      v: SWR_BOOT_CACHE_VERSION,
      ...(org !== undefined ? { org } : {}),
      entries,
    };
    const serialized = JSON.stringify(payload);
    if (serialized.length <= SWR_BOOT_CACHE_MAX_BYTES) {
      localStorage.setItem(SWR_BOOT_CACHE_KEY, serialized);
    }
  } catch {
    // Ignore quota or serialization errors.
  }
}

function scheduleSwrBootCacheSave(client: QueryClient): void {
  if (swrSaveTimer !== undefined) clearTimeout(swrSaveTimer);
  swrSaveTimer = setTimeout(() => {
    swrSaveTimer = undefined;
    saveSwrBootCache(client);
  }, SWR_BOOT_CACHE_SAVE_DEBOUNCE_MS);
}

hydrateSwrBootCache(queryClient);

queryClient.getQueryCache().subscribe((event) => {
  if (event.type !== "updated") return;
  if (
    event.action.type === "error" &&
    isUnauthorizedError(event.action.error)
  ) {
    clearSwrBootCache();
    return;
  }
  if (event.action.type === "success") {
    const key = event.query.queryKey;
    if (
      key[0] === "auth" &&
      key[1] === "current-user" &&
      event.query.state.data === null
    ) {
      clearSwrBootCache();
      return;
    }
    if (isWhitelistedSwrKey(key)) {
      scheduleSwrBootCacheSave(queryClient);
    }
  }
});

holdReadsWhileConnectionLost(queryClient);

/**
 * Moving from one organization to another drops everything the app held for the one left, in
 * flight or answered, so a screen can only be drawn from what the new one answers. Becoming known
 * for the first time drops nothing.
 */
onOrganizationChange((next, previous) => {
  if (next === undefined) {
    clearSwrBootCache();
    return;
  }
  if (previous === undefined) return;
  clearSwrBootCache();
  const left = {
    predicate: (query: { queryKey: QueryKey }) =>
      belongsToOrganization(query.queryKey),
  };
  void queryClient.cancelQueries(left);
  queryClient.removeQueries(left);
});
