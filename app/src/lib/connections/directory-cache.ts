import { queryOptions } from "@tanstack/react-query";
import { organizationId } from "@/lib/api/request";
import {
  type DirectoryApp,
  directoryAppsQueryOptions,
} from "@/lib/apps/queries";
import { brandSlug } from "@/lib/connections/brand-logos";

/**
 * The broker's whole directory, read once and kept, for Connections' Popular apps and its search.
 *
 * THE SAME QUERY KEY AS BROWSE APPS' UNSEARCHED LIST (`directoryAppsQueryOptions("")`), so the two
 * screens share one read and an Add on either is reflected on both by the same `invalidatePlugins`.
 *
 * HELD FOR HALF AN HOUR, AND SEEDED FROM THE LAST VISIT. A vendor's directory changes on the order
 * of weeks, and the full read takes a couple of seconds over several pages. The last answer is kept
 * in localStorage and handed to the query as its initial data, stamped with when it was read, so a
 * reload draws the grid at once and only refetches once that copy is older than `staleTime`.
 */
const STALE = 1000 * 60 * 30;
const STORAGE_VERSION = 1;

const storageKey = () =>
  `botos:app-directory:v${STORAGE_VERSION}:${organizationId()}`;

type Stored = { at: number; entries: DirectoryApp[] };

function readStored(): Stored | undefined {
  try {
    const raw = window.localStorage.getItem(storageKey());
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as Partial<Stored>;
    return typeof parsed.at === "number" && Array.isArray(parsed.entries)
      ? { at: parsed.at, entries: parsed.entries }
      : undefined;
  } catch {
    return undefined;
  }
}

/** Saves a fresh read for the next visit. A full or refused storage only costs the next flash. */
export function storeDirectory(entries: DirectoryApp[], at: number): void {
  try {
    window.localStorage.setItem(
      storageKey(),
      JSON.stringify({ at, entries } satisfies Stored),
    );
  } catch {
    // Quota or a private window: the in-memory cache still serves this visit.
  }
}

export function cachedDirectoryQueryOptions() {
  return queryOptions({
    ...directoryAppsQueryOptions(""),
    staleTime: STALE,
    // A refused key answers the same on every retry; one more try is enough to ride out a blip.
    retry: 1,
    gcTime: STALE,
    initialData: () => readStored()?.entries,
    initialDataUpdatedAt: () => readStored()?.at,
  });
}

/**
 * The apps most people come for, in the order they are offered. Matched by squashed slug, so the
 * list holds whichever spelling the broker uses.
 */
export const POPULAR_APPS = [
  "gmail",
  "googlecalendar",
  "github",
  "slack",
  "notion",
  "linear",
  "googledrive",
  "hubspot",
] as const;

export function directorySlugOf(entry: Pick<DirectoryApp, "id">): string {
  return brandSlug(entry.id.replace(/^directory:/, ""));
}

/** The popular apps the directory holds, in {@link POPULAR_APPS}'s order. */
export function popularApps(entries: DirectoryApp[]): DirectoryApp[] {
  const bySlug = new Map(
    entries.map((entry) => [directorySlugOf(entry), entry]),
  );
  return POPULAR_APPS.flatMap((slug) => {
    const entry = bySlug.get(slug);
    return entry ? [entry] : [];
  });
}

/**
 * The directory's apps that match a search, best first: a name that starts with it, then a name
 * that holds it, then a description that does.
 */
export function searchDirectory(
  entries: DirectoryApp[],
  query: string,
): DirectoryApp[] {
  const q = query.trim().toLocaleLowerCase();
  if (!q) return [];
  const squashed = brandSlug(q);
  const rank = (entry: DirectoryApp) => {
    const title = entry.title.toLocaleLowerCase();
    if (title.startsWith(q) || directorySlugOf(entry).startsWith(squashed))
      return 0;
    if (
      title.includes(q) ||
      (squashed && directorySlugOf(entry).includes(squashed))
    )
      return 1;
    if (entry.summary.toLocaleLowerCase().includes(q)) return 2;
    return 3;
  };
  return entries
    .map((entry) => ({ entry, rank: rank(entry) }))
    .filter((hit) => hit.rank < 3)
    .sort(
      (a, b) => a.rank - b.rank || a.entry.title.localeCompare(b.entry.title),
    )
    .map((hit) => hit.entry);
}
