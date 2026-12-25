import {
  type Icon,
  IconHome,
  IconSettings,
  IconTerminal2,
} from "@tabler/icons-react";
import { IconWaveform } from "@/components/icons/waveform";
import { primitive } from "@/lib/primitives";

/**
 * Canonical navigation registry for Supabots.
 *
 * Home sits at the top of the sidebar roster; Capabilities (Connections, Skills, Routines,
 * Memory, Background Agents, Voice chats) live in a collapsible sidebar accordion above Settings.
 * Bots live directly in the sidebar roster rather than a separate directory page.
 */
export type NavigationItem = {
  id:
    | "board"
    | "connections"
    | "skills"
    | "routines"
    | "memory"
    | "background-agents"
    | "voice-chats"
    | "settings";
  label: string;
  to:
    | "/board"
    | "/connections"
    | "/skills"
    | "/routines"
    | "/memory"
    | "/background-agents"
    | "/voice-chats"
    | "/settings";
  icon: Icon;
  section: "primary" | "account";
};

export const NAVIGATION: readonly NavigationItem[] = [
  {
    id: "board",
    label: "Home",
    to: "/board",
    icon: IconHome,
    section: "primary",
  },
  {
    id: "connections",
    label: "Connections",
    to: "/connections",
    icon: primitive("apps").icon,
    section: "primary",
  },
  {
    id: "skills",
    label: primitive("skills").label,
    to: "/skills",
    icon: primitive("skills").icon,
    section: "primary",
  },
  {
    id: "routines",
    label: primitive("routines").label,
    to: "/routines",
    icon: primitive("routines").icon,
    section: "primary",
  },
  {
    id: "memory",
    label: primitive("memory").label,
    to: "/memory",
    icon: primitive("memory").icon,
    section: "primary",
  },
  {
    id: "background-agents",
    label: "Background Agents",
    to: "/background-agents",
    icon: IconTerminal2,
    section: "primary",
  },
  {
    id: "voice-chats",
    label: "Voice chats",
    to: "/voice-chats",
    icon: IconWaveform,
    section: "primary",
  },
  {
    id: "settings",
    label: "Settings",
    to: "/settings",
    icon: IconSettings,
    section: "account",
  },
];

/**
 * The canonical destinations in order. Kept as a function so existing callers
 * continue to work cleanly without edition-gated dead hides.
 */
export function navigationFor(
  _role?: string,
  _edition: "team" | "personal" = "team",
): readonly NavigationItem[] {
  return NAVIGATION;
}

/** Returns the canonical navigation items. */
export function useNavigationItems(): readonly NavigationItem[] {
  return NAVIGATION;
}
