import { useCallback, useSyncExternalStore } from "react";
import { newId } from "@/lib/new-id";

const STORAGE_KEY = "botos.sidebar.sections.v1";

export interface SidebarSection {
  id: string;
  name: string;
  /**
   * The items filed here: a conversation's id, or `bot:<agentId>` for a Bot (see `botItemKey`). A
   * Bot is filed by its own key, so it stays filed before and after its first conversation exists.
   */
  channelIds: string[];
}

/** The MIME type a sidebar row carries while it is dragged between sections. */
export const SIDEBAR_ITEM_MIME = "application/x-supabots-sidebar-item";

/** The section key a Bot is filed under, whether or not it has a conversation yet. */
export function botItemKey(agentId: string): string {
  return `bot:${agentId}`;
}

/**
 * `sections` with `itemKey` moved into `sectionId`, appended at its end, or out of every section
 * when `sectionId` is null. `aliases` are other keys the same item may be filed under (a Bot's
 * conversation id from before Bots were filed by their own key) and are removed everywhere.
 */
export function withItemInSection(
  sections: readonly SidebarSection[],
  itemKey: string,
  sectionId: string | null,
  aliases: readonly string[] = [],
): SidebarSection[] {
  const drop = new Set([itemKey, ...aliases]);
  return sections.map((section) => {
    const kept = section.channelIds.filter((id) => !drop.has(id));
    return {
      ...section,
      channelIds:
        sectionId !== null && section.id === sectionId
          ? [...kept, itemKey]
          : kept,
    };
  });
}

/**
 * Which part of the roster the sidebar shows: everything, one built-in view, or one custom section
 * (`section:<id>`). A filter naming a section that no longer exists reads as `all`.
 */
export type SidebarFilter =
  | "all"
  | "direct"
  | "groups"
  | "pinned"
  | `section:${string}`;

export interface SidebarSectionsState {
  sections: SidebarSection[];
  collapsed: Record<string, boolean>;
  filter: SidebarFilter;
}

const DEFAULT_STATE: SidebarSectionsState = {
  sections: [],
  collapsed: { hidden: true },
  filter: "all",
};

function normalizeFilter(
  value: unknown,
  sections: SidebarSection[],
): SidebarFilter {
  if (value === "direct" || value === "groups" || value === "pinned") {
    return value;
  }
  if (typeof value === "string" && value.startsWith("section:")) {
    const id = value.slice("section:".length);
    if (sections.some((section) => section.id === id)) {
      return `section:${id}`;
    }
  }
  return "all";
}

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

  return {
    sections,
    collapsed,
    filter: normalizeFilter(candidate.filter, sections),
  };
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
      ...current,
      sections: [...current.sections, created],
    });
    return created;
  }, []);

  const deleteSection = useCallback((id: string) => {
    const current = readState();
    const nextCollapsed = { ...current.collapsed };
    delete nextCollapsed[id];
    // normalizeState drops a filter that pointed at the deleted section.
    writeState({
      ...current,
      sections: current.sections.filter((section) => section.id !== id),
      collapsed: nextCollapsed,
    });
  }, []);

  const toggleSectionCollapsed = useCallback((key: string) => {
    const current = readState();
    const isCurrentlyCollapsed = current.collapsed[key] ?? key === "hidden";
    writeState({
      ...current,
      collapsed: {
        ...current.collapsed,
        [key]: !isCurrentlyCollapsed,
      },
    });
  }, []);

  const assignChannelToSection = useCallback(
    (
      itemKey: string,
      sectionId: string | null,
      aliases: readonly string[] = [],
    ) => {
      const current = readState();
      writeState({
        ...current,
        sections: withItemInSection(
          current.sections,
          itemKey,
          sectionId,
          aliases,
        ),
      });
    },
    [],
  );

  /** Opens a section that is collapsed, and leaves an open one as it is. */
  const expandSection = useCallback((key: string) => {
    const current = readState();
    if (!(current.collapsed[key] ?? key === "hidden")) {
      return;
    }
    writeState({
      ...current,
      collapsed: { ...current.collapsed, [key]: false },
    });
  }, []);

  const setFilter = useCallback((filter: SidebarFilter) => {
    writeState({ ...readState(), filter });
  }, []);

  return {
    sections: state.sections,
    collapsed: state.collapsed,
    filter: state.filter,
    setFilter,
    createSection,
    deleteSection,
    toggleSectionCollapsed,
    expandSection,
    assignChannelToSection,
  };
}
