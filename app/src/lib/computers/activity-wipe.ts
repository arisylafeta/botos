import type { ConversationCall } from "./activity-types";

/**
 * The last wipe of each computer, kept in `localStorage` as well as in memory.
 *
 * Kept in the page alone, a wipe lasted until the next reload: the conversation still holds every
 * call the deleted machine ran, and a page opened afresh, or another tab, read them all back. Kept
 * where every page on this browser reads it, a wiped call stays gone wherever the conversation opens.
 *
 * The server knows a wipe only as a row in the audit trail, which a member's page cannot read, and
 * a conversation's calls carry no time to compare one against. So a wipe is kept as what this
 * browser can say about it: when it happened, the calls the wiping page had read (they and
 * everything before them in their conversation ran on the wiped machine), and the calls a page here
 * watched run after it (they and everything after them ran on the new one).
 *
 * NOT ONLY THE CALLS THE WIPING PAGE HAD READ. That was all a wipe kept, and the page that wipes is
 * Admin, which reads no conversation: opened on its own, it had read nothing, kept nothing, and a
 * reload brought every command from the deleted machine back. A conversation with neither kind of
 * call in it is now from before the wipe, all of it, until a page here watches a call run in it.
 */
export type Wipe = {
  /** When, by this browser's clock. Absent for one kept before wipes had a time. */
  at?: number;
  before: Set<string>;
  after: Set<string>;
};

export const WIPED_STORAGE_PREFIX = "openbot:computer-activity-wiped:";

/** How many calls a wipe keeps of each kind. Only the latest before it and the first after it in each conversation are needed. */
const WIPED_KEPT = 1000;

function idsIn(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((id): id is string => typeof id === "string")
    : [];
}

/** A wipe as `localStorage` holds it, or null when there is none to read. */
export function wipeIn(text: string | null | undefined): Wipe | null {
  if (!text) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  // The first shape a wipe was kept in: the calls it took, and no time.
  if (Array.isArray(parsed))
    return { before: new Set(idsIn(parsed)), after: new Set() };
  if (!parsed || typeof parsed !== "object") return null;
  const { at, before, after } = parsed as Record<string, unknown>;
  return {
    ...(typeof at === "number" ? { at } : {}),
    before: new Set(idsIn(before)),
    after: new Set(idsIn(after)),
  };
}

/** This computer's last wipe, read from `localStorage` the first time it is asked for. */
export function readWipe(
  wipes: Map<string, Wipe | null>,
  computerId: string,
): Wipe | null {
  const known = wipes.get(computerId);
  if (known !== undefined) return known;
  let stored: string | null = null;
  try {
    stored = window.localStorage.getItem(WIPED_STORAGE_PREFIX + computerId);
  } catch {
    // A browser that refuses storage (a private window, a policy) still keeps the wipe for this page.
  }
  const wipe = wipeIn(stored);
  wipes.set(computerId, wipe);
  return wipe;
}

export function writeWipe(
  wipes: Map<string, Wipe | null>,
  computerId: string,
  wipe: Wipe,
): void {
  wipes.set(computerId, wipe);
  try {
    window.localStorage.setItem(
      WIPED_STORAGE_PREFIX + computerId,
      JSON.stringify({
        ...(wipe.at === undefined ? {} : { at: wipe.at }),
        before: [...wipe.before].slice(-WIPED_KEPT),
        after: [...wipe.after].slice(-WIPED_KEPT),
      }),
    );
  } catch {
    // Kept for this page all the same: see `readWipe`.
  }
}

/**
 * Where a conversation's calls from after the wipe begin: after the last one the wiping page had
 * read, or at the first one a page here watched run after it. Null when the conversation says
 * neither, and then only a call this page watches is from after it.
 */
export function afterWipe(
  calls: readonly ConversationCall[],
  wipe: Wipe | null,
): number | null {
  if (!wipe) return 0;
  for (let index = calls.length - 1; index >= 0; index -= 1) {
    const call = calls[index];
    if (call && wipe.before.has(call.id)) return index + 1;
  }
  const first = calls.findIndex((call) => wipe.after.has(call.id));
  if (first !== -1) return first;
  return wipe.at === undefined ? 0 : null;
}
