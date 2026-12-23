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

const STORAGE_KEY = "botos.bot.avatars.v1";

type BotAvatarStyleMap = Record<string, BotAvatarDesign>;

export type ServerBotAvatarRecord = {
  id: string;
  avatarSeed: string;
  avatarDesign?: BotAvatarDesign | null;
  canManage?: boolean;
};

const EMPTY_STYLES: BotAvatarStyleMap = {};
const listeners = new Set<() => void>();

/** Fast boot cache mirror from `localStorage`. */
let cachedRaw: string | null | undefined;
let cachedLocalStyles: BotAvatarStyleMap = EMPTY_STYLES;

/** Authoritative designs hydrated from Postgres; always win over stale `localStorage`. */
const serverStyles = new Map<string, BotAvatarDesign>();

/** Optimistic designs held during active server saves so in-flight refetches never flicker. */
const optimisticStyles = new Map<string, BotAvatarDesign>();
const pendingSaveCounts = new Map<string, number>();

/** Tracks Bot IDs already checked/uploaded by the 1-time legacy localStorage migration. */
const migratedBotIds = new Set<string>();

/** Memoized snapshot returned to `useSyncExternalStore`. */
let cachedSnapshot: BotAvatarStyleMap = EMPTY_STYLES;
let snapshotDirty = true;

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

function readLocalStyles(): BotAvatarStyleMap {
  if (typeof window === "undefined") {
    return EMPTY_STYLES;
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === cachedRaw) {
      return cachedLocalStyles;
    }
    cachedRaw = raw;
    snapshotDirty = true;
    if (!raw) {
      cachedLocalStyles = EMPTY_STYLES;
      return cachedLocalStyles;
    }
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      cachedLocalStyles = EMPTY_STYLES;
      return cachedLocalStyles;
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
    cachedLocalStyles = next;
    return cachedLocalStyles;
  } catch {
    cachedLocalStyles = EMPTY_STYLES;
    snapshotDirty = true;
    return cachedLocalStyles;
  }
}

function writeLocalStyles(next: BotAvatarStyleMap): void {
  if (typeof window === "undefined") {
    return;
  }
  const raw = JSON.stringify(next);
  cachedRaw = raw;
  cachedLocalStyles = next;
  snapshotDirty = true;
  try {
    window.localStorage.setItem(STORAGE_KEY, raw);
  } catch {
    // Ignore storage quota / private mode failures.
  }
}

function readSnapshot(): BotAvatarStyleMap {
  const local = readLocalStyles();
  if (!snapshotDirty) {
    return cachedSnapshot;
  }
  if (serverStyles.size === 0 && optimisticStyles.size === 0) {
    cachedSnapshot = local;
    snapshotDirty = false;
    return cachedSnapshot;
  }
  const merged: BotAvatarStyleMap = { ...local };
  for (const [key, design] of serverStyles) {
    merged[key] = design;
  }
  for (const [key, design] of optimisticStyles) {
    merged[key] = design;
  }
  cachedSnapshot = merged;
  snapshotDirty = false;
  return cachedSnapshot;
}

function getServerSnapshot(): BotAvatarStyleMap {
  return EMPTY_STYLES;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (typeof window === "undefined") {
    return () => {
      listeners.delete(listener);
    };
  }
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY) {
      cachedRaw = undefined;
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
  a: BotAvatarDesign | undefined,
  b: BotAvatarDesign | undefined,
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

function uniqueKeys(keys: string | readonly string[]): string[] {
  const list = typeof keys === "string" ? [keys] : keys;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const key of list) {
    if (key && !seen.has(key)) {
      seen.add(key);
      out.push(key);
    }
  }
  return out;
}

export function getBotAvatarStyle(botId: string): BotAvatarDesign | undefined {
  if (!botId) {
    return undefined;
  }
  return readSnapshot()[botId];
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
    const current = readLocalStyles();
    writeLocalStyles({ ...current, [botId]: clean });
  } else {
    serverStyles.set(botId, clean);
    snapshotDirty = true;
  }
  notifyListeners();
}

/**
 * Apply an optimistic avatar edit while a server PATCH is in flight.
 * Prevents stale in-flight refetches from reverting the avatar, and reconciles with the
 * authoritative server design once the latest save settles.
 */
export function beginBotAvatarSave(
  keys: string | readonly string[],
  design: BotAvatarDesign,
): (serverDesign?: BotAvatarDesign | null) => void {
  const targets = uniqueKeys(keys);
  if (targets.length === 0) {
    return () => {};
  }
  const clean: BotAvatarDesign = {
    ...design,
    finish: normalizeBotAvatarFinish(design.finish),
  };
  for (const key of targets) {
    pendingSaveCounts.set(key, (pendingSaveCounts.get(key) ?? 0) + 1);
    optimisticStyles.set(key, clean);
  }
  if (typeof window !== "undefined") {
    const nextLocal = { ...readLocalStyles() };
    for (const key of targets) {
      nextLocal[key] = clean;
    }
    writeLocalStyles(nextLocal);
  } else {
    snapshotDirty = true;
  }
  notifyListeners();

  let settled = false;
  return (serverDesign?: BotAvatarDesign | null) => {
    if (settled) return;
    settled = true;
    const cleanServer =
      serverDesign !== undefined && serverDesign !== null
        ? parseStoredBotAvatarDesign(serverDesign)
        : null;
    let localChanged = false;
    const nextLocal =
      typeof window !== "undefined" ? { ...readLocalStyles() } : undefined;

    for (const key of targets) {
      const remaining = (pendingSaveCounts.get(key) ?? 1) - 1;
      if (remaining > 0) {
        pendingSaveCounts.set(key, remaining);
        continue;
      }
      pendingSaveCounts.delete(key);
      optimisticStyles.delete(key);
      if (cleanServer) {
        serverStyles.set(key, cleanServer);
        if (nextLocal && !sameDesign(nextLocal[key], cleanServer)) {
          nextLocal[key] = cleanServer;
          localChanged = true;
        }
      } else if (serverDesign === null) {
        serverStyles.delete(key);
        if (nextLocal && key in nextLocal) {
          delete nextLocal[key];
          localChanged = true;
        }
      }
    }

    if (localChanged && nextLocal) {
      writeLocalStyles(nextLocal);
    } else {
      snapshotDirty = true;
    }
    notifyListeners();
  };
}

/**
 * Hydrate the in-memory avatar store and local boot cache from server Bot records.
 *
 * - A non-null server `avatarDesign` ALWAYS wins over stale `localStorage` entries.
 * - If server `avatarDesign` is `null`, the Bot is editable (`canManage`), and the browser has a
 *   legacy `localStorage` design for it, invokes `onMigrateLegacy` once to sync it up to Postgres.
 */
export function syncBotAvatarsFromServer<T extends ServerBotAvatarRecord>(
  bots: readonly T[],
  onMigrateLegacy?: (bot: T, legacyDesign: BotAvatarDesign) => void,
): void {
  if (bots.length === 0) return;

  const currentLocal = readLocalStyles();
  const nextLocal: BotAvatarStyleMap = { ...currentLocal };
  let localDirty = false;
  let stateChanged = false;

  for (const bot of bots) {
    const keys = uniqueKeys([bot.avatarSeed, bot.id]);
    if (keys.length === 0) continue;
    // Skip bots currently mid-save so stale refetches never overwrite optimistic clicks.
    if (keys.some((key) => (pendingSaveCounts.get(key) ?? 0) > 0)) {
      continue;
    }

    const serverDesign = parseStoredBotAvatarDesign(bot.avatarDesign);
    if (serverDesign) {
      for (const key of keys) {
        if (!sameDesign(serverStyles.get(key), serverDesign)) {
          serverStyles.set(key, serverDesign);
          stateChanged = true;
        }
        if (!sameDesign(nextLocal[key], serverDesign)) {
          nextLocal[key] = serverDesign;
          localDirty = true;
        }
      }
      continue;
    }

    // Server has no persisted design (`null` or absent).
    const legacyDesign =
      currentLocal[bot.avatarSeed] ?? currentLocal[bot.id] ?? undefined;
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

    // If a server design was previously hydrated and has since been cleared to null on the server,
    // clear it locally too so resets propagate across devices.
    if (bot.avatarDesign === null) {
      for (const key of keys) {
        if (serverStyles.delete(key)) {
          stateChanged = true;
        }
        if (!legacyDesign && key in nextLocal) {
          delete nextLocal[key];
          localDirty = true;
        }
      }
    }
  }

  if (localDirty && typeof window !== "undefined") {
    writeLocalStyles(nextLocal);
    stateChanged = true;
  } else if (stateChanged) {
    snapshotDirty = true;
  }

  if (stateChanged) {
    notifyListeners();
  }
}

/** Reset in-memory caches and 1-time migration tracking (for isolated unit tests). */
export function resetBotAvatarStoreForTests(): void {
  cachedRaw = undefined;
  cachedLocalStyles = EMPTY_STYLES;
  serverStyles.clear();
  optimisticStyles.clear();
  pendingSaveCounts.clear();
  migratedBotIds.clear();
  cachedSnapshot = EMPTY_STYLES;
  snapshotDirty = true;
  notifyListeners();
}

export function useBotAvatarStyle(
  botId: string | undefined,
): BotAvatarDesign | undefined {
  const styles = useSyncExternalStore(
    subscribe,
    readSnapshot,
    getServerSnapshot,
  );
  return botId ? styles[botId] : undefined;
}
