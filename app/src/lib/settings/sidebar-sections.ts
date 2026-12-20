import { useCallback, useSyncExternalStore } from "react";
import { newId } from "@/lib/new-id";

const STORAGE_KEY = "botos.sidebar.sections.v1";

export interface SidebarSection {
  id: string;
  name: string;
  channelIds: string[];
}

export interface SidebarSectionsState {
  sections: SidebarSection[];
  collapsed: Record<string, boolean>;
}

const DEFAULT_STATE: SidebarSectionsState = {
  sections: [],
  collapsed: { hidden: true },
};

const listeners = new Set<() => void>();
let cachedRaw: string | null | undefined;
let cachedState: SidebarSectionsState = DEFAULT_STATE;

function normalizeState(parsed: unknown): SidebarSectionsState {
  if (!parsed || typeof parsed !== "object") {
    return DEFAULT_STATE;
  }
  const candidate = parsed as Record<string, unknown>;
  const rawSections = Array.isArray(candidate.sections)
    ? candidate.sections
    : [];
  const sections: SidebarSection[] = [];
  const seenSectionIds = new Set<string>();
  const seenChannelIds = new Set<string>();

  for (const item of rawSections) {
    if (!item || typeof item !== "object") {
      continue;
    }
    const record = item as Record<string, unknown>;
    const id = typeof record.id === "string" ? record.id.trim() : "";
    const name = typeof record.name === "string" ? record.name.trim() : "";
    if (!id || !name || seenSectionIds.has(id)) {
      continue;
    }
    seenSectionIds.add(id);
    const channelIds: string[] = [];
    if (Array.isArray(record.channelIds)) {
      for (const ch of record.channelIds) {
        if (typeof ch === "string" && ch && !seenChannelIds.has(ch)) {
          seenChannelIds.add(ch);
          channelIds.push(ch);
        }
      }
    }
    sections.push({ id, name, channelIds });
  }

  const collapsed: Record<string, boolean> = { hidden: true };
  if (candidate.collapsed && typeof candidate.collapsed === "object") {
    for (const [key, value] of Object.entries(
      candidate.collapsed as Record<string, unknown>,
    )) {
      if (typeof value === "boolean") {
        collapsed[key] = value;
      }
    }
  }

  return { sections, collapsed };
}

function readState(): SidebarSectionsState {
  if (typeof window === "undefined") {
    return cachedState;
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === cachedRaw) {
      return cachedState;
    }
    cachedRaw = raw;
    if (!raw) {
      cachedState = DEFAULT_STATE;
      return cachedState;
    }
    cachedState = normalizeState(JSON.parse(raw));
    return cachedState;
  } catch {
    cachedState = DEFAULT_STATE;
    return cachedState;
  }
}

function writeState(next: SidebarSectionsState) {
  if (typeof window === "undefined") {
    return;
  }
  const normalized = normalizeState(next);
  const raw = JSON.stringify(normalized);
  cachedRaw = raw;
  cachedState = normalized;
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

export function useSidebarSections() {
  const state = useSyncExternalStore(subscribe, readState, () => DEFAULT_STATE);

  const createSection = useCallback((name: string): SidebarSection | null => {
    const trimmed = name.trim();
    if (!trimmed) {
      return null;
    }
    const current = readState();
    const created: SidebarSection = {
      id: newId(),
      name: trimmed,
      channelIds: [],
    };
    writeState({
      sections: [...current.sections, created],
      collapsed: current.collapsed,
    });
    return created;
  }, []);

  const deleteSection = useCallback((id: string) => {
    const current = readState();
    const nextCollapsed = { ...current.collapsed };
    delete nextCollapsed[id];
    writeState({
      sections: current.sections.filter((section) => section.id !== id),
      collapsed: nextCollapsed,
    });
  }, []);

  const toggleSectionCollapsed = useCallback((key: string) => {
    const current = readState();
    const isCurrentlyCollapsed = current.collapsed[key] ?? key === "hidden";
    writeState({
      sections: current.sections,
      collapsed: {
        ...current.collapsed,
        [key]: !isCurrentlyCollapsed,
      },
    });
  }, []);

  const assignChannelToSection = useCallback(
    (channelId: string, sectionId: string | null) => {
      const current = readState();
      const nextSections = current.sections.map((section) => {
        const withoutChannel = section.channelIds.filter(
          (id) => id !== channelId,
        );
        if (sectionId !== null && section.id === sectionId) {
          return {
            ...section,
            channelIds: [...withoutChannel, channelId],
          };
        }
        return {
          ...section,
          channelIds: withoutChannel,
        };
      });
      writeState({
        sections: nextSections,
        collapsed: current.collapsed,
      });
    },
    [],
  );

  return {
    sections: state.sections,
    collapsed: state.collapsed,
    createSection,
    deleteSection,
    toggleSectionCollapsed,
    assignChannelToSection,
  };
}
