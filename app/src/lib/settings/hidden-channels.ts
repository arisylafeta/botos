import { useCallback, useSyncExternalStore } from "react";

const STORAGE_KEY = "botos.sidebar.hidden-channels.v1";

const listeners = new Set<() => void>();
let cachedRaw: string | null | undefined;
let cachedIds: string[] = [];

function readHiddenIds(): string[] {
  if (typeof window === "undefined") {
    return cachedIds;
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === cachedRaw) {
      return cachedIds;
    }
    cachedRaw = raw;
    if (!raw) {
      cachedIds = [];
      return cachedIds;
    }
    const parsed: unknown = JSON.parse(raw);
    cachedIds = Array.isArray(parsed)
      ? parsed.filter((id): id is string => typeof id === "string")
      : [];
    return cachedIds;
  } catch {
    cachedIds = [];
    return cachedIds;
  }
}

function writeHiddenIds(next: string[]) {
  if (typeof window === "undefined") {
    return;
  }
  const unique = Array.from(new Set(next));
  const raw = JSON.stringify(unique);
  cachedRaw = raw;
  cachedIds = unique;
  try {
    window.localStorage.setItem(STORAGE_KEY, raw);
  } catch {
    // Ignore storage quota / private mode failures.
  }
  for (const listener of listeners) {
    listener();
  }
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
      listener();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function useHiddenChannels() {
  const hiddenIds = useSyncExternalStore(
    subscribe,
    readHiddenIds,
    () => cachedIds,
  );

  const isHidden = useCallback(
    (channelId: string) => hiddenIds.includes(channelId),
    [hiddenIds],
  );

  const setHidden = useCallback((channelId: string, hidden: boolean) => {
    const current = readHiddenIds();
    if (hidden) {
      if (!current.includes(channelId)) {
        writeHiddenIds([...current, channelId]);
      }
      return;
    }
    if (current.includes(channelId)) {
      writeHiddenIds(current.filter((id) => id !== channelId));
    }
  }, []);

  return { hiddenIds, isHidden, setHidden };
}
