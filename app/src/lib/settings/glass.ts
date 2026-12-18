import { useCallback, useEffect, useSyncExternalStore } from "react";

export type GlassLevel = "matte" | "subtle" | "liquid";
export type ShimmerLevel = "off" | "subtle" | "high";

export interface GlassPreferences {
  glassLevel: GlassLevel;
  shimmerLevel: ShimmerLevel;
}

const STORAGE_KEY = "botos.appearance.glass.v1";
const DEFAULT_PREFS: GlassPreferences = {
  glassLevel: "subtle",
  shimmerLevel: "subtle",
};

const listeners = new Set<() => void>();
let cachedRaw: string | null | undefined;
let cachedPrefs: GlassPreferences = DEFAULT_PREFS;

function isGlassLevel(value: unknown): value is GlassLevel {
  return value === "matte" || value === "subtle" || value === "liquid";
}

function isShimmerLevel(value: unknown): value is ShimmerLevel {
  return value === "off" || value === "subtle" || value === "high";
}

function readPrefs(): GlassPreferences {
  if (typeof window === "undefined") {
    return DEFAULT_PREFS;
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === cachedRaw) {
      return cachedPrefs;
    }
    cachedRaw = raw;
    if (!raw) {
      cachedPrefs = DEFAULT_PREFS;
      return cachedPrefs;
    }
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object") {
      const record = parsed as Record<string, unknown>;
      cachedPrefs = {
        glassLevel: isGlassLevel(record.glassLevel)
          ? record.glassLevel
          : DEFAULT_PREFS.glassLevel,
        shimmerLevel: isShimmerLevel(record.shimmerLevel)
          ? record.shimmerLevel
          : DEFAULT_PREFS.shimmerLevel,
      };
      return cachedPrefs;
    }
    cachedPrefs = DEFAULT_PREFS;
    return cachedPrefs;
  } catch {
    cachedPrefs = DEFAULT_PREFS;
    return cachedPrefs;
  }
}

export function applyGlassPreferences(prefs: GlassPreferences = readPrefs()) {
  if (typeof document === "undefined") {
    return;
  }
  const root = document.documentElement;
  root.dataset.glassLevel = prefs.glassLevel;
  root.dataset.shimmer = prefs.shimmerLevel;
}

function writePrefs(next: GlassPreferences) {
  if (typeof window === "undefined") {
    return;
  }
  const raw = JSON.stringify(next);
  cachedRaw = raw;
  cachedPrefs = next;
  try {
    window.localStorage.setItem(STORAGE_KEY, raw);
  } catch {
    // Ignore storage quota / private mode failures.
  }
  applyGlassPreferences(next);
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
      applyGlassPreferences();
      listener();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function useGlassPreferences() {
  const prefs = useSyncExternalStore(subscribe, readPrefs, () => DEFAULT_PREFS);

  const setGlassLevel = useCallback((glassLevel: GlassLevel) => {
    writePrefs({ ...readPrefs(), glassLevel });
  }, []);

  const setShimmerLevel = useCallback((shimmerLevel: ShimmerLevel) => {
    writePrefs({ ...readPrefs(), shimmerLevel });
  }, []);

  return { ...prefs, setGlassLevel, setShimmerLevel };
}

export function useGlassPreferencesSync() {
  const { glassLevel, shimmerLevel } = useGlassPreferences();
  useEffect(() => {
    applyGlassPreferences({ glassLevel, shimmerLevel });
  }, [glassLevel, shimmerLevel]);
}
