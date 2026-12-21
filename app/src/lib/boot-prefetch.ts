/**
 * The two answers `index.html` asks for before the app's script has arrived: the deployment and
 * the person signed in. On a slow connection the script takes seconds to download, and both
 * requests used to wait for it and then for each other.
 *
 * Each answer is taken once, by the first query that would have asked for it, and only when it was
 * asked of the same organization that query is about to ask. Anything else (no prefetch, a network
 * failure, a refusal, a body that is not JSON, another organization) is a miss, and the query asks
 * the way it always did, so a stale or failed prefetch can only cost what it saved.
 */

export type BootPrefetchKey = "deployment" | "me";

type BootPrefetch = {
  orgId: string;
  /** When index.html asked, by `Date.now()`. */
  at: number;
} & Partial<Record<BootPrefetchKey, Promise<Response | null>>>;

declare global {
  interface Window {
    __botosBootPrefetch?: BootPrefetch;
  }
}

/**
 * How old a boot answer may be and still stand in for a fresh one. A read the boot cache served
 * first may come back for its answer much later (a refetch); by then the boot answer is history.
 */
const BOOT_PREFETCH_MAX_AGE_MS = 30_000;

/** What a prefetched request answered: its JSON on success, or only its status on a refusal. */
export type BootPrefetchHit<T> =
  | { ok: true; body: T }
  | { ok: false; status: number };

export async function consumeBootPrefetch<T>(
  key: BootPrefetchKey,
  expectedOrgId: string,
): Promise<BootPrefetchHit<T> | undefined> {
  if (typeof window === "undefined") return undefined;
  const prefetch = window.__botosBootPrefetch;
  const pending = prefetch?.[key];
  if (!prefetch || !pending) return undefined;
  // Taken whether or not it is used: a later read must ask afresh, never reuse a boot-time answer.
  delete prefetch[key];
  if (
    prefetch.orgId !== expectedOrgId ||
    Date.now() - prefetch.at > BOOT_PREFETCH_MAX_AGE_MS
  ) {
    return undefined;
  }
  const response = await pending.catch(() => null);
  if (!response) return undefined;
  if (!response.ok) return { ok: false, status: response.status };
  const body = (await response.json().catch(() => null)) as unknown;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return undefined;
  }
  return { ok: true, body: body as T };
}
