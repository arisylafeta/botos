import {
  type Icon,
  IconCpu,
  IconRobot,
  IconSettings,
  IconShieldLock,
  IconUsersGroup,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { IconWaveform } from "@/components/icons/waveform";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import {
  deploymentCapabilitiesQueryOptions,
  offersMemory,
} from "@/lib/deployment/queries";
import { primitive } from "@/lib/primitives";

/**
 * Where a person can go in OpenBot, in one list.
 *
 * OpenBot's own sidebar draws it, and so does every skin that replaces the sidebar, so a destination
 * added here reaches every frame at once. One left out of a frame's own copy would simply be
 * missing from that skin, with nothing failing to say so.
 *
 * `section` says where OpenBot's sidebar puts each entry: `primary` destinations sit in its footer,
 * `account` ones in the menu under the person's name. A skin may group them its own way.
 *
 * The primary entries are what a person makes and comes back to: their Bots and the agents they
 * hand work to, then the every-Bot
 * pages of Routines, Memory, Skills and Apps (Connections: the apps a Bot reaches as you), in the
 * order of `lib/primitives.ts`. Each is somebody's own, so none is inside Admin. What is set once
 * for every Bot (the computer, approvals, activity) is in Settings, and a Bot's own is on its page
 * (`docs/how-openbot-works.md`).
 */
export type NavigationItem = {
  id:
    | "bots"
    | "agents"
    | "routines"
    | "memory"
    | "skills"
    | "voice-chats"
    | "connections"
    | "teams"
    | "admin"
    | "settings";
  label: string;
  to:
    | "/bots"
    | "/agents"
    | "/routines"
    | "/memory"
    | "/skills"
    | "/voice-chats"
    | "/connections"
    | "/teams"
    | "/admin"
    | "/settings";
  icon: Icon;
  section: "primary" | "account";
  /** Admin routes are guarded on the server; the entry is hidden from people who cannot open them. */
  adminOnly?: boolean;
  /** Shown only in the team edition: the personal edition has one person and no teams. */
  teamOnly?: boolean;
  /** Shown only where OpenBot offers memory (see `offersMemory`). */
  memoryOnly?: boolean;
};

export const NAVIGATION: readonly NavigationItem[] = [
  {
    id: "bots",
    label: "Bots",
    to: "/bots",
    icon: IconRobot,
    section: "primary",
  },
  {
    // The agents Bots hand work to: the organization's, and a person's own private ones.
    id: "agents",
    label: "Agents",
    to: "/agents",
    icon: IconCpu,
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
    memoryOnly: true,
  },
  {
    id: "skills",
    label: primitive("skills").label,
    to: "/skills",
    icon: primitive("skills").icon,
    section: "primary",
  },
  {
    // Every call with a Bot, across conversations, with its transcript and summary.
    id: "voice-chats",
    label: "Voice chats",
    to: "/voice-chats",
    icon: IconWaveform,
    section: "primary",
  },
  {
    id: "connections",
    label: "Connections",
    to: "/connections",
    // The apps a Bot reaches as you: the same mark as the Apps primitive.
    icon: primitive("apps").icon,
    section: "primary",
  },
  {
    /*
     * The organization's teams, for everybody in it: which there are, which the person is in, and
     * a team's own page, where its maintainers keep its people. Under the person's name with their
     * organizations, because a team is the organization's and not something a Bot has. Not inside
     * Admin: a team's members and maintainers are mostly not admins.
     */
    id: "teams",
    label: "Teams",
    to: "/teams",
    icon: IconUsersGroup,
    section: "account",
    teamOnly: true,
  },
  {
    id: "admin",
    label: "Admin",
    to: "/admin",
    icon: IconShieldLock,
    section: "account",
    adminOnly: true,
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
 * The destinations this person may open, in order. Admin is in every edition, for an admin: in the
 * personal edition that is the one person, whom single-user mode makes the admin. The personal
 * edition has no Memory (see `offersMemory`) and no Teams.
 */
export function navigationFor(
  role: string | undefined,
  edition: "team" | "personal" = "team",
): readonly NavigationItem[] {
  return NAVIGATION.filter(
    (item) => !item.memoryOnly || offersMemory({ edition }),
  )
    .filter((item) => !item.adminOnly || isOrganizationAdmin(role))
    .filter((item) => !item.teamOnly || edition === "team");
}

/**
 * `navigationFor` the signed-in person, on this deployment's edition. Memory and Teams wait for the
 * edition, so the personal edition never shows either for a moment.
 */
export function useNavigationItems(): readonly NavigationItem[] {
  const { data: user } = useQuery(currentUserQueryOptions());
  const { data: capabilities } = useQuery(deploymentCapabilitiesQueryOptions());
  const items = navigationFor(user?.role, capabilities?.edition ?? "team");
  return capabilities
    ? items
    : items.filter((item) => !(item.memoryOnly || item.teamOnly));
}
