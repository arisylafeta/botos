import {
  type Icon,
  IconBrowser,
  IconLayoutBoard,
  IconSettings,
  IconTerminal2,
} from "@tabler/icons-react";
import { IconWaveform } from "@/components/icons/waveform";
import { primitive } from "@/lib/primitives";

/**
 * Canonical navigation registry for Supabots.
 *
 * Primary destinations sit in the Workspace Apps menu:
 * Voice chats, Routines, Skills, Memory, Connections, and Browser.
 * Bots live directly in the sidebar roster rather than a separate directory page.
 * Account/workspace settings are unified under `/settings`.
 */
export type NavigationItem = {
  id:
    | "board"
    | "routines"
    | "background-agents"
    | "skills"
    | "memory"
    | "connections"
    | "browser"
    | "voice-chats"
    | "settings";
  label: string;
  to:
    | "/board"
    | "/routines"
    | "/background-agents"
    | "/skills"
    | "/memory"
    | "/connections"
    | "/browser"
    | "/voice-chats"
    | "/settings";
  icon: Icon;
  section: "primary" | "account";
};

export const NAVIGATION: readonly NavigationItem[] = [
  {
    id: "board",
    label: "Board",
    to: "/board",
    icon: IconLayoutBoard,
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
    id: "routines",
    label: primitive("routines").label,
    to: "/routines",
    icon: primitive("routines").icon,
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
    id: "memory",
    label: primitive("memory").label,
    to: "/memory",
    icon: primitive("memory").icon,
    section: "primary",
  },
  {
    id: "browser",
    label: "Browser",
    to: "/browser",
    icon: IconBrowser,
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
