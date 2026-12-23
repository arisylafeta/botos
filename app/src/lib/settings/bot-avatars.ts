import {
  type BotAvatarDesign,
  DEFAULT_BOT_AVATAR_DESIGN,
  normalizeBotAvatarFinish,
  parseStoredBotAvatarDesign,
} from "@openbot/shared/bot-avatar-design";
import { useSyncExternalStore } from "react";

export {
  type BotAvatarDesign,
  DEFAULT_BOT_AVATAR_DESIGN,
  normalizeBotAvatarFinish,
};

/** Server-synced boot cache (keyed strictly by Bot `id`). */
export const BOT_AVATAR_CACHE_STORAGE_KEY = "botos.bot.avatars.v2";

/** Legacy pre-sync browser storage (read-only; keys are deleted once migrated to Postgres). */
export const LEGACY_BOT_AVATAR_STORAGE_KEY = "botos.bot.avatars.v1";

type BotAvatarStyleMap = Record<string, BotAvatarDesign>;

export type ServerBotAvatarRecord = {
  id: string;
  avatarSeed: string;
  avatarDesign?: BotAvatarDesign | null;
  canManage?: boolean;
};

type SnapshotState = {
  /** Resolved designs keyed by Bot `id` (plus unique non-colliding `avatarSeed` aliases). */
  styles: BotAvatarStyleMap;
  /** Bot IDs explicitly known to have `avatarDesign: null` on the server. */
  clearedIds: ReadonlySet<string>;
  /** `avatarSeed -> bot.id` ONLY for seeds uniquely owned by one Bot (never shared seeds). */
  uniqueSeedToId: ReadonlyMap<string, string>;
  /** `avatarSeed`s known to belong to any Bot(s), used to block cross-Bot fallback. */
  claimedSeeds: ReadonlyMap<string, ReadonlySet<string>>;
  /** Read-only legacy `v1` map for unmigrated fallback lookups. */
  legacyV1: BotAvatarStyleMap;
};

const EMPTY_STYLES: BotAvatarStyleMap = {};
const EMPTY_SNAPSHOT: SnapshotState = {
  styles: EMPTY_STYLES,
  clearedIds: new Set(),
  uniqueSeedToId: new Map(),
  claimedSeeds: new Map(),
  legacyV1: EMPTY_STYLES,
};

const listeners = new Set<() => void>();

/** Cached reads of `v2` (server boot cache) and `v1` (read-only legacy). */
let cachedV2Raw: string | null | undefined;
let cachedV2Styles: BotAvatarStyleMap = EMPTY_STYLES;
let cachedV1Raw: string | null | undefined;
let cachedV1Styles: BotAvatarStyleMap = EMPTY_STYLES;

/**
 * Authoritative designs hydrated from Postgres, keyed strictly by Bot `id`.
 * `null` means the server explicitly returned `avatarDesign: null` (cleared/default).
 */
const serverStyles = new Map<string, BotAvatarDesign | null>();

/** Optimistic designs held during active server saves, keyed strictly by Bot `id`. */
const optimisticStyles = new Map<string, BotAvatarDesign>();
const pendingSaveCounts = new Map<string, number>();

/** Tracks which Bot IDs own each `avatarSeed` so shared seeds never cross-contaminate Bots. */
const botIdToSeed = new Map<string, string>();
const seedToBotIds = new Map<string, Set<string>>();

/** Tracks Bot IDs already checked/uploaded by the 1-time legacy `v1` backfill. */
const migratedBotIds = new Set<string>();

/** Memoized snapshot returned to `useSyncExternalStore`. */
let cachedSnapshot: SnapshotState = EMPTY_SNAPSHOT;
let snapshotDirty = true;

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

function parseStyleMapJson(raw: string | null): BotAvatarStyleMap {
  if (!raw) return EMPTY_STYLES;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return EMPTY_STYLES;
    }
    const next: BotAvatarStyleMap = {};
    for (const [id, design] of Object.entries(
      parsed as Record<string, unknown>,
    )) {
      const clean = id ? parseStoredBotAvatarDesign(design) : null;
      if (clean) {
        next[id] = clean;
      }
    }
    return next;
  } catch {
    return EMPTY_STYLES;
  }
}

function readV2Styles(): BotAvatarStyleMap {
  if (typeof window === "undefined") {
    return EMPTY_STYLES;
  }
  try {
    const raw = window.localStorage.getItem(BOT_AVATAR_CACHE_STORAGE_KEY);
    if (raw === cachedV2Raw) {
      return cachedV2Styles;
    }
    cachedV2Raw = raw;
    cachedV2Styles = parseStyleMapJson(raw);
    snapshotDirty = true;
    return cachedV2Styles;
  } catch {
    cachedV2Styles = EMPTY_STYLES;
    snapshotDirty = true;
    return cachedV2Styles;
  }
}

function readLegacyV1Styles(): BotAvatarStyleMap {
  if (typeof window === "undefined") {
    return EMPTY_STYLES;
  }
  try {
    const raw = window.localStorage.getItem(LEGACY_BOT_AVATAR_STORAGE_KEY);
    if (raw === cachedV1Raw) {
      return cachedV1Styles;
    }
    cachedV1Raw = raw;
    cachedV1Styles = parseStyleMapJson(raw);
    snapshotDirty = true;
    return cachedV1Styles;
  } catch {
    cachedV1Styles = EMPTY_STYLES;
    snapshotDirty = true;
    return cachedV1Styles;
  }
}

function writeV2Styles(next: BotAvatarStyleMap): void {
  if (typeof window === "undefined") {
    return;
  }
  if (Object.keys(next).length === 0) {
    cachedV2Raw = null;
    cachedV2Styles = EMPTY_STYLES;
    snapshotDirty = true;
    try {
      window.localStorage.removeItem(BOT_AVATAR_CACHE_STORAGE_KEY);
    } catch {
      // Ignore storage quota / private mode failures.
    }
    return;
  }
  const raw = JSON.stringify(next);
  cachedV2Raw = raw;
  cachedV2Styles = next;
  snapshotDirty = true;
  try {
    window.localStorage.setItem(BOT_AVATAR_CACHE_STORAGE_KEY, raw);
  } catch {
    // Ignore storage quota / private mode failures.
  }
}

/**
 * Remove keys from the read-only legacy `v1` storage once migrated or superseded by Postgres.
 * Never writes new entries to `v1`; removes the whole key once empty.
 */
export function consumeLegacyBotAvatarKeys(keys: readonly string[]): void {
  if (typeof window === "undefined" || keys.length === 0) {
    return;
  }
  const current = readLegacyV1Styles();
  if (Object.keys(current).length === 0) {
    return;
  }
  let changed = false;
  const remaining: BotAvatarStyleMap = { ...current };
  for (const key of keys) {
    if (key && key in remaining) {
      delete remaining[key];
      changed = true;
    }
  }
  if (!changed) return;

  if (Object.keys(remaining).length === 0) {
    cachedV1Raw = null;
    cachedV1Styles = EMPTY_STYLES;
    snapshotDirty = true;
    try {
      window.localStorage.removeItem(LEGACY_BOT_AVATAR_STORAGE_KEY);
    } catch {
      // Ignore storage failures.
    }
  } else {
    const raw = JSON.stringify(remaining);
    cachedV1Raw = raw;
    cachedV1Styles = remaining;
    snapshotDirty = true;
    try {
      window.localStorage.setItem(LEGACY_BOT_AVATAR_STORAGE_KEY, raw);
    } catch {
      // Ignore storage failures.
    }
  }
  notifyListeners();
}

function registerBotSeed(botId: string, avatarSeed: string): boolean {
  if (!botId || !avatarSeed) return false;
  const previousSeed = botIdToSeed.get(botId);
  if (previousSeed === avatarSeed) return false;
  if (previousSeed) {
    const prevSet = seedToBotIds.get(previousSeed);
    if (prevSet) {
      prevSet.delete(botId);
      if (prevSet.size === 0) seedToBotIds.delete(previousSeed);
    }
  }
  botIdToSeed.set(botId, avatarSeed);
  let set = seedToBotIds.get(avatarSeed);
  if (!set) {
    set = new Set<string>();
    seedToBotIds.set(avatarSeed, set);
  }
  set.add(botId);
  return true;
}

function readSnapshot(): SnapshotState {
  const v2 = readV2Styles();
  const v1 = readLegacyV1Styles();
  if (!snapshotDirty) {
    return cachedSnapshot;
  }

  const styles: BotAvatarStyleMap = { ...v2 };
  const clearedIds = new Set<string>();

  for (const [id, design] of serverStyles) {
    if (design) {
      styles[id] = design;
    } else {
      delete styles[id];
      clearedIds.add(id);
    }
  }
  for (const [id, design] of optimisticStyles) {
    styles[id] = design;
    clearedIds.delete(id);
  }

  const uniqueSeedToId = new Map<string, string>();
  const claimedSeeds = new Map<string, ReadonlySet<string>>();
  for (const [seed, ids] of seedToBotIds) {
    claimedSeeds.set(seed, new Set(ids));
    if (ids.size === 1) {
      const onlyId = ids.values().next().value;
      if (onlyId !== undefined) {
        uniqueSeedToId.set(seed, onlyId);
      }
    }
  }

  cachedSnapshot = {
    styles,
    clearedIds,
    uniqueSeedToId,
    claimedSeeds,
    legacyV1: v1,
  };
  snapshotDirty = false;
  return cachedSnapshot;
}

function getServerSnapshot(): SnapshotState {
  return EMPTY_SNAPSHOT;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (typeof window === "undefined") {
    return () => {
      listeners.delete(listener);
    };
  }
  const onStorage = (event: StorageEvent) => {
    if (event.key === BOT_AVATAR_CACHE_STORAGE_KEY) {
      cachedV2Raw = undefined;
      snapshotDirty = true;
      listener();
    } else if (event.key === LEGACY_BOT_AVATAR_STORAGE_KEY) {
      cachedV1Raw = undefined;
      snapshotDirty = true;
      listener();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

function sameDesign(
  a: BotAvatarDesign | null | undefined,
  b: BotAvatarDesign | null | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.shape === b.shape &&
    a.color === b.color &&
    a.finish === b.finish &&
    a.eyewear === b.eyewear &&
    a.topper === b.topper
  );
}

function resolveStyleFromSnapshot(
  snap: SnapshotState,
  primaryKey: string | undefined,
  fallbackSeed?: string,
): BotAvatarDesign | undefined {
  if (!primaryKey) return undefined;

  // 1. Direct match by Bot `id` (optimistic -> server -> v2 cache).
  if (primaryKey in snap.styles) {
    return snap.styles[primaryKey];
  }
  // If this Bot ID was explicitly cleared to null on the server, never fall back to legacy v1.
  if (snap.clearedIds.has(primaryKey)) {
    return undefined;
  }

  // 2. If caller passed an `avatarSeed` (not a Bot ID), resolve via unique owner ONLY.
  // Shared seeds (claimed by 2+ distinct Bots) are deliberately never aliased.
  const uniqueOwnerId = snap.uniqueSeedToId.get(primaryKey);
  if (uniqueOwnerId) {
    if (uniqueOwnerId in snap.styles) {
      return snap.styles[uniqueOwnerId];
    }
    if (snap.clearedIds.has(uniqueOwnerId)) {
      return undefined;
    }
  }
  const claimantsOfPrimary = snap.claimedSeeds.get(primaryKey);
  if (claimantsOfPrimary && claimantsOfPrimary.size > 1) {
    return undefined;
  }

  // 3. Unmigrated read-only legacy `v1` fallback for cold boot before first sync.
  if (primaryKey in snap.legacyV1) {
    return snap.legacyV1[primaryKey];
  }
  if (fallbackSeed && fallbackSeed !== primaryKey) {
    const claimants = snap.claimedSeeds.get(fallbackSeed);
    const sharedWithAnother =
      claimants !== undefined &&
      (claimants.size > 1 ||
        (claimants.size === 1 && !claimants.has(primaryKey)));
    if (!sharedWithAnother) {
      if (fallbackSeed in snap.styles) {
        return snap.styles[fallbackSeed];
      }
      if (fallbackSeed in snap.legacyV1) {
        return snap.legacyV1[fallbackSeed];
      }
    }
  }

  return undefined;
}

export function getBotAvatarStyle(
  botIdOrSeed: string,
  fallbackSeed?: string,
): BotAvatarDesign | undefined {
  if (!botIdOrSeed) {
    return undefined;
  }
  return resolveStyleFromSnapshot(readSnapshot(), botIdOrSeed, fallbackSeed);
}

export function saveBotAvatarStyle(
  botId: string,
  design: BotAvatarDesign,
): void {
  if (!botId) {
    return;
  }
  const clean: BotAvatarDesign = {
    ...design,
    finish: normalizeBotAvatarFinish(design.finish),
  };
  if (serverStyles.has(botId)) {
    serverStyles.set(botId, clean);
    snapshotDirty = true;
  }
  if (typeof window !== "undefined") {
    const current = readV2Styles();
    writeV2Styles({ ...current, [botId]: clean });
  } else {
    serverStyles.set(botId, clean);
    snapshotDirty = true;
  }
  notifyListeners();
}

/**
 * Apply an optimistic avatar edit for one Bot `id` while a server PATCH is in flight.
 * Always pair with `.finally(() => finish(...))` on `mutateAsync` so pending counts never leak
 * across rapid edits or component unmounts.
 */
export function beginBotAvatarSave(
  botId: string,
  design: BotAvatarDesign,
): (serverDesign?: BotAvatarDesign | null) => void {
  if (!botId) {
    return () => {};
  }
  const clean: BotAvatarDesign = {
    ...design,
    finish: normalizeBotAvatarFinish(design.finish),
  };
  pendingSaveCounts.set(botId, (pendingSaveCounts.get(botId) ?? 0) + 1);
  optimisticStyles.set(botId, clean);

  if (typeof window !== "undefined") {
    const nextV2 = { ...readV2Styles(), [botId]: clean };
    writeV2Styles(nextV2);
  } else {
    snapshotDirty = true;
  }
  notifyListeners();

  let settled = false;
  return (serverDesign?: BotAvatarDesign | null) => {
    if (settled) return;
    settled = true;

    const remaining = (pendingSaveCounts.get(botId) ?? 1) - 1;
    if (remaining > 0) {
      pendingSaveCounts.set(botId, remaining);
      return;
    }

    pendingSaveCounts.delete(botId);
    optimisticStyles.delete(botId);

    const cleanServer =
      serverDesign !== undefined && serverDesign !== null
        ? parseStoredBotAvatarDesign(serverDesign)
        : null;

    let v2Changed = false;
    const nextV2 =
      typeof window !== "undefined" ? { ...readV2Styles() } : undefined;

    if (cleanServer) {
      serverStyles.set(botId, cleanServer);
      if (nextV2 && !sameDesign(nextV2[botId], cleanServer)) {
        nextV2[botId] = cleanServer;
        v2Changed = true;
      }
      const ownSeed = botIdToSeed.get(botId);
      consumeLegacyBotAvatarKeys(ownSeed ? [botId, ownSeed] : [botId]);
    } else if (serverDesign === null) {
      serverStyles.set(botId, null);
      if (nextV2 && botId in nextV2) {
        delete nextV2[botId];
        v2Changed = true;
      }
      const ownSeed = botIdToSeed.get(botId);
      consumeLegacyBotAvatarKeys(ownSeed ? [botId, ownSeed] : [botId]);
    }

    if (v2Changed && nextV2) {
      writeV2Styles(nextV2);
    } else {
      snapshotDirty = true;
    }
    notifyListeners();
  };
}

/**
 * Hydrate the in-memory avatar store and `v2` boot cache from server Bot records.
 *
 * - Strictly keyed by `bot.id`: two Bots that share a legacy `avatarSeed` never overwrite each other.
 * - A non-null server `avatarDesign` ALWAYS wins over stale browser cache and deletes any superseded
 *   entry from legacy `v1`.
 * - If server `avatarDesign` is `null`, the Bot is editable (`canManage`), and legacy `v1` has a
 *   design for it, invokes `onMigrateLegacy` once (design-only `onlyIfUnset` backfill).
 * - If server `avatarDesign` is `null` with no pending `v1` entry, clears `v2` so resets propagate
 *   cleanly across tabs/devices and can never be resurrected.
 */
export function syncBotAvatarsFromServer<T extends ServerBotAvatarRecord>(
  bots: readonly T[],
  onMigrateLegacy?: (bot: T, legacyDesign: BotAvatarDesign) => void,
): void {
  if (bots.length === 0) return;

  let stateChanged = false;
  // Pass 1: register all botId <-> avatarSeed mappings before evaluating seed uniqueness.
  for (const bot of bots) {
    if (registerBotSeed(bot.id, bot.avatarSeed)) {
      stateChanged = true;
    }
  }

  const currentV2 = readV2Styles();
  const nextV2: BotAvatarStyleMap = { ...currentV2 };
  const currentV1 = readLegacyV1Styles();
  const legacyKeysToRemove: string[] = [];
  let v2Dirty = false;

  for (const bot of bots) {
    if (!bot.id) continue;
    // Skip bots currently mid-save so stale refetches never overwrite optimistic clicks.
    if ((pendingSaveCounts.get(bot.id) ?? 0) > 0) {
      continue;
    }

    const seedOwners = seedToBotIds.get(bot.avatarSeed);
    const seedIsUnique =
      seedOwners !== undefined &&
      seedOwners.size === 1 &&
      seedOwners.has(bot.id);

    const serverDesign = parseStoredBotAvatarDesign(bot.avatarDesign);
    if (serverDesign) {
      if (!sameDesign(serverStyles.get(bot.id), serverDesign)) {
        serverStyles.set(bot.id, serverDesign);
        stateChanged = true;
      }
      if (!sameDesign(nextV2[bot.id], serverDesign)) {
        nextV2[bot.id] = serverDesign;
        v2Dirty = true;
      }
      // Server now owns this Bot's avatar; prune any obsolete legacy v1 entries.
      if (bot.id in currentV1) legacyKeysToRemove.push(bot.id);
      if (seedIsUnique && bot.avatarSeed in currentV1) {
        legacyKeysToRemove.push(bot.avatarSeed);
      }
      continue;
    }

    // Server has no persisted design (`null` or absent).
    // Check read-only legacy `v1` only (never resurrect from `v2`!).
    const legacyDesign =
      currentV1[bot.id] ??
      (seedIsUnique ? currentV1[bot.avatarSeed] : undefined);
    if (
      legacyDesign &&
      bot.canManage &&
      onMigrateLegacy &&
      !migratedBotIds.has(bot.id)
    ) {
      migratedBotIds.add(bot.id);
      onMigrateLegacy(bot, legacyDesign);
      continue;
    }

    // Explicitly null on server with no pending legacy v1 migration: clear any stale v2 entry
    // and mark cleared so stale v1/v2 data cannot resurrect a reset avatar.
    if (bot.avatarDesign === null && !legacyDesign) {
      if (serverStyles.get(bot.id) !== null || !serverStyles.has(bot.id)) {
        serverStyles.set(bot.id, null);
        stateChanged = true;
      }
      if (bot.id in nextV2) {
        delete nextV2[bot.id];
        v2Dirty = true;
      }
    }
  }

  if (v2Dirty && typeof window !== "undefined") {
    writeV2Styles(nextV2);
    stateChanged = true;
  } else if (stateChanged) {
    snapshotDirty = true;
  }

  if (legacyKeysToRemove.length > 0) {
    consumeLegacyBotAvatarKeys(legacyKeysToRemove);
  }

  if (stateChanged) {
    notifyListeners();
  }
}

/** Expose current pending save count for a Bot (used by leak-regression tests). */
export function getPendingBotAvatarSaveCount(botId: string): number {
  return pendingSaveCounts.get(botId) ?? 0;
}

/** Reset in-memory caches and 1-time migration tracking (for isolated unit tests). */
export function resetBotAvatarStoreForTests(): void {
  cachedV2Raw = undefined;
  cachedV2Styles = EMPTY_STYLES;
  cachedV1Raw = undefined;
  cachedV1Styles = EMPTY_STYLES;
  serverStyles.clear();
  optimisticStyles.clear();
  pendingSaveCounts.clear();
  botIdToSeed.clear();
  seedToBotIds.clear();
  migratedBotIds.clear();
  cachedSnapshot = EMPTY_SNAPSHOT;
  snapshotDirty = true;
  notifyListeners();
}

export function useBotAvatarStyle(
  botIdOrSeed: string | undefined,
  fallbackSeed?: string,
): BotAvatarDesign | undefined {
  const snapshot = useSyncExternalStore(
    subscribe,
    readSnapshot,
    getServerSnapshot,
  );
  return resolveStyleFromSnapshot(snapshot, botIdOrSeed, fallbackSeed);
}
